export interface NativePushConfigResponse {
  enabled: boolean;
}
export type NativePushPlatform = "android" | "ios";
export type ExpoPushToken =
  | `ExpoPushToken[${string}]`
  | `ExponentPushToken[${string}]`;
export interface NativePushSubscriptionCreate {
  token: ExpoPushToken;
  platform: NativePushPlatform;
}
// Deliberately excludes token and user/session/household identifiers.
export interface NativePushSubscriptionResponse {
  id: number;
  platform: NativePushPlatform;
  enabled: boolean;
}
export interface NativePushSubscriptionListResponse {
  items: NativePushSubscriptionResponse[];
}

export type DirectAlertModule = "calendar" | "chores";

export interface DirectAlert {
  key: string;
  module: DirectAlertModule;
  due_ms: number;
  expires_ms: number;
}

export interface DirectAlertSnapshot {
  version: 1;
  user_id: number;
  household_id: number;
  binding: string;
  now_ms: number;
  valid_until_ms: number;
  enabled: DirectAlertModule[];
  alerts: DirectAlert[];
}

export interface NotificationItem {
  id: number;
  module_key: string;
  category: string;
  severity: string;
  title: string;
  body: string;
  link_url: string;
  read_at: string | null;
  created_at: string;
  expires_at: string | null;
  link_metadata?: {
    notification_id: number;
    module_key: "calendar";
    link:
      | { kind: "calendar_home" }
      | {
          kind: "calendar_event";
          event_id: string;
          original_occurrence_key?: string;
        }
      | { kind: "calendar_request"; request_id: string }
      | null;
    reminder?: { id: string; expires_at: string; series: boolean };
  } | null;
}

export interface NotificationListResponse {
  items: NotificationItem[];
  unread_count: number;
}

export interface NotificationSettings {
  in_app_enabled: boolean;
  push_enabled: boolean;
  daily_digest_enabled: boolean;
  daily_digest_time: string;
  due_soon_enabled: boolean;
  due_soon_hours: number;
  approval_notifications_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  browser_push_enabled?: boolean;
  native_push_enabled?: boolean;
}

export type NotificationSettingsByModule = Record<string, NotificationSettings>;

export type NotificationSettingUpdate = Partial<NotificationSettings>;

export interface NotificationSettingResponse {
  module_key: string;
  settings: NotificationSettings;
}

export interface PushConfigResponse {
  vapid_public_key: string;
}

export interface PushSubscriptionCreate {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  device_label?: string;
}

export interface PushSubscriptionResponse {
  id: number;
  endpoint: string;
  device_label: string;
  enabled: boolean;
  created_at: string;
  last_seen_at: string;
}
