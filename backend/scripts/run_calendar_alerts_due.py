from __future__ import annotations

import json

from app.services.calendar.alerts_due import run_calendar_due_pass


if __name__ == "__main__":
    print(json.dumps(run_calendar_due_pass(include_diagnostics=True), sort_keys=True))
