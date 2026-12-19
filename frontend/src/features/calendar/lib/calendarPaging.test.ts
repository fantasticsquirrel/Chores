import { ApiClientError } from "../../../api";
import {
  collectCalendarPages,
  hasCompleteTerminalCoverage,
} from "./calendarPaging";

describe("collectCalendarPages", () => {
  it.each([401, 403])("preserves a %s denial from a later page", async (status) => {
    const denial = new ApiClientError(status, "denied", null);
    await expect(collectCalendarPages({
      load: async (cursor) => {
        if (cursor) throw denial;
        return { items: [{ id: "protected" }], next_cursor: "next" };
      },
      pageItems: (page) => page,
      itemKey: (item) => item.id,
    })).rejects.toBe(denial);
  });

  it("preserves AbortError from a later page", async () => {
    const aborted = Object.assign(new Error("aborted"), { name: "AbortError" });
    await expect(collectCalendarPages({
      load: async (cursor) => {
        if (cursor) throw aborted;
        return { items: [{ id: "protected" }], next_cursor: "next" };
      },
      pageItems: (page) => page,
      itemKey: (item) => item.id,
    })).rejects.toBe(aborted);
  });

  it("uses cursor exhaustion and terminal coverage for a real multipage range", () => {
    expect(hasCompleteTerminalCoverage({
      complete: true,
      pages: [
        { coverage: { complete: false } },
        { coverage: { complete: true } },
      ],
    })).toBe(true);
    expect(hasCompleteTerminalCoverage({
      complete: true,
      pages: [
        { coverage: { complete: false } },
        { coverage: { complete: false } },
      ],
    })).toBe(false);
    expect(hasCompleteTerminalCoverage({
      complete: false,
      pages: [{ coverage: { complete: true } }],
    })).toBe(false);
  });
});
