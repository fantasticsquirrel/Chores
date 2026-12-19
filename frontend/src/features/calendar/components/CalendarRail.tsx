import type {
  CalendarMember,
  CalendarRequest,
  CalendarSourceSummary,
  SavedCalendarView,
} from "@family-manager/family-api";
import { useEffect, useState, type ReactElement } from "react";

import { CalendarEventProposalDialog } from "./CalendarEventProposalDialog";

type CalendarRailProps = {
  requests: CalendarRequest[];
  views: SavedCalendarView[];
  sources: CalendarSourceSummary[];
  members: CalendarMember[];
  timezone: string;
  proposalDate: string;
  proposalSessionKey: string;
  canManage: boolean;
  canWrite: boolean;
  canProposeEvent: boolean;
  busyRequestId: string | null;
  onApplyView: (view: SavedCalendarView) => void;
  onDeleteView: (view: SavedCalendarView) => void;
  onReviewRequest: (request: CalendarRequest) => void;
  onRequestDecision: (
    request: CalendarRequest,
    decision: "approve" | "suggest_change" | "decline",
  ) => void;
  onWithdrawRequest: (request: CalendarRequest) => void;
  onProposalCreated: () => Promise<unknown> | unknown;
  onProposalAccessLoss: () => void;
  onOpenSettings: () => void;
  onOpenDisplay: () => void;
};

export function CalendarRail({
  requests,
  views,
  sources,
  members,
  timezone,
  proposalDate,
  proposalSessionKey,
  canManage,
  canWrite,
  canProposeEvent,
  busyRequestId,
  onApplyView,
  onDeleteView,
  onReviewRequest,
  onRequestDecision,
  onWithdrawRequest,
  onProposalCreated,
  onProposalAccessLoss,
  onOpenSettings,
  onOpenDisplay,
}: CalendarRailProps): ReactElement {
  const [proposalOpen, setProposalOpen] = useState(false);

  useEffect(() => setProposalOpen(false), [proposalSessionKey]);
  useEffect(() => {
    if (!canProposeEvent) setProposalOpen(false);
  }, [canProposeEvent]);

  return (
    <aside className="calendar-rail" aria-label="Calendar details">
      <section className="calendar-rail-card">
        <div className="calendar-rail-card__head">
          <h2>Requests</h2>
          <span>{requests.length} pending</span>
        </div>
        {canProposeEvent ? (
          <button
            type="button"
            className="calendar-primary-button"
            onClick={() => setProposalOpen(true)}
          >
            Propose an event
          </button>
        ) : null}
        {requests.length === 0 ? (
          <p className="calendar-rail-quiet">
            No plans are waiting for a decision.
          </p>
        ) : (
          requests.map((request) => (
            <article className="calendar-request" key={request.id}>
              <p className="calendar-mini-kicker">
                {request.requester_member.display_name} ·{" "}
                {request.proposal.needs_ride ? "Ride needed" : "No ride needed"}
              </p>
              <button
                type="button"
                className="calendar-text-button calendar-request__title"
                onClick={() => onReviewRequest(request)}
              >
                {request.proposal.title}
              </button>
              <p>
                {request.proposal.time.start.replace("T", " ")} ·{" "}
                {request.proposal.requested_scope}
              </p>
              <div className="calendar-request__actions">
                {request.allowed_actions.includes("decide") && canManage ? (
                  <>
                    <button
                      type="button"
                      disabled={busyRequestId === request.id}
                      onClick={() => onRequestDecision(request, "approve")}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyRequestId === request.id}
                      onClick={() =>
                        onRequestDecision(request, "suggest_change")
                      }
                    >
                      Suggest
                    </button>
                    <button
                      type="button"
                      disabled={busyRequestId === request.id}
                      onClick={() => onRequestDecision(request, "decline")}
                    >
                      Decline
                    </button>
                  </>
                ) : null}
                {request.allowed_actions.includes("withdraw") && canWrite ? (
                  <button
                    type="button"
                    disabled={busyRequestId === request.id}
                    onClick={() => onWithdrawRequest(request)}
                  >
                    Withdraw
                  </button>
                ) : null}
              </div>
            </article>
          ))
        )}
      </section>
      <section className="calendar-rail-card">
        <div className="calendar-rail-card__head">
          <h2>Saved views</h2>
        </div>
        {views.length === 0 ? (
          <p className="calendar-rail-quiet">
            Save the people, layers and view you use together.
          </p>
        ) : (
          <div className="calendar-saved-views">
            {views.map((view) => (
              <div className="calendar-saved-view" key={view.id}>
                <button type="button" onClick={() => onApplyView(view)}>
                  {view.name}
                  <span>{view.mode}</span>
                </button>
                {canWrite ? (
                  <button
                    type="button"
                    aria-label={`Delete saved view ${view.name}`}
                    onClick={() => onDeleteView(view)}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="calendar-rail-card">
        <div className="calendar-rail-card__head">
          <h2>Sources</h2>
        </div>
        <ul className="calendar-source-list">
          {sources.map((source) => (
            <li key={source.layer}>
              <span className={`calendar-source-status is-${source.status}`} />{" "}
              <strong>{source.layer}</strong>
              <span>
                {source.count} · {source.status}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="calendar-rail-card calendar-rail-card--links">
        <button
          type="button"
          className="calendar-text-button"
          onClick={onOpenSettings}
        >
          Calendar settings
        </button>
        {canManage ? (
          <button
            type="button"
            className="calendar-text-button"
            onClick={onOpenDisplay}
          >
            Display controls
          </button>
        ) : null}
      </section>
      {proposalOpen && canProposeEvent ? (
        <CalendarEventProposalDialog
          members={members}
          timezone={timezone}
          initialDate={proposalDate}
          sessionKey={proposalSessionKey}
          onClose={() => setProposalOpen(false)}
          onCreated={onProposalCreated}
          onAccessLoss={onProposalAccessLoss}
        />
      ) : null}
    </aside>
  );
}
