"""Authoritative PLATFORM_OWNER web operations, separate from support APIs."""
from typing import Annotated, Literal
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import StringConstraints
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session
from app.api.ops_dependencies import PlatformPrincipal, require_platform_roles
from app.models.enums import PlatformRole, EntitlementStatus
from app.models.billing import PaymentSettings
from app.services import stripe_payments, plan_rates
from app.services.ops.billing_reconciliation import get_household_or_404
from sqlalchemy.exc import IntegrityError
from app.schemas.ops_owner import (
    GlobalModule, HouseholdModule, ModuleChange, RateChange, OwnerAccounts, OwnerHouseholds, OwnerOverview,
)
from app.security.platform_sessions import has_recent_reauth
from app.services.ops import audit, owner_management

PRIVATE_HEADERS = {"Cache-Control": "private, no-store"}


class PrivateOwnerRoute(APIRoute):
    """Apply privacy to successful reads and dependency/validation failures alike."""
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def private_handler(request: Request):
            try:
                response = await handler(request)
            except HTTPException as exc:
                exc.headers = {**(exc.headers or {}), **PRIVATE_HEADERS}
                raise
            except RequestValidationError as exc:
                return JSONResponse(status_code=422, content={"detail": jsonable_encoder(exc.errors())}, headers=PRIVATE_HEADERS)
            except Exception as exc:
                # Keep operational identity/errors private even when the outer
                # generic exception handler would omit cache headers. Metadata
                # only: database errors may include submitted fields.
                logging.getLogger(__name__).error(
                    "owner.request_failed method=%s path=%s exception_type=%s",
                    request.method, request.url.path, type(exc).__name__,
                )
                return JSONResponse(status_code=500, content={"error": {"message": "Internal server error."}}, headers=PRIVATE_HEADERS)
            response.headers.update(PRIVATE_HEADERS)
            return response

        return private_handler


router = APIRouter(prefix="/owner", tags=["platform-owner"], route_class=PrivateOwnerRoute)
_owner = require_platform_roles(PlatformRole.OWNER)
Offset = Annotated[int, Query(ge=0)]
Limit = Annotated[int, Query(ge=1, le=50)]
Search = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


@router.get("/overview", response_model=OwnerOverview)
def overview(db: Session = Depends(get_db_session), _: PlatformPrincipal = Depends(_owner)):
    return owner_management.overview(db)


@router.get("/households", response_model=OwnerHouseholds)
def households(query: Search = "", offset: Offset = 0, limit: Limit = 25,
               payments: Literal["on","off"] | None = None, status: EntitlementStatus | None = None,
               db: Session = Depends(get_db_session), _: PlatformPrincipal = Depends(_owner)):
    return owner_management.list_households(db, query, offset, limit, payments, status)


@router.get("/modules", response_model=list[GlobalModule])
def global_modules(db: Session = Depends(get_db_session), _: PlatformPrincipal = Depends(_owner)):
    return owner_management.list_global_modules(db)


@router.get("/households/{household_id}/modules", response_model=list[HouseholdModule])
def household_modules(household_id: int, db: Session = Depends(get_db_session),
                      _: PlatformPrincipal = Depends(_owner)):
    return owner_management.list_household_modules(db, household_id)


@router.get("/households/{household_id}/accounts", response_model=OwnerAccounts)
def accounts(household_id: int, offset: Offset = 0, limit: Limit = 25,
             db: Session = Depends(get_db_session), _: PlatformPrincipal = Depends(_owner)):
    return owner_management.list_accounts(db, household_id, offset, limit)


def _change(db: Session, principal: PlatformPrincipal, module_key: str,
            household_id: int | None, payload: ModuleChange):
    if not has_recent_reauth(principal.auth_session):
        raise HTTPException(403, "Recent reauthentication required.")
    try:
        result = owner_management.change_module(
            db, module_key=module_key, household_id=household_id,
            enabled=payload.enabled, expected_enabled=payload.expected_enabled,
        )
        audit.record_platform_audit(
            db, "module.global_access_changed" if household_id is None else "module.household_access_changed",
            actor_platform_user_id=principal.user.id, household_id=household_id, reason=payload.reason,
            details={"module_key": module_key, "previous_enabled": payload.expected_enabled, "enabled": payload.enabled},
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    return result


@router.post("/modules/{module_key}", response_model=GlobalModule)
def change_global_module(module_key: str, payload: ModuleChange,
                         db: Session = Depends(get_db_session), principal: PlatformPrincipal = Depends(_owner)):
    return _change(db, principal, module_key, None, payload)


@router.post("/households/{household_id}/modules/{module_key}", response_model=HouseholdModule)
def change_household_module(household_id: int, module_key: str, payload: ModuleChange,
                            db: Session = Depends(get_db_session), principal: PlatformPrincipal = Depends(_owner)):
    return _change(db, principal, module_key, household_id, payload)


@router.get("/billing")
def billing(db: Session = Depends(get_db_session), _: PlatformPrincipal = Depends(_owner)):
    return owner_management.payment_metrics(db)


@router.get("/households/{household_id}/payments")
def payments(household_id:int, db: Session = Depends(get_db_session), _: PlatformPrincipal = Depends(_owner)):
    get_household_or_404(db,household_id)
    state=stripe_payments.settings_for(db,household_id)
    if locked:=plan_rates.locked_rate(db,household_id):
        state["locked_rate"]=locked
    return state


@router.post("/households/{household_id}/payments")
def change_payments(household_id:int,payload:ModuleChange,db: Session = Depends(get_db_session),
                    principal: PlatformPrincipal = Depends(_owner)):
    if not has_recent_reauth(principal.auth_session):
        raise HTTPException(403, "Recent reauthentication required.")
    get_household_or_404(db, household_id)
    if not stripe_payments.configured():
        raise HTTPException(503, "Stripe is not configured.")
    if payload.enabled and not plan_rates.latest(db):
        raise HTTPException(409,"Publish Family Plus rates before enabling payments.")
    if not db.get(PaymentSettings,household_id):
        db.add(PaymentSettings(household_id=household_id))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
    with stripe_payments.operation(db,household_id) as row:
        db.refresh(row)
        if row.enabled != payload.expected_enabled or row.enabled == payload.enabled:
            raise HTTPException(409,"Payment settings changed. Reload and try again.")
        if not payload.enabled:
            stripe_payments.stop_renewal(db,row)
        row.enabled=payload.enabled
        audit.record_platform_audit(db,"billing.payments_changed",actor_platform_user_id=principal.user.id,
                                    household_id=household_id,reason=payload.reason,
                                    details={"previous_enabled":payload.expected_enabled,"enabled":payload.enabled})
    state=stripe_payments.settings_for(db,household_id)
    if locked:=plan_rates.locked_rate(db,household_id):
        state["locked_rate"]=locked
    return state


@router.get("/rates")
def rates(db: Session = Depends(get_db_session), _: PlatformPrincipal = Depends(_owner)):
    return {**plan_rates.snapshot(plan_rates.latest(db)), "configured":stripe_payments.configured()}


@router.post("/rates")
def publish_rates(payload: RateChange,db: Session = Depends(get_db_session),
                  principal: PlatformPrincipal = Depends(_owner)):
    if not has_recent_reauth(principal.auth_session):
        raise HTTPException(403,"Recent reauthentication required.")
    if not stripe_payments.configured():
        raise HTTPException(503,"Stripe is not configured.")
    row=plan_rates.publish(db,stripe_payments.gateway(),payload)
    audit.record_platform_audit(db,"billing.rates_published",actor_platform_user_id=principal.user.id,
                                reason=payload.reason,details=plan_rates.snapshot(row))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409,"Rates changed. Review before publishing.") from None
    return {**plan_rates.snapshot(row),"configured":True}
