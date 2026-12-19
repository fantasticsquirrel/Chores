import type { useCalendarExportConsent } from "../hooks/useCalendarExportConsent";
import { useCalendarPagePrint } from "../hooks/useCalendarPagePrint";
import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { CalendarPrintPreview } from "./CalendarPrintPreview";

type Consent = Pick<
  ReturnType<typeof useCalendarExportConsent>,
  "allowed" | "loading"
>;

export function CalendarChildPrintAction({
  consent,
  model,
}: {
  consent: Consent;
  model: CalendarPageModel;
}) {
  const print = useCalendarPagePrint(model);
  return (
    <>
      <button
        type="button"
        disabled={
          model.busyAction || consent.loading || !consent.allowed || print.busy
        }
        onClick={print.openPreview}
      >
        {consent.loading
          ? "Checking print permission…"
          : consent.allowed
            ? "Preview print / save"
            : "Print unavailable"}
      </button>
      {print.error && !print.preview ? (
        <span className="calendar-print-trigger__error" role="alert">
          {print.error}
        </span>
      ) : null}
      {print.preview ? (
        <CalendarPrintPreview
          busy={print.busy}
          document={print.preview}
          error={print.error}
          message={print.message}
          onCancel={print.closePreview}
          onPrint={print.printPreview}
        />
      ) : null}
    </>
  );
}
