import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import type { ParentToday } from "@family-manager/family-api/models";
import { ApiClientError, apiClient } from "../../api/client";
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

const replacementSession: AuthSessionResponse = {
  user: {
    ...session.user,
    id: 2,
    household_id: 28,
    email: "replacement@example.com",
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
const familyTree: FamilyModule = {
  key: "family-tree",
  name: "Family Tree",
  description: "History",
  can_manage: false,
};
const modules = [chores, homeschool, familyTree];

const populatedToday: ParentToday = {
  date: "2026-12-09",
  timezone: "Europe/Berlin",
  next_day_at: "2099-12-10T00:00:00Z",
  sections: {
    approvals: {
      status: "ok",
      count: 1,
      samples: [{ id: 41, label: "Mia · Dishes", child_id: 3, count: 1 }],
    },
    due: {
      status: "ok",
      count: 2,
      samples: [{ id: 3, label: "Mia", child_id: 3, count: 2 }],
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

const recoveredToday: ParentToday = {
  ...populatedToday,
  date: "2026-12-10",
  next_day_at: "2099-12-11T00:00:00Z",
  sections: {
    ...populatedToday.sections,
    approvals: {
      status: "ok",
      count: 1,
      samples: [{ id: 52, label: "Fresh approval", child_id: 5, count: 1 }],
    },
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function expectGatedHomeContentToBeAbsent() {
  expect(screen.queryByText("Mia · Dishes")).toBeNull();
  expect(screen.queryByText("Mia · 2")).toBeNull();
  expect(screen.queryByText("Approval waiting")).toBeNull();
  expect(screen.queryByText("$15.50")).toBeNull();
  expect(screen.queryByRole("button", { name: "Review approvals" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open Mia chores" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Record Mia’s attendance" })).toBeNull();
  expect(screen.queryByRole("button", { name: "View inbox" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Manage Children" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Money & History" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open family tree" })).toBeNull();
  expect(screen.queryByText("Chores")).toBeNull();
  expect(screen.queryByText("Homeschool")).toBeNull();
  expect(screen.queryByText("Family Tree")).toBeNull();
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("ParentHomeScreen authoritative access loss", () => {
  it(
    "fails closed on module discovery denial, rejects late Today data, and can recover manually",
    async () => {
      const staleToday = deferred<ParentToday>();
      const loaded = jest.fn();
      jest
        .spyOn(apiClient, "getMyModules")
        .mockResolvedValueOnce({ modules })
        .mockRejectedValueOnce(
          new ApiClientError(403, "Forbidden.", { detail: "Forbidden." }),
        )
        .mockResolvedValue({ modules });
      jest
        .spyOn(apiClient, "getParentToday")
        .mockResolvedValueOnce(populatedToday)
        .mockReturnValueOnce(staleToday.promise)
        .mockResolvedValue(recoveredToday);
      jest
        .spyOn(apiClient, "getFamilyTreeCollection")
        .mockResolvedValue({ active_people_count: 4 } as never);

      render(
        <ParentHomeScreen
          modules={modules}
          onModulesLoaded={loaded}
          onNavigate={jest.fn()}
          session={session}
        />,
      );

      expect(await screen.findByText("Mia · Dishes")).toBeTruthy();
      expect(screen.getByText("1 child needs attendance")).toBeTruthy();
      expect(screen.getByText("Approval waiting")).toBeTruthy();
      expect(screen.getByText("$15.50")).toBeTruthy();
      expect(
        await screen.findByRole("button", { name: "Open family tree" }),
      ).toBeTruthy();
      await waitFor(() => expect(loaded).toHaveBeenLastCalledWith(modules));

      fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() =>
        expect(apiClient.getMyModules).toHaveBeenCalledTimes(2),
      );
      await waitFor(() => expect(loaded).toHaveBeenLastCalledWith([]));
      expectGatedHomeContentToBeAbsent();

      await act(async () => {
        staleToday.resolve({
          ...populatedToday,
          sections: {
            ...populatedToday.sections,
            approvals: {
              status: "ok",
              count: 1,
              samples: [
                { id: 99, label: "Stale approval", child_id: 9, count: 1 },
              ],
            },
          },
        });
        await staleToday.promise;
      });
      expect(screen.queryByText("Stale approval")).toBeNull();
      expectGatedHomeContentToBeAbsent();

      fireEvent.press(screen.getByRole("button", { name: "Refresh" }));
      expect(await screen.findByText("Fresh approval")).toBeTruthy();
      expect(screen.getByText("2026-12-10 · Europe/Berlin")).toBeTruthy();
      await waitFor(() => expect(loaded).toHaveBeenLastCalledWith(modules));
      expect(
        await screen.findByRole("button", { name: "Open family tree" }),
      ).toBeTruthy();
    },
    30_000,
  );

  it(
    "does not reload stale parent authority on activation after authentication is cleared",
    async () => {
      const appStateListeners = new Set<(state: AppStateStatus) => void>();
      jest
        .spyOn(AppState, "addEventListener")
        .mockImplementation((event, listener) => {
          if (event === "change") appStateListeners.add(listener);
          return {
            remove: () => appStateListeners.delete(listener),
          } as never;
        });
      const loaded = jest.fn();
      jest
        .spyOn(apiClient, "getMyModules")
        .mockResolvedValue({ modules });
      jest
        .spyOn(apiClient, "getParentToday")
        .mockResolvedValue(populatedToday);
      jest
        .spyOn(apiClient, "getFamilyTreeCollection")
        .mockResolvedValue({ active_people_count: 4 } as never);

      const view = render(
        <ParentHomeScreen
          modules={modules}
          onModulesLoaded={loaded}
          onNavigate={jest.fn()}
          session={session}
        />,
      );
      expect(await screen.findByText("Mia · Dishes")).toBeTruthy();
      expect(
        await screen.findByRole("button", { name: "Open family tree" }),
      ).toBeTruthy();
      await waitFor(() => expect(loaded).toHaveBeenLastCalledWith(modules));

      act(() => apiClient.clearAuthentication());
      await waitFor(() => expect(loaded).toHaveBeenLastCalledWith([]));
      expectGatedHomeContentToBeAbsent();
      const moduleRequests = jest.mocked(apiClient.getMyModules).mock.calls.length;
      const todayRequests = jest.mocked(apiClient.getParentToday).mock.calls.length;
      const treeRequests = jest.mocked(apiClient.getFamilyTreeCollection).mock.calls
        .length;
      const publications = loaded.mock.calls.length;

      act(() => {
        for (const listener of appStateListeners) listener("background");
        for (const listener of appStateListeners) listener("active");
      });
      await act(async () => Promise.resolve());
      expect(apiClient.getMyModules).toHaveBeenCalledTimes(moduleRequests);
      expect(apiClient.getParentToday).toHaveBeenCalledTimes(todayRequests);
      expect(apiClient.getFamilyTreeCollection).toHaveBeenCalledTimes(treeRequests);
      expect(loaded).toHaveBeenCalledTimes(publications);
      expectGatedHomeContentToBeAbsent();

      view.rerender(
        <ParentHomeScreen
          modules={modules}
          onModulesLoaded={loaded}
          onNavigate={jest.fn()}
          session={replacementSession}
        />,
      );
      await waitFor(() =>
        expect(apiClient.getMyModules).toHaveBeenCalledTimes(moduleRequests + 1),
      );
      expect(await screen.findByText("Mia · Dishes")).toBeTruthy();
      expect(
        await screen.findByRole("button", { name: "Open family tree" }),
      ).toBeTruthy();
      expect(loaded).toHaveBeenLastCalledWith(modules);
    },
    30_000,
  );
});
