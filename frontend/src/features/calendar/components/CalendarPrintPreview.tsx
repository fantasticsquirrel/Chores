import type { ReactElement } from "react";
import { createPortal } from "react-dom";

import type { CalendarPrintDocument } from "../lib/calendarPrint";
import "../calendar-print.css";
import { CalendarDialog } from "./CalendarDialog";
import { CalendarPrintCopy } from "./CalendarPrintCopy";

export function CalendarPrintPreview({
  busy,
  document,
  error,
  message,
  onCancel,
  onPrint,
}: {
  busy: boolean;
  document: CalendarPrintDocument;
  error: string | null;
  message: string | null;
  onCancel: () => void;
  onPrint: () => void;
}): ReactElement {
  return createPortal(
    <div className="calendar-print-preview-host calendar-workspace">
      <CalendarDialog
        title="Print preview"
        eyebrow="Review exactly what will leave the app"
        className="calendar-dialog--print-preview"
        onClose={onCancel}
      >
        {error ? (
          <p role="alert" className="calendar-callout calendar-callout--error">
            {error}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="calendar-callout">
            {message}
          </p>
        ) : null}
        <CalendarPrintCopy document={document} />
        <footer className="calendar-dialog__actions calendar-print-preview__actions">
          <button
            type="button"
            className="calendar-primary-button"
            disabled={busy}
            onClick={onPrint}
          >
            {busy ? "Checking permission…" : "Print / Save schedule"}
          </button>
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel print preview
          </button>
        </footer>
      </CalendarDialog>
    </div>,
    globalThis.document.body,
  );
}
