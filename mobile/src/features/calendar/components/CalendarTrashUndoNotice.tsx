import { Text, View } from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { shellStyles } from "../../../styles/shell";
import type { CalendarDeleteRecovery } from "../hooks/useCalendarTrashUndo";
import { calendarStyles } from "../styles";

function scopeLabel(scope: CalendarDeleteRecovery["restore"]["edit_scope"]) {
  if (scope === "occurrence") return "This event";
  if (scope === "following") return "This and following";
  return "Entire series";
}

export function CalendarTrashUndoNotice({
  busy,
  cancelReview,
  recovery,
  undo,
}: {
  busy: boolean;
  cancelReview(): void;
  recovery: CalendarDeleteRecovery;
  undo(approveConflict?: boolean): Promise<void>;
}) {
  return (
    <View style={calendarStyles.toolbarRow}>
      <Text style={shellStyles.mutedText}>
        {recovery.conflictToken
          ? `This deleted item (${scopeLabel(recovery.restore.edit_scope)}) may overlap another plan. Restore only if you accept that risk.`
          : `Event moved to Trash until ${new Date(
              recovery.recoverableUntil,
            ).toLocaleString()}.`}
      </Text>
      {recovery.conflictToken ? (
        <>
          <ActionButton
            compact
            disabled={busy}
            label="Restore anyway"
            onPress={() => void undo(true)}
            requiresManage
          />
          <ActionButton
            compact
            label="Cancel"
            onPress={cancelReview}
            variant="secondary"
          />
        </>
      ) : (
        <ActionButton
          compact
          disabled={busy}
          label="Undo"
          onPress={() => void undo()}
          requiresManage
        />
      )}
    </View>
  );
}
