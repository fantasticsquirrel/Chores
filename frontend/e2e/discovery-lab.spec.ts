import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type {
  DiscoveryChild,
  DiscoveryChildAccess,
} from "@family-manager/family-api";

test.use({ actionTimeout: 15_000 });

type Fixture = {
  parent_email: string;
  parent_password: string;
  child_email: string;
  child_password: string;
  child_name: string;
};
const fixture = JSON.parse(
  readFileSync(process.env.PLAYWRIGHT_SMOKE_FIXTURE_PATH!, "utf8"),
) as Fixture;
const catalog = JSON.parse(
  readFileSync(
    path.resolve("../packages/family-api/discovery-explorations.json"),
    "utf8",
  ),
) as Array<{ id: string; subject: string }>;
const explorationIds = catalog.map((entry) => entry.id);

test.beforeAll(() => {
  execFileSync(
    process.env.PLAYWRIGHT_BACKEND_PYTHON!,
    ["-m", "scripts.seed_discovery_smoke"],
    {
      cwd: path.resolve("../backend"),
      env: process.env,
    },
  );
});

async function signIn(page: Page, child = false) {
  await page.context().clearCookies();
  await page.goto("/chore/login");
  await page
    .getByLabel("Email or Username")
    .fill(child ? fixture.child_email : fixture.parent_email);
  await page
    .getByLabel("Password", { exact: true })
    .fill(child ? fixture.child_password : fixture.parent_password);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await expect(page).toHaveURL(/\/chore\/(parent\/dashboard|child\/today)$/);
}

async function checkLayout(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

async function readAccess(
  page: Page,
  childId: number,
): Promise<DiscoveryChildAccess> {
  const response = await page.request.get(
    `/chore-api/discovery/children/${childId}/access`,
  );
  expect(response.ok()).toBe(true);
  return response.json();
}

for (const viewport of [
  { name: "desktop", width: 1440, height: 1050 },
  { name: "android", width: 390, height: 844 },
]) {
  test(`Discovery Lab learning and parent access ${viewport.name}`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const health = await page.request.get("/chore-api/health/ready");
    expect((await health.json()).playwright_smoke_run_id).toBe(
      process.env.PLAYWRIGHT_SMOKE_RUN_ID,
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await signIn(page);
    const children: DiscoveryChild[] = await (
      await page.request.get("/chore-api/discovery/children")
    ).json();
    const fixtureChild = children.find(
      (child) => child.name === fixture.child_name,
    );
    expect(fixtureChild).toBeDefined();
    const childId = fixtureChild!.id;
    const csrf = (await page.context().cookies()).find(
      (cookie) => cookie.name === "chore_tracker_csrf",
    )!.value;
    // Enable the original lessons without assuming no earlier spec added packages.
    const reset = await page.request.put(
      `/chore-api/discovery/children/${childId}/access`,
      {
        headers: { "X-CSRF-Token": csrf },
        data: { enabled: true, exploration_ids: explorationIds },
      },
    );
    expect(reset.ok()).toBe(true);
    const baseline: DiscoveryChildAccess = await reset.json();
    for (const id of explorationIds)
      expect(
        baseline.explorations.find((entry) => entry.id === id)?.enabled,
      ).toBe(true);
    const physics = baseline.explorations.filter(
      (entry) => entry.subject === "Physics",
    );
    const physicsCount = physics.length;
    const otherChildren = await Promise.all(
      children
        .filter((child) => child.id !== childId)
        .map((child) => readAccess(page, child.id)),
    );
    await page.goto("/chore/discovery-lab");
    await expect(
      page.getByRole("heading", { name: /^Discovery Lab$/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Filters (0)", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "Tag", exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "Filters (0)", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: "Grade band", exact: true })
      .selectOption({ index: 1 });
    await expect(
      page.getByRole("button", { name: "Filters (1)", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Filters (1)", exact: true })
      .click();
    await expect(page.locator(".discovery-active-filters")).toBeVisible();
    await page
      .getByRole("button", { name: "Clear filters", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Filters (0)", exact: true }),
    ).toBeVisible();
    await checkLayout(page);
    const evidence = path.join(
      process.env.PLAYWRIGHT_SMOKE_DIR!,
      "discovery-evidence",
    );
    mkdirSync(evidence, { recursive: true, mode: 0o700 });
    await page.screenshot({
      path: path.join(evidence, `${viewport.name}-catalog.png`),
      fullPage: true,
    });
    for (const id of explorationIds) {
      await page.goto(`/chore/discovery-lab/${id}`);
      await expect(page.getByRole("img").first()).toBeVisible();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const controlLabels: Record<string, string> = {
        "solar-system": "Model time",
        gravity: "Drop timeline",
        "river-sculptor": "Catchment slope",
      };
      const scene = page.getByRole("img").first();
      await page.waitForLoadState("networkidle");
      // Capture the composed pixels: WebGL renderers may discard their drawing
      // buffer between frames, so canvas.toDataURL can be blank despite a valid scene.
      const drawing = async () =>
        createHash("sha256")
          .update(await scene.screenshot({ animations: "disabled" }))
          .digest("hex");
      const priorDrawing = await drawing();
      // Guided lessons require a prediction before changing the apparatus.
      const guided: Record<string, string[]> = {
        "reflection-refraction": ["No transmitted ray", "Compare 40° and 43°"],
        "moon-phases": [
          "50%",
          "Observe first quarter",
          "Same fraction, opposite sides",
          "Compare opposite quarters",
        ],
        photosynthesis: [
          "Activity stays at zero",
          "Compare light at zero water",
        ],
        "sound-playground": [
          "Half as many cycles per second",
          "Compare string lengths",
          "Show 120 cm evidence",
        ],
        "bridge-builder": [
          "Left support carries more",
          "Compare load positions",
          "Moment and deflection both double",
          "Compare point loads",
          "Show 16 kN evidence",
        ],
        "circuit-city": [
          "All off in series; houses 1 and 3 on in parallel",
          "Compare series and parallel",
          "Current doubles; power and energy quadruple",
          "Compare 6 V and 12 V",
          "Toggle House 2",
        ],
        "fraction-feast": [
          "The same amount",
          "Compare 1/2 with 2/4",
          "More than one whole",
          "Combine 2/3 and 3/4",
        ],
        "pattern-palace": [
          "Reflection",
          "Compare the two transformations",
          "72° overlap",
          "Compare 3 and 4 pentagons",
        ],
        "caravan-crossroads": [
          "More travel days",
          "Compare wet and dry river plans",
          "Oasis Trail",
          "Compare mountain and oasis plans",
        ],
        "pollinator-express": [
          "Gold trial flower",
          "Compare the two second flowers",
          "Show Violet trial evidence",
        ],
        "chance-carnival": ["Counts can differ", "Run 12 trials"],
        "machine-workshop": [
          "Less force, more rope",
          "Set baseline",
          "Use two sections",
        ],
        "heat-house": [
          "Window power stays the same",
          "Set baseline",
          "Add 10 cm insulation",
        ],
        "pressure-tank": [
          "Pressure doubles",
          "Set baseline",
          "Raise surface to 2 m",
        ],
        "moving-plates": [
          "Different structures",
          "Set baseline",
          "Compare convergent boundary",
        ],
        "cloud-rain-lab": [
          "Cloud only after more lift",
          "Set baseline",
          "Lift parcel to 1,600 m",
        ],
        "magnetic-fields": [
          "Interaction stays the same",
          "Set baseline",
          "Reverse right magnet",
        ],
      };
      if (guided[id]) {
        for (const name of guided[id])
          await page.getByRole("button", { name, exact: true }).click();
        // The guided lift ends at the default 1,600 m. Compare it to the surface.
        if (id === "cloud-rain-lab")
          await page
            .getByRole("slider", { name: "Parcel lift", exact: true })
            .press("Home");
      } else if (id === "cell-explorer") {
        await page
          .getByRole("button", { name: "Transfer one step", exact: true })
          .click();
      } else if (id === "adaptation-island") {
        await page
          .getByRole("button", { name: "Next generation", exact: true })
          .click();
      } else if (id === "shape-slicer") {
        await page
          .getByRole("button", { name: "Diagonal cube cut", exact: true })
          .click();
      } else if (id === "food-web-rescue") {
        await page
          .getByRole("button", {
            name: "Zooplankton rises and algae falls",
            exact: true,
          })
          .click();
        await page
          .getByRole("button", {
            name: "Compare fish present and absent",
            exact: true,
          })
          .click();
        await page
          .getByRole("button", {
            name: "Fish and oxygen both finish lower",
            exact: true,
          })
          .click();
        await page
          .getByRole("button", {
            name: "Compare low and high nutrients",
            exact: true,
          })
          .click();
        await page
          .getByRole("button", { name: "Advance one week", exact: true })
          .click();
      } else {
        if (id === "river-sculptor") {
          await page
            .getByRole("button", {
              name: "Runoff and soil export both decrease",
              exact: true,
            })
            .click();
          await page
            .getByRole("button", {
              name: "Compare vegetation cover",
              exact: true,
            })
            .click();
          await page
            .getByRole("button", {
              name: "Only soil moved increases",
              exact: true,
            })
            .click();
          await page
            .getByRole("button", {
              name: "Compare catchment slopes",
              exact: true,
            })
            .click();
        }
        const label = controlLabels[id];
        const range = label
          ? page.getByRole("slider", { name: label, exact: true })
          : page.locator('input[type="range"]').first();
        await range.focus();
        for (let step = 0; step < 5; step++)
          await page.keyboard.press("ArrowRight");
      }
      await expect
        .poll(drawing, {
          message: `Scene should change after interacting with ${id}`,
        })
        .not.toBe(priorDrawing);
      if (id === "moon-phases") {
        await page
          .getByRole("button", { name: "Quarter", exact: true })
          .click();
        await expect(page.locator(".moon-readout")).toContainText("50%");
      }
      await checkLayout(page);
      await page.screenshot({
        path: path.join(evidence, `${viewport.name}-${id}.png`),
        fullPage: true,
      });
    }
    await page.goto("/chore/discovery-lab/manage");
    await expect(
      page.getByRole("button", { name: "Child access", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Upload package ZIP")).toHaveCount(0);
    const childPicker = page.getByRole("combobox", {
      name: "Choose a child",
      exact: true,
    });
    await childPicker.selectOption(String(childId));
    await expect(childPicker).toHaveValue(String(childId));
    const switches = page.getByRole("checkbox");
    await expect(switches).toHaveCount(baseline.explorations.length);
    await page
      .getByRole("combobox", { name: "Subject", exact: true })
      .selectOption("Physics");
    await expect(switches).toHaveCount(physicsCount);
    let expectedAccess = baseline;
    for (const enabled of [false, true]) {
      const saved = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/discovery/children/${childId}/access`) &&
          response.request().method() === "PUT",
      );
      await page
        .getByRole("button", {
          name: `Turn ${enabled ? "on" : "off"} ${physicsCount} matching explorations`,
          exact: true,
        })
        .click();
      const response = await saved;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toEqual({
        enabled,
        exploration_ids: physics.map((entry) => entry.id),
        ...(enabled && physics.some((entry) => entry.package)
          ? {
              package_versions: Object.fromEntries(
                physics
                  .filter((entry) => entry.package)
                  .map((entry) => [entry.id, entry.package!.version]),
              ),
            }
          : {}),
      });
      await expect(page.getByRole("status")).toHaveText(
        `Updated ${physicsCount} explorations for ${fixture.child_name}.`,
      );
      await expect(
        page.getByRole("checkbox", { checked: enabled }),
      ).toHaveCount(physicsCount);
      expectedAccess = {
        ...baseline,
        explorations: baseline.explorations.map((entry) =>
          entry.subject === "Physics"
            ? { ...entry, enabled, override: enabled }
            : entry,
        ),
      };
      expect(await readAccess(page, childId)).toEqual(expectedAccess);
    }
    await page
      .getByRole("button", { name: "Clear filters", exact: true })
      .click();
    await expect(switches).toHaveCount(baseline.explorations.length);
    const disabled = baseline.explorations.find(
      (entry) => entry.id === explorationIds[0],
    )!;
    // Uploaded alternatives may share a title; target the original lesson row.
    const originalSwitch = page
      .locator(".discovery-access-list > li")
      .filter({
        has: page.getByRole("heading", { name: disabled.title, exact: true }),
      })
      .filter({ hasNot: page.getByText(/^Package version /) })
      .getByRole("checkbox");
    await expect(originalSwitch).toBeChecked();
    await originalSwitch.click();
    await expect(originalSwitch).not.toBeChecked();
    await expect(page.getByRole("status")).toHaveText(
      `Updated 1 exploration for ${fixture.child_name}.`,
    );
    await page.screenshot({
      path: path.join(evidence, `${viewport.name}-parent-controls.png`),
      fullPage: true,
    });
    expect(await readAccess(page, childId)).toEqual({
      ...expectedAccess,
      explorations: expectedAccess.explorations.map((entry) =>
        entry.id === disabled.id
          ? { ...entry, enabled: false, override: false }
          : entry,
      ),
    });
    for (const other of otherChildren)
      expect(await readAccess(page, other.child_id)).toEqual(other);
    await signIn(page, true);
    await page.goto("/chore/discovery-lab");
    await expect(
      page.getByRole("heading", { name: /^Discovery Lab$/ }),
    ).toBeVisible();
    expect(await page.locator(`a[href$="/${disabled.id}"]`).count()).toBe(0);
    await page.goto(`/chore/discovery-lab/${disabled.id}`);
    await expect(page.getByRole("alert")).toContainText("not enabled");
    expect(
      (
        await page.request.get(
          `/chore-api/discovery/explorations/${disabled.id}`,
        )
      ).status(),
    ).toBe(403);
    expect(errors).toEqual([]);
  });
}
