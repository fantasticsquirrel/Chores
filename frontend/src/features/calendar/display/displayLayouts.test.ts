import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const styles = readFileSync(
  resolve(process.cwd(), "src/features/calendar/display/displayLayouts.css"),
  "utf8",
);
const baseStyles = readFileSync(
  resolve(process.cwd(), "src/features/calendar/display/display.css"),
  "utf8",
);

describe("wall display responsive styles", () => {
  it("does not silently hide rendered Week events at short heights", () => {
    expect(styles).not.toMatch(
      /display-event:nth-of-type[^{]*\{[^}]*display:\s*none/s,
    );
  });

  it("scales Week and Month type from the configured display font scale", () => {
    expect(baseStyles).toMatch(
      /calendar-display--extra_large[^{]*\{[^}]*--display-font-scale:\s*1\.32/s,
    );
    expect(styles).toMatch(
      /display-week h2[^{]*\{[^}]*var\(--display-font-scale\)/s,
    );
    expect(styles).toMatch(
      /display-month b[^{]*\{[^}]*var\(--display-font-scale\)/s,
    );
    expect(styles).toMatch(
      /display-month__event[^{]*\{[^}]*var\(--display-font-scale\)/s,
    );
  });
});
