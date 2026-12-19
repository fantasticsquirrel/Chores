"""Strict contracts for parent-managed child Calendar export consent."""

from __future__ import annotations

from typing import Annotated

from pydantic import Field

from app.schemas.calendar import OperationId, StrictModel


class UpdateCalendarExportConsentRequest(StrictModel):
    operation_id: OperationId
    expected_version: Annotated[int, Field(ge=0)]
    enabled: bool


__all__ = ["UpdateCalendarExportConsentRequest"]
