"""Family Calendar domain services.

The package exports only stable cross-service entry points. Feature services
remain independently owned and are imported directly by callers when needed.
"""

from app.services.calendar.access import (
    CalendarError,
    EventAccess,
    actor_member,
    can_view_event,
    list_active_roster,
    pack_event,
    require_event_manage,
    require_event_view,
    resolve_person,
)

__all__ = [
    "CalendarError",
    "EventAccess",
    "actor_member",
    "can_view_event",
    "list_active_roster",
    "pack_event",
    "require_event_manage",
    "require_event_view",
    "resolve_person",
]
