import type { CalendarIcsImportPreview } from "@family-manager/family-api/models/calendar";
import {
  CALENDAR_IMPORT_PAGE_SIZE,
  calendarImportAllowedActions,
  calendarImportSummary,
  calendarImportTimeLabel,
  changeCalendarImportReview,
  type CalendarImportReview,
  type CalendarImportSelectionResult,
  type CalendarImportTimezoneChoices,
} from "@family-manager/family-api/models/calendar-import-review";
import type { Dispatch, SetStateAction } from "react";
import { Switch, Text, View } from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { InlineNotice } from "../../../components/InlineNotice";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { calendarStyles } from "../styles";
import { CalendarImportChoice as Choice } from "./CalendarImportChoice";

export function CalendarImportReviewPanel({
  busy,
  canPublish,
  onCommit,
  page,
  preview,
  review,
  setPage,
  setReview,
  setSkippedPage,
  setTimezoneChoices,
  skippedPage,
  timezoneChoices,
  validation,
}: {
  busy: boolean;
  canPublish: boolean;
  onCommit: () => void;
  page: number;
  preview: CalendarIcsImportPreview;
  review: CalendarImportReview;
  setPage: Dispatch<SetStateAction<number>>;
  setReview: Dispatch<SetStateAction<CalendarImportReview>>;
  setSkippedPage: Dispatch<SetStateAction<number>>;
  setTimezoneChoices: Dispatch<SetStateAction<CalendarImportTimezoneChoices>>;
  skippedPage: number;
  timezoneChoices: CalendarImportTimezoneChoices;
  validation: CalendarImportSelectionResult;
}) {
  const summary = calendarImportSummary(preview);
  const visible = preview.items.slice(
    page * CALENDAR_IMPORT_PAGE_SIZE,
    (page + 1) * CALENDAR_IMPORT_PAGE_SIZE,
  );
  const skipped = preview.skipped.slice(
    skippedPage * CALENDAR_IMPORT_PAGE_SIZE,
    (skippedPage + 1) * CALENDAR_IMPORT_PAGE_SIZE,
  );
  return (
    <View>
      <Text style={calendarStyles.sectionTitle}>
        {summary.importable} importable · {summary.duplicates} duplicates ·{" "}
        {summary.conflicts} conflicts · {summary.skipped} skipped
      </Text>
      <Text style={shellStyles.mutedText}>
        Expires {new Date(preview.expires_at).toLocaleString()}. New plans stay
        private unless published one by one.
      </Text>
      {visible.map((item) => {
        const selected = review[item.id];
        const requirement = item.source_tzid
          ? preview.timezone_choices_required.find(
              (choice) => choice.source_tzid === item.source_tzid,
            )
          : undefined;
        return (
          <View key={item.id} style={calendarStyles.requestCard}>
            <Text style={formStyles.rowTitle}>{item.title}</Text>
            <Text style={formStyles.rowMeta}>
              {calendarImportTimeLabel(item)}
            </Text>
            <Text style={formStyles.rowMeta}>
              {item.recurrence ? "Repeating" : "One-time"} ·{" "}
              {item.exception_count} exceptions · {item.conflict_count} conflicts
            </Text>
            {item.warnings.map((warning, index) => (
              <Text key={`${warning}:${index}`} style={shellStyles.mutedText}>
                {warning}
              </Text>
            ))}
            <View
              accessibilityRole="radiogroup"
              style={calendarStyles.toolbarRow}
            >
              {calendarImportAllowedActions(item).map((action) => (
                <Choice
                  key={action}
                  label={
                    action === "create"
                      ? "Create private"
                      : action === "review_update"
                        ? "Confirm reviewed update"
                        : "Skip"
                  }
                  selected={selected?.action === action}
                  onPress={() =>
                    setReview((current) =>
                      changeCalendarImportReview(
                        preview,
                        current,
                        item.id,
                        { action },
                      ),
                    )
                  }
                />
              ))}
            </View>
            {item.duplicate && calendarImportAllowedActions(item).length === 1 ? (
              <Text style={shellStyles.mutedText}>
                This duplicate cannot be safely updated and stays skipped.
              </Text>
            ) : null}
            {item.source_tzid && selected?.action !== "skip" ? (
              requirement && requirement.candidates.length ? (
                <View>
                  <Text style={formStyles.rowTitle}>
                    Time zone for {item.source_tzid}
                  </Text>
                  <View
                    accessibilityRole="radiogroup"
                    style={calendarStyles.toolbarRow}
                  >
                    {requirement.candidates.map((candidate) => (
                      <Choice
                        key={candidate}
                        label={candidate}
                        selected={timezoneChoices[item.source_tzid!] === candidate}
                        onPress={() =>
                          setTimezoneChoices((current) => ({
                            ...current,
                            [item.source_tzid!]: candidate,
                          }))
                        }
                      />
                    ))}
                  </View>
                </View>
              ) : (
                <InlineNotice
                  tone="error"
                  message={`No time-zone choice is available for ${item.source_tzid}. Skip this item or request a new preview.`}
                />
              )
            ) : null}
            {canPublish && selected?.action === "create" ? (
              <View style={formStyles.selectableRow}>
                <Text style={formStyles.rowTitle}>
                  Publish this new plan to the family
                </Text>
                <Switch
                  accessibilityLabel={`Publish ${item.title} to family`}
                  value={selected.publish}
                  onValueChange={(publish) =>
                    setReview((current) =>
                      changeCalendarImportReview(
                        preview,
                        current,
                        item.id,
                        { publish },
                      ),
                    )
                  }
                />
              </View>
            ) : null}
          </View>
        );
      })}
      {preview.items.length > CALENDAR_IMPORT_PAGE_SIZE ? (
        <View style={formStyles.inlineButtons}>
          <ActionButton
            compact
            disabled={page === 0}
            label="Previous import items"
            onPress={() => setPage((value) => value - 1)}
            variant="secondary"
          />
          <Text accessibilityLiveRegion="polite">
            Page {page + 1} of{" "}
            {Math.ceil(preview.items.length / CALENDAR_IMPORT_PAGE_SIZE)}
          </Text>
          <ActionButton
            compact
            disabled={(page + 1) * CALENDAR_IMPORT_PAGE_SIZE >= preview.items.length}
            label="Next import items"
            onPress={() => setPage((value) => value + 1)}
            variant="secondary"
          />
        </View>
      ) : null}
      {skipped.map((item) => (
        <Text
          key={`${item.component_index}:${item.reason}`}
          style={shellStyles.mutedText}
        >
          Skipped item {item.component_index + 1}: {item.reason}
        </Text>
      ))}
      {preview.skipped.length > CALENDAR_IMPORT_PAGE_SIZE ? (
        <View style={formStyles.inlineButtons}>
          <ActionButton
            compact
            disabled={skippedPage === 0}
            label="Previous skipped items"
            onPress={() => setSkippedPage((value) => value - 1)}
            variant="secondary"
          />
          <Text accessibilityLiveRegion="polite">
            Skipped page {skippedPage + 1} of{" "}
            {Math.ceil(preview.skipped.length / CALENDAR_IMPORT_PAGE_SIZE)}
          </Text>
          <ActionButton
            compact
            disabled={
              (skippedPage + 1) * CALENDAR_IMPORT_PAGE_SIZE >=
              preview.skipped.length
            }
            label="Next skipped items"
            onPress={() => setSkippedPage((value) => value + 1)}
            variant="secondary"
          />
        </View>
      ) : null}
      {!validation.ok ? (
        <InlineNotice tone="error" message={validation.message} />
      ) : null}
      <ActionButton
        disabled={busy || !validation.ok}
        label="Import reviewed items"
        onPress={onCommit}
        requiresManage
      />
    </View>
  );
}
