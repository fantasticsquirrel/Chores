import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import App from "./App";
import {
  ApiClientError,
  apiClient,
  type Child,
  type Chore,
  type EligibleChore,
} from "./api";

const children: Child[] = [
  { id: 11, household_id: 1, name: "Riley", active: true },
  { id: 12, household_id: 1, name: "Maya", active: true },
];

function buildChore(overrides: Partial<Chore> = {}): Chore {
  return {
    id: 21,
    household_id: 1,
    owner_user_id: null,
    name: "Laundry",
    reward_cents: 250,
    reward_dollars: 2.5,
    start_date: "2026-02-23",
    expires_at: null,
    timeout_days: null,
    schedule_mode: "NONE",
    schedule_interval: null,
    schedule_unit: null,
    completion_mode: "PER_CHILD",
    assignment_mode: "STATIC",
    archived_at: null,
    is_active: true,
    allowed_child_ids: [11],
    rotation_order: [],
    ...overrides,
  };
}

function buildEligibleChore(
  overrides: Partial<EligibleChore> = {},
): EligibleChore {
  return {
    chore_id: 77,
    name: "Wipe table",
    reward_cents: 999,
    occurrence_date: "2026-02-23",
    expires_on: null,
    ...overrides,
  };
}

describe("Parent chores page", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "listMyParentTasks").mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads chores, children, and the parent chore workspace", async () => {
    const listChoresSpy = vi
      .spyOn(apiClient, "listChoresPage")
      .mockResolvedValue({ items: [buildChore()], next_cursor: null });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
    vi.spyOn(apiClient, "listEligibleChores").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/parent/chores"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Chores" }),
    ).toBeVisible();
    expect(screen.getByText("Daily Board")).toBeVisible();
    expect(
      await screen.findByRole("heading", { name: "Riley’s chores" }),
    ).toBeVisible();
    fireEvent.click(screen.getByText("Manage chores"));
    expect(await screen.findByText("Laundry")).toBeVisible();
    await waitFor(() =>
      expect(screen.getAllByText("Riley").length).toBeGreaterThan(0),
    );
    expect(screen.getByText("Reward: $2.50")).toBeVisible();
    expect(listChoresSpy).toHaveBeenCalledWith({
      household_id: 1,
      active_only: false,
      limit: 20,
      cursor: undefined,
    });
  });

  it("creates a rewarded child chore with selected children", async () => {
    const createdChore = buildChore({
      id: 31,
      name: "Vacuum",
      reward_cents: 0,
      reward_dollars: 0,
    });
    vi.spyOn(apiClient, "listChoresPage")
      .mockResolvedValueOnce({ items: [], next_cursor: null })
      .mockResolvedValueOnce({ items: [createdChore], next_cursor: null });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
    vi.spyOn(apiClient, "listEligibleChores").mockResolvedValue([]);
    const createChoreSpy = vi
      .spyOn(apiClient, "createChore")
      .mockResolvedValue(createdChore);

    render(
      <MemoryRouter initialEntries={["/parent/chores"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByRole("heading", { name: "Chores" });
    fireEvent.click(screen.getByText("Manage chores"));
    await screen.findByText("No chores yet. Add one above to get started.");
    fireEvent.click(screen.getAllByRole("button", { name: "Add Chore" })[0]);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Vacuum" },
    });
    fireEvent.change(screen.getByLabelText("Reward ($)"), {
      target: { value: "2.75" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Riley" }));
    fireEvent.click(screen.getByRole("button", { name: "Create Chore" }));

    await waitFor(() =>
      expect(createChoreSpy).toHaveBeenCalledWith({
        household_id: 1,
        owner_user_id: null,
        name: "Vacuum",
        reward_cents: 275,
        start_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
        expires_at: null,
        timeout_days: null,
        schedule_mode: "NONE",
        schedule_interval: null,
        schedule_unit: null,
        completion_mode: "PER_CHILD",
        assignment_mode: "STATIC",
        allowed_child_ids: [11],
        rotation_order: [],
      }),
    );
    expect(await screen.findByText("Vacuum")).toBeVisible();
  });

  it("updates an existing child chore with its reward", async () => {
    const updatedChore = buildChore({ name: "Fold towels" });
    vi.spyOn(apiClient, "listChoresPage")
      .mockResolvedValueOnce({ items: [buildChore()], next_cursor: null })
      .mockResolvedValueOnce({ items: [updatedChore], next_cursor: null });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
    vi.spyOn(apiClient, "listEligibleChores").mockResolvedValue([]);
    const updateChoreSpy = vi
      .spyOn(apiClient, "updateChore")
      .mockResolvedValue(updatedChore);

    render(
      <MemoryRouter initialEntries={["/parent/chores"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByText("Laundry");
    fireEvent.click(screen.getByText("Manage chores"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Fold towels" },
    });
    expect(screen.getByLabelText("Reward ($)")).toHaveValue(2.5);
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(updateChoreSpy).toHaveBeenCalled());
    expect(updateChoreSpy).toHaveBeenCalledWith(21, {
      household_id: 1,
      owner_user_id: null,
      name: "Fold towels",
      reward_cents: 250,
      start_date: "2026-02-23",
      expires_at: null,
      timeout_days: null,
      schedule_mode: "NONE",
      schedule_interval: null,
      schedule_unit: null,
      completion_mode: "PER_CHILD",
      assignment_mode: "STATIC",
      allowed_child_ids: [11],
      rotation_order: null,
    });
    expect(await screen.findByText("Fold towels")).toBeVisible();
  });

  it("quick-submits one child chore from the daily board", async () => {
    const eligibleChore = buildEligibleChore();
    vi.spyOn(apiClient, "listChoresPage").mockResolvedValue({
      items: [],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
    vi.spyOn(apiClient, "listEligibleChores").mockImplementation(
      async (params) => (params.child_id === 11 ? [eligibleChore] : []),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const createSubmissionSpy = vi
      .spyOn(apiClient, "createSubmission")
      .mockResolvedValue({
        id: 99,
        child_id: 11,
        for_date: "2026-02-23",
        status: "PENDING",
        items: [{ chore_id: 77, status: "PENDING" }],
      });

    render(
      <MemoryRouter initialEntries={["/parent/chores"]}>
        <App />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Wipe table/u }));

    await waitFor(() =>
      expect(createSubmissionSpy).toHaveBeenCalledWith(
        {
          for_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
          chore_ids: [77],
        },
        { child_id: 11 },
      ),
    );
    expect(screen.queryByText(/\$/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/Potential/u)).not.toBeInTheDocument();
  });

  it("submits selected chores for the selected child", async () => {
    const eligibleChore = buildEligibleChore();
    vi.spyOn(apiClient, "listChoresPage").mockResolvedValue({
      items: [],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
    vi.spyOn(apiClient, "listEligibleChores").mockImplementation(
      async (params) => (params.child_id === 11 ? [eligibleChore] : []),
    );
    const createSubmissionSpy = vi
      .spyOn(apiClient, "createSubmission")
      .mockResolvedValue({
        id: 100,
        child_id: 11,
        for_date: "2026-02-23",
        status: "PENDING",
        items: [{ chore_id: 77, status: "PENDING" }],
      });

    render(
      <MemoryRouter initialEntries={["/parent/chores"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByText("Wipe table");
    fireEvent.click(screen.getByRole("button", { name: "Select multiple" }));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: /Wipe table/u }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Submit Selected Chores" }),
    );

    await waitFor(() =>
      expect(createSubmissionSpy).toHaveBeenCalledWith(
        {
          for_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
          chore_ids: [77],
        },
        { child_id: 11 },
      ),
    );
  });

  it("archives a chore after confirmation and refreshes", async () => {
    vi.spyOn(apiClient, "listChoresPage")
      .mockResolvedValueOnce({ items: [buildChore()], next_cursor: null })
      .mockResolvedValueOnce({
        items: [
          buildChore({
            archived_at: "2026-02-24T00:00:00Z",
            is_active: false,
          }),
        ],
        next_cursor: null,
      });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
    vi.spyOn(apiClient, "listEligibleChores").mockResolvedValue([]);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const archiveChoreSpy = vi
      .spyOn(apiClient, "archiveChore")
      .mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={["/parent/chores"]}>
        <App />
      </MemoryRouter>,
    );

    await screen.findByText("Laundry");
    fireEvent.click(screen.getByText("Manage chores"));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));

    await waitFor(() => expect(archiveChoreSpy).toHaveBeenCalledWith(21, 1));
    fireEvent.change(screen.getByLabelText("Chore status"), {
      target: { value: "archived" },
    });
    const list = await screen.findByRole("list", { name: "Chores list" });
    expect(within(list).getByText("archived")).toBeVisible();
  });

  it("shows load errors", async () => {
    vi.spyOn(apiClient, "listChoresPage").mockRejectedValue(
      new ApiClientError(503, "Service unavailable", {
        detail: "Service unavailable",
      }),
    );
    vi.spyOn(apiClient, "listChildren").mockResolvedValue(children);
    vi.spyOn(apiClient, "listEligibleChores").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/parent/chores"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load chores: Service unavailable",
    );
  });
});
