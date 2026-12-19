import {
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const tokenImport = '@import "./styles/tokens.css";';
const appStyles = readFileSync("src/app.css", "utf8");
if (!appStyles.includes(tokenImport)) {
  throw new Error("app.css no longer has the expected tokens.css import.");
}

const productionStyles = [
  appStyles.replace(tokenImport, readFileSync("src/styles/tokens.css", "utf8")),
  readFileSync("src/overhaul.css", "utf8"),
  readFileSync("src/ui/ui.css", "utf8"),
  readFileSync("src/features/recipes/recipes-browse.css", "utf8"),
  readFileSync("src/features/calendar/calendar.css", "utf8"),
  readFileSync("src/features/calendar/calendar-board.css", "utf8"),
  readFileSync("src/features/calendar/calendar-print.css", "utf8"),
];

const recipeScreenTitle = "Screen-only saffron noodles";
const recipePrintTitle = "Printable saffron noodles unique copy";
const privateAccount = "private-calendar-owner@example.test";
const privateBackgroundMarker = "PRIVATE BACKGROUND ACCOUNT MARKER";
const scheduleTitle = (number: number): string =>
  `Schedule row ${String(number).padStart(2, "0")}`;

function privateCaptureDirectory(): string | null {
  const configured = process.env.PLAYWRIGHT_CALENDAR_CAPTURE_DIR;
  if (configured === undefined) return null;
  if (!path.isAbsolute(configured)) {
    throw new Error(
      "PLAYWRIGHT_CALENDAR_CAPTURE_DIR must be an absolute private path.",
    );
  }

  const entry = lstatSync(configured);
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw new Error(
      "PLAYWRIGHT_CALENDAR_CAPTURE_DIR must be an existing real directory.",
    );
  }
  const resolved = realpathSync(configured);
  if (resolved !== path.resolve(configured)) {
    throw new Error(
      "PLAYWRIGHT_CALENDAR_CAPTURE_DIR must not traverse symbolic links.",
    );
  }

  const details = statSync(resolved);
  const currentUser = process.getuid?.();
  if (currentUser === undefined || details.uid !== currentUser) {
    throw new Error(
      "PLAYWRIGHT_CALENDAR_CAPTURE_DIR must be owned by the current user.",
    );
  }
  if ((details.mode & 0o777) !== 0o700) {
    throw new Error("PLAYWRIGHT_CALENDAR_CAPTURE_DIR must have mode 0700.");
  }
  return resolved;
}

async function createPdf(
  page: Page,
  captureDirectory: string | null,
  filename: "recipe-before.pdf" | "calendar-multipage.pdf" | "recipe-after.pdf",
): Promise<void> {
  const pdf = await page.pdf({
    displayHeaderFooter: false,
    preferCSSPageSize: true,
  });
  expect(pdf.byteLength).toBeGreaterThan(1_000);
  expect(pdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  if (captureDirectory !== null) {
    writeFileSync(path.join(captureDirectory, filename), pdf, {
      flag: "wx",
      mode: 0o600,
    });
  }
}

function calendarDayMarkup(
  start: number,
  end: number,
  continued: boolean,
): string {
  const rows = Array.from({ length: end - start + 1 }, (_, index) => {
    const number = start + index;
    return `<article><time>10:${String(number).padStart(2, "0")}</time><strong>${scheduleTitle(number)}</strong></article>`;
  }).join("");
  return `
    <section class="calendar-print-copy__day${continued ? " is-continued" : ""}">
      <h2>Friday, 18 December${continued ? " (continued)" : ""}</h2>
      ${rows}
    </section>
  `;
}

test("Calendar preview print media stays isolated from recipe printing", async ({
  page,
}) => {
  const requestedUrls: string[] = [];
  page.on("request", (request) => requestedUrls.push(request.url()));
  const captureDirectory = privateCaptureDirectory();

  await page.setContent(`
    <div id="root">
      <div class="app-shell">
        <div class="background-orb orb-one" data-private-marker>
          ${privateBackgroundMarker}
        </div>
        <header class="glass-card app-brand-bar">
          <h2>Family Manager account header</h2>
          <div class="app-brand-session"><span>${privateAccount}</span></div>
        </header>
        <div class="workspace-layout workspace-layout--authenticated">
          <aside class="glass-card workspace-sidebar">
            <p>Sibling account controls</p>
            <button type="button">Private sibling account control</button>
          </aside>
          <main class="workspace-main">
            <div class="content-grid">
              <section class="glass-card lift-tilt recipe-detail-card">
                <a href="#recipes">Back to Recipes</a>
                <h1>${recipeScreenTitle}</h1>
                <div class="recipe-cooking-actions">
                  <span>Servings: 4 - 1x</span>
                  <button type="button">Start Cooking</button>
                  <button type="button">Export PDF</button>
                </div>
                <section class="recipe-instructions">
                  <h2>On-screen recipe instructions</h2>
                  <p>Boil, season, and serve this private screen copy.</p>
                </section>
                <article
                  class="recipe-pdf-sheet"
                  aria-label="${recipePrintTitle} PDF export"
                  aria-hidden="true"
                >
                  <header>
                    <p class="recipe-pdf-kicker">Family Manager Recipe</p>
                    <h1>${recipePrintTitle}</h1>
                    <p class="recipe-pdf-meta">Serves 4 - Scale 1x</p>
                  </header>
                  <section class="recipe-pdf-grid">
                    <div><h2>Ingredients</h2><ul><li>Unique printable saffron</li></ul></div>
                    <div><h2>Steps</h2><ol><li>Unique printable recipe final step</li></ol></div>
                  </section>
                </article>
              </section>
            </div>
          </main>
        </div>
      </div>
    </div>
  `);
  for (const content of productionStyles) await page.addStyleTag({ content });

  const recipeSheet = page.locator(".recipe-pdf-sheet");
  const screenRecipeHeading = page.locator(".recipe-detail-card > h1");
  const privateMarker = page.locator("[data-private-marker]");
  const accountHeader = page.getByText("Family Manager account header");
  const siblingControls = page.getByText("Sibling account controls");

  await page.emulateMedia({ media: "screen" });
  await expect(accountHeader).toBeVisible();
  await expect(siblingControls).toBeVisible();
  await expect(screenRecipeHeading).toBeVisible();
  await expect(page.getByRole("button", { name: "Export PDF" })).toBeVisible();
  await expect(recipeSheet).toBeHidden();
  await expect(privateMarker).toBeHidden();

  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeVisible();
  await expect(accountHeader).toBeHidden();
  await expect(siblingControls).toBeHidden();
  await expect(screenRecipeHeading).toBeHidden();
  await expect(page.getByRole("button", { name: "Export PDF" })).toBeHidden();
  await expect(page.getByText(privateAccount)).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Private sibling account control" }),
  ).toBeHidden();
  await expect(privateMarker).toBeHidden();
  await expect(recipeSheet).toBeVisible();
  await expect(recipeSheet.getByText(recipePrintTitle)).toBeVisible();
  await expect(
    recipeSheet.getByText("Unique printable recipe final step"),
  ).toBeVisible();
  await createPdf(page, captureDirectory, "recipe-before.pdf");

  await page.emulateMedia({ media: "screen" });
  await page.evaluate(
    ({ dayMarkup, heading }) => {
      const host = document.createElement("div");
      host.className = "calendar-print-preview-host";
      host.innerHTML = `
        <div class="calendar-overlay">
          <section class="calendar-dialog calendar-dialog--print-preview" role="dialog" aria-modal="true" aria-label="Print preview">
            <header class="calendar-dialog__head">
              <div><p class="calendar-eyebrow">Review exactly what will leave the app</p><h2>Print preview</h2></div>
              <button type="button" aria-label="Close Print preview">x</button>
            </header>
            <p role="alert" class="calendar-callout calendar-callout--error">Private failure detail</p>
            <section class="calendar-print-copy" aria-label="Printable schedule">
              <h1>${heading}</h1>
              <p class="calendar-print-copy__meta">18 December - Europe/Berlin</p>
              <p class="calendar-print-copy__meta">Time zone: Europe/Berlin</p>
              <p class="calendar-print-copy__meta">People: Synthetic Person</p>
              ${dayMarkup}
            </section>
            <footer class="calendar-dialog__actions calendar-print-preview__actions">
              <button type="button">Print / Save schedule</button>
              <button type="button">Cancel print preview</button>
            </footer>
          </section>
        </div>
      `;
      document.body.append(host);
    },
    {
      dayMarkup: [
        calendarDayMarkup(1, 12, false),
        calendarDayMarkup(13, 24, true),
        calendarDayMarkup(25, 25, true),
      ].join(""),
      heading: "Synthetic family calendar print copy",
    },
  );

  const schedule = page.getByLabel("Printable schedule");
  await expect(screenRecipeHeading).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Print preview" }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveText("Private failure detail");
  await expect(
    page.getByRole("button", { name: "Print / Save schedule" }),
  ).toBeVisible();
  await expect(schedule).toBeVisible();
  await expect(schedule.getByText(scheduleTitle(25))).toBeVisible();

  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeHidden();
  await expect(accountHeader).toBeHidden();
  await expect(siblingControls).toBeHidden();
  await expect(screenRecipeHeading).toBeHidden();
  await expect(recipeSheet).toBeHidden();
  await expect(page.getByText(privateAccount)).toBeHidden();
  await expect(privateMarker).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Print preview" }),
  ).toBeHidden();
  await expect(page.getByRole("alert")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Print / Save schedule" }),
  ).toBeHidden();
  await expect(schedule).toBeVisible();
  await expect(schedule.locator(".calendar-print-copy__day")).toHaveCount(3);
  await expect(schedule.locator("article")).toHaveCount(25);
  for (const row of [1, 12, 13, 24, 25]) {
    await expect(schedule.getByText(scheduleTitle(row))).toBeVisible();
  }
  await expect(
    schedule.getByRole("heading", { name: "Friday, 18 December", exact: true }),
  ).toBeVisible();
  await expect(
    schedule.getByRole("heading", {
      name: "Friday, 18 December (continued)",
      exact: true,
    }),
  ).toHaveCount(2);
  await createPdf(page, captureDirectory, "calendar-multipage.pdf");

  await page
    .locator(".calendar-print-preview-host")
    .evaluate((host) => host.remove());

  await page.emulateMedia({ media: "screen" });
  await expect(page.locator(".calendar-print-preview-host")).toHaveCount(0);
  await expect(accountHeader).toBeVisible();
  await expect(siblingControls).toBeVisible();
  await expect(screenRecipeHeading).toBeVisible();
  await expect(page.getByRole("button", { name: "Export PDF" })).toBeVisible();
  await expect(recipeSheet).toBeHidden();
  await expect(privateMarker).toBeHidden();

  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#root")).toBeVisible();
  await expect(accountHeader).toBeHidden();
  await expect(siblingControls).toBeHidden();
  await expect(screenRecipeHeading).toBeHidden();
  await expect(page.getByText(privateAccount)).toBeHidden();
  await expect(privateMarker).toBeHidden();
  await expect(recipeSheet).toBeVisible();
  await expect(recipeSheet.getByText(recipePrintTitle)).toBeVisible();
  await expect(
    recipeSheet.getByText("Unique printable recipe final step"),
  ).toBeVisible();
  await createPdf(page, captureDirectory, "recipe-after.pdf");

  expect(requestedUrls).toEqual([]);
});
