import type {
  CalendarEvent,
  CalendarMember,
  CalendarOccurrence,
  EventRsvpStatus,
} from "@family-manager/family-api";
import type { ReactElement } from "react";
import { Link, useLocation } from "react-router-dom";

import { attendanceTargetFromHref } from "../../homeschool/lib/attendanceNavigation";
import { formatCalendarDay, formatCalendarTime } from "../lib/calendarDate";
import { CalendarDialog } from "./CalendarDialog";

type CalendarEventDetailProps = {
  occurrence: CalendarOccurrence;
  event: CalendarEvent | null;
  members: CalendarMember[];
  timeFormat: "12h" | "24h";
  loading: boolean;
  busy: boolean;
  canWrite: boolean;
  error: string | null;
  returnToAttendance?: string | null;
  onClose: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onRsvp: (response: EventRsvpStatus) => void;
  onRequestChange: () => void;
  requestChangeLabel?: string;
};

function memberList(ids: string[], members: CalendarMember[]): string {
  const lookup = new Map(
    members.map((member) => [member.id, member.display_name]),
  );
  return ids
    .map((id) => lookup.get(id))
    .filter(Boolean)
    .join(", ");
}

export function CalendarEventDetail({
  occurrence,
  event,
  members,
  timeFormat,
  loading,
  busy,
  canWrite,
  error,
  returnToAttendance = null,
  onClose,
  onEdit,
  onDuplicate,
  onDelete,
  onRestore,
  onRsvp,
  onRequestChange,
  requestChangeLabel = "Request a change",
}: CalendarEventDetailProps): ReactElement {
  const location = useLocation();
  const currentEvent = event?.id === occurrence.event_id ? event : null;
  const detailReady = currentEvent !== null && !loading && error === null;
  const actions = new Set(
    detailReady
      ? occurrence.allowed_actions.filter((action) =>
          currentEvent.allowed_actions.includes(action),
        )
      : [],
  );
  const participantNames = memberList(
    occurrence.participant_member_ids,
    members,
  );
  const schoolLink = occurrence.school_link;
  const memberLookup = new Map(
    members.map((member) => [member.id, member.display_name]),
  );
  const seenBackrefs = new Set<string>();
  const attendanceChoices = (schoolLink?.attendance_backrefs ?? []).flatMap(
    (backref, index) => {
      const key = `${backref.child_id}:${backref.date}`;
      const target = attendanceTargetFromHref({
        href: backref.href,
        date: backref.date,
        childId: backref.child_id,
        returnTo: `${location.pathname}${location.search}`,
      });
      if (!backref.can_view || target === null || seenBackrefs.has(key))
        return [];
      seenBackrefs.add(key);
      const studentIds = schoolLink?.student_member_ids ?? [];
      const studentId =
        studentIds.length > 0 ? studentIds[index % studentIds.length] : null;
      return [
        {
          ...backref,
          target,
          studentName:
            (studentId ? memberLookup.get(studentId) : undefined) ?? "student",
        },
      ];
    },
  );
  return (
    <CalendarDialog
      title={occurrence.title}
      eyebrow="Calendar event"
      onClose={onClose}
      className="calendar-detail"
    >
      <div className="calendar-detail__when">
        <strong>
          {formatCalendarDay(occurrence.display_start_date, {
            weekday: "long",
            month: "long",
            day: "numeric",
          })}
        </strong>
        <span>
          {occurrence.all_day
            ? "All day"
            : `${formatCalendarTime(occurrence.display_start, timeFormat)}–${formatCalendarTime(occurrence.display_end, timeFormat)}`}
        </span>
      </div>
      {returnToAttendance ? (
        <Link className="calendar-text-link" to={returnToAttendance}>
          Return to attendance
        </Link>
      ) : null}
      <dl className="calendar-detail__facts">
        <div>
          <dt>For</dt>
          <dd>
            {occurrence.scope === "family"
              ? "Everyone"
              : participantNames || "Selected people"}
          </dd>
        </div>
        <div>
          <dt>Visibility</dt>
          <dd>
            {occurrence.scope === "personal"
              ? "You and authorized parents"
              : occurrence.scope === "family"
                ? "Family"
                : "Selected people"}
          </dd>
        </div>
        <div>
          <dt>Availability</dt>
          <dd>
            {occurrence.busy_mode === "free"
              ? "Free"
              : occurrence.busy_mode === "tentative"
                ? "Tentative"
                : "Busy"}
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{occurrence.status}</dd>
        </div>
      </dl>
      {occurrence.has_conflict ? (
        <p className="calendar-callout calendar-callout--warning">
          This plan overlaps another commitment. Open Edit to review conflicts
          and alternatives.
        </p>
      ) : null}
      {loading ? <p role="status">Loading event details…</p> : null}
      {error ? (
        <p role="alert" className="calendar-callout calendar-callout--error">
          Could not load all event details: {error}
        </p>
      ) : null}
      {currentEvent ? (
        <div className="calendar-detail__body">
          {currentEvent.description ? <p>{currentEvent.description}</p> : null}
          {currentEvent.place ? (
            <p>
              <strong>Place:</strong> {currentEvent.place}
            </p>
          ) : null}
          {currentEvent.tags.length > 0 ? (
            <p>
              <strong>Tags:</strong> {currentEvent.tags.join(", ")}
            </p>
          ) : null}
          {currentEvent.source_links.map((source) =>
            source.href ? (
              <Link key={`${source.kind}:${source.source_id}`} to={source.href}>
                {source.label}
              </Link>
            ) : (
              <span key={`${source.kind}:${source.source_id}`}>
                {source.label}
              </span>
            ),
          )}
        </div>
      ) : null}
      {attendanceChoices.length > 0 ? (
        <div className="calendar-detail__school">
          <p>Attendance is recorded separately from this plan.</p>
          {attendanceChoices.map((choice) => (
            <Link
              className="calendar-primary-link"
              key={`${choice.child_id}:${choice.date}`}
              to={choice.target}
            >
              {attendanceChoices.length === 1
                ? choice.can_edit
                  ? "Record attendance"
                  : "View attendance"
                : `${choice.can_edit ? "Record" : "View"} attendance for ${choice.studentName} on ${formatCalendarDay(choice.date, { month: "short", day: "numeric" })}`}
            </Link>
          ))}
        </div>
      ) : null}
      {canWrite && actions.has("rsvp") ? (
        <div className="calendar-detail__rsvp" aria-label="Your response">
          <span>Your response</span>
          {(["going", "maybe", "declined"] as EventRsvpStatus[]).map(
            (response) => (
              <button
                type="button"
                key={response}
                disabled={busy}
                onClick={() => onRsvp(response)}
              >
                {response === "declined"
                  ? "Can’t go"
                  : response[0].toUpperCase() + response.slice(1)}
              </button>
            ),
          )}
        </div>
      ) : null}
      <footer className="calendar-dialog__actions">
        {canWrite && actions.has("request_change") ? (
          <button type="button" disabled={busy} onClick={onRequestChange}>
            {requestChangeLabel}
          </button>
        ) : null}
        {canWrite && actions.has("duplicate") ? (
          <button type="button" disabled={busy} onClick={onDuplicate}>
            Duplicate
          </button>
        ) : null}
        {canWrite && actions.has("restore") ? (
          <button type="button" disabled={busy} onClick={onRestore}>
            Restore
          </button>
        ) : null}
        {canWrite && actions.has("delete") ? (
          <button
            type="button"
            className="calendar-danger-button"
            disabled={busy}
            onClick={onDelete}
          >
            Move to trash
          </button>
        ) : null}
        {canWrite && actions.has("update") ? (
          <button
            type="button"
            className="calendar-primary-button"
            disabled={busy}
            onClick={onEdit}
          >
            Edit
          </button>
        ) : null}
      </footer>
    </CalendarDialog>
  );
}
