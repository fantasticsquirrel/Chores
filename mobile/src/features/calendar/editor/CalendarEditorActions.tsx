import type {
  CalendarEvent,
  EventRsvpStatus,
} from "@family-manager/family-api/models";
import { useState } from "react";
import { Alert, Text, View } from "react-native";

import type { CalendarEditorMode } from "./CalendarEventEditor";
import { EditorButton, EditorField } from "./EditorControls";
import type { CalendarEditorDraft } from "./editorState";
import type { createEditorStyles } from "./styles";

type Mutation = {
  duplicate(copy: { title: string; start: string; end: string }): Promise<void>;
  cancel(): Promise<void>;
  restore(): Promise<void>;
  remove(): Promise<void>;
  rsvp(response: EventRsvpStatus): Promise<void>;
};

type Props = {
  busy: boolean;
  canEdit: boolean;
  draft: CalendarEditorDraft;
  event: CalendarEvent | null;
  isChild: boolean;
  mode: CalendarEditorMode;
  mutation: Mutation;
  requestAction: boolean;
  stale: boolean;
  writeLocked: boolean;
  styles: ReturnType<typeof createEditorStyles>;
  onClose(): void;
  onSave(personal: boolean): Promise<void>;
  onSubmitRequest(
    kind: "new_event" | "promote_event" | "change_event",
  ): Promise<void>;
};

function confirmAction(
  title: string,
  message: string,
  actionLabel: string,
  action: () => void,
) {
  Alert.alert(title, message, [
    { text: "Keep event", style: "cancel" },
    { text: actionLabel, style: "destructive", onPress: action },
  ]);
}

export function CalendarEditorActions(p: Props) {
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [copy, setCopy] = useState({ title: "", start: "", end: "" });
  const { event, styles } = p;
  return (
    <View style={styles.footer}>
      {event?.allowed_actions.includes("rsvp") ? (
        <>
          <Text style={styles.label}>Your response</Text>
          <View style={styles.rowWrap}>
            {(["going", "maybe", "declined"] as const).map((response) => (
              <EditorButton
                key={response}
                disabled={p.busy || p.writeLocked}
                label={
                  response === "going"
                    ? "Going"
                    : response === "maybe"
                      ? "Maybe"
                      : "Can’t go"
                }
                onPress={() => void p.mutation.rsvp(response)}
                styles={styles}
                variant="secondary"
              />
            ))}
          </View>
        </>
      ) : null}
      {p.canEdit && p.isChild && p.mode.kind === "create" ? (
        <>
          <EditorButton
            disabled={p.busy || p.stale || p.writeLocked}
            label={p.busy ? "Saving…" : "Save for me"}
            onPress={() => void p.onSave(true)}
            styles={styles}
          />
          <EditorButton
            disabled={p.busy || p.stale || p.writeLocked}
            label="Ask to share"
            onPress={() => void p.onSubmitRequest("new_event")}
            styles={styles}
            variant="secondary"
          />
        </>
      ) : p.canEdit ? (
        <EditorButton
          disabled={p.busy || p.stale || p.writeLocked}
          label={
            p.busy
              ? "Saving…"
              : p.mode.kind === "create"
                ? "Save event"
                : "Save changes"
          }
          onPress={() => void p.onSave(p.isChild)}
          styles={styles}
        />
      ) : null}
      {p.requestAction ? (
        <EditorButton
          disabled={p.busy || p.stale || p.writeLocked}
          label={
            event?.scope === "personal"
              ? "Ask parents to share"
              : "Request a change"
          }
          onPress={() =>
            void p.onSubmitRequest(
              event?.scope === "personal" ? "promote_event" : "change_event",
            )
          }
          styles={styles}
          variant="secondary"
        />
      ) : null}
      {event?.allowed_actions.includes("duplicate") ? (
        duplicateOpen ? (
          <View style={styles.section}>
            <Text style={styles.sectionHeader}>Duplicate event</Text>
            <Text style={styles.sectionHelp}>
              The copy starts with this event’s details but no replies,
              decisions, delivery history, reminders or external identifiers.
            </Text>
            <EditorField
              disabled={p.writeLocked}
              label="Copy title"
              onChange={(title) => setCopy((old) => ({ ...old, title }))}
              styles={styles}
              value={copy.title}
            />
            <EditorField
              disabled={p.writeLocked}
              label="Copy starts"
              onChange={(start) => setCopy((old) => ({ ...old, start }))}
              styles={styles}
              value={copy.start}
            />
            <EditorField
              disabled={p.writeLocked}
              label="Copy ends"
              onChange={(end) => setCopy((old) => ({ ...old, end }))}
              styles={styles}
              value={copy.end}
            />
            <EditorButton
              disabled={
                p.busy ||
                p.writeLocked ||
                !copy.title.trim() ||
                !copy.start ||
                copy.end <= copy.start
              }
              label="Create duplicate"
              onPress={() => void p.mutation.duplicate(copy)}
              styles={styles}
            />
            <EditorButton
              label="Cancel duplicate"
              onPress={() => setDuplicateOpen(false)}
              styles={styles}
              variant="secondary"
            />
          </View>
        ) : (
          <EditorButton
            disabled={p.busy || p.writeLocked}
            label="Duplicate event"
            onPress={() => {
              setCopy({
                title: `${event.title} copy`,
                start: event.time.start,
                end: event.time.end,
              });
              setDuplicateOpen(true);
            }}
            styles={styles}
            variant="secondary"
          />
        )
      ) : null}
      {event?.allowed_actions.includes("cancel") ? (
        <EditorButton
          disabled={p.busy || p.writeLocked}
          label="Cancel event"
          onPress={() =>
            confirmAction(
              "Cancel this event?",
              "Participants will see that it was cancelled.",
              "Cancel event",
              () => void p.mutation.cancel(),
            )
          }
          styles={styles}
          variant="danger"
        />
      ) : null}
      {event?.allowed_actions.includes("restore") ? (
        <EditorButton
          disabled={p.busy || p.writeLocked}
          label="Restore event"
          onPress={() => void p.mutation.restore()}
          styles={styles}
          variant="secondary"
        />
      ) : null}
      {event?.allowed_actions.includes("delete") ? (
        <EditorButton
          disabled={p.busy || p.writeLocked}
          label="Move to trash"
          onPress={() =>
            confirmAction(
              "Move event to trash?",
              `${p.draft.editScope === "occurrence" ? "This event" : p.draft.editScope === "following" ? "This and following events" : "The entire series"} can be restored by authorized organizers for 30 days.`,
              "Move to trash",
              () => void p.mutation.remove(),
            )
          }
          styles={styles}
          variant="danger"
        />
      ) : null}
      <EditorButton
        disabled={p.busy}
        label="Close"
        onPress={p.onClose}
        styles={styles}
        variant="secondary"
      />
    </View>
  );
}
