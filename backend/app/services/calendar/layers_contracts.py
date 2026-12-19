"""Shared limits and source identifiers for Calendar layer services."""

import re


MAX_RANGE_DAYS = 62
MAX_PAGE = 500
SOURCE_MODULES = {
    "chores": "chores",
    "attendance": "homeschool",
    "birthdays": "family-tree",
}
FAMILY_DATE_RE = re.compile(r"^(person|partner):([1-9][0-9]*):(birth_date|start_date)$")


__all__ = ["FAMILY_DATE_RE", "MAX_PAGE", "MAX_RANGE_DAYS", "SOURCE_MODULES"]
