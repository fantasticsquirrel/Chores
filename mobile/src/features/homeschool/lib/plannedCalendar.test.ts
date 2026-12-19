import type { CalendarOccurrence } from "@family-manager/family-api/models/calendar";
import { describe, expect, it } from "vitest";

import {
  homeschoolCalendarGridRange,
  plannedEventsForStudent,
} from "./plannedCalendar";

function occurrence(
  overrides: Partial<CalendarOccurrence> = {},
): CalendarOccurrence {
  return {
    event_id: "event-1",
    original_occurrence_key: "occurrence-1",
    title: "Museum visit",
    status: "confirmed",
    school_link: {
      student_member_ids: ["opaque-calendar-member"],
      subject_ids: [],
      attendance_backrefs: [
        {
          child_id: "2",
          date: "2026-12-20",
          href: "/homeschool?attendance=2026-12-20&child=2",
          can_view: true,
          can_edit: false,
        },
      ],
    },
    ...overrides,
  } as CalendarOccurrence;
}

describe("native Homeschool planned Calendar projection", () => {
  it("uses the complete visible six-week household-day grid", () => {
    expect(homeschoolCalendarGridRange("2026-12")).toEqual({
      start: "2026-11-29",
      end: "2027-01-10",
    });
  });

  it("uses numeric authorized backref dates without member-ID or start-date fallback", () => {
    const plans = plannedEventsForStudent({
      childId: "2",
      start: "2026-11-29",
      end: "2027-01-10",
      occurrences: [
        occurrence(),
        occurrence({
          event_id: "overnight",
          original_occurrence_key: "overnight-key",
          title: "Overnight camp",
          school_link: {
            student_member_ids: ["2"],
            subject_ids: [],
            attendance_backrefs: [
              {
                child_id: "2",
                date: "2026-12-21",
                href: "/homeschool?attendance=2026-12-21&child=2",
                can_view: true,
                can_edit: false,
              },
              {
                child_id: "1",
                date: "2026-12-20",
                href: "/homeschool?attendance=2026-12-20&child=1",
                can_view: true,
                can_edit: true,
              },
            ],
          },
        }),
        occurrence({ event_id: "cancelled", status: "cancelled" }),
      ],
    });

    expect(plans).toEqual([
      {
        childId: 2,
        date: "2026-12-20",
        eventId: "event-1",
        originalOccurrenceKey: "occurrence-1",
        title: "Museum visit",
      },
      {
        childId: 2,
        date: "2026-12-21",
        eventId: "overnight",
        originalOccurrenceKey: "overnight-key",
        title: "Overnight camp",
      },
    ]);
  });

  it("does not trust malformed, denied or cross-child backrefs", () => {
    expect(
      plannedEventsForStudent({
        childId: "2",
        start: "2026-11-29",
        end: "2027-01-10",
        occurrences: [
          occurrence({
            school_link: {
              student_member_ids: [],
              subject_ids: [],
              attendance_backrefs: [
                {
                  child_id: "2",
                  date: "2026-12-20",
                  href: "/homeschool?attendance=2026-12-20&child=1",
                  can_view: true,
                  can_edit: true,
                },
                {
                  child_id: "2",
                  date: "2026-12-20",
                  href: "/homeschool?attendance=2026-12-20&child=2",
                  can_view: false,
                  can_edit: true,
                },
              ],
            },
          }),
        ],
      }),
    ).toEqual([]);
  });
});
