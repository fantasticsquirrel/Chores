import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const frontendRoot = existsSync(resolve(process.cwd(), "src/features/calendar"))
  ? process.cwd()
  : resolve(process.cwd(), "frontend");
const featureRoot = resolve(frontendRoot, "src/features/calendar");

function hasDeclaration(styles: string, property: string, value: RegExp) {
  return new RegExp(
    `${property}\\s*:\\s*${value.source}\\s*;`,
    value.flags,
  ).test(styles);
}

describe("calendar theme colors", () => {
  it("derives the calendar palette and default event color from app theme tokens", () => {
    const styles = readFileSync(resolve(featureRoot, "calendar.css"), "utf8");
    const boardItems = readFileSync(
      resolve(featureRoot, "components/CalendarBoardItems.tsx"),
      "utf8",
    );

    expect(hasDeclaration(styles, "--cal-ink", /var\(--text-main\)/)).toBe(
      true,
    );
    expect(hasDeclaration(styles, "--cal-forest", /var\(--nav-bg\)/)).toBe(
      true,
    );
    expect(
      hasDeclaration(styles, "--cal-paper", /var\(--surface-solid\)/),
    ).toBe(true);
    expect(hasDeclaration(styles, "--cal-ivory", /var\(--page-bg\)/)).toBe(
      true,
    );
    expect(
      hasDeclaration(styles, "--cal-line", /var\(--surface-border\)/),
    ).toBe(true);
    expect(hasDeclaration(styles, "--cal-muted", /var\(--text-muted\)/)).toBe(
      true,
    );
    expect(hasDeclaration(styles, "--cal-coral", /var\(--accent-cyan\)/)).toBe(
      true,
    );
    expect(hasDeclaration(styles, "--cal-sage", /var\(--surface-soft\)/)).toBe(
      true,
    );
    expect(boardItems).toMatch(
      /["']--calendar-event-color["']\s*:\s*occurrence\.color\s*\?\?\s*["']var\(--accent-cyan\)["']/,
    );
  });
});
