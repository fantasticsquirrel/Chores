from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.api.dependencies import get_current_user, get_db_session
from app.config import get_settings
from app.models import Notification, User
from app.security.outbound_urls import UnsafeOutboundUrl
from app.schemas.notifications import (
    NotificationListResponse,
    NotificationResponse,
    NotificationSettingResponse,
    NotificationSettingUpdate,
    PushConfigResponse,
    PushSubscriptionCreate,
    PushSubscriptionResponse,
)
from app.services.notification_preferences import (
    get_user_notification_settings,
    update_user_notification_settings,
)
from app.services.push_subscriptions import (
    disable_push_subscriptions,
    upsert_push_subscription,
)

router = APIRouter(tags=["notifications"])
_REQUIRE_AUTH = get_current_user


def _authorized_link(
    notification: Notification, *, session: Session, user: User
) -> tuple[dict | None, str] | None:
    if (
        notification.module_key == "calendar"
        or notification.category == "calendar_conflict"
    ):
        from app.services.calendar.alert_authorization import authorized_link_metadata

        return authorized_link_metadata(
            session, notification=notification, user=user
        )
    if (
        notification.user_id != user.id
        or notification.household_id != user.household_id
    ):
        return None
    return None, notification.link_url


def _collect_authorized(
    session: Session,
    *,
    query,
    user: User,
    item_limit: int,
    exhaust: bool,
) -> tuple[list[tuple[Notification, dict | None, str]], int]:
    items: list[tuple[Notification, dict | None, str]] = []
    count = 0
    for notification in session.scalars(query).yield_per(100):
        authorized = _authorized_link(notification, session=session, user=user)
        if authorized is None:
            continue
        count += 1
        if len(items) < item_limit:
            items.append((notification, authorized[0], authorized[1]))
        if not exhaust and len(items) >= item_limit:
            break
    return items, count


def _serialize_notifications(
    entries: list[tuple[Notification, dict | None, str]],
    *,
    session: Session,
    user: User,
) -> list[NotificationResponse]:
    from app.services.calendar.inbox_reminders import authorized_inbox_reminders

    reminders = authorized_inbox_reminders(
        session,
        notifications=[entry[0] for entry in entries],
        user=user,
        link_metadata_by_id={entry[0].id: entry[1] for entry in entries},
    )
    responses: list[NotificationResponse] = []
    for notification, link_metadata, link_url in entries:
        if link_metadata is not None and notification.id in reminders:
            link_metadata = {**link_metadata, "reminder": reminders[notification.id]}
        responses.append(
            NotificationResponse(
                id=notification.id,
                module_key=notification.module_key,
                category=notification.category,
                severity=notification.severity,
                title=notification.title,
                body=notification.body,
                link_url=link_url,
                read_at=notification.read_at,
                created_at=notification.created_at,
                expires_at=notification.expires_at,
                link_metadata=link_metadata,
            )
        )
    return responses


@router.get("/notifications", response_model=NotificationListResponse)
def list_my_notifications(
    unread: int = Query(default=0, ge=0, le=1),
    limit: int = Query(default=50, ge=1, le=200),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> NotificationListResponse:
    now = datetime.now(UTC).replace(tzinfo=None)
    visible = (
        Notification.user_id == user.id,
        Notification.household_id == user.household_id,
        Notification.in_app_visible.is_(True),
        or_(Notification.expires_at.is_(None), Notification.expires_at > now),
    )
    query = (
        select(Notification)
        .where(*visible)
        .order_by(Notification.created_at.desc(), Notification.id.desc())
    )
    if unread:
        query = query.where(Notification.read_at.is_(None))
    if unread:
        entries, unread_count = _collect_authorized(
            session,
            query=query,
            user=user,
            item_limit=limit,
            exhaust=True,
        )
    else:
        entries, _ = _collect_authorized(
            session,
            query=query,
            user=user,
            item_limit=limit,
            exhaust=False,
        )
        unread_query = (
            select(Notification)
            .where(*visible, Notification.read_at.is_(None))
            .order_by(Notification.created_at.desc(), Notification.id.desc())
        )
        _, unread_count = _collect_authorized(
            session,
            query=unread_query,
            user=user,
            item_limit=0,
            exhaust=True,
        )
    return NotificationListResponse(
        items=_serialize_notifications(entries, session=session, user=user),
        unread_count=unread_count,
    )


@router.get("/notifications/{notification_id}", response_model=NotificationResponse)
def get_my_notification(
    notification_id: int = Path(gt=0),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> NotificationResponse:
    notification = session.get(Notification, notification_id)
    now = datetime.now(UTC).replace(tzinfo=None)
    if (
        notification is None
        or not notification.in_app_visible
        or (notification.expires_at is not None and notification.expires_at <= now)
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found.")
    authorized = _authorized_link(notification, session=session, user=user)
    if authorized is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found.")
    return _serialize_notifications(
        [(notification, authorized[0], authorized[1])],
        session=session,
        user=user,
    )[0]


@router.post("/notifications/{notification_id}/read")
def mark_notification_read(
    notification_id: int = Path(gt=0),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> dict[str, bool]:
    notification = session.get(Notification, notification_id)
    now = datetime.now(UTC).replace(tzinfo=None)
    if (
        notification is None
        or notification.user_id != user.id
        or not notification.in_app_visible
        or (notification.expires_at is not None and notification.expires_at <= now)
    ):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found.")
    from app.services.calendar.alert_authorization import notification_authorized
    if not notification_authorized(session, notification, user):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Notification not found.")
    notification.read_at = notification.read_at or now
    session.commit()
    return {"ok": True}


@router.post("/notifications/read-all")
def mark_all_notifications_read(
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> dict[str, int]:
    now = datetime.now(UTC).replace(tzinfo=None)
    rows = list(
        session.scalars(
            select(Notification).where(
                Notification.user_id == user.id,
                Notification.in_app_visible.is_(True),
                Notification.read_at.is_(None),
                or_(Notification.expires_at.is_(None), Notification.expires_at > now),
            )
        ).all()
    )
    from app.services.calendar.alert_authorization import notification_authorized
    rows = [row for row in rows if notification_authorized(session, row, user)]
    for row in rows:
        row.read_at = now
    session.commit()
    return {"updated": len(rows)}


@router.get("/notification-settings")
def get_my_notification_settings(
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> dict[str, dict]:
    return get_user_notification_settings(session, user.id)


@router.put("/notification-settings/{module_key}", response_model=NotificationSettingResponse)
def update_my_notification_settings(
    payload: NotificationSettingUpdate,
    module_key: str = Path(min_length=1),
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> NotificationSettingResponse:
    try:
        settings = update_user_notification_settings(session, user.id, module_key, payload.model_dump(exclude_unset=True))
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if module_key == "calendar":
        from app.services.calendar.alert_preferences import sync_preferences_from_compatibility
        try:
            sync_preferences_from_compatibility(session, user=user, settings=settings)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
        session.commit()
    return NotificationSettingResponse(module_key=module_key, settings=settings)


@router.get("/push/config", response_model=PushConfigResponse)
def get_push_config(_: User = Depends(get_current_user)) -> PushConfigResponse:
    settings = get_settings()
    return PushConfigResponse(vapid_public_key=settings.push_vapid_public_key)


@router.post("/push/subscriptions", response_model=PushSubscriptionResponse, status_code=status.HTTP_201_CREATED)
def create_push_subscription(
    payload: PushSubscriptionCreate,
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> PushSubscriptionResponse:
    try:
        row = upsert_push_subscription(
            session,
            user_id=user.id,
            endpoint=payload.endpoint,
            p256dh=payload.keys.p256dh,
            auth=payload.keys.auth,
            device_label=payload.device_label,
        )
    except UnsafeOutboundUrl as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Push endpoint is not permitted.") from exc
    return PushSubscriptionResponse(
        id=row.id,
        endpoint=row.endpoint,
        device_label=row.device_label,
        enabled=row.enabled,
        created_at=row.created_at,
        last_seen_at=row.last_seen_at,
    )


@router.delete("/push/subscriptions", status_code=status.HTTP_204_NO_CONTENT)
def disable_my_push_subscriptions(
    session: Session = Depends(get_db_session),
    user: User = Depends(_REQUIRE_AUTH),
) -> None:
    disable_push_subscriptions(session, user_id=user.id)
