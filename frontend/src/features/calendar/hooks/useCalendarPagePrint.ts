import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { useCalendarPrint } from "./useCalendarPrint";

export function useCalendarPagePrint(model: CalendarPageModel) {
  const actorMemberId =
    model.members.find(({ is_self }) => is_self)?.id ?? null;
  const searchActive = model.searching === true || model.searchResults != null;
  return useCalendarPrint({
    accountKey: model.sessionKey,
    actorMemberId,
    actorRole: model.role,
    enabled: model.role === "CHILD" ? model.canWrite : model.canManage,
    filter: model.filter,
    members: model.members,
    occurrences: model.occurrences,
    onAccountChanged: (message) => {
      model.handleAccessLoss();
      model.setToolsOpen(false);
      model.setActionError(message);
    },
    onAccessRevoked: model.handleAccessLoss,
    range: model.range,
    snapshotReady: !model.loading && !model.dataStale && !searchActive,
    timeFormat: model.timeFormat,
    timezone: model.timezone,
    unavailableReason: searchActive
      ? "Clear Calendar search before printing the current view."
      : undefined,
  });
}
