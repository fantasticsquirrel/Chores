from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class ParsedIcs:
    items: list[dict[str, Any]]
    skipped: list[dict[str, Any]]
    timezone_choices_required: list[dict[str, Any]]


@dataclass(frozen=True)
class IcsPreviewResult:
    id: str
    expires_at: datetime
    timezone_choices_required: list[dict[str, Any]]
    items: list[dict[str, Any]]
    skipped: list[dict[str, Any]]

    def as_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "expires_at": self.expires_at.isoformat().replace("+00:00", "Z"),
            "timezone_choices_required": self.timezone_choices_required,
            "items": self.items,
            "skipped": self.skipped,
        }


@dataclass(frozen=True)
class IcsCommitResult:
    created_event_ids: list[str]
    updated_event_ids: list[str]
    skipped_count: int
    replayed: bool = False

    def result_dict(self) -> dict[str, Any]:
        return {
            "created_event_ids": self.created_event_ids,
            "updated_event_ids": self.updated_event_ids,
            "skipped_count": self.skipped_count,
        }


@dataclass(frozen=True)
class IcsImportResult:
    preview_id: str
    created_event_ids: list[str]
    updated_event_ids: list[str]
    skipped_count: int
