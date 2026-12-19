import { describe, expect, it, vi } from "vitest";

import { collectCalendarPages } from "./calendarPaging";

describe("collectCalendarPages", () => {
  it("loads consecutive cursors and removes duplicate items", async () => {
    const load = vi.fn(async (cursor?: string) => cursor
      ? { items: [{ id: "one" }, { id: "two" }], next: null }
      : { items: [{ id: "one" }], next: "next" });

    const result = await collectCalendarPages({
      getItems: (page) => page.items,
      getNextCursor: (page) => page.next,
      itemKey: (item) => item.id,
      load,
    });

    expect(result.items.map((item) => item.id)).toEqual(["one", "two"]);
    expect(result.complete).toBe(true);
    expect(load).toHaveBeenNthCalledWith(2, "next");
  });

  it("fails closed with an actionable partial result for repeated cursors", async () => {
    const result = await collectCalendarPages({
      getItems: (page: { items: Array<{ id: string }>; next: string | null }) => page.items,
      getNextCursor: (page) => page.next,
      itemKey: (item) => item.id,
      load: async () => ({ items: [{ id: "one" }], next: "same" }),
    });

    expect(result.complete).toBe(false);
    expect(result.issue).toMatch(/repeated a cursor/i);
  });

  it.each([401, 403])("preserves a %s denial from a later page", async (status) => {
    const denial = Object.assign(new Error("denied"), { status });
    await expect(collectCalendarPages({
      getItems: (page: { items: Array<{ id: string }>; next: string | null }) => page.items,
      getNextCursor: (page) => page.next,
      itemKey: (item) => item.id,
      load: async (cursor) => {
        if (cursor) throw denial;
        return { items: [{ id: "protected" }], next: "next" };
      },
    })).rejects.toBe(denial);
  });

  it("preserves AbortError from a later page", async () => {
    const aborted = Object.assign(new Error("aborted"), { name: "AbortError" });
    await expect(collectCalendarPages({
      getItems: (page: { items: Array<{ id: string }>; next: string | null }) => page.items,
      getNextCursor: (page) => page.next,
      itemKey: (item) => item.id,
      load: async (cursor) => {
        if (cursor) throw aborted;
        return { items: [{ id: "protected" }], next: "next" };
      },
    })).rejects.toBe(aborted);
  });
});
