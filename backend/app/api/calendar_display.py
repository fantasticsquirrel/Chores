from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Header, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.api.dependencies import get_db_session, require_module_manage
from app.config import get_settings
from app.models.calendar_display import CalendarDisplayPairing
from app.models.enums import UserRole
from app.models.identity import Household, User
from app.modules import MODULE_CALENDAR
from app.schemas.calendar_display import (
    DisplayFeedRequest,
    DisplayFeedResponse,
    DisplayPairApproveRequest,
    DisplayPairExchangeRequest,
    DisplayPairLookupRequest,
    DisplayPairPollRequest,
    DisplayPairStartRequest,
    DisplayQrRequest,
    DisplayRevokeRequest,
    DisplayUnpairRequest,
    DisplayUpdateRequest,
)
from app.services.calendar.access import CalendarError, fail
from app.services.calendar.display_feed import current_display_feed
from app.services.calendar.display_management import (
    claim_operation,
    finish_operation,
    list_displays,
    pack_display,
    record_device_unpair,
    revoke_managed_display,
    update_display,
    validate_policy_members,
)
from app.services.calendar.display_http import (
    DisplayRoute,
    device_credential_from_request,
    ensure_sessionless_device,
    private_headers,
    rate_limit_response,
    request_ip,
    set_device_credential,
)
from app.services.calendar.display_pairing import (
    POLL_INTERVAL_SECONDS,
    approve_pairing,
    create_pairing,
    exchange_pairing,
    lookup_pairing,
    poll_pairing,
)
from app.services.calendar.display_preview import build_pairing_preview
from app.services.calendar.display_qr import safe_pairing_qr
from app.services.calendar.display_security import (
    DEVICE_COOKIE_NAME,
    DEVICE_COOKIE_PATH,
    DEVICE_TRANSPORT_HEADER,
    authorize_and_rotate,
    enforce_rate_limit,
    revoke_device,
    utc,
)


router = APIRouter(tags=["calendar-display"], route_class=DisplayRoute)
_manager_guard = require_module_manage(
    MODULE_CALENDAR, UserRole.PARENT_ADMIN, UserRole.PARENT
)


def display_manager(actor: User = Depends(_manager_guard)) -> User:
    return actor


def _now() -> datetime:
    return datetime.now(UTC)


@router.get("/displays")
def calendar_displays(
    actor: User = Depends(display_manager),
    session: Session = Depends(get_db_session),
) -> dict:
    return {"items": list_displays(session, actor=actor, now=_now())}


@router.post("/displays/pairings/lookup", response_model=None)
def calendar_display_pair_lookup(
    payload: DisplayPairLookupRequest,
    request: Request,
    actor: User = Depends(display_manager),
    session: Session = Depends(get_db_session),
) -> dict | JSONResponse:
    settings = get_settings()
    try:
        enforce_rate_limit(
            session,
            bucket="code_lookup",
            raw_key=f"account:{actor.id}",
            pepper=settings.secret_key,
            limit=10,
            window=timedelta(minutes=10),
            now=_now(),
        )
        enforce_rate_limit(
            session,
            bucket="code_lookup",
            raw_key=f"ip:{request_ip(request)}",
            pepper=settings.secret_key,
            limit=10,
            window=timedelta(minutes=10),
            now=_now(),
        )
    except CalendarError as error:
        session.rollback()
        return rate_limit_response(error)
    session.commit()
    now = _now()
    pairing = lookup_pairing(
        session, code=payload.user_code, pepper=settings.secret_key, now=now
    )
    preview = build_pairing_preview(
        session,
        pairing=pairing,
        actor=actor,
        requested_policy=payload.policy,
        now=now,
    )
    session.commit()
    return {
        "pairing_id": pairing.id,
        "code": payload.user_code,
        "device_name": pairing.device_name,
        "expires_at": utc(pairing.expires_at),
        "expected_challenge": pairing.challenge_hash,
        "preview": preview.model_dump(mode="json"),
    }


@router.post("/displays/pairings/{pairing_id}/approve")
def calendar_display_approve(
    pairing_id: str,
    payload: DisplayPairApproveRequest,
    actor: User = Depends(display_manager),
    session: Session = Depends(get_db_session),
) -> dict:
    receipt, replay = claim_operation(
        session,
        actor=actor,
        action="approve",
        operation_id=payload.operation_id,
        request_payload={"pairing_id": pairing_id, **payload.model_dump(mode="json")},
    )
    if replay is not None:
        return {**replay, "replayed": True}
    validate_policy_members(
        session,
        household_id=actor.household_id,
        policy=payload.policy,
        actor=actor,
    )
    pairing = session.get(CalendarDisplayPairing, pairing_id)
    if pairing is None:
        fail("not_found", "Pairing not found.", 404)
    display = approve_pairing(
        session,
        pairing=pairing,
        household_id=actor.household_id,
        approver_user_id=actor.id,
        expected_challenge=payload.expected_challenge,
        device_name=payload.device_name,
        policy=payload.policy,
        pepper=get_settings().secret_key,
        now=_now(),
    )
    body = {
        "result": pack_display(display),
        "operation_id": payload.operation_id,
        "replayed": False,
        "affected_dates": [],
    }
    finish_operation(receipt, body)
    session.commit()
    return body


@router.patch("/displays/{display_id}")
def calendar_display_update(
    display_id: str,
    payload: DisplayUpdateRequest,
    actor: User = Depends(display_manager),
    session: Session = Depends(get_db_session),
) -> dict:
    receipt, replay = claim_operation(
        session,
        actor=actor,
        action="update",
        operation_id=payload.operation_id,
        request_payload={"display_id": display_id, **payload.model_dump(mode="json")},
    )
    if replay is not None:
        return {**replay, "replayed": True}
    display = update_display(
        session,
        actor=actor,
        display_id=display_id,
        expected_version=payload.expected_version,
        name=payload.name,
        policy=payload.policy,
        now=_now(),
    )
    body = {
        "result": pack_display(display),
        "operation_id": payload.operation_id,
        "replayed": False,
        "affected_dates": [],
    }
    finish_operation(receipt, body)
    session.commit()
    return body


@router.post("/displays/{display_id}/revoke")
def calendar_display_revoke(
    display_id: str,
    payload: DisplayRevokeRequest,
    actor: User = Depends(display_manager),
    session: Session = Depends(get_db_session),
) -> dict:
    receipt, replay = claim_operation(
        session,
        actor=actor,
        action="revoke",
        operation_id=payload.operation_id,
        request_payload={"display_id": display_id, **payload.model_dump(mode="json")},
    )
    if replay is not None:
        return {**replay, "replayed": True}
    display = revoke_managed_display(
        session,
        actor=actor,
        display_id=display_id,
        expected_version=payload.expected_version,
        now=_now(),
    )
    body = {
        "result": pack_display(display),
        "operation_id": payload.operation_id,
        "replayed": False,
        "affected_dates": [],
    }
    finish_operation(receipt, body)
    session.commit()
    return body


@router.post(
    "/display/pair", status_code=status.HTTP_201_CREATED, response_model=None
)
def calendar_display_pair_start(
    payload: DisplayPairStartRequest,
    request: Request,
    session: Session = Depends(get_db_session),
) -> dict | JSONResponse:
    ensure_sessionless_device(request)
    now = _now()
    settings = get_settings()
    try:
        enforce_rate_limit(
            session,
            bucket="pair_start",
            raw_key=request_ip(request),
            pepper=settings.secret_key,
            limit=5,
            window=timedelta(minutes=10),
            now=now,
        )
    except CalendarError as error:
        session.rollback()
        return rate_limit_response(error)
    pairing, code = create_pairing(
        session,
        device_name=payload.device_name,
        device_challenge=payload.device_challenge,
        capabilities=payload.capabilities,
        pepper=settings.secret_key,
        now=now,
    )
    session.commit()
    return {
        "pairing_id": pairing.id,
        "user_code": code,
        "verification_path": "/calendar/displays/pair",
        "expires_at": pairing.expires_at,
        "poll_interval_seconds": POLL_INTERVAL_SECONDS,
    }


@router.post("/display/pair/qr")
def calendar_display_pair_qr(payload: DisplayQrRequest, request: Request) -> Response:
    ensure_sessionless_device(request)
    image_format = (
        "png"
        if request.headers.get(DEVICE_TRANSPORT_HEADER) == "native"
        else "svg"
    )
    image = safe_pairing_qr(
        verification_url=payload.verification_origin,
        request_host=request.url.netloc,
        image_format=image_format,
    )
    return Response(
        content=image,
        media_type=f"image/{'png' if image_format == 'png' else 'svg+xml'}",
        headers=private_headers(),
    )


@router.post("/display/pair/poll")
def calendar_display_pair_poll(
    payload: DisplayPairPollRequest,
    request: Request,
    session: Session = Depends(get_db_session),
) -> Response:
    ensure_sessionless_device(request)
    now = _now()
    settings = get_settings()
    try:
        enforce_rate_limit(
            session,
            bucket="pair_poll",
            raw_key=payload.pairing_id,
            pepper=settings.secret_key,
            limit=2,
            window=timedelta(seconds=POLL_INTERVAL_SECONDS),
            now=now,
        )
    except CalendarError as error:
        session.rollback()
        return rate_limit_response(error)
    session.commit()
    state, pairing, token = poll_pairing(
        session,
        pairing_id=payload.pairing_id,
        device_challenge=payload.device_challenge,
        pepper=settings.secret_key,
        now=now,
    )
    session.commit()
    if state == "pending":
        return JSONResponse(
            status_code=202,
            content={"status": "pending", "poll_after_seconds": POLL_INTERVAL_SECONDS},
            headers=private_headers(),
        )
    return JSONResponse(
        content={
            "status": "approved",
            "exchange_token": token,
            "expires_at": utc(pairing.exchange_expires_at).isoformat().replace("+00:00", "Z"),
        },
        headers=private_headers(),
    )


@router.post("/display/pair/exchange")
def calendar_display_pair_exchange(
    payload: DisplayPairExchangeRequest,
    request: Request,
    response: Response,
    transport: str = Header(default="web", alias=DEVICE_TRANSPORT_HEADER),
    session: Session = Depends(get_db_session),
) -> dict:
    ensure_sessionless_device(request)
    if transport not in {"web", "native"}:
        fail("validation_error", "Unknown display credential transport.", 422)
    now = _now()
    display, credential = exchange_pairing(
        session,
        pairing_id=payload.pairing_id,
        device_challenge=payload.device_challenge,
        exchange_token=payload.exchange_token,
        now=now,
    )
    session.commit()
    set_device_credential(
        response,
        credential=credential,
        transport=transport,
        max_age=30 * 24 * 60 * 60,
    )
    response.headers.update(private_headers())
    return {
        "display_id": display.id,
        "credential_expires_at": display.credential_expires_at,
        "policy_version": display.policy_version,
    }


@router.post("/display/feed")
def calendar_display_feed(
    payload: DisplayFeedRequest,
    request: Request,
    session: Session = Depends(get_db_session),
) -> Response:
    credential, transport = device_credential_from_request(request)
    now = _now()
    display, replacement = authorize_and_rotate(
        session,
        requested_display_id=payload.display_id,
        credential=credential,
        now=now,
    )
    try:
        enforce_rate_limit(
            session,
            bucket="device_feed",
            raw_key=display.id,
            pepper=get_settings().secret_key,
            limit=12,
            window=timedelta(minutes=1),
            now=now,
        )
    except CalendarError as error:
        session.rollback()
        return rate_limit_response(error)
    household = session.get(Household, display.household_id)
    if household is None:
        fail("device_revoked", "Display authorization is no longer valid.", 401)
    feed, etag = current_display_feed(
        session, display=display, household_timezone=household.timezone, now=now
    )
    not_modified = (
        payload.known_policy_version == display.policy_version
        and payload.if_none_match == etag
    )
    session.commit()
    if not_modified:
        response = Response(
            status_code=304,
            headers={
                **private_headers(),
                "ETag": etag,
                "X-Calendar-Display-Policy-Version": str(display.policy_version),
                "X-Calendar-Display-Credential-Expires-At": utc(display.credential_expires_at).isoformat().replace("+00:00", "Z"),
                "X-Calendar-Display-Refresh-After": "30",
            },
        )
    else:
        body = DisplayFeedResponse(
            feed=feed,
            etag=etag,
            credential_expires_at=utc(display.credential_expires_at),
        )
        response = JSONResponse(
            content=body.model_dump(mode="json"),
            headers={**private_headers(), "ETag": etag},
        )
    set_device_credential(
        response,
        credential=replacement,
        transport=transport,
        max_age=30 * 24 * 60 * 60,
    )
    return response


@router.post("/display/unpair", status_code=204)
def calendar_display_unpair(
    payload: DisplayUnpairRequest,
    request: Request,
    session: Session = Depends(get_db_session),
) -> Response:
    credential, transport = device_credential_from_request(request)
    display, _ = authorize_and_rotate(
        session,
        requested_display_id=payload.display_id,
        credential=credential,
        now=_now(),
    )
    revoke_device(display, now=_now())
    record_device_unpair(session, display=display)
    session.commit()
    response = Response(status_code=204, headers=private_headers())
    if transport == "web":
        response.delete_cookie(DEVICE_COOKIE_NAME, path=DEVICE_COOKIE_PATH)
    return response
