import type { CalendarIcsImportPreview } from "@family-manager/family-api";
import {
  CALENDAR_IMPORT_PAGE_SIZE,
  calendarImportAllowedActions,
  calendarImportSelections,
  calendarImportSummary,
  calendarImportTimeLabel,
  type CalendarImportReview as ImportReview,
  type CalendarImportReviewItem,
  type CalendarImportTimezoneChoices,
} from "@family-manager/family-api/models/calendar-import-review";
import { useEffect, useMemo, useState, type ReactElement } from "react";

type Props = {
  preview: CalendarIcsImportPreview;
  review: ImportReview;
  timezoneChoices: CalendarImportTimezoneChoices;
  busy: boolean;
  canPublish: boolean;
  onReviewChange: (
    itemId: string,
    change: Partial<CalendarImportReviewItem>,
  ) => void;
  onTimezoneChoice: (sourceTzid: string, timezone: string) => void;
  onCommit: () => void;
};

function PageControls({
  label,
  page,
  count,
  onPage,
}: {
  label: string;
  page: number;
  count: number;
  onPage: (page: number) => void;
}): ReactElement | null {
  const pages = Math.ceil(count / CALENDAR_IMPORT_PAGE_SIZE);
  if (pages <= 1) return null;
  return (
    <nav className="calendar-inline-actions" aria-label={`${label} pages`}>
      <button
        type="button"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </button>
      <span aria-live="polite">
        Page {page + 1} of {pages}
      </span>
      <button
        type="button"
        disabled={page + 1 >= pages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}

export function CalendarImportReview({
  preview,
  review,
  timezoneChoices,
  busy,
  canPublish,
  onReviewChange,
  onTimezoneChoice,
  onCommit,
}: Props): ReactElement {
  const [itemPage, setItemPage] = useState(0);
  const [skippedPage, setSkippedPage] = useState(0);
  useEffect(() => {
    setItemPage(0);
    setSkippedPage(0);
  }, [preview.id]);
  const summary = useMemo(() => calendarImportSummary(preview), [preview]);
  const validation = calendarImportSelections(preview, review, timezoneChoices);
  const itemStart = itemPage * CALENDAR_IMPORT_PAGE_SIZE;
  const skipStart = skippedPage * CALENDAR_IMPORT_PAGE_SIZE;
  const visibleItems = preview.items.slice(
    itemStart,
    itemStart + CALENDAR_IMPORT_PAGE_SIZE,
  );
  const visibleSkipped = preview.skipped.slice(
    skipStart,
    skipStart + CALENDAR_IMPORT_PAGE_SIZE,
  );

  return (
    <div className="calendar-import-preview">
      <p>
        <strong>{summary.importable}</strong> importable · {summary.duplicates}{" "}
        duplicate
        {summary.duplicates === 1 ? "" : "s"} · {summary.conflicts} conflict
        {summary.conflicts === 1 ? "" : "s"} · {summary.skipped} skipped
      </p>
      <p>
        Preview expires {new Date(preview.expires_at).toLocaleString()}. New
        plans stay private unless you publish them one by one.
      </p>
      <ol start={itemStart + 1}>
        {visibleItems.map((item) => {
          const selection = review[item.id];
          const actions = calendarImportAllowedActions(item);
          const timezoneRequirement = item.source_tzid
            ? preview.timezone_choices_required.find(
                ({ source_tzid }) => source_tzid === item.source_tzid,
              )
            : undefined;
          return (
            <li key={item.id}>
              <article aria-labelledby={`calendar-import-${item.id}`}>
                <h4 id={`calendar-import-${item.id}`}>{item.title}</h4>
                <p>{calendarImportTimeLabel(item)}</p>
                <p>
                  {item.recurrence ? "Repeating plan" : "One-time plan"} ·{" "}
                  {item.exception_count} exception
                  {item.exception_count === 1 ? "" : "s"} ·{" "}
                  {item.conflict_count} conflict
                  {item.conflict_count === 1 ? "" : "s"}
                </p>
                {item.warnings.length > 0 ? (
                  <ul aria-label={`Warnings for ${item.title}`}>
                    {item.warnings.map((warning, index) => (
                      <li key={`${warning}:${index}`}>{warning}</li>
                    ))}
                  </ul>
                ) : null}
                <fieldset>
                  <legend>Import choice</legend>
                  {actions.map((action) => (
                    <label key={action}>
                      <input
                        type="radio"
                        name={`calendar-import-action-${item.id}`}
                        checked={selection?.action === action}
                        onChange={() => onReviewChange(item.id, { action })}
                      />{" "}
                      {action === "create"
                        ? "Create a new private plan"
                        : action === "review_update"
                          ? "Confirm this reviewed update"
                          : "Skip"}
                    </label>
                  ))}
                  {item.duplicate && actions.length === 1 ? (
                    <p role="status">
                      This duplicate cannot be safely updated and will stay
                      skipped.
                    </p>
                  ) : null}
                </fieldset>
                {item.source_tzid && selection?.action !== "skip" ? (
                  timezoneRequirement &&
                  timezoneRequirement.candidates.length > 0 ? (
                    <fieldset>
                      <legend>Time zone for {item.source_tzid}</legend>
                      {timezoneRequirement.candidates.map((candidate) => (
                        <label key={candidate}>
                          <input
                            type="radio"
                            name={`calendar-import-zone-${item.source_tzid}`}
                            checked={
                              timezoneChoices[item.source_tzid!] === candidate
                            }
                            onChange={() =>
                              onTimezoneChoice(item.source_tzid!, candidate)
                            }
                          />{" "}
                          {candidate}
                        </label>
                      ))}
                    </fieldset>
                  ) : (
                    <p role="alert">
                      No time-zone choice is available for {item.source_tzid}.
                      Skip this item or request a new preview.
                    </p>
                  )
                ) : null}
                {canPublish && selection?.action === "create" ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={selection.publish}
                      onChange={(event) =>
                        onReviewChange(item.id, {
                          publish: event.target.checked,
                        })
                      }
                    />{" "}
                    Publish this new plan to the family
                  </label>
                ) : null}
              </article>
            </li>
          );
        })}
      </ol>
      <PageControls
        label="Importable items"
        page={itemPage}
        count={preview.items.length}
        onPage={setItemPage}
      />
      {preview.skipped.length > 0 ? (
        <section aria-labelledby="calendar-import-skipped">
          <h4 id="calendar-import-skipped">Items the file could not import</h4>
          <ul>
            {visibleSkipped.map((item) => (
              <li key={`${item.component_index}:${item.reason}`}>
                Item {item.component_index + 1}: {item.reason}
              </li>
            ))}
          </ul>
          <PageControls
            label="Skipped items"
            page={skippedPage}
            count={preview.skipped.length}
            onPage={setSkippedPage}
          />
        </section>
      ) : null}
      {!validation.ok ? <p role="alert">{validation.message}</p> : null}
      <button
        type="button"
        className="calendar-primary-button"
        onClick={onCommit}
        disabled={busy || !validation.ok}
      >
        Import reviewed items
      </button>
    </div>
  );
}
