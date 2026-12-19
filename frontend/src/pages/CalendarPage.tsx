import type { ReactElement } from "react";

import { CalendarPageView } from "../features/calendar/components/CalendarPageView";
import { useCalendarPageModel } from "../features/calendar/hooks/useCalendarPageModel";

export function CalendarPage(): ReactElement {
  return <CalendarPageView model={useCalendarPageModel()} />;
}
