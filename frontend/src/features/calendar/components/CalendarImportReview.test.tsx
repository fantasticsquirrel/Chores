import type { CalendarIcsImportPreview } from "@family-manager/family-api";
import {
  changeCalendarImportReview,
  initialCalendarImportReview,
} from "@family-manager/family-api/models/calendar-import-review";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";

import { CalendarImportReview } from "./CalendarImportReview";

function item(index: number): CalendarIcsImportPreview["items"][number] {
  return {
    id: `item-${index}`,
    title: `Plan ${index}`,
    source_tzid: index === 0 ? "Custom/Only" : null,
    time: {
      all_day: false,
      start: `2026-12-${String(index + 1).padStart(2, "0")}T09:00`,
      end: `2026-12-${String(index + 1).padStart(2, "0")}T10:00`,
      timezone: "UTC",
    },
    recurrence:
      index === 1
        ? {
            frequency: "weekly",
            interval: 1,
            weekdays: ["MO"],
            month_days: [],
            months: [],
            end: { kind: "never" },
            nonexistent_time: "skip",
            ambiguous_time: "earlier",
            short_month: "skip",
            leap_day: "leap_years_only",
            excluded_dates: [],
            additional_dates: [],
          }
        : null,
    exception_count: index === 1 ? 2 : 0,
    duplicate: index === 1,
    conflict_count: index === 1 ? 3 : 0,
    warnings: index === 1 ? ["One unsupported alarm was ignored."] : [],
    action: index === 1 ? "review_update" : "create",
  };
}

const preview: CalendarIcsImportPreview = {
  id: "preview",
  expires_at: "2026-12-18T23:00:00Z",
  timezone_choices_required: [
    { source_tzid: "Custom/Only", candidates: ["Europe/Berlin"] },
  ],
  items: Array.from({ length: 11 }, (_, index) => item(index)),
  skipped: [{ component_index: 20, reason: "Unsupported invitation" }],
};

function Harness() {
  const [review, setReview] = useState(initialCalendarImportReview(preview));
  const [zones, setZones] = useState<Record<string, string>>({});
  return (
    <CalendarImportReview
      preview={preview}
      review={review}
      timezoneChoices={zones}
      busy={false}
      canPublish
      onReviewChange={(id, change) =>
        setReview((current) =>
          changeCalendarImportReview(preview, current, id, change),
        )
      }
      onTimezoneChoice={(source, zone) =>
        setZones((current) => ({ ...current, [source]: zone }))
      }
      onCommit={vi.fn()}
    />
  );
}

describe("CalendarImportReview", () => {
  it("pages every item and requires an explicit one-option source-zone choice", () => {
    render(<Harness />);
    expect(screen.getByText("Plan 0")).toBeVisible();
    expect(
      screen.getByText(/2026-12-01 09:00 to 2026-12-01 10:00 · UTC/),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Import reviewed items" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Europe/Berlin" }));
    expect(
      screen.getByRole("button", { name: "Import reviewed items" }),
    ).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Plan 10")).toBeVisible();
    expect(screen.getByText("Page 2 of 2")).toBeVisible();
  });

  it("defaults an updateable duplicate to skip and exposes deliberate update/publication choices", () => {
    render(<Harness />);
    expect(
      screen.getByText((_, element) =>
        element?.tagName === "P" &&
        (element.textContent?.includes(
          "11 importable · 1 duplicate · 3 conflicts · 1 skipped",
        ) ?? false),
      ),
    ).toBeVisible();
    const duplicate = screen.getByRole("heading", { name: "Plan 1" }).closest("article")!;
    const skip = within(duplicate).getByRole("radio", { name: "Skip" });
    expect(skip).toBeChecked();
    fireEvent.click(within(duplicate).getByRole("radio", { name: "Confirm this reviewed update" }));
    expect(within(duplicate).getByRole("radio", { name: "Confirm this reviewed update" })).toBeChecked();
    expect(screen.queryByLabelText(/Publish Plan 1/)).toBeNull();
    const first = screen.getByRole("heading", { name: "Plan 0" }).closest("article")!;
    const publish = within(first).getByRole("checkbox", {
      name: "Publish this new plan to the family",
    });
    fireEvent.click(publish);
    expect(publish).toBeChecked();
    expect(
      screen.getByText("One unsupported alarm was ignored."),
    ).toBeVisible();
    expect(screen.getByText(/2 exceptions · 3 conflicts/)).toBeVisible();
  });
});
