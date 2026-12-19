"""Independent exact inventory assertions for additive Calendar migrations."""

CALENDAR_TABLES_THROUGH_0040 = frozenset(
    {
        "calendar_alert_operations",
        "calendar_alert_refresh_state",
        "calendar_child_export_grants",
        "calendar_display_operations",
        "calendar_display_pairings",
        "calendar_display_rate_attempts",
        "calendar_displays",
        "calendar_event_grants",
        "calendar_event_guests",
        "calendar_event_occurrence_responses",
        "calendar_event_participants",
        "calendar_event_resources",
        "calendar_event_source_links",
        "calendar_event_transport_legs",
        "calendar_events",
        "calendar_ics_import_previews",
        "calendar_member_windows",
        "calendar_members",
        "calendar_mutation_receipts",
        "calendar_notification_links",
        "calendar_recurrence_exceptions",
        "calendar_reminder_mutes",
        "calendar_reminder_preferences",
        "calendar_reminder_triggers",
        "calendar_request_operations",
        "calendar_request_revisions",
        "calendar_requests",
        "calendar_resources",
        "calendar_saved_views",
        "calendar_templates",
    }
)

CALENDAR_TABLES_THROUGH_0041 = CALENDAR_TABLES_THROUGH_0040 | frozenset(
    {
        "calendar_conflict_scan_state",
        "calendar_conflict_witnesses",
    }
)

RETAINED_HOMESCHOOL_TABLES = frozenset(
    {
        "homeschool_courses",
        "homeschool_lessons",
        "homeschool_course_assignments",
        "homeschool_lesson_progress",
    }
)

OTHER_APPROVED_ADDITIVE_TABLES = frozenset(
    {
        "discovery_exploration_access",
        "discovery_packages",
        "discovery_package_versions",
        "discovery_package_grants",
        "household_payment_settings",
        "plan_rates",
        "discovery_completions",
    }
)

APPROVED_HEAD_ADDITIVE_TABLES = (
    CALENDAR_TABLES_THROUGH_0041
    | RETAINED_HOMESCHOOL_TABLES
    | OTHER_APPROVED_ADDITIVE_TABLES
)

EXPECTED_MODULE_DEFINITIONS = {
    "discovery-lab": (
        "Discovery Lab",
        "Interactive explorations with parent-controlled learning access.",
        1,
    ),
    "calendar": (
        "Calendar",
        "Shared family schedules, personal plans, requests, reminders, and displays.",
        1,
    ),
}


def assert_exact_calendar_inventory(table_names) -> None:
    names = set(table_names)
    actual = {name for name in names if name.startswith("calendar_")}
    assert actual == CALENDAR_TABLES_THROUGH_0041


def assert_exact_head_catalog_additions(before: dict, after: dict) -> None:
    for table in ("modules", "household_module_access"):
        assert after[table]["ddl"] == before[table]["ddl"]
        assert after[table]["columns"] == before[table]["columns"]
        assert all(row in after[table]["rows"] for row in before[table]["rows"])

    module_columns = before["modules"]["columns"]
    prior_modules = {
        dict(zip(module_columns, row))["key"]
        for row in before["modules"]["rows"]
    }
    module_additions = [
        dict(zip(module_columns, row))
        for row in after["modules"]["rows"]
        if row not in before["modules"]["rows"]
    ]
    expected_module_keys = set(EXPECTED_MODULE_DEFINITIONS) - prior_modules
    assert {row["key"] for row in module_additions} == expected_module_keys
    assert len(module_additions) == len(expected_module_keys)
    for row in module_additions:
        assert (
            row["name"],
            row["description"],
            row["enabled"],
        ) == EXPECTED_MODULE_DEFINITIONS[row["key"]]

    access_columns = before["household_module_access"]["columns"]
    prior_access = [
        dict(zip(access_columns, row))
        for row in before["household_module_access"]["rows"]
    ]
    access_additions = [
        dict(zip(access_columns, row))
        for row in after["household_module_access"]["rows"]
        if row not in before["household_module_access"]["rows"]
    ]
    household_columns = before["households"]["columns"]
    household_ids = {
        dict(zip(household_columns, row))["id"]
        for row in before["households"]["rows"]
    }
    existing_pairs = {
        (row["household_id"], row["module_key"]) for row in prior_access
    }
    expected_pairs = {
        (household_id, module_key)
        for household_id in household_ids
        for module_key in EXPECTED_MODULE_DEFINITIONS
        if (household_id, module_key) not in existing_pairs
    }
    actual_pairs = {
        (row["household_id"], row["module_key"]) for row in access_additions
    }
    assert actual_pairs == expected_pairs
    assert len(access_additions) == len(expected_pairs)
    assert all(row["enabled"] == 0 for row in access_additions)
