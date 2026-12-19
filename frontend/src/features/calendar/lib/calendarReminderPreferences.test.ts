import type { CalendarReminderPreferences } from "@family-manager/family-api";

import {
  calendarPreferenceChanges,
  calendarReminderPreferencesValid,
  changeReminderRuleKind,
} from "./calendarReminderPreferences";

const preferences: CalendarReminderPreferences = {
  version: 4,
  default_timed_rules: [
    { kind: "offset", amount: 15, unit: "minutes", channels: ["in_app"] },
  ],
  default_all_day_rules: [
    { kind: "local_time", local_time: "18:00", channels: ["in_app"] },
  ],
  categories: [],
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
  ],
};

describe("Calendar reminder preference helpers", () => {
  it("emits only editable preference fields", () => {
    expect(calendarPreferenceChanges(preferences)).toEqual({
      default_timed_rules: preferences.default_timed_rules,
      default_all_day_rules: preferences.default_all_day_rules,
      categories: preferences.categories,
      invitations: true,
      upcoming: true,
      request_decisions: true,
      changes: true,
      cancellations: true,
      conflict_alerts: true,
      morning_digest: false,
      weekly_digest: false,
      quiet_hours: preferences.quiet_hours,
    });
    expect(calendarPreferenceChanges(preferences)).not.toHaveProperty(
      "version",
    );
    expect(calendarPreferenceChanges(preferences)).not.toHaveProperty(
      "channel_states",
    );
  });

  it("rejects invalid rule limits, shapes, channels, categories and quiet hours", () => {
    expect(calendarReminderPreferencesValid(preferences)).toBe(true);
    expect(
      calendarReminderPreferencesValid({
        ...preferences,
        default_timed_rules: Array.from({ length: 6 }, () => ({
          kind: "at_start" as const,
          channels: ["in_app" as const],
        })),
      }),
    ).toBe(false);
    expect(
      calendarReminderPreferencesValid({
        ...preferences,
        categories: [{ tag: " ", rules: [] }],
      }),
    ).toBe(false);
    expect(
      calendarReminderPreferencesValid({
        ...preferences,
        quiet_hours: { ...preferences.quiet_hours, timezone: "Not/A_Zone" },
      }),
    ).toBe(false);
  });

  it("clears fields that do not belong to a changed rule kind", () => {
    expect(
      changeReminderRuleKind(
        {
          kind: "offset",
          amount: 2,
          unit: "hours",
          channels: ["in_app", "browser_push"],
        },
        "local_time",
      ),
    ).toEqual({
      kind: "local_time",
      local_time: "18:00",
      channels: ["in_app", "browser_push"],
    });
  });
});
