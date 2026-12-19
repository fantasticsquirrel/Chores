import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";

import App from "./App";
import {
  ApiClientError,
  apiClient,
  type AuthSessionResponse,
  type NotificationItem,
} from "./api";

vi.mock("./pages/CalendarPage", async () => {
  const { useLocation: useMockLocation } =
    await vi.importActual<typeof import("react-router-dom")>(
      "react-router-dom",
    );
  return {
    CalendarPage: () => {
      const location = useMockLocation();
      return (
        <p data-testid="calendar-route">
          {location.pathname}
          {location.search}
        </p>
      );
    },
  };
});

const parentSession: AuthSessionResponse = {
  user: {
    id: 11,
    household_id: 7,
    email: "parent@example.test",
    role: "PARENT",
    is_household_owner: false,
    child_id: null,
  },
  csrf_token: "parent-csrf",
};

const childSession: AuthSessionResponse = {
  user: {
    id: 12,
    household_id: 7,
    email: "child@example.test",
    role: "CHILD",
    is_household_owner: false,
    child_id: 4,
  },
  csrf_token: "child-csrf",
};

function calendarNotification(
  id: number,
  eventId = `event-${id}`,
): NotificationItem {
  return {
    id,
    module_key: "calendar",
    category: "upcoming",
    severity: "info",
    title: "Calendar reminder",
    body: "Open Calendar for details.",
    link_url: "https://provider.example/never-open",
    read_at: null,
    created_at: "2026-12-18T09:00:00Z",
    expires_at: "2026-12-19T09:00:00Z",
    link_metadata: {
      notification_id: id,
      module_key: "calendar",
      link: { kind: "calendar_event", event_id: eventId },
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function NavigationControl() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <button onClick={() => navigate("/account")} type="button">
        Competing navigation
      </button>
      <button
        onClick={() => navigate("/notifications?notification=702")}
        type="button"
      >
        New notification
      </button>
      <output data-testid="current-route">
        {location.pathname}
        {location.search}
      </output>
    </>
  );
}

describe("notification cold-open routing", () => {
  beforeEach(() => {
    vi.spyOn(apiClient, "getMyModules").mockResolvedValue({
      modules: [
        {
          key: "calendar",
          name: "Calendar",
          description: "",
          can_manage: false,
        },
      ],
    });
    vi.spyOn(apiClient, "listNotifications").mockResolvedValue({
      items: [],
      unread_count: 0,
    });
    vi.spyOn(apiClient, "getNotificationSettings").mockResolvedValue({});
  });

  afterEach(() => vi.restoreAllMocks());

  it("resolves a signed-in notification beyond the inbox page by authoritative ID", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue(parentSession);
    const getNotification = vi
      .spyOn(apiClient, "getNotification")
      .mockResolvedValue(calendarNotification(701, "beyond-first-page"));

    render(
      <MemoryRouter initialEntries={["/notifications?notification=701"]}>
        <App />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("calendar-route")).toHaveTextContent(
      "/calendar?event=beyond-first-page",
    );
    expect(getNotification).toHaveBeenCalledWith(701);
    expect(apiClient.listNotifications).toHaveBeenCalledWith({
      unread: 0,
      limit: 100,
    });
  });

  it.each([
    ["parent", parentSession],
    ["child", childSession],
  ] as const)(
    "preserves only the notification ID through a signed-out %s login",
    async (role, session) => {
      vi.spyOn(apiClient, "getCurrentSession").mockRejectedValue(
        new ApiClientError(401, "Not authenticated.", {
          detail: "Not authenticated.",
        }),
      );
      vi.spyOn(apiClient, "getNotification").mockResolvedValue(
        calendarNotification(701),
      );
      vi.spyOn(apiClient, "login").mockResolvedValue(parentSession);
      vi.spyOn(apiClient, "childLogin").mockResolvedValue(childSession);

      render(
        <MemoryRouter initialEntries={["/notifications?notification=701"]}>
          <App />
        </MemoryRouter>,
      );

      if (role === "child") {
        fireEvent.click(await screen.findByRole("tab", { name: "Child" }));
        fireEvent.change(screen.getByLabelText("Parent Email or Username"), {
          target: { value: "parent@example.test" },
        });
        fireEvent.change(screen.getByLabelText("Child Name"), {
          target: { value: "Kid" },
        });
        fireEvent.change(screen.getByLabelText("Child Password"), {
          target: { value: "secret" },
        });
      } else {
        await screen.findByLabelText("Email or Username");
        fireEvent.change(screen.getByLabelText("Email or Username"), {
          target: { value: "parent@example.test" },
        });
        fireEvent.change(screen.getByLabelText("Password"), {
          target: { value: "secret" },
        });
      }
      fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

      expect(await screen.findByTestId("calendar-route")).toHaveTextContent(
        "/calendar?event=event-701",
      );
      expect(apiClient.getNotification).toHaveBeenCalledWith(701);
      expect(session.user.role).toBe(role === "child" ? "CHILD" : "PARENT");
    },
  );

  it("lets newer navigation retire an older lookup", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue(parentSession);
    const first = deferred<NotificationItem>();
    vi.spyOn(apiClient, "getNotification")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(calendarNotification(702, "newest"));

    render(
      <MemoryRouter initialEntries={["/notifications?notification=701"]}>
        <NavigationControl />
        <App />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(apiClient.getNotification).toHaveBeenCalledWith(701),
    );
    fireEvent.click(screen.getByRole("button", { name: "New notification" }));
    expect(await screen.findByTestId("calendar-route")).toHaveTextContent(
      "/calendar?event=newest",
    );
    first.resolve(calendarNotification(701, "stale"));
    await waitFor(() =>
      expect(screen.getByTestId("calendar-route")).toHaveTextContent(
        "/calendar?event=newest",
      ),
    );
  });

  it("retires an old account lookup before a replacement child session", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue(parentSession);
    vi.spyOn(apiClient, "logout").mockResolvedValue(undefined);
    vi.spyOn(apiClient, "childLogin").mockResolvedValue(childSession);
    vi.spyOn(apiClient, "listEligibleChores").mockResolvedValue([]);
    const oldLookup = deferred<NotificationItem>();
    vi.spyOn(apiClient, "getNotification").mockReturnValue(oldLookup.promise);

    render(
      <MemoryRouter initialEntries={["/notifications?notification=701"]}>
        <NavigationControl />
        <App />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(apiClient.getNotification).toHaveBeenCalledWith(701),
    );
    fireEvent.click(screen.getByRole("button", { name: "Log Out" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Child" }));
    fireEvent.change(screen.getByLabelText("Parent Email or Username"), {
      target: { value: "parent@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Child Name"), {
      target: { value: "Kid" },
    });
    fireEvent.change(screen.getByLabelText("Child Password"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() =>
      expect(screen.getByTestId("current-route")).toHaveTextContent(
        "/calendar",
      ),
    );

    oldLookup.resolve(calendarNotification(701, "old-account"));
    await Promise.resolve();
    expect(screen.getByTestId("current-route")).toHaveTextContent("/calendar");
    expect(screen.getByTestId("current-route")).not.toHaveTextContent(
      "event=old-account",
    );
  });

  it("fails closed for stale items, ID mismatches and malicious return state", async () => {
    vi.spyOn(apiClient, "getCurrentSession").mockResolvedValue(parentSession);
    vi.spyOn(apiClient, "getNotification").mockResolvedValue(
      calendarNotification(999),
    );

    const view = render(
      <MemoryRouter initialEntries={["/notifications?notification=701"]}>
        <NavigationControl />
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText("This notification is no longer available."),
    ).toBeVisible();
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      "/notifications",
    );

    view.unmount();
    vi.mocked(apiClient.getNotification).mockClear();
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/login",
            state: {
              notificationId: 701,
              returnTo: "https://attacker.example/collect",
            },
          },
        ]}
      >
        <NavigationControl />
        <App />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("current-route")).toHaveTextContent(
        "/parent/dashboard",
      ),
    );
    expect(apiClient.getNotification).not.toHaveBeenCalled();
  });
});
