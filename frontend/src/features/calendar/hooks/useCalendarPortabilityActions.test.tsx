import type { CalendarIcsImportPreview } from "@family-manager/family-api";
import { initialCalendarImportReview } from "@family-manager/family-api/models/calendar-import-review";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";

import { ApiClientError, apiClient } from "../../../api";
import { AuthContext } from "../../../auth/context";
import { useCalendarPortabilityActions } from "./useCalendarPortabilityActions";

const preview: CalendarIcsImportPreview = {
  id: "preview-1",
  expires_at: "2026-12-18T23:00:00Z",
  timezone_choices_required: [],
  skipped: [],
  items: [
    {
      id: "new-1",
      title: "Plan",
      source_tzid: null,
      time: {
        all_day: true,
        start: "2026-12-20",
        end: "2026-12-21",
        timezone: "Europe/Berlin",
      },
      recurrence: null,
      exception_count: 0,
      duplicate: false,
      conflict_count: 0,
      warnings: [],
      action: "create",
    },
  ],
};

function wrapper({ children }: { children: ReactNode }) {
  return (
    <AuthContext.Provider
      value={{
        status: "authenticated",
        user: {
          id: 1,
          household_id: 1,
          email: "parent@example.test",
          role: "PARENT",
          is_household_owner: false,
          child_id: null,
        },
        moduleKeys: ["calendar"],
        manageableModuleKeys: ["calendar"],
        setAuthenticatedSession: vi.fn(),
        refreshModuleAccess: vi.fn(),
        clearSession: vi.fn(),
        logout: vi.fn(),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

function context() {
  return {
    filter: {
      member_ids: ["child:2"],
      member_match: "only" as const,
      include_visible_to: false,
      layers: ["events" as const],
      scopes: ["personal" as const],
      tags: ["school"],
      statuses: ["confirmed" as const],
      busy_modes: ["busy" as const],
      conflict: true,
      location_query: "library",
      homeschool_only: true,
      show_completed_chores: false,
    },
    importPreview: preview,
    importReview: initialCalendarImportReview(preview),
    importTimezoneChoices: {},
    range: { start: "2026-12-18", end: "2026-12-25" },
    timezone: "Europe/Berlin",
    loadRange: vi.fn().mockResolvedValue(undefined),
    onAccessChanged: vi.fn(),
    setActionError: vi.fn(),
    setActionMessage: vi.fn(),
    setBusyAction: vi.fn(),
    setImportPreview: vi.fn(),
    setImportReview: vi.fn(),
    setImportTimezoneChoices: vi.fn(),
  } satisfies Parameters<typeof useCalendarPortabilityActions>[0];
}

describe("useCalendarPortabilityActions", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reuses the same operation ID when an identical import commit is retried", async () => {
    vi.spyOn(apiClient, "calendarImportCommit")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        result: {
          created_event_ids: ["event-1"],
          updated_event_ids: [],
          skipped_count: 0,
        },
        operation_id: "server",
        replayed: false,
        affected_dates: ["2026-12-20"],
      });
    const c = context();
    const { result } = renderHook(() => useCalendarPortabilityActions(c), {
      wrapper,
    });
    await act(() => result.current.commitImport());
    await act(() => result.current.commitImport());
    const calls = vi.mocked(apiClient.calendarImportCommit).mock.calls;
    expect(calls[0]?.[1].operation_id).toBe(calls[1]?.[1].operation_id);
    expect(calls[0]?.[1].selections).toEqual([
      { item_id: "new-1", action: "create", publish: false },
    ]);
  });

  it("fails safely and reloads access after a changed grant", async () => {
    vi.spyOn(apiClient, "calendarImportCommit").mockRejectedValue(
      new ApiClientError(403, "Forbidden", { error: { code: "forbidden" } }),
    );
    const c = context();
    const { result } = renderHook(() => useCalendarPortabilityActions(c), {
      wrapper,
    });
    await act(() => result.current.commitImport());
    expect(c.onAccessChanged).toHaveBeenCalledOnce();
    expect(c.setActionError).toHaveBeenLastCalledWith(
      expect.stringContaining("Nothing was imported"),
    );
  });

  it("confirms export and sends the exact active narrowing filter", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(apiClient, "calendarExport").mockResolvedValue({
      bytes: new ArrayBuffer(2),
      content_type: "text/calendar",
      filename: "plans.ics",
    });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:calendar");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      () => undefined,
    );
    const c = context();
    const { result } = renderHook(() => useCalendarPortabilityActions(c), {
      wrapper,
    });
    await act(() => result.current.exportCalendar());
    expect(apiClient.calendarExport).toHaveBeenCalledWith(
      expect.objectContaining({ filter: c.filter }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("does not treat revoked child export consent as total Calendar access loss", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(apiClient, "calendarExport").mockRejectedValue(
      new ApiClientError(403, "Consent required", {
        error: {
          code: "export_consent_required",
          message: "Consent required",
        },
      }),
    );
    const c = context();
    const { result } = renderHook(() => useCalendarPortabilityActions(c), {
      wrapper,
    });
    await act(() => result.current.exportCalendar());
    expect(c.onAccessChanged).not.toHaveBeenCalled();
    expect(c.setActionError).toHaveBeenLastCalledWith(
      expect.stringContaining("Consent required"),
    );
  });

  it("does not download an export response owned by the previous account", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const createUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:calendar");
    let activeUser = {
      id: 1,
      household_id: 1,
      email: "first@example.test",
      role: "CHILD" as const,
      is_household_owner: false,
      child_id: 10,
    };
    let resolveExport:
      | ((value: {
          bytes: ArrayBuffer;
          content_type: string;
          filename: string;
        }) => void)
      | null = null;
    const pending = new Promise<{
      bytes: ArrayBuffer;
      content_type: string;
      filename: string;
    }>((resolve) => {
      resolveExport = resolve;
    });
    vi.spyOn(apiClient, "calendarExport").mockImplementation(() => pending);
    function accountWrapper({ children }: { children: ReactNode }) {
      return (
        <AuthContext.Provider
          value={{
            status: "authenticated",
            user: activeUser,
            moduleKeys: ["calendar"],
            manageableModuleKeys: ["calendar"],
            setAuthenticatedSession: vi.fn(),
            refreshModuleAccess: vi.fn(),
            clearSession: vi.fn(),
            logout: vi.fn(),
          }}
        >
          {children}
        </AuthContext.Provider>
      );
    }
    const c = context();
    const { result, rerender } = renderHook(
      () => useCalendarPortabilityActions(c),
      { wrapper: accountWrapper },
    );
    let exportTask: Promise<void> | null = null;
    act(() => {
      exportTask = result.current.exportCalendar();
    });
    await vi.waitFor(() => expect(apiClient.calendarExport).toHaveBeenCalled());
    activeUser = {
      ...activeUser,
      id: 2,
      household_id: 2,
      email: "second@example.test",
      child_id: 20,
    };
    rerender();
    await act(async () => {
      resolveExport?.({
        bytes: new ArrayBuffer(1),
        content_type: "text/calendar",
        filename: "old.ics",
      });
      await pending;
      await exportTask;
    });
    expect(createUrl).not.toHaveBeenCalled();
  });
});
