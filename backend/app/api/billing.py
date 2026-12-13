from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import get_db_session, require_roles
from app.models import Household, User
from app.models.enums import UserRole, EntitlementStatus
from app.schemas.platform import BillingStatusResponse
from app.services.billing_adapters import get_billing_adapter
from app.services.billing import entitlement_for_household, account_for_household
from app.services import stripe_payments, plan_rates

router = APIRouter(prefix="/billing", tags=["billing"])


def owner(
    session: Session = Depends(get_db_session),
    user: User = Depends(require_roles(UserRole.PARENT_ADMIN, UserRole.PARENT)),
) -> int:
    household = session.get(Household, user.household_id)
    if household is None or household.owner_user_id != user.id:
        raise HTTPException(status_code=403, detail="Household owner access required.")
    return user.household_id


@router.get("", response_model=BillingStatusResponse)
def read_billing(
    response: Response,
    session: Session = Depends(get_db_session),
    hid: int = Depends(owner),
):
    response.headers["Cache-Control"] = "private, no-store"
    entitlement = entitlement_for_household(session, hid)
    account = account_for_household(session, hid)
    actions = stripe_payments.available(session, account, entitlement.status)
    renewing = entitlement.status in (
        EntitlementStatus.ACTIVE,
        EntitlementStatus.TRIALING,
    )
    locked = plan_rates.locked_rate(session, hid)
    session.commit()
    return BillingStatusResponse(
        household_id=hid,
        billing_account_id=account.public_id,
        plan_key=entitlement.plan_key,
        status=entitlement.status,
        provider="stripe" if actions or locked else None,
        locked_rate=locked,
        plan_name="Family Plus" if entitlement.status.value != "none" else None,
        expires_at=None if renewing else entitlement.valid_until,
        current_period_ends_at=entitlement.valid_until if renewing else None,
        available_actions=actions,
    )


class Action(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["monthly", "annual", "portal"]
    rate_version: int | None = None


@router.post("/actions")
def start(
    payload: Action,
    response: Response,
    session: Session = Depends(get_db_session),
    hid: int = Depends(owner),
):
    response.headers["Cache-Control"] = "private, no-store"
    adapter = get_billing_adapter("stripe")
    if not adapter.enabled:
        raise HTTPException(403, "Payments unavailable.")
    return {
        "message": "Continue with Stripe.",
        "redirect_url": adapter.start_checkout(
            db=session,
            household_id=hid,
            plan_key=payload.action,
            version=payload.rate_version,
        ),
    }


@router.post("/stripe/webhook")
async def webhook(request: Request, session: Session = Depends(get_db_session)):
    await run_in_threadpool(
        stripe_payments.receive_event,
        session,
        await request.body(),
        request.headers.get("stripe-signature", ""),
    )
    return {"received": True}
