import { describe, expect, it, jest, afterEach } from "@jest/globals";
const mockChannel = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue();
const mockPermission = jest.fn<() => Promise<{ granted: boolean }>>().mockResolvedValue({ granted: true });
const mockRequest = jest.fn<() => Promise<{ granted: boolean }>>().mockResolvedValue({ granted: false });
const mockToken = jest.fn<(...args: unknown[]) => Promise<{ data: string }>>().mockResolvedValue({ data: "ExpoPushToken[test]" });
const mockRemove = jest.fn();
const mockResponse = jest.fn(() => ({ remove: mockRemove }));
const mockRotate = jest.fn(() => ({ remove: mockRemove }));
const mockReceived = jest.fn(() => ({ remove: mockRemove }));
const mockHandler = jest.fn<(...args: unknown[]) => void>();
jest.mock("expo-notifications", () => ({ setNotificationChannelAsync: (...args: unknown[]) => mockChannel(...args), getPermissionsAsync: () => mockPermission(), requestPermissionsAsync: () => mockRequest(), getExpoPushTokenAsync: (...args: unknown[]) => mockToken(...args), addNotificationResponseReceivedListener: () => mockResponse(), addPushTokenListener: () => mockRotate(), addNotificationReceivedListener: () => mockReceived(), getLastNotificationResponseAsync: async () => null, clearLastNotificationResponseAsync: async () => {}, setNotificationHandler: (...args: unknown[]) => mockHandler(...args), AndroidImportance: { DEFAULT: 3 } }));
jest.mock("expo-device", () => ({ isDevice: true }));
jest.mock("expo-constants", () => ({ __esModule: true, default: { executionEnvironment: "standalone", easConfig: { projectId: "project-test" } } }));
import { loadNativePushRuntime } from "./nativePushRuntime.ios";
afterEach(() => { jest.clearAllMocks(); });
describe("native push runtime", () => {
 it("preserves project-scoped iOS Expo tokens, explicit permission and listener cleanup", async () => {
  const runtime = await loadNativePushRuntime(); expect(runtime).not.toBeNull();
  expect(mockRequest).not.toHaveBeenCalled(); await runtime!.channel(); await runtime!.requestPermission(); await runtime!.token();
  expect(runtime!.platform).toBe("ios"); expect(mockChannel).not.toHaveBeenCalled(); expect(mockToken).toHaveBeenCalledWith({ projectId: "project-test" });
  const stop = runtime!.listen(jest.fn(), jest.fn(), jest.fn()); stop();
  expect(mockRemove).toHaveBeenCalledTimes(3);
  const config = mockHandler.mock.calls[0][0] as { handleNotification: () => Promise<unknown> };
  expect(await config.handleNotification()).toEqual({ shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false });
 });
});
