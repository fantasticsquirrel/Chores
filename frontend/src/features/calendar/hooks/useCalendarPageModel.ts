import type {
  CalendarDisplay,
  CalendarDisplayPairingDetails,
  CalendarDisplayPolicy,
  CalendarFilter,
  CalendarMember,
  CalendarOccurrence,
  CalendarReminderPreferences,
  CalendarRequest,
  SavedCalendarView,
} from "@family-manager/family-api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../../auth/useAuth";
import { useCalendarNavigation } from "./useCalendarNavigation";
import { useHouseholdCalendarClock } from "./useHouseholdCalendarClock";
import { useCalendarPlanActions } from "./useCalendarPlanActions";
import { useCalendarUtilityActions } from "./useCalendarUtilityActions";
import { calendarRangeForView, todayCalendarDate } from "../lib/calendarDate";
import {
  DEFAULT_CALENDAR_FILTER,
  reconcileCalendarFilterMembers,
} from "../lib/calendarFilter";
import type { CalendarConflictReview } from "../lib/calendarRequestApproval";
import { useCalendarPagedRange } from "./useCalendarPagedRange";
import { useCalendarShell } from "./useCalendarShell";
import { useCalendarImportReview } from "./useCalendarImportReview";
import { useCalendarEventDetail } from "./useCalendarEventDetail";
import type {
  CalendarEditorState,
  CalendarUndoDelete,
} from "../lib/calendarPageTypes";
import "../calendar.css";
export function useCalendarPageModel() {
  const { user, manageableModuleKeys, refreshModuleAccess } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const role = user?.role ?? "CHILD";
  const moduleCanWrite = manageableModuleKeys.includes("calendar");
  const fallbackToday = todayCalendarDate();
  const [filter, setFilterState] = useState<CalendarFilter>(
    DEFAULT_CALENDAR_FILTER,
  );
  const [filterBlocked, setFilterBlocked] = useState(false);
  const [members, setMembers] = useState<CalendarMember[]>([]);
  const [timezone, setTimezone] = useState("UTC");
  const [views, setViews] = useState<SavedCalendarView[]>([]);
  const [requests, setRequests] = useState<CalendarRequest[]>([]);
  const [preferences, setPreferences] =
    useState<CalendarReminderPreferences | null>(null);
  const [displays, setDisplays] = useState<CalendarDisplay[]>([]);
  const [pairingDetails, setPairingDetails] =
    useState<CalendarDisplayPairingDetails | null>(null);
  const [pairingPolicy, setPairingPolicy] =
    useState<CalendarDisplayPolicy | null>(null);
  const [pairingDeviceName, setPairingDeviceName] = useState("");
  const [pairingPreviewCurrent, setPairingPreviewCurrent] = useState(false);
  const [pairingApprovalConfirmed, setPairingApprovalConfirmed] =
    useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<
    CalendarOccurrence[] | null
  >(null);
  const { clock, now } = useHouseholdCalendarClock(
    members.length > 0 ? timezone : null,
  );
  const today = clock?.date ?? fallbackToday;
  const {
    anchor,
    goToToday,
    mode,
    setAnchor,
    setAnchorState,
    setMode,
    setModeState,
    setTimeFormat,
    setWeekStart,
    timeFormat,
    updateRoute,
    weekStart,
  } = useCalendarNavigation({
    householdToday: clock?.date ?? null,
    role,
    searchParams,
    userId: user?.id,
    setSearchParams,
    setSearchResults,
  });
  const [editor, setEditor] = useState<CalendarEditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [selectedRequest, setSelectedRequest] =
    useState<CalendarRequest | null>(null);
  const [requestConflict, setRequestConflict] =
    useState<CalendarConflictReview | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [displayOpen, setDisplayOpen] = useState(
    searchParams.get("display") === "pair",
  );
  const [focusMode, setFocusMode] = useState(false);
  const [viewName, setViewName] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const {
    preview: importPreview,
    review: importReview,
    timezoneChoices: importTimezoneChoices,
    setPreview: setImportPreview,
    setReviewState: setImportReview,
    setTimezoneChoices: setImportTimezoneChoices,
    changeReview: changeImportReview,
    setTimezoneChoice: setImportTimezoneChoice,
    reset: resetImports,
  } = useCalendarImportReview();
  const [busyAction, setBusyAction] = useState(false);
  const [undoDelete, setUndoDelete] = useState<CalendarUndoDelete | null>(null);
  const range = useMemo(
    () => calendarRangeForView(anchor, mode, weekStart),
    [anchor, mode, weekStart],
  );
  const accessLossHandler = useRef<() => void>(() => undefined);
  const notifyAccessLoss = useCallback(() => accessLossHandler.current(), []);
  const {
    selectedOccurrence,
    setSelectedOccurrence,
    selectedEvent,
    setSelectedEvent,
    detailLoading,
    setDetailLoading,
    detailError,
    setDetailError,
  } = useCalendarEventDetail({
    handleAccessLoss: notifyAccessLoss,
    membersLoaded: members.length > 0,
    searchParams,
  });
  const {
    clearRange,
    dataStale,
    error,
    layerItems,
    loading,
    loadRange,
    occurrences,
    sources,
  } = useCalendarPagedRange({
    membersLoaded: members.length > 0,
    range,
    timezone,
    filter,
    filterBlocked,
    setActionMessage,
    onAccessLoss: notifyAccessLoss,
  });
  const handleAccessLoss = useCallback(() => {
    clearRange();
    setMembers([]);
    setViews([]);
    setRequests([]);
    setPreferences(null);
    setDisplays([]);
    setDisplayOpen(false);
    setPairingDetails(null);
    setPairingPolicy(null);
    setSearch("");
    setSearchResults(null);
    setSelectedOccurrence(null);
    setSelectedEvent(null);
    setSelectedRequest(null);
    setRequestConflict(null);
    setEditor(null);
    setUndoDelete(null);
    resetImports();
    void refreshModuleAccess().catch(() => undefined);
  }, [
    clearRange,
    refreshModuleAccess,
    resetImports,
    setSelectedEvent,
    setSelectedOccurrence,
  ]);
  accessLossHandler.current = handleAccessLoss;
  const hasParentGrant = moduleCanWrite && role !== "CHILD";
  const sessionKey = `${user?.household_id ?? "none"}:${user?.id ?? "none"}`;
  const { loadSidebar, reloadCalendar, shellVerified } = useCalendarShell({
    filter,
    expectManageGrant: moduleCanWrite,
    hasParentGrant,
    sessionKey,
    handleAccessLoss,
    loadRange,
    setActionError,
    setActionMessage,
    setDisplayOpen,
    setDisplays,
    setFilterBlocked,
    setFilterState,
    setMemberError,
    setMembers,
    setPreferences,
    setRequestConflict,
    setRequests,
    setSearchResults,
    setSelectedRequest,
    setTimezone,
    setViews,
  });
  const calendarStale = dataStale || !shellVerified || filterBlocked;
  const canWrite = moduleCanWrite && !calendarStale;
  const canParentManage = hasParentGrant && !calendarStale;
  const setFilter = useCallback(
    (next: CalendarFilter) => {
      const reconciled = reconcileCalendarFilterMembers(next, members);
      setFilterState(reconciled.filter);
      setFilterBlocked(reconciled.intentionally_empty);
      setSearchResults(null);
      if (reconciled.intentionally_empty) {
        setActionMessage(
          "A selected person is no longer available. Choose another person before loading plans.",
        );
      } else {
        setActionMessage(null);
      }
      return reconciled.intentionally_empty;
    },
    [members],
  );
  useEffect(() => {
    if (moduleCanWrite) return;
    setEditor(null);
    setSelectedRequest(null);
    setRequestConflict(null);
    setDisplayOpen(false);
    setPairingDetails(null);
    setPairingPolicy(null);
    setPairingPreviewCurrent(false);
    setPairingApprovalConfirmed(false);
    resetImports();
  }, [moduleCanWrite, resetImports]);
  useEffect(() => {
    clearRange();
    setMembers([]);
    setRequests([]);
    setMemberError(null);
    setSelectedEvent(null);
    setSelectedOccurrence(null);
    setEditor(null);
    setSearch("");
    setSearchResults(null);
    resetImports();
    setUndoDelete(null);
  }, [
    clearRange,
    resetImports,
    sessionKey,
    setSelectedEvent,
    setSelectedOccurrence,
  ]);
  const {
    applyView,
    closeDetail,
    decideRequest,
    deleteView,
    openOccurrence,
    reviseRequest,
    runSearch,
    saveView,
    submitEditor,
    withdrawRequest,
  } = useCalendarPlanActions({
    anchor,
    canParentManage,
    canWrite,
    editor,
    filter,
    filterBlocked,
    members,
    mode,
    range,
    role,
    search,
    timeFormat,
    timezone,
    viewName,
    weekStart,
    loadRange,
    loadSidebar,
    refreshModuleAccess,
    updateRoute,
    setActionError,
    setActionMessage,
    setBusyAction,
    setBusyRequestId,
    setDetailError,
    setDetailLoading,
    setEditorBusy,
    setEditorError,
    setFilter,
    setModeState,
    setSearchParams,
    setSearchResults,
    onAccessLoss: handleAccessLoss,
    setSearching,
    setRequestConflict,
    setSelectedEvent,
    setSelectedOccurrence,
    setSelectedRequest,
    setTimeFormat,
    setViewName,
    setViews,
    setWeekStart,
  });
  const {
    approvePairing,
    commitImport,
    deleteEvent,
    deleteFromEditor,
    exportCalendar,
    lookupPairing,
    refreshPairingPreview,
    previewImport,
    restoreEvent,
    revokeDisplay,
    rsvp,
    savePreferences,
    setCalendarBrowserPush,
    updateDisplay,
  } = useCalendarUtilityActions({
    editor,
    filter,
    importPreview,
    importReview,
    importTimezoneChoices,
    pairingCode,
    pairingDetails,
    pairingPolicy,
    pairingDeviceName,
    pairingPreviewCurrent,
    pairingApprovalConfirmed,
    preferences,
    range,
    selectedOccurrence,
    timezone,
    undoDelete,
    restoreWritable: canWrite,
    restoreAuthorityKey: sessionKey,
    closeDetail,
    loadRange,
    onAccessChanged: () => {
      void refreshModuleAccess();
    },
    setActionError,
    setActionMessage,
    setBusyAction,
    setDisplays,
    setEditor,
    setEditorBusy,
    setEditorError,
    setImportPreview,
    setImportReview,
    setImportTimezoneChoices,
    setPairingCode,
    setPairingDetails,
    setPairingPolicy,
    setPairingDeviceName,
    setPairingPreviewCurrent,
    setPairingApprovalConfirmed,
    setPreferences,
    setSelectedEvent,
    setUndoDelete,
  });
  return {
    actionError,
    actionMessage,
    anchor,
    approvePairing,
    applyView,
    busyAction,
    busyRequestId,
    canManage: canParentManage,
    canWrite,
    editorCanManage: moduleCanWrite,
    closeDetail,
    commitImport,
    decideRequest,
    deleteEvent,
    deleteFromEditor,
    deleteView,
    detailError,
    detailLoading,
    dataStale: calendarStale,
    displayOpen,
    displays,
    editor,
    editorBusy,
    editorError,
    error: memberError ?? error,
    exportCalendar,
    filter,
    filtersOpen,
    focusMode,
    goToToday,
    importPreview,
    importReview,
    importTimezoneChoices,
    layerItems,
    loadRange: reloadCalendar,
    loading,
    lookupPairing,
    members,
    mode,
    now,
    occurrences,
    openOccurrence,
    pairingCode,
    pairingDetails,
    pairingPolicy,
    pairingDeviceName,
    pairingPreviewCurrent,
    pairingApprovalConfirmed,
    preferences,
    previewImport,
    refreshPairingPreview,
    range,
    requests,
    requestConflict,
    sessionKey,
    handleAccessLoss,
    restoreEvent,
    returnSearchParams: searchParams,
    reviseRequest,
    revokeDisplay,
    role,
    rsvp,
    runSearch,
    savePreferences,
    saveView,
    search,
    searching,
    searchResults,
    selectedEvent,
    selectedOccurrence,
    selectedRequest,
    setActionError,
    setActionMessage,
    setAnchor,
    setAnchorState,
    setDisplayOpen,
    setEditor,
    setEditorError,
    setFilter,
    setFiltersOpen,
    setFocusMode,
    setImportPreview,
    setImportReview: changeImportReview,
    setImportTimezoneChoice,
    setMode,
    setModeState,
    setPairingCode,
    setPairingDetails,
    setPairingPolicy,
    setPairingDeviceName,
    setPairingPreviewCurrent,
    setPairingApprovalConfirmed,
    setPreferences,
    setSearch,
    setSearchResults,
    setSelectedRequest,
    setRequestConflict,
    setTimeFormat,
    setToolsOpen,
    setViewName,
    setWeekStart,
    setCalendarBrowserPush,
    sources,
    submitEditor,
    timeFormat,
    timezone,
    today,
    toolsOpen,
    undoDelete,
    updateDisplay,
    updateRoute,
    viewName,
    views,
    weekStart,
    withdrawRequest,
  };
}
