from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_display_contract_and_operations_document_security_invariants() -> None:
    operations = (ROOT / "docs/operations/calendar-display.md").read_text(
        encoding="utf-8"
    )

    for required in (
        "expected_challenge",
        "30-day idle",
        "segno==1.6.6",
        "Secure",
        "HttpOnly",
        "SameSite=Strict",
        "CSRF",
        "no-store",
        "no user code",
        "never accepted outside `/calendar/display/*`",
    ):
        assert required in operations

    assert "access token in a query" not in operations.lower()


def test_display_migration_is_stacked_after_alerts() -> None:
    migration = (
        ROOT / "backend/alembic/versions/20261218_0038_calendar_displays.py"
    ).read_text()
    assert 'revision = "20261218_0038"' in migration
    assert 'down_revision = "20261218_0037"' in migration
