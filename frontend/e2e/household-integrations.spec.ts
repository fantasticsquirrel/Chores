import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { requireIsolatedPlaywrightSmokeConfiguration } from "../scripts/playwright-smoke-isolation";

requireIsolatedPlaywrightSmokeConfiguration(process.env);

async function fits(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

test("a child's completed exploration becomes parent-confirmed attendance", async ({
  page,
}) => {
  execFileSync(
    process.env.PLAYWRIGHT_BACKEND_PYTHON!,
    ["-m", "scripts.seed_discovery_smoke"],
    { cwd: path.resolve("../backend"), env: process.env },
  );
  const fixture = JSON.parse(
    readFileSync(process.env.PLAYWRIGHT_SMOKE_FIXTURE_PATH!, "utf8"),
  );
  async function signIn(role: "parent" | "child") {
    await page.context().clearCookies();
    await page.goto("/chore/login");
    await page.getByLabel("Email or Username").fill(fixture[role + "_email"]);
    await page
      .getByLabel("Password", { exact: true })
      .fill(fixture[role + "_password"]);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    await expect(page).toHaveURL(/\/(parent\/dashboard|child\/today)$/);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn("child");
  await page.goto("/chore/discovery-lab/gravity");
  await page.getByRole("button", { name: "Finish exploration" }).click();
  await expect(page.getByText(/A parent can review/)).toBeVisible();
  await fits(page);
  await signIn("parent");
  await page.getByRole("link", { name: "Review 1 completion" }).click();
  await expect(page.getByLabel("Attendance subject")).toContainText(
    "Create Physics",
  );
  await fits(page);
  await page.getByRole("button", { name: "Create subject and record" }).click();
  await expect(page.getByText(/Attendance recorded for/)).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Homeschool", exact: true }),
  ).toBeVisible();
  expect(
    (await (await page.request.get("/chore-api/discovery/attendance")).json())
      .total,
  ).toBe(0);
});

test("operator metrics, keyboard search and rate confirmation on desktop and phone", async ({
  page,
}) => {
  const mock: Record<string, unknown> = {
    "/auth/me": {
      user: {
        id: 1,
        email: "owner@example.test",
        role: "PLATFORM_OWNER",
        mfa_required: true,
        mfa_verified: true,
      },
    },
    "/owner/overview": {
      household_count: 16,
      account_count: 49,
      active_account_count: 41,
      enabled_module_count: 5,
      module_count: 6,
    },
    "/owner/billing": {
      configured: true,
      enabled: 12,
      statuses: { active: 9, none: 4, billing_retry: 3 },
      weeks: [1, 3, 2, 4].map((count, i) => ({
        count,
        start: ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"][i],
      })),
    },
    "/owner/rates": {
      configured: true,
      version: 3,
      monthly: 999,
      annual: 9990,
    },
    "/owner/households": {
      items: [
        {
          id: 8,
          name: "Maple House",
          timezone: "America/Chicago",
          owner_email: "o***@example.test",
          account_count: 4,
          active_account_count: 3,
          billing_status: "billing_retry",
        },
      ],
      total: 1,
      offset: 0,
      limit: 25,
    },
  };
  await page.route("**/ops-api/**", (route) =>
    route.fulfill({
      json: mock[
        new URL(route.request().url()).pathname.slice("/ops-api".length)
      ],
    }),
  );
  for (const width of [1360, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/chore/ops");
    await page.getByLabel("Annual (USD)").fill("120.00");
    await fits(page);
    if (process.env.FM_REVIEW_SCREENSHOTS)
      await page.screenshot({
        path: `/tmp/fm-owner-${width}.png`,
        fullPage: true,
      });
    await page.getByRole("button", { name: "Review rates" }).click();
    await expect(page.getByRole("dialog")).toContainText("$120.00 annually");
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: /billing retry/i }).click();
    await expect(
      page.getByRole("combobox", { name: "Subscription", exact: true }),
    ).toHaveValue("billing_retry");
    const search = page.getByLabel("Household name, ID, or member email");
    await search.fill("map");
    const link = page.getByRole("link", { name: /Maple House/ });
    await expect(link).toBeVisible();
    await search.press("ArrowDown");
    await expect(link).toBeFocused();
    await fits(page);
  }
});
