from __future__ import annotations

import base64
import binascii
from datetime import date, datetime
import re
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


_TIME_RE = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
_BASE64URL_RE = re.compile(r"^[A-Za-z0-9_-]+$")


class DisplayModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class DisplayCapabilities(DisplayModel):
    orientations: list[Literal["landscape", "portrait"]] = Field(
        min_length=1, max_length=2
    )
    wake_lock: bool
    fullscreen: bool

    @field_validator("orientations")
    @classmethod
    def unique_orientations(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Orientations must be unique.")
        return value


class DisplaySleepSchedule(DisplayModel):
    enabled: bool
    start: str
    end: str
    timezone: str = Field(min_length=1, max_length=64)

    @field_validator("start", "end")
    @classmethod
    def valid_time(cls, value: str) -> str:
        if not _TIME_RE.fullmatch(value):
            raise ValueError("Time must use HH:MM.")
        return value

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except ZoneInfoNotFoundError as exc:
            raise ValueError("Unknown IANA timezone.") from exc
        return value

    @model_validator(mode="after")
    def distinct_boundaries(self) -> "DisplaySleepSchedule":
        if self.enabled and self.start == self.end:
            raise ValueError("Enabled sleep schedule boundaries must differ.")
        return self


DisplayPreset = Literal["today", "week", "month"]


class DisplayPolicy(DisplayModel):
    preset: DisplayPreset
    orientation: Literal["auto", "landscape", "portrait"]
    font_scale: Literal["normal", "large", "extra_large"]
    member_ids: list[str] = Field(default_factory=list, max_length=24)
    layers: list[Literal["events", "chore_counts"]] = Field(
        default_factory=lambda: ["events"], min_length=1, max_length=2
    )
    theme: Literal["day", "night", "auto"]
    sleep_schedule: DisplaySleepSchedule
    rotate_presets: list[DisplayPreset] = Field(default_factory=list, max_length=3)
    chime: bool

    @field_validator("member_ids", "layers", "rotate_presets")
    @classmethod
    def unique_values(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Values must be unique.")
        return value

    @field_validator("member_ids")
    @classmethod
    def bounded_member_ids(cls, value: list[str]) -> list[str]:
        if any(not 1 <= len(item) <= 64 for item in value):
            raise ValueError("Member IDs must be between 1 and 64 characters.")
        return value


class PublicDisplayPolicy(DisplayModel):
    """Allowlisted policy fields safe for an untrusted paired display."""

    preset: DisplayPreset
    orientation: Literal["auto", "landscape", "portrait"]
    font_scale: Literal["normal", "large", "extra_large"]
    layers: list[Literal["events", "chore_counts"]] = Field(
        min_length=1, max_length=2
    )
    theme: Literal["day", "night", "auto"]
    sleep_schedule: DisplaySleepSchedule
    rotate_presets: list[DisplayPreset] = Field(max_length=3)
    chime: bool

    @field_validator("layers", "rotate_presets")
    @classmethod
    def unique_values(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Values must be unique.")
        return value

def _validate_challenge(value: str) -> str:
    if len(value) != 43 or not _BASE64URL_RE.fullmatch(value):
        raise ValueError("Device challenge must be 32-byte unpadded base64url.")
    try:
        decoded = base64.b64decode(value + "=", altchars=b"-_", validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid device challenge.") from exc
    canonical = base64.urlsafe_b64encode(decoded).rstrip(b"=").decode()
    if len(decoded) != 32 or canonical != value:
        raise ValueError("Device challenge must be canonical 32-byte base64url.")
    return value


class DisplayPairStartRequest(DisplayModel):
    device_name: str = Field(min_length=1, max_length=80)
    device_challenge: str
    capabilities: DisplayCapabilities

    _challenge = field_validator("device_challenge")(_validate_challenge)


class DisplayPairStartResponse(DisplayModel):
    pairing_id: str
    user_code: str
    verification_path: Literal["/calendar/displays/pair"]
    expires_at: datetime
    poll_interval_seconds: int


class DisplayPairLookupRequest(DisplayModel):
    user_code: str = Field(min_length=8, max_length=16)
    policy: DisplayPolicy | None = None

    @field_validator("user_code")
    @classmethod
    def normalize_code(cls, value: str) -> str:
        normalized = value.replace("-", "").replace(" ", "").upper()
        if len(normalized) != 8 or not normalized.isalnum():
            raise ValueError("Invalid pairing code.")
        return normalized


class DisplayPairApproveRequest(DisplayModel):
    operation_id: str = Field(min_length=1, max_length=128)
    expected_challenge: str = Field(min_length=43, max_length=64)
    device_name: str = Field(min_length=1, max_length=80)
    policy: DisplayPolicy


class DisplayPairPollRequest(DisplayModel):
    pairing_id: str = Field(min_length=1, max_length=64)
    device_challenge: str

    _challenge = field_validator("device_challenge")(_validate_challenge)


class DisplayPairExchangeRequest(DisplayPairPollRequest):
    exchange_token: str = Field(min_length=32, max_length=256)


class DisplayFeedRequest(DisplayModel):
    display_id: str = Field(min_length=1, max_length=64)
    known_policy_version: int | None = Field(default=None, ge=1)
    if_none_match: str | None = Field(default=None, min_length=1, max_length=128)


class DisplayUnpairRequest(DisplayModel):
    display_id: str = Field(min_length=1, max_length=64)


class DisplayUpdateRequest(DisplayModel):
    operation_id: str = Field(min_length=1, max_length=128)
    expected_version: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=80)
    policy: DisplayPolicy | None = None

    @model_validator(mode="after")
    def at_least_one_change(self) -> "DisplayUpdateRequest":
        if self.name is None and self.policy is None:
            raise ValueError("At least one display change is required.")
        return self


class DisplayRevokeRequest(DisplayModel):
    operation_id: str = Field(min_length=1, max_length=128)
    expected_version: int = Field(ge=1)


class DisplayQrRequest(DisplayModel):
    verification_origin: str = Field(min_length=8, max_length=500)


class CalendarDisplayResponse(DisplayModel):
    id: str
    version: int
    name: str
    status: Literal["active", "stale", "revoked"]
    policy: DisplayPolicy
    policy_version: int
    last_contact_at: datetime | None
    credential_expires_at: datetime | None


class DisplayFeedItem(DisplayModel):
    id: str
    original_occurrence_key: str
    start: str | date
    end: str | date
    all_day: bool
    safe_label: str
    member_accents: list[str]


class DisplayChoreCount(DisplayModel):
    date: date
    count: int = Field(ge=0)


class DisplayFeedBase(DisplayModel):
    generated_at: datetime
    valid_until: datetime
    credential_expires_at: datetime
    household_date: date
    timezone: str
    preset: DisplayPreset
    policy_version: int
    items: list[DisplayFeedItem]
    chore_counts: list[DisplayChoreCount] | None = None


class DisplayFeed(DisplayFeedBase):
    """Authorized parent preview, including its complete management policy."""

    policy: DisplayPolicy


class PublicDisplayFeed(DisplayFeedBase):
    """Paired-device feed with only explicitly public policy fields."""

    policy: PublicDisplayPolicy


class DisplayFeedResponse(DisplayModel):
    feed: PublicDisplayFeed
    etag: str
    refresh_after_seconds: Literal[30] = 30
    credential_expires_at: datetime
