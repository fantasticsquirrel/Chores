import { describe, expect, it } from "vitest";
import type { CalendarReminderPreferences } from "@family-manager/family-api/models/calendar";

import {
  calendarReminderValidation,
  editableCalendarReminderChanges,
} from "./calendarReminderPreferences";

const preferences: CalendarReminderPreferences = {
  version: 4,
  default_timed_rules: [
    { kind: "offset", amount: 15, unit: "minutes", channels: ["in_app"] },
  ],
  default_all_day_rules: [
    {
      kind: "local_time",
      local_time: "18:00",
      channels: ["in_app", "native_push"],
    },
  ],
  categories: [
    { tag: "sports", rules: [{ kind: "time_to_leave", channels: ["in_app"] }] },
  ],
  invitations: true,
  upcoming: true,
  request_decisions: true,
  changes: true,
  cancellations: true,
  conflict_alerts: true,
  morning_digest: false,
  weekly_digest: false,
  quiet_hours: {
    enabled: true,
    start: "21:00",
    end: "07:00",
    timezone: "Europe/Berlin",
  },
  channel_states: [
    { channel: "in_app", state: "enabled" },
    { channel: "browser_push", state: "disabled" },
    { channel: "native_push", state: "enabled" },
  ],
};

describe("calendar reminder preference payload", () => {
  it("allowlists editable fields and maps independent consent without response-only state", () => {
    const changes = editableCalendarReminderChanges(preferences);
    expect(changes).toMatchObject({
      browser_push_state: "disabled",
      native_push_state: "enabled",
    });
    expect(changes).not.toHaveProperty("version");
    expect(changes).not.toHaveProperty("channel_states");
    expect(changes.default_timed_rules).toEqual(
      preferences.default_timed_rules,
    );
  });

  it("validates limits, rule shapes, quiet hours, timezone, and category uniqueness", () => {
    expect(calendarReminderValidation(preferences)).toBeNull();
    expect(
      calendarReminderValidation({
        ...preferences,
        default_timed_rules: Array(6).fill(preferences.default_timed_rules[0]),
      }),
    ).toMatch(/five rules/i);
    expect(
      calendarReminderValidation({
        ...preferences,
        default_timed_rules: [{ kind: "offset", channels: ["in_app"] }],
      }),
    ).toMatch(/amount and unit/i);
    expect(
      calendarReminderValidation({
        ...preferences,
        quiet_hours: { ...preferences.quiet_hours, start: "9:00" },
      }),
    ).toMatch(/HH:MM/);
    expect(
      calendarReminderValidation({
        ...preferences,
        categories: [
          { tag: "Sports", rules: [] },
          { tag: "sports", rules: [] },
        ],
      }),
    ).toMatch(/unique/i);
  });
});
