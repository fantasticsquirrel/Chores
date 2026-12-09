import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { AppState } from "react-native";

import type { ParentToday } from "@family-manager/family-api/models";
import { apiClient } from "../../api/client";
import type { AuthSessionResponse, FamilyModule } from "../../api/models";
import { ParentHomeScreen } from "./ParentHomeScreen";

const session: AuthSessionResponse = {
  user: {
    id: 1,
    household_id: 27,
    email: "parent@example.com",
    role: "PARENT",
    is_household_owner: true,
  },
};
const childSession: AuthSessionResponse = {
  user: {
    ...session.user,
    id: 3,
    child_id: 8,
    email: "child@example.com",
    role: "CHILD",
    is_household_owner: false,
  },
};
const chores: FamilyModule = {
  key: "chores",
  name: "Chores",
  description: "Chores",
  can_manage: true,
};
const homeschool: FamilyModule = {
  key: "homeschool",
  name: "Homeschool",
  description: "School",
  can_manage: true,
};
const recipes: FamilyModule = {
  key: "recipes",
  name: "Recipes",
  description: "Cookbook",
  can_manage: true,
};

const fullToday: ParentToday = {
  date: "2026-12-09",
  timezone: "Europe/Berlin",
  next_day_at: "2099-12-10T00:00:00Z",
  sections: {
    approvals: {
      status: "ok",
      count: 2,
      samples: [
        { id: 41, label: "Mia · Dishes", child_id: 3, count: 1 },
        { id: 42, label: "Leo · Laundry", child_id: 4, count: 1 },
      ],
    },
    due: {
      status: "ok",
      count: 3,
      samples: [
        { id: 3, label: "Mia", child_id: 3, count: 2 },
        { id: 4, label: "Leo", child_id: 4, count: 1 },
      ],
    },
    homeschool: {
      status: "ok",
      count: 1,
      samples: [{ id: 3, label: "Mia", child_id: 3, count: 1 }],
    },
    inbox: {
      status: "ok",
      count: 2,
      samples: [
        { id: 90, label: "Approval waiting", child_id: null, count: 1 },
      ],
    },
  },
  household: { active_children: 2, total_owed_cents: 1550 },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function arrange(
  availableModules: FamilyModule[] = [chores, homeschool, recipes],
  today: ParentToday = fullToday,
) {
  jest
    .spyOn(apiClient, "getMyModules")
    .mockResolvedValue({ modules: availableModules });
  jest.spyOn(apiClient, "getParentToday").mockResolvedValue(today);
  jest
    .spyOn(apiClient, "getFamilyTreeCollection")
    .mockRejectedValue(new Error("Unexpected Family Tree request"));
}

describe("ParentHomeScreen Family Today", () => {
  beforeEach(() => arrange());

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("renders the server-dated compact queue and preserves parent destinations", async () => {
    const loaded = jest.fn();
    const navigate = jest.fn();
    render(
      <ParentHomeScreen
        modules={[chores, homeschool, recipes]}
        onModulesLoaded={loaded}
        onNavigate={navigate}
        session={session}
      />,
    );

    expect(await screen.findByText("2026-12-09 · Europe/Berlin")).toBeTruthy();
    expect(screen.getByText("2 pending submissions")).toBeTruthy();
    expect(screen.getByText("3 chores due")).toBeTruthy();
    expect(screen.getByText("Mia · 2")).toBeTruthy();
    expect(screen.getByText("1 child needs attendance")).toBeTruthy();
    expect(screen.getByText("2 unread notifications")).toBeTruthy();
    expect(screen.getByText("$15.50")).toBeTruthy();
    expect(apiClient.getParentToday).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(loaded).toHaveBeenCalledWith([chores, homeschool, recipes]);

    for (const [label, tab] of [
      ["Review approvals", "review"],
      ["View inbox", "notifications"],
      ["Manage Children", "children"],
      ["Open Review", "review"],
      ["Money & History", "money"],
      ["Open Homeschool", "homeschool"],
      ["Open Cookbook", "recipes"],
    ] as const) {
      fireEvent.press(screen.getByRole("button", { name: label }));
      expect(navigate).toHaveBeenLastCalledWith(tab);
    }
    fireEvent.press(screen.getByRole("button", { name: "Record Mia’s attendance" }));
    expect(navigate).toHaveBeenLastCalledWith("homeschool", { childId: 3, date: "2026-12-09" });
    fireEvent.press(screen.getByRole("button", { name: "Open Mia chores" }));
    expect(navigate).toHaveBeenLastCalledWith("chores", {
      childId: 3,
      date: "2026-12-09",
    });
  });

  it("shows unambiguous loading, empty, unavailable, and targeted retry states", async () => {
    arrange([chores, homeschool]);
    const initial = deferred<ParentToday>();
    jest.mocked(apiClient.getParentToday).mockReturnValueOnce(initial.promise);
    render(
      <ParentHomeScreen
        modules={[chores, homeschool]}
        onModulesLoaded={jest.fn()}
        onNavigate={jest.fn()}
        session={session}
      />,
    );
    expect(screen.getByText("Loading today’s queue...")).toBeTruthy();

    await act(async () =>
      initial.resolve({
        ...fullToday,
        sections: {
          approvals: { status: "unavailable" },
          due: { status: "ok", count: 0, samples: [] },
          homeschool: { status: "ok", count: 0, samples: [] },
          inbox: { status: "ok", count: 0, samples: [] },
        },
      }),
    );
    expect(await screen.findByText("Unavailable right now.")).toBeTruthy();
    expect(screen.getByText("No chores are due today.")).toBeTruthy();
    expect(screen.getByText("Attendance is complete for today.")).toBeTruthy();
    expect(screen.getByText("No unread notifications.")).toBeTruthy();

    jest.mocked(apiClient.getParentToday).mockResolvedValueOnce({
      ...fullToday,
      sections: {
        approvals: { status: "ok", count: 0, samples: [] },
      },
      household: null,
    });
    fireEvent.press(
      screen.getByRole("button", { name: "Retry chore approvals" }),
    );
    await waitFor(() =>
      expect(screen.getByText("No chore approvals are waiting.")).toBeTruthy(),
    );
    expect(apiClient.getParentToday).toHaveBeenLastCalledWith(
      "approvals",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("treats a server-omitted section as authoritative after refresh", async () => {
    render(
      <ParentHomeScreen
        modules={[chores, homeschool]}
        onModulesLoaded={jest.fn()}
        onNavigate={jest.fn()}
        session={session}
      />,
    );
    expect(await screen.findByText("Mia · Dishes")).toBeTruthy();
    jest.mocked(apiClient.getParentToday).mockResolvedValueOnce({
      ...fullToday,
      sections: { homeschool: fullToday.sections.homeschool },
      household: null,
    });
    fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByText("Mia · Dishes")).toBeNull());
    expect(screen.queryByText("Inbox")).toBeNull();
    expect(screen.queryByText("Total amount owed")).toBeNull();
    expect(screen.getByText("Homeschool attendance")).toBeTruthy();
  });

  it("clears Today immediately when an acknowledged module is externally removed", async () => {
    const next = deferred<ParentToday>();
    const loaded = jest.fn();
    const view = render(
      <ParentHomeScreen
        modules={[chores, homeschool]}
        onModulesLoaded={loaded}
        onNavigate={jest.fn()}
        session={session}
      />,
    );
    expect(await screen.findByText("Mia · Dishes")).toBeTruthy();
    jest.mocked(apiClient.getParentToday).mockReturnValueOnce(next.promise);

    view.rerender(
      <ParentHomeScreen
        modules={[homeschool]}
        onModulesLoaded={loaded}
        onNavigate={jest.fn()}
        session={session}
      />,
    );
    expect(screen.queryByText("Mia · Dishes")).toBeNull();
    expect(screen.queryByText("Approval waiting")).toBeNull();
    expect(screen.queryByText("Total amount owed")).toBeNull();
    expect(screen.getByText("Loading today’s queue...")).toBeTruthy();

    await act(async () =>
      next.resolve({
        ...fullToday,
        sections: { homeschool: fullToday.sections.homeschool },
        household: null,
      }),
    );
    expect(await screen.findByText("Homeschool attendance")).toBeTruthy();
    expect(screen.queryByText("Chore approvals")).toBeNull();
  });

  it("invalidates manage results on view-only demotion and renders only View actions", async () => {
    const next = deferred<ParentToday>();
    const view = render(
      <ParentHomeScreen
        modules={[chores, homeschool]}
        onModulesLoaded={jest.fn()}
        onNavigate={jest.fn()}
        session={session}
      />,
    );
    expect(await screen.findByRole("button", { name: "Review approvals" })).toBeTruthy();
    jest.mocked(apiClient.getParentToday).mockReturnValueOnce(next.promise);
    view.rerender(
      <ParentHomeScreen
        modules={[
          { ...chores, can_manage: false },
          { ...homeschool, can_manage: false },
        ]}
        onModulesLoaded={jest.fn()}
        onNavigate={jest.fn()}
        session={session}
      />,
    );
    expect(screen.queryByText("Mia · Dishes")).toBeNull();
    await act(async () => next.resolve(fullToday));
    expect(await screen.findByRole("button", { name: "View approvals" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Mia chores" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Mia’s attendance" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Children" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "View Review" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review approvals" })).toBeNull();
  });

  it("does not let stale module discovery or Today requests republish removed access", async () => {
    const modulesResponse = deferred<{ modules: FamilyModule[] }>();
    const firstToday = deferred<ParentToday>();
    const secondToday = deferred<ParentToday>();
    jest.mocked(apiClient.getMyModules).mockReturnValueOnce(modulesResponse.promise);
    jest
      .mocked(apiClient.getParentToday)
      .mockReturnValueOnce(firstToday.promise)
      .mockReturnValueOnce(secondToday.promise);
    const loaded = jest.fn();
    const view = render(
      <ParentHomeScreen
        modules={[chores]}
        onModulesLoaded={loaded}
        session={session}
      />,
    );
    view.rerender(
      <ParentHomeScreen modules={[]} onModulesLoaded={loaded} session={session} />,
    );
    await act(async () => {
      modulesResponse.resolve({ modules: [chores] });
      firstToday.resolve(fullToday);
    });
    expect(loaded).not.toHaveBeenCalled();
    expect(screen.queryByText("Mia · Dishes")).toBeNull();
    expect(screen.queryByText("Chores")).toBeNull();

    await act(async () =>
      secondToday.resolve({
        ...fullToday,
        sections: {},
        household: null,
      }),
    );
    expect(
      await screen.findByText(
        "No daily sections are available for your current access.",
      ),
    ).toBeTruthy();
  });

  it("refreshes the full server snapshot when the app resumes", async () => {
    arrange([chores]);
    let onChange: ((state: string) => void) | undefined;
    jest.spyOn(AppState, "addEventListener").mockImplementation((event, listener) => {
      if (event === "change") onChange = listener as (state: string) => void;
      return { remove: jest.fn() } as never;
    });
    render(
      <ParentHomeScreen
        modules={[chores]}
        onModulesLoaded={jest.fn()}
        session={session}
      />,
    );
    await waitFor(() => expect(apiClient.getParentToday).toHaveBeenCalledTimes(1));
    act(() => onChange?.("background"));
    expect(apiClient.getParentToday).toHaveBeenCalledTimes(1);
    act(() => onChange?.("active"));
    await waitFor(() => expect(apiClient.getParentToday).toHaveBeenCalledTimes(2));
    expect(apiClient.getParentToday).toHaveBeenLastCalledWith(
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("refreshes at the server-provided next_day_at boundary", async () => {
    arrange([chores]);
    jest.useFakeTimers();
    jest.spyOn(Date, "now").mockReturnValue(0);
    jest
      .mocked(apiClient.getParentToday)
      .mockResolvedValueOnce({
        ...fullToday,
        next_day_at: "1970-01-01T00:00:01.000Z",
      })
      .mockResolvedValueOnce({
        ...fullToday,
        date: "2026-12-10",
        next_day_at: "2099-12-11T00:00:00Z",
      });
    render(
      <ParentHomeScreen
        modules={[chores]}
        onModulesLoaded={jest.fn()}
        session={session}
      />,
    );
    await act(async () => Promise.resolve());
    expect(apiClient.getParentToday).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(1_000);
      await Promise.resolve();
    });
    expect(apiClient.getParentToday).toHaveBeenCalledTimes(2);
    expect(screen.getByText("2026-12-10 · Europe/Berlin")).toBeTruthy();
  });

  it("does not request or render family data for a child session", async () => {
    render(
      <ParentHomeScreen
        modules={[chores, homeschool, recipes]}
        onModulesLoaded={jest.fn()}
        session={childSession}
      />,
    );
    expect(
      screen.getByText("Parent Home is unavailable for this account."),
    ).toBeTruthy();
    await act(async () => Promise.resolve());
    expect(apiClient.getMyModules).not.toHaveBeenCalled();
    expect(apiClient.getParentToday).not.toHaveBeenCalled();
    expect(apiClient.getFamilyTreeCollection).not.toHaveBeenCalled();
    expect(screen.queryByText("Chores")).toBeNull();
    expect(screen.queryByText("Homeschool")).toBeNull();
    expect(screen.queryByText("Recipes")).toBeNull();
  });
});
