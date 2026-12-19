import { describe, expect, it } from "vitest";

import type { FamilyModule, NotificationItem } from "../../../api/models";
import { relatedTab } from "./relatedTab";

const calendar: FamilyModule = { key: "calendar", name: "Calendar", description: "Calendar" };
const base: NotificationItem = {
  id: 41, module_key: "calendar", category: "event", severity: "info",
  title: "Calendar updated", body: "Open Family Manager to view it.",
  link_url: "/chore/calendar?event=must-not-be-parsed", read_at: null,
  created_at: "2026-12-18T10:00:00Z", expires_at: null,
};

describe("Calendar inbox navigation", () => {
  it("retains server-authorized event and occurrence context", () => {
    const item = {
      ...base,
      link_metadata: {
        notification_id: 41,
        module_key: "calendar",
        link: { kind: "calendar_event", event_id: "event/opaque", original_occurrence_key: "occurrence/opaque" },
      },
    } as NotificationItem;
    expect(relatedTab(item, [calendar], true)).toEqual({
      tab: "calendar",
      context: { eventId: "event/opaque", originalOccurrenceKey: "occurrence/opaque" },
    });
  });

  it("rejects URL-only, mismatched, and revoked Calendar destinations", () => {
    expect(relatedTab(base, [calendar], true)).toBeNull();
    expect(relatedTab({ ...base, link_metadata: { notification_id: 99, module_key: "calendar", link: { kind: "calendar_home" } } } as NotificationItem, [calendar], true)).toBeNull();
    expect(relatedTab({ ...base, link_metadata: { notification_id: 41, module_key: "calendar", link: { kind: "calendar_home" } } } as NotificationItem, [], true)).toBeNull();
  });
});
