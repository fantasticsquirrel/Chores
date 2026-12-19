import { Text, View } from "react-native";
import type {
  CalendarEvent,
  CalendarMember,
  CalendarReminderChannel,
  CalendarReminderRule,
  HomeschoolSubject,
} from "@family-manager/family-api/models";

import type { CalendarEventEditorProps } from "./CalendarEventEditor";
import { EditorCatalogLinks } from "./EditorCatalogLinks";
import {
  ChoiceGroup,
  EditorButton,
  EditorField,
  ExpandableSection,
  MemberPicker,
  ToggleChip,
} from "./EditorControls";
import type { CalendarEditorDraft } from "./editorState";
import type { EditorStyles } from "./styles";
import type { EditorCatalogAccess, EditorSourceOption } from "./useEditorCatalogs";

export function EditorAdvancedDetails({
  canEditDisplay,
  canEditPrivate,
  canEditSchool,
  catalogAccess,
  catalogErrors,
  catalogLoading,
  catalogReady,
  draft,
  errors,
  event,
  expanded,
  members,
  onChange,
  onOpenAttendance,
  onToggle,
  schoolAvailable,
  sourceOptions,
  styles,
  subjects,
}: {
  canEditDisplay: boolean;
  canEditPrivate: boolean;
  canEditSchool: boolean;
  catalogAccess: EditorCatalogAccess;
  catalogErrors: string[];
  catalogLoading: boolean;
  catalogReady: boolean;
  draft: CalendarEditorDraft;
  errors: Record<string, string>;
  event: CalendarEvent | null;
  expanded: boolean;
  members: CalendarMember[];
  onChange: (update: Partial<CalendarEditorDraft> | ((old: CalendarEditorDraft) => CalendarEditorDraft)) => void;
  onOpenAttendance?: CalendarEventEditorProps["onOpenAttendance"];
  onToggle: () => void;
  schoolAvailable: boolean;
  sourceOptions: EditorSourceOption[];
  styles: EditorStyles;
  subjects: HomeschoolSubject[];
}) {
  const childParticipants = members.filter(
    (member) =>
      member.kind === "child" &&
      member.active_until === null &&
      member.can_view &&
      draft.participants.some(({ memberId }) => memberId === member.id),
  );

  function setGuestNames(value: string) {
    onChange({
      guests: value
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
        .map((name) => ({ name, role: "optional" as const })),
    });
  }

  function toggleStudent(memberId: string) {
    onChange((old) => ({
      ...old,
      schoolStudentMemberIds: old.schoolStudentMemberIds.includes(memberId)
        ? old.schoolStudentMemberIds.filter((id) => id !== memberId)
        : [...old.schoolStudentMemberIds, memberId],
    }));
  }

  function toggleSubject(subjectId: string) {
    onChange((old) => ({
      ...old,
      schoolSubjectIds: old.schoolSubjectIds.includes(subjectId)
        ? old.schoolSubjectIds.filter((id) => id !== subjectId)
        : [...old.schoolSubjectIds, subjectId],
    }));
  }

  return (
    <ExpandableSection
      expanded={expanded}
      onToggle={onToggle}
      styles={styles}
      title="More details"
    >
      <EditorField
        label="Place"
        onChange={(place) => onChange({ place })}
        placeholder="Address or room"
        styles={styles}
        value={draft.place}
      />
      {canEditPrivate ? (
        <>
          <EditorField
            autoCapitalize="none"
            error={errors.directionsUrl}
            keyboardType="url"
            label="Directions link"
            onChange={(directionsUrl) => onChange({ directionsUrl })}
            placeholder="https://…"
            styles={styles}
            value={draft.directionsUrl}
          />
          <EditorField
            autoCapitalize="none"
            error={errors.meetingUrl}
            keyboardType="url"
            label="Meeting link"
            onChange={(meetingUrl) => onChange({ meetingUrl })}
            placeholder="https://…"
            styles={styles}
            value={draft.meetingUrl}
          />
        </>
      ) : null}
      <EditorField
        label="Shared notes"
        multiline
        onChange={(description) => onChange({ description })}
        placeholder="Details visible to the event audience"
        styles={styles}
        value={draft.description}
      />
      {canEditPrivate ? (
        <EditorField
          label="Private notes"
          multiline
          onChange={(privateNotes) => onChange({ privateNotes })}
          placeholder="Only people authorized for private event details"
          styles={styles}
          value={draft.privateNotes}
        />
      ) : null}
      <EditorField
        label="Guests"
        onChange={setGuestNames}
        placeholder="Names separated by commas"
        styles={styles}
        value={draft.guests.map(({ name }) => name).join(", ")}
      />
      <EditorField
        label="Tags"
        onChange={(tagsText) => onChange({ tagsText })}
        placeholder="school, appointment"
        styles={styles}
        value={draft.tagsText}
      />
      <EditorField
        autoCapitalize="none"
        error={errors.color}
        label="Event color"
        onChange={(color) => onChange({ color })}
        placeholder="#4f7c70"
        styles={styles}
        value={draft.color}
      />

      <Text style={styles.label}>Show as</Text>
      <ChoiceGroup
        onChange={(busyMode) => onChange({ busyMode })}
        options={[
          { value: "busy", label: "Busy" },
          { value: "tentative", label: "Tentative" },
          { value: "free", label: "Free" },
        ]}
        styles={styles}
        value={draft.busyMode}
      />

      {canEditPrivate ? (
        <>
          <View style={styles.divider} />
          <Text style={styles.sectionHeader}>Reminders</Text>
          <Text style={styles.sectionHelp}>Reminders do not invite anyone or grant access.</Text>
          {draft.reminderRules.map((rule, index) => (
            <ReminderEditor
              index={index}
              key={`${index}:${rule.id ?? "new"}`}
              onChange={(next) =>
                onChange((old) => ({
                  ...old,
                  reminderRules: old.reminderRules.map((item, itemIndex) =>
                    itemIndex === index ? next : item,
                  ),
                }))
              }
              onRemove={() =>
                onChange((old) => ({
                  ...old,
                  reminderRules: old.reminderRules.filter((_, itemIndex) => itemIndex !== index),
                }))
              }
              rule={rule}
              styles={styles}
            />
          ))}
          {errors.reminders ? <Text accessibilityRole="alert" style={styles.errorText}>{errors.reminders}</Text> : null}
          {draft.reminderRules.length < 5 ? (
            <EditorButton
              label="Add reminder"
              onPress={() =>
                onChange((old) => ({
                  ...old,
                  reminderRules: [
                    ...old.reminderRules,
                    { kind: "offset", amount: 15, unit: "minutes", channels: ["in_app"] },
                  ],
                }))
              }
              styles={styles}
              variant="secondary"
            />
          ) : null}
        </>
      ) : null}

      {canEditDisplay && draft.scope !== "personal" ? (
        <>
          <View style={styles.divider} />
          <Text style={styles.sectionHeader}>Shared display</Text>
          <Text style={styles.sectionHelp}>Choose exactly what an approved kitchen or wall display may show.</Text>
          <ChoiceGroup
            onChange={(mode) =>
              onChange((old) => ({
                ...old,
                screenPublication: { ...old.screenPublication, mode },
              }))
            }
            options={[
              { value: "hidden", label: "Hidden" },
              { value: "title", label: "Event title" },
              { value: "safe_label", label: "Safe label" },
            ]}
            styles={styles}
            value={draft.screenPublication.mode}
          />
          {draft.screenPublication.mode === "safe_label" ? (
            <EditorField
              error={errors.screen}
              label="Display-safe label"
              maxLength={80}
              onChange={(safeLabel) =>
                onChange((old) => ({
                  ...old,
                  screenPublication: { ...old.screenPublication, safeLabel },
                }))
              }
              placeholder="Pickup"
              styles={styles}
              value={draft.screenPublication.safeLabel}
            />
          ) : null}
        </>
      ) : null}

      {schoolAvailable && canEditSchool ? (
        <>
          <View style={styles.divider} />
          <Text style={styles.sectionHeader}>Homeschool</Text>
          <ToggleChip
            label="Show this plan on Attendance"
            onPress={() => onChange({ schoolEnabled: !draft.schoolEnabled })}
            selected={draft.schoolEnabled}
            styles={styles}
          />
          {draft.schoolEnabled ? (
            <>
              <Text style={styles.sectionHelp}>A plan never awards attendance. Attendance still requires its own save.</Text>
              <Text style={styles.label}>Students</Text>
              <MemberPicker
                action="student"
                members={childParticipants}
                onToggle={toggleStudent}
                selectedIds={draft.schoolStudentMemberIds}
                styles={styles}
              />
              <Text style={styles.label}>Subjects (optional)</Text>
              {subjects.length ? (
                <View style={styles.rowWrap}>
                  {subjects.map((subject) => (
                    <ToggleChip
                      key={subject.id}
                      label={subject.name}
                      onPress={() => toggleSubject(String(subject.id))}
                      selected={draft.schoolSubjectIds.includes(String(subject.id))}
                      styles={styles}
                    />
                  ))}
                </View>
              ) : (
                <Text style={styles.muted}>No active Homeschool subjects are available.</Text>
              )}
              {errors.school ? <Text accessibilityRole="alert" style={styles.errorText}>{errors.school}</Text> : null}
            </>
          ) : null}
        </>
      ) : null}

      <EditorCatalogLinks
        access={catalogAccess}
        draft={draft}
        errors={catalogErrors}
        event={event}
        loading={catalogLoading}
        onChange={onChange}
        options={sourceOptions}
        ready={catalogReady}
        styles={styles}
      />

      {event?.school_link?.attendance_backrefs.length ? (
        <>
          <View style={styles.divider} />
          <Text style={styles.sectionHeader}>Attendance records</Text>
          {event.school_link.attendance_backrefs.map((backref) => {
            const member = members.find((item) => item.id === backref.child_id);
            return (
              <EditorButton
                disabled={!backref.can_view || !onOpenAttendance}
                key={`${backref.child_id}:${backref.date}`}
                label={`Open ${member?.display_name ?? "student"} attendance · ${backref.date}`}
                onPress={() => onOpenAttendance?.({
                  childId: backref.child_id,
                  date: backref.date,
                  eventId: event.id,
                })}
                styles={styles}
                variant="secondary"
              />
            );
          })}
        </>
      ) : null}

    </ExpandableSection>
  );
}

function ReminderEditor({
  index,
  onChange,
  onRemove,
  rule,
  styles,
}: {
  index: number;
  onChange: (rule: CalendarReminderRule) => void;
  onRemove: () => void;
  rule: CalendarReminderRule;
  styles: EditorStyles;
}) {
  function toggleChannel(channel: CalendarReminderChannel) {
    onChange({
      ...rule,
      channels: rule.channels.includes(channel)
        ? rule.channels.filter((item) => item !== channel)
        : [...rule.channels, channel],
    });
  }
  return (
    <View style={styles.section}>
      <Text style={styles.label}>Reminder {index + 1}</Text>
      <ChoiceGroup
        onChange={(kind) => onChange({ kind, channels: rule.channels.length ? rule.channels : ["in_app"] })}
        options={[
          { value: "none", label: "None" },
          { value: "at_start", label: "At start" },
          { value: "offset", label: "Before" },
          { value: "local_time", label: "At local time" },
          { value: "time_to_leave", label: "Time to leave" },
        ]}
        styles={styles}
        value={rule.kind}
      />
      {rule.kind === "offset" ? (
        <View style={styles.row}>
          <View style={styles.grow}>
            <EditorField
              keyboardType="numeric"
              label="Amount"
              onChange={(amount) => onChange({ ...rule, amount: Math.max(1, Number(amount) || 1) })}
              styles={styles}
              value={String(rule.amount ?? 15)}
            />
          </View>
          <View style={styles.grow}>
            <Text style={styles.label}>Unit</Text>
            <ChoiceGroup
              onChange={(unit) => onChange({ ...rule, unit })}
              options={[
                { value: "minutes", label: "Min" },
                { value: "hours", label: "Hours" },
                { value: "days", label: "Days" },
                { value: "weeks", label: "Weeks" },
              ]}
              styles={styles}
              value={rule.unit ?? "minutes"}
            />
          </View>
        </View>
      ) : null}
      {rule.kind === "local_time" ? (
        <EditorField
          autoCapitalize="none"
          label="Local time"
          onChange={(local_time) => onChange({ ...rule, local_time })}
          placeholder="18:00"
          styles={styles}
          value={rule.local_time ?? "18:00"}
        />
      ) : null}
      {rule.kind !== "none" ? (
        <View style={styles.rowWrap}>
          <ToggleChip label="In app" onPress={() => toggleChannel("in_app")} selected={rule.channels.includes("in_app")} styles={styles} />
          <ToggleChip label="Native push" onPress={() => toggleChannel("native_push")} selected={rule.channels.includes("native_push")} styles={styles} />
        </View>
      ) : null}
      <EditorButton label={`Remove reminder ${index + 1}`} onPress={onRemove} styles={styles} variant="secondary" />
    </View>
  );
}
