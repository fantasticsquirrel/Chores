import {
  attendancePlansForDate,
  attendanceTargetFromHref,
  attendanceViewTarget,
  safeCalendarReturnTarget,
} from "./attendanceNavigation";

describe("attendance navigation", () => {
  it("keeps an authorized numeric child, date, and Calendar return context", () => {
    expect(
      attendanceTargetFromHref({
        href: "/homeschool?attendance=2026-12-18&child=22",
        date: "2026-12-18",
        childId: "22",
        returnTo:
          "/calendar?date=2026-12-18&event=event-b&occurrence=moved-b&members=child-b",
      }),
    ).toBe(
      "/homeschool?attendance=2026-12-18&child=22&return=%2Fcalendar%3Fdate%3D2026-12-18%26event%3Devent-b%26occurrence%3Dmoved-b%26members%3Dchild-b",
    );
  });

  it.each([
    "https://attacker.example/homeschool?attendance=2026-12-18&child=22",
    "//attacker.example/homeschool?attendance=2026-12-18&child=22",
    "/homeschool?attendance=2026-12-19&child=22",
    "/homeschool?attendance=2026-12-18&child=33",
    "/homeschool?attendance=2026-02-31&child=22",
    "/homeschool?attendance=2026-12-18&child=member-uuid",
  ])("rejects unsafe or mismatched handoff %s", (href) => {
    expect(
      attendanceTargetFromHref({
        href,
        date: "2026-12-18",
        childId: "22",
        returnTo: "/calendar",
      }),
    ).toBeNull();
  });

  it("accepts only the in-app Calendar route as a return target", () => {
    expect(safeCalendarReturnTarget("/calendar?date=2026-12-18")).toBe(
      "/calendar?date=2026-12-18",
    );
    expect(safeCalendarReturnTarget("//attacker.example/calendar")).toBeNull();
    expect(safeCalendarReturnTarget("/parent/children")).toBeNull();
  });

  it("builds only canonical local view routes for a student and day", () => {
    expect(attendanceViewTarget("2027-01-02", "22")).toBe(
      "/homeschool?attendance=2027-01-02&child=22&mode=view",
    );
    expect(attendanceViewTarget("2027-02-31", "22")).toBeNull();
    expect(attendanceViewTarget("2027-01-02", "member-uuid")).toBeNull();
  });

  it("rejects denied, cancelled, incomplete, crossed, and duplicate plans", () => {
    const occurrence = {
      event_id: "event-b",
      event_version: 1,
      original_occurrence_key: "moved-b",
      original_start_local: "2027-01-01T22:00",
      display_start: "2027-01-01T22:00",
      display_end: "2027-01-03T00:00",
      display_start_date: "2027-01-01",
      display_end_date_exclusive: "2027-01-03",
      timezone: "UTC",
      all_day: false,
      title: "Overnight study",
      scope: "selected" as const,
      status: "confirmed" as const,
      busy_mode: "busy" as const,
      tags: [],
      participant_member_ids: [],
      viewer_member_ids: [],
      driver_member_ids: [],
      has_conflict: false,
      source_kinds: ["event" as const],
      school_link: {
        student_member_ids: [],
        subject_ids: [],
        attendance_backrefs: [
          {
            child_id: "22",
            date: "2027-01-02",
            href: "/homeschool?attendance=2027-01-02&child=22",
            can_view: true,
            can_edit: false,
          },
        ],
      },
      allowed_actions: ["view" as const],
    };
    expect(
      attendancePlansForDate(
        [
          occurrence,
          occurrence,
          { ...occurrence, event_id: "cancelled", status: "cancelled" },
          {
            ...occurrence,
            event_id: "denied",
            school_link: {
              ...occurrence.school_link,
              attendance_backrefs: [
                {
                  ...occurrence.school_link.attendance_backrefs[0],
                  can_view: false,
                },
              ],
            },
          },
          { ...occurrence, event_id: "" },
          {
            ...occurrence,
            event_id: "crossed",
            school_link: {
              ...occurrence.school_link,
              attendance_backrefs: [
                {
                  ...occurrence.school_link.attendance_backrefs[0],
                  href: "/homeschool?attendance=2027-01-02&child=33",
                },
              ],
            },
          },
        ],
        "22",
        "2027-01-02",
      ),
    ).toEqual([
      {
        occurrence,
        target:
          "/calendar?event=event-b&occurrence=moved-b&return=%2Fhomeschool%3Fattendance%3D2027-01-02%26child%3D22%26mode%3Dview",
      },
    ]);
  });
});
