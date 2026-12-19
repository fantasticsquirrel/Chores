import type {
  CalendarDisplay,
  CalendarDisplayPairingDetails,
  CalendarDisplayPolicy,
  CalendarDisplayPreset,
  CalendarMember,
} from "@family-manager/family-api/models/calendar";
import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, Switch, Text, TextInput, View } from "react-native";

import { ApiClientError, apiClient } from "../../../api/client";
import { ActionButton } from "../../../components/ActionButton";
import { FieldLabel } from "../../../components/FieldLabel";
import { InlineNotice } from "../../../components/InlineNotice";
import { SectionCard } from "../../../components/SectionCard";
import { colors } from "../../../styles/colors";
import { formStyles } from "../../../styles/forms";
import { shellStyles } from "../../../styles/shell";
import { formatError } from "../../../utils/format";
import { operationId } from "../lib/calendarPresentation";
import { calendarStyles } from "../styles";

function Option({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[calendarStyles.chip, selected ? calendarStyles.chipSelected : null]}
    >
      <Text style={[calendarStyles.chipText, selected ? calendarStyles.chipTextSelected : null]}>{label}</Text>
    </Pressable>
  );
}

function PolicyEditor({
  policy,
  members,
  onChange,
}: {
  policy: CalendarDisplayPolicy;
  members: CalendarMember[];
  onChange: (policy: CalendarDisplayPolicy) => void;
}) {
  const patch = (change: Partial<CalendarDisplayPolicy>) => onChange({ ...policy, ...change });
  const single = <T extends string>(label: string, values: readonly T[], value: T, apply: (next: T) => void) => (
    <View>
      <FieldLabel label={label} />
      <View style={calendarStyles.toolbarRow}>
        {values.map((item) => (
          <Option key={item} label={item.replace("_", " ")} selected={value === item} onPress={() => apply(item)} />
        ))}
      </View>
    </View>
  );
  return (
    <View>
      {single("View", ["today", "week", "month"] as const, policy.preset, (preset) => patch({ preset }))}
      {single("Orientation", ["auto", "landscape", "portrait"] as const, policy.orientation, (orientation) =>
        patch({ orientation }),
      )}
      {single("Text size", ["normal", "large", "extra_large"] as const, policy.font_scale, (font_scale) =>
        patch({ font_scale }),
      )}
      {single("Theme", ["auto", "day", "night"] as const, policy.theme, (theme) => patch({ theme }))}
      <FieldLabel label="Approved people" />
      <View style={calendarStyles.toolbarRow}>
        <Option
          label="All approved members"
          selected={policy.member_ids.length === 0}
          onPress={() => patch({ member_ids: [] })}
        />
        {members.map((member) => (
          <Option
            key={member.id}
            label={member.display_name}
            selected={policy.member_ids.includes(member.id)}
            onPress={() =>
              patch({
                member_ids: policy.member_ids.includes(member.id)
                  ? policy.member_ids.filter((id) => id !== member.id)
                  : [...policy.member_ids, member.id],
              })
            }
          />
        ))}
      </View>
      <FieldLabel label="Safe layers" />
      <View style={calendarStyles.toolbarRow}>
        <Option label="Events" selected onPress={() => undefined} />
        <Option
          label="Aggregate chore counts"
          selected={policy.layers.includes("chore_counts")}
          onPress={() =>
            patch({
              layers: policy.layers.includes("chore_counts") ? ["events"] : ["events", "chore_counts"],
            })
          }
        />
      </View>
      <FieldLabel label="Rotate views" />
      <View style={calendarStyles.toolbarRow}>
        {(["today", "week", "month"] as CalendarDisplayPreset[]).map((preset) => (
          <Option
            key={preset}
            label={preset}
            selected={policy.rotate_presets.includes(preset)}
            onPress={() =>
              patch({
                rotate_presets: policy.rotate_presets.includes(preset)
                  ? policy.rotate_presets.filter((value) => value !== preset)
                  : [...policy.rotate_presets, preset],
              })
            }
          />
        ))}
      </View>
      <View style={formStyles.selectableRow}>
        <Text style={formStyles.rowTitle}>Sleep on a schedule</Text>
        <Switch
          accessibilityLabel="Sleep on a schedule"
          value={policy.sleep_schedule.enabled}
          onValueChange={(enabled) => patch({ sleep_schedule: { ...policy.sleep_schedule, enabled } })}
        />
      </View>
      {policy.sleep_schedule.enabled ? (
        <View>
          <FieldLabel label="Sleep at" />
          <TextInput
            accessibilityLabel="Sleep at"
            value={policy.sleep_schedule.start}
            onChangeText={(start) => patch({ sleep_schedule: { ...policy.sleep_schedule, start } })}
            style={formStyles.input}
          />
          <FieldLabel label="Wake at" />
          <TextInput
            accessibilityLabel="Wake at"
            value={policy.sleep_schedule.end}
            onChangeText={(end) => patch({ sleep_schedule: { ...policy.sleep_schedule, end } })}
            style={formStyles.input}
          />
          <Text style={shellStyles.mutedText}>Time zone: {policy.sleep_schedule.timezone}</Text>
        </View>
      ) : null}
      <View style={formStyles.selectableRow}>
        <Text style={formStyles.rowTitle}>Chime for upcoming plans</Text>
        <Switch
          accessibilityLabel="Chime for upcoming plans"
          value={policy.chime}
          onValueChange={(chime) => patch({ chime })}
        />
      </View>
    </View>
  );
}

function ManagedDisplay({
  display,
  members,
  busy,
  onSaved,
  onRevoked,
}: {
  display: CalendarDisplay;
  members: CalendarMember[];
  busy: boolean;
  onSaved: () => Promise<void>;
  onRevoked: () => Promise<void>;
}) {
  const [name, setName] = useState(display.name);
  const [policy, setPolicy] = useState(display.policy);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setName(display.name);
    setPolicy(display.policy);
  }, [display]);
  async function save() {
    try {
      setError(null);
      await apiClient.calendarDisplayUpdate(display.id, {
        operation_id: operationId("display-update"),
        expected_version: display.version,
        name: name.trim(),
        policy,
      });
      await onSaved();
    } catch (caught) {
      setError(formatError(caught));
    }
  }
  return (
    <View style={calendarStyles.requestCard}>
      <Text style={formStyles.rowTitle}>{display.name}</Text>
      <Text style={formStyles.rowMeta}>
        {display.status} · policy version {display.policy_version} · last contact{" "}
        {display.last_contact_at ? new Date(display.last_contact_at).toLocaleString() : "never"}
      </Text>
      {error ? <InlineNotice tone="error" message={error} /> : null}
      {display.status !== "revoked" ? (
        <>
          <FieldLabel label="Approved device name" />
          <TextInput
            accessibilityLabel={`Approved device name for ${display.name}`}
            maxLength={80}
            value={name}
            onChangeText={setName}
            style={formStyles.input}
          />
          <PolicyEditor policy={policy} members={members} onChange={setPolicy} />
          <ActionButton
            disabled={busy || !name.trim()}
            label={`Save ${display.name} settings`}
            onPress={() => void save()}
            requiresManage
          />
          <ActionButton
            disabled={busy}
            label={`Revoke ${display.name}`}
            onPress={() =>
              Alert.alert("Revoke display?", `${display.name} will clear on its next refresh.`, [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Revoke",
                  style: "destructive",
                  onPress: () => void onRevoked(),
                },
              ])
            }
            requiresManage
            variant="danger"
          />
        </>
      ) : null}
    </View>
  );
}

export function CalendarDisplayManagementPanel({
  members,
  onClose,
  onAccessRevoked,
}: {
  members: CalendarMember[];
  onClose: () => void;
  onAccessRevoked: () => void;
}) {
  const [code, setCode] = useState("");
  const [pairing, setPairing] = useState<CalendarDisplayPairingDetails | null>(null);
  const [policy, setPolicy] = useState<CalendarDisplayPolicy | null>(null);
  const [deviceName, setDeviceName] = useState("");
  const [previewCurrent, setPreviewCurrent] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [displays, setDisplays] = useState<CalendarDisplay[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  async function load() {
    try {
      setDisplays((await apiClient.calendarDisplays()).items);
    } catch (caught) {
      if (caught instanceof ApiClientError && caught.status === 403) onAccessRevoked();
      setError(formatError(caught));
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function lookup(requestedPolicy?: CalendarDisplayPolicy) {
    const user_code = code.toUpperCase().replace(/[\s-]/g, "");
    if (!user_code || busy) return;
    const requestSequence = ++sequence.current;
    setBusy(true);
    setError(null);
    try {
      const details = await apiClient.calendarDisplayPairLookup({
        user_code,
        ...(requestedPolicy ? { policy: requestedPolicy } : {}),
      });
      if (requestSequence !== sequence.current) return;
      setPairing(details);
      setPolicy(details.preview.policy);
      setDeviceName(details.device_name);
      setPreviewCurrent(true);
      setConfirmed(false);
    } catch (caught) {
      if (requestSequence === sequence.current) {
        setPreviewCurrent(false);
        setError(formatError(caught));
        if (caught instanceof ApiClientError && caught.status === 403) onAccessRevoked();
      }
    } finally {
      if (requestSequence === sequence.current) setBusy(false);
    }
  }
  async function approve() {
    if (!pairing || !previewCurrent || !confirmed || !deviceName.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.calendarDisplayApprove(pairing.pairing_id, {
        operation_id: operationId("display-approve"),
        expected_challenge: pairing.expected_challenge,
        device_name: deviceName.trim(),
        policy: pairing.preview.policy,
      });
      setPairing(null);
      setPolicy(null);
      setCode("");
      setConfirmed(false);
      await load();
    } catch (caught) {
      setPreviewCurrent(false);
      setConfirmed(false);
      setError(`${formatError(caught)} Refresh the exact preview before retrying.`);
    } finally {
      setBusy(false);
    }
  }
  async function revoke(display: CalendarDisplay) {
    setBusy(true);
    setError(null);
    try {
      await apiClient.calendarDisplayRevoke(display.id, {
        operation_id: operationId("display-revoke"),
        expected_version: display.version,
      });
      await load();
    } catch (caught) {
      setError(formatError(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SectionCard
      title="Pair a display"
      subtitle="Configure and approve a signed-out screen only after checking its exact safe preview."
    >
      {error ? <InlineNotice tone="error" message={error} /> : null}
      <FieldLabel label="Display code" />
      <TextInput
        accessibilityLabel="Display code"
        autoCapitalize="characters"
        maxLength={12}
        onChangeText={setCode}
        placeholder="ABCD EFGH"
        placeholderTextColor={colors.textSubtle}
        style={formStyles.input}
        value={code}
      />
      <ActionButton
        disabled={!code.trim() || busy}
        label="Look up display"
        onPress={() => void lookup()}
        requiresManage
      />
      {pairing && policy ? (
        <View style={calendarStyles.requestCard}>
          <Text style={calendarStyles.sectionTitle}>{pairing.device_name}</Text>
          <Text style={calendarStyles.pairedCode}>{pairing.code}</Text>
          <Text style={shellStyles.mutedText}>Expires {new Date(pairing.expires_at).toLocaleTimeString()}</Text>
          <FieldLabel label="Approved device name" />
          <TextInput
            accessibilityLabel="Approved device name"
            maxLength={80}
            value={deviceName}
            onChangeText={(name) => {
              setDeviceName(name);
              setConfirmed(false);
            }}
            style={formStyles.input}
          />
          <PolicyEditor
            policy={policy}
            members={members}
            onChange={(next) => {
              setPolicy(next);
              setPreviewCurrent(false);
              setConfirmed(false);
            }}
          />
          {!previewCurrent ? (
            <InlineNotice
              tone="warning"
              message="Settings changed. Refresh the exact preview; the prior result cannot be approved."
            />
          ) : null}
          <ActionButton
            disabled={busy || previewCurrent}
            label="Refresh exact preview"
            onPress={() => void lookup(policy)}
            requiresManage
          />
          {!previewCurrent ? (
            <Text style={shellStyles.mutedText}>The prior preview is hidden until refresh completes.</Text>
          ) : pairing.preview.items.length === 0 ? (
            <Text style={calendarStyles.empty}>No publishable items in preview.</Text>
          ) : (
            pairing.preview.items.map((item) => (
              <Text key={item.id} style={calendarStyles.eventTitle}>
                {item.safe_label} · {item.start.replace("T", " ")} to {item.end.replace("T", " ")}
              </Text>
            ))
          )}
          <View style={formStyles.selectableRow}>
            <Text style={formStyles.rowTitle}>I checked this code, device name and exact preview</Text>
            <Switch
              accessibilityLabel="Confirm exact display preview"
              disabled={!previewCurrent}
              value={confirmed}
              onValueChange={setConfirmed}
            />
          </View>
          <ActionButton
            disabled={busy || !previewCurrent || !confirmed || !deviceName.trim()}
            label="Approve this exact display"
            onPress={() => void approve()}
            requiresManage
          />
        </View>
      ) : null}
      <Text style={calendarStyles.sectionTitle}>Paired displays</Text>
      {displays.length === 0 ? (
        <Text style={shellStyles.mutedText}>No paired displays.</Text>
      ) : (
        displays.map((display) => (
          <ManagedDisplay
            key={display.id}
            display={display}
            members={members}
            busy={busy}
            onSaved={load}
            onRevoked={() => revoke(display)}
          />
        ))
      )}
      <ActionButton label="Done" variant="secondary" onPress={onClose} />
    </SectionCard>
  );
}
