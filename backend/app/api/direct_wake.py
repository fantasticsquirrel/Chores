"""Optional Android UnifiedPush wake registration; routes never contact providers."""

from __future__ import annotations

import json

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user, get_db_session
from app.config import get_settings
from app.models import AuthSession, User
from app.schemas.direct_wake import DirectWakeRegistration, DirectWakeStatus
from app.security.sessions import SESSION_COOKIE_NAME, resolve_session
from app.services.direct_wake import (
    DirectWakeRejected,
    DirectWakeUnavailable,
    delete_direct_wake,
    direct_wake_registered,
    register_direct_wake,
)

router = APIRouter(prefix="/push/direct/wake", tags=["notifications"])
MAX_REGISTRATION_BODY_BYTES = 4096


def current_direct_auth_session(
    token: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
    session: Session = Depends(get_db_session),
    user: User = Depends(get_current_user),
) -> AuthSession:
    auth = resolve_session(session, token) if token else None
    if auth is None or auth.user_id != user.id:
        raise HTTPException(401, "Not authenticated.")
    return auth


@router.get("", response_model=DirectWakeStatus)
async def get_direct_wake(
    response: Response,
    session: Session = Depends(get_db_session),
    user: User = Depends(get_current_user),
    auth: AuthSession = Depends(current_direct_auth_session),
) -> DirectWakeStatus:
    origin = get_settings().direct_wake_origin
    registered = direct_wake_registered(session, user=user, auth=auth, origin=origin)
    response.headers["Cache-Control"] = "private, no-store"
    return DirectWakeStatus(origin=origin, registered=registered)


@router.put("", response_model=DirectWakeStatus)
async def put_direct_wake(
    request: Request,
    session: Session = Depends(get_db_session),
    user: User = Depends(get_current_user),
    auth: AuthSession = Depends(current_direct_auth_session),
) -> DirectWakeStatus:
    origin = get_settings().direct_wake_origin
    if origin is None:
        raise HTTPException(503, "Direct wake is unavailable.")
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > MAX_REGISTRATION_BODY_BYTES:
                raise ValueError
        except ValueError:
            raise HTTPException(422, "Invalid direct wake registration.") from None
    try:
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_REGISTRATION_BODY_BYTES:
                raise ValueError
            body.extend(chunk)
        raw = json.loads(body)
        payload = DirectWakeRegistration.model_validate(raw)
    except (ValueError, TypeError, UnicodeDecodeError, ValidationError):
        # Default validation responses reflect rejected inputs, which may be
        # endpoint capabilities or key material.
        raise HTTPException(422, "Invalid direct wake registration.") from None
    try:
        register_direct_wake(
            session,
            user=user,
            auth=auth,
            endpoint=payload.endpoint,
            p256dh=payload.p256dh,
            auth_key=payload.auth,
            binding=payload.binding,
            modules=tuple(payload.modules),
            origin=origin,
        )
        session.commit()
    except DirectWakeRejected:
        session.rollback()
        raise HTTPException(400, "Invalid direct wake registration.") from None
    except DirectWakeUnavailable:
        session.rollback()
        raise HTTPException(503, "Direct wake is unavailable.") from None
    except SQLAlchemyError:
        session.rollback()
        raise HTTPException(409, "Direct wake registration could not be saved.") from None
    return DirectWakeStatus(origin=origin, registered=True)


@router.delete("", status_code=204)
async def remove_direct_wake(
    session: Session = Depends(get_db_session),
    user: User = Depends(get_current_user),
    auth: AuthSession = Depends(current_direct_auth_session),
) -> None:
    delete_direct_wake(session, user=user, auth=auth)
    session.commit()
