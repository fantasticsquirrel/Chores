import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";

jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock(
  "expo-audio",
  () => ({
    createAudioPlayer: jest.fn(() => ({
      pause: jest.fn(),
      play: jest.fn(),
      remove: jest.fn(),
      seekTo: jest.fn(() => Promise.resolve()),
      volume: 1,
    })),
    setAudioModeAsync: jest.fn(() => Promise.resolve()),
    setIsAudioActiveAsync: jest.fn(() => Promise.resolve()),
  }),
  { virtual: true },
);
jest.mock("./hooks/useModules");
jest.mock("./hooks/useSessionBootstrap");
jest.mock("./features/notifications/lib/useNativePush", () => ({ useNativePush: () => null }));
jest.mock("./screens/calendar/CalendarScreen", () => ({
  CalendarScreen: ({ session }: { session: { user: { role: string } } }) => {
    const { Text } = require("react-native");
    return <Text>Native Calendar mounted for {session.user.role}</Text>;
  },
}));

import { useModules } from "./hooks/useModules";
import { useSessionBootstrap } from "./hooks/useSessionBootstrap";
import { AppShell } from "./AppShell";

const calendar = { key: "calendar", name: "Calendar", description: "Calendar", can_manage: false };

function setup(role: "PARENT" | "CHILD") {
  jest.mocked(useModules).mockReturnValue({ modules: [calendar], loadModules: jest.fn(async () => []), setModules: jest.fn() } as never);
  jest.mocked(useSessionBootstrap).mockReturnValue({
    activeTab: "calendar", bootstrapping: false, bootstrapError: null,
    session: { user: { id: 1, household_id: 2, email: "actor@example.test", role, child_id: role === "CHILD" ? 9 : null, is_household_owner: false } },
    setActiveTab: jest.fn(), handleParentLogin: jest.fn(), handleChildLogin: jest.fn(), handleLogout: jest.fn(), clearSession: jest.fn(),
  } as never);
}

afterEach(() => { jest.clearAllMocks(); });

describe("Calendar shell integration", () => {
  it.each(["PARENT", "CHILD"] as const)("mounts Calendar for %s with Chores off", (role) => {
    setup(role);
    render(<AppShell />);
    expect(screen.getByText(`Native Calendar mounted for ${role}`)).toBeTruthy();
    expect(screen.queryByText("This module is not enabled for your account.")).toBeNull();
  });
});
