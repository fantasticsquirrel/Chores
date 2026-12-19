import { Text, View } from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import type { CalendarPrintDocument } from "../lib/calendarPrint";
import { calendarStyles } from "../styles";

export function CalendarPrintPreview({
  busy,
  document,
  onCancel,
  onPrint,
}: {
  busy: boolean;
  document: CalendarPrintDocument;
  onCancel: () => void;
  onPrint: () => void;
}) {
  return (
    <View style={calendarStyles.requestCard}>
      <Text style={calendarStyles.sectionTitle}>Print preview</Text>
      <Text style={shellStyles.mutedText}>{document.rangeLabel}</Text>
      <Text style={shellStyles.mutedText}>
        Time zone: {document.timezone}
      </Text>
      <Text style={shellStyles.mutedText}>
        People: {document.legend.join(", ") || "No selected people"}
      </Text>
      {document.days.length ? (
        document.days.map((day, page) => (
          <View key={`${day.date}:${page}`}>
            <Text style={formStyles.rowTitle}>
              {day.label}
              {day.continued ? " (continued)" : ""}
            </Text>
            {day.items.map((item, index) => (
              <Text
                key={`${day.date}:${page}:${index}`}
                style={formStyles.rowMeta}
              >
                {item.time} · {item.title}
              </Text>
            ))}
          </View>
        ))
      ) : (
        <Text style={shellStyles.mutedText}>
          No event plans in this range.
        </Text>
      )}
      <View style={formStyles.inlineButtons}>
        <ActionButton
          compact
          disabled={busy}
          label="Print / Save schedule"
          onPress={onPrint}
        />
        <ActionButton
          compact
          disabled={busy}
          label="Cancel print preview"
          onPress={onCancel}
          variant="secondary"
        />
      </View>
    </View>
  );
}
