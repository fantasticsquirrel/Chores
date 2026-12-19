import type {
  CalendarFilter,
  CalendarDisplayPreset,
  SavedCalendarView,
} from "@family-manager/family-api/models/calendar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";

import type { AuthSessionResponse, FamilyModule } from "../../api/models";
import { ActionButton } from "../../components/ActionButton";
import { InlineNotice } from "../../components/InlineNotice";
import { ScreenHeader } from "../../components/ScreenHeader";
import { CalendarFocusView } from "../../features/calendar/components/CalendarFocusView";
import {
  CalendarActionControls,
  CalendarDateControls,
  CalendarModeControls,
  CalendarPreferenceControls,
  CalendarSearchControls,
  type CalendarPanel,
} from "../../features/calendar/components/CalendarScreenControls";
import { CalendarTrashPanel } from "../../features/calendar/components/CalendarTrashPanel";
import { CalendarTrashUndoNotice } from "../../features/calendar/components/CalendarTrashUndoNotice";
import {
  CalendarDisplayManagementPanel,
  CalendarFilterPanel,
  CalendarPortabilityPanel,
  CalendarReminderPanel,
  CalendarRequestsPanel,
  SavedViewsPanel,
} from "../../features/calendar/components/CalendarPanels";
import { CalendarViews } from "../../features/calendar/components/CalendarViews";
import {
  CalendarEventEditor,
  type CalendarEditorResult,
} from "../../features/calendar/editor/CalendarEventEditor";
import {
  defaultCalendarFilter,
  useCalendarData,
} from "../../features/calendar/hooks/useCalendarData";
import { useCalendarScreenState } from "../../features/calendar/hooks/useCalendarScreenState";
import { useHouseholdCalendarClock } from "../../features/calendar/hooks/useHouseholdCalendarClock";
import { useCalendarTrashUndo } from "../../features/calendar/hooks/useCalendarTrashUndo";
import { groupCalendarItems } from "../../features/calendar/lib/calendarPresentation";
import { calendarStyles } from "../../features/calendar/styles";
import {
  attendanceIntent,
  layerIntent,
  pendingCalendarRequestCount,
  type CalendarExternalNavigation,
  type CalendarNavigationIntent,
} from "../../features/calendar/lib/calendarScreenNavigation";
import { isParentRole } from "../../utils/format";
import { refreshCalendarAccess } from "./refreshCalendarAccess";
import { useCalendarEditorHost } from "./useCalendarEditorHost";

export type {
  CalendarExternalNavigation,
  CalendarNavigationIntent,
} from "../../features/calendar/lib/calendarScreenNavigation";

export function CalendarScreen({
  initialIntent,
  modules,
  reloadModules,
  session,
  onNavigate,
}: {
  initialIntent?: CalendarNavigationIntent | null;
  modules: FamilyModule[];
  reloadModules?: () => Promise<FamilyModule[]>;
  session: AuthSessionResponse;
  onNavigate: (intent: CalendarExternalNavigation) => void;
}) {
  const calendarGrant = modules.find((module) => module.key === "calendar");
  const hasCalendarAccess = calendarGrant !== undefined;
  const canManage = calendarGrant?.can_manage === true;
  const parent = isParentRole(session.user.role);
  const actorKey = `${session.user.household_id}:${session.user.id}:${session.user.role}`;
  const [verifiedTimezone, setVerifiedTimezone] = useState<{
    actorKey: string;
    value: string | null;
  }>(() => ({ actorKey, value: null }));
  const timezone =
    verifiedTimezone.actorKey === actorKey ? verifiedTimezone.value : null;
  const householdClock = useHouseholdCalendarClock(
    timezone,
    hasCalendarAccess && timezone !== null,
  );
  const navigation = useCalendarScreenState({
    actorKey,
    householdToday: householdClock.clock?.date ?? null,
    initialIntent,
    parent,
  });
  const {
    anchor,
    changeDate,
    chooseMode,
    goToToday,
    mode,
    selectDate,
    selectedDate,
    setTimeFormat,
    setWeekStart,
    timeFormat,
    today,
    weekStart,
  } = navigation;
  const [filter, setFilter] = useState<CalendarFilter>(defaultCalendarFilter);
  const [panel, setPanel] = useState<CalendarPanel>(
    initialIntent?.requestId ? "requests" : null,
  );
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [focus, setFocus] = useState(false);
  const [focusPreset, setFocusPreset] =
    useState<CalendarDisplayPreset>("today");
  const [focusRangePending, setFocusRangePending] = useState(false);
  const focusRangeSawLoading = useRef(false);
  const refreshAccess = useCallback(
    () => refreshCalendarAccess(canManage, reloadModules),
    [canManage, reloadModules],
  );
  const handleTimezoneVerified = useCallback(
    (value: string | null) => setVerifiedTimezone({ actorKey, value }),
    [actorKey],
  );
  const calendar = useCalendarData({
    anchor,
    filter,
    mode: focus ? focusPreset : mode,
    onTimezoneVerified: handleTimezoneVerified,
    refreshAccess,
    search,
    session,
    weekStart,
  });
  const revokeCalendarAccess = calendar.revokeAccess;
  const canWrite = canManage && calendar.writeReady;
  const [editor, setEditor] = useCalendarEditorHost({
    accessRevoked: calendar.accessRevoked,
    actorKey,
    canManage,
    initialIntent,
  });
  const trashUndo = useCalendarTrashUndo({
    actorKey,
    authorized: canManage && !calendar.accessRevoked,
    writeReady: canWrite,
    onAccessRevoked: () => calendar.revokeAccess(),
    onRestored: calendar.reloadRange,
  });
  const grouped = useMemo(
    () =>
      groupCalendarItems(calendar.data.occurrences, calendar.data.layerItems),
    [calendar.data.layerItems, calendar.data.occurrences],
  );

  useEffect(() => {
    if (!initialIntent) return;
    if (initialIntent.requestId) setPanel("requests");
  }, [initialIntent]);
  useEffect(() => {
    if (canWrite) return;
    if (panel === "files" || panel === "displays" || panel === "trash")
      setPanel(null);
  }, [canWrite, panel]);
  useEffect(() => {
    if (hasCalendarAccess) return;
    setFocus(false);
    setFocusRangePending(false);
    revokeCalendarAccess();
  }, [hasCalendarAccess, revokeCalendarAccess]);
  useEffect(() => {
    if (!calendar.accessRevoked) return;
    setFocus(false);
    setFocusRangePending(false);
  }, [calendar.accessRevoked]);
  useEffect(() => {
    if (!focus || !focusRangePending) {
      focusRangeSawLoading.current = false;
      return;
    }
    if (calendar.loading) {
      focusRangeSawLoading.current = true;
    } else if (focusRangeSawLoading.current) {
      focusRangeSawLoading.current = false;
      setFocusRangePending(false);
    }
  }, [calendar.loading, focus, focusRangePending]);

  function applyView(view: SavedCalendarView) {
    navigation.applyViewPreferences(view);
    setSearch("");
    setFilter(view.filter);
    setPanel(null);
  }
  const pendingRequests = pendingCalendarRequestCount(calendar.data.requests);

  return (
    <View>
      <ScreenHeader
        title="Calendar"
        trailing={
          <ActionButton
            compact
            disabled={calendar.loading}
            label={calendar.loading ? "Loading" : "Refresh"}
            onPress={() => void calendar.reloadAll()}
            variant="secondary"
          />
        }
      />
      <View style={calendarStyles.toolbar}>
        <CalendarModeControls
          anchor={anchor}
          mode={mode}
          onChange={chooseMode}
        />
        <CalendarDateControls
          anchor={anchor}
          mode={mode}
          today={today}
          onChange={changeDate}
        />
        <CalendarSearchControls
          search={search}
          draft={searchDraft}
          setDraft={setSearchDraft}
          setSearch={setSearch}
        />
        <CalendarActionControls
          canWrite={canWrite}
          filter={filter}
          mode={mode}
          panel={panel}
          parent={parent}
          pendingRequests={pendingRequests}
          selectedDate={selectedDate}
          setEditor={setEditor}
          setPanel={setPanel}
          setFocus={(pending) => {
            setFocusPreset("today");
            setFocusRangePending(pending);
            setFocus(true);
          }}
        />
        <CalendarPreferenceControls
          timeFormat={timeFormat}
          weekStart={weekStart}
          setTimeFormat={setTimeFormat}
          setWeekStart={setWeekStart}
        />
      </View>

      {!canManage || calendar.accessRevoked ? (
        <InlineNotice
          tone="info"
          message="View-only calendar. Management controls are hidden."
        />
      ) : null}
      {calendar.error ? (
        <InlineNotice tone="warning" message={calendar.error} />
      ) : null}
      {calendar.layerError ? (
        <InlineNotice
          tone="warning"
          message={`Some calendar layers are unavailable: ${calendar.layerError}`}
        />
      ) : null}
      {trashUndo.error ? (
        <InlineNotice tone="error" message={trashUndo.error} />
      ) : null}
      {canWrite && trashUndo.recovery ? (
        <CalendarTrashUndoNotice
          busy={trashUndo.busy}
          cancelReview={trashUndo.cancelReview}
          recovery={trashUndo.recovery}
          undo={trashUndo.undo}
        />
      ) : null}
      {calendar.data.sourceSummaries
        .filter((summary) => summary.status !== "complete")
        .map((summary) => (
          <InlineNotice
            key={`${summary.layer}:${summary.status}`}
            tone="warning"
            message={`${summary.layer}: ${summary.status}. Other calendar data remains available.`}
          />
        ))}

      {panel === "filters" ? (
        <CalendarFilterPanel
          filter={filter}
          members={calendar.data.members}
          modules={modules}
          onChange={(next) => {
            setSearch("");
            setFilter(next);
          }}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel === "views" ? (
        <SavedViewsPanel
          canManage={canWrite}
          filter={filter}
          mode={mode}
          onApply={applyView}
          onClose={() => setPanel(null)}
          onReload={calendar.reloadViews}
          timeFormat={timeFormat}
          timezone={calendar.data.timezone}
          views={calendar.data.views}
          weekStart={weekStart}
        />
      ) : null}
      {panel === "requests" ? (
        <CalendarRequestsPanel
          canReview={parent && canWrite}
          canWrite={canWrite}
          defaultMemberId={calendar.data.defaultMemberId}
          error={calendar.requestError}
          members={calendar.data.members}
          onAccessRevoked={() => calendar.revokeAccess()}
          onClose={() => setPanel(null)}
          onReload={async () => {
            await calendar.reloadAll();
          }}
          requests={calendar.data.requests}
          timezone={calendar.data.timezone}
        />
      ) : null}
      {panel === "reminders" ? (
        <CalendarReminderPanel
          canManageSupervised={parent && canWrite}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel === "files" ? (
        <CalendarPortabilityPanel
          accountKey={`${session.user.household_id}:${session.user.id}`}
          actorMemberId={calendar.data.defaultMemberId}
          actorRole={session.user.role}
          canImport={parent && canWrite}
          canExport={canWrite}
          canPublish={parent && canWrite}
          filter={filter}
          members={calendar.data.members}
          occurrences={calendar.data.occurrences}
          onAccessRevoked={() => calendar.revokeAccess()}
          onClose={() => setPanel(null)}
          onImported={calendar.reloadRange}
          printSnapshotReady={
            calendar.writeReady &&
            !calendar.loading &&
            !calendar.stale &&
            !calendar.data.sourceSummaries.some(
              (summary) =>
                summary.layer === "events" && summary.status !== "complete",
            )
          }
          range={calendar.range}
          timeFormat={timeFormat}
          timezone={calendar.data.timezone}
        />
      ) : null}
      {panel === "displays" ? (
        <CalendarDisplayManagementPanel
          members={calendar.data.members}
          onAccessRevoked={() => calendar.revokeAccess()}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {panel === "trash" ? (
        <CalendarTrashPanel
          actorKey={actorKey}
          onAccessRevoked={() => calendar.revokeAccess()}
          onClose={() => setPanel(null)}
          onRestored={calendar.reloadRange}
        />
      ) : null}

      {!calendar.loading &&
      !calendar.error &&
      calendar.data.occurrences.length === 0 &&
      calendar.data.layerItems.length === 0 ? (
        <Text style={[calendarStyles.empty, { marginBottom: 10 }]}>
          {search ||
          filter.member_ids.length ||
          filter.layers.some((layer) => layer !== "events")
            ? "Nothing matches these filters."
            : "No plans yet."}
        </Text>
      ) : null}
      <CalendarViews
        anchor={anchor}
        clock={householdClock.clock}
        grouped={grouped}
        members={calendar.data.members}
        mode={mode}
        onOpenAttendance={(occurrence, backref) => {
          const intent = attendanceIntent(occurrence, backref);
          if (intent) onNavigate(intent);
        }}
        onOpenEvent={(occurrence) => {
          if (canWrite)
            setEditor({
              kind: "edit",
              eventId: occurrence.event_id,
              originalOccurrenceKey: occurrence.original_occurrence_key,
            });
        }}
        onOpenLayer={(item) => {
          const intent = layerIntent(item);
          if (intent) onNavigate(intent);
        }}
        onSelectDate={selectDate}
        selectedDate={selectedDate}
        timeFormat={timeFormat}
        today={today}
        weekStart={weekStart}
      />
      <CalendarFocusView
        active={householdClock.active}
        anchor={anchor}
        layerItems={calendar.data.layerItems}
        loading={calendar.loading || focusRangePending}
        occurrences={calendar.data.occurrences}
        onClose={() => {
          setFocus(false);
          setFocusRangePending(false);
        }}
        onPresetChange={(value) => {
          if (value !== focusPreset) setFocusRangePending(true);
          setFocusPreset(value);
        }}
        onSnapToToday={() => {
          setFocusRangePending(anchor !== today);
          goToToday();
        }}
        now={householdClock.now}
        preset={focusPreset}
        timeFormat={timeFormat}
        timezone={calendar.data.timezone}
        visible={focus}
        weekStart={weekStart}
      />
      {editor ? (
        <CalendarEventEditor
          canManage={canManage}
          writeLocked={!canWrite}
          members={calendar.data.members}
          mode={editor}
          onClose={() => setEditor(null)}
          onOpenAttendance={(input: {
            childId: string;
            date: string;
            eventId?: string;
            returnOccurrenceKey?: string;
          }) => onNavigate({ kind: "attendance", ...input })}
          onSaved={(result: CalendarEditorResult) => {
            if (result.deleted) {
              trashUndo.remember(result.deleted);
              setEditor(null);
              void calendar.reloadRange();
              return;
            }
            setEditor(
              result.eventId
                ? {
                    kind: "edit",
                    eventId: result.eventId,
                    originalOccurrenceKey: result.originalOccurrenceKey,
                  }
                : null,
            );
            void calendar.reloadRange();
          }}
          timezone={calendar.data.timezone}
        />
      ) : null}
    </View>
  );
}
