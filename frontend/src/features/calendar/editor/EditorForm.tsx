import type { AvailabilityResponse } from "@family-manager/family-api";
import type { FormEvent, ReactElement, RefObject } from "react";

import { Button } from "../../../ui";
import { DetailsFields } from "./DetailsFields";
import type { EditorCatalogs } from "./catalogTypes";
import type { EditorState } from "./editorState";
import { EventBasics } from "./EventBasics";
import { PeopleAudience } from "./PeopleAudience";
import { PersonalTemplates } from "./PersonalTemplates";
import { AvailabilityStatus } from "./AvailabilityStatus";
import { RecurrenceFields } from "./RecurrenceFields";
import { SchedulingFields } from "./SchedulingFields";
import type {
  CalendarEditorSubmit,
  CalendarEventEditorProps,
  RecurrencePreview,
} from "./types";

type Props = {
  editor: CalendarEventEditorProps;
  state: EditorState;
  catalogs: EditorCatalogs;
  errors: Record<string, string>;
  activityLocked: boolean;
  writeLocked: boolean;
  availability: AvailabilityResponse | null;
  checking: boolean;
  checkError: string | null;
  conflictsAcknowledged: boolean;
  preview: RecurrencePreview | null;
  previewing: boolean;
  previewError: string | null;
  recurrenceImpact: {
    value: {
      affected_dates: string[];
      exception_count: number;
      reminder_count: number;
    } | null;
    loading: boolean;
    error: string | null;
  };
  localError: string | null;
  alertRef: RefObject<HTMLDivElement>;
  confirmDelete: boolean;
  onPatch: (changes: Partial<EditorState>) => void;
  onApplyTemplate: Parameters<typeof PersonalTemplates>[0]["onApply"];
  onSubmit: (
    action?: CalendarEditorSubmit["request_action"],
    liveState?: Pick<EditorState, "tags">,
  ) => void;
  onDelete: () => void;
  onSetConfirmDelete: (value: boolean) => void;
  onCheck: () => void;
  onAcknowledgeConflicts: (acknowledged: boolean) => void;
  onApplyAlternative: (start: string, end: string, timezone: string) => void;
};

function saveLabel(context: CalendarEventEditorProps["context"]): string {
  if (context.mode === "edit") return "Save changes";
  if (context.mode === "duplicate") return "Duplicate event";
  if (context.mode === "request" && context.can_manage) return "Edit & approve";
  return "Create event";
}

export function EditorForm({
  editor,
  state,
  catalogs,
  errors,
  activityLocked,
  writeLocked,
  availability,
  checking,
  checkError,
  conflictsAcknowledged,
  preview,
  previewing,
  previewError,
  recurrenceImpact,
  localError,
  alertRef,
  confirmDelete,
  onPatch,
  onApplyTemplate,
  onSubmit,
  onDelete,
  onSetConfirmDelete,
  onCheck,
  onAcknowledgeConflicts,
  onApplyAlternative,
}: Props): ReactElement {
  const { context } = editor;
  const proposalAudience =
    context.actor_kind === "child" &&
    (context.mode === "create" || context.mode === "request");
  const directPersonalOnly =
    context.actor_kind === "child" && !proposalAudience;

  function formSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const tags = new FormData(event.currentTarget).get("tags");
    onSubmit(
      context.actor_kind === "child" && context.mode === "request"
        ? "request_change"
        : undefined,
      typeof tags === "string" ? { tags } : undefined,
    );
  }

  return (
    <form onSubmit={formSubmit} noValidate>
      <fieldset disabled={writeLocked} className="calendar-editor__form-lock">
        <section className="calendar-editor__section">
          <EventBasics state={state} errors={errors} onChange={onPatch} />
        </section>
        {context.mode === "create" && context.can_manage ? (
          <PersonalTemplates
            state={state}
            locked={writeLocked}
            onApply={onApplyTemplate}
          />
        ) : null}
        <section className="calendar-editor__section">
          <PeopleAudience
            members={context.members}
            actorKind={context.actor_kind}
            personalOwnerMemberId={
              context.mode === "edit" ||
              (context.mode === "request" && context.event)
                ? context.event?.created_by_member_id
                : undefined
            }
            proposalAudience={proposalAudience}
            directPersonalOnly={directPersonalOnly}
            state={state}
            errors={errors}
            onChange={onPatch}
          />
        </section>
        <section className="calendar-editor__section">
          <label className="calendar-editor__repeat-toggle">
            <input
              type="checkbox"
              checked={state.recurrenceEnabled}
              onChange={(event) =>
                onPatch({ recurrenceEnabled: event.target.checked })
              }
            />
            <span>Repeat this event</span>
          </label>
          {state.recurrenceEnabled ? (
            <RecurrenceFields
              value={state.recurrence}
              onChange={(recurrence) => onPatch({ recurrence })}
              preview={preview}
              loading={previewing}
              error={previewError ?? errors.recurrence ?? null}
            />
          ) : null}
        </section>
        {context.event?.recurrence ? (
          <section className="calendar-editor__section">
            <fieldset className="calendar-editor__fieldset">
              <legend>Apply this edit to</legend>
              <div className="calendar-editor__choice-row">
                {(
                  [
                    ["occurrence", "Only this event"],
                    ["following", "This and following events"],
                    ["series", "Entire series"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="edit-scope"
                      checked={state.editScope === value}
                      onChange={() => onPatch({ editScope: value })}
                    />
                    {label}
                  </label>
                ))}
              </div>
              {errors.editScope ? (
                <p className="calendar-editor__field-error">
                  {errors.editScope}
                </p>
              ) : null}
              {recurrenceImpact.loading ? (
                <p role="status">Reviewing recurrence impact…</p>
              ) : recurrenceImpact.value ? (
                <p role="status">
                  This change affects{" "}
                  {recurrenceImpact.value.affected_dates.length} upcoming
                  date(s), {recurrenceImpact.value.exception_count}{" "}
                  exception(s), and {recurrenceImpact.value.reminder_count}{" "}
                  scheduled reminder(s).
                </p>
              ) : recurrenceImpact.error ? (
                <p className="calendar-editor__field-error" role="alert">
                  {recurrenceImpact.error}
                </p>
              ) : null}
            </fieldset>
          </section>
        ) : null}
        <AvailabilityStatus
          availability={availability}
          checking={checking}
          error={checkError}
          members={context.members}
        />
        <details
          className="calendar-editor__details"
          onToggle={(event) => {
            if (event.currentTarget.open && catalogs.canManageResources) {
              void catalogs.loadResources();
            }
          }}
        >
          <summary>Find a time, transport, and resources</summary>
          <SchedulingFields
            state={state}
            members={context.members}
            catalogs={catalogs}
            availability={availability}
            checking={checking}
            checkError={checkError}
            conflictsAcknowledged={conflictsAcknowledged}
            onChange={onPatch}
            onCheck={onCheck}
            onAcknowledgeConflicts={onAcknowledgeConflicts}
            onApplyAlternative={onApplyAlternative}
          />
          {errors.transport ? (
            <p className="calendar-editor__field-error">{errors.transport}</p>
          ) : null}
        </details>
        <details
          className="calendar-editor__details"
          open={Boolean(
            errors.screen || errors.school || errors.links || errors.reminders,
          )}
        >
          <summary>Reminders, private details, school, and wall</summary>
          <DetailsFields
            state={state}
            members={context.members}
            catalogs={catalogs}
            showPrivateFields={editor.private_fields_available === true}
            canManageDisplay={editor.can_manage_display === true}
            onChange={onPatch}
          />
          {["screen", "school", "links", "reminders"].map((key) =>
            errors[key] ? (
              <p className="calendar-editor__field-error" key={key}>
                {errors[key]}
              </p>
            ) : null,
          )}
        </details>
      </fieldset>

      {!context.can_manage ? (
        <p className="calendar-editor__warning">
          You can view this event, but you cannot save changes.
        </p>
      ) : null}
      {editor.write_locked && context.can_manage ? (
        <p className="calendar-editor__warning" role="status">
          Refreshing Calendar access. Your draft is kept here, but actions are
          unavailable.
        </p>
      ) : null}
      {editor.server_error || localError ? (
        <div
          ref={alertRef}
          className="calendar-editor__error-summary"
          role="alert"
          tabIndex={-1}
        >
          {editor.server_error ?? localError}
        </div>
      ) : null}
      <footer className="calendar-editor__actions">
        {editor.onDelete && context.event ? (
          confirmDelete ? (
            <div className="calendar-editor__delete-confirm" role="alertdialog">
              <span>
                Move{" "}
                {state.editScope === "occurrence"
                  ? "this event"
                  : state.editScope === "following"
                    ? "this and following events"
                    : "the entire series"}{" "}
                to Trash?
              </span>
              <Button
                type="button"
                variant="danger"
                disabled={writeLocked}
                onClick={onDelete}
              >
                Confirm delete
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => onSetConfirmDelete(false)}
              >
                Keep event
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="danger"
              disabled={writeLocked}
              onClick={() => onSetConfirmDelete(true)}
            >
              Delete
            </Button>
          )
        ) : null}
        <span className="calendar-editor__action-spacer" />
        <Button
          type="button"
          variant="secondary"
          disabled={activityLocked}
          onClick={editor.onDismiss}
        >
          Cancel
        </Button>
        {context.actor_kind === "child" && context.mode === "create" ? (
          <>
            <Button
              type="button"
              disabled={writeLocked || !context.can_manage}
              onClick={() => onSubmit("save_personal")}
            >
              Save for me
            </Button>
            <Button
              type="button"
              disabled={writeLocked || !context.can_manage}
              onClick={() => onSubmit("ask_to_share")}
            >
              Ask to share
            </Button>
          </>
        ) : (
          <Button type="submit" disabled={writeLocked || !context.can_manage}>
            {activityLocked
              ? "Saving…"
              : context.actor_kind === "child" && context.mode === "request"
                ? context.event?.scope === "personal"
                  ? "Ask to share"
                  : "Request a change"
                : saveLabel(context)}
          </Button>
        )}
      </footer>
    </form>
  );
}
