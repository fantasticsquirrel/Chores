import type {
  ParentToday,
  TodaySection,
  TodaySectionKey,
} from "@family-manager/family-api/models";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Response,
} from "@playwright/test";

import { requireIsolatedPlaywrightSmokeConfiguration } from "../scripts/playwright-smoke-isolation";

requireIsolatedPlaywrightSmokeConfiguration(process.env);

type FamilyDayFixture = {
  parent_email: string;
  parent_password: string;
  child_email: string;
  child_password: string;
  child_name: string;
  chore_name: string;
};

type AuthSession = {
  user: { household_id: number };
  csrf_token: string;
};

type ObservedGet = {
  pathname: string;
  search: string;
};

function requiredSmokeRunId(): string {
  const runId = process.env.PLAYWRIGHT_SMOKE_RUN_ID;
  if (runId === undefined || !/^[A-Za-z0-9_-]{32,128}$/.test(runId)) {
    throw new Error(
      "PLAYWRIGHT_SMOKE_RUN_ID must be a wrapper-issued opaque nonce.",
    );
  }
  return runId;
}

async function assertWrapperOwnedBackend(
  request: APIRequestContext,
): Promise<void> {
  const readiness = await request.get("/chore-api/health/ready");
  expect(readiness.status()).toBe(200);
  await expect(readiness.json()).resolves.toMatchObject({
    status: "ok",
    playwright_smoke_run_id: requiredSmokeRunId(),
  });
}

function seedFamilyDayFixture(): FamilyDayFixture {
  const python = process.env.PLAYWRIGHT_BACKEND_PYTHON;
  const databaseUrl = process.env.DATABASE_URL;
  const smokeDirectory = process.env.PLAYWRIGHT_SMOKE_DIR;
  if (
    python === undefined ||
    databaseUrl === undefined ||
    smokeDirectory === undefined ||
    process.env.PLAYWRIGHT_ISOLATED_DB !== "1"
  ) {
    throw new Error(
      "Family Day E2E requires the wrapper-owned isolated database and backend Python.",
    );
  }

  const sqlitePrefix = "sqlite:///";
  if (!databaseUrl.startsWith(sqlitePrefix)) {
    throw new Error("Family Day E2E requires an isolated SQLite database.");
  }
  const databasePath = databaseUrl.slice(sqlitePrefix.length);
  if (
    path.dirname(realpathSync(databasePath)) !== realpathSync(smokeDirectory)
  ) {
    throw new Error(
      "Family Day fixture database is not owned by the current smoke wrapper.",
    );
  }

  const rootDirectory = fileURLToPath(new URL("../../", import.meta.url));
  const seedScript = path.join(
    rootDirectory,
    "backend/scripts/seed_playwright_smoke.py",
  );
  const output = execFileSync(python, [seedScript], {
    cwd: path.join(rootDirectory, "backend"),
    encoding: "utf8",
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      PLAYWRIGHT_ISOLATED_DB: "1",
    },
  });
  return JSON.parse(output.trim()) as FamilyDayFixture;
}

function todayResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "GET" &&
      url.pathname === "/chore-api/parent/today" &&
      url.search === ""
    );
  });
}

async function signIn(
  page: Page,
  email: string,
  password: string,
): Promise<AuthSession> {
  await page.goto("/chore/login");
  await page.getByLabel("Email or Username").fill(email);
  await page.getByLabel("Password").fill(password);
  const responsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "POST" &&
      url.pathname === "/chore-api/auth/login"
    );
  });
  await page.getByRole("button", { name: "Sign In" }).click();
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<AuthSession>;
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log Out" }).click();
  await expect(page).toHaveURL(/\/chore\/login$/);
}

function observeGetRequests(page: Page): ObservedGet[] {
  const observed: ObservedGet[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") return;
    const url = new URL(request.url());
    if (url.pathname.startsWith("/chore-api/")) {
      observed.push({ pathname: url.pathname, search: url.search });
    }
  });
  return observed;
}

function assertCompactTodayLanding(observed: ObservedGet[]): void {
  expect(
    observed.filter(
      ({ pathname, search }) =>
        pathname === "/chore-api/parent/today" && search === "",
    ),
  ).toHaveLength(1);

  expect(
    observed.filter(
      ({ pathname }) =>
        pathname === "/chore-api/children" ||
        pathname.startsWith("/chore-api/finance/") ||
        pathname === "/chore-api/submissions" ||
        pathname === "/chore-api/children/me/eligible-chores",
    ),
  ).toEqual([]);
}

function expectOkSection(
  snapshot: ParentToday,
  key: TodaySectionKey,
): Extract<TodaySection, { status: "ok" }> {
  const section = snapshot.sections[key];
  expect(section, `${key} must be present in the Today contract`).toBeDefined();
  expect(section?.status).toBe("ok");
  return section as Extract<TodaySection, { status: "ok" }>;
}

test("an isolated household can complete a family day across parent and child roles", async ({
  page,
  request,
}) => {
  await assertWrapperOwnedBackend(request);
  const fixture = seedFamilyDayFixture();
  const observedLandingGets = observeGetRequests(page);

  const initialTodayResponse = todayResponse(page);
  const parentSession = await signIn(
    page,
    fixture.parent_email,
    fixture.parent_password,
  );
  await expect(page).toHaveURL(/\/chore\/parent\/dashboard$/);
  expect((await initialTodayResponse).ok()).toBe(true);
  assertCompactTodayLanding(observedLandingGets);

  // A subject makes the daily homeschool action meaningful without borrowing
  // records from the wrapper's shared smoke fixture or another spec.
  const subjectResponse = await page.request.post(
    "/chore-api/homeschool/subjects",
    {
      data: {
        household_id: parentSession.user.household_id,
        name: `Family Day Study ${fixture.child_name}`,
        color: "#1d4ed8",
      },
      headers: { "X-CSRF-Token": parentSession.csrf_token },
    },
  );
  expect(subjectResponse.ok(), await subjectResponse.text()).toBe(true);

  observedLandingGets.length = 0;
  const seededTodayResponse = todayResponse(page);
  await page.reload();
  const seededToday = (await (await seededTodayResponse).json()) as ParentToday;
  assertCompactTodayLanding(observedLandingGets);

  expect(seededToday.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(seededToday.timezone).toBe("UTC");
  expect(seededToday.next_day_at).not.toBe("");
  expect(seededToday.household).toMatchObject({
    active_children: 1,
    total_owed_cents: 0,
  });
  const due = expectOkSection(seededToday, "due");
  const homeschool = expectOkSection(seededToday, "homeschool");
  expectOkSection(seededToday, "approvals");
  expectOkSection(seededToday, "inbox");
  expect(due.count).toBe(1);
  expect(homeschool.count).toBeGreaterThanOrEqual(1);

  const dashboard = page.getByRole("region", { name: "Parent dashboard" });
  const dueLink = dashboard.getByRole("link", {
    name: `${due.samples[0].label}’s chores`,
    exact: false,
  });
  await expect(dueLink).toHaveAttribute(
    "href",
    `/chore/parent/chores?childId=${due.samples[0].child_id}&date=${seededToday.date}`,
  );
  await dueLink.click();
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue(
    seededToday.date,
  );
  await page.goBack();

  const log = dashboard.getByRole("link", {
    name: `Log ${fixture.child_name}’s attendance`,
  });
  await log.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(new URL(page.url()).searchParams.get("attendance")).toBe(
    seededToday.date,
  );
  await dialog
    .getByLabel(`Select Family Day Study ${fixture.child_name}`, {
      exact: true,
    })
    .check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.goto("/chore/parent/dashboard");
  await expect(
    dashboard.getByText("Attendance is up to date for today."),
  ).toBeVisible();

  for (const [label, pathname] of [
    ["Open Cookbook", "/chore/recipes"],
    ["View notifications", "/chore/notifications"],
  ]) {
    await dashboard.getByRole("link", { name: label }).click();
    expect(new URL(page.url()).pathname).toBe(pathname);
    await page.goBack();
  }

  await signOut(page);
  await signIn(page, fixture.child_email, fixture.child_password);
  await expect(page).toHaveURL(/\/chore\/child\/today$/);

  const forbiddenParentToday = await page.request.get(
    "/chore-api/parent/today",
  );
  expect(forbiddenParentToday.status()).toBe(403);
  await expect(forbiddenParentToday.json()).resolves.toMatchObject({
    detail: "Forbidden.",
  });

  await page.getByLabel("Date", { exact: true }).fill(seededToday.date);
  const choreRow = page
    .getByRole("list", { name: "Eligible chores list" })
    .locator("li")
    .filter({ hasText: fixture.chore_name });
  await expect(choreRow).toBeVisible();
  await choreRow.locator('input[type="checkbox"]').check();
  await page
    .getByRole("button", { name: "Submit Selected Chores", exact: true })
    .click();
  await expect(
    page.getByText("Submitted 1 chore(s) for review."),
  ).toBeVisible();

  await signOut(page);
  const submittedTodayResponse = todayResponse(page);
  await signIn(page, fixture.parent_email, fixture.parent_password);
  await expect(page).toHaveURL(/\/chore\/parent\/dashboard$/);
  const submittedToday = (await (
    await submittedTodayResponse
  ).json()) as ParentToday;
  expect(expectOkSection(submittedToday, "approvals").count).toBe(1);

  await dashboard.getByRole("link", { name: "Review approvals" }).click();
  await expect(page).toHaveURL(/\/chore\/board$/);

  const submission = page
    .locator("li.submission-item")
    .filter({ hasText: fixture.child_name })
    .filter({ hasText: fixture.chore_name });
  await expect(submission).toBeVisible();
  await submission
    .getByRole("button", { name: "Approve All", exact: true })
    .click();
  await expect(submission).not.toBeVisible();

  const approvedTodayResponse = todayResponse(page);
  await page.locator('a[href="/chore/parent/dashboard"]').first().click();
  await expect(page).toHaveURL(/\/chore\/parent\/dashboard$/);
  const approvedToday = (await (
    await approvedTodayResponse
  ).json()) as ParentToday;
  expect(expectOkSection(approvedToday, "approvals").count).toBe(0);
  expect(expectOkSection(approvedToday, "due").count).toBe(0);
  expect(approvedToday.household?.total_owed_cents).toBe(325);

  await expect(
    dashboard.getByText("No submissions are waiting for review."),
  ).toBeVisible();
  await dashboard.getByRole("link", { name: "Money & History" }).click();
  await expect(page).toHaveURL(/\/chore\/parent\/money$/);
  const balanceRow = page
    .getByRole("list", { name: "Child balances" })
    .locator("li")
    .filter({ hasText: fixture.child_name });
  await expect(balanceRow).toBeVisible();
  await expect(balanceRow.getByRole("button")).toHaveAttribute(
    "aria-label",
    new RegExp(
      `^${fixture.child_name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, \\$3\\.25`,
    ),
  );
});
