import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

type Listener = (event: {
  data?: { json: () => unknown; text: () => string };
  notification?: { data?: unknown; close: () => void };
  waitUntil: (promise: Promise<unknown>) => void;
}) => void;

function serviceWorkerHarness() {
  const listeners = new Map<string, Listener>();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const openWindow = vi.fn().mockResolvedValue(undefined);
  const source = readFileSync(
    resolve(process.cwd(), "public/service-worker.js"),
    "utf8",
  );
  const workerScope = {
    location: { origin: "https://family.example" },
    registration: { showNotification },
    addEventListener: (name: string, listener: Listener) =>
      listeners.set(name, listener),
  };
  vm.runInNewContext(source, {
    self: workerScope,
    clients: {
      matchAll: vi.fn().mockResolvedValue([]),
      openWindow,
    },
    URL,
  });
  return { listeners, openWindow, showNotification };
}

describe("browser notification service worker", () => {
  it("keeps provider content generic and lands by an opaque notification ID", async () => {
    const harness = serviceWorkerHarness();
    let pushDone = Promise.resolve();
    harness.listeners.get("push")!({
      data: {
        json: () => ({
          title: "Private event title",
          body: "Private location",
          link_url: "https://attacker.example/",
          data: { notification_id: 44, module_key: "calendar" },
        }),
        text: () => "Private fallback",
      },
      waitUntil: (promise) => {
        pushDone = Promise.resolve(promise).then(() => undefined);
      },
    });
    await pushDone;
    expect(harness.showNotification).toHaveBeenCalledWith("Family Manager", {
      body: "You have a new notification.",
      data: { notification_id: 44 },
      badge: "/chore/favicon.svg",
      icon: "/chore/favicon.svg",
    });

    let clickDone = Promise.resolve();
    harness.listeners.get("notificationclick")!({
      notification: { data: { notification_id: 44 }, close: vi.fn() },
      waitUntil: (promise) => {
        clickDone = Promise.resolve(promise).then(() => undefined);
      },
    });
    await clickDone;
    expect(harness.openWindow).toHaveBeenCalledWith(
      "https://family.example/chore/notifications?notification=44",
    );
  });

  it("rejects unexpected push data instead of accepting an injected URL", async () => {
    const harness = serviceWorkerHarness();
    let pushDone = Promise.resolve();
    harness.listeners.get("push")!({
      data: {
        json: () => ({
          data: {
            notification_id: 44,
            module_key: "calendar",
            link_url: "https://attacker.example/",
          },
        }),
        text: () => "",
      },
      waitUntil: (promise) => {
        pushDone = Promise.resolve(promise).then(() => undefined);
      },
    });
    await pushDone;
    expect(harness.showNotification.mock.calls[0][1].data).toEqual({});
  });
});
