import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  AvailabilityResponse,
  CalendarResource,
  CalendarEvent,
  CalendarMember,
  RecipeSummary,
} from "@family-manager/family-api";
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
  {
    id: "child-jo",
    kind: "child",
    display_name: "Jo",
    accent: "#715ea8",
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

function editorProps(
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
      initial_start_local: "2026-12-18T15:30",
      initial_end_local: "2026-12-18T17:00",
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
    tags: [],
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

beforeEach(() => {
  vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
    user: {
      id: 7,
      household_id: 11,
      email: "alex@example.test",
      role: "PARENT_ADMIN",
      is_household_owner: true,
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
      { key: "chores", name: "Chores", description: "", can_manage: true },
      { key: "recipes", name: "Recipes", description: "", can_manage: true },
      {
        key: "discovery-lab",
        name: "Discovery Lab",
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
    {
      id: 42,
      household_id: 11,
      name: "Retired",
      color: "#444444",
      active: false,
    },
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Calendar editor live catalogs", () => {
  it("creates a new school plan with selected attending students and named active subjects", async () => {
    const input = editorProps();
    render(<CalendarEventEditor {...input} />);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Literature circle" },
    });
    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    const schoolToggle = await screen.findByLabelText("Homeschool plan");
    fireEvent.click(schoolToggle);
    fireEvent.click(await screen.findByLabelText("Sam student"));
    const subjects = await screen.findByLabelText("School subjects");
    const literature = within(subjects).getByRole("option", {
      name: /Literature/,
    }) as HTMLOptionElement;
    expect(literature).toBeVisible();
    expect(
      within(subjects).queryByRole("option", { name: /Retired/ }),
    ).toBeNull();
    literature.selected = true;
    fireEvent.change(subjects);
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          school_link: {
            student_member_ids: ["child-sam"],
            subject_ids: ["41"],
          },
        }),
      }),
    );
  });

  it("does not expose school catalogs without both Calendar and Homeschool manage grants", async () => {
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
    render(<CalendarEventEditor {...editorProps()} />);

    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    await waitFor(() => expect(apiClient.getMyModules).toHaveBeenCalled());
    expect(screen.queryByLabelText("Homeschool plan")).not.toBeInTheDocument();
    expect(apiClient.listHomeschoolSubjects).not.toHaveBeenCalled();
  });

  it("rejects a stale host write capability when the current Calendar grant is view-only", async () => {
    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: false,
        },
      ],
    });
    const input = editorProps();
    render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Should stay unsaved" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Calendar access changed",
    );
    expect(input.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title")).toHaveValue("Should stay unsaved");
  });

  it("uses named active resources and the edited local event time in availability and save payloads", async () => {
    const van: CalendarResource = {
      id: "resource-van",
      version: 2,
      name: "Family van",
      kind: "vehicle",
      active: true,
      allowed_actions: ["view", "manage"],
    };
    vi.spyOn(apiClient, "calendarResources").mockResolvedValue({
      items: [van],
    });
    const input = editorProps();
    render(<CalendarEventEditor {...input} />);

    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Library visit" },
    });
    fireEvent.click(screen.getByText("Find a time, transport, and resources"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Choose resources" }),
    );
    fireEvent.click(await screen.findByLabelText("Family van · vehicle"));
    fireEvent.change(screen.getByLabelText("Starts"), {
      target: { value: "16:00" },
    });
    fireEvent.change(screen.getByLabelText("Ends"), {
      target: { value: "17:30" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(input.onCheckAvailability).toHaveBeenLastCalledWith(
      expect.objectContaining({ resource_ids: ["resource-van"] }),
    );
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          resource_reservations: [
            {
              resource_id: "resource-van",
              start: "2026-12-18T16:00",
              end: "2026-12-18T17:30",
              timezone: "America/Chicago",
            },
          ],
        }),
      }),
    );
  });

  it("creates, renames, and retires a resource with versioned stable retry operations", async () => {
    vi.spyOn(apiClient, "calendarResources").mockResolvedValue({ items: [] });
    const room: CalendarResource = {
      id: "resource-room",
      version: 1,
      name: "Study room",
      kind: "room",
      active: true,
      allowed_actions: ["view", "manage"],
    };
    const create = vi
      .spyOn(apiClient, "calendarResourceCreate")
      .mockRejectedValueOnce(new Error("Try again"))
      .mockImplementation(async (request) => ({
        result: room,
        operation_id: request.operation_id,
        replayed: false,
        affected_dates: [],
      }));
    const update = vi
      .spyOn(apiClient, "calendarResourceUpdate")
      .mockImplementation(async (_id, request) => ({
        result: { ...room, version: 2, name: request.name ?? room.name },
        operation_id: request.operation_id,
        replayed: false,
        affected_dates: [],
      }));
    const retire = vi
      .spyOn(apiClient, "calendarResourceDelete")
      .mockImplementation(async (_id, request) => ({
        result: { id: room.id },
        operation_id: request.operation_id,
        replayed: false,
        affected_dates: [],
      }));
    render(<CalendarEventEditor {...editorProps()} />);

    fireEvent.click(screen.getByText("Find a time, transport, and resources"));
    fireEvent.click(await screen.findByText("Manage shared resources"));
    fireEvent.change(screen.getByLabelText("Resource name"), {
      target: { value: "Study room" },
    });
    fireEvent.change(screen.getByLabelText("Resource type"), {
      target: { value: "room" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add resource" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    fireEvent.click(screen.getByRole("button", { name: "Add resource" }));
    await screen.findByRole("button", { name: "Rename Study room" });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].operation_id).toBe(
      create.mock.calls[1][0].operation_id,
    );

    fireEvent.click(screen.getByRole("button", { name: "Rename Study room" }));
    fireEvent.change(screen.getByLabelText("New name for Study room"), {
      target: { value: "Reading room" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    await screen.findByRole("button", { name: "Retire Reading room" });
    expect(update).toHaveBeenCalledWith(
      "resource-room",
      expect.objectContaining({ expected_version: 1, name: "Reading room" }),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Retire Reading room" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm retire" }));
    await waitFor(() => expect(retire).toHaveBeenCalledTimes(1));
    expect(retire).toHaveBeenCalledWith(
      "resource-room",
      expect.objectContaining({ expected_version: 2 }),
    );
  });

  it("loads only permitted source catalogs for selected children and saves opaque choices", async () => {
    const sourceOptions = vi
      .spyOn(apiClient, "calendarSourceOptions")
      .mockImplementation(async ({ kind, selected_child_member_ids }) => ({
        kind,
        options:
          kind === "discovery_activity"
            ? [
                {
                  kind,
                  source_id: "moon-phases",
                  title: "Moon phases",
                },
              ]
            : [
                {
                  kind,
                  source_id: "23",
                  title: "Clean reading corner",
                },
              ],
        selected_child_member_ids,
      }));
    const recipe: RecipeSummary = {
      id: 19,
      household_id: 11,
      owner_user_id: 7,
      parent_recipe_id: null,
      title: "Vegetable soup",
      description: "",
      photo_url: null,
      source_name: "",
      source_url: null,
      prep_minutes: null,
      cook_minutes: null,
      servings: null,
      yield_quantity: null,
      yield_unit: "",
      rating: null,
      favorite: false,
      notes: "",
      archived_at: null,
      categories: [],
      tags: [],
      ingredient_count: 0,
      feedback_summary: { average_rating: null, rating_count: 0 },
    };
    vi.spyOn(apiClient, "listRecipes").mockResolvedValue([recipe]);
    const input = editorProps();
    render(<CalendarEventEditor {...input} />);
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Learning afternoon" },
    });
    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Choose linked items" }),
    );
    for (const label of [
      "Moon phases · Discovery",
      "Vegetable soup · Recipe",
      "Clean reading corner · Chore",
    ]) {
      fireEvent.click(await screen.findByLabelText(label));
    }
    fireEvent.click(screen.getByRole("button", { name: "Create event" }));

    await waitFor(() => expect(input.onSubmit).toHaveBeenCalledTimes(1));
    expect(sourceOptions).toHaveBeenCalledWith({
      kind: "discovery_activity",
      selected_child_member_ids: ["child-sam"],
    });
    expect(sourceOptions).toHaveBeenCalledWith({
      kind: "chore_reservation",
      selected_child_member_ids: ["child-sam"],
    });
    expect(input.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          source_links: [
            { kind: "discovery_activity", source_id: "moon-phases" },
            { kind: "recipe", source_id: "19" },
            { kind: "chore_reservation", source_id: "23" },
          ],
        }),
      }),
    );
  });

  it("deliberately clears a school link while an ordinary edit omits it after grant loss", async () => {
    const clearing = editorProps({
      context: {
        ...editorProps().context,
        mode: "edit",
        event: existingEvent(),
      },
    });
    const { unmount } = render(<CalendarEventEditor {...clearing} />);
    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    fireEvent.click(await screen.findByLabelText("Homeschool plan"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(clearing.onSubmit).toHaveBeenCalledTimes(1));
    expect(clearing.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({ school_link: null }),
      }),
    );
    unmount();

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
    const ordinary = editorProps({
      context: {
        ...editorProps().context,
        mode: "edit",
        event: existingEvent({
          source_links: [
            { kind: "recipe", source_id: "19", label: "Vegetable soup" },
          ],
        }),
      },
    });
    render(<CalendarEventEditor {...ordinary} />);
    fireEvent.click(
      screen.getByText("Reminders, private details, school, and wall"),
    );
    expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "School outing updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(ordinary.onSubmit).toHaveBeenCalledTimes(1));
    const submitted = vi.mocked(ordinary.onSubmit).mock.calls[0][0].event;
    expect(submitted).not.toHaveProperty("school_link");
    expect(
      vi.mocked(ordinary.onSubmit).mock.calls[0][0].changes,
    ).not.toHaveProperty("source_links");
  });

  it("starts duplicate review without private notes, reminders, school, or source links", async () => {
    const duplicate = editorProps({
      context: {
        ...editorProps().context,
        mode: "duplicate",
        event: existingEvent({
          private_notes: "Private family note",
          directions_url: "https://private.example/directions",
          meeting_url: "https://private.example/meeting",
          reminder_rules: [
            {
              kind: "offset",
              amount: 10,
              unit: "minutes",
              channels: ["in_app"],
            },
          ],
          source_links: [
            { kind: "recipe", source_id: "19", label: "Vegetable soup" },
          ],
        }),
      },
    });
    render(<CalendarEventEditor {...duplicate} />);
    fireEvent.click(screen.getByRole("button", { name: "Duplicate event" }));
    await waitFor(() => expect(duplicate.onSubmit).toHaveBeenCalledTimes(1));
    const submitted = vi.mocked(duplicate.onSubmit).mock.calls[0][0].event;
    expect(submitted).not.toHaveProperty("private_notes");
    expect(submitted).not.toHaveProperty("directions_url");
    expect(submitted).not.toHaveProperty("meeting_url");
    expect(submitted).not.toHaveProperty("school_link");
    expect(submitted.reminder_rules).toEqual([]);
    expect(submitted.source_links).toEqual([]);
    expect(submitted.screen_publication).toEqual({ mode: "hidden" });
  });
});
