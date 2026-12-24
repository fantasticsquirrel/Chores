import type {
  CalendarAttendanceBackref,
  CalendarLayerItem,
  CalendarOccurrence,
} from "@family-manager/family-api/models/calendar";
import { describe, expect, it } from "vitest";

import { resolveAttendanceNavigation } from "../../homeschool/lib/attendanceNavigation";
import { plannedEventsForStudent } from "../../homeschool/lib/plannedCalendar";
import { attendanceIntent, layerIntent } from "./calendarScreenNavigation";

function occurrence(
  eventId: string,
  originalOccurrenceKey: string,
  attendanceBackrefs: CalendarAttendanceBackref[],
): CalendarOccurrence {
  return {
    event_id: eventId,
    event_version: 1,
    original_occurrence_key: originalOccurrenceKey,
    original_start_local: "2026-12-20T09:00",
    display_start: "2026-12-20T09:00",
    display_end: "2026-12-20T10:00",
    display_start_date: "2026-12-20",
    display_end_date_exclusive: "2026-12-21",
    timezone: "UTC",
    all_day: false,
    title: `Plan ${eventId}`,
    scope: "selected",
    status: "confirmed",
    busy_mode: "busy",
    tags: [],
    participant_member_ids: [],
    viewer_member_ids: [],
    driver_member_ids: [],
    has_conflict: false,
    source_kinds: ["event"],
    school_link: {
      student_member_ids: [
        "opaque-calendar-member-a",
        "opaque-calendar-member-b",
      ],
      subject_ids: [],
      attendance_backrefs: attendanceBackrefs,
    },
    allowed_actions: ["view"],
  };
}

function backref(
  childId: string,
  date: string,
  href: string,
  canView = true,
): CalendarAttendanceBackref {
  return {
    child_id: childId,
    date,
    href,
    can_view: canView,
    can_edit: true,
  };
}

describe("attendance navigation consumers", () => {
  it("keeps the exact occurrence key for Calendar return navigation", () => {
    const item = occurrence("field-trip", "moved-occurrence-key", []);
    const destination = backref(
      "33",
      "2026-12-20",
      "/chore/homeschool?child=33&attendance=2026-12-20",
    );

    const intent = attendanceIntent(item, destination);

    expect(intent).toEqual({
      kind: "attendance",
      childId: "33",
      date: "2026-12-20",
      eventId: "field-trip",
      returnOccurrenceKey: "moved-occurrence-key",
      href: "/chore/homeschool?child=33&attendance=2026-12-20",
    });
    expect(intent?.kind).toBe("attendance");
    if (intent?.kind === "attendance") {
      expect(resolveAttendanceNavigation(intent)).toEqual({
        childId: 33,
        date: "2026-12-20",
      });
    }
  });

  it("rejects denied or cross-wired Calendar attendance destinations", () => {
    const item = occurrence("field-trip", "original-key", []);
    expect(
      attendanceIntent(
        item,
        backref(
          "22",
          "2026-12-20",
          "/homeschool?attendance=2026-12-20&child=22",
          false,
        ),
      ),
    ).toBeNull();

    const crossed = attendanceIntent(
      item,
      backref("22", "2026-12-20", "/homeschool?attendance=2026-12-20&child=33"),
    );
    expect(crossed?.kind).toBe("attendance");
    if (crossed?.kind === "attendance") {
      expect(resolveAttendanceNavigation(crossed)).toBeNull();
    }
  });

  it("takes a layer child from the strict href rather than its member UUID", () => {
    const base: CalendarLayerItem = {
      id: "attendance:1",
      layer: "attendance",
      date: "2026-12-20",
      end_date_exclusive: "2026-12-21",
      title: "Science",
      member_ids: ["opaque-calendar-member"],
      status: "present",
      informational: true,
      href: "/chore/homeschool?child=33&attendance=2026-12-20",
    };

    expect(layerIntent(base)).toEqual({
      kind: "attendance",
      childId: "33",
      date: "2026-12-20",
      href: "/chore/homeschool?child=33&attendance=2026-12-20",
    });
    expect(
      layerIntent({
        ...base,
        href: "/homeschool?attendance=2026-12-20&child=33&child=44",
      }),
    ).toBeNull();
    expect(
      layerIntent({
        ...base,
        href: "/homeschool?attendance=2026-12-20&child=33&source=layer",
      }),
    ).toBeNull();
  });

  it("keeps only valid planned dates for the selected child and occurrence", () => {
    const plans = plannedEventsForStudent({
      childId: "2",
      start: "2026-12-01",
      end: "2027-01-01",
      occurrences: [
        occurrence("camp", "camp-original-key", [
          backref(
            "2",
            "2026-12-20",
            "/homeschool?child=2&attendance=2026-12-20",
          ),
          backref(
            "3",
            "2026-12-20",
            "/homeschool?attendance=2026-12-20&child=3",
          ),
          backref(
            "2",
            "2026-12-21",
            "/chore/homeschool?attendance=2026-12-21&child=2",
          ),
          backref(
            "2",
            "2026-12-22",
            "/homeschool?attendance=2026-12-22&child=2",
            false,
          ),
          backref(
            "2",
            "2026-12-23",
            "/homeschool?attendance=2026-12-23&child=3",
          ),
          backref(
            "2",
            "2026-12-24",
            "/homeschool?attendance=2026-12-25&child=2",
          ),
          backref(
            "2",
            "2026-12-25",
            "/homeschool?attendance=2026-12-25&child=2&source=calendar",
          ),
        ]),
        occurrence("museum", "museum-moved-key", [
          backref(
            "2",
            "2026-12-26",
            "/chore/homeschool?child=2&attendance=2026-12-26",
          ),
        ]),
      ],
    });

    expect(plans).toEqual([
      {
        childId: 2,
        date: "2026-12-20",
        eventId: "camp",
        originalOccurrenceKey: "camp-original-key",
        title: "Plan camp",
      },
      {
        childId: 2,
        date: "2026-12-21",
        eventId: "camp",
        originalOccurrenceKey: "camp-original-key",
        title: "Plan camp",
      },
      {
        childId: 2,
        date: "2026-12-26",
        eventId: "museum",
        originalOccurrenceKey: "museum-moved-key",
        title: "Plan museum",
      },
    ]);
  });
});
