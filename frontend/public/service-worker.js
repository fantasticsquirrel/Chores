/* global self, clients, URL */

const FALLBACK_URL = "/chore/notifications";

function notificationId(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function pushNotificationId(payload) {
  const data =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload.data
      : null;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const keys = Object.keys(data).sort();
  if (
    keys.length !== 2 ||
    keys[0] !== "module_key" ||
    keys[1] !== "notification_id"
  )
    return null;
  if (
    typeof data.module_key !== "string" ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(data.module_key)
  )
    return null;
  return notificationId(data.notification_id);
}

function landingUrl(id) {
  const url = new URL(FALLBACK_URL, self.location.origin);
  if (id !== null) url.searchParams.set("notification", String(id));
  return url.href;
}

self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = {};
    }
  }

  const id = pushNotificationId(payload);
  const options = {
    body: "You have a new notification.",
    data: id === null ? {} : { notification_id: id },
    badge: "/chore/favicon.svg",
    icon: "/chore/favicon.svg",
  };
  event.waitUntil(
    self.registration.showNotification("Family Manager", options),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = landingUrl(
    notificationId(event.notification.data?.notification_id),
  );
  event.waitUntil(
    (async () => {
      const windows = await clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const target = windows.find(
        (client) => new URL(client.url).origin === self.location.origin,
      );
      if (target) {
        await target.navigate(url);
        return target.focus();
      }
      return clients.openWindow(url);
    })(),
  );
});
