import type { CalendarEditorContext } from "../editor";
import type { ReactElement } from "react";
import { Link } from "react-router-dom";

import { useAuth } from "../../../auth/useAuth";
import type { CalendarPageModel } from "../lib/calendarPageModelType";
import { CalendarBoard } from "./CalendarBoard";
import {
  CalendarDisplayDialog,
  CalendarFiltersDialog,
  CalendarRequestDialog,
} from "./CalendarPanels";
import { CalendarEventDetail } from "./CalendarEventDetail";
import { CalendarEditorHost } from "./CalendarEditorHost";
import { CalendarPairingHost } from "./CalendarPairingHost";
import { CalendarChildPrintAction } from "./CalendarChildPrintAction";
import { CalendarRail } from "./CalendarRail";
import { CalendarToolbar } from "./CalendarToolbar";
import { CalendarTrash } from "./CalendarTrash";
import { CalendarActionNotices } from "./CalendarActionNotices";
import { CalendarSettingsOverlay } from "./CalendarSettingsOverlay";
import { shiftCalendarAnchor } from "../lib/calendarDate";
import { countActiveCalendarFilters } from "../lib/calendarFilter";
import {
  calendarPageTitle,
  calendarVisiblePeriodLabel,
} from "../lib/calendarPageHelpers";
import { useCalendarExportConsent } from "../hooks/useCalendarExportConsent";
import { calendarAttendanceBacklink } from "../lib/calendarAttendanceBacklink";

export function CalendarPageView({
  model,
}: {
  model: CalendarPageModel;
}): ReactElement {
  const { moduleKeys, user } = useAuth();
  const {
    anchor,
    applyView,
    busyAction,
    busyRequestId,
    canManage,
    canWrite,
    closeDetail,
    decideRequest,
    deleteEvent,
    deleteFromEditor,
    deleteView,
    detailError,
    detailLoading,
    dataStale,
    displayOpen,
    displays,
    editor,
    editorCanManage,
    editorBusy,
    editorError,
    error,
    filter,
    filtersOpen,
    focusMode,
    goToToday,
    layerItems,
    loadRange,
    lookupPairing,
    members,
    mode,
    occurrences,
    now,
    openOccurrence,
    pairingCode,
    range,
    requests,
    requestConflict,
    sessionKey,
    handleAccessLoss,
    restoreEvent,
    returnSearchParams,
    reviseRequest,
    revokeDisplay,
    role,
    rsvp,
    runSearch,
    search,
    searching,
    searchResults,
    selectedEvent,
    selectedOccurrence,
    selectedRequest,
    setActionMessage,
    setAnchor,
    setDisplayOpen,
    setEditor,
    setEditorError,
    setActionError,
    setAnchorState,
    setFilter,
    setFiltersOpen,
    setFocusMode,
    setMode,
    setModeState,
    setPairingCode,
    setPairingDetails,
    setSearch,
    setSearchResults,
    setSelectedRequest,
    setRequestConflict,
    setToolsOpen,
    sources,
    submitEditor,
    timeFormat,
    timezone,
    today,
    undoDelete,
    updateDisplay,
    views,
    updateRoute,
    weekStart,
    withdrawRequest,
    actionError,
    actionMessage,
    loading,
  } = model;
  const exportConsent = useCalendarExportConsent(role === "CHILD");
  const searchParams = returnSearchParams;
  const visibleOccurrences = searchResults ?? occurrences;
  const returnTarget = calendarAttendanceBacklink({
    rawTarget: searchParams.get("return"),
    occurrences: selectedOccurrence ? [selectedOccurrence] : occurrences,
    hasHomeschoolAccess: moduleKeys.includes("homeschool"),
    role,
    viewerChildId: user?.child_id,
  });
  const title = calendarPageTitle(
    searchResults !== null,
    mode,
    anchor,
    today,
    weekStart,
  );
  const preselected =
    filter.member_ids.length > 0
      ? filter.member_ids
      : members.filter(({ is_self }) => is_self).map(({ id }) => id);
  const editorContext: CalendarEditorContext | null = editor
    ? {
        mode: editor.mode,
        actor_kind: role === "CHILD" ? "child" : "parent",
        can_manage: editorCanManage,
        timezone,
        week_start: weekStart,
        time_format: timeFormat,
        members,
        initial_date: editor.date,
        preselected_member_ids: preselected,
        event: editor.event,
        occurrence: editor.occurrence,
      }
    : null;

  return (
    <section
      className={`calendar-workspace${focusMode ? " calendar-workspace--focus" : ""}`}
      aria-label="Family calendar"
    >
      <header className="calendar-header">
        <div>
          <p className="calendar-eyebrow">Calendar</p>
          <h1>{title}</h1>
          <p>
            {calendarVisiblePeriodLabel(range.start, range.end)} · {timezone}
          </p>
          {returnTarget && !selectedOccurrence ? (
            <Link className="calendar-text-link" to={returnTarget}>
              Return to attendance
            </Link>
          ) : null}
        </div>
        <div className="calendar-header__actions">
          <div className="calendar-date-nav" aria-label="Date navigation">
            <button
              type="button"
              aria-label={`Previous ${mode}`}
              onClick={() => setAnchor(shiftCalendarAnchor(anchor, mode, -1))}
            >
              ←
            </button>
            <button type="button" onClick={goToToday}>
              Today
            </button>
            <button
              type="button"
              aria-label={`Next ${mode}`}
              onClick={() => setAnchor(shiftCalendarAnchor(anchor, mode, 1))}
            >
              →
            </button>
          </div>
          <button type="button" onClick={() => setFocusMode(!focusMode)}>
            {focusMode ? "Exit focus" : "Focus"}
          </button>
          {role === "CHILD" && canWrite ? (
            <>
              <button
                type="button"
                onClick={() => void model.exportCalendar()}
                disabled={
                  busyAction || exportConsent.loading || !exportConsent.allowed
                }
              >
                {exportConsent.loading
                  ? "Checking export permission…"
                  : exportConsent.allowed
                    ? "Export my visible plans"
                    : "Export unavailable"}
              </button>
              <CalendarChildPrintAction consent={exportConsent} model={model} />
            </>
          ) : null}
          {canWrite ? (
            <button
              type="button"
              className="calendar-primary-button"
              onClick={() => setEditor({ mode: "create", date: anchor })}
            >
              + {role === "CHILD" ? "Add my plan" : "Add event"}
            </button>
          ) : null}
        </div>
      </header>
      {!canWrite ? (
        <p className="calendar-focus-note" role="status">
          {dataStale
            ? "Showing the last verified calendar. Management actions are unavailable until refresh succeeds."
            : "View-only calendar. Management controls are hidden."}
        </p>
      ) : null}
      {focusMode ? (
        <p className="calendar-focus-note">
          Personal focus mode · this screen uses your signed-in permissions. Use
          a paired display for a shared kiosk.
        </p>
      ) : null}
      {!focusMode ? (
        <CalendarToolbar
          mode={mode}
          filter={filter}
          members={members}
          search={search}
          searching={searching}
          activeFilterCount={countActiveCalendarFilters(filter)}
          onModeChange={setMode}
          onFilterChange={(next) => {
            setFilter(next);
            setSearchResults(null);
          }}
          onSearchChange={setSearch}
          onSearch={() => void runSearch()}
          onOpenFilters={() => setFiltersOpen(true)}
        />
      ) : null}
      <CalendarActionNotices
        error={error}
        actionError={actionError}
        actionMessage={actionMessage}
        onRetry={() => void loadRange()}
        onDismissError={() => setActionError(null)}
        onDismissMessage={() => setActionMessage(null)}
      />
      <CalendarTrash
        canManage={canManage}
        canUndo={canWrite}
        sessionKey={sessionKey}
        undo={undoDelete}
        undoBusy={busyAction}
        onUndo={(decision) => void restoreEvent(decision)}
        onChanged={loadRange}
        onAccessLoss={handleAccessLoss}
      />
      {searchResults !== null && searchResults.length === 0 ? (
        <div className="calendar-no-match">
          <h2>Nothing matches “{search.trim()}”.</h2>
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setSearchResults(null);
            }}
          >
            Clear search
          </button>
        </div>
      ) : null}
      <div className="calendar-layout">
        <CalendarBoard
          anchor={anchor}
          mode={mode}
          weekStart={weekStart}
          timeFormat={timeFormat}
          timezone={timezone}
          now={now}
          today={today}
          occurrences={visibleOccurrences}
          layerItems={searchResults === null ? layerItems : []}
          members={members}
          loading={loading}
          onSelectOccurrence={(item) => void openOccurrence(item)}
          onSelectDate={(date) => {
            if (mode === "month") {
              setAnchorState(date);
              setModeState("today");
              updateRoute(date, "today");
            } else {
              setAnchor(date);
              if (canWrite) setEditor({ mode: "create", date });
            }
          }}
        />
        {!focusMode ? (
          <CalendarRail
            requests={requests}
            views={views}
            sources={sources}
            members={members}
            timezone={timezone}
            proposalDate={anchor}
            proposalSessionKey={sessionKey}
            canManage={canManage}
            canWrite={canWrite}
            canProposeEvent={role === "CHILD" && canWrite}
            busyRequestId={busyRequestId}
            onApplyView={applyView}
            onDeleteView={(view) => void deleteView(view)}
            onReviewRequest={setSelectedRequest}
            onRequestDecision={(request, decision) =>
              void decideRequest(request, decision)
            }
            onWithdrawRequest={(request) => void withdrawRequest(request)}
            onProposalCreated={() => {
              setActionMessage("Your event idea was sent for parent review.");
              return loadRange();
            }}
            onProposalAccessLoss={handleAccessLoss}
            onOpenSettings={() => setToolsOpen(true)}
            onOpenDisplay={() => setDisplayOpen(true)}
          />
        ) : null}
      </div>
      {selectedOccurrence ? (
        <CalendarEventDetail
          occurrence={selectedOccurrence}
          event={selectedEvent}
          members={members}
          timeFormat={timeFormat}
          loading={detailLoading}
          busy={busyAction}
          canWrite={canWrite}
          error={detailError}
          returnToAttendance={returnTarget}
          onClose={closeDetail}
          onEdit={() => {
            if (selectedEvent) {
              setEditor({
                mode: "edit",
                date: selectedOccurrence.display_start_date,
                event: selectedEvent,
                occurrence: selectedOccurrence,
              });
              closeDetail();
            }
          }}
          onDuplicate={() => {
            if (selectedEvent) {
              setEditor({
                mode: "duplicate",
                date: selectedOccurrence.display_start_date,
                event: selectedEvent,
                occurrence: selectedOccurrence,
              });
              closeDetail();
            }
          }}
          onDelete={() => void deleteEvent()}
          onRestore={() => void restoreEvent()}
          onRsvp={(response) => void rsvp(response)}
          requestChangeLabel={
            role === "CHILD" && selectedEvent?.scope === "personal"
              ? "Ask to share"
              : "Request a change"
          }
          onRequestChange={() => {
            if (selectedEvent) {
              setEditor({
                mode: "request",
                date: selectedOccurrence.display_start_date,
                event: selectedEvent,
                occurrence: selectedOccurrence,
              });
              closeDetail();
            }
          }}
        />
      ) : null}
      {editorContext && editor ? (
        <CalendarEditorHost
          context={editorContext}
          editor={editor}
          busy={editorBusy}
          writeLocked={!canWrite}
          serverError={editorError}
          onDismiss={() => {
            setEditor(null);
            setEditorError(null);
          }}
          onSubmit={submitEditor}
          onDelete={deleteFromEditor}
        />
      ) : null}
      {filtersOpen ? (
        <CalendarFiltersDialog
          filter={filter}
          onChange={(next) => {
            setFilter(next);
            setSearchResults(null);
          }}
          onClose={() => setFiltersOpen(false)}
        />
      ) : null}
      <CalendarSettingsOverlay model={model} />
      {selectedRequest ? (
        <CalendarRequestDialog
          request={selectedRequest}
          canManage={canManage}
          canWrite={canWrite}
          members={members}
          conflictReview={requestConflict}
          busy={busyRequestId === selectedRequest.id}
          onClose={() => {
            setSelectedRequest(null);
            setRequestConflict(null);
          }}
          onDecision={(
            decision,
            publishedEvent,
            decisionNote,
            conflictAcknowledgementToken,
          ) =>
            void decideRequest(
              selectedRequest,
              decision,
              publishedEvent,
              decisionNote,
              conflictAcknowledgementToken,
            )
          }
          onRevise={(proposal, requesterNote) =>
            void reviseRequest(selectedRequest, proposal, requesterNote)
          }
          onWithdraw={() => void withdrawRequest(selectedRequest)}
          onClearConflictReview={() => setRequestConflict(null)}
        />
      ) : null}
      {displayOpen && canManage ? (
        <CalendarDisplayDialog
          displays={displays}
          pairingCode={pairingCode}
          busy={busyAction}
          members={members}
          onClose={() => {
            setDisplayOpen(false);
            setPairingDetails(null);
          }}
          onPairingCodeChange={setPairingCode}
          onLookup={() => void lookupPairing()}
          onRevoke={(display) => void revokeDisplay(display)}
          onUpdate={(display, policy) => void updateDisplay(display, policy)}
          onOpenFocus={() => {
            setDisplayOpen(false);
            setFocusMode(true);
          }}
        />
      ) : null}
      <CalendarPairingHost model={model} />
    </section>
  );
}
