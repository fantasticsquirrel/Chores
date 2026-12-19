import type {
  CalendarLayerItem,
  CalendarMember,
  CalendarOccurrence,
  CalendarViewMode,
} from "@family-manager/family-api";

import type { CalendarWeekStart } from "../lib/calendarDate";

export type CalendarBoardProps = {
  anchor: string;
  mode: CalendarViewMode;
  weekStart: CalendarWeekStart;
  timeFormat: "12h" | "24h";
  timezone?: string;
  now?: Date;
  today: string;
  occurrences: CalendarOccurrence[];
  layerItems: CalendarLayerItem[];
  members: CalendarMember[];
  loading: boolean;
  onSelectOccurrence: (occurrence: CalendarOccurrence) => void;
  onSelectDate: (date: string) => void;
};
