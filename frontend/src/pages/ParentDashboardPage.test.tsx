import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import type {
  ParentToday,
  TodaySection,
  TodaySectionKey,
} from "@family-manager/family-api/models";

import { ApiClientError, apiClient } from "../api";
import { AuthContext, type AuthContextValue } from "../auth/context";
import { ParentDashboardPage } from "./ParentDashboardPage";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, reject, resolve };
}

function ok(
  count: number,
  samples: Extract<TodaySection, { status: "ok" }>["samples"] = [],
): TodaySection {
  return { status: "ok", count, samples };
}

function today(
  sections: ParentToday["sections"],
  overrides: Partial<Omit<ParentToday, "sections">> = {},
): ParentToday {
  return {
    date: "2026-12-09",
    timezone: "Pacific/Kiritimati",
    next_day_at: "2099-12-10T00:00:00Z",
    sections,
    household: { active_children: 2, total_owed_cents: 1500 },
    ...overrides,
  };
}

const auth: AuthContextValue = {
  user: {
    id: 1,
    household_id: 1,
    email: "parent@example.com",
    role: "PARENT",
    is_household_owner: false,
    child_id: null,
  },
  status: "authenticated",
  moduleKeys: ["chores", "homeschool", "recipes"],
  manageableModuleKeys: ["chores", "homeschool", "recipes"],
  setAuthenticatedSession: vi.fn(),
  refreshModuleAccess: async () => {},
  clearSession: vi.fn(),
  logout: async () => {},
};

function page(value: AuthContextValue = auth) {
  return (
    <MemoryRouter>
      <AuthContext.Provider value={value}>
        <ParentDashboardPage />
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("renders the household date and scoped workflow links from the aggregate", async () => {
  vi.spyOn(apiClient, "getParentToday").mockResolvedValue(
    today({
      approvals: ok(1, [
        {
          id: 91,
          label: "Maya submitted two chores",
          child_id: 1,
          count: 2,
        },
      ]),
      due: ok(3, [
        { id: 1, label: "Maya", child_id: 1, count: 2 },
        { id: 2, label: "Leo", child_id: 2, count: 1 },
      ]),
      homeschool: ok(1, [
        { id: 2, label: "Leo", child_id: 2, count: 1 },
      ]),
      inbox: ok(2, [
        {
          id: 501,
          label: "Two schedule updates",
          child_id: null,
          count: 2,
        },
      ]),
    }),
  );

  render(
    page({
      ...auth,
      manageableModuleKeys: ["recipes"],
    }),
  );

  expect(await screen.findByText("Wednesday, December 9, 2026")).toBeVisible();
  expect(screen.getByText("Pacific Kiritimati household time")).toBeVisible();
  expect(screen.getByText("Maya submitted two chores")).toBeVisible();
  expect(screen.getByText("Two schedule updates")).toBeVisible();
  expect(screen.getByText("$15.00")).toBeVisible();

  expect(
    screen.getByRole("link", { name: "View approvals" }),
  ).toHaveAttribute("href", "/board");
  expect(
    screen.getByRole("link", { name: "View Maya’s chores" }),
  ).toHaveAttribute(
    "href",
    "/parent/chores?childId=1&date=2026-12-09",
  );
  expect(
    screen.getByRole("link", { name: "View Leo’s attendance" }),
  ).toHaveAttribute(
    "href",
    "/homeschool?childId=2&attendance=2026-12-09",
  );
  expect(
    screen.getByRole("link", { name: "View notifications" }),
  ).toHaveAttribute("href", "/notifications");
  expect(
    screen.getByRole("link", { name: "Money & History" }),
  ).toHaveAttribute("href", "/parent/money");
  expect(screen.getByRole("link", { name: "Open Cookbook" })).toHaveAttribute(
    "href",
    "/recipes",
  );
  expect(
    screen.queryByRole("link", { name: /Review approvals/u }),
  ).not.toBeInTheDocument();
});

it("renders only returned sections, distinguishes empty and unavailable, and retries sections independently", async () => {
  const approvals = deferred<ParentToday>();
  const inbox = deferred<ParentToday>();
  const request = vi
    .spyOn(apiClient, "getParentToday")
    .mockImplementation(
      (section?: TodaySectionKey): Promise<ParentToday> => {
        if (section === "approvals") return approvals.promise;
        if (section === "inbox") return inbox.promise;
        return Promise.resolve(
          today({
            approvals: { status: "unavailable" },
            due: ok(0),
            inbox: { status: "unavailable" },
          }),
        );
      },
    );

  render(page());

  expect(await screen.findByText("No chores are due today.")).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "Homeschool" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry approvals" }));
  fireEvent.click(screen.getByRole("button", { name: "Retry inbox" }));

  expect(
    screen.getByRole("button", { name: "Retrying approvals…" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Retrying inbox…" }),
  ).toBeDisabled();

  await act(async () => {
    approvals.resolve(
      today(
        {
          approvals: ok(1, [
            {
              id: 92,
              label: "Maya submitted a chore",
              child_id: 1,
              count: 1,
            },
          ]),
        },
        { household: null },
      ),
    );
  });

  expect(await screen.findByText("Maya submitted a chore")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Retrying inbox…" }),
  ).toBeDisabled();
  expect(screen.getByText("No chores are due today.")).toBeVisible();

  await act(async () => {
    inbox.resolve(
      today(
        {
          inbox: ok(1, [
            {
              id: 502,
              label: "One unread reminder",
              child_id: null,
              count: 1,
            },
          ]),
        },
        { household: null },
      ),
    );
  });

  expect(await screen.findByText("One unread reminder")).toBeVisible();
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.map(([section]) => section)).toEqual([
    undefined,
    "approvals",
    "inbox",
  ]);
  expect(request.mock.calls[1][1]?.signal).toBeInstanceOf(AbortSignal);
  expect(request.mock.calls[2][1]?.signal).toBeInstanceOf(AbortSignal);
});

it("offers one full retry after a dashboard failure", async () => {
  const request = vi
    .spyOn(apiClient, "getParentToday")
    .mockRejectedValueOnce(new Error("Today service offline"))
    .mockResolvedValueOnce(today({}));

  render(page());

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Today service offline",
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry today" }));

  expect(
    await screen.findByText(
      "No Today sections are available for your current access.",
    ),
  ).toBeVisible();
  expect(request.mock.calls.map(([section]) => section)).toEqual([
    undefined,
    undefined,
  ]);
});

it("clears every mixed-module item immediately after an authorization failure", async () => {
  const denied = deferred<ParentToday>();
  vi.spyOn(apiClient, "getParentToday").mockImplementation(
    (section?: TodaySectionKey) =>
      section === "approvals"
        ? denied.promise
        : Promise.resolve(
            today({
              approvals: { status: "unavailable" },
              inbox: ok(1, [
                {
                  id: 503,
                  label: "Private chore reminder",
                  child_id: null,
                  count: 1,
                },
              ]),
            }),
          ),
  );

  render(page());
  expect(await screen.findByText("Private chore reminder")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retry approvals" }));

  await act(async () => {
    denied.reject(
      new ApiClientError(403, "Forbidden.", { detail: "Forbidden." }),
    );
  });

  await waitFor(() =>
    expect(screen.queryByText("Private chore reminder")).not.toBeInTheDocument(),
  );
  expect(
    screen.queryByRole("heading", { name: "Approvals" }),
  ).not.toBeInTheDocument();
});

it("drops mixed inbox data on a grant change, ignores stale work, and treats reordered grants as the same scope", async () => {
  const staleRetry = deferred<ParentToday>();
  const newScope = deferred<ParentToday>();
  const request = vi
    .spyOn(apiClient, "getParentToday")
    .mockImplementationOnce(() =>
      Promise.resolve(
        today({
          approvals: { status: "unavailable" },
          inbox: ok(1, [
            {
              id: 504,
              label: "Old household inbox",
              child_id: null,
              count: 1,
            },
          ]),
        }),
      ),
    )
    .mockImplementationOnce(() => staleRetry.promise)
    .mockImplementationOnce(() => newScope.promise);

  const initialAuth = {
    ...auth,
    moduleKeys: ["chores", "recipes"],
    manageableModuleKeys: ["chores"],
  };
  const view = render(page(initialAuth));
  expect(await screen.findByText("Old household inbox")).toBeVisible();

  view.rerender(
    page({
      ...initialAuth,
      moduleKeys: ["recipes", "chores"],
    }),
  );
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Old household inbox")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Retry approvals" }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const staleSignal = request.mock.calls[1][1]?.signal;

  view.rerender(
    page({
      ...initialAuth,
      moduleKeys: ["recipes"],
      manageableModuleKeys: [],
    }),
  );

  expect(screen.queryByText("Old household inbox")).not.toBeInTheDocument();
  expect(staleSignal?.aborted).toBe(true);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));

  await act(async () => {
    staleRetry.resolve(
      today(
        {
          approvals: ok(1, [
            {
              id: 94,
              label: "Stale restricted approval",
              child_id: 1,
              count: 1,
            },
          ]),
        },
        { household: null },
      ),
    );
    newScope.resolve(
      today(
        {
          inbox: ok(1, [
            {
              id: 505,
              label: "Recipe reminder",
              child_id: null,
              count: 1,
            },
          ]),
        },
        { household: null },
      ),
    );
  });

  expect(await screen.findByText("Recipe reminder")).toBeVisible();
  expect(screen.queryByText("Stale restricted approval")).not.toBeInTheDocument();
});

it("refreshes on focus and visible resume, then removes listeners and aborts on cleanup", async () => {
  const activeRequest = deferred<ParentToday>();
  const request = vi
    .spyOn(apiClient, "getParentToday")
    .mockResolvedValueOnce(today({ due: ok(0) }))
    .mockResolvedValueOnce(today({ due: ok(0) }))
    .mockReturnValueOnce(activeRequest.promise);
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("visible");
  const view = render(page());

  await screen.findByText("No chores are due today.");
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

  visibility.mockReturnValue("hidden");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(request).toHaveBeenCalledTimes(2);
  visibility.mockReturnValue("visible");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));

  const activeSignal = request.mock.calls[2][1]?.signal;
  view.unmount();
  expect(activeSignal?.aborted).toBe(true);
  act(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(request).toHaveBeenCalledTimes(3);
});

it("refreshes at the server-provided day boundary and cancels the next boundary on cleanup", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T23:59:59.000Z"));
  const request = vi
    .spyOn(apiClient, "getParentToday")
    .mockResolvedValueOnce(
      today(
        { due: ok(0) },
        {
          timezone: "Europe/Berlin",
          next_day_at: "2026-12-10T00:00:00.000Z",
        },
      ),
    )
    .mockResolvedValueOnce(
      today(
        { due: ok(1, [{ id: 1, label: "Maya", child_id: 1, count: 1 }]) },
        {
          date: "2026-12-10",
          timezone: "Europe/Berlin",
          next_day_at: "2026-12-11T00:00:00.000Z",
        },
      ),
    );

  const view = render(page());
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.getByText("Wednesday, December 9, 2026")).toBeVisible();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Thursday, December 10, 2026")).toBeVisible();

  view.unmount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
  });
  expect(request).toHaveBeenCalledTimes(2);
});
