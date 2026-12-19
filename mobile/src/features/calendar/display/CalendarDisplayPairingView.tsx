import { Image, ScrollView, Text, TextInput, View } from "react-native";

import { ActionButton } from "../../../components/ActionButton";
import { InlineNotice } from "../../../components/InlineNotice";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { calendarStyles } from "../styles";

export type PairingState = {
  pairingId: string;
  challenge: string;
  code: string;
  expiresAt: string;
  pollSeconds: number;
};

export function CalendarDisplayPairingView({
  busy,
  deviceName,
  displayId,
  error,
  onDeviceNameChange,
  onExit,
  onResetPairing,
  onStartPairing,
  pairing,
  pairingQr,
}: {
  busy: boolean;
  deviceName: string;
  displayId: string | null;
  error: string | null;
  onDeviceNameChange: (value: string) => void;
  onExit: () => void;
  onResetPairing: () => Promise<void>;
  onStartPairing: () => Promise<void>;
  pairing: PairingState | null;
  pairingQr: string | null;
}) {
  return (
    <>
      <View style={calendarStyles.modalHeader}>
        <Text style={calendarStyles.modalTitle}>Family display</Text>
        <ActionButton
          compact
          label="Sign in instead"
          onPress={onExit}
          variant="secondary"
        />
      </View>
      <ScrollView contentContainerStyle={calendarStyles.focusContent}>
        {error ? <InlineNotice tone="warning" message={error} /> : null}
        {busy && !pairing ? (
          <Text style={shellStyles.mutedText}>Opening display...</Text>
        ) : null}
        {!displayId && !pairing && !busy ? (
          <View style={calendarStyles.panel}>
            <View style={calendarStyles.daySection}>
              <Text style={calendarStyles.sectionTitle}>
                Pair this read-only screen
              </Text>
              <Text style={shellStyles.mutedText}>
                A parent must approve the matching code from their signed-in
                Calendar. This screen never holds a parent account.
              </Text>
              <TextInput
                accessibilityLabel="Display name"
                maxLength={60}
                onChangeText={onDeviceNameChange}
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                value={deviceName}
              />
              <ActionButton
                disabled={!deviceName.trim()}
                label="Show pairing code"
                onPress={() => void onStartPairing()}
              />
            </View>
          </View>
        ) : null}
        {pairing ? (
          <View style={calendarStyles.panel}>
            <View style={calendarStyles.daySection}>
              <Text style={calendarStyles.sectionTitle}>
                Approve on a parent device
              </Text>
              {pairingQr ? (
                <Image
                  accessibilityLabel="Scan to approve this display"
                  resizeMode="contain"
                  source={{ uri: pairingQr }}
                  style={{ alignSelf: "center", height: 216, width: 216 }}
                />
              ) : null}
              <Text style={calendarStyles.pairedCode}>{pairing.code}</Text>
              <Text style={shellStyles.mutedText}>
                In Calendar, choose Displays, enter this code, verify “
                {deviceName},” and approve. Expires{" "}
                {new Date(pairing.expiresAt).toLocaleTimeString()}.
              </Text>
              <ActionButton
                label="Cancel pairing"
                variant="secondary"
                onPress={() => void onResetPairing()}
              />
            </View>
          </View>
        ) : null}
      </ScrollView>
    </>
  );
}
