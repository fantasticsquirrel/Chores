import type {
  CalendarReminderPreferenceChanges,
  CalendarReminderPreferences,
  ReminderRule,
} from "@family-manager/family-api";

export const MAX_CALENDAR_REMINDER_RULES = 5;

const RULE_KINDS: ReminderRule["kind"][] = [
  "none",
  "at_start",
  "offset",
  "local_time",
  "time_to_leave",
];
const RULE_CHANNELS: ReminderRule["channels"][number][] = [
  "in_app",
  "browser_push",
  "native_push",
];
const OFFSET_UNITS: NonNullable<ReminderRule["unit"]>[] = [
  "minutes",
  "hours",
  "days",
  "weeks",
];

export function isReminderRuleKind(
  value: string,
): value is ReminderRule["kind"] {
  return RULE_KINDS.some((kind) => kind === value);
}

export function isReminderChannel(
  value: string,
): value is ReminderRule["channels"][number] {
  return RULE_CHANNELS.some((channel) => channel === value);
}

export function isReminderOffsetUnit(
  value: string,
): value is NonNullable<ReminderRule["unit"]> {
  return OFFSET_UNITS.some((unit) => unit === value);
}

export function newReminderRule(): ReminderRule {
  return { kind: "offset", amount: 15, unit: "minutes", channels: ["in_app"] };
}

export function changeReminderRuleKind(
  rule: ReminderRule,
  kind: ReminderRule["kind"],
): ReminderRule {
  const base = {
    kind,
    channels: rule.channels,
    ...(rule.id ? { id: rule.id } : {}),
  };
  if (kind === "offset") return { ...base, kind, amount: 15, unit: "minutes" };
  if (kind === "local_time") return { ...base, kind, local_time: "18:00" };
  return { ...base, kind };
}

function validRule(rule: ReminderRule): boolean {
  if (
    !RULE_KINDS.includes(rule.kind) ||
    rule.channels.length < 1 ||
    rule.channels.length > 3 ||
    new Set(rule.channels).size !== rule.channels.length ||
    rule.channels.some((channel) => !RULE_CHANNELS.includes(channel))
  )
    return false;
  if (rule.kind === "offset") {
    if (
      !Number.isInteger(rule.amount) ||
      rule.amount === undefined ||
      rule.amount < 0 ||
      !rule.unit ||
      !OFFSET_UNITS.includes(rule.unit) ||
      rule.local_time !== undefined
    )
      return false;
    const maximum = { minutes: 525_600, hours: 8_760, days: 365, weeks: 52 }[
      rule.unit
    ];
    return rule.amount <= maximum;
  }
  if (rule.kind === "local_time")
    return (
      /^([01]\d|2[0-3]):[0-5]\d$/.test(rule.local_time ?? "") &&
      rule.amount === undefined &&
      rule.unit === undefined
    );
  return (
    rule.amount === undefined &&
    rule.unit === undefined &&
    rule.local_time === undefined
  );
}

function validRules(rules: ReminderRule[]): boolean {
  return rules.length <= MAX_CALENDAR_REMINDER_RULES && rules.every(validRule);
}

function validTimezone(timezone: string): boolean {
  if (!timezone.trim() || timezone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
    return true;
  } catch {
    return false;
  }
}

export function calendarReminderPreferencesValid(
  preferences: CalendarReminderPreferences,
): boolean {
  const quiet = preferences.quiet_hours;
  const tags = preferences.categories.map(({ tag }) =>
    tag.trim().toLowerCase(),
  );
  return (
    validRules(preferences.default_timed_rules) &&
    validRules(preferences.default_all_day_rules) &&
    preferences.categories.length <= 50 &&
    preferences.categories.every(
      ({ tag, rules }) =>
        tag.trim().length > 0 && tag.length <= 64 && validRules(rules),
    ) &&
    new Set(tags).size === tags.length &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(quiet.start) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(quiet.end) &&
    validTimezone(quiet.timezone)
  );
}

export function calendarPreferenceChanges(
  preferences: CalendarReminderPreferences,
): CalendarReminderPreferenceChanges {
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
  };
}
