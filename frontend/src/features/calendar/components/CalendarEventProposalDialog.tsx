import type { CalendarMember } from "@family-manager/family-api";
import { useState, type FormEvent, type ReactElement } from "react";

import {
  CheckboxField,
  FormField,
  Select,
  TextArea,
  TextInput,
} from "../../../ui";
import { useCalendarEventProposal } from "../hooks/useCalendarEventProposal";
import {
  buildCalendarEventProposal,
  initialCalendarEventProposal,
  proposalRoster,
  type CalendarEventProposalDraft,
  type CalendarEventProposalErrors,
} from "../lib/calendarEventProposal";
import { CalendarDialog } from "./CalendarDialog";

type Props = {
  members: CalendarMember[];
  timezone: string;
  initialDate: string;
  sessionKey: string;
  onClose: () => void;
  onCreated: () => Promise<unknown> | unknown;
  onAccessLoss: () => void;
};

function FieldError({ value }: { value?: string }): ReactElement | null {
  return value ? (
    <span className="calendar-editor__field-error">{value}</span>
  ) : null;
}

export function CalendarEventProposalDialog({
  members,
  timezone,
  initialDate,
  sessionKey,
  onClose,
  onCreated,
  onAccessLoss,
}: Props): ReactElement {
  const [roster] = useState(() => proposalRoster(members));
  const self = roster.find(({ is_self }) => is_self);
  const [draft, setDraft] = useState<CalendarEventProposalDraft>(() =>
    initialCalendarEventProposal(initialDate, self?.id),
  );
  const [errors, setErrors] = useState<CalendarEventProposalErrors>({});
  const submission = useCalendarEventProposal({
    sessionKey,
    onAccessLoss,
    onCreated,
    onSuccess: onClose,
  });

  function patch(changes: Partial<CalendarEventProposalDraft>): void {
    setDraft((current) => ({ ...current, ...changes }));
    setErrors({});
  }

  function toggleMember(memberId: string): void {
    if (memberId === self?.id) return;
    patch({
      selectedMemberIds: draft.selectedMemberIds.includes(memberId)
        ? draft.selectedMemberIds.filter((id) => id !== memberId)
        : [...draft.selectedMemberIds, memberId],
    });
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (submission.busy) return;
    const result = buildCalendarEventProposal(draft, roster, timezone);
    if (result.errors) {
      setErrors(result.errors);
      return;
    }
    void submission.submit(result.input);
  }

  return (
    <CalendarDialog
      title="Propose an event"
      eyebrow="New idea"
      dismissDisabled={submission.busy}
      onClose={onClose}
    >
      <p className="calendar-rail-quiet">
        Send an idea for parent approval. This does not save a personal plan or
        create an event yet.
      </p>
      <form
        className="calendar-form-stack"
        onSubmit={submit}
        aria-busy={submission.busy}
        noValidate
      >
        <FormField label="Title">
          <TextInput
            autoComplete="off"
            maxLength={255}
            value={draft.title}
            disabled={submission.busy}
            aria-invalid={Boolean(errors.title)}
            onChange={(event) => patch({ title: event.target.value })}
          />
          <FieldError value={errors.title} />
        </FormField>

        <div className="calendar-settings-grid">
          <FormField label="Day">
            <TextInput
              type="date"
              value={draft.date}
              disabled={submission.busy}
              aria-invalid={Boolean(errors.date)}
              onChange={(event) => patch({ date: event.target.value })}
            />
            <FieldError value={errors.date} />
          </FormField>
          <FormField label="Starts">
            <TextInput
              type="time"
              value={draft.startTime}
              disabled={submission.busy}
              aria-invalid={Boolean(errors.time)}
              onChange={(event) => patch({ startTime: event.target.value })}
            />
            <FieldError value={errors.time} />
          </FormField>
          <FormField label="Duration (minutes)">
            <TextInput
              type="number"
              min={5}
              max={10_080}
              step={5}
              inputMode="numeric"
              value={draft.durationMinutes}
              disabled={submission.busy}
              aria-invalid={Boolean(errors.duration)}
              onChange={(event) =>
                patch({ durationMinutes: event.target.value })
              }
            />
            <FieldError value={errors.duration} />
          </FormField>
        </div>
        <p className="calendar-rail-quiet">
          Household time zone: {timezone}. Times stay on this local clock.
        </p>

        <details className="calendar-editor__nested-details">
          <summary>Daylight-saving time choice</summary>
          <p className="calendar-rail-quiet">
            Choose Later only when the local clock time happens twice.
          </p>
          <div className="calendar-settings-grid">
            <FormField label="Start clock occurrence">
              <Select
                value={draft.startOffsetChoice}
                disabled={submission.busy}
                onChange={(event) =>
                  patch({
                    startOffsetChoice: event.target.value as
                      | "earlier"
                      | "later",
                  })
                }
              >
                <option value="earlier">Earlier</option>
                <option value="later">Later</option>
              </Select>
            </FormField>
            <FormField label="End clock occurrence">
              <Select
                value={draft.endOffsetChoice}
                disabled={submission.busy}
                onChange={(event) =>
                  patch({
                    endOffsetChoice: event.target.value as "earlier" | "later",
                  })
                }
              >
                <option value="earlier">Earlier</option>
                <option value="later">Later</option>
              </Select>
            </FormField>
          </div>
        </details>

        <fieldset>
          <legend>Who is this idea for?</legend>
          <label>
            <input
              type="radio"
              name="proposal-audience"
              checked={draft.audience === "everyone"}
              disabled={submission.busy}
              onChange={() => patch({ audience: "everyone" })}
            />{" "}
            Everyone
          </label>
          <label>
            <input
              type="radio"
              name="proposal-audience"
              checked={draft.audience === "selected"}
              disabled={submission.busy}
              onChange={() => patch({ audience: "selected" })}
            />{" "}
            Selected people
          </label>
          {draft.audience === "selected" ? (
            <div className="calendar-form-stack">
              {roster.map((member) => (
                <CheckboxField
                  key={member.id}
                  label={`${member.display_name}${member.is_self ? " (you)" : ""}`}
                  checked={draft.selectedMemberIds.includes(member.id)}
                  disabled={submission.busy || member.is_self}
                  onChange={() => toggleMember(member.id)}
                />
              ))}
            </div>
          ) : (
            <p className="calendar-rail-quiet">
              Everyone in the permitted household roster will be suggested.
            </p>
          )}
          <FieldError value={errors.audience} />
          <FieldError value={errors.roster} />
          <p className="calendar-rail-quiet">
            Only permitted names are shown here. Other people’s schedules are
            not loaded.
          </p>
        </fieldset>

        <CheckboxField
          label="Ride needed"
          checked={draft.needsRide}
          disabled={submission.busy}
          onChange={(event) => patch({ needsRide: event.target.checked })}
        />
        <FormField label="Private note for parents">
          <TextArea
            aria-label="Private note for parents"
            rows={3}
            maxLength={4000}
            value={draft.requesterNote}
            disabled={submission.busy}
            onChange={(event) => patch({ requesterNote: event.target.value })}
          />
          <span className="calendar-rail-quiet">
            Only you and managing parents can read this note.
          </span>
        </FormField>

        {submission.error ? (
          <div
            className="calendar-editor__error-summary"
            role="alert"
            aria-label="Proposal could not be sent"
          >
            {submission.error} Your draft is still here; try again.
          </div>
        ) : null}
        <footer className="calendar-dialog__actions">
          <button type="button" disabled={submission.busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="calendar-primary-button"
            disabled={submission.busy || !self}
          >
            {submission.busy ? "Sending…" : "Send proposal"}
          </button>
        </footer>
      </form>
    </CalendarDialog>
  );
}
