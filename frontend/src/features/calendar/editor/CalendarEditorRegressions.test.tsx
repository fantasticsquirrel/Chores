import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  AvailabilityResponse,
  CalendarEvent,
  CalendarMember,
} from "@family-manager/family-api";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "../../../api";
import {
  CalendarEventEditor,
  type CalendarEventEditorProps,
} from "./CalendarEventEditor";

const members: CalendarMember[] = [
  {
    id: "parent-alex",
    kind: "parent",
    display_name: "Alex",
    accent: "#789788",
    active_from: null,
    active_until: null,
    is_self: false,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "parent-jordan",
    kind: "parent",
    display_name: "Jordan",
    accent: "#65748a",
    active_from: null,
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  },
  {
    id: "child-sam",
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

const clearAvailability: AvailabilityResponse = {
  conflicts: [],
  alternatives: [],
  checked_horizon: {
    start: "2026-12-18",
    end: "2026-12-19",
    complete: true,
    occurrence_count: 1,
  },
};

function existingEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "event-school",
    version: 3,
    created_by_member_id: "parent-alex",
    organizer_member_id: "parent-alex",
    scope: "selected",
    title: "School outing",
    status: "confirmed",
    busy_mode: "busy",
    time: {
      all_day: false,
      start: "2026-12-18T15:30",
      end: "2026-12-18T17:00",
      timezone: "America/Chicago",
    },
    recurrence: null,
    viewers: [{ member_id: "child-sam" }],
    participants: [
      { member_id: "child-sam", role: "required", response: "going" },
    ],
    guests: [],
    tags: ["homeschool"],
    transport_legs: [],
    resource_reservations: [],
    reminder_rules: [],
    screen_publication: { mode: "hidden" },
    school_link: {
      student_member_ids: ["child-sam"],
      subject_ids: ["41"],
      attendance_backrefs: [],
    },
    source_links: [],
    deleted_at: null,
    recoverable_until: null,
    allowed_actions: ["update", "manage_school_link", "duplicate"],
    ...overrides,
  };
}

function editorProps(
  event: CalendarEvent,
  overrides: Partial<CalendarEventEditorProps> = {},
): CalendarEventEditorProps {
  return {
    open: true,
    context: {
      mode: "edit",
      actor_kind: "parent",
      can_manage: true,
      timezone: "America/Chicago",
      week_start: "MO",
      time_format: "12h",
      members,
      initial_date: "2026-12-18",
      initial_start_local: "2026-12-18T15:30",
      initial_end_local: "2026-12-18T17:00",
      preselected_member_ids: [],
      event,
    },
    busy: false,
    onDismiss: vi.fn(),
    onSubmit: vi.fn().mockResolvedValue({
      event,
      affected_dates: ["2026-12-18"],
    }),
    onCheckAvailability: vi.fn().mockResolvedValue(clearAvailability),
    onPreviewRecurrence: vi.fn().mockResolvedValue({
      occurrences: [],
      warnings: [],
      checked_through: "2026-12-18",
    }),
    ...overrides,
  };
}

beforeEach(() => {
  vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
    user: {
      id: 8,
      household_id: 11,
      email: "jordan@example.test",
      role: "PARENT",
      is_household_owner: false,
    },
  });
  vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
    modules: [
      { key: "calendar", name: "Calendar", description: "", can_manage: true },
      {
        key: "homeschool",
        name: "Homeschool",
        description: "",
        can_manage: true,
      },
    ],
  });
  vi.spyOn(apiClient, "listHomeschoolSubjects").mockResolvedValue([
    {
      id: 41,
      household_id: 11,
      name: "Literature",
      color: "#8844aa",
      active: true,
    },
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Calendar editor browser regressions", () => {
  it("gives creator-only private notes an exact accessible name and separate description", async () => {
    const creatorMembers = members.map((member) => ({
      ...member,
      is_self: member.id === "parent-alex",
    }));
    const { unmount } = render(
      <CalendarEventEditor
        {...editorProps(existingEvent({ private_notes: "Bring forms" }))}
        context={{
          ...editorProps(existingEvent()).context,
          members: creatorMembers,
          event: existingEvent({ private_notes: "Bring forms" }),
        }}
      />,
    );

    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    const notes = screen.getByRole("textbox", { name: "Private notes" });
    expect(notes).toHaveAccessibleDescription(
      "Only the event creator can view and edit these notes.",
    );
    expect(
      screen.queryByRole("textbox", {
        name: /Private notes Only the event creator/,
      }),
    ).not.toBeInTheDocument();

    unmount();
    render(<CalendarEventEditor {...editorProps(existingEvent())} />);
    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    expect(
      screen.queryByText(
        "Only the event creator can view and edit these notes.",
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Private notes" }),
    ).not.toBeInTheDocument();
  });

  it("loads an authorized existing school catalog once in StrictMode without dirtying the link", async () => {
    const input = editorProps(existingEvent());
    render(
      <StrictMode>
        <CalendarEventEditor {...input} />
      </StrictMode>,
    );

    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    expect(await screen.findByLabelText("Homeschool plan")).toBeChecked();
    expect(screen.getByLabelText("Sam student")).toBeChecked();
    const subjects = await screen.findByLabelText("School subjects");
    const literature = await within(subjects).findByRole("option", {
      name: "Literature",
    });
    expect((literature as HTMLOptionElement).selected).toBe(true);
    expect(subjects).toHaveValue(["41"]);
    expect(apiClient.listHomeschoolSubjects).toHaveBeenCalledOnce();
    expect(apiClient.listHomeschoolSubjects).toHaveBeenCalledWith(11);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "School outing updated" },
    });
    expect(subjects).toHaveValue(["41"]);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledOnce());
    expect(vi.mocked(input.onSubmit).mock.calls[0][0].changes).toEqual({
      title: "School outing updated",
    });
    expect(vi.mocked(input.onSubmit).mock.calls[0][0].event).not.toHaveProperty(
      "school_link",
    );
  });

  it("keeps an explicitly cleared live tag when save precedes the next React render", async () => {
    const redactedEvent = existingEvent({ tags: ["editor-wire-school"] });
    delete redactedEvent.reminder_rules;
    const input = editorProps(redactedEvent);
    render(<CalendarEventEditor {...input} />);

    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    const subjects = await screen.findByLabelText("School subjects");
    expect(subjects).toHaveValue(["41"]);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "School outing updated" },
    });
    const tags = screen.getByLabelText("Tags");
    const inputValueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    expect(inputValueSetter).toBeDefined();
    act(() => {
      inputValueSetter?.call(tags, "");
      screen.getByRole("button", { name: "Save changes" }).click();
    });

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledOnce());
    const submission = vi.mocked(input.onSubmit).mock.calls[0][0];
    expect(submission.changes).toEqual({
      title: "School outing updated",
      tags: [],
    });
    for (const key of [
      "private_notes",
      "directions_url",
      "meeting_url",
      "reminder_rules",
      "school_link",
    ]) {
      expect(submission.changes).not.toHaveProperty(key);
    }
    expect(subjects).toHaveValue(["41"]);
  });

  it("does not load or expose an existing school link after manage access is revoked", async () => {
    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: true,
        },
        {
          key: "homeschool",
          name: "Homeschool",
          description: "",
          can_manage: false,
        },
      ],
    });
    const input = editorProps(existingEvent());
    render(<CalendarEventEditor {...input} />);

    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    await waitFor(() => expect(apiClient.getMyModules).toHaveBeenCalled());
    expect(screen.queryByText("School plan")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("School subjects")).not.toBeInTheDocument();
    expect(apiClient.listHomeschoolSubjects).not.toHaveBeenCalled();
  });
});
