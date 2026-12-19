import { useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  CalendarMember,
  CalendarTrashRestore,
} from "@family-manager/family-api/models";

import { useTheme } from "../../../theme/ThemeContext";
import { EditorAdvancedDetails } from "./EditorAdvancedDetails";
import { EditorBasics } from "./EditorBasics";
import { EditorButton, EditorInteractionLock, Notice } from "./EditorControls";
import { CalendarEditorActions } from "./CalendarEditorActions";
import { EditorReadOnly } from "./EditorReadOnly";
import { EditorResources } from "./EditorResources";
import { EditorScheduling } from "./EditorScheduling";
import { PersonalTemplates } from "./PersonalTemplates";
import { calendarEditorSessionKey } from "./editorSessionIdentity";
import { createEditorStyles } from "./styles";
import { useCalendarEditor } from "./useCalendarEditor";

export type CalendarEditorMode =
  | { kind: "create"; seed: CalendarEditorSeed }
  | { kind: "edit"; eventId: string; originalOccurrenceKey?: string };

export type CalendarEditorSeed = {
  date: string;
  startLocal?: string;
  endLocal?: string;
  allDay?: boolean;
  memberIds?: string[];
  attendanceStudentMemberIds?: string[];
};

export type CalendarEditorResult = {
  eventId: string;
  originalOccurrenceKey?: string;
  affectedDates: string[];
  deleted?: {
    restore: CalendarTrashRestore;
    recoverableUntil: string;
  };
};

export type CalendarEventEditorProps = {
  mode: CalendarEditorMode;
  members: CalendarMember[];
  timezone: string;
  canManage: boolean;
  writeLocked?: boolean;
  onClose(): void;
  onSaved(result: CalendarEditorResult): void;
  onOpenAttendance?(input: {
    childId: string;
    date: string;
    eventId?: string;
    returnOccurrenceKey?: string;
  }): void;
};

export function CalendarEventEditor(
  props: CalendarEventEditorProps,
): JSX.Element {
  return (
    <CalendarEventEditorSession
      key={calendarEditorSessionKey(props)}
      {...props}
    />
  );
}

function CalendarEventEditorSession(
  props: CalendarEventEditorProps,
): JSX.Element {
  const { definition } = useTheme();
  const styles = useMemo(
    () => createEditorStyles(definition.colors),
    [definition.colors],
  );
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [schedulingOpen, setSchedulingOpen] = useState(false);
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const editor = useCalendarEditor(props);
  const writeLocked = props.writeLocked === true;
  const {
    availability,
    availabilityLoading,
    busy,
    canEdit,
    catalogs,
    dirty,
    draft,
    error,
    event,
    fieldErrors,
    hasBlockingConflict,
    isChild,
    loading,
    mutation,
    overlapAcknowledged,
    recurrenceImpact,
    recurrencePreview,
    self,
    stale,
  } = editor;

  function requestClose() {
    if (busy) return;
    if (!dirty) {
      props.onClose();
      return;
    }
    Alert.alert(
      "Discard unsaved changes?",
      "Your event changes have not been saved.",
      [
        { text: "Keep editing", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: props.onClose },
      ],
    );
  }

  const requestAction =
    event?.allowed_actions.includes("request_change") === true;
  const canEditProposal = canEdit || Boolean(isChild && requestAction);
  const promotingPersonalPlan = Boolean(
    isChild && requestAction && event?.scope === "personal",
  );
  const title = promotingPersonalPlan
    ? "Share personal plan"
    : props.mode.kind === "create"
      ? "Add an event"
      : canEdit
        ? "Edit event"
        : "Event details";
  const canEditDisplay =
    canEdit &&
    self?.kind === "parent" &&
    (props.mode.kind === "create" ||
      event?.allowed_actions.includes("manage_display") === true);
  const canEditSchool =
    canEdit &&
    self?.kind === "parent" &&
    catalogs.access.homeschoolManage &&
    (props.mode.kind === "create" ||
      event?.allowed_actions.includes("manage_school_link") === true);
  const canEditPrivate =
    props.mode.kind === "create" ||
    Boolean(
      event &&
      self?.id === event.created_by_member_id &&
      draft.privateFieldsAvailable,
    );

  return (
    <Modal
      animationType="slide"
      onRequestClose={requestClose}
      presentationStyle="overFullScreen"
      transparent
      visible
    >
      <View
        accessibilityViewIsModal
        importantForAccessibility="yes"
        style={[
          styles.frame,
          {
            paddingTop: insets.top + 8,
            paddingBottom: insets.bottom + 8,
            paddingLeft: insets.left + 10,
            paddingRight: insets.right + 10,
          },
        ]}
      >
        <View
          style={[
            styles.sheet,
            { height: Math.max(1, height - insets.top - insets.bottom - 16) },
          ]}
        >
          <View style={styles.header}>
            <View style={styles.grow}>
              <Text style={styles.eyebrow}>Calendar event</Text>
              <Text accessibilityRole="header" style={styles.title}>
                {title}
              </Text>
            </View>
            <Pressable
              accessibilityLabel="Close event editor"
              accessibilityRole="button"
              disabled={busy}
              onPress={requestClose}
              style={styles.close}
            >
              <Text style={styles.closeText}>×</Text>
            </Pressable>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            ref={scroll}
            contentContainerStyle={styles.scrollContent}
          >
            {loading ? (
              <View accessibilityLiveRegion="polite" style={styles.loading}>
                <ActivityIndicator
                  color={definition.colors.primary}
                  size="large"
                />
                <Text style={styles.muted}>Opening event…</Text>
              </View>
            ) : null}

            {!loading && !event && props.mode.kind === "edit" ? (
              <Notice
                styles={styles}
                title="Could not open this event"
                tone="error"
              >
                <Text style={styles.noticeText}>
                  {error ?? "The event is unavailable."}
                </Text>
                <EditorButton
                  label="Try again"
                  onPress={() => void editor.load()}
                  styles={styles}
                  variant="secondary"
                />
              </Notice>
            ) : null}

            {!loading && (props.mode.kind === "create" || event) ? (
              <>
                {stale ? (
                  <Notice
                    styles={styles}
                    title="This event changed"
                    tone="error"
                  >
                    <Text style={styles.noticeText}>
                      Reload the current event before making another change.
                      Your draft remains visible until you choose.
                    </Text>
                    <EditorButton
                      label="Reload current event"
                      onPress={() => void editor.load()}
                      styles={styles}
                      variant="secondary"
                    />
                  </Notice>
                ) : null}
                {error ? (
                  <Notice
                    styles={styles}
                    title="Could not complete that action"
                    tone="error"
                  >
                    <Text style={styles.noticeText}>{error}</Text>
                  </Notice>
                ) : null}

                {writeLocked ? (
                  <Notice styles={styles} title="Calendar is refreshing">
                    <Text style={styles.noticeText}>
                      Your draft is kept here. Actions return after access and
                      the current range are verified.
                    </Text>
                  </Notice>
                ) : null}

                {canEditProposal ? (
                  <EditorInteractionLock locked={writeLocked}>
                    <EditorBasics
                      draft={draft}
                      errors={fieldErrors}
                      members={props.members}
                      onChange={editor.setDraft}
                      personalOwnerMemberId={event?.created_by_member_id}
                      sharingProposal={Boolean(
                        isChild &&
                        (requestAction || props.mode.kind === "create"),
                      )}
                      schedulingMembers={
                        isChild
                          ? props.members.filter((member) => member.is_self)
                          : props.members
                      }
                      styles={styles}
                    />
                    {props.mode.kind === "create" ? (
                      <PersonalTemplates
                        draft={draft}
                        locked={busy || stale || writeLocked}
                        onApply={editor.applyTemplate}
                        styles={styles}
                      />
                    ) : null}
                    <EditorScheduling
                      availability={availability}
                      availabilityLoading={availabilityLoading}
                      busy={busy}
                      draft={draft}
                      eventIsRecurring={
                        event?.recurrence !== null &&
                        event?.recurrence !== undefined
                      }
                      expanded={schedulingOpen}
                      hasBlockingConflict={hasBlockingConflict}
                      impact={recurrenceImpact}
                      members={isChild ? [] : props.members}
                      onAcknowledge={() =>
                        editor.setOverlapAcknowledged(!overlapAcknowledged)
                      }
                      onChange={editor.setDraft}
                      onCheckAvailability={() =>
                        void editor.checkAvailability()
                      }
                      onPreviewImpact={() => void editor.previewImpact()}
                      onPreviewRecurrence={() =>
                        void editor.previewRecurrence()
                      }
                      onToggle={() => setSchedulingOpen((open) => !open)}
                      overlapAcknowledged={overlapAcknowledged}
                      preview={recurrencePreview}
                      resourceEditor={
                        <EditorResources
                          busy={catalogs.resourceBusy}
                          draft={draft}
                          error={catalogs.resourceError}
                          loading={catalogs.resourcesLoading}
                          onChange={editor.setDraft}
                          onCreate={catalogs.createResource}
                          onRename={catalogs.renameResource}
                          onRetire={catalogs.retireResource}
                          ready={catalogs.resourcesReady}
                          resources={catalogs.resources}
                          styles={styles}
                        />
                      }
                      resourcesOpen={resourcesOpen}
                      resources={catalogs.resources}
                      onToggleResources={
                        self?.kind === "parent"
                          ? () => {
                              const next = !resourcesOpen;
                              setResourcesOpen(next);
                              if (next) void catalogs.loadResources();
                            }
                          : undefined
                      }
                      styles={styles}
                    />
                    <EditorAdvancedDetails
                      canEditDisplay={canEditDisplay}
                      canEditPrivate={canEditPrivate}
                      canEditSchool={canEditSchool}
                      catalogAccess={catalogs.access}
                      catalogErrors={catalogs.catalogErrors}
                      catalogLoading={catalogs.detailsLoading}
                      catalogReady={catalogs.detailsReady}
                      draft={draft}
                      errors={fieldErrors}
                      event={event}
                      expanded={detailsOpen}
                      members={props.members}
                      onChange={editor.setDraft}
                      onOpenAttendance={props.onOpenAttendance}
                      onToggle={() => {
                        const next = !detailsOpen;
                        setDetailsOpen(next);
                        if (next)
                          void catalogs.loadDetails(draft, props.members);
                      }}
                      schoolAvailable={
                        catalogs.detailsReady &&
                        catalogs.access.homeschoolManage
                      }
                      sourceOptions={catalogs.sourceOptions}
                      styles={styles}
                      subjects={catalogs.subjects}
                    />
                  </EditorInteractionLock>
                ) : event ? (
                  <EditorReadOnly
                    event={event}
                    members={props.members}
                    styles={styles}
                  />
                ) : null}

                <CalendarEditorActions
                  busy={busy}
                  canEdit={canEdit}
                  draft={draft}
                  event={event}
                  isChild={Boolean(isChild)}
                  mode={props.mode}
                  mutation={mutation}
                  onClose={requestClose}
                  onSave={editor.save}
                  onSubmitRequest={editor.submitRequest}
                  requestAction={requestAction}
                  stale={stale}
                  styles={styles}
                  writeLocked={writeLocked}
                />
              </>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
