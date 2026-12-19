import type {
  CalendarDate,
  CalendarId,
  CalendarInstant,
  CalendarLocalDateTime,
  CalendarTimezone,
} from "./calendar-core";

export type CalendarDisplayPreset = "today" | "week" | "month";
export type CalendarDisplayPolicy = {
  preset: CalendarDisplayPreset;
  orientation: "auto" | "landscape" | "portrait";
  font_scale: "normal" | "large" | "extra_large";
  member_ids: CalendarId[];
  layers: Array<"events" | "chore_counts">;
  theme: "day" | "night" | "auto";
  sleep_schedule: {
    enabled: boolean;
    start: string;
    end: string;
    timezone: CalendarTimezone;
  };
  rotate_presets: CalendarDisplayPreset[];
  chime: boolean;
};
export type CalendarPublicDisplayPolicy = Omit<
  CalendarDisplayPolicy,
  "member_ids"
>;
export type CalendarDisplay = {
  id: CalendarId;
  version: number;
  name: string;
  status: "active" | "stale" | "revoked";
  policy: CalendarDisplayPolicy;
  policy_version: number;
  last_contact_at: CalendarInstant | null;
  credential_expires_at: CalendarInstant | null;
};
export type CalendarDisplayFeedItem = {
  id: CalendarId;
  original_occurrence_key: string;
  start: CalendarLocalDateTime | CalendarDate;
  end: CalendarLocalDateTime | CalendarDate;
  all_day: boolean;
  safe_label: string;
  member_accents: string[];
};
export type CalendarDisplayFeed = {
  generated_at: CalendarInstant;
  valid_until: CalendarInstant;
  credential_expires_at: CalendarInstant;
  household_date: CalendarDate;
  timezone: CalendarTimezone;
  preset: CalendarDisplayPreset;
  policy: CalendarPublicDisplayPolicy;
  policy_version: number;
  items: CalendarDisplayFeedItem[];
  chore_counts?: Array<{ date: CalendarDate; count: number }>;
};
export type CalendarDisplayPairStartRequest = {
  device_name: string;
  device_challenge: string;
  capabilities: {
    orientations: Array<"landscape" | "portrait">;
    wake_lock: boolean;
    fullscreen: boolean;
  };
};
export type CalendarDisplayPairStartResponse = {
  pairing_id: CalendarId;
  user_code: string;
  verification_path: "/calendar/displays/pair";
  expires_at: CalendarInstant;
  poll_interval_seconds: number;
};
export type CalendarDisplayPairPollRequest = {
  pairing_id: CalendarId;
  device_challenge: string;
};
export type CalendarDisplayPairPollResponse =
  | { status: "pending"; poll_after_seconds: number }
  | { status: "approved"; exchange_token: string; expires_at: CalendarInstant };
export type CalendarDisplayPairExchangeRequest =
  CalendarDisplayPairPollRequest & {
    exchange_token: string;
  };
export type CalendarDisplayPairExchangeResponse = {
  display_id: CalendarId;
  credential_expires_at: CalendarInstant;
  policy_version: number;
};
export type CalendarDisplayFeedRequest = {
  display_id: CalendarId;
  known_policy_version?: number;
  if_none_match?: string;
};
export type CalendarDisplayFeedResponse = {
  feed: CalendarDisplayFeed;
  etag: string;
  refresh_after_seconds: number;
  credential_expires_at: CalendarInstant;
};

export type CalendarDisplayPairingDetails = {
  pairing_id: CalendarId;
  code: string;
  device_name: string;
  expires_at: CalendarInstant;
  expected_challenge: string;
  preview: Omit<CalendarDisplayFeed, "policy"> & {
    policy: CalendarDisplayPolicy;
  };
};

export type CalendarDisplayNotModified = {
  not_modified: true;
  etag: string;
  policy_version: number;
  credential_expires_at: CalendarInstant;
  refresh_after_seconds: number;
};

export const CALENDAR_DISPLAY_RESPONSE_HEADERS = {
  policyVersion: "X-Calendar-Display-Policy-Version",
  credentialExpiresAt: "X-Calendar-Display-Credential-Expires-At",
  refreshAfter: "X-Calendar-Display-Refresh-After",
} as const;

type CalendarDisplayHeaderReader = {
  get(name: string): string | null;
};

function positiveInteger(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function validInstant(value: string | null): value is CalendarInstant {
  return (
    value !== null && value.length > 0 && Number.isFinite(Date.parse(value))
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

export function parseCalendarDisplayNotModified(
  headers: CalendarDisplayHeaderReader,
): CalendarDisplayNotModified | null {
  const etag = headers.get("ETag");
  const policyVersion = positiveInteger(
    headers.get(CALENDAR_DISPLAY_RESPONSE_HEADERS.policyVersion),
  );
  const credentialExpiresAt = headers.get(
    CALENDAR_DISPLAY_RESPONSE_HEADERS.credentialExpiresAt,
  );
  const refreshAfter = positiveInteger(
    headers.get(CALENDAR_DISPLAY_RESPONSE_HEADERS.refreshAfter),
  );
  if (
    etag === null ||
    etag.length === 0 ||
    policyVersion === null ||
    !validInstant(credentialExpiresAt) ||
    refreshAfter === null ||
    refreshAfter > 300
  ) {
    return null;
  }
  return {
    not_modified: true,
    etag,
    policy_version: policyVersion,
    credential_expires_at: credentialExpiresAt,
    refresh_after_seconds: refreshAfter,
  };
}

export function hasValidCalendarDisplayFeedMetadata(
  value: unknown,
): value is CalendarDisplayFeedResponse {
  const response = record(value);
  const feed = record(response?.feed);
  if (response === null || feed === null) return false;
  const etag = response.etag;
  const policyVersion = feed.policy_version;
  const refreshAfter = response.refresh_after_seconds;
  const generatedAt = feed.generated_at;
  const validUntil = feed.valid_until;
  const feedCredentialExpiresAt = feed.credential_expires_at;
  const credentialExpiresAt = response.credential_expires_at;
  return (
    typeof etag === "string" &&
    etag.length > 0 &&
    typeof policyVersion === "number" &&
    Number.isSafeInteger(policyVersion) &&
    policyVersion > 0 &&
    typeof refreshAfter === "number" &&
    Number.isSafeInteger(refreshAfter) &&
    refreshAfter > 0 &&
    refreshAfter <= 300 &&
    typeof generatedAt === "string" &&
    validInstant(generatedAt) &&
    typeof validUntil === "string" &&
    validInstant(validUntil) &&
    typeof feedCredentialExpiresAt === "string" &&
    validInstant(feedCredentialExpiresAt) &&
    typeof credentialExpiresAt === "string" &&
    validInstant(credentialExpiresAt) &&
    feedCredentialExpiresAt === credentialExpiresAt
  );
}

export function calendarDisplayNeedsFullRefresh(
  authorizationDeadline: number,
  now: number,
  refreshAfterSeconds: number,
): boolean {
  if (
    !Number.isFinite(authorizationDeadline) ||
    !Number.isFinite(now) ||
    !Number.isSafeInteger(refreshAfterSeconds) ||
    refreshAfterSeconds <= 0
  ) {
    return true;
  }
  return (
    now + Math.max(10, refreshAfterSeconds) * 2_000 >= authorizationDeadline
  );
}

export type CalendarDisplayQrRequest = { verification_origin: string };
