import type { CalendarExportConsentItem } from "@family-manager/family-api";
import { Switch, Text, View } from "react-native";

import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { calendarStyles } from "../styles";

export function CalendarExportConsentControls({
  items,
  changingMemberId,
  onChange,
}: {
  items: CalendarExportConsentItem[];
  changingMemberId: string | null;
  onChange: (item: CalendarExportConsentItem, allowed: boolean) => void;
}) {
  return (
    <View>
      <Text style={calendarStyles.sectionTitle}>Child file exports</Text>
      <Text style={shellStyles.mutedText}>
        Off by default. Allow each child deliberately; family and sibling plans
        remain excluded.
      </Text>
      {items.map((item) => (
        <View key={item.member_id} style={formStyles.selectableRow}>
          <Text style={formStyles.rowTitle}>
            Allow {item.display_name} to export their personal plans
          </Text>
          <Switch
            accessibilityLabel={`Allow ${item.display_name} to export their personal plans`}
            disabled={changingMemberId === item.member_id}
            value={item.allowed}
            onValueChange={(allowed) => onChange(item, allowed)}
          />
        </View>
      ))}
    </View>
  );
}
