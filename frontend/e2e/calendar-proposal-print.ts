import type {
  CalendarExportConsentItem,
  CalendarMember,
  EventWrite,
} from "@family-manager/family-api";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import path from "node:path";

const HEADER_CSRF = "X-CSRF-Token";

export type SyntheticCalendarEvent = {
  id: string;
  version: number;
};

export type CalendarSearchItem = {
  event_id: string;
  title: string;
  participant_member_ids: string[];
  viewer_member_ids: string[];
};

export type PrintObservation = {
  calls: number;
  printableText: string;
};

export type PrintMediaObservation = {
  actionsHidden: boolean;
  backgroundHidden: boolean;
  copyVisible: boolean;
  mediaMatches: boolean;
  printableText: string;
};

type PrintProbeWindow = Window & {
  __calendarAcceptancePrintProbe?: {
    calls: number;
    original: Window["print"];
    printableText: string;
  };
};

function operationId(label: string): string {
  return `${label}-${randomBytes(12).toString("hex")}`;
}

function requireRecord(
  value: unknown,
  message: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null) throw new Error(message);
  return value as Record<string, unknown>;
}

export async function calendarMembers(
  request: APIRequestContext,
): Promise<CalendarMember[]> {
  const response = await request.get("/chore-api/calendar/members");
  if (response.status() !== 200) {
    throw new Error("Synthetic Calendar roster lookup failed.");
  }
  const body = requireRecord(
    await response.json(),
    "Synthetic Calendar roster lookup returned an invalid response.",
  );
  if (!Array.isArray(body.members)) {
    throw new Error(
      "Synthetic Calendar roster lookup returned an invalid response.",
    );
  }
  return body.members as CalendarMember[];
}

export function calendarSearchWindowPath(
  title: string,
  date: string,
  timezone: string,
): string {
  const query = new URLSearchParams({
    q: title,
    start: date,
    end: addCalendarDay(date),
    timezone,
  });
  return `/chore-api/calendar/search?${query}`;
}

function addCalendarDay(date: string): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export async function exactCalendarSearchItems(
  request: APIRequestContext,
  title: string,
  date: string,
  timezone: string,
): Promise<CalendarSearchItem[]> {
  const response = await request.get(
    calendarSearchWindowPath(title, date, timezone),
  );
  if (response.status() !== 200) {
    throw new Error("Synthetic Calendar search failed.");
  }
  const body = requireRecord(
    await response.json(),
    "Synthetic Calendar search returned an invalid response.",
  );
  if (!Array.isArray(body.items)) {
    throw new Error("Synthetic Calendar search returned an invalid response.");
  }
  return (body.items as CalendarSearchItem[]).filter(
    (item) => item.title === title,
  );
}

export async function createSyntheticCalendarEvent(
  request: APIRequestContext,
  csrf: string,
  event: EventWrite,
): Promise<SyntheticCalendarEvent> {
  const response = await request.post("/chore-api/calendar/events", {
    headers: { [HEADER_CSRF]: csrf },
    data: {
      operation_id: operationId("acceptance-event"),
      event,
    },
  });
  if (response.status() !== 201) {
    throw new Error("Synthetic Calendar event setup failed.");
  }
  const body = requireRecord(
    await response.json(),
    "Synthetic Calendar event setup returned an invalid response.",
  );
  const result = requireRecord(
    body.result,
    "Synthetic Calendar event setup returned an invalid response.",
  );
  const created = requireRecord(
    result.event,
    "Synthetic Calendar event setup returned an invalid response.",
  );
  if (typeof created.id !== "string" || !Number.isInteger(created.version)) {
    throw new Error(
      "Synthetic Calendar event setup returned an invalid response.",
    );
  }
  return { id: created.id, version: created.version as number };
}

export async function deleteSyntheticCalendarEvent(
  request: APIRequestContext,
  csrf: string,
  event: SyntheticCalendarEvent | undefined,
): Promise<void> {
  if (!event) return;
  const response = await request.delete(
    `/chore-api/calendar/events/${encodeURIComponent(event.id)}`,
    {
      headers: { [HEADER_CSRF]: csrf },
      data: {
        operation_id: operationId("acceptance-cleanup"),
        expected_version: event.version,
        edit_scope: "series",
      },
    },
  );
  if (![200, 404].includes(response.status())) {
    throw new Error("Synthetic Calendar event cleanup failed.");
  }
}

export async function exportConsentItem(
  request: APIRequestContext,
  memberId: string,
): Promise<CalendarExportConsentItem> {
  const response = await request.get("/chore-api/calendar/export-consent");
  if (response.status() !== 200) {
    throw new Error("Calendar export consent lookup failed.");
  }
  const body = requireRecord(
    await response.json(),
    "Calendar export consent lookup returned an invalid response.",
  );
  if (!Array.isArray(body.items)) {
    throw new Error(
      "Calendar export consent lookup returned an invalid response.",
    );
  }
  const item = (body.items as CalendarExportConsentItem[]).find(
    (candidate) => candidate.member_id === memberId,
  );
  if (!item || !Number.isInteger(item.version)) {
    throw new Error(
      "Calendar export consent lookup returned an invalid response.",
    );
  }
  return item;
}

export async function updateExportConsent(
  request: APIRequestContext,
  csrf: string,
  item: CalendarExportConsentItem,
  allowed: boolean,
): Promise<CalendarExportConsentItem> {
  const response = await request.put(
    `/chore-api/calendar/export-consent/${encodeURIComponent(item.member_id)}`,
    {
      headers: { [HEADER_CSRF]: csrf },
      data: {
        operation_id: operationId("acceptance-export-consent"),
        expected_version: item.version,
        enabled: allowed,
      },
    },
  );
  if (response.status() !== 200) {
    throw new Error("Calendar export consent update failed.");
  }
  const body = requireRecord(
    await response.json(),
    "Calendar export consent update returned an invalid response.",
  );
  const result = requireRecord(
    body.result,
    "Calendar export consent update returned an invalid response.",
  );
  if (
    result.member_id !== item.member_id ||
    result.allowed !== allowed ||
    !Number.isInteger(result.version)
  ) {
    throw new Error(
      "Calendar export consent update returned an invalid response.",
    );
  }
  return result as CalendarExportConsentItem;
}

export async function restoreExportConsent(
  request: APIRequestContext,
  csrf: string,
  memberId: string,
  allowed: boolean,
): Promise<void> {
  const current = await exportConsentItem(request, memberId);
  if (current.allowed !== allowed) {
    await updateExportConsent(request, csrf, current, allowed);
  }
}

export async function captureSyntheticDialog(
  dialog: Locator,
  captureDirectory: string,
  fileName: string,
): Promise<void> {
  try {
    await dialog.screenshot({ path: path.join(captureDirectory, fileName) });
  } catch {
    throw new Error("Synthetic Calendar dialog capture failed.");
  }
}

export async function installLocalPrintObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = window as PrintProbeWindow;
    if (target.__calendarAcceptancePrintProbe) {
      throw new Error("Print observer is already active.");
    }
    const probe = {
      calls: 0,
      original: target.print,
      printableText: "",
    };
    target.__calendarAcceptancePrintProbe = probe;
    target.print = () => {
      probe.calls += 1;
      probe.printableText =
        document.querySelector(".calendar-print-copy")?.textContent ?? "";
    };
  });
}

export async function readLocalPrintObserver(
  page: Page,
): Promise<PrintObservation> {
  return page.evaluate(() => {
    const probe = (window as PrintProbeWindow).__calendarAcceptancePrintProbe;
    return {
      calls: probe?.calls ?? -1,
      printableText: probe?.printableText ?? "",
    };
  });
}

export async function observePrintMedia(
  page: Page,
): Promise<PrintMediaObservation> {
  await page.emulateMedia({ media: "print" });
  return page.evaluate(() => {
    const host = document.querySelector(".calendar-print-preview-host");
    const copy = document.querySelector(".calendar-print-copy");
    const actions = document.querySelector(".calendar-print-preview__actions");
    const background = [...document.body.children].filter(
      (element) => element !== host,
    );
    return {
      actionsHidden:
        actions instanceof HTMLElement &&
        getComputedStyle(actions).display === "none",
      backgroundHidden:
        background.length > 0 &&
        background.every(
          (element) =>
            element instanceof HTMLElement &&
            getComputedStyle(element).display === "none",
        ),
      copyVisible:
        copy instanceof HTMLElement &&
        getComputedStyle(copy).display !== "none",
      mediaMatches: matchMedia("print").matches,
      printableText: copy?.textContent ?? "",
    };
  });
}

export async function restoreLocalPrintObserver(page: Page): Promise<void> {
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => {
    const target = window as PrintProbeWindow;
    const probe = target.__calendarAcceptancePrintProbe;
    if (!probe) return;
    target.print = probe.original;
    delete target.__calendarAcceptancePrintProbe;
  });
}
