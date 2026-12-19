import type {
  CalendarEvent,
  CalendarEventAction,
  CalendarMember,
  CalendarOccurrence,
} from "@family-manager/family-api";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { CalendarEventDetail } from "./CalendarEventDetail";

const allActions: CalendarEventAction[] = [
  "view",
  "update",
  "duplicate",
  "delete",
  "restore",
  "rsvp",
  "request_change",
];

const members: CalendarMember[] = [
  {
    id: "child:2",
    kind: "child",
    display_name: "Sam",
    accent: "#d79572",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
];

const occurrence: CalendarOccurrence = {
  event_id: "event-1",
  event_version: 3,
  original_occurrence_key: "2026-12-18T15:30",
  original_start_local: "2026-12-18T15:30",
  display_start: "2026-12-18T15:30",
  display_end: "2026-12-18T17:00",
  display_start_date: "2026-12-18",
  display_end_date_exclusive: "2026-12-19",
  timezone: "Europe/Berlin",
  all_day: false,
  title: "Library club",
  scope: "selected",
  status: "confirmed",
  busy_mode: "busy",
  tags: ["Homeschool"],
  participant_member_ids: ["child:2"],
  viewer_member_ids: [],
  driver_member_ids: [],
  has_conflict: false,
  source_kinds: ["event"],
  allowed_actions: allActions,
};

const event: CalendarEvent = {
  id: "event-1",
  version: 3,
  created_by_member_id: "parent:1",
  organizer_member_id: "parent:1",
  scope: "selected",
  title: "Library club",
  description: "Bring the current book.",
  tags: ["Homeschool"],
  status: "confirmed",
  busy_mode: "busy",
  time: {
    all_day: false,
    start: "2026-12-18T15:30",
    end: "2026-12-18T17:00",
    timezone: "Europe/Berlin",
  },
  recurrence: null,
  viewers: [],
  participants: [{ member_id: "child:2", role: "required", response: "going" }],
  guests: [],
  transport_legs: [],
  resource_reservations: [],
  reminder_rules: [],
  screen_publication: { mode: "hidden" },
  source_links: [],
  deleted_at: null,
  recoverable_until: null,
  allowed_actions: allActions,
};

function detailProps(
  overrides: Partial<React.ComponentProps<typeof CalendarEventDetail>> = {},
): React.ComponentProps<typeof CalendarEventDetail> {
  return {
    occurrence,
    event,
    members,
    timeFormat: "12h",
    loading: false,
    busy: false,
    canWrite: true,
    error: null,
    onClose: vi.fn(),
    onEdit: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onRestore: vi.fn(),
    onRsvp: vi.fn(),
    onRequestChange: vi.fn(),
    ...overrides,
  };
}

const actionNames = [
  "Going",
  "Maybe",
  "Can’t go",
  "Request a change",
  "Duplicate",
  "Restore",
  "Move to trash",
  "Edit",
];

function expectNoActions(): void {
  for (const name of actionNames) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
}

describe("CalendarEventDetail action readiness", () => {
  it("waits for the matching detail before one valid edit reaches its handler", () => {
    const props = detailProps({ event: null, loading: true });
    const view = render(<CalendarEventDetail {...props} />, {
      wrapper: MemoryRouter,
    });

    expectNoActions();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading event details",
    );
    expect(screen.getByText("Sam")).toBeVisible();
    expect(screen.getByText("Selected people")).toBeVisible();

    view.rerender(
      <CalendarEventDetail {...props} event={event} loading={false} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(props.onEdit).toHaveBeenCalledOnce();
  });

  it("withholds RSVP and destructive actions for a different or failed detail", () => {
    const props = detailProps({ event: { ...event, id: "event-2" } });
    const view = render(<CalendarEventDetail {...props} />, {
      wrapper: MemoryRouter,
    });

    expectNoActions();

    view.rerender(
      <CalendarEventDetail
        {...props}
        event={event}
        error="The detail request failed."
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The detail request failed.",
    );
    expectNoActions();
  });

  it("honors permissions narrowed by either the occurrence or current detail", () => {
    const props = detailProps({
      event: { ...event, allowed_actions: ["view", "update", "rsvp"] },
    });
    const view = render(<CalendarEventDetail {...props} />, {
      wrapper: MemoryRouter,
    });

    expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Going" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Duplicate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move to trash" })).toBeNull();

    view.rerender(
      <CalendarEventDetail
        {...props}
        occurrence={{ ...occurrence, allowed_actions: ["view", "update"] }}
        event={event}
      />,
    );
    expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Going" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move to trash" })).toBeNull();
  });

  it("hides actions when writes are locked and disables them while busy", () => {
    const props = detailProps({ canWrite: false });
    const view = render(<CalendarEventDetail {...props} />, {
      wrapper: MemoryRouter,
    });

    expectNoActions();

    view.rerender(<CalendarEventDetail {...props} canWrite busy />);
    for (const name of actionNames) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
  });
});
