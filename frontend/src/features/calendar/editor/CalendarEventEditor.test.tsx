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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "../../../api";

import {
  CalendarEventEditor,
  type CalendarEventEditorProps,
} from "./CalendarEventEditor";
import { privateEventFieldsAvailable } from "./editorChanges";
import { createInitialState } from "./editorState";
import {
  applyTemplateToState,
  templateWriteFromState,
} from "./personalTemplates";

const members: CalendarMember[] = [
  {
    id: "parent-alex",
    kind: "parent",
    display_name: "Alex",
    accent: "#789788",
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
  conflict_acknowledgement_token: "clear-token",
};

function props(
  overrides: Partial<CalendarEventEditorProps> = {},
): CalendarEventEditorProps {
  return {
    open: true,
    context: {
      mode: "create",
      actor_kind: "parent",
      can_manage: true,
      timezone: "America/Chicago",
      week_start: "MO",
      time_format: "12h",
      members,
      initial_date: "2026-12-18",
      initial_start_local: "2026-12-18T14:00",
      preselected_member_ids: ["child-sam"],
    },
    busy: false,
    onDismiss: vi.fn(),
    onSubmit: vi.fn().mockResolvedValue({
      event: {} as CalendarEvent,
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

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.spyOn(apiClient, "calendarTemplates").mockResolvedValue({ items: [] });
  vi.mocked(apiClient.getMyModules).mockResolvedValue({
    modules: [
      { key: "calendar", name: "Calendar", description: "", can_manage: true },
    ],
  });
});

describe("CalendarEventEditor", () => {
  it("shows child-owner personal visibility to a supervising parent", () => {
    const childPersonalEvent = {
      id: "child-personal-event",
      version: 2,
      title: "Sam's plan",
      scope: "personal",
      time: {
        all_day: false,
        start: "2026-12-18T14:00",
        end: "2026-12-18T15:00",
        timezone: "America/Chicago",
      },
      recurrence: null,
      viewers: [],
      participants: [
        {
          member_id: "parent-alex",
          role: "required",
          response: "needs_action",
        },
      ],
      guests: [],
      tags: [],
      busy_mode: "busy",
      transport_legs: [],
      resource_reservations: [],
      screen_publication: { mode: "hidden" },
      source_links: [],
      allowed_actions: ["view", "update"],
      created_by_member_id: "child-sam",
      organizer_member_id: "child-sam",
      status: "confirmed",
      deleted_at: null,
      recoverable_until: null,
    } satisfies CalendarEvent;

    render(
      <CalendarEventEditor
        {...props({
          context: {
            ...props().context,
            mode: "edit",
            event: childPersonalEvent,
          },
        })}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Audience: the child and their parents can see it; private notes stay private",
    );
  });

  it("renders a redacted noncreator event and submits only the public field that changed", async () => {
    const redacted = {
      id: "redacted-event",
      version: 4,
      title: "Shared practice",
      scope: "selected",
      time: {
        all_day: false,
        start: "2026-12-18T14:00",
        end: "2026-12-18T15:00",
        timezone: "America/Chicago",
      },
      recurrence: null,
      viewers: [{ member_id: "parent-alex" }],
      participants: [
        { member_id: "child-sam", role: "required", response: "going" },
      ],
      guests: [],
      tags: [],
      busy_mode: "busy",
      transport_legs: [],
      resource_reservations: [],
      screen_publication: { mode: "safe_label", safe_label: "Busy" },
      school_link: {
        student_member_ids: ["child-sam"],
        subject_ids: ["subject-1"],
        attendance_backrefs: [],
      },
      source_links: [
        { kind: "recipe", source_id: "recipe-1", label: "Dinner" },
      ],
      allowed_actions: ["view", "update"],
      created_by_member_id: "child-sam",
      organizer_member_id: "child-sam",
      status: "confirmed",
      deleted_at: null,
      recoverable_until: null,
    } satisfies CalendarEvent;
    const input = props({
      context: { ...props().context, mode: "edit", event: redacted },
    });

    render(<CalendarEventEditor {...input} />);
    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    expect(
      screen.queryByRole("textbox", { name: "Private notes", hidden: true }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Directions link", hidden: true }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Meeting link", hidden: true }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Wall display")).not.toBeInTheDocument();
    expect(screen.queryByText("School plan")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Shared practice updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      const alert = screen.queryByRole("alert");
      if (alert) throw new Error(alert.textContent ?? "Editor rejected save");
      expect(input.onSubmit).toHaveBeenCalledOnce();
    });
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: { title: "Shared practice updated" },
      }),
    );
  });

  it("lets the active creator intentionally clear available private fields", async () => {
    const creatorEvent = {
      id: "creator-event",
      version: 5,
      title: "My appointment",
      scope: "personal",
      time: {
        all_day: false,
        start: "2026-12-18T14:00",
        end: "2026-12-18T15:00",
        timezone: "America/Chicago",
      },
      recurrence: null,
      viewers: [],
      participants: [
        { member_id: "parent-alex", role: "required", response: "going" },
      ],
      guests: [],
      private_notes: "Bring the paperwork",
      directions_url: "https://private.example/directions",
      meeting_url: "https://private.example/meeting",
      tags: [],
      busy_mode: "busy",
      transport_legs: [],
      resource_reservations: [],
      reminder_rules: [
        {
          kind: "offset",
          amount: 15,
          unit: "minutes",
          channels: ["in_app"],
        },
      ],
      screen_publication: { mode: "hidden" },
      source_links: [],
      allowed_actions: ["view", "update", "manage_display"],
      created_by_member_id: "parent-alex",
      organizer_member_id: "parent-alex",
      status: "confirmed",
      deleted_at: null,
      recoverable_until: null,
    } satisfies CalendarEvent;
    const input = props({
      context: { ...props().context, mode: "edit", event: creatorEvent },
    });
    expect(privateEventFieldsAvailable(input.context)).toBe(true);

    render(<CalendarEventEditor {...input} />);
    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    fireEvent.change(
      screen.getByRole("textbox", {
        name: /^Private notes/,
        hidden: true,
      }),
      {
        target: { value: "" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledOnce());
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ changes: { private_notes: null } }),
    );
  });

  it("lets a child propose a safe active viewer without granting attendance or direct scheduling", async () => {
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue({
      user: {
        id: 2,
        household_id: 1,
        email: "sam@example.test",
        role: "CHILD",
        child_id: 2,
        is_household_owner: false,
      },
    });
    const childMembers: CalendarMember[] = [
      { ...members[1], is_self: true },
      {
        ...members[0],
        is_self: false,
        can_view: false,
        can_schedule: false,
      },
    ];
    const input = props({
      context: {
        ...props().context,
        actor_kind: "child",
        members: childMembers,
        preselected_member_ids: [],
      },
    });

    render(<CalendarEventEditor {...input} />);
    expect(
      screen.queryByLabelText("Alex attendance role"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Selected people"));
    fireEvent.click(screen.getByLabelText("Alex"));
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Invite Alex to practice" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ask to share" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledOnce());
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        request_action: "ask_to_share",
        event: expect.objectContaining({
          scope: "selected",
          viewer_member_ids: ["child-sam", "parent-alex"],
          participants: [{ member_id: "child-sam", role: "required" }],
        }),
      }),
    );
  });
  it("keeps all-day templates date-relative and omits a timed duration", () => {
    const state = createInitialState(props().context);
    const template = {
      id: "template-day",
      version: 1,
      name: "Day plan",
      title: "Family day",
      color: null,
      tags: ["family"],
      all_day: true,
      duration_minutes: null,
      reminder_rules: null,
    };

    const applied = applyTemplateToState(state, template);
    expect(applied).toEqual(
      expect.objectContaining({
        allDay: true,
        startDate: "2026-12-18",
        endDate: "2026-12-19",
        timezone: "America/Chicago",
        reminders: state.reminders,
      }),
    );
    expect(templateWriteFromState(applied, "Day plan", false)).toEqual({
      name: "Day plan",
      title: "Family day",
      color: null,
      tags: ["family"],
      all_day: true,
      reminder_rules: null,
    });
  });

  it("creates a one-hour event with the exact shared EventWrite shape", async () => {
    const input = props();
    render(<CalendarEventEditor {...input} />);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Library club" },
    });
    expect(screen.getByLabelText("Starts")).toHaveValue("14:00");
    expect(screen.getByLabelText("Ends")).toHaveValue("15:00");
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith({
      event: {
        title: "Library club",
        scope: "selected",
        time: {
          all_day: false,
          start: "2026-12-18T14:00",
          end: "2026-12-18T15:00",
          timezone: "America/Chicago",
        },
        viewer_member_ids: ["child-sam"],
        participants: [{ member_id: "child-sam", role: "required" }],
        guests: [],
        tags: [],
        busy_mode: "busy",
        recurrence: null,
        transport_legs: [],
        resource_reservations: [],
        reminder_rules: [],
        screen_publication: { mode: "hidden" },
        source_links: [],
      },
      conflict_acknowledgement_token: "clear-token",
    });
    expect(input.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("gives a child distinct personal-save and sharing-request actions", async () => {
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue({
      user: {
        id: 2,
        household_id: 1,
        email: "sam@example.test",
        role: "CHILD",
        child_id: 2,
        is_household_owner: false,
      },
    });
    const input = props({
      context: {
        ...props().context,
        actor_kind: "child",
        can_manage: true,
        preselected_member_ids: ["parent-alex"],
      },
    });
    const { rerender } = render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "My practice" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save for me" }));
    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ request_action: "save_personal" }),
    );

    const sharing = props({
      ...input,
      onSubmit: vi.fn().mockResolvedValue({
        event: {} as CalendarEvent,
        affected_dates: [],
      }),
      context: { ...input.context, initial_date: "2026-12-19" },
    });
    rerender(<CalendarEventEditor {...sharing} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Family hike idea" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ask to share" }));
    await waitFor(() => expect(sharing.onSubmit).toHaveBeenCalledTimes(1));
    expect(sharing.onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ request_action: "ask_to_share" }),
    );
    expect(sharing.onCheckAvailability).toHaveBeenCalledTimes(1);
  });

  it("invalidates an acknowledged conflict when save discovers a changed overlap", async () => {
    const firstConflict: AvailabilityResponse = {
      ...clearAvailability,
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child-sam",
          start: "2026-12-18T14:00",
          end: "2026-12-18T15:00",
          timezone: "America/Chicago",
          severity: "blocking",
          reason: "busy",
          label: "Busy",
        },
      ],
      conflict_acknowledgement_token: "first-token",
    };
    const changedConflict: AvailabilityResponse = {
      ...firstConflict,
      conflicts: [
        {
          ...firstConflict.conflicts[0],
          subject_id: "child-jo",
        },
      ],
      conflict_acknowledgement_token: "changed-token",
    };
    const checkAvailability = vi.fn().mockResolvedValue(firstConflict);
    const input = props({ onCheckAvailability: checkAvailability });
    render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Conflict review" },
    });
    await waitFor(() =>
      expect(
        screen.getAllByText("Busy").some((node) => !node.closest("details")),
      ).toBe(true),
    );
    fireEvent.click(screen.getByText("Find a time, transport, and resources"));
    fireEvent.click(screen.getByRole("button", { name: "Check time" }));
    const acknowledgement = () =>
      screen
        .getByText(
          "I reviewed these conflicts and still want to use this time.",
        )
        .closest("label")!
        .querySelector("input")!;
    await waitFor(() => expect(acknowledgement()).toBeInTheDocument());
    fireEvent.click(acknowledgement());
    checkAvailability.mockResolvedValue(changedConflict);
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    expect(
      await screen.findByText(
        "Review and acknowledge the current conflicts before saving.",
      ),
    ).toBeVisible();
    expect(input.onSubmit).not.toHaveBeenCalled();
    expect(acknowledgement()).not.toBeChecked();

    fireEvent.click(acknowledgement());
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        conflict_acknowledgement_token: "changed-token",
      }),
    );
  });

  it("keeps an identical reviewed conflict acknowledged when the signed token rotates", async () => {
    const reviewed: AvailabilityResponse = {
      ...clearAvailability,
      conflicts: [
        {
          subject_kind: "member",
          subject_id: "child-sam",
          start: "2026-12-18T14:00",
          end: "2026-12-18T15:00",
          timezone: "America/Chicago",
          severity: "blocking",
          reason: "busy",
          label: "Sam is busy",
        },
      ],
      conflict_acknowledgement_token: "reviewed-token",
    };
    let resolveSavePreview!: (value: AvailabilityResponse) => void;
    const savePreview = new Promise<AvailabilityResponse>((resolve) => {
      resolveSavePreview = resolve;
    });
    const checkAvailability = vi
      .fn()
      .mockResolvedValueOnce(reviewed)
      .mockReturnValueOnce(savePreview);
    const input = props({ onCheckAvailability: checkAvailability });
    render(<CalendarEventEditor {...input} />);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Reviewed conflict" },
    });
    await screen.findByText("Sam is busy");
    fireEvent.click(screen.getByText("Find a time, transport, and resources"));
    const acknowledgement = screen
      .getByText("I reviewed these conflicts and still want to use this time.")
      .closest("label")!
      .querySelector("input")!;
    fireEvent.click(acknowledgement);
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(checkAvailability).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveSavePreview({
        ...reviewed,
        conflict_acknowledgement_token: "rotated-later-token",
      });
      await savePreview;
    });

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        conflict_acknowledgement_token: "reviewed-token",
      }),
    );
    expect(acknowledgement).toBeChecked();
  });

  it("applies a personal template without replacing date, zone, audience, or private details", async () => {
    vi.mocked(apiClient.calendarTemplates).mockResolvedValue({
      items: [
        {
          id: "template-workout",
          version: 3,
          name: "Workout",
          title: "Strength training",
          color: "#286a5b",
          tags: ["health", "gym"],
          all_day: false,
          duration_minutes: 90,
          reminder_rules: [{ kind: "none", channels: ["in_app"] }],
        },
      ],
    });
    const input = props();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<CalendarEventEditor {...input} />);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Private draft" },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Keep this event description" },
    });
    fireEvent.click(screen.getByText("Saved templates"));
    await screen.findByRole("option", { name: "Workout" });
    fireEvent.change(screen.getByLabelText("Saved template"), {
      target: { value: "template-workout" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply template" }));

    expect(confirm).toHaveBeenCalledWith(
      "Replace the current title, color, tags, duration, and reminder choice?",
    );
    expect(screen.getByLabelText("Title")).toHaveValue("Strength training");
    expect(screen.getByLabelText("Start date")).toHaveValue("2026-12-18");
    expect(screen.getByLabelText("Starts")).toHaveValue("14:00");
    expect(screen.getByLabelText("Ends")).toHaveValue("15:30");
    expect(screen.getByLabelText("Timezone")).toHaveValue("America/Chicago");
    expect(screen.getByLabelText("Description")).toHaveValue(
      "Keep this event description",
    );

    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          title: "Strength training",
          color: "#286a5b",
          tags: ["health", "gym"],
          viewer_member_ids: ["child-sam"],
          description: "Keep this event description",
          reminder_rules: [{ kind: "none", channels: ["in_app"] }],
          recurrence: null,
          time: {
            all_day: false,
            start: "2026-12-18T14:00",
            end: "2026-12-18T15:30",
            timezone: "America/Chicago",
          },
        }),
      }),
    );
  });

  it("saves as new with a stable retry key and deletes the selected version", async () => {
    const saved = {
      id: "template-quick",
      version: 4,
      name: "Quick plan",
      title: "Library visit",
      color: null,
      tags: [],
      all_day: false as const,
      duration_minutes: 60,
      reminder_rules: null,
    };
    const create = vi
      .spyOn(apiClient, "calendarTemplateCreate")
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValue({
        result: saved,
        operation_id: "create-template",
        replayed: true,
        affected_dates: [],
      });
    const remove = vi
      .spyOn(apiClient, "calendarTemplateDelete")
      .mockResolvedValue({
        result: { id: saved.id, version: saved.version },
        operation_id: "delete-template",
        replayed: false,
        affected_dates: [],
      });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<CalendarEventEditor {...props()} />);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Library visit" },
    });
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Not part of the template" },
    });
    fireEvent.click(screen.getByText("Saved templates"));
    fireEvent.change(screen.getByLabelText("Template name"), {
      target: { value: "Quick plan" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save new template" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save new template" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
    fireEvent.click(screen.getByRole("button", { name: "Save new template" }));
    await screen.findByRole("option", { name: "Quick plan" });

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].operation_id).toBe(
      create.mock.calls[1][0].operation_id,
    );
    expect(create.mock.calls[1][0].template).toEqual({
      name: "Quick plan",
      title: "Library visit",
      color: null,
      tags: [],
      all_day: false,
      duration_minutes: 60,
      reminder_rules: null,
    });

    fireEvent.change(screen.getByLabelText("Saved template"), {
      target: { value: saved.id },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete template" }));
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    expect(remove).toHaveBeenCalledWith(saved.id, {
      operation_id: expect.any(String),
      expected_version: 4,
    });
  });

  it("labels an existing child personal-plan promotion as sharing", async () => {
    vi.mocked(apiClient.getCurrentSession).mockResolvedValue({
      user: {
        id: 2,
        household_id: 1,
        email: "sam@example.test",
        role: "CHILD",
        child_id: 2,
        is_household_owner: false,
      },
    });
    const personal = {
      id: "personal-plan",
      version: 2,
      title: "My practice",
      scope: "personal",
      time: {
        all_day: false,
        start: "2026-12-18T14:00",
        end: "2026-12-18T15:00",
        timezone: "America/Chicago",
      },
      recurrence: null,
      viewers: [{ member_id: "child-sam" }],
      participants: [
        { member_id: "child-sam", role: "required", response: "going" },
      ],
      guests: [],
      tags: [],
      busy_mode: "busy",
      transport_legs: [],
      resource_reservations: [],
      reminder_rules: [],
      screen_publication: { mode: "hidden" },
      source_links: [],
      allowed_actions: ["view", "request_change"],
      created_by_member_id: "child-sam",
      organizer_member_id: "child-sam",
      description: "",
      private_notes: "",
      status: "confirmed",
      deleted_at: null,
      recoverable_until: null,
    } satisfies CalendarEvent;
    const input = props({
      context: {
        ...props().context,
        mode: "request",
        actor_kind: "child",
        event: personal,
      },
    });
    render(<CalendarEventEditor {...input} />);

    expect(
      screen.getByRole("dialog", { name: "Share personal plan" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Ask to share" }));
    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ request_action: "request_change" }),
    );
  });

  it("requires and submits an explicit scope for a recurring occurrence edit", async () => {
    const previewImpact = vi.fn().mockResolvedValue({
      affected_dates: ["2026-12-18"],
      exception_count: 0,
      reminder_count: 0,
      unresolved_exception_keys: [],
      warnings: [],
    });
    const event = {
      id: "event-1",
      version: 7,
      title: "Piano",
      scope: "selected",
      time: {
        all_day: false,
        start: "2026-12-18T14:00",
        end: "2026-12-18T15:00",
        timezone: "America/Chicago",
      },
      recurrence: {
        frequency: "weekly",
        interval: 1,
        weekdays: ["FR"],
        month_days: [],
        months: [],
        end: { kind: "never" },
        nonexistent_time: "skip",
        ambiguous_time: "earlier",
        short_month: "skip",
        leap_day: "leap_years_only",
        excluded_dates: [],
        additional_dates: [],
      },
      viewers: [{ member_id: "child-sam" }],
      participants: [
        { member_id: "child-sam", role: "required", response: "going" },
      ],
      guests: [],
      tags: [],
      busy_mode: "busy",
      transport_legs: [],
      resource_reservations: [],
      reminder_rules: [],
      screen_publication: { mode: "hidden" },
      source_links: [],
      allowed_actions: ["update"],
      created_by_member_id: "parent-alex",
      organizer_member_id: "parent-alex",
      description: "",
      private_notes: "",
      status: "confirmed",
      deleted_at: null,
      recoverable_until: null,
    } satisfies CalendarEvent;
    const input = props({
      onPreviewRecurrenceImpact: previewImpact,
      context: {
        ...props().context,
        mode: "edit",
        event,
        occurrence: {
          event_id: "event-1",
          event_version: 7,
          original_occurrence_key: "2026-12-18T14:00",
          original_start_local: "2026-12-18T14:00",
          display_start: "2026-12-18T14:00",
          display_end: "2026-12-18T15:00",
          display_start_date: "2026-12-18",
          display_end_date_exclusive: "2026-12-19",
          timezone: "America/Chicago",
          all_day: false,
          title: "Piano",
          scope: "selected",
          status: "confirmed",
          busy_mode: "busy",
          tags: [],
          participant_member_ids: ["child-sam"],
          viewer_member_ids: ["child-sam"],
          driver_member_ids: [],
          has_conflict: false,
          source_kinds: ["event"],
          allowed_actions: ["update"],
        },
      },
    });
    render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Piano moved" },
    });
    fireEvent.click(screen.getByLabelText("This and following events"));
    await waitFor(() => expect(previewImpact).toHaveBeenCalledOnce());
    expect(previewImpact).toHaveBeenCalledWith({
      expected_version: 7,
      edit_scope: "following",
      original_occurrence_key: "2026-12-18T14:00",
      changes: { title: "Piano moved" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        expected_version: 7,
        edit_scope: "following",
        original_occurrence_key: "2026-12-18T14:00",
        changes: { title: "Piano moved" },
      }),
    );
  });

  it("ignores an older availability result that resolves last", async () => {
    vi.useFakeTimers();
    let resolveOld!: (value: AvailabilityResponse) => void;
    let resolveNew!: (value: AvailabilityResponse) => void;
    const onCheckAvailability = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AvailabilityResponse>(
            (resolve) => (resolveOld = resolve),
          ),
      )
      .mockImplementationOnce(
        () =>
          new Promise<AvailabilityResponse>(
            (resolve) => (resolveNew = resolve),
          ),
      );
    render(<CalendarEventEditor {...props({ onCheckAvailability })} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    fireEvent.change(screen.getByLabelText("Buffer before (minutes)"), {
      target: { value: "15" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await act(async () => {
      resolveNew({
        ...clearAvailability,
        conflicts: [
          {
            subject_kind: "member",
            subject_id: "child-sam",
            start: "2026-12-18T14:00",
            end: "2026-12-18T15:00",
            timezone: "America/Chicago",
            severity: "warning",
            reason: "travel",
            label: "Travel time is tight",
          },
        ],
      });
      await Promise.resolve();
    });
    const visibleConflict = screen
      .getAllByText("Travel time is tight")
      .find((element) => element.closest("details") === null);
    expect(visibleConflict).toBeVisible();
    expect(visibleConflict?.closest("li")?.textContent).toContain("Sam");
    await act(async () => {
      resolveOld({
        ...clearAvailability,
        conflicts: [
          {
            subject_kind: "member",
            subject_id: "child-sam",
            start: "2026-12-18T14:00",
            end: "2026-12-18T15:00",
            timezone: "America/Chicago",
            severity: "blocking",
            reason: "busy",
            label: "Old busy result",
          },
        ],
      });
      await Promise.resolve();
    });
    expect(screen.queryByText("Old busy result")).not.toBeInTheDocument();
  });

  it("rejects a late availability result and all writes while refresh-locked", async () => {
    vi.useFakeTimers();
    let resolveAvailability!: (value: AvailabilityResponse) => void;
    const onCheckAvailability = vi.fn(
      () =>
        new Promise<AvailabilityResponse>((resolve) => {
          resolveAvailability = resolve;
        }),
    );
    const input = props({ onCheckAvailability });
    const view = render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Keep this locked draft" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(onCheckAvailability).toHaveBeenCalledTimes(1);

    view.rerender(<CalendarEventEditor {...input} write_locked />);
    expect(screen.getByLabelText("Title")).toHaveValue(
      "Keep this locked draft",
    );
    expect(screen.getByLabelText("Title")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create event" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close editor" })).toBeEnabled();
    fireEvent.submit(
      screen.getByRole("button", { name: "Create event" }).closest("form")!,
    );
    expect(input.onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      resolveAvailability({
        ...clearAvailability,
        conflicts: [
          {
            subject_kind: "member",
            subject_id: "child-sam",
            start: "2026-12-18T14:00",
            end: "2026-12-18T15:00",
            timezone: "America/Chicago",
            severity: "blocking",
            reason: "busy",
            label: "Late protected conflict",
          },
        ],
      });
      await Promise.resolve();
    });
    expect(
      screen.queryByText("Late protected conflict"),
    ).not.toBeInTheDocument();
  });

  it("ignores an older recurrence preview that resolves last", async () => {
    vi.useFakeTimers();
    type Preview = Awaited<
      ReturnType<CalendarEventEditorProps["onPreviewRecurrence"]>
    >;
    let resolveOld!: (value: Preview) => void;
    let resolveNew!: (value: Preview) => void;
    const onPreviewRecurrence = vi
      .fn()
      .mockImplementationOnce(
        () => new Promise<Preview>((resolve) => (resolveOld = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise<Preview>((resolve) => (resolveNew = resolve)),
      );
    render(<CalendarEventEditor {...props({ onPreviewRecurrence })} />);
    fireEvent.click(screen.getByLabelText("Repeat this event"));
    fireEvent.click(
      within(
        screen.getByRole("group", { name: "Days of the week" }),
      ).getByLabelText("Fri"),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    fireEvent.change(screen.getByLabelText("Every"), {
      target: { value: "2" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    await act(async () => {
      resolveNew({
        occurrences: [
          {
            original_occurrence_key: "new",
            start: "2027-01-01T14:00",
            end: "2027-01-01T15:00",
            display_start_date: "2027-01-01",
            display_end_date_exclusive: "2027-01-02",
          },
        ],
        warnings: [],
        checked_through: "2027-01-01",
      });
      await Promise.resolve();
    });
    expect(screen.getByText(/2027-01-01T14:00/)).toBeInTheDocument();
    await act(async () => {
      resolveOld({
        occurrences: [
          {
            original_occurrence_key: "old",
            start: "2026-12-25T14:00",
            end: "2026-12-25T15:00",
            display_start_date: "2026-12-25",
            display_end_date_exclusive: "2026-12-26",
          },
        ],
        warnings: [],
        checked_through: "2026-12-25",
      });
      await Promise.resolve();
    });
    expect(screen.queryByText(/2026-12-25T14:00/)).not.toBeInTheDocument();
  });

  it("keeps exclusive all-day dates and local DST values unchanged", async () => {
    const input = props();
    render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Spring break" },
    });
    fireEvent.click(screen.getByLabelText("All day"));
    fireEvent.change(screen.getByLabelText("Start date"), {
      target: { value: "2027-03-14" },
    });
    fireEvent.change(screen.getByLabelText("Ends (exclusive)"), {
      target: { value: "2027-03-16" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          time: {
            all_day: true,
            start: "2027-03-14",
            end: "2027-03-16",
            timezone: "America/Chicago",
          },
        }),
      }),
    );
  });

  it("keeps entered values and announces a rejected save", async () => {
    const input = props({
      onSubmit: vi
        .fn()
        .mockRejectedValue(new Error("The event changed elsewhere.")),
    });
    render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Do not lose this" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The event changed elsewhere.",
    );
    expect(screen.getByLabelText("Title")).toHaveValue("Do not lose this");
    expect(input.onDismiss).not.toHaveBeenCalled();
  });

  it("has an accessible modal, closes with Escape, and restores focus", async () => {
    const launcher = document.createElement("button");
    launcher.textContent = "Add event";
    document.body.append(launcher);
    launcher.focus();
    const input = props();
    const { unmount } = render(<CalendarEventEditor {...input} />);
    const dialog = screen.getByRole("dialog", { name: "Add an event" });
    expect(
      within(dialog).getByRole("button", { name: "Close editor" }),
    ).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(input.onDismiss).toHaveBeenCalledTimes(1);
    unmount();
    expect(launcher).toHaveFocus();
    launcher.remove();
  });
});
