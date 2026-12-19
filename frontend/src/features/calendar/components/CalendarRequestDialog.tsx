import type {
  CalendarProposal,
  CalendarMember,
  CalendarRequest,
  EventScope,
  EventWrite,
} from "@family-manager/family-api";
import { useEffect, useState, type ReactElement } from "react";

import { CalendarDialog } from "./CalendarDialog";
import type { CalendarConflictReview } from "../lib/calendarRequestApproval";

type Props = {
  request: CalendarRequest;
  canManage: boolean;
  canWrite: boolean;
  members: CalendarMember[];
  conflictReview: CalendarConflictReview | null;
  busy: boolean;
  onClose: () => void;
  onDecision: (
    decision: "approve" | "edit_and_approve" | "suggest_change" | "decline",
    publishedEvent?: EventWrite,
    decisionNote?: string,
    conflictAcknowledgementToken?: string,
  ) => void;
  onRevise: (proposal: CalendarProposal, requesterNote?: string) => void;
  onWithdraw: () => void;
  onClearConflictReview: () => void;
};

function recurrenceApprovalLabel(request: CalendarRequest): string | null {
  if (request.recurrence_scope === "occurrence") return "This date only";
  if (request.recurrence_scope === "following")
    return "This and following dates";
  if (request.recurrence_scope === "series") return "Entire series";
  return null;
}

export function CalendarRequestDialog({
  request,
  canManage,
  canWrite,
  members,
  conflictReview,
  busy,
  onClose,
  onDecision,
  onRevise,
  onWithdraw,
  onClearConflictReview,
}: Props): ReactElement {
  const [title, setTitle] = useState(request.proposal.title);
  const [start, setStart] = useState(request.proposal.time.start);
  const [end, setEnd] = useState(request.proposal.time.end);
  const [scope, setScope] = useState<EventScope>(
    request.proposal.requested_scope,
  );
  const [note, setNote] = useState(request.requester_note ?? "");
  const [decisionNote, setDecisionNote] = useState("");
  const [suggestedMemberIds, setSuggestedMemberIds] = useState(() => {
    const authorized = new Set(
      members.filter(({ can_view }) => can_view).map(({ id }) => id),
    );
    return [
      ...new Set([
        request.requester_member.id,
        ...request.proposal.suggested_member_ids.filter((id) =>
          authorized.has(id),
        ),
      ]),
    ];
  });
  const editable =
    canWrite &&
    (request.allowed_actions.includes("revise") ||
      (canManage && request.allowed_actions.includes("decide")));
  useEffect(() => {
    const authorized = new Set(
      members.filter(({ can_view }) => can_view).map(({ id }) => id),
    );
    setSuggestedMemberIds((current) => {
      const next = current.filter(
        (id) => id === request.requester_member.id || authorized.has(id),
      );
      if (next.length === current.length) return current;
      onClearConflictReview();
      return next;
    });
  }, [members, onClearConflictReview, request.requester_member.id]);
  const editedProposal: CalendarProposal = {
    ...request.proposal,
    title: title.trim(),
    time: { ...request.proposal.time, start, end },
    requested_scope: scope,
    suggested_member_ids: suggestedMemberIds,
  };
  const publishedEvent: EventWrite = {
    title: editedProposal.title,
    scope,
    time: editedProposal.time,
    viewer_member_ids: scope === "selected" ? suggestedMemberIds : [],
    participants: suggestedMemberIds.map((member_id) => ({
      member_id,
      role: "required",
    })),
    guests: [],
    description: editedProposal.public_description,
    tags: [],
    busy_mode: "busy",
    recurrence:
      request.recurrence_scope === "occurrence"
        ? null
        : (editedProposal.recurrence ?? null),
    transport_legs: [],
    resource_reservations: [],
    reminder_rules: [],
    screen_publication: { mode: "hidden" },
    school_link: null,
    source_links: [],
  };
  const noteValue = decisionNote.trim() || undefined;
  const suggestedNames = members
    .filter(({ id }) => suggestedMemberIds.includes(id))
    .map(({ display_name }) => display_name);
  const recurrenceApproval = recurrenceApprovalLabel(request);

  function clearChallenge(): void {
    if (conflictReview) onClearConflictReview();
  }
  return (
    <CalendarDialog
      title={request.proposal.title}
      eyebrow="Calendar request"
      onClose={onClose}
    >
      <dl className="calendar-detail__facts">
        <div>
          <dt>From</dt>
          <dd>{request.requester_member.display_name}</dd>
        </div>
        <div>
          <dt>When</dt>
          <dd>{request.proposal.time.start.replace("T", " ")}</dd>
        </div>
        <div>
          <dt>Audience</dt>
          <dd>
            {request.proposal.requested_scope === "family"
              ? "Whole family"
              : suggestedNames.join(", ") || "No one selected"}
          </dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{request.state.replace("_", " ")}</dd>
        </div>
        <div>
          <dt>Transport</dt>
          <dd>
            {request.proposal.needs_ride ? "Ride needed" : "No ride needed"}
          </dd>
        </div>
        <div>
          <dt>Decision due</dt>
          <dd>{new Date(request.expires_at).toLocaleString()}</dd>
        </div>
        {recurrenceApproval ? (
          <div>
            <dt>Approval covers</dt>
            <dd>{recurrenceApproval}</dd>
          </div>
        ) : null}
      </dl>
      {request.requester_note ? (
        <p className="calendar-callout">{request.requester_note}</p>
      ) : null}
      {request.decision_note ? (
        <p className="calendar-callout">Parent note: {request.decision_note}</p>
      ) : null}
      {request.proposal.private_fields_present ? (
        <p className="calendar-callout calendar-callout--warning">
          This request includes private details. They stay private and are not
          included in the shared event.
        </p>
      ) : null}
      <div className="calendar-form-grid">
        <label>
          Title
          <input
            value={title}
            disabled={!editable}
            onChange={(event) => {
              clearChallenge();
              setTitle(event.target.value);
            }}
          />
        </label>
        <label>
          Audience
          <select
            value={scope}
            disabled={!editable}
            onChange={(event) => {
              clearChallenge();
              setScope(event.target.value as EventScope);
            }}
          >
            <option value="personal">Personal</option>
            <option value="selected">Selected people</option>
            <option value="family">Whole family</option>
          </select>
        </label>
        <label>
          Starts
          <input
            type={request.proposal.time.all_day ? "date" : "datetime-local"}
            value={start}
            disabled={!editable}
            onChange={(event) => {
              clearChallenge();
              setStart(event.target.value);
            }}
          />
        </label>
        <label>
          Ends
          <input
            type={request.proposal.time.all_day ? "date" : "datetime-local"}
            value={end}
            disabled={!editable}
            onChange={(event) => {
              clearChallenge();
              setEnd(event.target.value);
            }}
          />
        </label>
        {scope === "selected" && editable ? (
          <fieldset className="calendar-form-grid__wide">
            <legend>People to include</legend>
            {members
              .filter(({ can_view }) => can_view)
              .map((member) => (
                <label key={member.id}>
                  <input
                    type="checkbox"
                    checked={suggestedMemberIds.includes(member.id)}
                    disabled={member.id === request.requester_member.id}
                    onChange={(event) => {
                      clearChallenge();
                      setSuggestedMemberIds((current) =>
                        event.target.checked
                          ? [...new Set([...current, member.id])]
                          : current.filter((id) => id !== member.id),
                      );
                    }}
                  />{" "}
                  {member.display_name}
                </label>
              ))}
          </fieldset>
        ) : null}
        {request.allowed_actions.includes("revise") && canWrite ? (
          <label className="calendar-form-grid__wide">
            Note to approver
            <textarea
              value={note}
              onChange={(event) => {
                clearChallenge();
                setNote(event.target.value);
              }}
            />
          </label>
        ) : null}
        {request.allowed_actions.includes("decide") && canManage ? (
          <label className="calendar-form-grid__wide">
            Decision note
            <textarea
              value={decisionNote}
              onChange={(event) => {
                clearChallenge();
                setDecisionNote(event.target.value);
              }}
              placeholder="Required when suggesting a change"
            />
          </label>
        ) : null}
      </div>
      {conflictReview?.requestId === request.id &&
      conflictReview.requestVersion === request.version ? (
        <section className="calendar-callout calendar-callout--warning">
          <h3>Conflict review required</h3>
          <ul>
            {conflictReview.conflicts.map((conflict, index) => (
              <li
                key={`${conflict.subject_kind}:${conflict.subject_id ?? index}:${conflict.start}`}
              >
                {conflict.label} · {conflict.reason.replace("_", " ")} ·{" "}
                {conflict.start.replace("T", " ")}–
                {conflict.end.replace("T", " ")}
              </li>
            ))}
          </ul>
          {conflictReview.alternatives.length > 0 ? (
            <div>
              <p>Available alternatives:</p>
              {conflictReview.alternatives.slice(0, 3).map((alternative) => (
                <button
                  type="button"
                  key={`${alternative.start}:${alternative.end}`}
                  onClick={() => {
                    onClearConflictReview();
                    setStart(alternative.start);
                    setEnd(alternative.end);
                  }}
                >
                  Use {alternative.start.replace("T", " ")}
                </button>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            className="calendar-primary-button"
            disabled={busy}
            onClick={() =>
              onDecision(
                conflictReview.decision,
                conflictReview.publishedEvent,
                conflictReview.decisionNote,
                conflictReview.token,
              )
            }
          >
            Acknowledge conflict and approve
          </button>
        </section>
      ) : null}
      <footer className="calendar-dialog__actions">
        {request.allowed_actions.includes("withdraw") && canWrite ? (
          <button type="button" disabled={busy} onClick={onWithdraw}>
            Withdraw request
          </button>
        ) : null}
        {request.allowed_actions.includes("revise") && canWrite ? (
          <button
            type="button"
            disabled={busy || !title.trim() || !start || !end}
            onClick={() => onRevise(editedProposal, note.trim() || undefined)}
          >
            Resubmit request
          </button>
        ) : null}
        {request.allowed_actions.includes("decide") && canManage ? (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecision("decline", undefined, noteValue)}
            >
              Decline
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecision("suggest_change", undefined, noteValue)}
            >
              Suggest a change
            </button>
            <button
              type="button"
              disabled={busy || !title.trim() || !start || !end}
              onClick={() =>
                onDecision("edit_and_approve", publishedEvent, noteValue)
              }
            >
              Edit & approve
            </button>
            <button
              type="button"
              className="calendar-primary-button"
              disabled={busy}
              onClick={() => onDecision("approve", undefined, noteValue)}
            >
              Approve
            </button>
          </>
        ) : null}
      </footer>
    </CalendarDialog>
  );
}
