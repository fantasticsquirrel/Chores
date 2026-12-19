import type {
  CalendarReminderPreferenceChanges,
  CalendarReminderPreferences,
  CalendarReminderRule,
} from "@family-manager/family-api/models/calendar";

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ZONE = /^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)+$|^UTC$/;

export function calendarReminderValidation(
  preferences: CalendarReminderPreferences,
): string | null {
  const groups = [
    preferences.default_timed_rules,
    preferences.default_all_day_rules,
  ];
  for (const category of preferences.categories) {
    if (!category.tag.trim() || category.tag.trim().length > 64)
      return "Each category needs a tag of 64 characters or fewer.";
    groups.push(category.rules);
  }
  if (
    new Set(
      preferences.categories.map((category) =>
        category.tag.trim().toLowerCase(),
      ),
    ).size !== preferences.categories.length
  )
    return "Category tags must be unique.";
  for (const rules of groups) {
    if (rules.length > 5)
      return "Use no more than five rules in each reminder group.";
    for (const rule of rules) {
      const error = reminderRuleValidation(rule);
      if (error) return error;
    }
  }
  const quiet = preferences.quiet_hours;
  if (!TIME.test(quiet.start) || !TIME.test(quiet.end))
    return "Quiet hours must use HH:MM.";
  if (!ZONE.test(quiet.timezone))
    return "Enter a valid IANA timezone, such as Europe/Berlin.";
  if (quiet.timezone.length > 64)
    return "Timezone names must be 64 characters or fewer.";
  return null;
}

function reminderRuleValidation(rule: CalendarReminderRule): string | null {
  if (
    rule.channels.length === 0 ||
    new Set(rule.channels).size !== rule.channels.length
  )
    return "Each reminder rule needs at least one unique channel.";
  if (
    rule.kind === "offset" &&
    (!Number.isInteger(rule.amount) ||
      (rule.amount ?? -1) < 0 ||
      (rule.amount ?? 525_601) > 525_600 ||
      !rule.unit ||
      rule.local_time !== undefined)
  )
    return "Offset reminders need a whole amount and unit.";
  if (
    rule.kind === "local_time" &&
    (!rule.local_time ||
      !TIME.test(rule.local_time) ||
      rule.amount !== undefined ||
      rule.unit !== undefined)
  )
    return "Local clock reminders must use HH:MM.";
  if (
    ["none", "at_start", "time_to_leave"].includes(rule.kind) &&
    (rule.amount !== undefined ||
      rule.unit !== undefined ||
      rule.local_time !== undefined)
  )
    return "Remove fields that do not apply to this reminder type.";
  return null;
}

export function editableCalendarReminderChanges(
  preferences: CalendarReminderPreferences,
): CalendarReminderPreferenceChanges {
  const states = Object.fromEntries(
    preferences.channel_states.map((entry) => [entry.channel, entry.state]),
  );
  const browser = states.browser_push;
  const native = states.native_push;
  return {
    default_timed_rules: preferences.default_timed_rules,
    default_all_day_rules: preferences.default_all_day_rules,
    categories: preferences.categories,
    invitations: preferences.invitations,
    upcoming: preferences.upcoming,
    request_decisions: preferences.request_decisions,
    changes: preferences.changes,
    cancellations: preferences.cancellations,
    conflict_alerts: preferences.conflict_alerts,
    morning_digest: preferences.morning_digest,
    weekly_digest: preferences.weekly_digest,
    quiet_hours: preferences.quiet_hours,
    ...(browser === "enabled" || browser === "disabled"
      ? { browser_push_state: browser }
      : {}),
    ...(native === "enabled" || native === "disabled"
      ? { native_push_state: native }
      : {}),
  };
}

export function changeCalendarReminderChannel(
  preferences: CalendarReminderPreferences,
  channel: "browser_push" | "native_push",
  enabled: boolean,
): CalendarReminderPreferences {
  return {
    ...preferences,
    channel_states: preferences.channel_states.map((entry) =>
      entry.channel === channel
        ? { ...entry, state: enabled ? "enabled" : "disabled" }
        : entry,
    ),
  };
}
