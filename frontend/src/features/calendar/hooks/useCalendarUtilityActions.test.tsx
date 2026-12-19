import type { CalendarReminderPreferences } from "@family-manager/family-api";
import { act, renderHook } from "@testing-library/react";

import { ApiClientError, apiClient } from "../../../api";
import { useCalendarUtilityActions } from "./useCalendarUtilityActions";

vi.mock("../../../auth/useAuth", () => ({
  useAuth: () => ({ user: { household_id: 7, id: 11 } }),
}));

const preferences: CalendarReminderPreferences = {
  version: 7,
  default_timed_rules: [
    { kind: "offset", amount: 10, unit: "minutes", channels: ["in_app"] },
  ],
  default_all_day_rules: [{ kind: "none", channels: ["in_app"] }],
  categories: [],
  invitations: true,
  upcoming: true,
  request_decisions: false,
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

function context() {
  return {
    editor: null,
    filter: {
      member_ids: [],
      member_match: "any" as const,
      include_visible_to: false,
      layers: ["events" as const],
      scopes: [],
      tags: [],
      statuses: [],
      busy_modes: [],
      homeschool_only: false,
      show_completed_chores: false,
    },
    importPreview: null,
    importReview: {},
    importTimezoneChoices: {},
    pairingCode: "",
    pairingDetails: null,
    pairingPolicy: null,
    pairingDeviceName: "",
    pairingPreviewCurrent: false,
    pairingApprovalConfirmed: false,
    preferences,
    range: { start: "2026-12-18", end: "2026-12-19" },
    selectedOccurrence: null,
    timezone: "Europe/Berlin",
    undoDelete: null,
    restoreWritable: true,
    restoreAuthorityKey: "7:11",
    closeDetail: vi.fn(),
    loadRange: vi.fn().mockResolvedValue(undefined),
    onAccessChanged: vi.fn(),
    setActionError: vi.fn(),
    setActionMessage: vi.fn(),
    setBusyAction: vi.fn(),
    setDisplays: vi.fn(),
    setEditor: vi.fn(),
    setEditorBusy: vi.fn(),
    setEditorError: vi.fn(),
    setImportPreview: vi.fn(),
    setImportReview: vi.fn(),
    setImportTimezoneChoices: vi.fn(),
    setPairingCode: vi.fn(),
    setPairingDetails: vi.fn(),
    setPairingPolicy: vi.fn(),
    setPairingDeviceName: vi.fn(),
    setPairingPreviewCurrent: vi.fn(),
    setPairingApprovalConfirmed: vi.fn(),
    setPreferences: vi.fn(),
    setSelectedEvent: vi.fn(),
    setUndoDelete: vi.fn(),
  } satisfies Parameters<typeof useCalendarUtilityActions>[0];
}

describe("useCalendarUtilityActions reminder preferences", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sends an explicit editable-field allowlist", async () => {
    vi.spyOn(apiClient, "calendarReminderPreferencesUpdate").mockResolvedValue({
      result: { ...preferences, version: 8 },
      operation_id: "saved",
      replayed: false,
      affected_dates: [],
    });
    const c = context();
    const { result } = renderHook(() => useCalendarUtilityActions(c));
    await act(() => result.current.savePreferences());
    expect(apiClient.calendarReminderPreferencesUpdate).toHaveBeenCalledWith({
      operation_id: expect.any(String),
      expected_version: 7,
      changes: expect.objectContaining({
        default_timed_rules: preferences.default_timed_rules,
        quiet_hours: preferences.quiet_hours,
      }),
    });
    const changes = vi.mocked(apiClient.calendarReminderPreferencesUpdate).mock
      .calls[0][0].changes;
    expect(changes).not.toHaveProperty("channel_states");
    expect(changes).not.toHaveProperty("version");
  });

  it("refreshes the current preferences after a version conflict", async () => {
    const fresh = { ...preferences, version: 9, upcoming: false };
    vi.spyOn(apiClient, "calendarReminderPreferencesUpdate").mockRejectedValue(
      new ApiClientError(409, "Stale settings", {
        error: { code: "stale_version", message: "Stale settings" },
      }),
    );
    vi.spyOn(apiClient, "calendarReminderPreferences").mockResolvedValue({
      preferences: fresh,
    });
    const c = context();
    const { result } = renderHook(() => useCalendarUtilityActions(c));
    await act(() => result.current.savePreferences());
    expect(apiClient.calendarReminderPreferences).toHaveBeenCalledOnce();
    expect(c.setPreferences).toHaveBeenCalledWith(fresh);
    expect(c.setActionError).toHaveBeenLastCalledWith(
      expect.stringContaining("latest settings were loaded"),
    );
  });
});

describe("useCalendarUtilityActions recovery", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps the canonical scoped tombstone identity for immediate undo", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(apiClient, "calendarDelete").mockResolvedValue({
      result: {
        event_id: "detached-occurrence",
        version: 19,
        edit_scope: "occurrence",
        original_occurrence_key: "opaque-key",
        deleted_at: "2026-12-19T10:00:00Z",
        recoverable_until: "2027-01-18T10:00:00Z",
      },
      operation_id: "delete-op",
      replayed: false,
      affected_dates: ["2026-12-19"],
    });
    const c = {
      ...context(),
      selectedOccurrence: {
        event_id: "series-root",
        event_version: 7,
        original_occurrence_key: "opaque-key",
      } as never,
    };
    const { result } = renderHook(() => useCalendarUtilityActions(c));

    await act(() => result.current.deleteEvent());

    expect(c.setUndoDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        restore: {
          event_id: "detached-occurrence",
          expected_version: 19,
          edit_scope: "occurrence",
          original_occurrence_key: "opaque-key",
        },
      }),
    );
  });

  it("restores with the exact returned scope and reuses the operation id on an explicit retry", async () => {
    const restore = vi
      .spyOn(apiClient, "calendarRestore")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        result: {} as never,
        operation_id: "restore-op",
        replayed: false,
        affected_dates: [],
      });
    const c = {
      ...context(),
      undoDelete: {
        restore: {
          event_id: "successor-id",
          expected_version: 23,
          edit_scope: "following" as const,
          original_occurrence_key: "opaque-following-key",
        },
        recoverableUntil: "2027-01-18T10:00:00Z",
        operationId: "stable-restore-op",
      },
    };
    const { result } = renderHook(() => useCalendarUtilityActions(c));

    await act(() => result.current.restoreEvent());
    await act(() => result.current.restoreEvent());

    expect(restore).toHaveBeenNthCalledWith(1, "successor-id", {
      operation_id: "stable-restore-op",
      expected_version: 23,
      edit_scope: "following",
      original_occurrence_key: "opaque-following-key",
    });
    expect(restore.mock.calls[1]).toEqual(restore.mock.calls[0]);
  });

  it("retains an immediate Undo for explicit conflict approval without exposing or auto-sending its token", async () => {
    vi.spyOn(apiClient, "calendarRestore").mockRejectedValue(
      new ApiClientError(409, "review", {
        error: {
          code: "conflict_ack_required",
          message: "Review scheduling risk.",
          conflict_token: "opaque-review-token",
        },
      }),
    );
    const recovery = {
      restore: {
        event_id: "personal-event",
        expected_version: 8,
        edit_scope: "occurrence" as const,
        original_occurrence_key: "personal-key",
      },
      recoverableUntil: "2099-01-18T10:00:00Z",
      operationId: "initial-operation",
    };
    const c = { ...context(), undoDelete: recovery };
    const { result } = renderHook(() => useCalendarUtilityActions(c));

    await act(() => result.current.restoreEvent());

    expect(apiClient.calendarRestore).toHaveBeenCalledTimes(1);
    expect(apiClient.calendarRestore).toHaveBeenCalledWith(
      "personal-event",
      expect.not.objectContaining({
        conflict_acknowledgement_token: expect.anything(),
      }),
    );
    const update = c.setUndoDelete.mock.calls.at(-1)?.[0];
    expect(typeof update).toBe("function");
    expect((update as (value: typeof recovery) => unknown)(recovery)).toEqual(
      expect.objectContaining({
        conflictToken: "opaque-review-token",
        operationId: expect.not.stringMatching("initial-operation"),
      }),
    );
  });

  it("blocks a stale immediate Undo callback while writes are unverified", async () => {
    const restore = vi.spyOn(apiClient, "calendarRestore");
    const c = {
      ...context(),
      restoreWritable: false,
      undoDelete: {
        restore: {
          event_id: "personal-event",
          expected_version: 8,
          edit_scope: "series" as const,
          original_occurrence_key: null,
        },
        recoverableUntil: "2099-01-18T10:00:00Z",
        operationId: "blocked-operation",
      },
    };
    const { result } = renderHook(() => useCalendarUtilityActions(c));
    await act(() => result.current.restoreEvent());
    expect(restore).not.toHaveBeenCalled();
  });
});
