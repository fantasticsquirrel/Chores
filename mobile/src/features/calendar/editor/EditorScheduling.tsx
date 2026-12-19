import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { CalendarAvailabilityResponse, CalendarMember, CalendarRecurrenceImpactResponse, CalendarRecurrencePreviewResponse, CalendarResource, CalendarWeekday } from "@family-manager/family-api/models";

import { ChoiceGroup, EditorButton, EditorField, EditorSection, ExpandableSection, Notice, ToggleChip } from "./EditorControls";
import { datePart, defaultRecurrence, localRangeLabel, type CalendarEditorDraft } from "./editorState";
import type { EditorStyles } from "./styles";

export function EditorScheduling({
  availability,
  availabilityLoading,
  busy,
  draft,
  eventIsRecurring,
  expanded,
  hasBlockingConflict,
  impact,
  members,
  onAcknowledge,
  onChange,
  onCheckAvailability,
  onPreviewImpact,
  onPreviewRecurrence,
  onToggle,
  overlapAcknowledged,
  preview,
  resourceEditor,
  resourcesOpen,
  resources,
  onToggleResources,
  styles,
}: {
  availability: CalendarAvailabilityResponse | null;
  availabilityLoading: boolean;
  busy: boolean;
  draft: CalendarEditorDraft;
  eventIsRecurring: boolean;
  expanded: boolean;
  hasBlockingConflict: boolean;
  impact: CalendarRecurrenceImpactResponse | null;
  members: CalendarMember[];
  onAcknowledge: () => void;
  onChange: (update: Partial<CalendarEditorDraft> | ((old: CalendarEditorDraft) => CalendarEditorDraft)) => void;
  onCheckAvailability: () => void;
  onPreviewImpact: () => void;
  onPreviewRecurrence: () => void;
  onToggle: () => void;
  overlapAcknowledged: boolean;
  preview: CalendarRecurrencePreviewResponse | null;
  resourceEditor?: ReactNode;
  resourcesOpen: boolean;
  resources: CalendarResource[];
  onToggleResources?: () => void;
  styles: EditorStyles;
}) {
  function setRepeat(value: "none" | "daily" | "weekly" | "monthly" | "yearly") {
    onChange((old) => ({
      ...old,
      recurrence:
        value === "none"
          ? null
          : {
              ...(old.recurrence ?? defaultRecurrence(datePart(old.start))),
              frequency: value,
            },
    }));
  }

  return (
    <>
      <EditorSection title="Availability" help="Required people, drivers, travel and shared resources are checked without revealing private event details." styles={styles}>
        {onToggleResources ? <EditorButton label={resourcesOpen ? "Hide shared resources" : "Manage shared resources"} onPress={onToggleResources} styles={styles} variant="secondary" /> : null}
        {resourcesOpen ? resourceEditor : null}
        <EditorButton disabled={availabilityLoading || busy} label={availabilityLoading ? "Checking…" : "Check availability"} onPress={onCheckAvailability} styles={styles} variant="secondary" />
        {availability ? <AvailabilityResult availability={availability} draft={draft} hasBlockingConflict={hasBlockingConflict} members={members} onAcknowledge={onAcknowledge} onApply={(start, end, timezone) => onChange({ start, end, timezone })} overlapAcknowledged={overlapAcknowledged} styles={styles} /> : <Text style={styles.muted}>Availability is rechecked when you save.</Text>}
      </EditorSection>

      <ExpandableSection expanded={expanded} onToggle={onToggle} styles={styles} title="Repeat and travel">
        <Text style={styles.label}>Repeats</Text>
        <ChoiceGroup
          onChange={setRepeat}
          options={[
            { value: "none", label: "Does not repeat" },
            { value: "daily", label: "Daily" },
            { value: "weekly", label: "Weekly" },
            { value: "monthly", label: "Monthly" },
            { value: "yearly", label: "Yearly" },
          ]}
          styles={styles}
          value={draft.recurrence?.frequency ?? "none"}
        />
        {draft.recurrence ? <RecurrenceFields draft={draft} onChange={onChange} onPreview={onPreviewRecurrence} preview={preview} styles={styles} /> : null}
        {!draft.allDay ? (
          <>
            <Text style={styles.label}>If the start clock time occurs twice</Text>
            <ChoiceGroup
              onChange={(startOffsetChoice) => onChange({ startOffsetChoice })}
              options={[
                { value: "earlier", label: "Use first time" },
                { value: "later", label: "Use second time" },
              ]}
              styles={styles}
              value={draft.startOffsetChoice ?? "earlier"}
            />
            <Text style={styles.label}>If the end clock time occurs twice</Text>
            <ChoiceGroup
              onChange={(endOffsetChoice) => onChange({ endOffsetChoice })}
              options={[
                { value: "earlier", label: "Use first time" },
                { value: "later", label: "Use second time" },
              ]}
              styles={styles}
              value={draft.endOffsetChoice ?? "earlier"}
            />
          </>
        ) : null}

        {eventIsRecurring ? (
          <>
            <View style={styles.divider} />
            <Text style={styles.label}>Apply changes to</Text>
            <ChoiceGroup
              onChange={(editScope) => onChange({ editScope })}
              options={[
                { value: "occurrence", label: "This event" },
                { value: "following", label: "This and following" },
                { value: "series", label: "Entire series" },
              ]}
              styles={styles}
              value={draft.editScope}
            />
            <EditorButton disabled={busy} label="Review recurrence changes" onPress={onPreviewImpact} styles={styles} variant="secondary" />
            {impact ? (
              <Notice styles={styles} title={`${impact.affected_dates.length} dates affected`}>
                <Text style={styles.noticeText}>
                  {impact.exception_count} exception
                  {impact.exception_count === 1 ? "" : "s"} and {impact.reminder_count} reminder
                  {impact.reminder_count === 1 ? "" : "s"} will be reviewed.
                </Text>
                {impact.unresolved_exception_keys.length ? <Text style={styles.noticeText}>Some moved dates need review before this change can be saved.</Text> : null}
              </Notice>
            ) : null}
          </>
        ) : null}

        <View style={styles.divider} />
        <Text style={styles.sectionHeader}>Travel</Text>
        <Text style={styles.sectionHelp}>A driver is busy only for the travel leg, not the whole event.</Text>
        {draft.transportLegs.map((leg, index) => (
          <TravelLeg draft={draft} index={index} key={`${index}:${leg.kind}`} members={members.filter((member) => member.can_schedule)} onChange={onChange} resources={resources} styles={styles} />
        ))}
        {draft.transportLegs.length && draft.transportLegs.some((leg) => leg.end <= leg.start) ? (
          <Text accessibilityRole="alert" style={styles.errorText}>
            Each travel leg must end after it starts.
          </Text>
        ) : null}
        <EditorButton
          disabled={!members.some((member) => member.can_schedule)}
          label="Add travel leg"
          onPress={() => {
            const driver = members.find((member) => member.is_self && member.can_schedule) ?? members.find((member) => member.can_schedule);
            if (!driver) return;
            onChange((old) => ({
              ...old,
              needsRide: true,
              participants: old.participants.some(({ memberId }) => memberId === driver.id) ? old.participants : [...old.participants, { memberId: driver.id, role: "driver" }],
              transportLegs: [
                ...old.transportLegs,
                {
                  driver_member_id: driver.id,
                  kind: "round_trip",
                  start: timedValue(old.start),
                  end: timedValue(old.end),
                  timezone: old.timezone,
                  resource_ids: [],
                },
              ],
            }));
          }}
          styles={styles}
          variant="secondary"
        />
      </ExpandableSection>
    </>
  );
}

function AvailabilityResult({ availability, draft, hasBlockingConflict, members, onAcknowledge, onApply, overlapAcknowledged, styles }: { availability: CalendarAvailabilityResponse; draft: CalendarEditorDraft; hasBlockingConflict: boolean; members: CalendarMember[]; onAcknowledge: () => void; onApply: (start: string, end: string, timezone: string) => void; overlapAcknowledged: boolean; styles: EditorStyles }) {
  const hasUnknownAvailability = availability.conflicts.some(({ severity }) => severity === "unknown");
  const hasWarning = availability.conflicts.some(({ severity }) => severity === "warning");
  const canAcknowledge = availability.checked_horizon.complete && !hasUnknownAvailability && (hasBlockingConflict || hasWarning) && Boolean(availability.conflict_acknowledgement_token);
  const optionalMemberIds = new Set(draft.participants.filter(({ role }) => role === "optional" || role === "follower").map(({ memberId }) => memberId));
  return (
    <View style={{ gap: 9 }}>
      {!availability.checked_horizon.complete ? (
        <Notice styles={styles} title="Availability is incomplete">
          <Text style={styles.noticeText}>Unknown or partial coverage is not treated as free time.</Text>
        </Notice>
      ) : null}
      {availability.checked_horizon.complete && availability.conflicts.length === 0 ? (
        <Notice styles={styles} title="No conflicts found" tone="success">
          <Text style={styles.noticeText}>Checked through {availability.checked_horizon.end}. Saving will check again.</Text>
        </Notice>
      ) : availability.conflicts.length > 0 ? (
        <Notice styles={styles} title="Time overlaps">
          {availability.conflicts.map((conflict, index) => {
            const member = conflict.subject_kind === "member" && conflict.severity !== "unknown"
              ? members.find(({ can_view, id }) => can_view && id === conflict.subject_id)
              : undefined;
            const subject = conflict.subject_kind === "member"
              ? member?.display_name ?? "Private schedule"
              : "Shared resource";
            const label = conflict.subject_kind === "member" && !member
              ? conflict.severity === "unknown" ? "Availability unknown" : "Schedule conflict"
              : conflict.label;
            const optionalWarning = member && conflict.severity === "warning" && conflict.subject_id && optionalMemberIds.has(conflict.subject_id);
            return (
              <Text key={`${conflict.subject_kind}:${conflict.subject_id ?? index}:${conflict.start}`} style={styles.noticeText}>
                {label} · {subject} · {conflictRangeLabel(conflict.start, conflict.end)}{optionalWarning ? " · Optional warning" : ""}
              </Text>
            );
          })}
        </Notice>
      ) : null}
      {availability.alternatives.slice(0, 3).map((alternative) => (
        <EditorButton key={`${alternative.start}:${alternative.end}`} label={`Use ${localRangeLabel(alternative.start, alternative.end)}`} onPress={() => onApply(alternative.start, alternative.end, alternative.timezone)} styles={styles} variant="secondary" />
      ))}
      {canAcknowledge ? <ToggleChip label="Acknowledge this overlap" onPress={onAcknowledge} selected={overlapAcknowledged} styles={styles} /> : null}
    </View>
  );
}

function conflictRangeLabel(start: string, end: string): string {
  const date = datePart(start);
  return start.slice(0, 10) === end.slice(0, 10)
    ? `${date} · ${localRangeLabel(start, end)}`
    : localRangeLabel(start, end);
}

function RecurrenceFields({ draft, onChange, onPreview, preview, styles }: { draft: CalendarEditorDraft; onChange: (update: (old: CalendarEditorDraft) => CalendarEditorDraft) => void; onPreview: () => void; preview: CalendarRecurrencePreviewResponse | null; styles: EditorStyles }) {
  const recurrence = draft.recurrence!;
  function patch(changes: Partial<typeof recurrence>) {
    onChange((old) => ({
      ...old,
      recurrence: old.recurrence ? { ...old.recurrence, ...changes } : null,
    }));
  }
  function toggleWeekday(day: CalendarWeekday) {
    patch({
      weekdays: recurrence.weekdays.includes(day) ? recurrence.weekdays.filter((item) => item !== day) : [...recurrence.weekdays, day],
    });
  }
  return (
    <View style={{ gap: 9 }}>
      <EditorField keyboardType="numeric" label="Repeat every" onChange={(value) => patch({ interval: Math.max(1, Number(value) || 1) })} styles={styles} value={String(recurrence.interval)} />
      {recurrence.frequency === "weekly" ? (
        <View style={styles.rowWrap}>
          {(["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as CalendarWeekday[]).map((day) => (
            <ToggleChip key={day} label={day} onPress={() => toggleWeekday(day)} selected={recurrence.weekdays.includes(day)} styles={styles} />
          ))}
        </View>
      ) : null}
      {recurrence.frequency === "monthly" ? (
        <>
          <EditorField
            label="Days of month"
            onChange={(value) =>
              patch({
                month_days: value
                  .split(",")
                  .map(Number)
                  .filter((day) => day >= 1 && day <= 31),
              })
            }
            placeholder="1, 15, 31"
            styles={styles}
            value={recurrence.month_days.join(", ")}
          />
          <ChoiceGroup
            onChange={(short_month) => patch({ short_month })}
            options={[
              { value: "skip", label: "Skip short months" },
              { value: "last_day", label: "Use last day" },
            ]}
            styles={styles}
            value={recurrence.short_month}
          />
        </>
      ) : null}
      {recurrence.frequency === "yearly" ? (
        <ChoiceGroup
          onChange={(leap_day) => patch({ leap_day })}
          options={[
            { value: "leap_years_only", label: "Leap years only" },
            { value: "feb_28", label: "February 28" },
            { value: "mar_1", label: "March 1" },
          ]}
          styles={styles}
          value={recurrence.leap_day}
        />
      ) : null}
      <Text style={styles.label}>Ends</Text>
      <ChoiceGroup
        onChange={(kind) =>
          patch({
            end: kind === "never" ? { kind } : kind === "on_date" ? { kind, date: datePart(draft.start) } : { kind, count: 10 },
          })
        }
        options={[
          { value: "never", label: "Never" },
          { value: "on_date", label: "On date" },
          { value: "after_count", label: "After count" },
        ]}
        styles={styles}
        value={recurrence.end.kind}
      />
      {recurrence.end.kind === "on_date" ? <EditorField label="Last date" onChange={(date) => patch({ end: { kind: "on_date", date } })} styles={styles} value={recurrence.end.date} /> : null}
      {recurrence.end.kind === "after_count" ? (
        <EditorField
          keyboardType="numeric"
          label="Occurrences"
          onChange={(value) =>
            patch({
              end: {
                kind: "after_count",
                count: Math.max(1, Number(value) || 1),
              },
            })
          }
          styles={styles}
          value={String(recurrence.end.count)}
        />
      ) : null}
      <ChoiceGroup
        onChange={(ambiguous_time) => patch({ ambiguous_time })}
        options={[
          { value: "earlier", label: "First repeated time" },
          { value: "later", label: "Second repeated time" },
        ]}
        styles={styles}
        value={recurrence.ambiguous_time}
      />
      <EditorField label="Skip dates" onChange={(value) => patch({ excluded_dates: dates(value) })} placeholder="YYYY-MM-DD, …" styles={styles} value={recurrence.excluded_dates.join(", ")} />
      <EditorField label="Extra dates" onChange={(value) => patch({ additional_dates: dates(value) })} placeholder="YYYY-MM-DD, …" styles={styles} value={recurrence.additional_dates.join(", ")} />
      <EditorButton label="Preview next dates" onPress={onPreview} styles={styles} variant="secondary" />
      {preview ? (
        <Notice styles={styles} title={`Preview through ${preview.checked_through}`} tone={preview.warnings.length ? "warning" : "success"}>
          {preview.occurrences.map((item) => (
            <Text key={item.original_occurrence_key} style={styles.noticeText}>
              {item.start} → {item.end}
            </Text>
          ))}
          {preview.warnings.map((warning) => (
            <Text key={`${warning.code}:${warning.date ?? ""}`} style={styles.noticeText}>
              {warning.message}
            </Text>
          ))}
        </Notice>
      ) : null}
    </View>
  );
}

function TravelLeg({ draft, index, members, onChange, resources, styles }: { draft: CalendarEditorDraft; index: number; members: CalendarMember[]; onChange: (update: (old: CalendarEditorDraft) => CalendarEditorDraft) => void; resources: CalendarResource[]; styles: EditorStyles }) {
  const leg = draft.transportLegs[index]!;
  function patch(changes: Partial<typeof leg>) {
    onChange((old) => ({
      ...old,
      transportLegs: old.transportLegs.map((item, itemIndex) => (itemIndex === index ? { ...item, ...changes } : item)),
    }));
  }
  return (
    <View style={styles.section}>
      <Text style={styles.label}>Travel leg {index + 1}</Text>
      <ChoiceGroup
        onChange={(driver_member_id) => patch({ driver_member_id })}
        options={members.map((member) => ({
          value: member.id,
          label: member.display_name,
        }))}
        styles={styles}
        value={leg.driver_member_id}
      />
      <ChoiceGroup
        onChange={(kind) => patch({ kind })}
        options={[
          { value: "dropoff", label: "Drop-off" },
          { value: "pickup", label: "Pickup" },
          { value: "round_trip", label: "Round trip" },
          { value: "other", label: "Other" },
        ]}
        styles={styles}
        value={leg.kind}
      />
      <EditorField label="Travel starts" onChange={(start) => patch({ start })} styles={styles} value={leg.start} />
      <EditorField label="Travel ends" onChange={(end) => patch({ end })} styles={styles} value={leg.end} />
      {resources.length ? (
        <View style={styles.rowWrap}>
          {resources.map((resource) => (
            <ToggleChip
              key={resource.id}
              label={resource.name}
              onPress={() =>
                patch({
                  resource_ids: leg.resource_ids.includes(resource.id) ? leg.resource_ids.filter((id) => id !== resource.id) : [...leg.resource_ids, resource.id],
                })
              }
              selected={leg.resource_ids.includes(resource.id)}
              styles={styles}
            />
          ))}
        </View>
      ) : null}
      <EditorButton
        label={`Remove travel leg ${index + 1}`}
        onPress={() =>
          onChange((old) => ({
            ...old,
            transportLegs: old.transportLegs.filter((_, itemIndex) => itemIndex !== index),
            needsRide: old.transportLegs.length > 1,
          }))
        }
        styles={styles}
        variant="secondary"
      />
    </View>
  );
}

function timedValue(value: string) {
  return value.includes("T") ? value : `${value}T00:00`;
}
function dates(value: string) {
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item)),
    ),
  ];
}
