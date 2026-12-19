import type { ReactElement } from "react";

import { useCalendarPagePrint } from "../hooks/useCalendarPagePrint";
import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { CalendarAccessSettingsDialog } from "./CalendarAccessSettingsDialog";
import { CalendarToolsDialog } from "./CalendarPanels";
import { CalendarPrintPreview } from "./CalendarPrintPreview";

export function CalendarSettingsOverlay({
  model,
}: {
  model: CalendarPageModel;
}): ReactElement | null {
  if (!model.toolsOpen) return null;
  const common = {
    weekStart: model.weekStart,
    timeFormat: model.timeFormat,
    preferences: model.preferences,
    busy: model.busyAction,
    onClose: () => model.setToolsOpen(false),
    onWeekStartChange: model.setWeekStart,
    onTimeFormatChange: model.setTimeFormat,
    onPreferenceChange: (
      changes: Partial<NonNullable<typeof model.preferences>>,
    ) =>
      model.setPreferences((current) =>
        current ? { ...current, ...changes } : current,
      ),
    onSavePreferences: () => void model.savePreferences(),
    onSetBrowserPush: (enabled: boolean) =>
      void model.setCalendarBrowserPush(enabled),
  };
  if (!model.canManage) return <CalendarAccessSettingsDialog {...common} />;
  return <CalendarParentSettings model={model} common={common} />;
}

function CalendarParentSettings({
  model,
  common,
}: {
  model: CalendarPageModel;
  common: {
    weekStart: "SU" | "MO";
    timeFormat: "12h" | "24h";
    preferences: CalendarPageModel["preferences"];
    busy: boolean;
    onClose: () => void;
    onWeekStartChange: (value: "SU" | "MO") => void;
    onTimeFormatChange: (value: "12h" | "24h") => void;
    onPreferenceChange: (
      changes: Partial<NonNullable<CalendarPageModel["preferences"]>>,
    ) => void;
    onSavePreferences: () => void;
    onSetBrowserPush: (enabled: boolean) => void;
  };
}): ReactElement {
  const print = useCalendarPagePrint(model);
  if (print.preview)
    return (
      <CalendarPrintPreview
        busy={print.busy}
        document={print.preview}
        error={print.error}
        message={print.message}
        onCancel={print.closePreview}
        onPrint={print.printPreview}
      />
    );
  return (
    <CalendarToolsDialog
      mode={model.mode}
      {...common}
      viewName={model.viewName}
      importPreview={model.importPreview}
      importReview={model.importReview}
      importTimezoneChoices={model.importTimezoneChoices}
      message={model.actionMessage}
      printError={print.error}
      onViewNameChange={model.setViewName}
      onSaveView={() => void model.saveView()}
      onImportFile={(file) => void model.previewImport(file)}
      onImportReviewChange={model.setImportReview}
      onImportTimezoneChoice={model.setImportTimezoneChoice}
      onCommitImport={() => void model.commitImport()}
      onExport={() => void model.exportCalendar()}
      onPrint={print.openPreview}
    />
  );
}
