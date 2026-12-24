import { describe, expect, it, vi } from "vitest";

import {
  attendanceNavigationFromHref,
  resolveAttendanceNavigation,
} from "./attendanceNavigation";

const DATE = "2026-12-18";

describe("attendance navigation relative-route contract", () => {
  it.each([
    "/homeschool?attendance=2026-12-18&child=22",
    "/homeschool?child=22&attendance=2026-12-18",
    "/chore/homeschool?attendance=2026-12-18&child=22",
    "/chore/homeschool?child=22&attendance=2026-12-18",
  ])("accepts a canonical attendance destination: %s", (href) => {
    expect(attendanceNavigationFromHref({ date: DATE, href })).toEqual({
      childId: 22,
      date: DATE,
    });
  });

  it("accepts a real leap day and the largest safe numeric child", () => {
    expect(
      attendanceNavigationFromHref({
        date: "2024-02-29",
        href: "/homeschool?attendance=2024-02-29&child=9007199254740991",
      }),
    ).toEqual({ childId: Number.MAX_SAFE_INTEGER, date: "2024-02-29" });
  });

  it("parses the native route without consulting a host URL implementation", () => {
    const forbiddenUrl = vi.fn(function forbiddenUrl() {
      throw new Error("host URL parsing is forbidden for native routes");
    });
    vi.stubGlobal("URL", forbiddenUrl);

    let result: ReturnType<typeof attendanceNavigationFromHref>;
    try {
      result = attendanceNavigationFromHref({
        date: DATE,
        href: "/homeschool?attendance=2026-12-18&child=22",
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(forbiddenUrl).not.toHaveBeenCalled();
    expect(result).toEqual({ childId: 22, date: DATE });
  });

  it("preserves a valid direct navigation intent that intentionally has no href", () => {
    expect(resolveAttendanceNavigation({ childId: "22", date: DATE })).toEqual({
      childId: 22,
      date: DATE,
    });
  });

  it.each([42, { path: "/homeschool" }])(
    "rejects a non-string href wire value without throwing: %#",
    (href) => {
      let result: ReturnType<typeof attendanceNavigationFromHref>;

      expect(() => {
        result = attendanceNavigationFromHref({
          date: DATE,
          href,
        } as unknown as Parameters<typeof attendanceNavigationFromHref>[0]);
      }).not.toThrow();
      expect(result!).toBeNull();
    },
  );

  it.each([
    { childId: ["22"], date: DATE },
    { childId: 22, date: DATE },
    { childId: "22", date: [DATE] },
  ])("rejects malformed direct-intent wire values: %#", (intent) => {
    expect(
      resolveAttendanceNavigation(
        intent as unknown as Parameters<typeof resolveAttendanceNavigation>[0],
      ),
    ).toBeNull();
  });

  it.each([
    ["duplicate child", "/homeschool?attendance=2026-12-18&child=22&child=22"],
    [
      "conflicting child",
      "/homeschool?attendance=2026-12-18&child=22&child=33",
    ],
    [
      "duplicate attendance",
      "/homeschool?attendance=2026-12-18&attendance=2026-12-18&child=22",
    ],
    [
      "conflicting attendance",
      "/homeschool?attendance=2026-12-18&attendance=2026-12-19&child=22",
    ],
    [
      "extra field",
      "/homeschool?attendance=2026-12-18&child=22&source=calendar",
    ],
    ["empty field", "/homeschool?attendance=2026-12-18&child=22&"],
    ["fragment", "/homeschool?attendance=2026-12-18&child=22#editor"],
    ["encoded child", "/homeschool?attendance=2026-12-18&child=%32%32"],
    ["encoded attendance", "/homeschool?attendance=2026%2D12%2D18&child=22"],
    ["path traversal", "/chore/../homeschool?attendance=2026-12-18&child=22"],
    ["backslash path", "/chore\\homeschool?attendance=2026-12-18&child=22"],
    ["path control", "/home\tschool?attendance=2026-12-18&child=22"],
    ["query control", "/homeschool?attendance=2026-12-18&child=2\n2"],
    [
      "external URL",
      "https://example.test/homeschool?attendance=2026-12-18&child=22",
    ],
    [
      "scheme-relative URL",
      "//example.test/homeschool?attendance=2026-12-18&child=22",
    ],
    ["wrong path", "/homeschool/attendance?attendance=2026-12-18&child=22"],
    ["missing child", "/homeschool?attendance=2026-12-18"],
    ["missing attendance", "/homeschool?child=22"],
    ["field without equals", "/homeschool?attendance=2026-12-18&child"],
    [
      "field with repeated equals",
      "/homeschool?attendance=2026-12-18&child=22=33",
    ],
    ["zero child", "/homeschool?attendance=2026-12-18&child=0"],
    ["leading-zero child", "/homeschool?attendance=2026-12-18&child=022"],
    [
      "unsafe child",
      "/homeschool?attendance=2026-12-18&child=9007199254740992",
    ],
    ["impossible date", "/homeschool?attendance=2026-02-29&child=22"],
  ])("rejects %s", (_label, href) => {
    expect(attendanceNavigationFromHref({ date: DATE, href })).toBeNull();
  });

  it.each(["0000-12-18", "2026-02-29", "2026-04-31", "2026-13-01"])(
    "rejects a matching but non-calendar date: %s",
    (date) => {
      expect(
        attendanceNavigationFromHref({
          date,
          href: `/homeschool?attendance=${date}&child=22`,
        }),
      ).toBeNull();
    },
  );

  it.each(["2000-02-29", "2400-02-29"])(
    "accepts a leap day in a year divisible by 400: %s",
    (date) => {
      expect(
        attendanceNavigationFromHref({
          date,
          href: `/homeschool?attendance=${date}&child=22`,
        }),
      ).toEqual({ childId: 22, date });
    },
  );

  it.each(["1900-02-29", "2100-02-29"])(
    "rejects a leap day in a non-leap century: %s",
    (date) => {
      expect(
        attendanceNavigationFromHref({
          date,
          href: `/homeschool?attendance=${date}&child=22`,
        }),
      ).toBeNull();
    },
  );

  it.each([
    {
      childId: "22",
      date: DATE,
      href: "/homeschool?attendance=2026-12-18&child=33",
    },
    {
      childId: "22",
      date: DATE,
      href: "/homeschool?attendance=2026-12-19&child=22",
    },
    {
      childId: "calendar-member-uuid",
      date: DATE,
      href: "/homeschool?attendance=2026-12-18&child=22",
    },
    { childId: "22", date: DATE, href: "" },
  ])("rejects crossed or malformed resolved intents %#", (intent) => {
    expect(resolveAttendanceNavigation(intent)).toBeNull();
  });
});
