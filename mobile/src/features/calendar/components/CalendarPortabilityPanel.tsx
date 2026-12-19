import type {
  CalendarFilter,
  CalendarIcsImportPreview,
  CalendarMember,
  CalendarOccurrence,
  CalendarTimeFormat,
} from "@family-manager/family-api/models/calendar";
import {
  CALENDAR_ICS_MAX_BYTES,
  calendarImportSelectionFingerprint,
  calendarImportSelections,
  initialCalendarImportReview,
  type CalendarImportReview,
  type CalendarImportTimezoneChoices,
} from "@family-manager/family-api/models/calendar-import-review";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useEffect, useRef, useState } from "react";
import { Platform, Text } from "react-native";

import { ApiClientError, apiClient } from "../../../api/client";
import { ActionButton } from "../../../components/ActionButton";
import { InlineNotice } from "../../../components/InlineNotice";
import { SectionCard } from "../../../components/SectionCard";
import { shellStyles } from "../../../styles/shell";
import { formatError } from "../../../utils/format";
import { useCalendarExportConsent } from "../hooks/useCalendarExportConsent";
import { useCalendarPrint } from "../hooks/useCalendarPrint";
import {
  appendNativeCalendarFile,
  confirmCalendarExport,
  removeCalendarCacheFile,
} from "../lib/calendarNativeFiles";
import { shareCalendarDownload } from "../lib/calendarNativeExport";
import { operationId } from "../lib/calendarPresentation";
import { CalendarExportConsentControls } from "./CalendarExportConsentControls";
import { CalendarImportReviewPanel } from "./CalendarImportReviewPanel";
import { CalendarPrintPreview } from "./CalendarPrintPreview";

type Props = {
  accountKey: string;
  actorMemberId: string | null;
  actorRole: "PARENT_ADMIN" | "PARENT" | "CHILD";
  canImport: boolean;
  canExport: boolean;
  canPublish: boolean;
  filter: CalendarFilter;
  members: CalendarMember[];
  occurrences: CalendarOccurrence[];
  printSnapshotReady: boolean;
  range: { start: string; end: string };
  timeFormat: CalendarTimeFormat;
  timezone: string;
  onClose: () => void;
  onImported: () => Promise<void>;
  onAccessRevoked: () => void;
};

export function CalendarPortabilityPanel(props: Props) {
  const [preview, setPreview] = useState<CalendarIcsImportPreview | null>(null);
  const [review, setReview] = useState<CalendarImportReview>({});
  const [timezoneChoices, setTimezoneChoices] =
    useState<CalendarImportTimezoneChoices>({});
  const [page, setPage] = useState(0);
  const [skippedPage, setSkippedPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const activeAccountKey = useRef(props.accountKey);
  activeAccountKey.current = props.accountKey;
  const consent = useCalendarExportConsent(props.accountKey);
  const nativePrint = Platform.OS !== "web";
  const exportAllowed =
    props.canExport &&
    (consent.state?.can_manage === true ||
      consent.state?.items[0]?.allowed === true);
  const print = useCalendarPrint({
    accountKey: props.accountKey,
    actorMemberId: props.actorMemberId,
    actorRole: props.actorRole,
    enabled: nativePrint && exportAllowed && !consent.loading && !busy,
    filter: props.filter,
    members: props.members,
    occurrences: props.occurrences,
    onAccessRevoked: props.onAccessRevoked,
    range: props.range,
    snapshotReady: props.printSnapshotReady,
    timeFormat: props.timeFormat,
    timezone: props.timezone,
  });
  const commitOperation = useRef<{ fingerprint: string; id: string } | null>(
    null,
  );

  useEffect(() => {
    exportRequest.current?.abort();
    exportRequest.current = null;
    setPreview(null);
    setReview({});
    setTimezoneChoices({});
    setMessage(null);
    setError(null);
    return () => {
      exportRequest.current?.abort();
    };
  }, [props.accountKey]);

  function handleFailure(caught: unknown, prefix: string) {
    if (caught instanceof ApiClientError && caught.status === 403)
      props.onAccessRevoked();
    setError(
      caught instanceof ApiClientError &&
        (caught.status === 404 || caught.status === 409)
        ? "This preview is no longer valid. Nothing was imported; choose the file again."
        : `${prefix}: ${formatError(caught)}`,
    );
  }

  async function chooseImport() {
    setBusy(true);
    setError(null);
    setMessage(null);
    let cacheUri: string | null = null;
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
        type: ["text/calendar", "application/octet-stream"],
      });
      if (picked.canceled) return;
      const asset = picked.assets[0];
      if (!asset) return;
      cacheUri = asset.uri;
      let size = asset.size;
      if (size == null) {
        const info = await FileSystem.getInfoAsync(asset.uri);
        size = info.exists && !info.isDirectory ? info.size : undefined;
      }
      if (size != null && size > CALENDAR_ICS_MAX_BYTES)
        throw new Error("The iCalendar file is larger than 2 MiB.");
      const body = new FormData();
      appendNativeCalendarFile(body, {
        uri: asset.uri,
        name: asset.name || "calendar.ics",
        type: asset.mimeType || "text/calendar",
      });
      body.append("operation_id", operationId("import-preview"));
      body.append("default_timezone", props.timezone);
      const response = await apiClient.calendarImportPreview(body);
      setPreview(response.preview);
      setReview(initialCalendarImportReview(response.preview));
      setTimezoneChoices({});
      setPage(0);
      setSkippedPage(0);
      commitOperation.current = null;
    } catch (caught) {
      handleFailure(caught, "Could not preview import");
    } finally {
      if (cacheUri) await removeCalendarCacheFile(cacheUri);
      setBusy(false);
    }
  }

  async function commit() {
    if (!preview || busy) return;
    setError(null);
    const chosen = calendarImportSelections(preview, review, timezoneChoices);
    if (!chosen.ok) {
      setError(chosen.message);
      return;
    }
    const fingerprint = calendarImportSelectionFingerprint(
      preview.id,
      chosen.selections,
    );
    if (commitOperation.current?.fingerprint !== fingerprint)
      commitOperation.current = {
        fingerprint,
        id: operationId("import-commit"),
      };
    setBusy(true);
    try {
      const result = await apiClient.calendarImportCommit(preview.id, {
        operation_id: commitOperation.current.id,
        selections: chosen.selections,
      });
      setMessage(
        `Imported ${result.result.created_event_ids.length} and updated ${result.result.updated_event_ids.length}; skipped ${result.result.skipped_count}.`,
      );
      setPreview(null);
      setReview({});
      setTimezoneChoices({});
      commitOperation.current = null;
      await props.onImported();
    } catch (caught) {
      handleFailure(caught, "Could not import plans");
    } finally {
      setBusy(false);
    }
  }

  async function exportCalendar() {
    const accountKey = props.accountKey;
    const exportAllowed =
      props.canExport &&
      (consent.state?.can_manage === true ||
        consent.state?.items[0]?.allowed === true);
    if (busy || !exportAllowed || !(await confirmCalendarExport())) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    exportRequest.current?.abort();
    const controller = new AbortController();
    exportRequest.current = controller;
    try {
      const download = await apiClient.calendarExport(
        {
          operation_id: operationId("export"),
          ...props.range,
          timezone: props.timezone,
          filter: props.filter,
          include_cancelled: false,
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      await shareCalendarDownload(
        download,
        `family-calendar-${props.range.start}.ics`,
        () => activeAccountKey.current === accountKey,
      );
      setMessage(
        "Calendar file shared. Copies outside Family Manager cannot be revoked.",
      );
    } catch (caught) {
      if ((caught as { name?: string }).name === "AbortError") return;
      if (
        caught instanceof ApiClientError &&
        caught.code === "export_consent_required"
      ) {
        await consent.refresh();
        setError("A managing parent must allow Calendar file export.");
      } else {
        handleFailure(caught, "Could not export calendar");
      }
    } finally {
      if (exportRequest.current === controller) exportRequest.current = null;
      setBusy(false);
    }
  }

  const validation = preview
    ? calendarImportSelections(preview, review, timezoneChoices)
    : null;
  return (
    <SectionCard
      title="Import and export"
      subtitle="Review a schedule or iCalendar file before it leaves this device."
    >
      {error ? <InlineNotice tone="error" message={error} /> : null}
      {print.error ? (
        <InlineNotice tone="error" message={print.error} />
      ) : null}
      {consent.error ? (
        <InlineNotice tone="error" message={consent.error} />
      ) : null}
      {message ? <InlineNotice tone="success" message={message} /> : null}
      {print.message ? (
        <InlineNotice tone="success" message={print.message} />
      ) : null}
      {consent.loading ? (
        <Text accessibilityLiveRegion="polite">
          Checking export permission…
        </Text>
      ) : null}
      {consent.state?.can_manage ? (
        <CalendarExportConsentControls
          items={consent.state.items}
          changingMemberId={consent.changingMemberId}
          onChange={(item, allowed) => void consent.update(item, allowed)}
        />
      ) : null}
      {!consent.loading && props.canExport && !exportAllowed ? (
        <InlineNotice
          tone="info"
          message="Calendar file export is unavailable until a managing parent allows it."
        />
      ) : null}
      {props.canImport ? (
        <ActionButton
          disabled={busy || print.busy}
          label="Choose .ics file"
          onPress={() => void chooseImport()}
          requiresManage
          variant="secondary"
        />
      ) : null}
      {preview && validation ? (
        <CalendarImportReviewPanel
          busy={busy || print.busy}
          canPublish={props.canPublish}
          onCommit={() => void commit()}
          page={page}
          preview={preview}
          review={review}
          setPage={setPage}
          setReview={setReview}
          setSkippedPage={setSkippedPage}
          setTimezoneChoices={setTimezoneChoices}
          skippedPage={skippedPage}
          timezoneChoices={timezoneChoices}
          validation={validation}
        />
      ) : null}
      {nativePrint && props.canExport && !props.printSnapshotReady ? (
        <InlineNotice
          tone="info"
          message="Print/Save needs a current, complete calendar range and valid filters."
        />
      ) : null}
      {nativePrint && props.canExport ? (
        <ActionButton
          disabled={
            busy ||
            print.busy ||
            consent.loading ||
            !exportAllowed ||
            !props.printSnapshotReady
          }
          label="Preview print / save"
          onPress={print.openPreview}
          variant="secondary"
        />
      ) : null}
      {nativePrint && print.preview ? (
        <CalendarPrintPreview
          busy={print.busy}
          document={print.preview}
          onCancel={print.closePreview}
          onPrint={() => void print.printPreview()}
        />
      ) : null}
      {props.canExport ? (
        <ActionButton
          disabled={busy || print.busy || consent.loading || !exportAllowed}
          label="Export visible range (.ics)"
          onPress={() => void exportCalendar()}
          variant="secondary"
        />
      ) : null}
      <Text style={shellStyles.mutedText}>
        Export uses the exact current filters. Children receive only
        server-authorized personal plans. Shared files cannot be recalled.
      </Text>
      <ActionButton label="Done" onPress={props.onClose} />
    </SectionCard>
  );
}
