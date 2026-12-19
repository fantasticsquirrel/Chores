import { Text, View } from "react-native";
import type { CalendarEvent, CalendarMember } from "@family-manager/family-api/models";

import { localRangeLabel } from "./editorState";
import type { EditorStyles } from "./styles";

export function EditorReadOnly({
  event,
  members,
  styles,
}: {
  event: CalendarEvent;
  members: CalendarMember[];
  styles: EditorStyles;
}) {
  const participants = event.participants
    .map((participant) => {
      const name = members.find((member) => member.id === participant.member_id)?.display_name;
      return name ? `${name} · ${participant.role.replace("_", " ")}` : null;
    })
    .filter((value): value is string => value !== null);
  return (
    <View style={[styles.section, styles.readOnlyGrid]}>
      <Detail label="Title" styles={styles} value={event.title} />
      <Detail
        label="When"
        styles={styles}
        value={event.time.all_day
          ? `${event.time.start} – ${event.time.end} · all day · ${event.time.timezone}`
          : `${localRangeLabel(event.time.start, event.time.end)} · ${event.time.timezone}`}
      />
      <Detail label="Calendar" styles={styles} value={scopeLabel(event.scope)} />
      {participants.length ? <Detail label="Participants" styles={styles} value={participants.join("\n")} /> : null}
      {event.place ? <Detail label="Place" styles={styles} value={event.place} /> : null}
      {event.directions_url ? <Detail label="Directions link" styles={styles} value={event.directions_url} /> : null}
      {event.meeting_url ? <Detail label="Meeting link" styles={styles} value={event.meeting_url} /> : null}
      {event.description ? <Detail label="Notes" styles={styles} value={event.description} /> : null}
      {event.private_notes ? <Detail label="Private notes" styles={styles} value={event.private_notes} /> : null}
      {event.tags.length ? <Detail label="Tags" styles={styles} value={event.tags.join(", ")} /> : null}
      {event.recurrence ? <Detail label="Repeats" styles={styles} value={`${event.recurrence.frequency}, every ${event.recurrence.interval}`} /> : null}
      {event.status !== "confirmed" ? <Detail label="Status" styles={styles} value={event.status} /> : null}
    </View>
  );
}

function Detail({ label, styles, value }: { label: string; styles: EditorStyles; value: string }) {
  return (
    <View>
      <Text style={styles.readOnlyLabel}>{label}</Text>
      <Text style={styles.body}>{value}</Text>
    </View>
  );
}

function scopeLabel(scope: CalendarEvent["scope"]) {
  if (scope === "family") return "Whole family";
  if (scope === "selected") return "Selected people";
  return "Personal";
}
