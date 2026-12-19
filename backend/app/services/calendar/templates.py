"""Owner-scoped persistence for reusable personal event defaults."""

from __future__ import annotations

from datetime import UTC, datetime
import json

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.calendar_templates import CalendarTemplate
from app.models.identity import User
from app.schemas.calendar_templates import CalendarTemplateWrite
from app.services.calendar.access import fail


MAX_TEMPLATES_PER_ACTOR = 50


def pack_template(template: CalendarTemplate) -> dict:
    return {
        "id": template.id,
        "version": template.version,
        "name": template.name,
        "title": template.title,
        "color": template.color,
        "tags": json.loads(template.tags_json),
        "all_day": template.all_day,
        "duration_minutes": template.duration_minutes,
        "reminder_rules": (
            json.loads(template.reminder_rules_json)
            if template.reminder_rules_json is not None
            else None
        ),
    }


def owned_template(
    session: Session, *, actor: User, template_id: str
) -> CalendarTemplate:
    template = session.scalar(
        select(CalendarTemplate).where(
            CalendarTemplate.id == template_id,
            CalendarTemplate.household_id == actor.household_id,
            CalendarTemplate.owner_user_id == actor.id,
        )
    )
    if template is None:
        fail("not_found", "Calendar template not found.", 404)
    return template


def list_templates(session: Session, *, actor: User) -> list[CalendarTemplate]:
    return list(
        session.scalars(
            select(CalendarTemplate)
            .where(
                CalendarTemplate.household_id == actor.household_id,
                CalendarTemplate.owner_user_id == actor.id,
            )
            .order_by(CalendarTemplate.name_key, CalendarTemplate.id)
        )
    )


def create_template_no_commit(
    session: Session, *, actor: User, data: CalendarTemplateWrite
) -> CalendarTemplate:
    total = session.scalar(
        select(func.count())
        .select_from(CalendarTemplate)
        .where(
            CalendarTemplate.household_id == actor.household_id,
            CalendarTemplate.owner_user_id == actor.id,
        )
    )
    if (total or 0) >= MAX_TEMPLATES_PER_ACTOR:
        fail(
            "validation_error",
            f"Each account may save at most {MAX_TEMPLATES_PER_ACTOR} Calendar templates.",
            422,
        )
    template = CalendarTemplate(
        household_id=actor.household_id,
        owner_user_id=actor.id,
        name=data.name,
        name_key=data.name.casefold(),
        title=data.title,
        color=data.color.lower() if data.color else None,
        tags_json=json.dumps(data.tags, separators=(",", ":"), ensure_ascii=False),
        all_day=data.all_day,
        duration_minutes=data.duration_minutes,
        reminder_rules_json=(
            json.dumps(
                [
                    rule.model_dump(mode="json", exclude_none=True)
                    for rule in data.reminder_rules
                ],
                separators=(",", ":"),
                ensure_ascii=False,
            )
            if data.reminder_rules is not None
            else None
        ),
    )
    try:
        with session.begin_nested():
            session.add(template)
            session.flush()
    except IntegrityError:
        fail(
            "conflict_changed",
            "A Calendar template with this name already exists.",
            409,
        )
    return template


def delete_template_no_commit(
    session: Session,
    *,
    actor: User,
    template_id: str,
    expected_version: int,
) -> CalendarTemplate:
    template = owned_template(session, actor=actor, template_id=template_id)
    if template.version != expected_version:
        fail(
            "stale_version",
            "Calendar template changed before this request.",
            409,
            current_version=template.version,
        )
    template.updated_at = datetime.now(UTC)
    session.delete(template)
    session.flush()
    return template


__all__ = [
    "MAX_TEMPLATES_PER_ACTOR",
    "create_template_no_commit",
    "delete_template_no_commit",
    "list_templates",
    "owned_template",
    "pack_template",
]
