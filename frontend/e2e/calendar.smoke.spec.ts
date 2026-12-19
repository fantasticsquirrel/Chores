import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import type {
  AuthSessionResponse,
  AvailabilityInput,
  AvailabilityResponse,
  CalendarErrorCode,
  CalendarDisplay,
  CalendarDisplayFeed,
  CalendarDisplayFeedItem,
  CalendarDisplayPolicy,
  CalendarFilter,
  EventWrite,
} from "@family-manager/family-api";

import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type Response as PlaywrightResponse,
} from "@playwright/test";

import { loadNativeCalendarClient } from "./calendar-native-client";
import { loadNativeCalendarEditorWire } from "./calendar-editor-wire";
import {
  calendarMembers,
  captureSyntheticDialog,
  createSyntheticCalendarEvent,
  deleteSyntheticCalendarEvent,
  exactCalendarSearchItems,
  exportConsentItem,
  installLocalPrintObserver,
  observePrintMedia,
  readLocalPrintObserver,
  restoreExportConsent,
  restoreLocalPrintObserver,
  updateExportConsent,
  type SyntheticCalendarEvent,
} from "./calendar-proposal-print";
import { requireIsolatedPlaywrightSmokeConfiguration } from "../scripts/playwright-smoke-isolation";

type Login = { email: string; password: string };
type CalendarFixture = {
  household_id: number;
  other_household_id: number;
  parent_admin: Login;
  second_parent: Login;
  sam: Login;
  jo: Login;
  viewer: Login;
  other_household_account: Login;
  sam_member_id: string;
  jo_member_id: string;
  no_login_student_member_id: string;
  parent_admin_member_id: string;
  second_parent_member_id: string;
  viewer_member_id: string;
  viewer_user_id: number;
  sam_child_id: number;
  other_member_id: string;
  other_event_id: string;
  jo_conflict_event_id: string;
  homeschool_subject_id: string;
  historical_attendance_id: number;
  historical_attendance_date: string;
  historical_attendance_comment: string;
  display_safe_label: string;
  display_safe_labels: string[];
  display_private_titles: string[];
  display_source_event_ids: string[];
  event_date: string;
  event_start: string;
  event_end: string;
  conflict_start: string;
  conflict_end: string;
  event_title: string;
  share_title: string;
  timezone: string;
};

type AuthenticatedClient = {
  context: BrowserContext;
  request: APIRequestContext;
  csrf: string;
};

type CreatedSelectedEvent = {
  eventId: string;
  occurrenceKey: string;
};

type PublicDisplayPolicy = Omit<CalendarDisplayPolicy, "member_ids">;

const COOKIE_CSRF = "chore_tracker_csrf";
const HEADER_CSRF = "X-CSRF-Token";
const { baseURL: isolatedBaseURL } =
  requireIsolatedPlaywrightSmokeConfiguration(process.env);
let fixture: CalendarFixture;
let createdSelectedEvent: CreatedSelectedEvent | undefined;

const SAFE_CALENDAR_ERROR_CODES = new Set<CalendarErrorCode>([
  "validation_error",
  "not_authenticated",
  "forbidden",
  "not_found",
  "stale_version",
  "conflict_changed",
  "conflict_ack_required",
  "operation_reused",
]);

const DEFAULT_NATIVE_CALENDAR_FILTER: CalendarFilter = {
  member_ids: [],
  member_match: "any",
  include_visible_to: false,
  layers: ["events"],
  scopes: [],
  tags: [],
  statuses: [],
  busy_modes: [],
  homeschool_only: false,
  show_completed_chores: false,
};

function observePageResponse(
  page: Page,
  predicate: (response: PlaywrightResponse) => boolean,
): {
  received: (message: string) => Promise<PlaywrightResponse>;
  stop: () => void;
} {
  let observed: PlaywrightResponse | undefined;
  const listener = (response: PlaywrightResponse): void => {
    if (observed === undefined && predicate(response)) observed = response;
  };
  page.on("response", listener);
  return {
    async received(message: string): Promise<PlaywrightResponse> {
      await expect.poll(() => observed, { message }).toBeDefined();
      if (observed === undefined) throw new Error(message);
      return observed;
    },
    stop(): void {
      page.off("response", listener);
    },
  };
}

async function safeCalendarErrorCode(
  response: PlaywrightResponse,
): Promise<CalendarErrorCode | undefined> {
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown };
    };
    const code = body.error?.code;
    return typeof code === "string" &&
      SAFE_CALENDAR_ERROR_CODES.has(code as CalendarErrorCode)
      ? (code as CalendarErrorCode)
      : undefined;
  } catch {
    return undefined;
  }
}

async function requireCalendarStatus(
  response: PlaywrightResponse,
  expectedStatus: number,
  operation: string,
): Promise<void> {
  if (response.status() === expectedStatus) return;
  const code = await safeCalendarErrorCode(response);
  throw new Error(
    `${operation} failed with HTTP ${response.status()}${code ? ` (${code})` : ""}.`,
  );
}

function requiredSmokeRunId(): string {
  const value = process.env.PLAYWRIGHT_SMOKE_RUN_ID;
  if (value === undefined || !/^[A-Za-z0-9_-]{32,128}$/.test(value)) {
    throw new Error(
      "Calendar smoke requires the wrapper-issued PLAYWRIGHT_SMOKE_RUN_ID nonce.",
    );
  }
  return value;
}

const nativeSmokeDirectory = process.env.PLAYWRIGHT_SMOKE_DIR;
if (nativeSmokeDirectory === undefined || nativeSmokeDirectory === "") {
  throw new Error("Native parity requires the wrapper-owned smoke directory.");
}
const { ApiClient, ApiClientError } = await loadNativeCalendarClient({
  smokeDirectory: nativeSmokeDirectory,
  runNonce: requiredSmokeRunId(),
});
const { draftFromEvent, requestCreateInput, stableDraftKey, validateDraft } =
  await loadNativeCalendarEditorWire({
    smokeDirectory: nativeSmokeDirectory,
    runNonce: requiredSmokeRunId(),
  });

type NativeAuthenticatedClient = {
  context: BrowserContext;
  client: InstanceType<typeof ApiClient>;
  session: AuthSessionResponse;
};

function requireCalendarSeedIsolation(): void {
  if (process.env.PLAYWRIGHT_ISOLATED_DB !== "1") {
    throw new Error(
      "Calendar smoke seeding requires the wrapper-owned isolated database.",
    );
  }
  const smokeDirectory = process.env.PLAYWRIGHT_SMOKE_DIR;
  const databaseUrl = process.env.DATABASE_URL;
  if (
    smokeDirectory === undefined ||
    !path.isAbsolute(smokeDirectory) ||
    databaseUrl === undefined ||
    !databaseUrl.startsWith("sqlite:///") ||
    databaseUrl.includes("?")
  ) {
    throw new Error(
      "Calendar smoke credentials require a temporary wrapper-owned SQLite database.",
    );
  }
  const databasePath = databaseUrl.slice("sqlite:///".length);
  if (!path.isAbsolute(databasePath)) {
    throw new Error(
      "Calendar smoke credentials require a temporary wrapper-owned SQLite database.",
    );
  }
  const resolvedDirectory = realpathSync(smokeDirectory);
  const resolvedDatabase = realpathSync(databasePath);
  const relative = path.relative(resolvedDirectory, resolvedDatabase);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative) ||
    !existsSync(path.join(resolvedDirectory, ".family-manager-smoke")) ||
    (statSync(resolvedDirectory).mode & 0o077) !== 0
  ) {
    throw new Error(
      "Calendar smoke credentials require a private database inside the wrapper-owned directory.",
    );
  }
}

function assertCalendarFixture(
  value: unknown,
): asserts value is CalendarFixture {
  if (typeof value !== "object" || value === null) {
    throw new Error(
      "Calendar smoke seeding returned an invalid fixture shape.",
    );
  }
  const record = value as Record<string, unknown>;
  const loginKeys = [
    "parent_admin",
    "second_parent",
    "sam",
    "jo",
    "viewer",
    "other_household_account",
  ];
  const stringKeys = [
    "sam_member_id",
    "jo_member_id",
    "no_login_student_member_id",
    "parent_admin_member_id",
    "second_parent_member_id",
    "viewer_member_id",
    "other_member_id",
    "other_event_id",
    "jo_conflict_event_id",
    "homeschool_subject_id",
    "historical_attendance_date",
    "historical_attendance_comment",
    "display_safe_label",
    "event_date",
    "event_start",
    "event_end",
    "conflict_start",
    "conflict_end",
    "event_title",
    "share_title",
    "timezone",
  ];
  const stringArrayKeys = [
    "display_safe_labels",
    "display_private_titles",
    "display_source_event_ids",
  ];
  const validLogins = loginKeys.every((key) => {
    const login = record[key];
    return (
      typeof login === "object" &&
      login !== null &&
      typeof (login as Record<string, unknown>).email === "string" &&
      (login as Record<string, unknown>).email !== "" &&
      typeof (login as Record<string, unknown>).password === "string" &&
      (login as Record<string, unknown>).password !== ""
    );
  });
  if (
    !validLogins ||
    !stringKeys.every(
      (key) => typeof record[key] === "string" && record[key] !== "",
    ) ||
    !stringArrayKeys.every(
      (key) =>
        Array.isArray(record[key]) &&
        record[key].length > 0 &&
        record[key].every(
          (item: unknown) => typeof item === "string" && item !== "",
        ),
    ) ||
    !Number.isInteger(record.household_id) ||
    !Number.isInteger(record.other_household_id) ||
    record.household_id === record.other_household_id ||
    !Number.isInteger(record.viewer_user_id) ||
    !Number.isInteger(record.sam_child_id) ||
    !Number.isInteger(record.historical_attendance_id)
  ) {
    throw new Error(
      "Calendar smoke seeding returned an invalid fixture shape.",
    );
  }
}

function nativeApiBaseUrl(): string {
  requiredSmokeRunId();
  let origin: URL;
  try {
    origin = new URL(isolatedBaseURL);
  } catch {
    throw new Error("Native parity requires a wrapper-owned loopback origin.");
  }
  if (
    origin.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    origin.port === "" ||
    origin.username !== "" ||
    origin.password !== "" ||
    origin.pathname !== "/" ||
    origin.search !== "" ||
    origin.hash !== ""
  ) {
    throw new Error("Native parity requires a wrapper-owned loopback origin.");
  }
  return `${origin.origin}/chore-api`;
}

function playwrightCookieJarFetch(
  request: APIRequestContext,
  apiBaseUrl: string,
): typeof fetch {
  const expected = new URL(apiBaseUrl);
  return async (input, init) => {
    if (typeof input !== "string" && !(input instanceof URL)) {
      throw new Error("Native parity transport accepts URL values only.");
    }
    let target: URL;
    try {
      target = new URL(input.toString());
    } catch {
      throw new Error("Native parity transport rejected an invalid target.");
    }
    if (
      target.origin !== expected.origin ||
      (target.pathname !== expected.pathname &&
        !target.pathname.startsWith(`${expected.pathname}/`)) ||
      target.username !== "" ||
      target.password !== "" ||
      target.hash !== ""
    ) {
      throw new Error(
        "Native parity transport rejected a non-isolated target.",
      );
    }
    if (
      init?.body !== undefined &&
      init.body !== null &&
      typeof init.body !== "string"
    ) {
      throw new Error(
        "Native parity transport accepts JSON request bodies only.",
      );
    }
    if (init?.credentials !== "include") {
      throw new Error(
        "Native parity account transport must explicitly include its isolated cookie jar.",
      );
    }
    if (init?.signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const response = await request.fetch(target.toString(), {
      method: init?.method,
      headers,
      data: typeof init?.body === "string" ? init.body : undefined,
      failOnStatusCode: false,
      maxRedirects: 0,
    });
    const responseHeaders = new Headers();
    for (const { name, value } of response.headersArray()) {
      responseHeaders.append(name, value);
    }
    const status = response.status();
    const noBody = status === 204 || status === 205 || status === 304;
    return new Response(
      noBody ? null : (await response.body()).toString("utf8"),
      {
        status,
        statusText: response.statusText(),
        headers: responseHeaders,
      },
    );
  };
}

function assertSessionShape(
  session: AuthSessionResponse,
  expectedRole: "PARENT_ADMIN" | "PARENT" | "CHILD",
  expectedHouseholdId: number,
): void {
  expect(Number.isInteger(session.user.id)).toBe(true);
  expect(session.user.household_id).toBe(expectedHouseholdId);
  expect(session.user.role).toBe(expectedRole);
  expect(typeof session.user.email).toBe("string");
  expect(session.user.email.length).toBeGreaterThan(0);
  expect(typeof session.user.is_household_owner).toBe("boolean");
  expect(typeof session.csrf_token).toBe("string");
  expect(session.csrf_token?.length).toBeGreaterThan(0);
}

async function nativeAuthenticatedClient(
  browser: Browser,
  login: Login,
  expectedRole: "PARENT_ADMIN" | "PARENT" | "CHILD",
  expectedHouseholdId: number,
): Promise<NativeAuthenticatedClient> {
  const context = await browser.newContext({ baseURL: isolatedBaseURL });
  const client = new ApiClient({
    baseUrl: nativeApiBaseUrl(),
    fetchImpl: playwrightCookieJarFetch(context.request, nativeApiBaseUrl()),
  });
  try {
    const loginSession = await client.login(login);
    assertSessionShape(loginSession, expectedRole, expectedHouseholdId);
    const session = await client.getCurrentSession();
    assertSessionShape(session, expectedRole, expectedHouseholdId);
    expect(session.user.id).toBe(loginSession.user.id);
    return { context, client, session };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function expectNativeNotFound(
  operation: Promise<unknown>,
): Promise<void> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as InstanceType<typeof ApiClientError>).status).toBe(404);
    expect((error as InstanceType<typeof ApiClientError>).code).toBe(
      "not_found",
    );
    return;
  }
  throw new Error("Native parity expected an opaque not-found response.");
}

async function expectNativeModuleManagementDenied(
  operation: Promise<unknown>,
): Promise<void> {
  const expectedDetail = "Module management access denied.";
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiClientError);
    const apiError = error as InstanceType<typeof ApiClientError>;
    expect(apiError.constructor).toBe(ApiClientError);
    expect(apiError.name).toBe("ApiClientError");
    expect(apiError.status).toBe(403);
    expect(apiError.code).toBeNull();
    expect(apiError.data).toStrictEqual({ detail: expectedDetail });
    expect(apiError.detail).toBe(expectedDetail);
    expect(apiError.message).toBe(expectedDetail);
    expect(apiError.message).not.toBe("CSRF token missing or invalid.");
    return;
  }
  throw new Error("Native parity expected module management denial.");
}

async function assertWrapperOwnedBackend(
  request: APIRequestContext,
): Promise<void> {
  const response = await request.get("/chore-api/health/ready");
  expect(response.status()).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    status: "ok",
    playwright_smoke_run_id: requiredSmokeRunId(),
  });
}

function seedCalendarFixture(): CalendarFixture {
  requireCalendarSeedIsolation();
  const python = process.env.PLAYWRIGHT_BACKEND_PYTHON;
  if (python === undefined || python.trim() === "") {
    throw new Error(
      "PLAYWRIGHT_BACKEND_PYTHON must be supplied by the isolated smoke wrapper.",
    );
  }
  const backend = path.resolve(import.meta.dirname, "../../backend");
  const output = execFileSync(python, ["-m", "scripts.seed_calendar_smoke"], {
    cwd: backend,
    env: process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 1024 * 1024,
  });
  let seeded: unknown;
  try {
    seeded = JSON.parse(output);
  } catch {
    throw new Error("Calendar smoke seeding returned invalid JSON.");
  }
  assertCalendarFixture(seeded);
  return seeded;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function englishCalendarDay(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) throw new Error("Expected an ISO calendar date.");
  const value = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12),
  );
  if (value.toISOString().slice(0, 10) !== date) {
    throw new Error("Expected a real ISO calendar date.");
  }
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(value);
}

function exactAvailabilityPreview(
  response: PlaywrightResponse,
  requiredMemberIds: string[],
  start: string,
  end: string,
  timezone = fixture.timezone,
): boolean {
  if (
    response.request().method() !== "POST" ||
    new URL(response.url()).pathname !== "/chore-api/calendar/availability"
  ) {
    return false;
  }
  const input = response.request().postDataJSON() as Partial<AvailabilityInput>;
  const time = input.proposed_candidate?.time;
  return (
    time?.all_day === false &&
    time.start === start &&
    time.end === end &&
    time.timezone === timezone &&
    [...(input.required_member_ids ?? [])].sort().join("\u0000") ===
      [...requiredMemberIds].sort().join("\u0000")
  );
}

function itemOccursOnHouseholdDate(
  item: CalendarDisplayFeedItem,
  householdDate: string,
): boolean {
  const nextDate = addDays(householdDate, 1);
  if (item.all_day) {
    return (
      item.start.slice(0, 10) <= householdDate &&
      item.end.slice(0, 10) > householdDate
    );
  }
  return (
    item.start < `${nextDate}T00:00` && item.end > `${householdDate}T00:00`
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function personalEventWrite(
  memberId: string,
  title: string,
  start: string,
  end: string,
  tags: string[] = [],
  timezone = fixture.timezone,
): EventWrite {
  return {
    title,
    scope: "personal",
    time: {
      all_day: false,
      start,
      end,
      timezone,
    },
    viewer_member_ids: [],
    participants: [{ member_id: memberId, role: "required" }],
    guests: [],
    tags,
    busy_mode: "busy",
    recurrence: null,
    transport_legs: [],
    resource_reservations: [],
    reminder_rules: [],
    screen_publication: { mode: "hidden" },
    source_links: [],
  };
}

async function authenticatedClient(
  browser: Browser,
  login: Login,
): Promise<AuthenticatedClient> {
  const context = await browser.newContext({ baseURL: isolatedBaseURL });
  const response = await context.request.post("/chore-api/auth/login", {
    data: { email: login.email, password: login.password },
  });
  expect(response.status()).toBe(200);
  const csrf = (await context.cookies()).find(
    ({ name }) => name === COOKIE_CSRF,
  )?.value;
  if (csrf === undefined || csrf === "") {
    await context.close();
    throw new Error(
      "Authenticated calendar client did not receive a CSRF cookie.",
    );
  }
  return { context, request: context.request, csrf };
}

async function signIn(page: Page, login: Login): Promise<void> {
  await page.goto("/chore/login");
  await page.getByLabel("Email or Username").fill(login.email);
  await page.getByLabel("Password").fill(login.password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(/\/chore\/(?:parent\/dashboard|child\/today)$/);
  const session = await page.request.get("/chore-api/auth/me");
  expect(session.status()).toBe(200);
  await expect(session.json()).resolves.toMatchObject({
    user: { email: login.email },
  });
}

async function authenticatedCsrf(context: BrowserContext): Promise<string> {
  const csrf = (await context.cookies()).find(
    ({ name }) => name === COOKIE_CSRF,
  )?.value;
  if (csrf === undefined || csrf === "") {
    throw new Error("Signed-in Calendar context did not receive CSRF state.");
  }
  return csrf;
}

function requireSyntheticCleanupStatus(status: number): void {
  if (status !== 200) {
    throw new Error("Synthetic Calendar request cleanup failed.");
  }
}

async function expectSelectedToday(page: Page, date: string): Promise<void> {
  await expect(
    page.getByRole("region", { name: "Family calendar", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Today view", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const url = new URL(page.url());
  expect(url.pathname).toBe("/chore/calendar");
  expect(url.searchParams.get("date")).toBe(date);
  expect(url.searchParams.get("view")).toBe("today");
}

async function expectSelectedWeek(
  page: Page,
  eventDate: string,
): Promise<void> {
  await expect(
    page.getByRole("region", { name: "Family calendar", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Week view", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const url = new URL(page.url());
  expect(url.pathname).toBe("/chore/calendar");
  expect(url.searchParams.get("date")).toBe(eventDate);
  expect(url.searchParams.get("view")).toBe("week");
}

function rangePath(calendarFixture: CalendarFixture = fixture): string {
  const query = new URLSearchParams({
    start: addDays(calendarFixture.event_date, -1),
    end: addDays(calendarFixture.event_date, 2),
    timezone: calendarFixture.timezone,
  });
  return `/chore-api/calendar/range?${query}`;
}

function searchPath(
  term: string,
  calendarFixture: CalendarFixture = fixture,
): string {
  const query = new URLSearchParams({
    q: term,
    start: addDays(calendarFixture.event_date, -1),
    end: addDays(calendarFixture.event_date, 2),
    timezone: calendarFixture.timezone,
  });
  return `/chore-api/calendar/search?${query}`;
}

function privateCaptureDirectory(): string {
  const configured = process.env.PLAYWRIGHT_CALENDAR_CAPTURE_DIR;
  if (configured === undefined || !path.isAbsolute(configured)) {
    throw new Error(
      "PLAYWRIGHT_CALENDAR_CAPTURE_DIR must be an absolute private path.",
    );
  }
  mkdirSync(configured, { recursive: true, mode: 0o700 });
  const resolved = realpathSync(configured);
  if ((statSync(resolved).mode & 0o077) !== 0) {
    throw new Error(
      "PLAYWRIGHT_CALENDAR_CAPTURE_DIR must not be accessible by group or other users.",
    );
  }
  return resolved;
}

async function captureSafeCalendarDiagnostic(
  page: Page,
  captureDirectory: string,
  viewport: string,
  mode: string,
): Promise<void> {
  await test.info().attach(`calendar-diagnostic-${mode}-${viewport}`, {
    body: `viewport=${viewport}\nmode=${mode}\n`,
    contentType: "text/plain",
  });
  try {
    if (new URL(page.url()).pathname !== "/chore/calendar") return;
    await page.screenshot({
      path: path.join(
        captureDirectory,
        `calendar-diagnostic-${mode}-${viewport}.png`,
      ),
      fullPage: true,
    });
  } catch {
    // Preserve the original assertion failure if diagnostics cannot be saved.
  }
}

async function captureChildAudienceWire(
  page: Page,
  audience: Locator,
  captureDirectory: string,
  state: "before" | "after",
): Promise<void> {
  await audience.scrollIntoViewIfNeeded();
  const mask = [
    page.locator(".app-brand-session"),
    page.locator(".calendar-event"),
    page.locator(".calendar-request"),
  ];
  await page.screenshot({
    path: path.join(
      captureDirectory,
      `calendar-editor-wire-child-audience-${state}-full.png`,
    ),
    fullPage: true,
    mask,
    maskColor: "#314158",
    timeout: 5_000,
  });
  await audience.screenshot({
    path: path.join(
      captureDirectory,
      `calendar-editor-wire-child-audience-${state}-focused.png`,
    ),
    mask,
    maskColor: "#314158",
    timeout: 5_000,
  });
}

async function captureSafeKeyboardReturnFocus(
  page: Page,
  expectedName: string,
): Promise<void> {
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    return {
      tag: active.tagName.toLowerCase(),
      name: active.getAttribute("aria-label") ?? active.textContent?.trim(),
    };
  });
  expect(focus).toEqual({ tag: "button", name: expectedName });
  await test.info().attach("calendar-keyboard-focus-return", {
    body: `focus=${expectedName}\n`,
    contentType: "text/plain",
  });
}

async function createSelectedEventInBrowser(
  page: Page,
  calendarFixture: CalendarFixture = fixture,
  cacheResult = true,
): Promise<CreatedSelectedEvent> {
  await page.goto(
    `/chore/calendar?date=${calendarFixture.event_date}&view=week`,
  );
  await expectSelectedWeek(page, calendarFixture.event_date);
  await page.getByRole("button", { name: "+ Add event", exact: true }).click();
  const editor = page.getByRole("dialog", {
    name: "Add an event",
    exact: true,
  });
  await expect(editor).toBeVisible();
  const title = editor.getByRole("textbox", { name: "Title", exact: true });
  const startDate = editor.getByLabel("Start date", { exact: true });
  const starts = editor.getByLabel("Starts", { exact: true });
  const endDate = editor.getByLabel("End date", { exact: true });
  const ends = editor.getByLabel("Ends", { exact: true });
  await expect(startDate).toHaveValue(calendarFixture.event_date);
  await expect(endDate).toHaveValue(calendarFixture.event_date);
  await title.fill(calendarFixture.event_title);
  await startDate.fill(calendarFixture.event_date);
  await starts.fill("15:30");
  await endDate.fill(calendarFixture.event_date);
  await ends.fill("17:00");

  const attending = editor.getByRole("group", {
    name: "People attending",
    exact: true,
  });
  const parentRole = attending.getByRole("combobox", {
    name: "Parent 1 attendance role",
    exact: true,
  });
  const samRole = attending.getByRole("combobox", {
    name: "Sam attendance role",
    exact: true,
  });
  const joRole = attending.getByRole("combobox", {
    name: "Jo attendance role",
    exact: true,
  });
  await expect(parentRole).toHaveValue("required");
  await parentRole.selectOption({ label: "Not attending" });
  await samRole.selectOption({ label: "Required" });

  const audience = editor.getByRole("group", {
    name: "Who can see it?",
    exact: true,
  });
  await audience
    .getByRole("radio", { name: "Selected people", exact: true })
    .check();
  const parentViewer = audience.getByRole("checkbox", {
    name: "Parent 1",
    exact: true,
  });
  await expect(parentViewer).toBeChecked();
  await parentViewer.uncheck();
  await audience.getByRole("checkbox", { name: "Sam", exact: true }).check();
  await audience.getByRole("checkbox", { name: "Jo", exact: true }).check();

  const conflictPreviewReceived = page.waitForResponse((response) =>
    exactAvailabilityPreview(
      response,
      [calendarFixture.sam_member_id, calendarFixture.jo_member_id],
      `${calendarFixture.event_date}T15:30`,
      `${calendarFixture.event_date}T17:00`,
      calendarFixture.timezone,
    ),
  );
  await joRole.selectOption({ label: "Required" });
  const conflictPreview = await conflictPreviewReceived;
  expect(conflictPreview.status()).toBe(200);
  const conflictPreviewInput = conflictPreview
    .request()
    .postDataJSON() as AvailabilityInput;
  expect(conflictPreviewInput).toMatchObject({
    required_member_ids: expect.arrayContaining([
      calendarFixture.sam_member_id,
      calendarFixture.jo_member_id,
    ]),
    optional_member_ids: [],
    resource_ids: [],
    driver_member_ids: [],
    duration_minutes: 90,
    timezone: calendarFixture.timezone,
    proposed_candidate: {
      time: {
        all_day: false,
        start: `${calendarFixture.event_date}T15:30`,
        end: `${calendarFixture.event_date}T17:00`,
        timezone: calendarFixture.timezone,
      },
      busy_mode: "busy",
      transport_legs: [],
      resource_reservations: [],
    },
  });
  expect([...conflictPreviewInput.required_member_ids].sort()).toEqual(
    [calendarFixture.sam_member_id, calendarFixture.jo_member_id].sort(),
  );
  const conflictPreviewBody =
    (await conflictPreview.json()) as AvailabilityResponse;
  expect(
    conflictPreviewBody.conflicts.find(
      ({ subject_id }) => subject_id === calendarFixture.jo_member_id,
    ),
  ).toMatchObject({
    subject_kind: "member",
    subject_id: calendarFixture.jo_member_id,
    start: calendarFixture.conflict_start,
    end: calendarFixture.conflict_end,
    severity: "blocking",
    reason: "busy",
    label: "Busy",
  });
  const availabilitySummary = editor.locator(
    ".calendar-editor__availability-summary",
  );
  await expect(availabilitySummary).toBeVisible();
  const conflictHeading = availabilitySummary.getByRole("heading", {
    name: "Conflicts to review",
    exact: true,
  });
  await expect(conflictHeading).toBeVisible();
  const conflictList = conflictHeading.locator("..").getByRole("list");
  const joBusyRow = conflictList
    .getByRole("listitem")
    .filter({
      has: page.locator("strong").filter({ hasText: /^Busy$/ }),
    })
    .filter({
      has: page.locator("span").filter({
        hasText: new RegExp(
          `^Jo · ${calendarFixture.conflict_start}–${calendarFixture.conflict_end}$`,
        ),
      }),
    });
  await expect(joBusyRow).toHaveCount(1);
  await expect(joBusyRow).toBeVisible();
  await expect(joBusyRow.locator("strong")).toHaveText("Busy");
  await expect(joBusyRow.locator("span")).toHaveText(
    `Jo · ${calendarFixture.conflict_start}–${calendarFixture.conflict_end}`,
  );
  await expect(editor.getByText(/private piano/i)).toHaveCount(0);

  await audience.getByRole("checkbox", { name: "Jo", exact: true }).uncheck();
  const clearPreviewReceived = page.waitForResponse((response) =>
    exactAvailabilityPreview(
      response,
      [calendarFixture.sam_member_id],
      `${calendarFixture.event_date}T15:30`,
      `${calendarFixture.event_date}T17:00`,
      calendarFixture.timezone,
    ),
  );
  await joRole.selectOption({ label: "Not attending" });
  const clearPreview = await clearPreviewReceived;
  expect(clearPreview.status()).toBe(200);
  const clearPreviewBody = (await clearPreview.json()) as AvailabilityResponse;
  expect(clearPreviewBody.conflicts).toEqual([]);
  await expect(
    availabilitySummary.getByText("No conflicts found for the current event.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    availabilitySummary.getByRole("heading", {
      name: "Conflicts to review",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(availabilitySummary.getByRole("listitem")).toHaveCount(0);

  const advancedSummary = editor.locator("summary").filter({
    hasText: /^Reminders, private details, school, and wall$/,
  });
  await expect(advancedSummary).toHaveCount(1);
  await advancedSummary.click();
  await expect(advancedSummary.locator("..")).toHaveAttribute("open", "");
  const wallFields = editor.getByRole("group", {
    name: "Wall display",
    exact: true,
  });
  await wallFields
    .getByRole("radio", { name: "Show a safe label", exact: true })
    .check();
  await wallFields
    .getByRole("textbox", { name: "Safe wall label", exact: true })
    .fill(calendarFixture.event_title);
  const schoolFields = editor.getByRole("group", {
    name: "School plan",
    exact: true,
  });
  await schoolFields
    .getByRole("checkbox", { name: "Homeschool plan", exact: true })
    .check();
  await schoolFields
    .getByRole("checkbox", { name: "Sam student", exact: true })
    .check();
  await expect(editor.getByText("Loading school subjects…")).toHaveCount(0);
  const subjectSelector = schoolFields.getByRole("listbox", {
    name: "School subjects",
    exact: true,
  });
  const literatureOption = subjectSelector.getByRole("option", {
    name: "Literature",
    exact: true,
  });
  await expect(literatureOption).toHaveAttribute(
    "value",
    calendarFixture.homeschool_subject_id,
  );
  await subjectSelector.selectOption(calendarFixture.homeschool_subject_id);
  await expect(subjectSelector).toHaveValues([
    calendarFixture.homeschool_subject_id,
  ]);
  const eventCreated = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/chore-api/calendar/events",
  );
  await editor
    .getByRole("button", { name: "Create event", exact: true })
    .click();
  const eventCreatedResponse = await eventCreated;
  expect(eventCreatedResponse.status()).toBe(201);
  const eventCreatedBody = (await eventCreatedResponse.json()) as {
    result: { event: { id: string } };
  };
  expect(eventCreatedBody.result.event.id).not.toBe("");
  await expect(editor).toBeHidden();
  await expect(
    page.getByRole("button", {
      name: new RegExp(calendarFixture.event_title),
    }),
  ).toBeVisible();

  const response = await page.request.get(
    searchPath(calendarFixture.event_title, calendarFixture),
  );
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    items: Array<{
      event_id: string;
      title: string;
      participant_member_ids: string[];
      viewer_member_ids: string[];
      original_occurrence_key: string;
    }>;
  };
  const created = body.items.find(
    ({ title: itemTitle }) => itemTitle === calendarFixture.event_title,
  );
  expect(created).toBeDefined();
  expect(created?.event_id).toBe(eventCreatedBody.result.event.id);
  expect(created?.participant_member_ids).toContain(
    calendarFixture.sam_member_id,
  );
  expect(created?.participant_member_ids).not.toContain(
    calendarFixture.jo_member_id,
  );
  expect(created?.viewer_member_ids).toEqual([calendarFixture.sam_member_id]);
  const result = {
    eventId: created?.event_id ?? "",
    occurrenceKey: created?.original_occurrence_key ?? "",
  };
  expect(result.eventId).not.toBe("");
  expect(result.occurrenceKey).not.toBe("");
  const detail = await page.request.get(
    `/chore-api/calendar/events/${result.eventId}`,
  );
  expect(detail.status()).toBe(200);
  await expect(detail.json()).resolves.toMatchObject({
    event: {
      school_link: {
        student_member_ids: [calendarFixture.sam_member_id],
        subject_ids: [calendarFixture.homeschool_subject_id],
        attendance_backrefs: [
          expect.objectContaining({
            child_id: String(calendarFixture.sam_child_id),
            date: calendarFixture.event_date,
            href: `/homeschool?attendance=${calendarFixture.event_date}&child=${calendarFixture.sam_child_id}`,
            can_view: true,
            can_edit: true,
          }),
        ],
      },
      screen_publication: {
        mode: "safe_label",
        safe_label: calendarFixture.event_title,
      },
    },
  });
  if (cacheResult) createdSelectedEvent = result;
  return result;
}

async function ensureSelectedEventInBrowser(
  browser: Browser,
): Promise<CreatedSelectedEvent> {
  if (createdSelectedEvent !== undefined) return createdSelectedEvent;
  const context = await browser.newContext({ baseURL: isolatedBaseURL });
  const page = await context.newPage();
  try {
    await signIn(page, fixture.parent_admin);
    return await createSelectedEventInBrowser(page);
  } finally {
    await context.close();
  }
}

async function prepareIsolatedCaptureJourney(
  browser: Browser,
  calendarFixture: CalendarFixture,
): Promise<CreatedSelectedEvent> {
  const setupContext = await browser.newContext({ baseURL: isolatedBaseURL });
  const setupPage = await setupContext.newPage();
  let selected: CreatedSelectedEvent;
  try {
    await signIn(setupPage, calendarFixture.parent_admin);
    selected = await createSelectedEventInBrowser(
      setupPage,
      calendarFixture,
      false,
    );
  } finally {
    await setupContext.close();
  }

  const supportEvents = [
    {
      title: "Sam capture art practice",
      start: `${calendarFixture.event_date}T18:15`,
      end: `${calendarFixture.event_date}T18:45`,
    },
    {
      title: "Sam capture reading plan",
      start: `${calendarFixture.event_date}T19:15`,
      end: `${calendarFixture.event_date}T19:45`,
    },
  ] as const;
  const writer = await authenticatedClient(browser, calendarFixture.sam);
  const createdSupport: Array<{
    eventId: string;
    title: string;
    start: string;
  }> = [];
  try {
    for (const supportEvent of supportEvents) {
      const response = await writer.request.post("/chore-api/calendar/events", {
        headers: { [HEADER_CSRF]: writer.csrf },
        data: {
          operation_id: `capture-support-${randomBytes(12).toString("hex")}`,
          event: personalEventWrite(
            calendarFixture.sam_member_id,
            supportEvent.title,
            supportEvent.start,
            supportEvent.end,
            ["capture-fixture"],
            calendarFixture.timezone,
          ),
        },
      });
      expect(response.status()).toBe(201);
      const body = (await response.json()) as {
        affected_dates: string[];
        result: {
          event: {
            id: string;
            title: string;
            scope: string;
            time: EventWrite["time"];
          };
        };
      };
      expect(body.affected_dates).toEqual([calendarFixture.event_date]);
      expect(body.result.event).toMatchObject({
        title: supportEvent.title,
        scope: "personal",
        time: {
          all_day: false,
          start: supportEvent.start,
          end: supportEvent.end,
          timezone: calendarFixture.timezone,
        },
      });
      expect(body.result.event.id).not.toBe("");
      createdSupport.push({
        eventId: body.result.event.id,
        title: supportEvent.title,
        start: supportEvent.start,
      });
    }
  } finally {
    await writer.context.close();
  }
  expect(new Set(createdSupport.map(({ eventId }) => eventId)).size).toBe(2);

  const reader = await authenticatedClient(
    browser,
    calendarFixture.parent_admin,
  );
  try {
    const response = await reader.request.get(rangePath(calendarFixture));
    expect(response.status()).toBe(200);
    const body = (await response.json()) as {
      occurrences: Array<{
        event_id: string;
        title: string;
        display_start: string;
      }>;
    };
    expect(body.occurrences).toHaveLength(4);
    expect(body.occurrences.map(({ event_id }) => event_id).sort()).toEqual(
      [
        calendarFixture.jo_conflict_event_id,
        selected.eventId,
        ...createdSupport.map(({ eventId }) => eventId),
      ].sort(),
    );
    expect(body.occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event_id: selected.eventId,
          title: calendarFixture.event_title,
          display_start: calendarFixture.event_start,
        }),
        ...createdSupport.map(({ eventId, title, start }) =>
          expect.objectContaining({
            event_id: eventId,
            title,
            display_start: start,
          }),
        ),
      ]),
    );
  } finally {
    await reader.context.close();
  }
  return selected;
}

function publicDisplayPolicy(
  policy: CalendarDisplayPolicy,
): PublicDisplayPolicy {
  const { member_ids: _privateMemberIds, ...publicPolicy } = policy;
  void _privateMemberIds;
  return publicPolicy;
}

test.describe("isolated deployed Calendar", () => {
  test.beforeAll(async ({ request }) => {
    await assertWrapperOwnedBackend(request);
    fixture = seedCalendarFixture();
    createdSelectedEvent = undefined;
  });

  test("parent creates one selected Homeschool event in the real browser", async ({
    page,
  }) => {
    await assertWrapperOwnedBackend(page.request);
    await signIn(page, fixture.parent_admin);
    const created = await createSelectedEventInBrowser(page);
    expect(created.eventId).not.toBe("");
    expect(created.occurrenceKey).not.toBe("");
  });

  test("independent parent, Sam, Jo and other-household clients enforce range/search/detail isolation", async ({
    browser,
  }) => {
    const created = await ensureSelectedEventInBrowser(browser);
    const clients = await Promise.all([
      authenticatedClient(browser, fixture.parent_admin),
      authenticatedClient(browser, fixture.sam),
      authenticatedClient(browser, fixture.jo),
      authenticatedClient(browser, fixture.other_household_account),
    ]);
    const [parent, sam, jo, other] = clients;
    try {
      for (const client of [parent, sam]) {
        const range = await client.request.get(rangePath());
        expect(range.status()).toBe(200);
        const rangeBody = (await range.json()) as {
          occurrences: Array<{ event_id: string; title: string }>;
        };
        expect(rangeBody.occurrences).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              event_id: created.eventId,
              title: fixture.event_title,
            }),
          ]),
        );
        const search = await client.request.get(
          searchPath(fixture.event_title),
        );
        expect(search.status()).toBe(200);
        const searchBody = (await search.json()) as {
          items: Array<{ event_id: string; title: string }>;
        };
        expect(searchBody.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              event_id: created.eventId,
              title: fixture.event_title,
            }),
          ]),
        );
        expect(
          (
            await client.request.get(
              `/chore-api/calendar/events/${created.eventId}`,
            )
          ).status(),
        ).toBe(200);
      }

      for (const client of [jo, other]) {
        const range = await client.request.get(rangePath());
        expect(range.status()).toBe(200);
        const rangeBody = (await range.json()) as {
          occurrences: Array<{ event_id: string }>;
        };
        expect(
          rangeBody.occurrences.some(
            ({ event_id }) => event_id === created.eventId,
          ),
        ).toBe(false);
        const search = await client.request.get(
          searchPath(fixture.event_title),
        );
        expect(search.status()).toBe(200);
        const searchBody = (await search.json()) as {
          items: Array<{ event_id: string }>;
        };
        expect(
          searchBody.items.some(({ event_id }) => event_id === created.eventId),
        ).toBe(false);
        expect(
          (
            await client.request.get(
              `/chore-api/calendar/events/${created.eventId}`,
            )
          ).status(),
        ).toBe(404);
      }

      expect(
        (
          await parent.request.get(
            `/chore-api/calendar/events/${fixture.other_event_id}`,
          )
        ).status(),
      ).toBe(404);
      expect(
        (
          await other.request.get(
            `/chore-api/calendar/events/${fixture.other_event_id}`,
          )
        ).status(),
      ).toBe(200);
    } finally {
      await Promise.all(clients.map(({ context }) => context.close()));
    }
  });

  test("the mobile ApiClient has real HTTP parity with web (not device proof)", async ({
    browser,
    page,
  }) => {
    const created = await ensureSelectedEventInBrowser(browser);
    const clients = await Promise.all([
      nativeAuthenticatedClient(
        browser,
        fixture.parent_admin,
        "PARENT_ADMIN",
        fixture.household_id,
      ),
      nativeAuthenticatedClient(
        browser,
        fixture.sam,
        "CHILD",
        fixture.household_id,
      ),
      nativeAuthenticatedClient(
        browser,
        fixture.jo,
        "CHILD",
        fixture.household_id,
      ),
      nativeAuthenticatedClient(
        browser,
        fixture.other_household_account,
        "PARENT_ADMIN",
        fixture.other_household_id,
      ),
    ]);
    const [parent, sam, jo, other] = clients;
    const rangeRequest = {
      start: addDays(fixture.event_date, -1),
      end: addDays(fixture.event_date, 2),
      timezone: fixture.timezone,
      filter: DEFAULT_NATIVE_CALENDAR_FILTER,
    };
    const searchRequest = {
      q: fixture.event_title,
      start: rangeRequest.start,
      end: rangeRequest.end,
      timezone: fixture.timezone,
      filter: DEFAULT_NATIVE_CALENDAR_FILTER,
    };
    try {
      expect(new Set(clients.map(({ session }) => session.user.id)).size).toBe(
        clients.length,
      );

      const parentDetail = await parent.client.calendarEvent(created.eventId);
      expect(parentDetail.event).toMatchObject({
        id: created.eventId,
        title: fixture.event_title,
        scope: "selected",
      });
      const privateNote = "Parent-only native transport parity note";
      const updateOperationId = `native-update-${randomBytes(12).toString("hex")}`;
      const updated = await parent.client.calendarUpdate(created.eventId, {
        operation_id: updateOperationId,
        expected_version: parentDetail.event.version,
        edit_scope: "series",
        changes: { private_notes: privateNote },
      });
      expect(updated).toMatchObject({
        operation_id: updateOperationId,
        replayed: false,
        result: {
          event: {
            id: created.eventId,
            private_notes: privateNote,
          },
        },
      });
      expect(updated.affected_dates).toContain(fixture.event_date);

      const samMembers = await sam.client.calendarMembers();
      expect(samMembers).toMatchObject({
        timezone: fixture.timezone,
        default_member_id: fixture.sam_member_id,
      });
      expect(samMembers.members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: fixture.sam_member_id,
            kind: "child",
            is_self: true,
          }),
        ]),
      );
      const childRoster = samMembers.members.filter(
        ({ kind }) => kind === "child",
      );
      expect(
        childRoster.map(({ display_name }) => display_name).sort(),
      ).toEqual(["Jo", "Riley (no login)", "Sam"]);
      for (const { display_name } of childRoster) {
        expect(display_name).not.toContain("@");
        expect(display_name).not.toMatch(/calendar\.|example\.test/i);
      }

      const samRange = await sam.client.calendarRange(rangeRequest);
      expect(samRange.coverage).toEqual({
        start: rangeRequest.start,
        end: rangeRequest.end,
        timezone: fixture.timezone,
        complete: true,
      });
      expect(Array.isArray(samRange.source_summaries)).toBe(true);
      expect(samRange.next_cursor).toBeNull();
      const selectedOccurrence = samRange.occurrences.find(
        ({ event_id }) => event_id === created.eventId,
      );
      expect(selectedOccurrence).toMatchObject({
        event_id: created.eventId,
        title: fixture.event_title,
        scope: "selected",
        participant_member_ids: expect.arrayContaining([fixture.sam_member_id]),
      });

      const samSearch = await sam.client.calendarSearch(searchRequest);
      expect(samSearch.next_cursor).toBeNull();
      expect(samSearch.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event_id: created.eventId,
            title: fixture.event_title,
          }),
        ]),
      );
      const samDetail = await sam.client.calendarEvent(created.eventId);
      expect(samDetail.event).toMatchObject({
        id: created.eventId,
        title: fixture.event_title,
        scope: "selected",
        participants: expect.arrayContaining([
          expect.objectContaining({ member_id: fixture.sam_member_id }),
        ]),
      });
      expect(
        Object.prototype.hasOwnProperty.call(samDetail.event, "private_notes"),
      ).toBe(false);
      expect(
        Object.prototype.hasOwnProperty.call(samDetail.event, "reminder_rules"),
      ).toBe(false);

      for (const excluded of [jo, other]) {
        const excludedRange = await excluded.client.calendarRange(rangeRequest);
        expect(
          excludedRange.occurrences.some(
            ({ event_id }) => event_id === created.eventId,
          ),
        ).toBe(false);
        const excludedSearch =
          await excluded.client.calendarSearch(searchRequest);
        expect(
          excludedSearch.items.some(
            ({ event_id }) => event_id === created.eventId,
          ),
        ).toBe(false);
        await expectNativeNotFound(
          excluded.client.calendarEvent(created.eventId),
        );
      }

      const joDeniedTitle = `${fixture.event_title} native view-only write`;
      await expectNativeModuleManagementDenied(
        jo.client.calendarCreate({
          operation_id: `native-view-only-${randomBytes(12).toString("hex")}`,
          event: personalEventWrite(
            fixture.jo_member_id,
            joDeniedTitle,
            `${fixture.event_date}T20:45`,
            `${fixture.event_date}T21:15`,
          ),
        }),
      );
      const deniedNativeSearch = await jo.client.calendarSearch({
        ...searchRequest,
        q: joDeniedTitle,
      });
      expect(
        deniedNativeSearch.items.some(({ title }) => title === joDeniedTitle),
      ).toBe(false);

      const personalTitle = `${fixture.event_title} personal plan`;
      const personalWrite = personalEventWrite(
        fixture.sam_member_id,
        personalTitle,
        `${fixture.event_date}T20:15`,
        `${fixture.event_date}T20:45`,
        ["native-parity"],
      );
      const createOperationId = `native-create-${randomBytes(12).toString("hex")}`;
      const personal = await sam.client.calendarCreate({
        operation_id: createOperationId,
        event: personalWrite,
      });
      expect(personal).toMatchObject({
        operation_id: createOperationId,
        replayed: false,
        result: {
          event: {
            title: personalTitle,
            scope: "personal",
            created_by_member_id: fixture.sam_member_id,
            organizer_member_id: fixture.sam_member_id,
          },
        },
      });
      expect(personal.affected_dates).toContain(fixture.event_date);
      const personalEventId = personal.result.event.id;
      expect(typeof personalEventId).toBe("string");
      expect(personalEventId.length).toBeGreaterThan(0);

      const familyTitle = `${personalTitle} family`;
      await expect(
        sam.client.calendarCreate({
          operation_id: `native-family-denied-${randomBytes(12).toString("hex")}`,
          event: {
            ...personalWrite,
            title: familyTitle,
            scope: "family",
          },
        }),
      ).rejects.toMatchObject({ status: 403, code: "forbidden" });
      const deniedFamilySearch = await sam.client.calendarSearch({
        ...searchRequest,
        q: familyTitle,
      });
      expect(
        deniedFamilySearch.items.some(({ title }) => title === familyTitle),
      ).toBe(false);

      const samPersonalDetail = await sam.client.calendarEvent(personalEventId);
      expect(samPersonalDetail.event.id).toBe(personalEventId);
      const joPersonalRange = await jo.client.calendarRange(rangeRequest);
      expect(
        joPersonalRange.occurrences.some(
          ({ event_id }) => event_id === personalEventId,
        ),
      ).toBe(false);
      const joPersonalSearch = await jo.client.calendarSearch({
        ...searchRequest,
        q: personalTitle,
      });
      expect(
        joPersonalSearch.items.some(
          ({ event_id }) => event_id === personalEventId,
        ),
      ).toBe(false);
      await expectNativeNotFound(jo.client.calendarEvent(personalEventId));

      const otherPersonalTitle = `${fixture.event_title} unrelated household`;
      const otherPersonal = await other.client.calendarCreate({
        operation_id: `native-other-create-${randomBytes(12).toString("hex")}`,
        event: personalEventWrite(
          fixture.other_member_id,
          otherPersonalTitle,
          `${fixture.event_date}T21:00`,
          `${fixture.event_date}T21:30`,
        ),
      });
      expect(otherPersonal.result.event).toMatchObject({
        title: otherPersonalTitle,
        scope: "personal",
        created_by_member_id: fixture.other_member_id,
      });
      await expectNativeNotFound(
        parent.client.calendarEvent(otherPersonal.result.event.id),
      );

      await signIn(page, fixture.parent_admin);
      await page.goto(`/chore/calendar?date=${fixture.event_date}&view=week`);
      await expectSelectedWeek(page, fixture.event_date);
      await expect(
        page.getByRole("button", { name: new RegExp(personalTitle) }),
      ).toBeVisible();
    } finally {
      await Promise.all(clients.map(({ context }) => context.close()));
    }
  });

  test("editor wire child audience proposes a different member while its source stays private", async ({
    browser,
  }) => {
    const title = "Editor wire Sam selected proposal";
    const privateNote = "Synthetic child-only editor wire note";
    const captureDirectory = privateCaptureDirectory();
    const samContext = await browser.newContext({ baseURL: isolatedBaseURL });
    const parentContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const joContext = await browser.newContext({ baseURL: isolatedBaseURL });
    const samPage = await samContext.newPage();
    const parentPage = await parentContext.newPage();
    const joPage = await joContext.newPage();
    let sourceEvent: SyntheticCalendarEvent | undefined;
    let requestId: string | undefined;
    try {
      await samPage.setViewportSize({ width: 1100, height: 900 });
      await signIn(samPage, fixture.sam);
      const roster = await calendarMembers(samPage.request);
      await samPage.goto(
        `/chore/calendar?date=${fixture.event_date}&view=week`,
      );
      await expectSelectedWeek(samPage, fixture.event_date);
      await samPage
        .getByRole("button", { name: "+ Add my plan", exact: true })
        .click();
      const editor = samPage.getByRole("dialog", {
        name: "Add an event",
        exact: true,
      });
      await editor.waitFor({ state: "visible" });
      await editor
        .getByRole("textbox", { name: "Title", exact: true })
        .fill(title);
      await editor.getByLabel("Starts", { exact: true }).fill("18:15");
      await editor.getByLabel("Ends", { exact: true }).fill("19:15");

      const audience = editor.getByRole("group", {
        name: "Who can see it?",
        exact: true,
      });
      const sam = roster.find(({ id }) => id === fixture.sam_member_id);
      const jo = roster.find(({ id }) => id === fixture.jo_member_id);
      expect(
        roster.filter(({ can_view }) => can_view).map(({ id }) => id),
      ).toEqual([fixture.sam_member_id]);
      expect(
        roster.filter(({ can_schedule }) => can_schedule).map(({ id }) => id),
      ).toEqual([fixture.sam_member_id]);
      expect(sam).toMatchObject({
        display_name: "Sam",
        is_self: true,
        can_view: true,
        can_schedule: true,
      });
      expect(jo).toMatchObject({
        display_name: "Jo",
        is_self: false,
        active_until: null,
        can_view: false,
        can_schedule: false,
      });
      expect(jo?.display_name).not.toContain("@");
      await captureChildAudienceWire(
        samPage,
        audience,
        captureDirectory,
        "before",
      );
      const joViewer = audience.getByRole("checkbox", {
        name: "Jo",
        exact: true,
      });
      let audienceInteractionError: unknown;
      try {
        const selectedPeople = audience.getByRole("radio", {
          name: "Selected people",
          exact: true,
        });
        await selectedPeople.check();
        await expect(selectedPeople).toBeChecked();
        await expect(
          editor.getByRole("combobox", {
            name: "Jo attendance role",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(joViewer).toBeVisible({ timeout: 3_000 });
        await joViewer.check({ timeout: 3_000 });
      } catch (error: unknown) {
        audienceInteractionError = error;
      } finally {
        try {
          await captureChildAudienceWire(
            samPage,
            audience,
            captureDirectory,
            "after",
          );
        } catch (captureError: unknown) {
          if (audienceInteractionError === undefined) {
            audienceInteractionError = captureError;
          }
        }
      }
      if (audienceInteractionError) throw audienceInteractionError;
      const wholeFamily = audience.getByRole("radio", {
        name: "Whole family",
        exact: true,
      });
      await expect(wholeFamily).toBeVisible();
      await wholeFamily.check();
      await expect(wholeFamily).toBeChecked();
      await audience
        .getByRole("radio", { name: "Selected people", exact: true })
        .check();
      await expect(joViewer).toBeVisible({ timeout: 3_000 });
      await joViewer.check({ timeout: 3_000 });
      await expect(
        audience.getByRole("checkbox", { name: "Sam", exact: true }),
      ).toBeChecked();
      await expect(joViewer).toBeChecked();
      await expect(
        editor.getByRole("combobox", {
          name: "Jo attendance role",
          exact: true,
        }),
      ).toHaveCount(0);

      await editor
        .locator("summary")
        .filter({ hasText: /^Reminders, private details, school, and wall$/ })
        .click();
      await editor
        .getByLabel("Private notes", { exact: true })
        .fill(privateNote);

      const personalEventCreated = samPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/chore-api/calendar/events",
      );
      const requestCreated = samPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/chore-api/calendar/requests",
      );
      await editor
        .getByRole("button", { name: "Ask to share", exact: true })
        .click();
      const [personalResponse, requestResponse] = await Promise.all([
        personalEventCreated,
        requestCreated,
      ]);
      await requireCalendarStatus(
        personalResponse,
        201,
        "Child editor wire private source",
      );
      await requireCalendarStatus(
        requestResponse,
        201,
        "Child editor wire selected request",
      );

      const personalBody = (await personalResponse.json()) as {
        result: {
          event: {
            id: string;
            version: number;
            scope: string;
            viewers: Array<{ member_id: string }>;
            participants: Array<{ member_id: string }>;
          };
        };
      };
      sourceEvent = {
        id: personalBody.result.event.id,
        version: personalBody.result.event.version,
      };
      const requestBody = (await requestResponse.json()) as {
        result: {
          request: {
            id: string;
            version: number;
            state: string;
            source_event_id: string;
            proposal: Record<string, unknown> & {
              suggested_member_ids: string[];
              private_fields_present: boolean;
            };
          };
        };
      };
      requestId = requestBody.result.request.id;

      const personalInput = personalResponse.request().postDataJSON() as {
        event: Record<string, unknown> & {
          scope: string;
          viewer_member_ids: string[];
          participants: Array<{ member_id: string; role: string }>;
        };
      };
      expect(personalInput.event.scope).toBe("personal");
      expect(personalInput.event.viewer_member_ids).toEqual([]);
      expect(personalInput.event.participants).toEqual([
        { member_id: fixture.sam_member_id, role: "required" },
      ]);
      expect(Object.hasOwn(personalInput.event, "private_notes")).toBe(true);
      expect(personalBody.result.event.scope).toBe("personal");
      expect(personalBody.result.event.viewers).toEqual([]);
      expect(personalBody.result.event.participants).toEqual([
        expect.objectContaining({ member_id: fixture.sam_member_id }),
      ]);

      const requestInput = requestResponse.request().postDataJSON() as {
        kind: string;
        source_event_id: string;
        proposal: Record<string, unknown> & {
          requested_scope: string;
          suggested_member_ids: string[];
          private_fields_present: boolean;
        };
      };
      expect(requestInput.kind).toBe("promote_event");
      expect(requestInput.source_event_id).toBe(sourceEvent.id);
      expect([...requestInput.proposal.suggested_member_ids].sort()).toEqual(
        [fixture.sam_member_id, fixture.jo_member_id].sort(),
      );
      expect(requestInput.proposal.requested_scope).toBe("selected");
      expect(requestInput.proposal.private_fields_present).toBe(true);
      for (const key of [
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
      ]) {
        expect(Object.hasOwn(requestInput.proposal, key)).toBe(false);
      }
      expect(requestBody.result.request.state).toBe("pending");
      expect(requestBody.result.request.source_event_id).toBe(sourceEvent.id);
      expect(requestBody.result.request.proposal.private_fields_present).toBe(
        true,
      );
      expect(
        [...requestBody.result.request.proposal.suggested_member_ids].sort(),
      ).toEqual([fixture.sam_member_id, fixture.jo_member_id].sort());

      const childSource = await samPage.request.get(
        `/chore-api/calendar/events/${sourceEvent.id}`,
      );
      expect(childSource.status()).toBe(200);
      const childSourceBody = (await childSource.json()) as {
        event: Record<string, unknown> & {
          scope: string;
          viewers: Array<{ member_id: string }>;
          participants: Array<{ member_id: string }>;
        };
      };
      expect(childSourceBody.event.scope).toBe("personal");
      expect(childSourceBody.event.viewers).toEqual([]);
      expect(childSourceBody.event.participants).toEqual([
        expect.objectContaining({ member_id: fixture.sam_member_id }),
      ]);
      expect(Object.hasOwn(childSourceBody.event, "private_notes")).toBe(true);

      await signIn(joPage, fixture.jo);
      expect(
        await exactCalendarSearchItems(
          joPage.request,
          title,
          fixture.event_date,
          fixture.timezone,
        ),
      ).toHaveLength(0);
      const joSource = await joPage.request.get(
        `/chore-api/calendar/events/${sourceEvent.id}`,
      );
      expect(joSource.status()).toBe(404);
      const joRequest = await joPage.request.get(
        `/chore-api/calendar/requests/${requestId}`,
      );
      expect(joRequest.status()).toBe(404);

      await signIn(parentPage, fixture.second_parent);
      const parentSearchItems = await exactCalendarSearchItems(
        parentPage.request,
        title,
        fixture.event_date,
        fixture.timezone,
      );
      expect(parentSearchItems).toHaveLength(1);
      expect(parentSearchItems[0].event_id).toBe(sourceEvent.id);
      expect(parentSearchItems[0].title).toBe(title);
      expect(parentSearchItems[0].participant_member_ids).toEqual([
        fixture.sam_member_id,
      ]);
      expect(parentSearchItems[0].viewer_member_ids).toEqual([]);
      for (const key of [
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
      ]) {
        expect(Object.hasOwn(parentSearchItems[0], key)).toBe(false);
      }
      const parentRequest = await parentPage.request.get(
        `/chore-api/calendar/requests/${requestId}`,
      );
      expect(parentRequest.status()).toBe(200);
      const parentRequestBody = (await parentRequest.json()) as {
        request: {
          state: string;
          source_event_id: string;
          proposal: Record<string, unknown> & {
            private_fields_present: boolean;
          };
        };
      };
      expect(parentRequestBody.request.state).toBe("pending");
      expect(parentRequestBody.request.source_event_id).toBe(sourceEvent.id);
      expect(parentRequestBody.request.proposal.private_fields_present).toBe(
        true,
      );
      for (const key of [
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
      ]) {
        expect(Object.hasOwn(parentRequestBody.request.proposal, key)).toBe(
          false,
        );
      }

      const parentSource = await parentPage.request.get(
        `/chore-api/calendar/events/${sourceEvent.id}`,
      );
      expect(parentSource.status()).toBe(200);
      const parentSourceBody = (await parentSource.json()) as {
        event: Record<string, unknown>;
      };
      for (const key of [
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
      ]) {
        expect(Object.hasOwn(parentSourceBody.event, key)).toBe(false);
      }

      await parentPage.goto(
        `/chore/calendar?date=${fixture.event_date}&view=week`,
      );
      const requestCard = parentPage.getByRole("article").filter({
        hasText: title,
      });
      await expect(requestCard).toBeVisible();
      await requestCard
        .getByRole("button", { name: title, exact: true })
        .click();
      const review = parentPage.getByRole("dialog", {
        name: title,
        exact: true,
      });
      await expect(review).toBeVisible();
      const reviewAudience = review
        .getByText("Audience", { exact: true })
        .locator("..")
        .locator("dd");
      await expect(reviewAudience).toContainText("Sam");
      await expect(reviewAudience).toContainText("Jo");
      await expect(
        review.getByText(
          "This request includes private details. They stay private and are not included in the shared event.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        review.getByLabel("Private notes", { exact: true }),
      ).toHaveCount(0);
      await expect(
        review.getByLabel("Reminder 1", { exact: true }),
      ).toHaveCount(0);
    } finally {
      if (requestId) {
        const current = await samPage.request.get(
          `/chore-api/calendar/requests/${requestId}`,
        );
        if (current.status() === 200) {
          const body = (await current.json()) as {
            request: { state: string; version: number };
          };
          if (body.request.state === "pending") {
            const withdrawn = await samPage.request.post(
              `/chore-api/calendar/requests/${requestId}/withdraw`,
              {
                headers: {
                  [HEADER_CSRF]: await authenticatedCsrf(samContext),
                },
                data: {
                  operation_id: `editor-wire-withdraw-${randomBytes(12).toString("hex")}`,
                  expected_version: body.request.version,
                },
              },
            );
            requireSyntheticCleanupStatus(withdrawn.status());
          }
        }
      }
      if (sourceEvent) {
        const current = await samPage.request.get(
          `/chore-api/calendar/events/${sourceEvent.id}`,
        );
        if (current.status() === 200) {
          const body = (await current.json()) as {
            event: { version: number };
          };
          sourceEvent.version = body.event.version;
        }
        await deleteSyntheticCalendarEvent(
          samPage.request,
          await authenticatedCsrf(samContext),
          sourceEvent,
        );
      }
      await Promise.all([
        samContext.close(),
        parentContext.close(),
        joContext.close(),
      ]);
    }
  });

  test("editor wire redacted parent edit omits creator-private fields from PATCH", async ({
    browser,
  }) => {
    const eventDate = addDays(fixture.event_date, 42);
    const title = "Editor wire supervised school plan";
    const updatedTitle = "Editor wire supervised school plan updated";
    const creator = await authenticatedClient(browser, fixture.parent_admin);
    const reviewerContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const reviewerPage = await reviewerContext.newPage();
    let created: SyntheticCalendarEvent | undefined;
    let testFailure: { error: unknown } | undefined;
    try {
      created = await createSyntheticCalendarEvent(
        creator.request,
        creator.csrf,
        {
          ...personalEventWrite(
            fixture.parent_admin_member_id,
            title,
            `${eventDate}T14:00`,
            `${eventDate}T15:00`,
            ["editor-wire-school"],
          ),
          scope: "selected",
          viewer_member_ids: [
            fixture.second_parent_member_id,
            fixture.sam_member_id,
          ],
          participants: [
            { member_id: fixture.sam_member_id, role: "required" },
            { member_id: fixture.second_parent_member_id, role: "optional" },
          ],
          private_notes: "Synthetic creator-only supervision note",
          reminder_rules: [
            {
              kind: "offset",
              amount: 25,
              unit: "minutes",
              channels: ["in_app"],
            },
          ],
          school_link: {
            student_member_ids: [fixture.sam_member_id],
            subject_ids: [fixture.homeschool_subject_id],
          },
        },
      );
      const creatorPreimageResponse = await creator.request.get(
        `/chore-api/calendar/events/${created.id}`,
      );
      expect(creatorPreimageResponse.status()).toBe(200);
      const creatorPreimage = (await creatorPreimageResponse.json()) as {
        event: {
          title: string;
          tags: string[];
          private_notes: string;
          reminder_rules: Array<{
            kind: string;
            amount: number;
            unit: string;
            channels: string[];
          }>;
          school_link: {
            student_member_ids: string[];
            subject_ids: string[];
            attendance_backrefs: Array<{
              child_id: string;
              date: string;
              href: string;
              can_view: boolean;
              can_edit: boolean;
            }>;
          };
        };
      };
      expect(creatorPreimage.event.title).toBe(title);
      expect(creatorPreimage.event.tags).toEqual(["editor-wire-school"]);
      expect(creatorPreimage.event.reminder_rules).toEqual([
        {
          kind: "offset",
          amount: 25,
          unit: "minutes",
          channels: ["in_app"],
        },
      ]);
      expect(creatorPreimage.event.school_link).toEqual({
        student_member_ids: [fixture.sam_member_id],
        subject_ids: [fixture.homeschool_subject_id],
        attendance_backrefs: [
          {
            child_id: String(fixture.sam_child_id),
            date: eventDate,
            href: `/homeschool?attendance=${eventDate}&child=${fixture.sam_child_id}`,
            can_view: true,
            can_edit: true,
          },
        ],
      });
      expect(Object.hasOwn(creatorPreimage.event, "private_notes")).toBe(true);
      expect(
        creatorPreimage.event.private_notes ===
          "Synthetic creator-only supervision note",
      ).toBe(true);

      await signIn(reviewerPage, fixture.second_parent);
      const redacted = await reviewerPage.request.get(
        `/chore-api/calendar/events/${created.id}`,
      );
      expect(redacted.status()).toBe(200);
      const redactedBody = (await redacted.json()) as {
        event: Record<string, unknown>;
      };
      for (const key of [
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
      ]) {
        expect(Object.hasOwn(redactedBody.event, key)).toBe(false);
      }

      await reviewerPage.goto(`/chore/calendar?date=${eventDate}&view=today`);
      await expectSelectedToday(reviewerPage, eventDate);
      await reviewerPage
        .getByRole("button", {
          name: new RegExp(`^Open ${escapeRegExp(title)},`),
        })
        .click();
      const detail = reviewerPage.getByRole("dialog", {
        name: title,
        exact: true,
      });
      await expect(detail).toBeVisible();
      await detail.getByRole("button", { name: "Edit", exact: true }).click();
      const editor = reviewerPage.getByRole("dialog", {
        name: "Edit event",
        exact: true,
      });
      await expect(editor).toBeVisible();
      await expect(
        editor.getByLabel("Private notes", { exact: true }),
      ).toHaveCount(0);
      await expect(
        editor.getByLabel("Reminder 1", { exact: true }),
      ).toHaveCount(0);
      const tags = editor.getByLabel("Tags", { exact: true });
      await expect(tags).toHaveValue("editor-wire-school");
      const advancedSummary = editor.locator("summary").filter({
        hasText: /^Reminders, private details, school, and wall$/,
      });
      await advancedSummary.click();
      const schoolFields = editor.getByRole("group", {
        name: "School plan",
        exact: true,
      });
      await expect(
        schoolFields.getByRole("checkbox", {
          name: "Homeschool plan",
          exact: true,
        }),
      ).toBeChecked();
      await expect(
        schoolFields.getByRole("checkbox", {
          name: "Sam student",
          exact: true,
        }),
      ).toBeChecked();
      await expect(editor.getByText("Loading school subjects…")).toHaveCount(0);
      await expect(
        schoolFields.getByRole("listbox", {
          name: "School subjects",
          exact: true,
        }),
      ).toHaveValues([fixture.homeschool_subject_id]);
      const titleInput = editor.getByRole("textbox", {
        name: "Title",
        exact: true,
      });
      await expect(titleInput).toHaveValue(title);
      await expect(tags).toHaveValue("editor-wire-school");
      await titleInput.fill(updatedTitle);
      await expect(titleInput).toHaveValue(updatedTitle);
      await expect(tags).toHaveValue("editor-wire-school");
      await tags.click();
      await expect(tags).toBeFocused();
      await tags.fill("");
      await expect(tags).toHaveValue("");
      await reviewerPage.keyboard.press("Tab");
      await expect(tags).not.toBeFocused();
      await expect(tags).toHaveValue("");
      await expect(titleInput).toHaveValue(updatedTitle);

      const patchSent = reviewerPage.waitForRequest(
        (request) =>
          request.method() === "PATCH" &&
          new URL(request.url()).pathname ===
            `/chore-api/calendar/events/${created?.id}`,
      );
      const patchReceived = reviewerPage.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname ===
            `/chore-api/calendar/events/${created?.id}`,
      );
      await editor
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
      const patchRequest = await patchSent;
      const patchInput = patchRequest.postDataJSON() as {
        changes: Record<string, unknown> & { title: string; tags: string[] };
      };
      expect(patchInput.changes.title).toBe(updatedTitle);
      expect(patchInput.changes.tags).toEqual([]);
      for (const key of [
        "private_notes",
        "directions_url",
        "meeting_url",
        "reminder_rules",
      ]) {
        expect(Object.hasOwn(patchInput.changes, key)).toBe(false);
      }
      expect(Object.hasOwn(patchInput.changes, "school_link")).toBe(false);
      const patchResponse = await patchReceived;
      await requireCalendarStatus(
        patchResponse,
        200,
        "Redacted parent editor wire update",
      );

      const creatorDetail = await creator.request.get(
        `/chore-api/calendar/events/${created.id}`,
      );
      expect(creatorDetail.status()).toBe(200);
      const creatorBody = (await creatorDetail.json()) as {
        event: {
          version: number;
          title: string;
          tags: string[];
          private_notes: string;
          reminder_rules: Array<{
            kind: string;
            amount: number;
            unit: string;
            channels: string[];
          }>;
          school_link: typeof creatorPreimage.event.school_link;
        };
      };
      expect(creatorBody.event.title).toBe(updatedTitle);
      expect(creatorBody.event.tags).toEqual([]);
      expect(creatorBody.event.reminder_rules).toEqual(
        creatorPreimage.event.reminder_rules,
      );
      expect(creatorBody.event.school_link).toEqual(
        creatorPreimage.event.school_link,
      );
      expect(Object.hasOwn(creatorBody.event, "private_notes")).toBe(true);
      expect(
        creatorBody.event.private_notes === creatorPreimage.event.private_notes,
      ).toBe(true);
    } catch (error: unknown) {
      testFailure = { error };
    }
    let cleanupFailure: { error: unknown } | undefined;
    try {
      if (created) {
        const current = await creator.request.get(
          `/chore-api/calendar/events/${created.id}`,
        );
        if (current.status() !== 200) {
          throw new Error(
            `Synthetic Calendar event cleanup lookup failed with HTTP ${current.status()}.`,
          );
        }
        const body = (await current.json()) as {
          event: { version: unknown };
        };
        if (!Number.isInteger(body.event.version)) {
          throw new Error(
            "Synthetic Calendar event cleanup lookup returned an invalid version.",
          );
        }
        created.version = body.event.version as number;
        await deleteSyntheticCalendarEvent(
          creator.request,
          creator.csrf,
          created,
        );
      }
    } catch (error: unknown) {
      cleanupFailure = { error };
    }
    const closeResults = await Promise.allSettled([
      creator.context.close(),
      reviewerContext.close(),
    ]);
    const closeFailure = closeResults.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (testFailure) throw testFailure.error;
    if (cleanupFailure) throw cleanupFailure.error;
    if (closeFailure) throw closeFailure.reason;
  });

  test("editor wire native source helpers create a valid source-free request over real HTTP", async ({
    browser,
  }) => {
    const sourceDate = addDays(fixture.event_date, 49);
    const requestDate = addDays(sourceDate, 1);
    const sourceTitle = "Editor wire redacted native source";
    const requestTitle = "Editor wire native source-free proposal";
    const creator = await authenticatedClient(browser, fixture.parent_admin);
    const sam = await nativeAuthenticatedClient(
      browser,
      fixture.sam,
      "CHILD",
      fixture.household_id,
    );
    let source: SyntheticCalendarEvent | undefined;
    let pendingRequest: { id: string; version: number } | undefined;
    try {
      source = await createSyntheticCalendarEvent(
        creator.request,
        creator.csrf,
        {
          ...personalEventWrite(
            fixture.parent_admin_member_id,
            sourceTitle,
            `${sourceDate}T16:00`,
            `${sourceDate}T17:00`,
          ),
          scope: "selected",
          viewer_member_ids: [fixture.sam_member_id],
          participants: [
            { member_id: fixture.sam_member_id, role: "required" },
          ],
          private_notes: "Synthetic native-wire creator note",
          reminder_rules: [
            {
              kind: "offset",
              amount: 10,
              unit: "minutes",
              channels: ["in_app"],
            },
          ],
        },
      );
      const detail = await sam.client.calendarEvent(source.id);
      expect(Object.hasOwn(detail.event, "private_notes")).toBe(false);
      expect(Object.hasOwn(detail.event, "reminder_rules")).toBe(false);

      const draft = draftFromEvent(detail.event);
      const sourceDraftKey = stableDraftKey(draft);
      draft.title = requestTitle;
      draft.start = `${requestDate}T16:30`;
      draft.end = `${requestDate}T17:30`;
      draft.viewerMemberIds = [fixture.sam_member_id];
      draft.participants = [
        { memberId: fixture.sam_member_id, role: "required" },
      ];
      expect(stableDraftKey(draft)).not.toBe(sourceDraftKey);
      expect(validateDraft(draft)).toMatchObject({
        valid: true,
        fieldErrors: {},
      });

      const members = await sam.client.calendarMembers();
      const self = members.members.find(({ is_self }) => is_self);
      if (!self) throw new Error("Native editor wire did not receive self.");
      const input = requestCreateInput(
        `editor-wire-native-${randomBytes(12).toString("hex")}`,
        "new_event",
        draft,
        self,
        null,
        { kind: "create", seed: { date: requestDate } },
      );
      expect(input.kind).toBe("new_event");
      for (const key of [
        "source_event_id",
        "source_event_version",
        "original_occurrence_key",
        "recurrence_scope",
      ]) {
        expect(Object.hasOwn(input, key)).toBe(false);
      }
      expect(input.proposal).toMatchObject({
        title: requestTitle,
        requested_scope: "selected",
        suggested_member_ids: [fixture.sam_member_id],
        private_fields_present: false,
      });

      const created = await sam.client.calendarRequestCreate(input);
      expect(created.replayed).toBe(false);
      const createdBody = created as unknown as {
        result: {
          request: {
            id: string;
            version: number;
            kind: string;
            state: string;
            proposal: {
              title: string;
              requested_scope: string;
              suggested_member_ids: string[];
              private_fields_present: boolean;
            };
          };
        };
      };
      pendingRequest = {
        id: createdBody.result.request.id,
        version: createdBody.result.request.version,
      };
      expect(createdBody.result.request).toMatchObject({
        kind: "new_event",
        state: "pending",
        proposal: {
          title: requestTitle,
          requested_scope: "selected",
          suggested_member_ids: [fixture.sam_member_id],
          private_fields_present: false,
        },
      });
      const currentRequest = await sam.client.calendarRequest(
        pendingRequest.id,
      );
      expect(currentRequest.request.id).toBe(pendingRequest.id);
      expect(currentRequest.request.state).toBe("pending");
      pendingRequest.version = currentRequest.request.version;
    } finally {
      if (pendingRequest) {
        const withdrawn = await sam.client.calendarRequestWithdraw(
          pendingRequest.id,
          {
            operation_id: `editor-wire-native-withdraw-${randomBytes(12).toString("hex")}`,
            expected_version: pendingRequest.version,
          },
        );
        const withdrawnBody = withdrawn as unknown as {
          result: { request: { state: string } };
        };
        expect(withdrawnBody.result.request.state).toBe("withdrawn");
      }
      if (source) {
        const current = await creator.request.get(
          `/chore-api/calendar/events/${source.id}`,
        );
        if (current.status() === 200) {
          const body = (await current.json()) as {
            event: { version: number };
          };
          source.version = body.event.version;
        }
      }
      await deleteSyntheticCalendarEvent(creator.request, creator.csrf, source);
      await Promise.all([creator.context.close(), sam.context.close()]);
    }
  });

  test("availability requires CSRF and reveals a conflict without leaking Jo's private title", async ({
    browser,
  }) => {
    const parent = await authenticatedClient(browser, fixture.parent_admin);
    const payload = {
      required_member_ids: [fixture.sam_member_id, fixture.jo_member_id],
      optional_member_ids: [],
      resource_ids: [],
      driver_member_ids: [],
      duration_minutes: 90,
      window_start: fixture.event_date,
      window_end: addDays(fixture.event_date, 1),
      timezone: fixture.timezone,
      earliest_local_time: "15:30",
      latest_local_time: "17:00",
      preferred_weekdays: [],
      step_minutes: 15,
      buffer_before_minutes: 0,
      buffer_after_minutes: 0,
    };
    try {
      const rejected = await parent.request.post(
        "/chore-api/calendar/availability",
        { data: payload },
      );
      expect(rejected.status()).toBe(403);
      const accepted = await parent.request.post(
        "/chore-api/calendar/availability",
        {
          data: payload,
          headers: { [HEADER_CSRF]: parent.csrf },
        },
      );
      expect(accepted.status()).toBe(200);
      const body = (await accepted.json()) as AvailabilityResponse;
      expect(Array.isArray(body.conflicts)).toBe(true);
      const joConflict = body.conflicts.find(
        ({ subject_id }) => subject_id === fixture.jo_member_id,
      );
      expect(joConflict).toMatchObject({
        subject_kind: "member",
        subject_id: fixture.jo_member_id,
        severity: "blocking",
        reason: "busy",
        label: "Busy",
      });
      expect(
        body.conflicts.some(({ label }) =>
          label.toLowerCase().includes("private piano"),
        ),
      ).toBe(false);
      expect(body.checked_horizon).toMatchObject({
        start: fixture.event_date,
        end: addDays(fixture.event_date, 1),
        complete: true,
      });
    } finally {
      await parent.context.close();
    }
  });

  test("view-only child and parent can read but cannot create valid personal events", async ({
    browser,
  }) => {
    const jo = await authenticatedClient(browser, fixture.jo);
    const viewer = await authenticatedClient(browser, fixture.viewer);
    const admin = await authenticatedClient(browser, fixture.parent_admin);
    try {
      for (const client of [jo, viewer]) {
        const range = await client.request.get(rangePath());
        expect(range.status()).toBe(200);
        const body = (await range.json()) as {
          occurrences: Array<{ event_id: string }>;
        };
        expect(
          body.occurrences.some(
            ({ event_id }) => event_id === fixture.jo_conflict_event_id,
          ),
        ).toBe(true);
        expect(
          (
            await client.request.get(
              `/chore-api/calendar/events/${fixture.jo_conflict_event_id}`,
            )
          ).status(),
        ).toBe(200);
      }

      const joDeniedTitle = "Jo valid view-only personal plan";
      const viewerDeniedTitle = "Parent viewer valid personal plan";
      const deniedWrites = await Promise.all([
        jo.request.post("/chore-api/calendar/events", {
          headers: { [HEADER_CSRF]: jo.csrf },
          data: {
            operation_id: `jo-view-only-denied-${requiredSmokeRunId()}`,
            event: personalEventWrite(
              fixture.jo_member_id,
              joDeniedTitle,
              `${fixture.event_date}T10:00`,
              `${fixture.event_date}T10:30`,
            ),
          },
        }),
        viewer.request.post("/chore-api/calendar/events", {
          headers: { [HEADER_CSRF]: viewer.csrf },
          data: {
            operation_id: `viewer-denied-${requiredSmokeRunId()}`,
            event: personalEventWrite(
              fixture.viewer_member_id,
              viewerDeniedTitle,
              `${fixture.event_date}T11:00`,
              `${fixture.event_date}T11:30`,
            ),
          },
        }),
      ]);
      for (const denied of deniedWrites) {
        expect(denied.status()).toBe(403);
        await expect(denied.json()).resolves.toEqual({
          detail: "Module management access denied.",
        });
      }
      for (const [client, deniedTitle] of [
        [jo, joDeniedTitle],
        [viewer, viewerDeniedTitle],
      ] as const) {
        const search = await client.request.get(searchPath(deniedTitle));
        expect(search.status()).toBe(200);
        const body = (await search.json()) as {
          items: Array<{ title: string }>;
        };
        expect(body.items.some(({ title }) => title === deniedTitle)).toBe(
          false,
        );
      }

      for (const client of [jo, viewer]) {
        const page = await client.context.newPage();
        await page.goto(`/chore/calendar?date=${fixture.event_date}&view=week`);
        await expect(
          page.getByText("View-only calendar. Management controls are hidden."),
        ).toBeVisible();
        await expectSelectedWeek(page, fixture.event_date);
        await expect(
          page.getByRole("button", { name: /Add (?:my plan|event)/ }),
        ).toHaveCount(0);
      }

      const disable = await admin.request.put(
        `/chore-api/modules/users/${fixture.viewer_user_id}`,
        {
          headers: { [HEADER_CSRF]: admin.csrf },
          data: { module_key: "calendar", can_view: false, can_manage: false },
        },
      );
      expect(disable.status()).toBe(200);
      const disabledRead = await viewer.request.get(rangePath());
      expect(disabledRead.status()).toBe(403);
      await expect(disabledRead.json()).resolves.toEqual({
        detail: "Module access denied.",
      });
    } finally {
      await Promise.all([
        jo.context.close(),
        viewer.context.close(),
        admin.context.close(),
      ]);
    }
  });

  test("Sam asks to share once and the second parent approves the same proposal", async ({
    browser,
  }) => {
    const samContext = await browser.newContext({ baseURL: isolatedBaseURL });
    const parentContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const samPage = await samContext.newPage();
    const parentPage = await parentContext.newPage();
    try {
      await signIn(samPage, fixture.sam);
      await samPage.goto(
        `/chore/calendar?date=${fixture.event_date}&view=week`,
      );
      await expectSelectedWeek(samPage, fixture.event_date);
      await samPage
        .getByRole("button", { name: "+ Add my plan", exact: true })
        .click();
      const editor = samPage.getByRole("dialog", {
        name: "Add an event",
        exact: true,
      });
      const startDate = editor.getByLabel("Start date", { exact: true });
      const endDate = editor.getByLabel("End date", { exact: true });
      await expect(startDate).toHaveValue(fixture.event_date);
      await expect(endDate).toHaveValue(fixture.event_date);
      await editor
        .getByRole("textbox", { name: "Title", exact: true })
        .fill(fixture.share_title);
      await editor.getByLabel("Starts", { exact: true }).fill("18:00");
      await editor.getByLabel("Ends", { exact: true }).fill("19:00");
      const requestAudience = editor.getByRole("group", {
        name: "Who can see it?",
        exact: true,
      });
      await requestAudience
        .getByRole("radio", { name: "Selected people", exact: true })
        .check();
      await expect(
        requestAudience.getByRole("checkbox", {
          name: "Sam",
          exact: true,
        }),
      ).toBeChecked();
      const requestedStart = `${fixture.event_date}T18:00`;
      const requestedEnd = `${fixture.event_date}T19:00`;
      const personalEventCreated = samPage
        .waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/chore-api/calendar/events",
        )
        .then((response) => {
          if (response.status() !== 201) {
            throw new Error(
              `Child personal event creation was denied with status ${response.status()}.`,
            );
          }
          return response;
        });
      const requestCreated = samPage
        .waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/chore-api/calendar/requests",
        )
        .then((response) => {
          if (response.status() !== 201) {
            throw new Error(
              `Child share request creation was denied with status ${response.status()}.`,
            );
          }
          return response;
        });
      const editorFailure = editor
        .locator(".calendar-editor__error-summary[role='alert']")
        .waitFor({ state: "visible" })
        .then(async () => {
          const availabilityChanged = editor.getByText(
            "Availability changed; review conflicts again.",
            { exact: true },
          );
          if ((await availabilityChanged.count()) === 1) {
            throw new Error(
              "Child share stopped in the editor: availability changed; review conflicts again.",
            );
          }
          throw new Error(
            "Child share stopped with a visible editor error before publication.",
          );
        });
      const shareCompleted = Promise.all([
        personalEventCreated,
        requestCreated,
      ]);
      const shareOutcome = Promise.race([shareCompleted, editorFailure]);
      await editor
        .getByRole("button", { name: "Ask to share", exact: true })
        .click();
      const [personalEventResponse, requestResponse] = await shareOutcome;
      const personalEventBody = (await personalEventResponse.json()) as {
        result: {
          event: {
            id: string;
            title: string;
            scope: string;
            time: EventWrite["time"];
            viewers: Array<{ member_id: string }>;
            participants: Array<{ member_id: string; role: string }>;
          };
        };
      };
      expect(personalEventBody.result.event).toMatchObject({
        title: fixture.share_title,
        scope: "personal",
        time: {
          all_day: false,
          start: requestedStart,
          end: requestedEnd,
          timezone: fixture.timezone,
        },
        viewers: [],
        participants: [{ member_id: fixture.sam_member_id, role: "required" }],
      });
      expect(personalEventBody.result.event.id).not.toBe("");
      const requestBody = (await requestResponse.json()) as {
        result: {
          request: {
            id: string;
            version: number;
            source_event_id: string;
            source_event_version: number;
            proposal: {
              title: string;
              time: EventWrite["time"];
              requested_scope: string;
              suggested_member_ids: string[];
              duration_minutes: number;
              needs_ride: boolean;
              private_fields_present: boolean;
            };
          };
        };
      };
      expect(requestBody.result.request).toMatchObject({
        version: 1,
        proposal: {
          title: fixture.share_title,
          time: {
            all_day: false,
            start: requestedStart,
            end: requestedEnd,
            timezone: fixture.timezone,
          },
          requested_scope: "selected",
          suggested_member_ids: [fixture.sam_member_id],
          duration_minutes: 60,
          needs_ride: false,
          private_fields_present: false,
        },
      });
      expect(requestBody.result.request.source_event_id).toBe(
        personalEventBody.result.event.id,
      );
      expect(requestBody.result.request.source_event_version).toBeGreaterThan(
        0,
      );
      await expect(editor).toBeHidden();

      await signIn(parentPage, fixture.second_parent);
      await parentPage.goto(
        `/chore/calendar?date=${fixture.event_date}&view=week`,
      );
      const requestCard = parentPage.getByRole("article").filter({
        hasText: fixture.share_title,
      });
      await expect(requestCard).toBeVisible();
      await requestCard
        .getByRole("button", { name: fixture.share_title, exact: true })
        .click();
      const review = parentPage.getByRole("dialog", {
        name: fixture.share_title,
        exact: true,
      });
      await expect(review).toBeVisible();
      await expect(
        review.getByRole("textbox", { name: "Title", exact: true }),
      ).toHaveValue(fixture.share_title);
      await expect(review.getByLabel("Starts", { exact: true })).toHaveValue(
        requestedStart,
      );
      await expect(review.getByLabel("Ends", { exact: true })).toHaveValue(
        requestedEnd,
      );
      const approvalPreviewReceived = parentPage.waitForResponse((response) =>
        exactAvailabilityPreview(
          response,
          [fixture.sam_member_id],
          requestedStart,
          requestedEnd,
        ),
      );
      const decisionSent = parentPage.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/chore-api/calendar/requests/${requestBody.result.request.id}/decision`,
      );
      const decisionReceived = parentPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/chore-api/calendar/requests/${requestBody.result.request.id}/decision`,
      );
      const refreshedRange = observePageResponse(
        parentPage,
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname === "/chore-api/calendar/range",
      );
      await review
        .getByRole("button", { name: "Edit & approve", exact: true })
        .click();
      const approvalPreview = await approvalPreviewReceived;
      expect(approvalPreview.status()).toBe(200);
      const approvalPreviewInput = approvalPreview
        .request()
        .postDataJSON() as AvailabilityInput;
      expect(approvalPreviewInput).toMatchObject({
        required_member_ids: [fixture.sam_member_id],
        duration_minutes: 60,
        timezone: fixture.timezone,
        proposed_candidate: {
          time: {
            all_day: false,
            start: requestedStart,
            end: requestedEnd,
            timezone: fixture.timezone,
          },
          busy_mode: "busy",
          transport_legs: [],
          resource_reservations: [],
        },
      });
      await expect(approvalPreview.json()).resolves.toMatchObject({
        conflicts: [],
        checked_horizon: {
          start: fixture.event_date,
          end: addDays(fixture.event_date, 1),
          complete: true,
        },
      });
      const decisionRequest = await decisionSent;
      expect(decisionRequest.postDataJSON()).toMatchObject({
        expected_version: requestBody.result.request.version,
        decision: "edit_and_approve",
        source_event_expected_version:
          requestBody.result.request.source_event_version,
        published_event: {
          title: fixture.share_title,
          scope: "selected",
          time: {
            all_day: false,
            start: `${fixture.event_date}T18:00`,
            end: `${fixture.event_date}T19:00`,
            timezone: fixture.timezone,
          },
          viewer_member_ids: [fixture.sam_member_id],
          participants: [
            { member_id: fixture.sam_member_id, role: "required" },
          ],
        },
      });
      const decisionResponse = await decisionReceived;
      await requireCalendarStatus(
        decisionResponse,
        200,
        "Parent request decision",
      );
      await expect(decisionResponse.json()).resolves.toMatchObject({
        result: {
          request: { state: "approved" },
          published_event: {
            id: personalEventBody.result.event.id,
            title: fixture.share_title,
          },
        },
      });
      const refreshedRangeResponse = await refreshedRange.received(
        "Expected the approved request to refresh the Calendar range.",
      );
      refreshedRange.stop();
      expect(refreshedRangeResponse.status()).toBe(200);
      await expect(review).toBeHidden();
      await expect(requestCard).toBeHidden();
      await expect(
        parentPage.getByRole("button", {
          name: new RegExp(fixture.share_title),
        }),
      ).toBeVisible();

      const search = await samPage.request.get(searchPath(fixture.share_title));
      expect(search.status()).toBe(200);
      const body = (await search.json()) as {
        items: Array<{
          event_id: string;
          title: string;
          participant_member_ids: string[];
          viewer_member_ids: string[];
        }>;
      };
      const publishedItems = body.items.filter(
        ({ title }) => title === fixture.share_title,
      );
      expect(publishedItems).toHaveLength(1);
      expect(publishedItems[0]).toMatchObject({
        event_id: personalEventBody.result.event.id,
        participant_member_ids: [fixture.sam_member_id],
        viewer_member_ids: [fixture.sam_member_id],
      });
    } finally {
      await Promise.all([samContext.close(), parentContext.close()]);
    }
  });

  test("Sam proposes one source-free selected event and a parent publishes it once", async ({
    browser,
  }) => {
    const proposalDate = addDays(fixture.event_date, 35);
    const proposalTitle = "Standalone stargazing proposal";
    const requesterNote = "Synthetic note about a telescope pickup.";
    const proposalStart = `${proposalDate}T11:00`;
    const proposalEnd = `${proposalDate}T12:15`;
    const samContext = await browser.newContext({ baseURL: isolatedBaseURL });
    const parentContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const samPage = await samContext.newPage();
    const parentPage = await parentContext.newPage();
    let requestId: string | undefined;
    let publishedEvent: SyntheticCalendarEvent | undefined;
    let requestPosts = 0;
    let eventPosts = 0;
    const observeStandaloneWrites = (request: {
      method(): string;
      url(): string;
    }): void => {
      if (request.method() !== "POST") return;
      const pathname = new URL(request.url()).pathname;
      if (pathname === "/chore-api/calendar/requests") requestPosts += 1;
      if (pathname === "/chore-api/calendar/events") eventPosts += 1;
    };
    samPage.on("request", observeStandaloneWrites);

    try {
      await signIn(samPage, fixture.sam);
      const roster = await calendarMembers(samPage.request);
      const sam = roster.find(({ id }) => id === fixture.sam_member_id);
      const parent = roster.find(
        ({ id }) => id === fixture.second_parent_member_id,
      );
      const joMember = roster.find(({ id }) => id === fixture.jo_member_id);
      if (!sam || !parent || !joMember) {
        throw new Error("Synthetic proposal roster is incomplete.");
      }

      await samPage.goto(`/chore/calendar?date=${proposalDate}&view=today`);
      await expectSelectedToday(samPage, proposalDate);
      await samPage
        .getByRole("button", { name: "Propose an event", exact: true })
        .click();
      const proposal = samPage.getByRole("dialog", {
        name: "Propose an event",
        exact: true,
      });
      await expect(proposal).toBeVisible();
      await proposal
        .getByRole("textbox", { name: "Title", exact: true })
        .fill(proposalTitle);
      await proposal.getByLabel("Day", { exact: true }).fill(proposalDate);
      await proposal.getByLabel("Starts", { exact: true }).fill("11:00");
      await proposal
        .getByLabel("Duration (minutes)", { exact: true })
        .fill("75");
      await proposal
        .getByRole("radio", { name: "Selected people", exact: true })
        .check();
      const everyone = proposal.getByRole("radio", {
        name: "Everyone",
        exact: true,
      });
      const samChoice = proposal.getByRole("checkbox", {
        name: `${sam.display_name} (you)`,
        exact: true,
      });
      const parentChoice = proposal.getByRole("checkbox", {
        name: parent.display_name,
        exact: true,
      });
      const joChoice = proposal.getByRole("checkbox", {
        name: joMember.display_name,
        exact: true,
      });
      await expect(everyone).not.toBeChecked();
      await expect(samChoice).toBeChecked();
      await expect(samChoice).toBeDisabled();
      await expect(parentChoice).not.toBeChecked();
      await expect(joChoice).not.toBeChecked();
      await parentChoice.check();
      await proposal
        .getByRole("textbox", { name: "Private note for parents" })
        .fill(requesterNote);
      await expect(parentChoice).toBeChecked();
      await expect(joChoice).not.toBeChecked();
      await expect(proposal.getByLabel("Email or Username")).toHaveCount(0);
      await expect(proposal.getByLabel("Password")).toHaveCount(0);
      await captureSyntheticDialog(
        proposal,
        privateCaptureDirectory(),
        "calendar-standalone-proposal.png",
      );

      const requestCreated = samPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/chore-api/calendar/requests",
      );
      await proposal
        .getByRole("button", { name: "Send proposal", exact: true })
        .click();
      const requestResponse = await requestCreated;
      await requireCalendarStatus(
        requestResponse,
        201,
        "Standalone event proposal",
      );
      await expect(proposal).toBeHidden();
      expect(requestPosts).toBe(1);
      expect(eventPosts).toBe(0);

      const submitted = requestResponse.request().postDataJSON() as Record<
        string,
        unknown
      > & {
        kind: string;
        proposal: {
          title: string;
          time: EventWrite["time"];
          requested_scope: string;
          suggested_member_ids: string[];
          duration_minutes: number;
          private_fields_present: boolean;
        };
        requester_note?: string;
      };
      expect(submitted.kind).toBe("new_event");
      expect("source_event_id" in submitted).toBe(false);
      expect("source_event_version" in submitted).toBe(false);
      expect(submitted.proposal.title).toBe(proposalTitle);
      expect(submitted.proposal.time.start).toBe(proposalStart);
      expect(submitted.proposal.time.end).toBe(proposalEnd);
      expect(submitted.proposal.requested_scope).toBe("selected");
      expect(submitted.proposal.suggested_member_ids.length).toBe(2);
      expect(
        submitted.proposal.suggested_member_ids.includes(fixture.sam_member_id),
      ).toBe(true);
      expect(
        submitted.proposal.suggested_member_ids.includes(
          fixture.second_parent_member_id,
        ),
      ).toBe(true);
      expect(
        submitted.proposal.suggested_member_ids.includes(fixture.jo_member_id),
      ).toBe(false);
      expect(submitted.proposal.private_fields_present).toBe(false);
      expect(submitted.requester_note).toBe(requesterNote);

      const requestBody = (await requestResponse.json()) as {
        result: {
          request: {
            id: string;
            version: number;
            kind: string;
            state: string;
            source_event_id?: string;
            source_event_version?: number;
            requester_note?: string;
            proposal: {
              requested_scope: string;
              suggested_member_ids: string[];
              private_fields_present: boolean;
            };
          };
        };
      };
      const createdRequest = requestBody.result.request;
      requestId = createdRequest.id;
      expect(createdRequest.kind).toBe("new_event");
      expect(createdRequest.state).toBe("pending");
      expect("source_event_id" in createdRequest).toBe(false);
      expect("source_event_version" in createdRequest).toBe(false);
      expect(createdRequest.requester_note).toBe(requesterNote);
      expect(createdRequest.proposal.requested_scope).toBe("selected");
      expect(createdRequest.proposal.suggested_member_ids.length).toBe(2);
      expect(createdRequest.proposal.private_fields_present).toBe(false);

      expect(
        (
          await exactCalendarSearchItems(
            samPage.request,
            proposalTitle,
            proposalDate,
            fixture.timezone,
          )
        ).length,
      ).toBe(0);

      await signIn(parentPage, fixture.second_parent);
      expect(
        (
          await exactCalendarSearchItems(
            parentPage.request,
            proposalTitle,
            proposalDate,
            fixture.timezone,
          )
        ).length,
      ).toBe(0);
      await parentPage.goto(`/chore/calendar?date=${proposalDate}&view=today`);
      await expectSelectedToday(parentPage, proposalDate);
      const requestCard = parentPage.getByRole("article").filter({
        hasText: proposalTitle,
      });
      await expect(requestCard).toBeVisible();
      await requestCard
        .getByRole("button", { name: proposalTitle, exact: true })
        .click();
      const review = parentPage.getByRole("dialog", {
        name: proposalTitle,
        exact: true,
      });
      await expect(review.getByLabel("Audience")).toHaveValue("selected");
      const people = review.getByRole("group", {
        name: "People to include",
      });
      await expect(
        people.getByRole("checkbox", {
          name: sam.display_name,
          exact: true,
        }),
      ).toBeChecked();
      await expect(
        people.getByRole("checkbox", {
          name: parent.display_name,
          exact: true,
        }),
      ).toBeChecked();
      await expect(
        people.getByRole("checkbox", {
          name: joMember.display_name,
          exact: true,
        }),
      ).not.toBeChecked();

      const approvalPreview = parentPage.waitForResponse((response) =>
        exactAvailabilityPreview(
          response,
          [fixture.sam_member_id, fixture.second_parent_member_id],
          proposalStart,
          proposalEnd,
        ),
      );
      const decisionSent = parentPage.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname ===
            `/chore-api/calendar/requests/${createdRequest.id}/decision`,
      );
      const decisionReceived = parentPage.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname ===
            `/chore-api/calendar/requests/${createdRequest.id}/decision`,
      );
      await review
        .getByRole("button", { name: "Approve", exact: true })
        .click();
      await requireCalendarStatus(
        await approvalPreview,
        200,
        "Standalone proposal availability",
      );
      const decisionRequest = await decisionSent;
      const decisionInput = decisionRequest.postDataJSON() as Record<
        string,
        unknown
      >;
      expect(decisionInput.decision).toBe("approve");
      expect(decisionInput.expected_version).toBe(createdRequest.version);
      expect("source_event_expected_version" in decisionInput).toBe(false);
      expect("published_event" in decisionInput).toBe(false);
      const decisionResponse = await decisionReceived;
      await requireCalendarStatus(
        decisionResponse,
        200,
        "Standalone proposal decision",
      );
      const decisionBody = (await decisionResponse.json()) as {
        result: {
          request: { state: string };
          published_event: {
            id: string;
            version: number;
          };
        };
      };
      expect(decisionBody.result.request.state).toBe("approved");
      expect(decisionBody.result.published_event.id === requestId).toBe(false);
      publishedEvent = {
        id: decisionBody.result.published_event.id,
        version: decisionBody.result.published_event.version,
      };
      await expect(review).toBeHidden();
      await expect(requestCard).toBeHidden();

      const samItems = await exactCalendarSearchItems(
        samPage.request,
        proposalTitle,
        proposalDate,
        fixture.timezone,
      );
      const parentItems = await exactCalendarSearchItems(
        parentPage.request,
        proposalTitle,
        proposalDate,
        fixture.timezone,
      );
      expect(samItems.length).toBe(1);
      expect(parentItems.length).toBe(1);
      expect(samItems[0]?.event_id === publishedEvent.id).toBe(true);
      expect(parentItems[0]?.event_id === publishedEvent.id).toBe(true);
      expect(samItems[0]?.participant_member_ids.length).toBe(2);
      expect(samItems[0]?.viewer_member_ids.length).toBe(2);
      expect(
        samItems[0]?.participant_member_ids.includes(fixture.jo_member_id),
      ).toBe(false);
      expect(
        samItems[0]?.viewer_member_ids.includes(fixture.jo_member_id),
      ).toBe(false);

      const joClient = await authenticatedClient(browser, fixture.jo);
      try {
        expect(
          (
            await exactCalendarSearchItems(
              joClient.request,
              proposalTitle,
              proposalDate,
              fixture.timezone,
            )
          ).length,
        ).toBe(0);
      } finally {
        await joClient.context.close();
      }

      const detailResponse = await parentPage.request.get(
        `/chore-api/calendar/events/${publishedEvent.id}`,
      );
      expect(detailResponse.status()).toBe(200);
      const detailBody = (await detailResponse.json()) as {
        event: Record<string, unknown> & {
          scope: string;
          participants: Array<{ member_id: string }>;
          viewers: Array<{ member_id: string }>;
          reminder_rules: unknown[];
          source_links: unknown[];
        };
      };
      const published = detailBody.event;
      expect(published.scope).toBe("selected");
      expect(published.participants.length).toBe(2);
      expect(published.viewers.length).toBe(2);
      expect(
        published.participants.some(
          ({ member_id }) => member_id === fixture.sam_member_id,
        ),
      ).toBe(true);
      expect(
        published.participants.some(
          ({ member_id }) => member_id === fixture.second_parent_member_id,
        ),
      ).toBe(true);
      expect(
        published.participants.some(
          ({ member_id }) => member_id === fixture.jo_member_id,
        ),
      ).toBe(false);
      expect("private_notes" in published).toBe(false);
      expect("meeting_url" in published).toBe(false);
      expect("directions_url" in published).toBe(false);
      expect(JSON.stringify(published).includes(requesterNote)).toBe(false);
      expect(published.reminder_rules.length).toBe(0);
      expect(published.source_links.length).toBe(0);
      expect(requestPosts).toBe(1);
      expect(eventPosts).toBe(0);
    } finally {
      samPage.off("request", observeStandaloneWrites);
      try {
        if (publishedEvent) {
          await deleteSyntheticCalendarEvent(
            parentPage.request,
            await authenticatedCsrf(parentContext),
            publishedEvent,
          );
        } else if (requestId) {
          const current = await samPage.request.get(
            `/chore-api/calendar/requests/${requestId}`,
          );
          if (current.status() === 200) {
            const body = (await current.json()) as {
              request: { state: string; version: number };
            };
            if (body.request.state === "pending") {
              const withdrawn = await samPage.request.post(
                `/chore-api/calendar/requests/${requestId}/withdraw`,
                {
                  headers: {
                    [HEADER_CSRF]: await authenticatedCsrf(samContext),
                  },
                  data: {
                    operation_id: `acceptance-withdraw-${randomBytes(12).toString("hex")}`,
                    expected_version: body.request.version,
                  },
                },
              );
              requireSyntheticCleanupStatus(withdrawn.status());
            }
          }
        }
      } finally {
        await Promise.all([samContext.close(), parentContext.close()]);
      }
    }
  });

  test("web print rechecks child consent and hands off only the personal schedule", async ({
    browser,
  }) => {
    const printDate = addDays(fixture.event_date, 49);
    const personalTitle = "Synthetic personal print plan";
    const selectedTitle = "Synthetic selected print plan";
    const personalPrivateNote = "Synthetic private personal print note.";
    const selectedPrivateNote = "Synthetic private selected print note.";
    const manager = await authenticatedClient(browser, fixture.parent_admin);
    const childWriter = await authenticatedClient(browser, fixture.sam);
    const parentContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const childContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const parentPage = await parentContext.newPage();
    const childPage = await childContext.newPage();
    let personalEvent: SyntheticCalendarEvent | undefined;
    let selectedEvent: SyntheticCalendarEvent | undefined;
    let originalConsent: boolean | undefined;
    let parentPrintObserved = false;
    let childPrintObserved = false;

    try {
      const original = await exportConsentItem(
        manager.request,
        fixture.sam_member_id,
      );
      originalConsent = original.allowed;
      let consent = original;
      if (consent.allowed) {
        consent = await updateExportConsent(
          manager.request,
          manager.csrf,
          consent,
          false,
        );
      }
      const consentBeforeEnableVersion = consent.version;
      consent = await updateExportConsent(
        manager.request,
        manager.csrf,
        consent,
        true,
      );
      expect(consent.allowed).toBe(true);
      expect(consent.version > consentBeforeEnableVersion).toBe(true);

      personalEvent = await createSyntheticCalendarEvent(
        childWriter.request,
        childWriter.csrf,
        {
          ...personalEventWrite(
            fixture.sam_member_id,
            personalTitle,
            `${printDate}T09:00`,
            `${printDate}T10:00`,
            ["print-acceptance"],
          ),
          private_notes: personalPrivateNote,
        },
      );
      selectedEvent = await createSyntheticCalendarEvent(
        manager.request,
        manager.csrf,
        {
          ...personalEventWrite(
            fixture.sam_member_id,
            selectedTitle,
            `${printDate}T11:00`,
            `${printDate}T12:00`,
            ["print-acceptance"],
          ),
          scope: "selected",
          viewer_member_ids: [fixture.sam_member_id, fixture.jo_member_id],
          participants: [
            { member_id: fixture.sam_member_id, role: "required" },
            { member_id: fixture.jo_member_id, role: "required" },
          ],
          private_notes: selectedPrivateNote,
        },
      );

      await signIn(parentPage, fixture.parent_admin);
      await parentPage.goto(`/chore/calendar?date=${printDate}&view=today`);
      await expectSelectedToday(parentPage, printDate);
      await expect(
        parentPage.getByRole("button", {
          name: new RegExp(selectedTitle),
        }),
      ).toBeVisible();
      await installLocalPrintObserver(parentPage);
      parentPrintObserved = true;
      await parentPage
        .getByRole("button", { name: "Calendar settings", exact: true })
        .click();
      const settings = parentPage.getByRole("dialog", {
        name: "Calendar settings",
        exact: true,
      });
      const parentPrint = settings.getByRole("button", {
        name: "Print current view",
        exact: true,
      });
      await expect(parentPrint).toBeEnabled();
      await parentPrint.click();
      const parentPreview = parentPage.getByRole("dialog", {
        name: "Print preview",
        exact: true,
      });
      await expect(parentPreview).toBeVisible();
      await expect(
        parentPreview.getByLabel("Printable schedule"),
      ).toContainText(selectedTitle);
      const parentPreviewText = (await parentPreview.textContent()) ?? "";
      expect(parentPreviewText.includes(selectedPrivateNote)).toBe(false);
      expect((await readLocalPrintObserver(parentPage)).calls).toBe(0);
      await parentPreview
        .getByRole("button", {
          name: "Cancel print preview",
          exact: true,
        })
        .click();
      await expect(parentPreview).toBeHidden();

      await signIn(childPage, fixture.sam);
      const childRoster = await calendarMembers(childPage.request);
      const excludedRosterNames = childRoster
        .filter(({ id }) => id !== fixture.sam_member_id)
        .map(({ display_name }) => display_name);
      await childPage.goto(`/chore/calendar?date=${printDate}&view=today`);
      await expectSelectedToday(childPage, printDate);
      await expect(
        childPage.getByRole("button", {
          name: new RegExp(personalTitle),
        }),
      ).toBeVisible();
      await expect(
        childPage.getByRole("button", {
          name: new RegExp(selectedTitle),
        }),
      ).toBeVisible();
      await installLocalPrintObserver(childPage);
      childPrintObserved = true;
      const openChildPreview = childPage.getByRole("button", {
        name: "Preview print / save",
        exact: true,
      });
      await expect(openChildPreview).toBeEnabled();
      await openChildPreview.click();
      const childPreview = childPage.getByRole("dialog", {
        name: "Print preview",
        exact: true,
      });
      const printable = childPreview.getByLabel("Printable schedule");
      await expect(printable).toContainText(personalTitle);
      const printableText = (await printable.textContent()) ?? "";
      expect(printableText.includes(selectedTitle)).toBe(false);
      expect(printableText.includes(personalPrivateNote)).toBe(false);
      expect(printableText.includes(selectedPrivateNote)).toBe(false);
      expect(
        excludedRosterNames.some((name) => printableText.includes(name)),
      ).toBe(false);

      let consentReadsAfterPreview = 0;
      const observeConsentReads = (response: PlaywrightResponse): void => {
        if (
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            "/chore-api/calendar/export-consent"
        ) {
          consentReadsAfterPreview += 1;
        }
      };
      childPage.on("response", observeConsentReads);
      try {
        const enabledConsentVersion = consent.version;
        consent = await updateExportConsent(
          manager.request,
          manager.csrf,
          consent,
          false,
        );
        expect(consent.allowed).toBe(false);
        expect(consent.version > enabledConsentVersion).toBe(true);

        await childPreview
          .getByRole("button", {
            name: "Print / Save schedule",
            exact: true,
          })
          .click();
        await expect(childPage.getByRole("alert")).toHaveText(
          "Could not print or save schedule: Print/Save requires current child export consent for this account.",
        );
        await expect(childPreview).toHaveCount(0);
        await expect(
          childPage.locator(".calendar-print-preview-host"),
        ).toHaveCount(0);
        await expect(childPage.locator(".calendar-print-copy")).toHaveCount(0);
        await expect
          .poll(() => consentReadsAfterPreview, {
            message: "Print confirmation must recheck current consent.",
          })
          .toBe(1);
        expect((await readLocalPrintObserver(childPage)).calls).toBe(0);

        const revokedConsentVersion = consent.version;
        consent = await updateExportConsent(
          manager.request,
          manager.csrf,
          consent,
          true,
        );
        expect(consent.allowed).toBe(true);
        expect(consent.version > revokedConsentVersion).toBe(true);
        await openChildPreview.click();
        const reopenedChildPreview = childPage.getByRole("dialog", {
          name: "Print preview",
          exact: true,
        });
        const reopenedPrintable =
          reopenedChildPreview.getByLabel("Printable schedule");
        await expect(reopenedPrintable).toContainText(personalTitle);
        const reopenedPrintableText =
          (await reopenedPrintable.textContent()) ?? "";
        expect(reopenedPrintableText.includes(selectedTitle)).toBe(false);
        expect(reopenedPrintableText.includes(personalPrivateNote)).toBe(false);
        expect(reopenedPrintableText.includes(selectedPrivateNote)).toBe(false);
        await reopenedChildPreview
          .getByRole("button", {
            name: "Print / Save schedule",
            exact: true,
          })
          .click();
        await expect
          .poll(() => consentReadsAfterPreview, {
            message: "Each print handoff must recheck current consent.",
          })
          .toBe(2);
        await expect(reopenedChildPreview.getByRole("status")).toContainText(
          "Print/Save dialog opened.",
        );
        const printObservation = await readLocalPrintObserver(childPage);
        expect(printObservation.calls).toBe(1);
        expect(printObservation.printableText.includes(personalTitle)).toBe(
          true,
        );
        expect(printObservation.printableText.includes(selectedTitle)).toBe(
          false,
        );
        const printMedia = await observePrintMedia(childPage);
        expect(printMedia.mediaMatches).toBe(true);
        expect(printMedia.copyVisible).toBe(true);
        expect(printMedia.actionsHidden).toBe(true);
        expect(printMedia.backgroundHidden).toBe(true);
        expect(printMedia.printableText.includes(personalTitle)).toBe(true);
        expect(printMedia.printableText.includes(selectedTitle)).toBe(false);
        expect(
          excludedRosterNames.some((name) =>
            printMedia.printableText.includes(name),
          ),
        ).toBe(false);
      } finally {
        childPage.off("response", observeConsentReads);
      }
    } finally {
      try {
        if (childPrintObserved) {
          await restoreLocalPrintObserver(childPage);
        }
        if (parentPrintObserved) {
          await restoreLocalPrintObserver(parentPage);
        }
        if (originalConsent !== undefined) {
          await restoreExportConsent(
            manager.request,
            manager.csrf,
            fixture.sam_member_id,
            originalConsent,
          );
        }
        await deleteSyntheticCalendarEvent(
          childWriter.request,
          childWriter.csrf,
          personalEvent,
        );
        await deleteSyntheticCalendarEvent(
          manager.request,
          manager.csrf,
          selectedEvent,
        );
      } finally {
        await Promise.all([
          manager.context.close(),
          childWriter.context.close(),
          parentContext.close(),
          childContext.close(),
        ]);
      }
    }
  });

  test("web print rejects a preview when the shared browser session changes managing parent", async ({
    browser,
  }) => {
    const printDate = addDays(fixture.event_date, 50);
    const eventTitle = "Synthetic parent-owned print handoff";
    const manager = await authenticatedClient(browser, fixture.parent_admin);
    const sharedContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const parentAPage = await sharedContext.newPage();
    const parentBPage = await sharedContext.newPage();
    const captureDirectory = privateCaptureDirectory();
    const parentAFullCaptureMask = [
      parentAPage.locator(".app-brand-session > span"),
      parentAPage.locator(
        '.workspace-sidebar [class*="profile"], .workspace-sidebar [class*="avatar"]',
      ),
    ];
    let event: SyntheticCalendarEvent | undefined;
    let printObserved = false;

    try {
      event = await createSyntheticCalendarEvent(
        manager.request,
        manager.csrf,
        personalEventWrite(
          fixture.parent_admin_member_id,
          eventTitle,
          `${printDate}T09:00`,
          `${printDate}T10:00`,
          ["print-owner-acceptance"],
        ),
      );

      await signIn(parentAPage, fixture.parent_admin);
      const parentASession = (await (
        await parentAPage.request.get("/chore-api/auth/me")
      ).json()) as AuthSessionResponse;
      const parentARoster = await calendarMembers(parentAPage.request);
      expect(parentARoster.find(({ is_self }) => is_self)?.id).toBe(
        fixture.parent_admin_member_id,
      );

      await parentAPage.goto(`/chore/calendar?date=${printDate}&view=today`);
      await expectSelectedToday(parentAPage, printDate);
      await expect(
        parentAPage.getByRole("button", { name: new RegExp(eventTitle) }),
      ).toBeVisible();
      await installLocalPrintObserver(parentAPage);
      printObserved = true;

      await parentAPage
        .getByRole("button", { name: "Calendar settings", exact: true })
        .click();
      const settings = parentAPage.getByRole("dialog", {
        name: "Calendar settings",
        exact: true,
      });
      const openPreview = settings.getByRole("button", {
        name: "Print current view",
        exact: true,
      });

      await openPreview.click();
      const controlPreview = parentAPage.getByRole("dialog", {
        name: "Print preview",
        exact: true,
      });
      await expect(
        controlPreview.getByLabel("Printable schedule"),
      ).toContainText(eventTitle);
      await controlPreview
        .getByRole("button", { name: "Print / Save schedule", exact: true })
        .click();
      await expect(controlPreview.getByRole("status")).toContainText(
        "Print/Save dialog opened.",
      );
      expect((await readLocalPrintObserver(parentAPage)).calls).toBe(1);
      await controlPreview
        .getByRole("button", { name: "Cancel print preview", exact: true })
        .click();
      await expect(controlPreview).toHaveCount(0);

      await restoreLocalPrintObserver(parentAPage);
      printObserved = false;
      await installLocalPrintObserver(parentAPage);
      printObserved = true;
      await openPreview.click();
      const stalePreview = parentAPage.getByRole("dialog", {
        name: "Print preview",
        exact: true,
      });
      await expect(stalePreview.getByLabel("Printable schedule")).toContainText(
        eventTitle,
      );
      const previewSurface = await stalePreview.evaluate((dialog) => {
        const rgba = (value: string): [number, number, number, number] => {
          const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
          return [
            channels[0] ?? 0,
            channels[1] ?? 0,
            channels[2] ?? 0,
            channels[3] ?? 1,
          ];
        };
        const luminance = ([red, green, blue]: number[]): number => {
          const linear = [red, green, blue].map((channel) => {
            const value = channel / 255;
            return value <= 0.04045
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        };
        const contrast = (foreground: number[], background: number[]) => {
          const lighter = Math.max(
            luminance(foreground),
            luminance(background),
          );
          const darker = Math.min(luminance(foreground), luminance(background));
          return (lighter + 0.05) / (darker + 0.05);
        };
        const panelBackground = rgba(getComputedStyle(dialog).backgroundColor);
        const actions = Array.from(
          dialog.querySelectorAll<HTMLButtonElement>(
            ".calendar-print-preview__actions button",
          ),
          (button) => {
            const style = getComputedStyle(button);
            const foreground = rgba(style.color);
            const background = rgba(style.backgroundColor);
            return {
              label: button.textContent?.trim(),
              backgroundAlpha: background[3],
              foregroundAlpha: foreground[3],
              contrast: contrast(foreground, background),
            };
          },
        );
        return { panelBackgroundAlpha: panelBackground[3], actions };
      });
      expect(previewSurface.panelBackgroundAlpha).toBe(1);
      expect(previewSurface.actions).toHaveLength(2);
      for (const action of previewSurface.actions) {
        expect(action.backgroundAlpha, `${action.label} background`).toBe(1);
        expect(action.foregroundAlpha, `${action.label} text`).toBe(1);
        expect(
          action.contrast,
          `${action.label} contrast`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      await parentAPage.screenshot({
        path: path.join(
          captureDirectory,
          "calendar-parent-a-before-session-switch.png",
        ),
        fullPage: true,
        mask: parentAFullCaptureMask,
      });
      await stalePreview.screenshot({
        path: path.join(
          captureDirectory,
          "calendar-parent-a-preview-before-session-switch.png",
        ),
      });

      await parentBPage.goto("/chore/parent/dashboard");
      await expect(
        parentBPage.getByText(`Signed in as ${fixture.parent_admin.email}`),
      ).toBeVisible();
      await parentBPage.getByRole("button", { name: "Log Out" }).click();
      await parentBPage.waitForURL(/\/chore\/login$/);
      await signIn(parentBPage, fixture.second_parent);
      await expect(
        parentBPage.getByText(`Signed in as ${fixture.second_parent.email}`),
      ).toBeVisible();

      const parentBSession = (await (
        await parentBPage.request.get("/chore-api/auth/me")
      ).json()) as AuthSessionResponse;
      expect(parentBSession.user.id).not.toBe(parentASession.user.id);
      const parentBRoster = await calendarMembers(parentBPage.request);
      expect(parentBRoster.find(({ is_self }) => is_self)?.id).toBe(
        fixture.second_parent_member_id,
      );
      expect(fixture.second_parent_member_id).not.toBe(
        fixture.parent_admin_member_id,
      );
      const freshConsent = await parentBPage.request.get(
        "/chore-api/calendar/export-consent",
      );
      expect(freshConsent.status()).toBe(200);
      await expect(freshConsent.json()).resolves.toMatchObject({
        can_manage: true,
      });
      await expect(stalePreview).toBeVisible();

      const handoffResponsePromise = parentAPage.waitForResponse(
        (response) =>
          response.request().method() === "GET" &&
          new URL(response.url()).pathname ===
            "/chore-api/calendar/export-consent",
      );
      await stalePreview
        .getByRole("button", { name: "Print / Save schedule", exact: true })
        .click();
      const handoffResponse = await handoffResponsePromise;
      expect(handoffResponse.status()).toBe(200);
      await expect(handoffResponse.json()).resolves.toMatchObject({
        can_manage: true,
      });
      await expect
        .poll(
          async () => {
            const observation = await readLocalPrintObserver(parentAPage);
            return (
              observation.calls > 0 ||
              (await parentAPage
                .locator(".calendar-print-preview-host")
                .count()) === 0
            );
          },
          {
            message:
              "Print handoff must either reject immediately or be observed.",
          },
        )
        .toBe(true);

      expect((await readLocalPrintObserver(parentAPage)).calls).toBe(0);
      const handoffConsent = (await handoffResponse.json()) as {
        actor_member_id?: string;
      };
      expect(handoffConsent.actor_member_id).toBe(
        fixture.second_parent_member_id,
      );
      expect(handoffConsent.actor_member_id).not.toBe(
        fixture.parent_admin_member_id,
      );
      await expect(
        parentAPage.locator(".calendar-print-preview-host"),
      ).toHaveCount(0);
      await expect(parentAPage.locator(".calendar-print-copy")).toHaveCount(0);
      const calendar = parentAPage.getByRole("region", {
        name: "Family calendar",
        exact: true,
      });
      await expect(calendar).toBeVisible();
      await expect(calendar.getByText(eventTitle, { exact: true })).toHaveCount(
        0,
      );
      await expect(settings).toHaveCount(0);
      const alert = parentAPage.getByRole("alert");
      await expect(alert).toContainText("Could not print or save schedule:");
      await expect(alert).toContainText("Reload Calendar and preview again.");
      await parentAPage.screenshot({
        path: path.join(
          captureDirectory,
          "calendar-parent-a-safe-after-session-switch.png",
        ),
        fullPage: true,
        mask: parentAFullCaptureMask,
      });
      await alert.screenshot({
        path: path.join(
          captureDirectory,
          "calendar-parent-a-alert-after-session-switch.png",
        ),
      });
    } finally {
      try {
        if (printObserved) {
          await restoreLocalPrintObserver(parentAPage);
        }
        await deleteSyntheticCalendarEvent(
          manager.request,
          manager.csrf,
          event,
        );
      } finally {
        await Promise.all([manager.context.close(), sharedContext.close()]);
      }
    }
  });

  test("pairs an isolated wall device and serves only its authorized feed", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const parent = await authenticatedClient(browser, fixture.parent_admin);
    const device = await browser.newContext({ baseURL: isolatedBaseURL });
    const wall = await device.newPage();
    const captureDirectory = privateCaptureDirectory();
    const policy: CalendarDisplayPolicy = {
      preset: "today",
      orientation: "landscape",
      font_scale: "large",
      member_ids: [fixture.sam_member_id],
      layers: ["events"],
      theme: "day",
      sleep_schedule: {
        enabled: false,
        start: "22:00",
        end: "06:00",
        timezone: fixture.timezone,
      },
      rotate_presets: ["week"],
      chime: false,
    };
    const deviceFeeds: Array<{
      body: unknown;
      expectedPolicy: CalendarDisplayPolicy;
    }> = [];
    const observedSafeLabels = new Set<string>();

    function expectSafeFeed(
      body: unknown,
      expected: CalendarDisplayPolicy,
    ): CalendarDisplayFeed {
      const feed = body as { feed: CalendarDisplayFeed };
      deviceFeeds.push({ body, expectedPolicy: expected });
      expect(feed.feed.policy_version).toBeGreaterThan(0);
      expect(Date.parse(feed.feed.credential_expires_at)).not.toBeNaN();
      expect(feed.feed.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ safe_label: fixture.display_safe_label }),
        ]),
      );
      for (const item of feed.feed.items) {
        expect(item.id).toMatch(/^[a-f0-9]{32}$/);
        observedSafeLabels.add(item.safe_label);
      }
      return feed.feed;
    }

    async function captureWallView(
      display: CalendarDisplay,
      preset: CalendarDisplayPolicy["preset"],
      orientation: CalendarDisplayPolicy["orientation"],
      firstFeed?: unknown,
    ): Promise<CalendarDisplay> {
      const nextPolicy: CalendarDisplayPolicy = {
        ...display.policy,
        preset,
        orientation,
        rotate_presets: preset === "today" ? ["week"] : ["today"],
      };
      let current = display;
      let feedBody = firstFeed;
      if (firstFeed === undefined) {
        const updated = await parent.request.patch(
          `/chore-api/calendar/displays/${display.id}`,
          {
            headers: { [HEADER_CSRF]: parent.csrf },
            data: {
              operation_id: `wall-${preset}-${orientation}-${randomBytes(8).toString("hex")}`,
              expected_version: display.version,
              policy: nextPolicy,
            },
          },
        );
        expect(updated.status()).toBe(200);
        current = ((await updated.json()) as { result: CalendarDisplay })
          .result;
        expect(current.policy).toEqual(nextPolicy);
        const resumedFeed = wall.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            response.url().endsWith("/chore-api/calendar/display/feed"),
        );
        await wall.setViewportSize(
          orientation === "portrait"
            ? { width: 1080, height: 1920 }
            : { width: 1920, height: 1080 },
        );
        await wall.reload();
        const response = await resumedFeed;
        expect(response.status()).toBe(200);
        feedBody = await response.json();
      }
      const safeFeed = expectSafeFeed(feedBody, nextPolicy);

      const viewName = {
        today: "Current plan",
        week: "Seven day schedule",
        month: "Month grid",
      }[preset];
      const focusedView = wall.getByRole("region", { name: viewName });
      await expect(focusedView).toBeVisible();
      await expect(
        wall.getByRole("button", { name: preset, exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      if (preset === "month") {
        const safeItemsToday = safeFeed.items.filter(
          (item) =>
            item.safe_label === fixture.display_safe_label &&
            itemOccursOnHouseholdDate(item, safeFeed.household_date),
        );
        expect(safeItemsToday).toHaveLength(1);
        const safeItemToday = safeItemsToday[0];
        if (safeItemToday === undefined) {
          throw new Error(
            "The authorized wall feed did not contain its expected current-date safe item.",
          );
        }
        expect(safeItemToday).toMatchObject({
          all_day: true,
          safe_label: fixture.display_safe_label,
        });
        const currentHouseholdDateCell = focusedView.locator(
          '[data-testid="display-month-cell"].is-today',
        );
        await expect(currentHouseholdDateCell).toHaveCount(1);
        await expect(currentHouseholdDateCell).toBeVisible();
        await expect(currentHouseholdDateCell.locator("b")).toHaveText(
          String(Number(safeFeed.household_date.slice(8))),
        );
        const monthEvent = currentHouseholdDateCell
          .locator("span.display-month__event")
          .filter({
            hasText: new RegExp(
              `^All day${escapeRegExp(safeItemToday.safe_label)}$`,
            ),
          });
        await expect(monthEvent).toHaveCount(1);
        await expect(monthEvent).toBeVisible();
        await expect(monthEvent.locator("small")).toHaveText("All day");
        await expect(monthEvent).toHaveText(
          `All day${safeItemToday.safe_label}`,
        );
        const renderedSafeLabel = await monthEvent.evaluate((element) =>
          [...element.childNodes]
            .filter((child) => child.nodeType === 3)
            .map((child) => child.textContent ?? "")
            .join("")
            .trim(),
        );
        expect(renderedSafeLabel).toBe(safeItemToday.safe_label);
      } else {
        await expect(
          focusedView.getByText(fixture.display_safe_label, { exact: true }),
        ).toBeVisible();
      }
      if (preset === "week") {
        for (const safeLabel of fixture.display_safe_labels) {
          await expect(
            focusedView.getByText(safeLabel, { exact: true }),
          ).toBeVisible();
        }
      }
      for (const privateTitle of fixture.display_private_titles) {
        await expect(wall.getByText(privateTitle, { exact: true })).toHaveCount(
          0,
        );
      }
      await expect(
        wall.getByRole("navigation", { name: "Display controls" }),
      ).toBeVisible();
      await expect(wall.getByLabel("Pairing code")).toHaveCount(0);
      await expect(
        wall.getByRole("img", { name: "Open pairing page" }),
      ).toHaveCount(0);

      const stem = `calendar-paired-wall-${preset}-${orientation}`;
      await wall.screenshot({
        path: path.join(captureDirectory, `${stem}.png`),
        fullPage: true,
      });
      await focusedView.screenshot({
        path: path.join(captureDirectory, `${stem}-focused.png`),
      });
      if (preset === "today" && orientation === "landscape") {
        await wall.screenshot({
          path: path.join(captureDirectory, "calendar-paired-wall-1080p.png"),
          fullPage: true,
        });
      }
      await wall
        .getByRole("button", { name: "Hide controls", exact: true })
        .click();
      await expect(
        wall.getByRole("navigation", { name: "Display controls" }),
      ).toHaveCount(0);
      await wall.screenshot({
        path: path.join(captureDirectory, `${stem}-clean.png`),
        fullPage: true,
      });
      await focusedView.screenshot({
        path: path.join(captureDirectory, `${stem}-focused-clean.png`),
      });
      return current;
    }

    try {
      await wall.setViewportSize({ width: 1920, height: 1080 });
      await wall.goto("/chore/calendar/display");
      await expect(
        wall.getByRole("heading", { name: "A private family schedule" }),
      ).toBeVisible();
      await wall.getByLabel("Display name").fill("QA kitchen wall");
      const pairStart = wall.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/chore-api/calendar/display/pair"),
      );
      await wall.getByRole("button", { name: "Show pairing code" }).click();
      expect((await pairStart).status()).toBe(201);
      const code = (
        await wall.getByLabel("Pairing code").textContent()
      )?.trim();
      expect(code).toMatch(/^[A-Z0-9]{8}$/);

      const lookup = await parent.request.post(
        "/chore-api/calendar/displays/pairings/lookup",
        {
          headers: { [HEADER_CSRF]: parent.csrf },
          data: { user_code: code, policy },
        },
      );
      expect(lookup.status()).toBe(200);
      const details = (await lookup.json()) as {
        pairing_id: string;
        expected_challenge: string;
        preview: {
          policy: CalendarDisplayPolicy;
          items: Array<{ safe_label: string }>;
        };
      };
      expect(details.pairing_id).not.toBe("");
      expect(details.expected_challenge).not.toBe("");
      expect(details.preview.policy).toEqual(policy);
      expect(details.preview.items).toEqual(
        expect.arrayContaining([
          ...fixture.display_safe_labels.map((safe_label) =>
            expect.objectContaining({ safe_label }),
          ),
        ]),
      );
      const firstFeed = observePageResponse(
        wall,
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/chore-api/calendar/display/feed"),
      );
      const approval = await parent.request.post(
        `/chore-api/calendar/displays/pairings/${details.pairing_id}/approve`,
        {
          headers: { [HEADER_CSRF]: parent.csrf },
          data: {
            operation_id: `wall-approve-${requiredSmokeRunId()}`,
            expected_challenge: details.expected_challenge,
            device_name: "QA kitchen wall",
            policy: details.preview.policy,
          },
        },
      );
      expect(approval.status()).toBe(200);
      let display = ((await approval.json()) as { result: CalendarDisplay })
        .result;
      expect(display.policy).toEqual(details.preview.policy);
      const firstFeedResponse = await firstFeed.received(
        "Expected the approved wall pairing to load its authorized feed.",
      );
      firstFeed.stop();
      expect(firstFeedResponse.status()).toBe(200);
      display = await captureWallView(
        display,
        "today",
        "landscape",
        await firstFeedResponse.json(),
      );
      for (const [preset, orientation] of [
        ["week", "landscape"],
        ["month", "landscape"],
        ["today", "portrait"],
        ["week", "portrait"],
        ["month", "portrait"],
      ] as const) {
        display = await captureWallView(display, preset, orientation);
      }

      const revoked = await parent.request.post(
        `/chore-api/calendar/displays/${display.id}/revoke`,
        {
          headers: { [HEADER_CSRF]: parent.csrf },
          data: {
            operation_id: `wall-revoke-${requiredSmokeRunId()}`,
            expected_version: display.version,
          },
        },
      );
      expect(revoked.status()).toBe(200);
      const deniedWake = wall.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/chore-api/calendar/display/feed"),
      );
      await wall.reload();
      await expect(
        wall.getByRole("heading", { name: "A private family schedule" }),
      ).toBeVisible();
      const deniedWakeResponse = await deniedWake;
      expect(deniedWakeResponse.status()).toBe(401);
      await expect(deniedWakeResponse.json()).resolves.toMatchObject({
        error: { code: "device_revoked" },
      });
      expect(details.expected_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);

      expect([...observedSafeLabels]).toEqual(
        expect.arrayContaining(fixture.display_safe_labels),
      );
      const forbiddenValues = [
        fixture.sam_member_id,
        fixture.jo_member_id,
        fixture.no_login_student_member_id,
        fixture.parent_admin_member_id,
        fixture.second_parent_member_id,
        fixture.viewer_member_id,
        fixture.other_member_id,
        fixture.other_event_id,
        fixture.jo_conflict_event_id,
        ...fixture.display_source_event_ids,
        ...fixture.display_private_titles,
      ];
      const serializedDeviceFeeds = deviceFeeds.map(({ body }) =>
        JSON.stringify(body),
      );
      const leakedValues = forbiddenValues.filter((value) =>
        serializedDeviceFeeds.some((serialized) => serialized.includes(value)),
      );
      const privateFields = [
        "member_ids",
        "participant_member_ids",
        "viewer_member_ids",
        "driver_member_ids",
        "source_event_id",
      ];
      const leakedFields = privateFields.filter((field) =>
        serializedDeviceFeeds.some((serialized) =>
          serialized.includes(`"${field}"`),
        ),
      );
      const leakedPrivateTitle = serializedDeviceFeeds.some((serialized) =>
        serialized.toLowerCase().includes("private piano"),
      );
      expect({
        policies: deviceFeeds.map(
          ({ body }) => (body as { feed: { policy: unknown } }).feed.policy,
        ),
        leakedValues,
        leakedFields,
        leakedPrivateTitle,
      }).toEqual({
        policies: deviceFeeds.map(({ expectedPolicy }) =>
          publicDisplayPolicy(expectedPolicy),
        ),
        leakedValues: [],
        leakedFields: [],
        leakedPrivateTitle: false,
      });
    } finally {
      await Promise.all([parent.context.close(), device.close()]);
    }
  });

  test("keeps keyboard focus contained through real display pairing preview", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const adminContext = await browser.newContext({ baseURL: isolatedBaseURL });
    const displayContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const admin = await adminContext.newPage();
    const display = await displayContext.newPage();
    let approvalRequests = 0;
    admin.on("request", (request) => {
      const pathName = new URL(request.url()).pathname;
      if (
        request.method() === "POST" &&
        /\/chore-api\/calendar\/displays\/pairings\/[^/]+\/approve$/.test(
          pathName,
        )
      ) {
        approvalRequests += 1;
      }
    });

    try {
      await display.goto("/chore/calendar/display");
      await expect(
        display.getByRole("heading", { name: "A private family schedule" }),
      ).toBeVisible();
      await display.getByLabel("Display name").fill("Keyboard test display");
      const pairStart = display.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url().endsWith("/chore-api/calendar/display/pair"),
      );
      await display.getByRole("button", { name: "Show pairing code" }).click();
      await requireCalendarStatus(
        await pairStart,
        201,
        "Display pairing start",
      );
      const pairingCode = (
        await display.getByLabel("Pairing code").textContent()
      )?.trim();
      expect(pairingCode).toMatch(/^[A-Z0-9]{8}$/);
      if (pairingCode === undefined) {
        throw new Error(
          "The anonymous display did not provide a pairing code.",
        );
      }

      await signIn(admin, fixture.parent_admin);
      await admin.goto(`/chore/calendar?date=${fixture.event_date}&view=week`);
      await expectSelectedWeek(admin, fixture.event_date);
      const opener = admin.getByRole("button", {
        name: "Display controls",
        exact: true,
      });
      await opener.focus();
      await admin.keyboard.press("Enter");

      const controls = admin.getByRole("dialog", { name: "Display controls" });
      const close = controls.getByRole("button", {
        name: "Close Display controls",
      });
      const codeInput = controls.getByRole("textbox", { name: "Pairing code" });
      const preview = controls.getByRole("button", { name: "Preview display" });
      await expect(close).toBeFocused();
      await admin.keyboard.press("Shift+Tab");
      await expect(codeInput).toBeFocused();
      expect(
        await codeInput.evaluate((element) =>
          element.matches(":focus-visible"),
        ),
      ).toBe(true);
      await admin.keyboard.press("Tab");
      await expect(close).toBeFocused();

      await codeInput.focus();
      await admin.keyboard.type(pairingCode);
      await expect(codeInput).toBeFocused();
      await expect(codeInput).toHaveValue(pairingCode);
      await admin.keyboard.press("Tab");
      await expect(preview).toBeFocused();
      expect(
        await preview.evaluate((element) => element.matches(":focus-visible")),
      ).toBe(true);
      await admin.keyboard.press("Enter");

      const approval = admin.getByRole("dialog", { name: "Approve display" });
      await expect(approval).toBeVisible();
      await expect(
        approval.getByRole("heading", { name: "Keyboard test display" }),
      ).toBeVisible();
      await admin.keyboard.press("Escape");
      await expect(approval).toBeHidden();
      await expect(preview).toBeFocused();
      await captureSafeKeyboardReturnFocus(admin, "Preview display");
      expect(approvalRequests).toBe(0);

      await admin.keyboard.press("Escape");
      await expect(controls).toBeHidden();
      await expect(opener).toBeFocused();
      await captureSafeKeyboardReturnFocus(admin, "Display controls");
      expect(approvalRequests).toBe(0);
    } finally {
      await Promise.all([adminContext.close(), displayContext.close()]);
    }
  });

  test("collects private desktop, mobile-width, tablet and 1080p wall-sized evidence", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const fixture = seedCalendarFixture();
    const created = await prepareIsolatedCaptureJourney(browser, fixture);
    const captureDirectory = privateCaptureDirectory();
    const views = [
      { mode: "today", control: "Today view" },
      { mode: "week", control: "Week view" },
      { mode: "month", control: "Month view" },
    ] as const;
    const sizes = [
      { name: "desktop-1440", width: 1440, height: 1000 },
      { name: "mobile-390", width: 390, height: 844 },
      { name: "tablet-768", width: 768, height: 1024 },
      { name: "wall-1080p", width: 1920, height: 1080 },
    ];
    for (const size of sizes) {
      const context = await browser.newContext({
        baseURL: isolatedBaseURL,
        viewport: size,
        locale: "en-US",
      });
      const page = await context.newPage();
      try {
        await signIn(page, fixture.parent_admin);
        for (const view of views) {
          await page.goto(
            `/chore/calendar?date=${fixture.event_date}&view=${view.mode}`,
          );
          const calendar = page.getByRole("region", {
            name: "Family calendar",
            exact: true,
          });
          const activeControl = page.getByRole("button", {
            name: view.control,
          });
          await expect(calendar).toBeVisible();
          await expect(activeControl).toBeVisible();
          await expect(activeControl).toHaveAttribute("aria-pressed", "true");
          let monthEventDay: Locator | undefined;
          if (view.mode === "month") {
            const monthGrid = calendar.getByRole("grid");
            await expect(
              monthGrid.locator('button[role="gridcell"]'),
            ).toHaveCount(42);
            monthEventDay = monthGrid.getByRole("gridcell", {
              name: `${englishCalendarDay(fixture.event_date)}, 4 plans`,
              exact: true,
            });
            await expect(monthEventDay).toBeVisible();
            const titleChips = monthEventDay.locator(".calendar-month__event");
            await expect(titleChips).toHaveCount(3);
            for (const titleChip of await titleChips.all()) {
              await expect(titleChip).toBeVisible();
            }
            await expect(
              monthEventDay.getByText(fixture.event_title, { exact: true }),
            ).toBeVisible();
            await expect(
              calendar.getByRole("button", {
                name: new RegExp(`^Open ${fixture.event_title},`),
              }),
            ).toHaveCount(0);
          } else {
            await expect(
              calendar.getByRole("button", {
                name: new RegExp(`^Open ${fixture.event_title},`),
              }),
            ).toBeVisible();
          }

          if (view.mode === "today") {
            const timedCards = calendar.locator(".calendar-timeline__event");
            await expect(timedCards).toHaveCount(4);
            const geometry = await timedCards.evaluateAll((cards) =>
              cards.map((card) => {
                const title = card.querySelector(".calendar-event__title");
                const time = card.querySelector(".calendar-event__time");
                if (!(title instanceof HTMLElement))
                  throw new Error("Timed calendar card is missing its title.");
                if (!(time instanceof HTMLElement))
                  throw new Error("Timed calendar card is missing its time.");
                const cardRect = card.getBoundingClientRect();
                const titleRect = title.getBoundingClientRect();
                const timeRect = time.getBoundingClientRect();
                const titleStyle = getComputedStyle(title);
                const timeStyle = getComputedStyle(time);
                const lineHeight = (style: CSSStyleDeclaration): number => {
                  const exact = Number.parseFloat(style.lineHeight);
                  return Number.isFinite(exact)
                    ? exact
                    : Number.parseFloat(style.fontSize) * 1.2;
                };
                const visibleHeight = (rect: DOMRect): number =>
                  Math.max(
                    0,
                    Math.min(cardRect.bottom, rect.bottom) -
                      Math.max(cardRect.top, rect.top),
                  );
                return {
                  cardHeight: cardRect.height,
                  cardWidth: cardRect.width,
                  disabled:
                    card instanceof HTMLButtonElement ? card.disabled : true,
                  timeLineHeight: lineHeight(timeStyle),
                  timeVisibleHeight: visibleHeight(timeRect),
                  titleLineHeight: lineHeight(titleStyle),
                  titleVisibleHeight: visibleHeight(titleRect),
                };
              }),
            );
            for (const proof of geometry) {
              expect(proof.cardHeight).toBeGreaterThanOrEqual(44);
              expect(proof.cardWidth).toBeGreaterThanOrEqual(44);
              expect(proof.disabled).toBe(false);
              expect(proof.timeVisibleHeight).toBeGreaterThanOrEqual(
                proof.timeLineHeight - 1,
              );
              expect(proof.titleVisibleHeight).toBeGreaterThanOrEqual(
                proof.titleLineHeight - 1,
              );
            }
          }

          if (size.name === "mobile-390") {
            const box = await activeControl.boundingBox();
            expect(box).not.toBeNull();
            expect(box!.x).toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width).toBeLessThanOrEqual(size.width);
          }

          await page.screenshot({
            path: path.join(
              captureDirectory,
              `calendar-${view.mode}-${size.name}.png`,
            ),
            fullPage: true,
          });
          await calendar.screenshot({
            path: path.join(
              captureDirectory,
              `calendar-component-${view.mode}-${size.name}.png`,
            ),
          });
          if (view.mode === "week") {
            await page.screenshot({
              path: path.join(captureDirectory, `calendar-${size.name}.png`),
              fullPage: true,
            });
            await calendar.screenshot({
              path: path.join(
                captureDirectory,
                `calendar-component-${size.name}.png`,
              ),
            });
          }
          if (view.mode === "month") {
            try {
              await monthEventDay!.click();
              await page.waitForURL((url) => {
                return (
                  url.pathname === "/chore/calendar" &&
                  url.searchParams.get("date") === fixture.event_date &&
                  url.searchParams.get("view") === "today"
                );
              });
              await expect(
                page.getByRole("button", { name: "Today view" }),
              ).toHaveAttribute("aria-pressed", "true");
              await expect(
                calendar.getByRole("button", {
                  name: new RegExp(`^Open ${fixture.event_title},`),
                }),
              ).toBeVisible();
            } catch (error) {
              await captureSafeCalendarDiagnostic(
                page,
                captureDirectory,
                size.name,
                "today",
              );
              throw error;
            }
          }
        }
      } finally {
        await context.close();
      }
    }
    expect(
      existsSync(path.join(captureDirectory, "calendar-wall-1080p.png")),
    ).toBe(true);

    const attendanceContext = await browser.newContext({
      baseURL: isolatedBaseURL,
    });
    const page = await attendanceContext.newPage();
    try {
      await signIn(page, fixture.parent_admin);
      const attendancePath = new URLSearchParams({
        household_id: String(fixture.household_id),
        child_id: String(fixture.sam_child_id),
      });
      const before = await page.request.get(
        `/chore-api/homeschool/attendance?${attendancePath}`,
      );
      expect(before.status()).toBe(200);
      const historical = (await before.json()) as Array<{
        id: number;
        child_id: number;
        subject_id: number;
        date: string;
        present: boolean;
        comment: string;
      }>;
      expect(historical).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: fixture.historical_attendance_id,
            child_id: fixture.sam_child_id,
            subject_id: Number(fixture.homeschool_subject_id),
            date: fixture.historical_attendance_date,
            present: true,
            comment: fixture.historical_attendance_comment,
          }),
        ]),
      );

      const detailQuery = new URLSearchParams({
        date: fixture.event_date,
        view: "week",
        event: created.eventId,
        occurrence: created.occurrenceKey,
      });
      const calendarReturnPath = `/calendar?${detailQuery.toString()}`;
      const attendanceQuery = new URLSearchParams({
        attendance: fixture.event_date,
        child: String(fixture.sam_child_id),
        return: calendarReturnPath,
      });
      const attendancePathname = "/chore/homeschool";
      const attendanceSearch = `?${attendanceQuery.toString()}`;
      await page.goto(`/chore/calendar?${detailQuery}`);
      const eventDetail = page.getByRole("dialog", {
        name: fixture.event_title,
      });
      await expect(eventDetail).toBeVisible();
      const recordAttendance = eventDetail.getByRole("link", {
        name: "Record attendance",
        exact: true,
      });
      await expect(recordAttendance).toHaveAttribute(
        "href",
        `${attendancePathname}${attendanceSearch}`,
      );
      await recordAttendance.click();
      const isolatedOrigin = new URL(isolatedBaseURL).origin;
      await page.waitForURL((url) => {
        return (
          url.origin === isolatedOrigin &&
          url.pathname === attendancePathname &&
          url.search === attendanceSearch &&
          url.hash === ""
        );
      });

      const attendanceCalendar = page.locator(".homeschool-calendar");
      await expect(attendanceCalendar).toHaveCount(1);
      const childSelect = attendanceCalendar.getByLabel("Child");
      await expect(childSelect).toHaveValue(String(fixture.sam_child_id));
      await expect(childSelect.getByRole("option")).toHaveText([
        "Select child",
        "Sam",
        "Jo",
        "Riley (no login)",
      ]);
      const attendanceDialog = page.getByRole("dialog", {
        name: "Attendance",
      });
      await expect(attendanceDialog).toBeVisible();
      const literatureSelection = attendanceDialog.getByRole("checkbox", {
        name: "Select Literature",
        exact: true,
      });
      await expect(literatureSelection).toHaveCount(1);
      await literatureSelection.check();
      await expect(literatureSelection).toBeChecked();
      await attendanceDialog
        .getByLabel("Literature notes", { exact: true })
        .fill("Event-day literature completed");
      await attendanceDialog.getByRole("button", { name: "Save" }).click();
      await expect(
        attendanceDialog.getByText("Attendance saved. Closing shortly…"),
      ).toBeVisible();
      await expect(attendanceDialog).toBeHidden({ timeout: 5_000 });

      const after = await page.request.get(
        `/chore-api/homeschool/attendance?${attendancePath}`,
      );
      expect(after.status()).toBe(200);
      const records = (await after.json()) as typeof historical;
      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: fixture.historical_attendance_id,
            date: fixture.historical_attendance_date,
            comment: fixture.historical_attendance_comment,
          }),
          expect.objectContaining({
            child_id: fixture.sam_child_id,
            subject_id: Number(fixture.homeschool_subject_id),
            date: fixture.event_date,
            present: true,
            comment: "Event-day literature completed",
          }),
        ]),
      );
      expect(
        records.filter(
          (record) =>
            record.id === fixture.historical_attendance_id &&
            record.child_id === fixture.sam_child_id &&
            record.subject_id === Number(fixture.homeschool_subject_id) &&
            record.date === fixture.historical_attendance_date,
        ),
      ).toEqual([
        expect.objectContaining({
          present: true,
          comment: fixture.historical_attendance_comment,
        }),
      ]);
      expect(
        records.filter(
          (record) =>
            record.child_id === fixture.sam_child_id &&
            record.subject_id === Number(fixture.homeschool_subject_id) &&
            record.date === fixture.event_date,
        ),
      ).toEqual([
        expect.objectContaining({
          present: true,
          comment: "Event-day literature completed",
        }),
      ]);
      expect(records).toHaveLength(historical.length + 1);

      const postSaveQuery = new URLSearchParams({
        attendance: fixture.event_date,
        child: String(fixture.sam_child_id),
        mode: "view",
        return: calendarReturnPath,
      });
      const postSaveAttendanceSearch = `?${postSaveQuery.toString()}`;
      await page.waitForURL((url) => {
        return (
          url.origin === isolatedOrigin &&
          url.pathname === attendancePathname &&
          url.search === postSaveAttendanceSearch &&
          url.hash === ""
        );
      });
      await expect(
        page.getByRole("link", { name: "Return to Calendar", exact: true }),
      ).toHaveAttribute("href", `/chore${calendarReturnPath}`);

      const monthFormatter = new Intl.DateTimeFormat("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      });
      const targetMonthHeading = monthFormatter.format(
        new Date(`${fixture.event_date.slice(0, 7)}-01T12:00:00Z`),
      );
      const targetMonth = attendanceCalendar.getByRole("heading", {
        name: targetMonthHeading,
        exact: true,
      });
      await expect(targetMonth).toBeVisible();
      await expect(
        attendanceCalendar.getByRole("button", {
          name: `${fixture.event_date}, 1 attendance entry, 1 planned`,
          exact: true,
        }),
      ).toBeVisible();

      const plannedQuery = new URLSearchParams({
        event: created.eventId,
        occurrence: created.occurrenceKey,
        return: `/homeschool?${new URLSearchParams({
          attendance: fixture.event_date,
          child: String(fixture.sam_child_id),
          mode: "view",
        }).toString()}`,
      });
      const plannedBacklink = page.getByRole("link", {
        name: `Planned · ${fixture.event_title}`,
        exact: true,
      });
      await expect(plannedBacklink).toHaveCount(1);
      await expect(plannedBacklink).toBeVisible();
      await expect(plannedBacklink).toHaveAttribute(
        "href",
        `/chore/calendar?${plannedQuery.toString()}`,
      );
      const plannedHref = await plannedBacklink.getAttribute("href");
      expect(plannedHref).not.toBeNull();
      const plannedTarget = new URL(plannedHref!, isolatedBaseURL);
      expect(plannedTarget.origin === isolatedOrigin).toBe(true);
      expect(plannedTarget.pathname).toBe("/chore/calendar");
      expect(plannedTarget.searchParams.get("event")).toBe(created.eventId);
      expect(plannedTarget.searchParams.get("occurrence")).toBe(
        created.occurrenceKey,
      );
      const attendanceReturn = plannedTarget.searchParams.get("return");
      expect(attendanceReturn).not.toBeNull();
      const preservedAttendance = new URL(attendanceReturn!, isolatedBaseURL);
      expect(preservedAttendance.pathname).toBe("/homeschool");
      expect(preservedAttendance.search).toBe(
        `?${new URLSearchParams({
          attendance: fixture.event_date,
          child: String(fixture.sam_child_id),
          mode: "view",
        }).toString()}`,
      );
      await plannedBacklink.click();
      await expect(
        page.getByRole("dialog", { name: fixture.event_title }),
      ).toBeVisible();
      const returnToAttendance = page.getByRole("link", {
        name: "Return to attendance",
        exact: true,
      });
      await expect(returnToAttendance).toHaveCount(1);
      await expect(
        page
          .getByRole("dialog", { name: fixture.event_title })
          .getByRole("link", {
            name: "Return to attendance",
            exact: true,
          }),
      ).toHaveCount(1);
      await expect(
        page.locator(".calendar-header").getByRole("link", {
          name: "Return to attendance",
          exact: true,
        }),
      ).toHaveCount(0);
      await expect(returnToAttendance).toBeVisible();
      await expect(returnToAttendance).toHaveAttribute(
        "href",
        `/chore${preservedAttendance.pathname}${preservedAttendance.search}`,
      );
      await returnToAttendance.click();
      await page.waitForURL((url) => {
        return (
          url.origin === isolatedOrigin &&
          url.pathname === attendancePathname &&
          url.search === preservedAttendance.search &&
          url.hash === ""
        );
      });
      await expect(
        page.getByRole("dialog", { name: "Attendance" }),
      ).toHaveCount(0);
      await expect(attendanceCalendar.getByLabel("Child")).toHaveValue(
        String(fixture.sam_child_id),
      );
      await expect(
        attendanceCalendar.getByRole("heading", {
          name: targetMonthHeading,
          exact: true,
        }),
      ).toBeVisible();
      const unchanged = await page.request.get(
        `/chore-api/homeschool/attendance?${attendancePath}`,
      );
      expect(unchanged.status()).toBe(200);
      expect(await unchanged.json()).toEqual(records);
    } finally {
      await attendanceContext.close();
    }
  });
});
