import type { CalendarOccurrence } from "@family-manager/family-api/models/calendar";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { apiClient } from "../../../api/client";
import { ActionButton } from "../../../components/ActionButton";
import { InlineNotice } from "../../../components/InlineNotice";
import { SectionCard } from "../../../components/SectionCard";
import { cardStyles } from "../../../styles/cards";
import { shellStyles } from "../../../styles/shell";
import { todayDateString } from "../../../utils/date";
import { formatError } from "../../../utils/format";
import { addCalendarDays, formatOccurrenceTime } from "../lib/calendarPresentation";

export function CalendarDashboardCard({
  onOpenCalendar,
}: {
  onOpenCalendar: (context?: { date?: string; eventId?: string; originalOccurrenceKey?: string; requestId?: string }) => void;
}) {
  const [events, setEvents] = useState<CalendarOccurrence[]>([]);
  const [requestCount, setRequestCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const members = await apiClient.calendarMembers();
        const start = todayDateString();
        const [range, requests] = await Promise.all([
          apiClient.calendarRange({
            start,
            end: addCalendarDays(start, 14),
            timezone: members.timezone,
            limit: 500,
            filter: { member_ids: [], member_match: "any", include_visible_to: false, layers: ["events"], scopes: [], tags: [], statuses: [], busy_modes: [], homeschool_only: false, show_completed_chores: false },
          }),
          apiClient.calendarRequests({ state: "pending", limit: 100 }),
        ]);
        if (!active) return;
        setEvents([...range.occurrences].sort((a, b) => a.display_start.localeCompare(b.display_start)).slice(0, 3));
        setRequestCount(requests.items.length);
      } catch (caught) { if (active) setError(formatError(caught)); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, []);
  const nextRide = events.find((event) => event.driver_member_ids.length > 0);
  const conflicts = events.filter((event) => event.has_conflict).length;
  return (
    <SectionCard title="Calendar" subtitle="Next plans and family scheduling">
      {loading ? <Text style={shellStyles.mutedText}>Loading calendar...</Text> : null}
      {error ? <InlineNotice tone="warning" message={`Calendar summary unavailable: ${error}`} /> : null}
      {!loading && !error && events.length === 0 ? <Text style={shellStyles.mutedText}>No upcoming plans.</Text> : null}
      {events.map((event) => (
        <View key={`${event.event_id}:${event.original_occurrence_key}`} style={cardStyles.reviewItem}>
          <Text style={cardStyles.cardTitle}>{event.title}</Text>
          <Text style={shellStyles.mutedText}>{event.display_start_date} · {formatOccurrenceTime(event, "12h")}</Text>
          <ActionButton compact label={`Open ${event.title}`} onPress={() => onOpenCalendar({ date: event.display_start_date, eventId: event.event_id, originalOccurrenceKey: event.original_occurrence_key })} variant="secondary" />
        </View>
      ))}
      <Text style={shellStyles.mutedText}>{requestCount} pending calendar {requestCount === 1 ? "request" : "requests"} · {conflicts} upcoming {conflicts === 1 ? "conflict" : "conflicts"}</Text>
      {nextRide ? <Text style={shellStyles.mutedText}>Next ride: {nextRide.title} · {nextRide.display_start_date}</Text> : null}
      <View style={cardStyles.itemButtonRow}>
        {requestCount ? <ActionButton compact label="Review calendar requests" onPress={() => onOpenCalendar({ requestId: "pending" })} variant="secondary" /> : null}
        <ActionButton compact label="Open Calendar" onPress={() => onOpenCalendar()} />
      </View>
    </SectionCard>
  );
}
