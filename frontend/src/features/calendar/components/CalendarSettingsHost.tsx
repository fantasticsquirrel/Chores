import type { ReactElement } from "react";

import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { CalendarSettingsOverlay } from "./CalendarSettingsOverlay";

export function CalendarSettingsHost({
  model,
}: {
  model: CalendarPageModel;
}): ReactElement | null {
  return <CalendarSettingsOverlay model={model} />;
}
