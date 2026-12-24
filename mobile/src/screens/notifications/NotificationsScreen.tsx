import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, Switch, Text, TextInput, View } from "react-native";

import { apiClient } from "../../api/client";
import type { AuthSessionResponse, FamilyModule, NotificationItem, NotificationListResponse, NotificationSettings } from "../../api/models";
import { ActionButton } from "../../components/ActionButton";
import { InlineNotice } from "../../components/InlineNotice";
import { ScreenHeader } from "../../components/ScreenHeader";
import { SectionCard } from "../../components/SectionCard";
import type { AppTab } from "../../navigation/types";
import { cardStyles } from "../../styles/cards";
import { formStyles } from "../../styles/forms";
import { shellStyles } from "../../styles/shell";
import { useFormTheme } from "../../styles/themedForms";
import { formatError, isParentRole } from "../../utils/format";
import { relatedTab } from "../../features/notifications/lib/relatedTab";
import type { RelatedNavigationContext } from "../../features/notifications/lib/relatedTab";
import { availableCalendarReminder } from "../../features/notifications/lib/calendarReminderActions";
import { CalendarInboxReminderActions } from "../../features/notifications/components/CalendarInboxReminderActions";
import type { NativePushBinding } from "../../features/notifications/lib/useNativePush";
import { DirectWakeControl } from "../../features/notifications/components/DirectWakeControl";

type ReminderDraft = Omit<NotificationSettings, "due_soon_hours"> & { due_soon_hours: string };
type ReminderState = { key: string; server: NotificationSettings; draft: ReminderDraft };

function reminderState(key: string, server: NotificationSettings): ReminderState {
  return { key, server, draft: { ...server, due_soon_hours: String(server.due_soon_hours) } };
}

export function NotificationsScreen({ modules, session, onNavigate, nativePush }: {
  modules: FamilyModule[];
  session: AuthSessionResponse;
  onNavigate: (tab: AppTab, context?: RelatedNavigationContext) => void;
  nativePush?: NativePushBinding;
}) {
  const formTheme = useFormTheme();
  const [focusedInput, setFocusedInput] = useState<keyof ReminderDraft | null>(null);
  const grantKey = JSON.stringify(modules.map((module) => [module.key, module.can_manage !== false]).sort());
  const key = `${session.user.id}:${session.user.household_id}:${session.user.role}:${grantKey}`;
  const liveKey = useRef(key);
  liveKey.current = key;
  const mounted = useRef(false);
  const generation = useRef(0);
  const actionGeneration = useRef(0);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const unreadOnly = useRef(false);
  const [view, setView] = useState<"inbox" | "settings">("inbox");
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const settingsGeneration = useRef(0);
  const [loading, setLoading] = useState(true);
  const [inbox, setInbox] = useState<{ key: string; data: NotificationListResponse } | null>(null);
  const [reminders, setReminders] = useState<ReminderState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const parent = isParentRole(session.user.role);
  const allowedRole = parent || session.user.role === "CHILD";
  // These are user-owned inbox/preferences, not module administration.
  // The backend scopes writes to the authenticated user, including children.
  const settingsEnabled = allowedRole;
  const choresEnabled = modules.some((module) => module.key === "chores");
  const calendarEnabled = modules.some((module) => module.key === "calendar");
  const canManage = allowedRole;
  const data = inbox?.key === key ? inbox.data : null;
  const reminder = reminders?.key === key && settingsEnabled ? reminders : null;
  const deviceChannels = modules.filter((module) => ["calendar", "chores"].includes(module.key));
  const visibleDeviceChannels = deviceChannels.filter((module) =>
    nativePush?.state.status !== "enabled" ||
    !nativePush.state.enabledModules?.includes(module.key),
  );

  const load = useCallback(async () => {
    const request = ++generation.current;
    const current = () => mounted.current && liveKey.current === key && generation.current === request;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await apiClient.listNotifications({ unread: unreadOnly.current ? 1 : 0, limit: 200 });
      if (!current()) return;
      setInbox({ key, data: response });

    } catch (error) {
      if (current()) setLoadError(formatError(error));
    } finally {
      if (current()) setLoading(false);
    }
  }, [key]);

  const loadSettings = useCallback(async () => {
    const request = ++settingsGeneration.current;
    const current = () => mounted.current && liveKey.current === key && settingsGeneration.current === request;
    if (!settingsEnabled) { setSettingsLoading(false); return; }
    setSettingsLoading(true);
    setSettingsError(null);
    try {
      const settings = await apiClient.getNotificationSettings();
      if (!current()) return;
      if (settings.chores) {
        setReminders(reminderState(key, settings.chores));
      } else {
        setReminders(null);
      }
    } catch (error) {
      if (current()) setSettingsError(formatError(error));
    } finally {
      if (current()) setSettingsLoading(false);
    }
  }, [choresEnabled, key, settingsEnabled]);

  useEffect(() => {
    mounted.current = true;
    busyRef.current = false;
    setBusy(false);
    unreadOnly.current = false;
    setView("inbox");
    setActionError(null);
    setNotice(null);
    void load();
    void loadSettings();
    return () => {
      mounted.current = false;
      generation.current += 1;
      settingsGeneration.current += 1;
      actionGeneration.current += 1;
      busyRef.current = false;
    };
  }, [load, loadSettings]);

  async function runAction(operation: (current: () => boolean) => Promise<void>, needsInbox = true) {
    if (!mounted.current || liveKey.current !== key || !canManage || (needsInbox && (!data || loading)) || busyRef.current) return;
    const request = ++actionGeneration.current;
    const current = () => mounted.current && liveKey.current === key && actionGeneration.current === request;
    busyRef.current = true;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      await operation(current);
    } catch (error) {
      if (current()) setActionError(formatError(error));
    } finally {
      if (current()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  function markRead(item?: NotificationItem) {
    void runAction(async (current) => {
      if (item) await apiClient.markNotificationRead(item.id);
      else await apiClient.markAllNotificationsRead();
      if (current()) await load();
    });
  }

  function saveReminders() {
    if (!reminder) return;
    const draft = reminder.draft;
    const validTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
    const hours = Number(draft.due_soon_hours);
    if (!validTime(draft.daily_digest_time) ||
        (draft.quiet_hours_start !== "" && !validTime(draft.quiet_hours_start)) ||
        (draft.quiet_hours_end !== "" && !validTime(draft.quiet_hours_end)) ||
        !/^\d+$/.test(draft.due_soon_hours) || hours < 1 || hours > 168) {
      setNotice(null);
      setActionError("Use HH:MM times and whole due soon hours from 1 to 168.");
      return;
    }
    void runAction(async (current) => {
      const { push_enabled: _push, ...preferences } = draft;
      const response = await apiClient.updateNotificationSettings("chores", {
        ...preferences,
        due_soon_hours: hours,
      });
      if (!current()) return;
      setReminders(reminderState(key, response.settings));
      setNotice("Reminder settings saved.");
    }, false);
  }

  function edit<K extends keyof ReminderDraft>(field: K, value: ReminderDraft[K]) {
    if (!canManage || busyRef.current || settingsLoading) return;
    setNotice(null);
    setReminders((previous) => previous?.key === key ? { ...previous, draft: { ...previous.draft, [field]: value } } : previous);
  }

  const editable = canManage && !busy && !settingsLoading;
  function toggle(label: string, field: "in_app_enabled" | "daily_digest_enabled" | "due_soon_enabled" | "approval_notifications_enabled") {
    return <View style={[formStyles.selectableRow, formTheme.row]}>
      <Text style={[formStyles.rowTitle, formTheme.title]}>{label}</Text>
      <Switch accessibilityLabel={label} disabled={!editable} value={reminder?.draft[field] ?? false} onValueChange={(value) => edit(field, value)} trackColor={formTheme.switchTrack} thumbColor={formTheme.switchThumb} ios_backgroundColor={formTheme.switchTrack.false} />
    </View>;
  }
  function input(label: string, field: "daily_digest_time" | "due_soon_hours" | "quiet_hours_start" | "quiet_hours_end") {
    return <View>
      <Text style={[formStyles.fieldLabel, formTheme.label]}>{label}</Text>
      <TextInput accessibilityLabel={label} editable={editable} value={reminder?.draft[field] ?? ""} onChangeText={(value) => edit(field, value)} style={[formStyles.input, formTheme.input, focusedInput === field && formTheme.inputFocused]} keyboardType={field === "due_soon_hours" ? "number-pad" : "default"} autoCapitalize="none" placeholder={field === "due_soon_hours" ? "1–168" : "HH:MM"} placeholderTextColor={formTheme.placeholder} onFocus={() => setFocusedInput(field)} onBlur={() => setFocusedInput(null)} />
    </View>;
  }

  function choice(label: string, selected: boolean, onPress: () => void, disabled = false) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
      style={[formStyles.choiceButton, selected && formStyles.choiceButtonSelected]}>
      <Text style={[formStyles.choiceButtonText, selected && formStyles.choiceButtonTextSelected]}>{selected ? "✓ " : ""}{label}</Text>
    </Pressable>;
  }
  const dirty = reminder && JSON.stringify(reminder.draft) !== JSON.stringify(reminderState(key, reminder.server).draft);

  return <View>
    <ScreenHeader title="Notifications" subtitle="Your household inbox" trailing={view === "inbox" ? <ActionButton label="Refresh" variant="secondary" disabled={loading || busy} onPress={() => { void load(); }} /> : undefined} />
    <View style={formStyles.inlineButtons}>
      {choice("Inbox", view === "inbox", () => setView("inbox"))}
      {choice("Settings", view === "settings", () => setView("settings"))}
    </View>
    {view === "inbox" ? <>
      <View style={formStyles.inlineButtons}>
        {choice("All", !unreadOnly.current, () => { unreadOnly.current = false; void load(); }, busy)}
        {choice("Unread", unreadOnly.current, () => { unreadOnly.current = true; void load(); }, busy)}
      </View>
      {loading ? <Text style={shellStyles.mutedText}>Loading notifications...</Text> : null}
      {loadError ? <View><InlineNotice tone="error" message={loadError} /><ActionButton label="Retry" disabled={loading || busy} onPress={() => { void load(); }} /></View> : null}
    </> : null}
    {actionError ? <InlineNotice tone="error" message={actionError} /> : null}
    {notice ? <Text style={shellStyles.mutedText}>{notice}</Text> : null}
    {view === "inbox" && data ? <SectionCard title="Inbox" subtitle={`${data.unread_count} unread`}>
      {canManage ? <ActionButton label="Mark all read" disabled={loading || busy || data.unread_count === 0} variant="secondary" onPress={() => markRead()} /> : null}
      {data.items.length === 0 ? <Text style={shellStyles.mutedText}>{unreadOnly.current ? "No unread notifications." : "No notifications yet."}</Text> : data.items.map((item) => {
        const destination = relatedTab(item, modules, parent);
        const calendarReminder = calendarEnabled ? availableCalendarReminder(item) : null;
        const itemWritable = canManage;
        return <View key={item.id} style={cardStyles.reviewItem}>
          <Text style={formStyles.rowTitle}>{item.title}</Text>
          <Text style={shellStyles.mutedText}>{item.body}</Text>
          <Text style={formStyles.rowMeta}>{item.read_at ? "Read" : "Unread"}</Text>
          <View style={formStyles.inlineButtons}>
            {itemWritable && !item.read_at ? <ActionButton label={`Mark read: ${item.title}`} variant="secondary" disabled={loading || busy} onPress={() => markRead(item)} /> : null}
            {allowedRole && destination ? <ActionButton label="Open related page" variant="secondary" onPress={() => {
              const currentDestination = relatedTab(item, modules, parent);
              if (liveKey.current === key && JSON.stringify(currentDestination) === JSON.stringify(destination))
                destination.context
                  ? onNavigate(destination.tab, destination.context)
                  : onNavigate(destination.tab);
            }} /> : null}
          </View>
          {calendarReminder ? <CalendarInboxReminderActions accountKey={key} disabled={loading || busy} reminder={calendarReminder} onRefresh={load} /> : null}
        </View>;
      })}
    </SectionCard> : null}
    {view === "settings" ? <>
    {settingsLoading ? <Text style={shellStyles.mutedText}>Loading reminder settings...</Text> : null}
    {settingsError ? <View><InlineNotice tone="error" message={settingsError} /><ActionButton label="Retry reminder settings" disabled={settingsLoading || busy} onPress={() => { void loadSettings(); }} /></View> : null}
    {dirty ? <Text accessibilityLiveRegion="polite" style={shellStyles.mutedText}>Unsaved reminder changes</Text> : null}
    {reminder ? <SectionCard title="Chore reminders" subtitle={canManage ? "Reminder preferences" : "View-only reminder preferences"}>
      {toggle("In-app notifications", "in_app_enabled")}
      {toggle("Daily chore digest", "daily_digest_enabled")}
      {input("Daily digest time", "daily_digest_time")}
      {toggle("Upcoming chore reminders", "due_soon_enabled")}
      {input("Due soon hours", "due_soon_hours")}
      {toggle("Submission and approval alerts", "approval_notifications_enabled")}
      {input("Quiet hours start", "quiet_hours_start")}
      {input("Quiet hours end", "quiet_hours_end")}
      {canManage ? <View style={formStyles.inlineButtons}><ActionButton label="Save reminder settings" disabled={!editable} onPress={saveReminders} /></View> : null}
    </SectionCard> : null}
    {calendarEnabled ? <SectionCard title="Calendar reminders">
      <Text style={shellStyles.mutedText}>Calendar invitations, upcoming plans, request decisions, quiet hours, and channel state are managed in Calendar.</Text>
      <ActionButton label="Open Calendar reminders" variant="secondary" onPress={() => onNavigate("calendar")} />
    </SectionCard> : null}
    <SectionCard title="Device notifications">
      <Text accessibilityLiveRegion="polite" style={shellStyles.mutedText}>{nativePush?.state.message ?? "Native push notifications are not available in this preview."}</Text>
      {nativePush ? <View style={formStyles.inlineButtons}>
        {["error", "unavailable"].includes(nativePush.state.status) ? <ActionButton label="Retry device notifications" variant="secondary" disabled={busy || nativePush.state.busy} onPress={nativePush.refresh} /> : null}
        {visibleDeviceChannels.map((module) => (
          <ActionButton key={module.key} label={deviceChannels.length === 1 ? "Enable device notifications" : `Enable ${module.name} device notifications`} variant="secondary" disabled={busy || nativePush.state.busy || ["loading", "unavailable", "signed-out"].includes(nativePush.state.status)} onPress={() => nativePush.enable(module.key)} />
        ))}
        <ActionButton label="Disable device notifications" variant="secondary" disabled={busy || nativePush.state.busy || !nativePush.state.hasRegistration || nativePush.state.status === "signed-out"} onPress={nativePush.disable} />
      </View> : null}
      <DirectWakeControl
        api={apiClient}
        session={session}
        enabled={nativePush?.state.status === "enabled" && nativePush.state.hasRegistration}
      />
    </SectionCard>
    <SectionCard title="Browser push">
      <Text style={shellStyles.mutedText}>Browser push is managed separately on the website; you may need to sign in there separately.</Text>
      {canManage && data && !loadError ? <ActionButton label="Manage browser push" variant="secondary" disabled={loading || busy} onPress={() => {
        void runAction(async () => { await Linking.openURL("https://family.multihost.ing/chore/notifications"); });
      }} /> : null}
    </SectionCard>
    </> : null}
  </View>;
}
