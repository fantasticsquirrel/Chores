"""Authenticated read-only direct alert snapshot protocol v1."""

from dataclasses import dataclass

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user, get_db_session
from app.models import AuthSession, User
from app.schemas.direct_alerts import DirectAlertSnapshot
from app.security.sessions import SESSION_COOKIE_NAME, resolve_session
from app.services.direct_alerts import build_direct_alert_snapshot

router = APIRouter(prefix="/push/direct", tags=["notifications"])


@dataclass(frozen=True)
class _DirectAlertContext:
    session: Session
    user: User
    auth_session: AuthSession


def _direct_alert_context(
    token: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
    session: Session = Depends(get_db_session),
    user: User = Depends(get_current_user),
) -> _DirectAlertContext:
    auth_session = resolve_session(session, token) if token else None
    if auth_session is None or auth_session.user_id != user.id:
        raise HTTPException(status_code=401, detail="Not authenticated.")
    return _DirectAlertContext(
        session=session,
        user=user,
        auth_session=auth_session,
    )


@router.get("/snapshot", response_model=DirectAlertSnapshot)
def direct_alert_snapshot(
    request: Request,
    response: Response,
    context: _DirectAlertContext = Depends(_direct_alert_context),
) -> DirectAlertSnapshot:
    response.headers["Cache-Control"] = "private, no-store"
    if request.url.query:
        raise HTTPException(status_code=400, detail="Query parameters are not supported.")
    return build_direct_alert_snapshot(
        context.session,
        user=context.user,
        auth_session=context.auth_session,
    )


__all__ = ["router"]
