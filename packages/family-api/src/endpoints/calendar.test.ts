import { describe, expect, it } from "vitest";

import type {
  BinaryDownload,
  PublicRequestOptions,
  RequestQuery,
  RequestOptions,
} from "../client-core";
import type {
  CalendarEvent,
  CalendarEventChanges,
  CalendarFilter,
  EventWrite,
} from "../models/calendar";
import { FamilyCalendarApiEndpoints } from "./calendar";
import { FamilyCalendarChildRemindersApiEndpoints } from "./calendar-child-reminders";
import { FamilyCalendarDisplayApiEndpoints } from "./calendar-display";
import { FamilyCalendarExportConsentApiEndpoints } from "./calendar-export-consent";

type Call = {
  method: string;
  path: string;
  body?: unknown;
  query?: RequestQuery;
};

class Harness extends FamilyCalendarApiEndpoints {
  calls: Call[] = [];
  lastOptions?: RequestOptions;
  response: unknown = { marker: true };
  publicTransportEnabled = true;
  protected get<T>(
    path: string,
    query?: RequestQuery,
    options?: RequestOptions,
  ): Promise<T> {
    this.lastOptions = options;
    this.calls.push({ method: "GET", path, query });
    return Promise.resolve(this.response as T);
  }
  protected post<T, B>(
    path: string,
    body: B,
    query?: RequestQuery,
    options?: RequestOptions,
  ): Promise<T> {
    this.lastOptions = options;
    this.calls.push({ method: "POST", path, body, query });
    return Promise.resolve(this.response as T);
  }
  protected put<T, B>(path: string, body: B): Promise<T> {
    this.calls.push({ method: "PUT", path, body });
    return Promise.resolve(this.response as T);
  }
  protected patch<T, B>(path: string, body: B): Promise<T> {
    this.calls.push({ method: "PATCH", path, body });
    return Promise.resolve(this.response as T);
  }
  protected delete(path: string, query?: RequestQuery): Promise<void> {
    this.calls.push({ method: "DELETE", path, query });
    return Promise.resolve();
  }
  protected override deleteWithBody<T, B>(path: string, body: B): Promise<T> {
    this.calls.push({ method: "DELETE_BODY", path, body });
    return Promise.resolve(this.response as T);
  }
  protected postNoContent(path: string): Promise<void> {
    this.calls.push({ method: "POST_NO_CONTENT", path });
    return Promise.resolve();
  }
  protected postNoContentWithBody<B>(path: string, body: B): Promise<void> {
    this.calls.push({ method: "POST_NO_CONTENT", path, body });
    return Promise.resolve();
  }
  protected override postMultipart<T>(
    path: string,
    body: FormData,
  ): Promise<T> {
    this.calls.push({ method: "MULTIPART", path, body });
    return Promise.resolve(this.response as T);
  }
  protected override postBinary<B>(
    path: string,
    body: B,
  ): Promise<BinaryDownload> {
    this.calls.push({ method: "POST_BINARY", path, body });
    return Promise.resolve(this.response as BinaryDownload);
  }
  protected override postPublic<T, B>(
    path: string,
    body: B,
    options?: PublicRequestOptions,
  ): Promise<T> {
    if (!this.publicTransportEnabled) {
      return super.postPublic<T, B>(path, body, options);
    }
    this.calls.push({ method: "POST_PUBLIC", path, body });
    return Promise.resolve(this.response as T);
  }
  protected override postPublicNoContent<B>(
    path: string,
    body: B,
  ): Promise<void> {
    this.calls.push({ method: "POST_PUBLIC_NO_CONTENT", path, body });
    return Promise.resolve();
  }
  protected override postPublicBinary<B>(
    path: string,
    body: B,
  ): Promise<BinaryDownload> {
    this.calls.push({ method: "POST_PUBLIC_BINARY", path, body });
    return Promise.resolve(this.response as BinaryDownload);
  }
}

const emptyFilter: CalendarFilter = {
  member_ids: [],
  member_match: "any",
  include_visible_to: false,
  layers: ["events"],
  scopes: [],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
};
const event: EventWrite = {
  title: "Library club",
  scope: "selected",
  time: {
    all_day: false,
    start: "2026-12-18T15:30",
    end: "2026-12-18T17:00",
    timezone: "America/Chicago",
  },
  viewer_member_ids: ["child-a"],
  participants: [{ member_id: "child-a", role: "required" }],
  guests: [],
  tags: ["school"],
  busy_mode: "busy",
  recurrence: null,
  transport_legs: [],
  resource_reservations: [],
  reminder_rules: [],
  screen_publication: { mode: "hidden" },
  source_links: [],
};

describe("calendar endpoint transport", () => {
  it("accepts a serialized event whose creator-private reminders are omitted", async () => {
    const api = new Harness();
    const { reminder_rules: _privateReminders, ...publicEvent } = event;
    const redacted: CalendarEvent = {
      ...publicEvent,
      id: "event-redacted",
      version: 2,
      created_by_member_id: "member-creator",
      organizer_member_id: "member-creator",
      status: "confirmed",
      viewers: [{ member_id: "child-a" }],
      participants: [
        {
          member_id: "child-a",
          role: "required",
          response: "needs_action",
        },
      ],
      guests: [],
      transport_legs: [],
      deleted_at: null,
      recoverable_until: null,
      allowed_actions: ["view", "update"],
    };
    api.response = { event: redacted };

    await expect(api.calendarEvent(redacted.id)).resolves.toEqual({
      event: redacted,
    });
  });

  it("publishes the complete Calendar method inventory", () => {
    expect(
      [
        ...Object.getOwnPropertyNames(FamilyCalendarApiEndpoints.prototype),
        ...Object.getOwnPropertyNames(
          FamilyCalendarChildRemindersApiEndpoints.prototype,
        ),
        ...Object.getOwnPropertyNames(
          FamilyCalendarDisplayApiEndpoints.prototype,
        ),
        ...Object.getOwnPropertyNames(
          FamilyCalendarExportConsentApiEndpoints.prototype,
        ),
      ]
        .filter((name) => name !== "constructor")
        .sort(),
    ).toEqual(
      [
        "calendarAvailability",
        "calendarCancel",
        "calendarChildReminderDefaults",
        "calendarChildReminderDefaultsUpdate",
        "calendarCreate",
        "calendarDelete",
        "calendarDisplayApprove",
        "calendarDisplayFeed",
        "calendarDisplayPairExchange",
        "calendarDisplayPairLookup",
        "calendarDisplayPairPoll",
        "calendarDisplayPairQr",
        "calendarDisplayPairStart",
        "calendarDisplayPairing",
        "calendarDisplayRevoke",
        "calendarDisplayUnpair",
        "calendarDisplayUpdate",
        "calendarDisplays",
        "calendarDuplicate",
        "calendarEvent",
        "calendarExport",
        "calendarExportConsent",
        "calendarExportConsentUpdate",
        "calendarImportCommit",
        "calendarImportPreview",
        "calendarLayers",
        "calendarMembers",
        "calendarRange",
        "calendarRecurrenceImpact",
        "calendarRecurrencePreview",
        "calendarReminderDismiss",
        "calendarReminderPreferences",
        "calendarReminderPreferencesUpdate",
        "calendarReminderSnooze",
        "calendarRequest",
        "calendarRequestCreate",
        "calendarRequestDecision",
        "calendarRequestUpdate",
        "calendarRequestWithdraw",
        "calendarRequests",
        "calendarResourceCreate",
        "calendarResourceDelete",
        "calendarResourceUpdate",
        "calendarResources",
        "calendarRestore",
        "calendarRsvp",
        "calendarSearch",
        "calendarTrash",
        "calendarUpdate",
        "calendarViewCreate",
        "calendarViewDelete",
        "calendarViewUpdate",
        "calendarViews",
      ].sort(),
    );
  });

  it("uses the calendar prefix and snake_case repeated-key-ready range query", async () => {
    const api = new Harness();
    await api.calendarMembers();
    await api.calendarRange({
      start: "2026-12-01",
      end: "2027-01-01",
      timezone: "Europe/Berlin",
      filter: {
        ...emptyFilter,
        member_ids: ["a", "b"],
        layers: ["events", "chores"],
      },
      cursor: "opaque",
      limit: 500,
    });
    expect(api.calls).toEqual([
      { method: "GET", path: "/calendar/members", query: undefined },
      {
        method: "GET",
        path: "/calendar/range",
        query: expect.objectContaining({
          start: "2026-12-01",
          end: "2027-01-01",
          timezone: "Europe/Berlin",
          member_id: ["a", "b"],
          layer: ["events", "chores"],
          cursor: "opaque",
          limit: 500,
        }),
      },
    ]);
  });

  it("posts private range text in JSON while retaining every filter", async () => {
    const api = new Harness();
    const controller = new AbortController();
    await api.calendarRange(
      {
        start: "2026-12-01",
        end: "2027-01-01",
        timezone: "Europe/Berlin",
        filter: {
          ...emptyFilter,
          member_ids: ["member-a", "member-b"],
          layers: ["events", "chores"],
          scopes: ["family"],
          tags: ["private-family-tag"],
          statuses: ["confirmed"],
          busy_modes: ["busy"],
          conflict: true,
          location_query: "private family location",
          homeschool_only: true,
          show_completed_chores: true,
        },
        cursor: "opaque-cursor",
        limit: 25,
      },
      { signal: controller.signal },
    );
    expect(api.calls).toEqual([
      {
        method: "POST",
        path: "/calendar/range",
        body: {
          start: "2026-12-01",
          end: "2027-01-01",
          timezone: "Europe/Berlin",
          member_id: ["member-a", "member-b"],
          member_match: "any",
          include_visible_to: false,
          layer: ["events", "chores"],
          scope: ["family"],
          tag: ["private-family-tag"],
          status: ["confirmed"],
          busy_mode: ["busy"],
          conflict: true,
          location_query: "private family location",
          homeschool_only: true,
          show_completed_chores: true,
          cursor: "opaque-cursor",
          limit: 25,
        },
        query: undefined,
      },
    ]);
    expect(api.lastOptions?.signal).toBe(controller.signal);
  });

  it("always posts search text and omits empty arrays from the JSON body", async () => {
    const api = new Harness();
    await api.calendarSearch({
      q: "private search",
      start: "2026-12-01",
      end: "2027-01-01",
      timezone: "Europe/Berlin",
      filter: emptyFilter,
      cursor: "opaque-cursor",
      limit: 100,
    });
    expect(api.calls).toEqual([
      {
        method: "POST",
        path: "/calendar/search",
        body: {
          q: "private search",
          start: "2026-12-01",
          end: "2027-01-01",
          timezone: "Europe/Berlin",
          member_match: "any",
          include_visible_to: false,
          layer: ["events"],
          homeschool_only: false,
          show_completed_chores: false,
          cursor: "opaque-cursor",
          limit: 100,
        },
        query: undefined,
      },
    ]);
  });

  it("posts opaque selected members to the typed source-options endpoint", async () => {
    const api = new Harness();
    await api.calendarSourceOptions({
      kind: "discovery_activity",
      selected_child_member_ids: ["member-a", "member-b"],
    });
    expect(api.calls).toEqual([
      {
        method: "POST",
        path: "/calendar/source-options",
        body: {
          kind: "discovery_activity",
          selected_child_member_ids: ["member-a", "member-b"],
        },
        query: undefined,
      },
    ]);
  });

  it("sends versioned event creates, updates, and occurrence actions", async () => {
    const api = new Harness();
    await api.calendarCreate({ operation_id: "op-1", event });
    await api.calendarUpdate("event/opaque", {
      operation_id: "op-2",
      expected_version: 4,
      edit_scope: "occurrence",
      original_occurrence_key: "original-key",
      changes: { title: "Later club" },
    });
    await api.calendarCancel("event/opaque", {
      operation_id: "op-3",
      expected_version: 5,
      edit_scope: "series",
    });
    expect(api.calls).toEqual([
      {
        method: "POST",
        path: "/calendar/events",
        body: { operation_id: "op-1", event },
        query: undefined,
      },
      {
        method: "PATCH",
        path: "/calendar/events/event%2Fopaque",
        body: expect.objectContaining({
          expected_version: 4,
          original_occurrence_key: "original-key",
        }),
      },
      {
        method: "POST",
        path: "/calendar/events/event%2Fopaque/cancel",
        body: expect.objectContaining({ expected_version: 5 }),
        query: undefined,
      },
    ]);
  });

  it("preserves explicit nullable clears without materializing absent event changes", async () => {
    const api = new Harness();
    const changes: CalendarEventChanges = {
      description: null,
      private_notes: null,
      place: null,
      directions_url: null,
      meeting_url: null,
      color: null,
    };

    await api.calendarUpdate("event-clear", {
      operation_id: "op-clear",
      expected_version: 6,
      edit_scope: "series",
      changes,
    });
    await api.calendarRecurrenceImpact("event-clear", {
      expected_version: 6,
      edit_scope: "series",
      changes,
    });

    const serializedBodies = api.calls.map((call) =>
      JSON.parse(JSON.stringify(call.body)),
    );
    expect(serializedBodies).toEqual([
      {
        operation_id: "op-clear",
        expected_version: 6,
        edit_scope: "series",
        changes,
      },
      {
        expected_version: 6,
        edit_scope: "series",
        changes,
      },
    ]);
    expect(serializedBodies[0].changes).not.toHaveProperty("title");
    expect(serializedBodies[0].changes).not.toHaveProperty("school_link");
    expect(serializedBodies[1].changes).not.toHaveProperty("reminder_rules");
  });

  it("fetches bounded durable calendar trash", async () => {
    const api = new Harness();
    await api.calendarTrash({ cursor: "opaque", limit: 25 });
    expect(api.calls).toEqual([
      {
        method: "GET",
        path: "/calendar/trash",
        query: { cursor: "opaque", limit: 25 },
      },
    ]);
    await expect(api.calendarTrash({ limit: 101 })).rejects.toThrow(
      "Calendar trash limit must be between 1 and 100.",
    );
  });

  it("keeps availability, layers, request decisions, and resources distinct", async () => {
    const api = new Harness();
    await api.calendarLayers({
      start: "2026-12-01",
      end: "2026-12-08",
      timezone: "UTC",
      layers: ["chores", "attendance"],
      member_ids: ["child-a", "child-b"],
      member_match: "together",
    });
    await api.calendarAvailability({
      required_member_ids: ["a"],
      optional_member_ids: [],
      resource_ids: [],
      driver_member_ids: [],
      duration_minutes: 60,
      window_start: "2026-12-18",
      window_end: "2026-12-20",
      timezone: "UTC",
      earliest_local_time: "08:00",
      latest_local_time: "20:00",
      preferred_weekdays: [],
      step_minutes: 15,
      buffer_before_minutes: 0,
      buffer_after_minutes: 0,
    });
    await api.calendarRequestDecision("request-1", {
      operation_id: "op",
      expected_version: 2,
      decision: "approve",
    });
    await api.calendarResources();
    expect(api.calls.map(({ method, path }) => [method, path])).toEqual([
      ["GET", "/calendar/layers"],
      ["POST", "/calendar/availability"],
      ["POST", "/calendar/requests/request-1/decision"],
      ["GET", "/calendar/resources"],
    ]);
    expect(api.calls[0]?.query).toEqual(
      expect.objectContaining({
        member_id: ["child-a", "child-b"],
        member_match: "together",
      }),
    );
  });

  it("uses multipart preview and authenticated POST binary export", async () => {
    const api = new Harness();
    const file = new Blob(["BEGIN:VCALENDAR"], { type: "text/calendar" });
    const form = new FormData();
    form.append("file", file, "plans.ics");
    form.append("operation_id", "op");
    form.append("default_timezone", "UTC");
    await api.calendarImportPreview(form);
    await api.calendarExport({
      operation_id: "export",
      start: "2026-12-01",
      end: "2027-01-01",
      timezone: "UTC",
      filter: emptyFilter,
      include_cancelled: false,
    });
    expect(api.calls[0]).toMatchObject({
      method: "MULTIPART",
      path: "/calendar/imports/preview",
    });
    expect(api.calls[0]?.body).toBeInstanceOf(FormData);
    expect(api.calls[1]).toMatchObject({
      method: "POST_BINARY",
      path: "/calendar/exports",
    });
  });

  it("never routes public display pairing or feed through account POST", async () => {
    const api = new Harness();
    await api.calendarDisplayPairStart({
      device_name: "Kitchen",
      device_challenge: "high-entropy",
      capabilities: {
        orientations: ["landscape"],
        wake_lock: true,
        fullscreen: true,
      },
    });
    await api.calendarDisplayFeed({
      display_id: "display",
      known_policy_version: 2,
    });
    await api.calendarDisplayPairQr({
      verification_origin: "https://family.example",
    });
    await api.calendarDisplayUnpair({ display_id: "display" });
    expect(api.calls.map(({ method, path }) => [method, path])).toEqual([
      ["POST_PUBLIC", "/calendar/display/pair"],
      ["POST_PUBLIC", "/calendar/display/feed"],
      ["POST_PUBLIC_BINARY", "/calendar/display/pair/qr"],
      ["POST_PUBLIC_NO_CONTENT", "/calendar/display/unpair"],
    ]);
  });

  it("looks up a pairing code and exact preview policy in an authenticated POST body", async () => {
    const api = new Harness();
    const policy = {
      preset: "week" as const,
      orientation: "portrait" as const,
      font_scale: "large" as const,
      member_ids: ["child:2"],
      layers: ["events" as const],
      theme: "night" as const,
      sleep_schedule: {
        enabled: true,
        start: "22:00",
        end: "06:30",
        timezone: "Europe/Berlin",
      },
      rotate_presets: ["today" as const, "month" as const],
      chime: true,
    };
    await api.calendarDisplayPairLookup({ user_code: "ABCD1234", policy });
    expect(api.calls).toEqual([
      {
        method: "POST",
        path: "/calendar/displays/pairings/lookup",
        body: { user_code: "ABCD1234", policy },
        query: undefined,
      },
    ]);
  });

  it("fails closed when a platform has not supplied public display transport", async () => {
    const api = new Harness();
    api.publicTransportEnabled = false;
    await expect(
      api.calendarDisplayPairStart({
        device_name: "Kitchen",
        device_challenge: "secret",
        capabilities: { orientations: [], wake_lock: false, fullscreen: false },
      }),
    ).rejects.toThrow("Public JSON transport is not supported");
  });
});
