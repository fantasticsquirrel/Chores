import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
import { AppShell } from "./AppShell";
import { useModules } from "./hooks/useModules";
import { useSessionBootstrap } from "./hooks/useSessionBootstrap";
jest.mock("./hooks/useModules");
jest.mock("./features/notifications/lib/useNativePush", () => ({
  useNativePush: () => null,
}));
jest.mock("./hooks/useSessionBootstrap");
jest.mock("./screens/calendar/CalendarDisplayScreen", () => ({
  CalendarDisplayScreen: () => null,
}));
jest.mock("./screens/calendar/CalendarScreen", () => ({
  CalendarScreen: ({
    initialIntent,
    onNavigate,
  }: {
    initialIntent?: {
      date?: string;
      eventId?: string;
      originalOccurrenceKey?: string;
    };
    onNavigate?: (intent: {
      kind: "attendance";
      childId: string;
      date: string;
      eventId: string;
      returnOccurrenceKey: string;
      href: string;
    }) => void;
  }) => {
    const { Pressable, Text } = require("react-native");
    return (
      <>
        <Text>Native calendar mounted</Text>
        {initialIntent?.eventId ? (
          <Text>{`Calendar occurrence ${initialIntent.eventId}:${initialIntent.originalOccurrenceKey}:${initialIntent.date}`}</Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            onNavigate?.({
              kind: "attendance",
              childId: "2",
              date: "2026-12-20",
              eventId: "field-trip",
              returnOccurrenceKey: "moved-occurrence",
              href: "/homeschool?attendance=2026-12-20&child=2",
            })
          }
        >
          <Text>Open exact attendance</Text>
        </Pressable>
      </>
    );
  },
}));
jest.mock("./screens/homeschool/HomeschoolScreen", () => ({
  HomeschoolScreen: ({
    initialAttendance,
    onOpenCalendar,
    onReturnToCalendar,
  }: {
    initialAttendance?: {
      childId: number;
      date: string;
      openEditor?: boolean;
    } | null;
    onOpenCalendar?: (plan: {
      childId: number;
      date: string;
      eventId: string;
      originalOccurrenceKey: string;
      title: string;
    }) => void;
    onReturnToCalendar?: () => void;
  }) => {
    const { Pressable, Text } = require("react-native");
    return (
      <>
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            onOpenCalendar?.({
              childId: 2,
              date: "2026-12-20",
              eventId: "field-trip",
              originalOccurrenceKey: "moved-occurrence",
              title: "Field trip",
            })
          }
        >
          <Text>Open planned field trip</Text>
        </Pressable>
        {initialAttendance ? (
          <Text>{`Homeschool focus ${initialAttendance.childId}:${initialAttendance.date}:${initialAttendance.openEditor === false ? "view" : "edit"}`}</Text>
        ) : null}
        {onReturnToCalendar ? (
          <Pressable accessibilityRole="button" onPress={onReturnToCalendar}>
            <Text>Back to Calendar</Text>
          </Pressable>
        ) : null}
      </>
    );
  },
}));
jest.mock("./screens/recipes/RecipesScreen", () => ({
  RecipesScreen: () => {
    const { Text } = require("react-native");
    return <Text>Native cookbook mounted</Text>;
  },
}));
jest.mock("./screens/notifications/NotificationsScreen", () => ({
  NotificationsScreen: () => {
    const { Text } = require("react-native");
    return <Text>Native inbox mounted</Text>;
  },
}));
jest.mock("./screens/parent/ChildrenScreen", () => ({
  ChildrenScreen: () => {
    const { Text } = require("react-native");
    return <Text>Children management mounted</Text>;
  },
}));
const parent = {
  user: {
    id: 1,
    email: "qa@example.test",
    role: "PARENT" as const,
    household_id: 1,
    child_id: null,
    is_household_owner: false,
  },
  csrf_token: null,
};
afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
});
function setup(tab: string, keys: string[], child = false, canManage = false) {
  jest.mocked(useModules).mockReturnValue({
    modules: keys.map((key) => ({
      key,
      name: key,
      description: key,
      can_manage: canManage,
    })) as never,
    loadModules: jest.fn<() => Promise<[]>>().mockResolvedValue([]),
    setModules: jest.fn(),
  });
  jest.mocked(useSessionBootstrap).mockReturnValue({
    activeTab: tab,
    bootstrapping: false,
    bootstrapError: null,
    session: child
      ? { ...parent, user: { ...parent.user, role: "CHILD", child_id: 3 } }
      : parent,
    setActiveTab: jest.fn(),
    handleParentLogin: jest.fn(),
    handleChildLogin: jest.fn(),
    handleLogout: jest.fn(),
    clearSession: jest.fn(),
  } as never);
}
describe("native registered parity screens", () => {
  it("mounts Recipes through actual shell when granted", () => {
    setup("recipes", ["recipes"]);
    render(<AppShell />);
    expect(screen.getByText("Native cookbook mounted")).toBeTruthy();
  });
  it.each([false, true])(
    "mounts granted inbox instead of falling through to Today child=%s",
    (child) => {
      setup("notifications", ["chores"], child);
      render(<AppShell />);
      expect(screen.getByText("Native inbox mounted")).toBeTruthy();
    },
  );
  it("does not mount child management after chores access is revoked", () => {
    setup("children", []);
    render(<AppShell />);
    expect(screen.queryByText("Children management mounted")).toBeNull();
  });
  it("round-trips an exact planned occurrence to the same student and day in view mode", () => {
    jest.mocked(useModules).mockReturnValue({
      modules: ["homeschool", "calendar"].map((key) => ({
        key,
        name: key,
        description: key,
        can_manage: false,
      })) as never,
      loadModules: jest.fn<() => Promise<[]>>().mockResolvedValue([]),
      setModules: jest.fn(),
    });
    jest.mocked(useSessionBootstrap).mockImplementation(() => {
      const React = require("react") as typeof import("react");
      const [activeTab, setActiveTab] = React.useState("homeschool");
      return {
        activeTab,
        bootstrapping: false,
        bootstrapError: null,
        session: parent,
        setActiveTab,
        handleParentLogin: jest.fn(),
        handleChildLogin: jest.fn(),
        handleLogout: jest.fn(),
        clearSession: jest.fn(),
      } as never;
    });

    render(<AppShell />);
    fireEvent.press(screen.getByText("Open planned field trip"));
    expect(
      screen.getByText(
        "Calendar occurrence field-trip:moved-occurrence:2026-12-20",
      ),
    ).toBeTruthy();
    fireEvent.press(screen.getByText("Back to Homeschool"));
    expect(screen.getByText("Homeschool focus 2:2026-12-20:view")).toBeTruthy();
    expect(screen.queryByText("Back to Calendar")).toBeNull();
  });
  it("preserves direct Calendar attendance editing and its exact return occurrence", () => {
    jest.mocked(useModules).mockReturnValue({
      modules: ["homeschool", "calendar"].map((key) => ({
        key,
        name: key,
        description: key,
        can_manage: true,
      })) as never,
      loadModules: jest.fn<() => Promise<[]>>().mockResolvedValue([]),
      setModules: jest.fn(),
    });
    jest.mocked(useSessionBootstrap).mockImplementation(() => {
      const React = require("react") as typeof import("react");
      const [activeTab, setActiveTab] = React.useState("calendar");
      return {
        activeTab,
        bootstrapping: false,
        bootstrapError: null,
        session: parent,
        setActiveTab,
        handleParentLogin: jest.fn(),
        handleChildLogin: jest.fn(),
        handleLogout: jest.fn(),
        clearSession: jest.fn(),
      } as never;
    });

    render(<AppShell />);
    fireEvent.press(screen.getByText("Open exact attendance"));
    expect(screen.getByText("Homeschool focus 2:2026-12-20:edit")).toBeTruthy();
    expect(screen.getByText("Back to Calendar")).toBeTruthy();
    fireEvent.press(screen.getByText("Back to Calendar"));
    expect(
      screen.getByText(
        "Calendar occurrence field-trip:moved-occurrence:2026-12-20",
      ),
    ).toBeTruthy();
  });
  it("shows one read-only notice for a child Calendar viewer", () => {
    setup("calendar", ["calendar"], true, false);
    render(<AppShell />);
    expect(screen.getByText("Native calendar mounted")).toBeTruthy();
    expect(screen.getAllByText("View-only access")).toHaveLength(1);
  });
  it("does not show a read-only notice for an explicit Calendar manager", () => {
    setup("calendar", ["calendar"], true, true);
    render(<AppShell />);
    expect(screen.getByText("Native calendar mounted")).toBeTruthy();
    expect(screen.queryByText("View-only access")).toBeNull();
  });
  it("does not mount Calendar from child role alone without a current grant", () => {
    setup("calendar", [], true);
    render(<AppShell />);
    expect(screen.queryByText("Native calendar mounted")).toBeNull();
  });
});
