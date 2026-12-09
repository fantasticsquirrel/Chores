import { describe, expect, it, vi } from "vitest";

import type { RequestOptions } from "./client-core";
import type {
  ParentToday,
  TodaySection,
  TodaySectionKey,
} from "./models/today";
import { createParentTodayController } from "./today";

type PendingRequest = {
  section: TodaySectionKey | undefined;
  options: RequestOptions | undefined;
  resolve(value: ParentToday): void;
  reject(reason: unknown): void;
};

function createRequestHarness() {
  const pending: PendingRequest[] = [];
  const request = vi.fn(
    (section?: TodaySectionKey, options?: RequestOptions) =>
      new Promise<ParentToday>((resolve, reject) => {
        pending.push({ section, options, resolve, reject });
      }),
  );
  return { pending, request };
}

function ok(count: number, label = `count-${count}`): TodaySection {
  return {
    status: "ok",
    count,
    samples: [{ id: count, label, child_id: null, count }],
  };
}

function snapshot(
  sections: ParentToday["sections"],
  overrides: Partial<Omit<ParentToday, "sections">> = {},
): ParentToday {
  return {
    date: "2026-12-09",
    timezone: "Europe/Berlin",
    next_day_at: "2026-12-09T23:00:00Z",
    sections,
    household: { active_children: 2, total_owed_cents: 725 },
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("parent today controller", () => {
  it("drops old contents for a full refresh and ignores overlapping stale results", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    const listener = vi.fn();
    controller.subscribe(listener);

    void controller.refresh();
    pending[0].resolve(snapshot({ due: ok(2) }));
    await settle();
    expect(controller.getSnapshot().data?.sections.due).toEqual(ok(2));

    void controller.refresh();
    expect(controller.getSnapshot()).toEqual({
      data: null,
      loading: true,
      error: null,
      retrying: {},
    });
    const stale = pending[1];

    void controller.refresh();
    expect(stale.options?.signal?.aborted).toBe(true);
    pending[2].resolve(snapshot({ due: ok(4) }));
    await settle();
    stale.resolve(snapshot({ due: ok(99) }));
    await settle();

    expect(controller.getSnapshot().data?.sections.due).toEqual(ok(4));
    expect(listener).toHaveBeenCalled();
  });

  it("runs retries for different sections independently and merges only each target", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    pending[0].resolve(
      snapshot({
        approvals: { status: "unavailable" },
        due: ok(3),
        inbox: { status: "unavailable" },
      }),
    );
    await settle();

    void controller.retry("approvals");
    void controller.retry("inbox");
    expect(controller.getSnapshot().retrying).toEqual({
      approvals: true,
      inbox: true,
    });
    expect(pending[1].options?.signal?.aborted).toBe(false);
    expect(pending[2].options?.signal?.aborted).toBe(false);

    pending[1].resolve(
      snapshot({ approvals: ok(5, "Five approvals") }, { household: null }),
    );
    await settle();
    expect(controller.getSnapshot().retrying).toEqual({ inbox: true });
    expect(controller.getSnapshot().data).toMatchObject({
      household: { active_children: 2, total_owed_cents: 725 },
      sections: { approvals: ok(5, "Five approvals"), due: ok(3) },
    });

    pending[2].resolve(
      snapshot({ inbox: ok(1, "Unread message") }, { household: null }),
    );
    await settle();
    expect(controller.getSnapshot().retrying).toEqual({});
    expect(controller.getSnapshot().data?.sections).toEqual({
      approvals: ok(5, "Five approvals"),
      due: ok(3),
      inbox: ok(1, "Unread message"),
    });
  });

  it("lets a newer retry of the same section supersede the older one", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    pending[0].resolve(snapshot({ approvals: { status: "unavailable" } }));
    await settle();

    void controller.retry("approvals");
    const stale = pending[1];
    void controller.retry("approvals");
    expect(stale.options?.signal?.aborted).toBe(true);

    pending[2].resolve(snapshot({ approvals: ok(2) }, { household: null }));
    await settle();
    stale.resolve(snapshot({ approvals: ok(98) }, { household: null }));
    await settle();
    expect(controller.getSnapshot().data?.sections.approvals).toEqual(ok(2));
  });

  it("changes only the failed retry section to unavailable", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    pending[0].resolve(
      snapshot({ approvals: ok(4), due: ok(3), inbox: ok(2) }),
    );
    await settle();

    void controller.retry("approvals");
    pending[1].reject(new Error("approvals offline"));
    await settle();

    expect(controller.getSnapshot()).toEqual({
      data: snapshot({
        approvals: { status: "unavailable" },
        due: ok(3),
        inbox: ok(2),
      }),
      loading: false,
      error: null,
      retrying: {},
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("uses a due retry as the authoritative household summary", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    pending[0].resolve(snapshot({ due: ok(3), inbox: ok(1) }));
    await settle();

    void controller.retry("due");
    pending[1].resolve(
      snapshot(
        { due: ok(1) },
        { household: { active_children: 1, total_owed_cents: 0 } },
      ),
    );
    await settle();

    expect(controller.getSnapshot().data).toMatchObject({
      sections: { due: ok(1), inbox: ok(1) },
      household: { active_children: 1, total_owed_cents: 0 },
    });
  });

  it("turns an omitted targeted section into one authoritative full refresh", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    pending[0].resolve(
      snapshot({ approvals: ok(2), homeschool: ok(1), inbox: ok(4) }),
    );
    await settle();

    void controller.retry("homeschool");
    pending[1].resolve(snapshot({}, { household: null }));
    await settle();

    expect(pending.map(({ section }) => section)).toEqual([
      undefined,
      "homeschool",
      undefined,
    ]);
    expect(controller.getSnapshot()).toEqual({
      data: null,
      loading: true,
      error: null,
      retrying: {},
    });

    pending[2].resolve(snapshot({ due: ok(1) }, { household: null }));
    await settle();
    expect(controller.getSnapshot().data).toEqual(
      snapshot({ due: ok(1) }, { household: null }),
    );
    expect(request).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["date", { date: "2026-12-10" }],
    ["timezone", { timezone: "America/New_York" }],
  ] as const)(
    "refreshes the full snapshot once when a retry returns a different %s",
    async (_label, changedMetadata) => {
      const { pending, request } = createRequestHarness();
      const controller = createParentTodayController(request);
      void controller.refresh();
      pending[0].resolve(snapshot({ inbox: ok(1) }));
      await settle();

      void controller.retry("inbox");
      pending[1].resolve(
        snapshot({ inbox: ok(9) }, { household: null, ...changedMetadata }),
      );
      await settle();

      expect(pending.map(({ section }) => section)).toEqual([
        undefined,
        "inbox",
        undefined,
      ]);
      expect(controller.getSnapshot().data).toBeNull();
      pending[2].resolve(
        snapshot({ due: ok(2) }, { household: null, ...changedMetadata }),
      );
      await settle();
      expect(controller.getSnapshot().data).toEqual(
        snapshot({ due: ok(2) }, { household: null, ...changedMetadata }),
      );
      expect(request).toHaveBeenCalledTimes(3);
    },
  );

  it.each([401, 403])(
    "clears and invalidates every request after a %s response",
    async (status) => {
      const { pending, request } = createRequestHarness();
      const controller = createParentTodayController(request);
      void controller.refresh();
      pending[0].resolve(snapshot({ approvals: ok(1), inbox: ok(2) }));
      await settle();

      void controller.retry("approvals");
      void controller.retry("inbox");
      const staleInbox = pending[2];
      pending[1].reject({ status });
      await settle();

      expect(staleInbox.options?.signal?.aborted).toBe(true);
      expect(controller.getSnapshot()).toEqual({
        data: null,
        loading: false,
        error: null,
        retrying: {},
      });
      staleInbox.resolve(snapshot({ inbox: ok(99) }, { household: null }));
      await settle();
      expect(controller.getSnapshot().data).toBeNull();
    },
  );

  it("clears a previously loaded snapshot when a full refresh is forbidden", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    pending[0].resolve(snapshot({ due: ok(2), inbox: ok(1) }));
    await settle();

    void controller.refresh();
    pending[1].reject({ status: 403 });
    await settle();

    expect(controller.getSnapshot()).toEqual({
      data: null,
      loading: false,
      error: null,
      retrying: {},
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not loop when an automatic authoritative refresh fails", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    pending[0].resolve(snapshot({ homeschool: ok(1) }));
    await settle();

    void controller.retry("homeschool");
    pending[1].resolve(snapshot({}, { household: null }));
    await settle();
    pending[2].reject(new Error("offline"));
    await settle();

    expect(request).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot()).toEqual({
      data: null,
      loading: false,
      error: "offline",
      retrying: {},
    });
  });

  it("clear aborts and invalidates work while leaving the controller reusable", async () => {
    const { pending, request } = createRequestHarness();
    const controller = createParentTodayController(request);
    void controller.refresh();
    const stale = pending[0];

    controller.clear();
    expect(stale.options?.signal?.aborted).toBe(true);
    expect(controller.getSnapshot()).toEqual({
      data: null,
      loading: false,
      error: null,
      retrying: {},
    });
    stale.resolve(snapshot({ due: ok(99) }));
    await settle();
    expect(controller.getSnapshot().data).toBeNull();

    void controller.refresh();
    pending[1].resolve(snapshot({ due: ok(1) }));
    await settle();
    expect(controller.getSnapshot().data?.sections.due).toEqual(ok(1));
  });
});
