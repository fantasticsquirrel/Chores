import type {
  CalendarEvent,
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, useLocation, useSearchParams } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiClientError, apiClient } from "../../../api";
import { useCalendarEventDetail } from "./useCalendarEventDetail";
import { useCalendarPlanActions } from "./useCalendarPlanActions";

type DetailResponse = Awaited<ReturnType<typeof apiClient.calendarEvent>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function event(id: string, title: string): CalendarEvent {
  return {
    id,
    version: 1,
    created_by_member_id: "parent-1",
    organizer_member_id: "parent-1",
    scope: "family",
    title,
    tags: [],
    status: "confirmed",
    busy_mode: "busy",
    time: {
      all_day: false,
      start: "2027-01-08T14:00",
      end: "2027-01-08T15:00",
      timezone: "Europe/Berlin",
    },
    recurrence: null,
    viewers: [],
    participants: [],
    guests: [],
    transport_legs: [],
    resource_reservations: [],
    screen_publication: { mode: "title" },
    source_links: [],
    deleted_at: null,
    recoverable_until: null,
    allowed_actions: ["view"],
  };
}

function occurrence(
  eventId: string,
  occurrenceKey: string,
  title = occurrenceKey,
): CalendarOccurrence {
  return {
    event_id: eventId,
    event_version: 1,
    original_occurrence_key: occurrenceKey,
    original_start_local: occurrenceKey,
    display_start: occurrenceKey,
    display_end: occurrenceKey,
    display_start_date: occurrenceKey.slice(0, 10),
    display_end_date_exclusive: occurrenceKey.slice(0, 10),
    timezone: "Europe/Berlin",
    all_day: false,
    title,
    scope: "family",
    status: "confirmed",
    busy_mode: "busy",
    tags: [],
    participant_member_ids: [],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    allowed_actions: ["view"],
  };
}

const firstOccurrence = occurrence("event-a", "2027-01-08T14:00");
const secondOccurrence = occurrence("event-b", "2027-01-09T14:00");
const recurringSecondOccurrence = occurrence("event-a", "2027-01-15T14:00");
const ignoreAccessLoss = () => undefined;

function DetailHarness({
  handleAccessLoss = ignoreAccessLoss,
  initiallyLoaded = true,
}: {
  handleAccessLoss?: () => void;
  initiallyLoaded?: boolean;
}) {
  const [membersLoaded, setMembersLoaded] = useState(initiallyLoaded);
  const [renderCount, setRenderCount] = useState(0);
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const detail = useCalendarEventDetail({
    handleAccessLoss,
    membersLoaded,
    searchParams,
  });
  const actions = useCalendarPlanActions({
    anchor: "2027-01-08",
    canParentManage: false,
    canWrite: false,
    editor: null,
    filter: {} as CalendarFilter,
    filterBlocked: false,
    members: [] as CalendarMember[],
    mode: "week",
    range: { start: "2027-01-04", end: "2027-01-18" },
    role: "CHILD",
    search: "",
    timeFormat: "12h",
    timezone: "Europe/Berlin",
    viewName: "",
    weekStart: "MO",
    loadRange: vi.fn().mockResolvedValue(undefined),
    loadSidebar: vi.fn().mockResolvedValue(undefined),
    refreshModuleAccess: vi.fn().mockResolvedValue(undefined),
    updateRoute: vi.fn(),
    setActionError: vi.fn(),
    setActionMessage: vi.fn(),
    setBusyAction: vi.fn(),
    setBusyRequestId: vi.fn(),
    setDetailError: detail.setDetailError,
    setDetailLoading: detail.setDetailLoading,
    setEditorBusy: vi.fn(),
    setEditorError: vi.fn(),
    setFilter: vi.fn().mockReturnValue(false),
    setModeState: vi.fn(),
    setRequestConflict: vi.fn(),
    setSearchParams,
    setSearchResults: vi.fn(),
    setSearching: vi.fn(),
    setSelectedEvent: detail.setSelectedEvent,
    setSelectedOccurrence: detail.setSelectedOccurrence,
    setSelectedRequest: vi.fn(),
    setTimeFormat: vi.fn(),
    setViewName: vi.fn(),
    setViews: vi.fn(),
    setWeekStart: vi.fn(),
    onAccessLoss: handleAccessLoss,
  });

  function navigateDirect(next: CalendarOccurrence) {
    setSearchParams((current) => {
      const updated = new URLSearchParams(current);
      updated.set("event", next.event_id);
      updated.set("occurrence", next.original_occurrence_key);
      return updated;
    });
  }

  return (
    <>
      <button onClick={() => void actions.openOccurrence(firstOccurrence)}>
        Open A
      </button>
      <button onClick={() => void actions.openOccurrence(secondOccurrence)}>
        Open B
      </button>
      <button
        onClick={() => void actions.openOccurrence(recurringSecondOccurrence)}
      >
        Open recurring B
      </button>
      <button onClick={() => navigateDirect(secondOccurrence)}>
        Navigate B
      </button>
      <button onClick={actions.closeDetail}>Close</button>
      <button onClick={() => setMembersLoaded(true)}>Load members</button>
      <button onClick={() => setRenderCount((current) => current + 1)}>
        Benign rerender
      </button>
      <output data-testid="event">
        {detail.selectedEvent?.title ?? "none"}
      </output>
      <output data-testid="occurrence">
        {detail.selectedOccurrence?.original_occurrence_key ?? "none"}
      </output>
      <output data-testid="loading">{String(detail.detailLoading)}</output>
      <output data-testid="error">{detail.detailError ?? "none"}</output>
      <output data-testid="location">{location.search}</output>
      <output data-testid="renders">{renderCount}</output>
    </>
  );
}

function renderHarness(
  initialEntry = "/calendar",
  props: Parameters<typeof DetailHarness>[0] = {},
) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <DetailHarness {...props} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("calendar event detail ownership", () => {
  it("uses one route-owned read while preserving the selected occurrence shell", async () => {
    const request = deferred<DetailResponse>();
    const read = vi
      .spyOn(apiClient, "calendarEvent")
      .mockReturnValue(request.promise);
    renderHarness();

    fireEvent.click(screen.getByRole("button", { name: "Open A" }));

    expect(screen.getByTestId("occurrence")).toHaveTextContent(
      firstOccurrence.original_occurrence_key,
    );
    expect(screen.getByTestId("event")).toHaveTextContent("none");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(read).toHaveBeenCalledWith(
      "event-a",
      firstOccurrence.original_occurrence_key,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    request.resolve({
      event: event("event-a", "First"),
      occurrence: firstOccurrence,
    });
    await waitFor(() =>
      expect(screen.getByTestId("event")).toHaveTextContent("First"),
    );
  });

  it.each([
    ["different events", secondOccurrence, "Open B"],
    [
      "dates in one recurring event",
      recurringSecondOccurrence,
      "Open recurring B",
    ],
  ])(
    "never commits stale A after switching %s",
    async (_name, next, button) => {
      const requests = [deferred<DetailResponse>(), deferred<DetailResponse>()];
      vi.spyOn(apiClient, "calendarEvent")
        .mockReturnValueOnce(requests[0].promise)
        .mockReturnValueOnce(requests[1].promise);
      renderHarness();

      fireEvent.click(screen.getByRole("button", { name: "Open A" }));
      await waitFor(() =>
        expect(apiClient.calendarEvent).toHaveBeenCalledTimes(1),
      );
      fireEvent.click(screen.getByRole("button", { name: button }));
      await waitFor(() =>
        expect(apiClient.calendarEvent).toHaveBeenCalledTimes(2),
      );

      requests[1].resolve({
        event: event(next.event_id, "Current B"),
        occurrence: next,
      });
      await waitFor(() =>
        expect(screen.getByTestId("event")).toHaveTextContent("Current B"),
      );
      requests[0].resolve({
        event: event("event-a", "Stale A"),
        occurrence: firstOccurrence,
      });
      await waitFor(() =>
        expect(screen.getByTestId("loading")).toHaveTextContent("false"),
      );
      expect(screen.getByTestId("event")).toHaveTextContent("Current B");
      expect(screen.getByTestId("occurrence")).toHaveTextContent(
        next.original_occurrence_key,
      );
    },
  );

  it("does not reopen after close when the owned read settles late", async () => {
    const request = deferred<DetailResponse>();
    vi.spyOn(apiClient, "calendarEvent").mockReturnValue(request.promise);
    renderHarness();
    fireEvent.click(screen.getByRole("button", { name: "Open A" }));
    await waitFor(() =>
      expect(apiClient.calendarEvent).toHaveBeenCalledTimes(1),
    );

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    request.resolve({
      event: event("event-a", "Late A"),
      occurrence: firstOccurrence,
    });

    await waitFor(() =>
      expect(screen.getByTestId("location")).not.toHaveTextContent("event="),
    );
    expect(screen.getByTestId("event")).toHaveTextContent("none");
    expect(screen.getByTestId("occurrence")).toHaveTextContent("none");
  });

  it("removes stale authority when direct navigation fails", async () => {
    const requests = [deferred<DetailResponse>(), deferred<DetailResponse>()];
    vi.spyOn(apiClient, "calendarEvent")
      .mockReturnValueOnce(requests[0].promise)
      .mockReturnValueOnce(requests[1].promise);
    renderHarness(
      `/calendar?event=event-a&occurrence=${encodeURIComponent(firstOccurrence.original_occurrence_key)}`,
    );
    requests[0].resolve({
      event: event("event-a", "Loaded A"),
      occurrence: firstOccurrence,
    });
    await waitFor(() =>
      expect(screen.getByTestId("event")).toHaveTextContent("Loaded A"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Navigate B" }));
    await waitFor(() =>
      expect(apiClient.calendarEvent).toHaveBeenCalledTimes(2),
    );
    expect(screen.getByTestId("event")).toHaveTextContent("none");
    expect(screen.getByTestId("occurrence")).toHaveTextContent("none");
    requests[1].reject(new Error("detail unavailable"));

    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent(
        "detail unavailable",
      ),
    );
    expect(screen.getByTestId("event")).toHaveTextContent("none");
    expect(screen.getByTestId("occurrence")).toHaveTextContent("none");
  });

  it.each([401, 403])("revokes detail access after a %s", async (status) => {
    const request = deferred<DetailResponse>();
    vi.spyOn(apiClient, "calendarEvent").mockReturnValue(request.promise);
    const handleAccessLoss = vi.fn();
    renderHarness("/calendar?event=private-event", { handleAccessLoss });

    request.reject(new ApiClientError(status, "Forbidden", null));

    await waitFor(() => expect(handleAccessLoss).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("event")).toHaveTextContent("none");
    expect(screen.getByTestId("occurrence")).toHaveTextContent("none");
  });

  it("loads attendance deep links once without disturbing return navigation", async () => {
    const request = deferred<DetailResponse>();
    const read = vi
      .spyOn(apiClient, "calendarEvent")
      .mockReturnValue(request.promise);
    const returnTarget = "/homeschool?attendance=2027-01-08&child=2&mode=view";
    renderHarness(
      `/calendar?event=attendance-event&occurrence=2027-01-08&return=${encodeURIComponent(returnTarget)}`,
    );

    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(read).toHaveBeenCalledWith(
      "attendance-event",
      "2027-01-08",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByTestId("location")).toHaveTextContent(
      `return=${encodeURIComponent(returnTarget)}`,
    );
  });

  it("keeps session and benign-rerender guards around the route owner", async () => {
    const request = deferred<DetailResponse>();
    const read = vi
      .spyOn(apiClient, "calendarEvent")
      .mockReturnValue(request.promise);
    renderHarness("/calendar?event=event-a", { initiallyLoaded: false });
    expect(read).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Load members" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    request.resolve({ event: event("event-a", "Loaded once") });
    await waitFor(() =>
      expect(screen.getByTestId("event")).toHaveTextContent("Loaded once"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Benign rerender" }));

    expect(screen.getByTestId("event")).toHaveTextContent("Loaded once");
    expect(read).toHaveBeenCalledTimes(1);
  });
});
