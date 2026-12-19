import { describe, expect, it } from "vitest";

import {
  attendanceNavigationFromHref,
  resolveAttendanceNavigation,
} from "./attendanceNavigation";

describe("native attendance navigation", () => {
  it("resolves the numeric child query separately from the attendance date", () => {
    expect(
      resolveAttendanceNavigation({
        childId: "22",
        date: "2026-12-18",
        href: "/homeschool?attendance=2026-12-18&child=22",
      }),
    ).toEqual({ childId: 22, date: "2026-12-18" });
  });

  it("maps an attendance layer href without treating its Calendar member UUID as a child ID", () => {
    expect(
      attendanceNavigationFromHref({
        date: "2026-12-18",
        href: "/homeschool?attendance=2026-12-18&child=22",
      }),
    ).toEqual({ childId: 22, date: "2026-12-18" });
  });

  it.each([
    {
      childId: "calendar-member-uuid",
      date: "2026-12-18",
      href: "/homeschool?attendance=2026-12-18&child=22",
    },
    {
      childId: "22",
      date: "2026-12-18",
      href: "/homeschool?attendance=2026-12-18&child=33",
    },
    {
      childId: "22",
      date: "2026-12-18",
      href: "/homeschool?attendance=2026-12-19&child=22",
    },
    {
      childId: "22",
      date: "not-a-date",
      href: "/homeschool?attendance=not-a-date&child=22",
    },
    {
      childId: "22",
      date: "2026-12-18",
      href: "https://attacker.example/homeschool?attendance=2026-12-18&child=22",
    },
  ])("rejects malformed or crossed selections %#", (intent) => {
    expect(resolveAttendanceNavigation(intent)).toBeNull();
  });
});
