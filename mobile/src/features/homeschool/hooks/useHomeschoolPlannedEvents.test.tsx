import type {
  CalendarOccurrence,
  CalendarRangeResponse,
} from "@family-manager/family-api/models/calendar";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react-native";

import { apiClient } from "../../../api/client";
import { useHomeschoolPlannedEvents } from "./useHomeschoolPlannedEvents";

function occurrence({
  childId,
  date,
  eventId,
}: {
  childId: number;
  date: string;
  eventId: string;
}): CalendarOccurrence {
  return {
    event_id: eventId,
    original_occurrence_key: `${eventId}-occurrence`,
    title: `Plan ${eventId}`,
    status: "confirmed",
    school_link: {
      student_member_ids: [`member-${childId}`],
      subject_ids: [],
      attendance_backrefs: [
        {
          child_id: childId.toString(),
          date,
          href: `/homeschool?attendance=${date}&child=${childId}`,
          can_view: true,
          can_edit: false,
        },
      ],
    },
  } as unknown as CalendarOccurrence;
}

function page({
  end = "2027-01-10",
  next = null,
  occurrences = [],
  start = "2026-11-29",
  status = "complete",
}: {
  end?: string;
  next?: string | null;
  occurrences?: CalendarOccurrence[];
  start?: string;
  status?: "complete" | "partial";
} = {}): CalendarRangeResponse {
  return {
    occurrences,
    source_summaries: [{ layer: "events", status, count: occurrences.length }],
    coverage: {
      start,
      end,
      timezone: "America/Chicago",
      complete: status === "complete",
    },
    next_cursor: next,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("useHomeschoolPlannedEvents", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("loads all terminal pages with the roster timezone and a 500 item bound", async () => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    const terminalPage = deferred<CalendarRangeResponse>();
    const range = jest
      .spyOn(apiClient, "calendarRange")
      .mockResolvedValueOnce(
        page({
          occurrences: [
            occurrence({ childId: 2, date: "2026-12-20", eventId: "one" }),
            occurrence({ childId: 1, date: "2026-12-20", eventId: "other" }),
          ],
          next: "next-page",
          status: "partial",
        }),
      )
      .mockReturnValueOnce(terminalPage.promise);

    const { result } = renderHook(() =>
      useHomeschoolPlannedEvents({
        actorKey: "7:2:PARENT",
        childId: 2,
        enabled: true,
        yearMonth: "2026-12",
      }),
    );

    await waitFor(() => expect(range).toHaveBeenCalledTimes(2));
    expect(result.current.plans).toEqual([]);
    await act(async () => {
      terminalPage.resolve(
        page({
          occurrences: [
            occurrence({ childId: 2, date: "2026-12-21", eventId: "two" }),
          ],
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.plans).toHaveLength(2));
    expect(result.current.plans.map(({ eventId }) => eventId)).toEqual([
      "one",
      "two",
    ]);
    expect(range).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        start: "2026-11-29",
        end: "2027-01-10",
        timezone: "America/Chicago",
        limit: 500,
        filter: expect.objectContaining({
          homeschool_only: true,
          member_ids: [],
        }),
      }),
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(range).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: "next-page" }),
      expect.anything(),
    );
  });

  it.each([
    ["partial coverage", page({ status: "partial" })],
    [
      "duplicate occurrence",
      page({
        occurrences: [
          occurrence({ childId: 2, date: "2026-12-20", eventId: "same" }),
          occurrence({ childId: 2, date: "2026-12-21", eventId: "same" }),
        ],
      }),
    ],
  ])("fails closed for %s", async (_label, response) => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    jest.spyOn(apiClient, "calendarRange").mockResolvedValue(response);
    const { result } = renderHook(() =>
      useHomeschoolPlannedEvents({
        actorKey: "7:2:PARENT",
        childId: 2,
        enabled: true,
        yearMonth: "2026-12",
      }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.plans).toEqual([]);
  });

  it.each([
    [
      "a missing terminal cursor",
      { ...page(), next_cursor: undefined } as unknown as CalendarRangeResponse,
    ],
    ["an empty cursor", page({ next: "", status: "partial" })],
    ["a whitespace cursor", page({ next: "   ", status: "partial" })],
    [
      "a summary that disagrees with terminal coverage",
      {
        ...page(),
        source_summaries: [{ layer: "events", status: "partial", count: 0 }],
      } as CalendarRangeResponse,
    ],
    ["a different range", page({ start: "2026-11-30" })],
    [
      "a different timezone",
      {
        ...page(),
        coverage: { ...page().coverage, timezone: "Europe/Berlin" },
      } as CalendarRangeResponse,
    ],
  ])("fails closed for %s", async (_label, response) => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    jest.spyOn(apiClient, "calendarRange").mockResolvedValue(response);
    const { result } = renderHook(() =>
      useHomeschoolPlannedEvents({
        actorKey: "7:2:PARENT",
        childId: 2,
        enabled: true,
        yearMonth: "2026-12",
      }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.plans).toEqual([]);
  });

  it.each([
    ["failure", new Error("offline")],
    ["403", Object.assign(new Error("Forbidden"), { status: 403 })],
  ])(
    "publishes no first-page plans after a second-page %s",
    async (_label, error) => {
      jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
        members: [],
        timezone: "America/Chicago",
        default_member_id: "parent",
      });
      jest
        .spyOn(apiClient, "calendarRange")
        .mockResolvedValueOnce(
          page({
            occurrences: [
              occurrence({
                childId: 2,
                date: "2026-12-20",
                eventId: "partial",
              }),
            ],
            next: "next-page",
            status: "partial",
          }),
        )
        .mockRejectedValueOnce(error);
      const { result } = renderHook(() =>
        useHomeschoolPlannedEvents({
          actorKey: "7:2:PARENT",
          childId: 2,
          enabled: true,
          yearMonth: "2026-12",
        }),
      );
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.plans).toEqual([]);
    },
  );

  it("hides prior plans immediately and ignores a late response after a student switch", async () => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    const oldResponse = deferred<CalendarRangeResponse>();
    jest
      .spyOn(apiClient, "calendarRange")
      .mockReturnValueOnce(oldResponse.promise)
      .mockResolvedValueOnce(
        page({
          occurrences: [
            occurrence({ childId: 2, date: "2026-12-22", eventId: "new" }),
          ],
        }),
      );
    const { result, rerender } = renderHook<
      ReturnType<typeof useHomeschoolPlannedEvents>,
      { childId: number }
    >(
      ({ childId }) =>
        useHomeschoolPlannedEvents({
          actorKey: "7:2:PARENT",
          childId,
          enabled: true,
          yearMonth: "2026-12",
        }),
      { initialProps: { childId: 1 } },
    );
    await waitFor(() =>
      expect(apiClient.calendarRange).toHaveBeenCalledTimes(1),
    );

    rerender({ childId: 2 });
    expect(result.current.plans).toEqual([]);
    await waitFor(() => expect(result.current.plans[0]?.eventId).toBe("new"));
    await act(async () => {
      oldResponse.resolve(
        page({
          occurrences: [
            occurrence({ childId: 1, date: "2026-12-20", eventId: "old" }),
          ],
        }),
      );
      await Promise.resolve();
    });
    expect(result.current.plans.map(({ eventId }) => eventId)).toEqual(["new"]);
  });

  it("clears a complete month immediately when a later month is denied", async () => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    jest
      .spyOn(apiClient, "calendarRange")
      .mockResolvedValueOnce(
        page({
          occurrences: [
            occurrence({ childId: 2, date: "2026-12-20", eventId: "old" }),
          ],
        }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error("Forbidden"), { status: 403 }),
      );
    const { result, rerender } = renderHook<
      ReturnType<typeof useHomeschoolPlannedEvents>,
      { yearMonth: string }
    >(
      ({ yearMonth }) =>
        useHomeschoolPlannedEvents({
          actorKey: "7:2:PARENT",
          childId: 2,
          enabled: true,
          yearMonth,
        }),
      { initialProps: { yearMonth: "2026-12" } },
    );
    await waitFor(() => expect(result.current.plans).toHaveLength(1));

    rerender({ yearMonth: "2027-01" });
    expect(result.current.plans).toEqual([]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.plans).toEqual([]);
  });

  it("stops after twenty non-terminal pages and publishes no partial plans", async () => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    const range = jest
      .spyOn(apiClient, "calendarRange")
      .mockImplementation(async (_request, _options) =>
        page({
          next: `cursor-${range.mock.calls.length}`,
          status: "partial",
        }),
      );
    const { result } = renderHook(() =>
      useHomeschoolPlannedEvents({
        actorKey: "7:2:PARENT",
        childId: 2,
        enabled: true,
        yearMonth: "2026-12",
      }),
    );
    await waitFor(() => expect(range).toHaveBeenCalledTimes(20));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.plans).toEqual([]);
  });

  it("rejects a repeated page cursor without publishing either page", async () => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    const range = jest
      .spyOn(apiClient, "calendarRange")
      .mockResolvedValue(page({ next: "repeated", status: "partial" }));
    const { result } = renderHook(() =>
      useHomeschoolPlannedEvents({
        actorKey: "7:2:PARENT",
        childId: 2,
        enabled: true,
        yearMonth: "2026-12",
      }),
    );
    await waitFor(() => expect(range).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.plans).toEqual([]);
  });

  it("clears old-household plans and hides the new household immediately on revoke", async () => {
    jest.spyOn(apiClient, "calendarMembers").mockResolvedValue({
      members: [],
      timezone: "America/Chicago",
      default_member_id: "parent",
    });
    const range = jest
      .spyOn(apiClient, "calendarRange")
      .mockResolvedValueOnce(
        page({
          occurrences: [
            occurrence({ childId: 2, date: "2026-12-20", eventId: "old" }),
          ],
        }),
      )
      .mockResolvedValueOnce(
        page({
          occurrences: [
            occurrence({ childId: 2, date: "2026-12-21", eventId: "new" }),
          ],
        }),
      );
    const { result, rerender } = renderHook<
      ReturnType<typeof useHomeschoolPlannedEvents>,
      { actorKey: string; enabled: boolean }
    >(
      ({ actorKey, enabled }) =>
        useHomeschoolPlannedEvents({
          actorKey,
          childId: 2,
          enabled,
          yearMonth: "2026-12",
        }),
      { initialProps: { actorKey: "7:2:PARENT", enabled: true } },
    );
    await waitFor(() => expect(result.current.plans[0]?.eventId).toBe("old"));

    rerender({ actorKey: "8:9:PARENT", enabled: true });
    expect(result.current.plans).toEqual([]);
    await waitFor(() => expect(result.current.plans[0]?.eventId).toBe("new"));

    rerender({ actorKey: "8:9:PARENT", enabled: false });
    expect(result.current.plans).toEqual([]);
    expect(range).toHaveBeenCalledTimes(2);
  });

  it("does not call Calendar while the module integration is disabled", () => {
    const members = jest.spyOn(apiClient, "calendarMembers");
    const range = jest.spyOn(apiClient, "calendarRange");
    const { result } = renderHook(() =>
      useHomeschoolPlannedEvents({
        actorKey: "7:2:PARENT",
        childId: 2,
        enabled: false,
        yearMonth: "2026-12",
      }),
    );
    expect(result.current.plans).toEqual([]);
    expect(members).not.toHaveBeenCalled();
    expect(range).not.toHaveBeenCalled();
  });
});
