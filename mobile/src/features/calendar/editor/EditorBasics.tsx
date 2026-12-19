import { Text, View } from "react-native";
import type { CalendarMember } from "@family-manager/family-api/models";

import {
  audienceSummary,
  datePart,
  type CalendarEditorDraft,
  type DraftParticipant,
} from "./editorState";
import {
  ChoiceGroup,
  EditorField,
  EditorSection,
  MemberPicker,
  ToggleChip,
} from "./EditorControls";
import type { EditorStyles } from "./styles";

export function EditorBasics({
  draft,
  errors,
  members,
  personalOwnerMemberId,
  sharingProposal = false,
  schedulingMembers,
  onChange,
  styles,
}: {
  draft: CalendarEditorDraft;
  errors: Record<string, string>;
  members: CalendarMember[];
  personalOwnerMemberId?: string;
  sharingProposal?: boolean;
  schedulingMembers?: CalendarMember[];
  onChange: (update: Partial<CalendarEditorDraft> | ((old: CalendarEditorDraft) => CalendarEditorDraft)) => void;
  styles: EditorStyles;
}) {
  const viewers = members.filter((member) =>
    sharingProposal ? member.active_until === null : member.can_view,
  );
  const schedulable = (schedulingMembers ?? members).filter((member) => member.can_schedule);
  const self = members.find((member) => member.is_self);

  function setAllDay(allDay: boolean) {
    onChange((old) => {
      if (allDay) {
        const start = datePart(old.start);
        const endDate = datePart(old.end);
        return { ...old, allDay, start, end: endDate > start ? endDate : addDays(start, 1) };
      }
      return {
        ...old,
        allDay,
        start: `${datePart(old.start)}T09:00`,
        end: `${datePart(old.start)}T10:00`,
      };
    });
  }

  function setScope(scope: CalendarEditorDraft["scope"]) {
    onChange((old) => {
      if (scope === "personal" && self) {
        return {
          ...old,
          scope,
          viewerMemberIds: [self.id],
          participants: old.participants.some(({ memberId }) => memberId === self.id)
            ? old.participants
            : [...old.participants, { memberId: self.id, role: "required" }],
          screenPublication: { mode: "hidden", safeLabel: "" },
        };
      }
      return { ...old, scope };
    });
  }

  function toggleViewer(memberId: string) {
    onChange((old) => ({
      ...old,
      viewerMemberIds: old.viewerMemberIds.includes(memberId)
        ? old.viewerMemberIds.filter((id) => id !== memberId)
        : [...old.viewerMemberIds, memberId],
    }));
  }

  function setParticipant(memberId: string, role: DraftParticipant["role"]) {
    onChange((old) => {
      const current = old.participants.find((item) => item.memberId === memberId);
      const participants = current?.role === role
        ? old.participants.filter((item) => item.memberId !== memberId)
        : [
            ...old.participants.filter((item) => item.memberId !== memberId),
            { memberId, role },
          ];
      const schoolStudentMemberIds = participants.some((item) => item.memberId === memberId)
        ? old.schoolStudentMemberIds
        : old.schoolStudentMemberIds.filter((id) => id !== memberId);
      return { ...old, participants, schoolStudentMemberIds };
    });
  }

  return (
    <>
      <EditorSection title="Event" styles={styles}>
        <EditorField
          error={errors.title}
          label="Event title"
          maxLength={160}
          onChange={(title) => onChange({ title })}
          placeholder="What is happening?"
          styles={styles}
          value={draft.title}
        />
        <Text style={styles.label}>Timing</Text>
        <ChoiceGroup
          onChange={(value) => setAllDay(value === "all_day")}
          options={[
            { value: "timed", label: "Set time" },
            { value: "all_day", label: "All day" },
          ]}
          styles={styles}
          value={draft.allDay ? "all_day" : "timed"}
        />
        <EditorField
          autoCapitalize="none"
          error={errors.start}
          label="Starts"
          onChange={(start) => onChange({ start })}
          placeholder={draft.allDay ? "YYYY-MM-DD" : "YYYY-MM-DDTHH:mm"}
          styles={styles}
          value={draft.start}
        />
        <EditorField
          autoCapitalize="none"
          error={errors.end}
          label="Ends"
          onChange={(end) => onChange({ end })}
          placeholder={draft.allDay ? "YYYY-MM-DD (exclusive)" : "YYYY-MM-DDTHH:mm"}
          styles={styles}
          value={draft.end}
        />
        {draft.allDay ? (
          <Text style={styles.muted}>The end date is exclusive, so a one-day event ends the next date.</Text>
        ) : null}
        <EditorField
          autoCapitalize="none"
          error={errors.timezone}
          label="Time zone"
          onChange={(timezone) => onChange({ timezone })}
          placeholder="Europe/Berlin"
          styles={styles}
          value={draft.timezone}
        />
      </EditorSection>

      <EditorSection
        title="Who can see it?"
        help="Visibility and attendance are separate. People who can view an event are not automatically busy."
        styles={styles}
      >
        <ChoiceGroup
          onChange={setScope}
          options={[
            { value: "personal", label: "Personal" },
            { value: "selected", label: "Selected people" },
            { value: "family", label: "Whole family" },
          ]}
          styles={styles}
          value={draft.scope}
        />
        {draft.scope === "selected" ? (
          <>
            <MemberPicker
              action="can view"
              members={viewers}
              onToggle={toggleViewer}
              selectedIds={draft.viewerMemberIds}
              styles={styles}
            />
            {errors.viewers ? <Text accessibilityRole="alert" style={styles.errorText}>{errors.viewers}</Text> : null}
          </>
        ) : null}
        <Text style={styles.body}>
          {audienceSummary(draft, members, personalOwnerMemberId)}
        </Text>
      </EditorSection>

      <EditorSection
        title="Participants"
        help="Required people block the time. Optional people can attend without making a clear slot look unavailable."
        styles={styles}
      >
        {schedulable.map((member) => {
          const role = draft.participants.find((item) => item.memberId === member.id)?.role;
          return (
            <View key={member.id} style={styles.section}>
              <View style={styles.personChip}>
                <View style={[styles.personDot, { backgroundColor: member.accent }]} />
                <Text style={styles.body}>{member.display_name}</Text>
              </View>
              <View style={styles.choiceRow}>
                <ToggleChip
                  label={`${member.display_name} required`}
                  onPress={() => setParticipant(member.id, "required")}
                  selected={role === "required"}
                  styles={styles}
                />
                <ToggleChip
                  label={`${member.display_name} optional`}
                  onPress={() => setParticipant(member.id, "optional")}
                  selected={role === "optional"}
                  styles={styles}
                />
              </View>
            </View>
          );
        })}
      </EditorSection>
    </>
  );
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
