import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import App from "./App";
import { ApiClientError, apiClient } from "./api";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("Protected routes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("redirects anonymous users to login for protected routes", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockRejectedValue(
      new ApiClientError(401, "Not authenticated.", {
        detail: "Not authenticated.",
      }),
    );
    const listChildrenSpy = vi.spyOn(apiClient, "listChildren");
    listChildrenSpy.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/parent/dashboard"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Welcome Back" }),
    ).toBeVisible();
    await waitFor(() => expect(listChildrenSpy).not.toHaveBeenCalled());
  });

  it("holds the actual shell at a neutral boundary until module discovery succeeds", async () => {
    const discovery =
      deferred<Awaited<ReturnType<typeof apiClient.getMyModules>>>();
    vi.spyOn(apiClient, "getMyModules").mockReturnValue(discovery.promise);
    const listChildrenSpy = vi.spyOn(apiClient, "listChildren");

    render(
      <MemoryRouter initialEntries={["/parent/children"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Loading" }),
    ).toBeVisible();
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument();
    expect(listChildrenSpy).not.toHaveBeenCalled();

    discovery.resolve({
      modules: [
        {
          key: "chores",
          name: "Chores",
          description: "",
          can_manage: true,
        },
      ],
    });
    expect(
      await screen.findByRole("heading", { name: "Children Management" }),
    ).toBeVisible();
  });

  it("shows a retryable fail-closed boundary when module discovery fails", async () => {
    vi.spyOn(apiClient, "getMyModules").mockRejectedValueOnce(
      new Error("Discovery unavailable"),
    );
    const listChildrenSpy = vi.spyOn(apiClient, "listChildren");

    render(
      <MemoryRouter initialEntries={["/parent/children"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Session Unavailable" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Try Again" })).toBeVisible();
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument();
    expect(listChildrenSpy).not.toHaveBeenCalled();

    vi.mocked(apiClient.getMyModules).mockResolvedValue({
      modules: [
        {
          key: "chores",
          name: "Chores",
          description: "",
          can_manage: true,
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(
      await screen.findByRole("heading", { name: "Children Management" }),
    ).toBeVisible();
  });

  it("redirects child users away from parent routes", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 11,
        household_id: 1,
        email: "child@example.com",
        role: "CHILD",
        is_household_owner: false,
        child_id: 11,
      },
      csrf_token: null,
    });
    const listChildrenSpy = vi.spyOn(apiClient, "listChildren");
    const listEligibleChoresSpy = vi.spyOn(apiClient, "listEligibleChores");
    listEligibleChoresSpy.mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/parent/dashboard"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Child Today" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Parent Dashboard" }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(listChildrenSpy).not.toHaveBeenCalled());
  });

  it("redirects parent users away from child routes", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 12,
        household_id: 1,
        email: "parent@example.com",
        role: "PARENT",
        is_household_owner: false,
        child_id: null,
      },
      csrf_token: null,
    });
    const listChildrenSpy = vi.spyOn(apiClient, "listChildren");
    listChildrenSpy.mockResolvedValue([]);
    const listEligibleChoresSpy = vi.spyOn(apiClient, "listEligibleChores");

    render(
      <MemoryRouter initialEntries={["/child/today"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Today" })).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Child Today" }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(listEligibleChoresSpy).not.toHaveBeenCalled());
  });

  it("shows parent navigation and allows authenticated parent navigation between parent routes", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 13,
        household_id: 1,
        email: "parent@example.com",
        role: "PARENT",
        is_household_owner: false,
        child_id: null,
      },
      csrf_token: null,
    });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue([]);
    vi.spyOn(apiClient, "listSubmissions").mockResolvedValue([]);
    vi.spyOn(apiClient, "listSubmissionsPage").mockResolvedValue({
      items: [],
      next_cursor: null,
    });

    render(
      <MemoryRouter initialEntries={["/parent/dashboard"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Today" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Today" })).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Children" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Board" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Child Today" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Manage Children" }));
    expect(
      await screen.findByRole("heading", { name: "Children Management" }),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("link", { name: "Today" }));
    fireEvent.click(await screen.findByRole("link", { name: "Open Review" }));
    expect(
      await screen.findByRole("heading", { name: "Review" }),
    ).toBeVisible();
  });

  it("shows child navigation and keeps child users on child routes", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 14,
        household_id: 1,
        email: "child@example.com",
        role: "CHILD",
        is_household_owner: false,
        child_id: 14,
      },
      csrf_token: null,
    });
    vi.spyOn(apiClient, "listEligibleChores").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/child/today"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Child Today" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Child Today" })).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Parent Dashboard" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Children" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Board" }),
    ).not.toBeInTheDocument();
  });

  it("renders view-only modules without management controls", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 16,
        household_id: 1,
        email: "viewer@example.com",
        role: "PARENT",
        is_household_owner: false,
        child_id: null,
      },
      csrf_token: null,
    });
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [
        { key: "chores", name: "Chores", description: "", can_manage: false },
      ],
    });
    vi.spyOn(apiClient, "listChildren").mockResolvedValue([]);

    render(
      <MemoryRouter initialEntries={["/parent/children"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(
        "You have view-only access. Management controls are hidden.",
      ),
    ).toBeVisible();
    expect(
      await screen.findByRole("heading", { name: "Children Management" }),
    ).toBeVisible();
    expect(document.querySelector(".module-read-only")).not.toBeNull();
  });

  it("blocks direct access to disabled parent modules without loading module data", async () => {
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [{ key: "chores", name: "Chores", description: "" }],
    });
    const listSemestersSpy = vi.spyOn(apiClient, "listHomeschoolSemesters");

    render(
      <MemoryRouter initialEntries={["/homeschool"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Module Not Available" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "This module is not enabled for your account. Ask a household admin to update module access.",
      ),
    ).toBeVisible();
    await waitFor(() => expect(listSemestersSpy).not.toHaveBeenCalled());
  });

  it("blocks direct access to disabled child modules without loading chores", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue({
      user: {
        id: 15,
        household_id: 1,
        email: "child@example.com",
        role: "CHILD",
        is_household_owner: false,
        child_id: 14,
      },
      csrf_token: null,
    });
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({ modules: [] });
    const listEligibleChoresSpy = vi.spyOn(apiClient, "listEligibleChores");

    render(
      <MemoryRouter initialEntries={["/child/today"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Module Not Available" }),
    ).toBeVisible();
    await waitFor(() => expect(listEligibleChoresSpy).not.toHaveBeenCalled());
  });

  it("guards the actual Family Tree route when discovery omits the module", async () => {
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({ modules: [] });
    const collectionSpy = vi.spyOn(apiClient, "getFamilyTreeCollection");

    render(
      <MemoryRouter initialEntries={["/family-tree"]}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Module Not Available" }),
    ).toBeVisible();
    expect(collectionSpy).not.toHaveBeenCalled();
  });
});
