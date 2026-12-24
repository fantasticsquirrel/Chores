import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";

import { apiClient } from "./api/client";
import { ActionButton } from "./components/ActionButton";
import { InlineNotice } from "./components/InlineNotice";
import { SafeAreaScreen } from "./components/SafeAreaScreen";
import { useModules } from "./hooks/useModules";
import { nativePushOwnerPending } from "./hooks/reminderSessionLifecycle";
import { useSessionBootstrap } from "./hooks/useSessionBootstrap";
import { canAccessMobileModule } from "./modules/registry";
import { ModuleAccessProvider } from "./modules/ModuleAccessContext";
import { BottomNavigation } from "./navigation/BottomNavigation";
import { OverflowMenu } from "./navigation/OverflowMenu";
import { buildNavigationLayout, resolveActiveTab } from "./navigation/tabs";
import { AccountScreen } from "./screens/account/AccountScreen";
import { AdminScreen } from "./screens/admin/AdminScreen";
import { LoginScreen } from "./screens/auth/LoginScreen";
import { ChildTodayScreen } from "./screens/child/ChildTodayScreen";
import { HomeschoolScreen } from "./screens/homeschool/HomeschoolScreen";
import { ChildrenScreen } from "./screens/parent/ChildrenScreen";
import { ChoresScreen } from "./screens/parent/ChoresScreen";
import { ParentHomeScreen } from "./screens/parent/ParentHomeScreen";
import { ParentReviewScreen } from "./screens/parent/ReviewScreen";
import { MoneyScreen } from "./screens/parent/MoneyScreen";
import { DiscoveryLabScreen } from "./screens/DiscoveryLabScreen";
import { FamilyTreeScreen } from "./screens/FamilyTreeScreen";
import { RecipesScreen } from "./screens/recipes/RecipesScreen";
import { NotificationsScreen } from "./screens/notifications/NotificationsScreen";
import {
  CalendarScreen,
  type CalendarExternalNavigation,
  type CalendarNavigationIntent,
} from "./screens/calendar/CalendarScreen";
import { CalendarDisplayScreen } from "./screens/calendar/CalendarDisplayScreen";
import { shellStyles } from "./styles/shell";
import { isParentRole } from "./utils/format";
import { useTheme } from "./theme/ThemeContext";
import { useNativePush } from "./features/notifications/lib/useNativePush";
import { resolveAttendanceNavigation } from "./features/homeschool/lib/attendanceNavigation";

export function AppShell() {
  const { definition, theme } = useTheme();
  const { loadModules, modules, modulesResolved, resetModules, setModules } =
    useModules();
  const {
    activeTab,
    bootstrapping,
    bootstrapError,
    clearSession,
    handleChildLogin,
    handleLogout,
    handleParentLogin,
    session,
    sessionResolution,
    setActiveTab,
  } = useSessionBootstrap({ loadModules, resetModules, setModules });

  const [moreOpen, setMoreOpen] = useState(false);
  const [choreContext, setChoreContext] = useState<{
    childId?: number;
    date?: string;
  }>({});
  const [calendarContext, setCalendarContext] =
    useState<CalendarNavigationIntent | null>(null);
  const [attendanceContext, setAttendanceContext] = useState<{
    childId: number;
    date: string;
    openEditor?: boolean;
    returnToCalendar?: boolean;
    returnEventId?: string;
    returnOccurrenceKey?: string;
  } | null>(null);
  const [homeschoolReturnContext, setHomeschoolReturnContext] = useState<{
    childId: number;
    date: string;
  } | null>(null);
  const [pairedDisplayOpen, setPairedDisplayOpen] = useState(false);
  const nativePushPending = nativePushOwnerPending({
    bootstrapping,
    sessionIndeterminate: sessionResolution === "indeterminate",
    signedIn: session !== null,
    modulesResolved: modulesResolved ?? false,
  });
  const nativePush = useNativePush(
    session,
    modules,
    (tab, context) => {
      if (tab === "calendar")
        setCalendarContext({ kind: "calendar", ...context });
      setActiveTab(tab);
    },
    nativePushPending,
  );
  useEffect(() => {
    setChoreContext({});
    setCalendarContext(null);
    setAttendanceContext(null);
    setHomeschoolReturnContext(null);
    setPairedDisplayOpen(false);
  }, [session?.user.id, session?.user.household_id]);
  useEffect(() => {
    if (
      session?.user.role === "CHILD" ||
      !canAccessMobileModule(modules, "homeschool")
    ) {
      setAttendanceContext(null);
      setHomeschoolReturnContext(null);
    }
    if (!canAccessMobileModule(modules, "calendar")) {
      setHomeschoolReturnContext(null);
    }
  }, [modules, session?.user.role]);
  const moreButtonRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const resetScroll = useCallback(
    () => scrollRef.current?.scrollTo({ y: 0, animated: false }),
    [],
  );
  useEffect(resetScroll, [activeTab, resetScroll]);
  const navigation = useMemo(
    () =>
      session === null
        ? { overflow: [], primary: [] }
        : buildNavigationLayout(session.user.role, modules),
    [modules, session],
  );

  useEffect(() => {
    if (session === null) {
      setMoreOpen(false);
      return;
    }
    const nextTab = resolveActiveTab(navigation, activeTab, session.user.role);
    if (nextTab !== activeTab) {
      setActiveTab(nextTab);
    }
  }, [activeTab, navigation, session, setActiveTab]);

  useEffect(() => {
    setMoreOpen(false);
  }, [navigation, session?.user.id, session?.user.role]);

  function handleCalendarNavigation(intent: CalendarExternalNavigation) {
    if (intent.kind === "calendar") {
      setHomeschoolReturnContext(null);
      setCalendarContext(intent);
      setActiveTab("calendar");
      return;
    }
    if (intent.kind === "inbox") {
      setActiveTab("notifications");
      return;
    }
    if (intent.kind === "chore") {
      if (!canAccessMobileModule(modules, "chores")) return;
      setChoreContext({ childId: intent.childId, date: intent.date });
      setActiveTab("chores");
      return;
    }
    if (
      !canAccessMobileModule(modules, "homeschool") ||
      session?.user.role === "CHILD"
    )
      return;
    const attendance = resolveAttendanceNavigation(intent);
    if (attendance === null) return;
    setAttendanceContext({
      childId: attendance.childId,
      date: attendance.date,
      openEditor: true,
      returnToCalendar: true,
      returnEventId: intent.eventId,
      returnOccurrenceKey: intent.returnOccurrenceKey,
    });
    setActiveTab("homeschool");
  }

  if (bootstrapping) {
    return (
      <SafeAreaScreen>
        <StatusBar style={definition.dark ? "light" : "dark"} />
        <View style={shellStyles.centeredPanel}>
          <ActivityIndicator color="#0f766e" size="large" />
          <Text style={shellStyles.mutedText}>Opening Family Manager</Text>
        </View>
      </SafeAreaScreen>
    );
  }

  if (session === null) {
    if (pairedDisplayOpen) {
      return (
        <CalendarDisplayScreen onExit={() => setPairedDisplayOpen(false)} />
      );
    }
    return (
      <LoginScreen
        apiBaseUrl={apiClient.apiBaseUrl}
        bootstrapError={bootstrapError}
        onChildLogin={handleChildLogin}
        onParentLogin={handleParentLogin}
        onOpenCalendarDisplay={() => setPairedDisplayOpen(true)}
      />
    );
  }

  const renderedTab = isParentRole(session.user.role) ? (
    <>
      {activeTab === "discovery-lab" &&
      canAccessMobileModule(modules, "discovery-lab") ? (
        <DiscoveryLabScreen session={session} modules={modules} />
      ) : null}
      {activeTab === "home" ? (
        <ParentHomeScreen
          modules={modules}
          onModulesLoaded={setModules}
          onNavigate={(tab, context) => {
            if (tab === "chores") setChoreContext(context ?? {});
            if (tab === "calendar")
              setCalendarContext({
                kind: "calendar",
                date: context?.date,
                eventId: context?.eventId,
                originalOccurrenceKey: context?.originalOccurrenceKey,
                requestId: context?.requestId,
              });
            setActiveTab(tab);
          }}
          session={session}
        />
      ) : null}
      {activeTab === "calendar" &&
      canAccessMobileModule(modules, "calendar") ? (
        <>
          {homeschoolReturnContext ? (
            <ActionButton
              compact
              label="Back to Homeschool"
              onPress={() => {
                setAttendanceContext({
                  ...homeschoolReturnContext,
                  openEditor: false,
                });
                setHomeschoolReturnContext(null);
                setCalendarContext(null);
                setActiveTab("homeschool");
              }}
              variant="secondary"
            />
          ) : null}
          <CalendarScreen
            initialIntent={calendarContext}
            modules={modules}
            reloadModules={loadModules}
            session={session}
            onNavigate={handleCalendarNavigation}
          />
        </>
      ) : null}
      {activeTab === "children" && canAccessMobileModule(modules, "chores") ? (
        <ChildrenScreen session={session} />
      ) : null}
      {activeTab === "chores" && canAccessMobileModule(modules, "chores") ? (
        <ChoresScreen
          session={session}
          initialChildId={choreContext.childId}
          initialDate={choreContext.date}
        />
      ) : null}
      {activeTab === "review" && canAccessMobileModule(modules, "chores") ? (
        <ParentReviewScreen />
      ) : null}
      {activeTab === "money" && canAccessMobileModule(modules, "chores") ? (
        <MoneyScreen />
      ) : null}
      {activeTab === "homeschool" &&
      canAccessMobileModule(modules, "homeschool") ? (
        <HomeschoolScreen
          initialAttendance={attendanceContext}
          modules={modules}
          onOpenCalendar={(plan) => {
            if (
              !canAccessMobileModule(modules, "calendar") ||
              !canAccessMobileModule(modules, "homeschool")
            )
              return;
            setAttendanceContext(null);
            setHomeschoolReturnContext({
              childId: plan.childId,
              date: plan.date,
            });
            setCalendarContext({
              kind: "calendar",
              date: plan.date,
              eventId: plan.eventId,
              originalOccurrenceKey: plan.originalOccurrenceKey,
            });
            setActiveTab("calendar");
          }}
          onReturnToCalendar={
            attendanceContext?.returnToCalendar
              ? () => {
                  setCalendarContext({
                    kind: "calendar",
                    date: attendanceContext.date,
                    eventId: attendanceContext.returnEventId,
                    originalOccurrenceKey:
                      attendanceContext.returnOccurrenceKey,
                  });
                  setAttendanceContext(null);
                  setActiveTab("calendar");
                }
              : undefined
          }
          session={session}
        />
      ) : null}
      {activeTab === "admin" && canAccessMobileModule(modules, "admin") ? (
        <AdminScreen
          onModulesChanged={async () => {
            await loadModules();
          }}
        />
      ) : null}
      {activeTab === "family-tree" &&
      canAccessMobileModule(modules, "family-tree") ? (
        <FamilyTreeScreen
          onViewChanged={resetScroll}
          key={`${session.user.household_id}:${session.user.id}`}
          session={session}
          modules={modules}
          onModulesLoaded={setModules}
        />
      ) : null}
      {activeTab === "recipes" && canAccessMobileModule(modules, "recipes") ? (
        <RecipesScreen
          session={session}
          modules={modules}
          onViewChanged={resetScroll}
        />
      ) : null}
      {activeTab === "notifications" ? (
        <NotificationsScreen
          session={session}
          modules={modules}
          onNavigate={(tab, context) => {
            if (tab === "calendar")
              setCalendarContext({ kind: "calendar", ...context });
            setActiveTab(tab);
          }}
          nativePush={nativePush}
        />
      ) : null}
      {activeTab === "account" ? (
        <AccountScreen
          modules={modules}
          onLogout={handleLogout}
          onPasswordChanged={() =>
            clearSession("Password changed. Sign in again.")
          }
          session={session}
        />
      ) : null}
    </>
  ) : activeTab === "account" ? (
    <AccountScreen
      modules={modules}
      onLogout={handleLogout}
      onPasswordChanged={() => clearSession("Password changed. Sign in again.")}
      session={session}
    />
  ) : activeTab === "discovery-lab" &&
    canAccessMobileModule(modules, "discovery-lab") ? (
    <DiscoveryLabScreen session={session} modules={modules} />
  ) : activeTab === "money" && canAccessMobileModule(modules, "chores") ? (
    <MoneyScreen readOnly />
  ) : activeTab === "notifications" ? (
    <NotificationsScreen
      session={session}
      modules={modules}
      onNavigate={(tab, context) => {
        if (tab === "calendar")
          setCalendarContext({ kind: "calendar", ...context });
        setActiveTab(tab);
      }}
      nativePush={nativePush}
    />
  ) : activeTab === "calendar" && canAccessMobileModule(modules, "calendar") ? (
    <CalendarScreen
      initialIntent={calendarContext}
      modules={modules}
      reloadModules={loadModules}
      session={session}
      onNavigate={handleCalendarNavigation}
    />
  ) : canAccessMobileModule(modules, "chores") ? (
    <ChildTodayScreen />
  ) : (
    <InlineNotice
      tone="warning"
      message="This module is not enabled for your account."
    />
  );

  const moduleKey = ["children", "chores", "review", "money", "today"].includes(
    activeTab,
  )
    ? "chores"
    : activeTab === "homeschool" ||
        activeTab === "admin" ||
        activeTab === "recipes" ||
        activeTab === "discovery-lab" ||
        activeTab === "family-tree" ||
        activeTab === "calendar"
      ? activeTab
      : null;
  const activeModule =
    moduleKey === null
      ? null
      : (modules.find((module) => module.key === moduleKey) ?? null);

  return (
    <SafeAreaScreen bottom={false} key={theme}>
      <StatusBar style={definition.dark ? "light" : "dark"} />
      <View style={shellStyles.appHeader}>
        <View>
          <Text style={shellStyles.appTitle}>Family Manager</Text>
          <Text style={shellStyles.headerSubline}>
            {session.user.role.replace("_", " ")}
          </Text>
        </View>
        <View style={shellStyles.sessionPill}>
          <Text style={shellStyles.sessionPillText} numberOfLines={1}>
            {session.user.email}
          </Text>
        </View>
      </View>
      {bootstrapError !== null ? (
        <InlineNotice tone="warning" message={bootstrapError} />
      ) : null}
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={shellStyles.screenContent}
        keyboardShouldPersistTaps="handled"
      >
        {moduleKey !== null ? (
          <ModuleAccessProvider
            key={`${session.user.household_id}:${session.user.id}:${moduleKey}`}
            module={activeModule}
          >
            {activeModule?.can_manage !== true ? (
              <InlineNotice tone="warning" message="View-only access" />
            ) : null}
            {renderedTab}
          </ModuleAccessProvider>
        ) : (
          renderedTab
        )}
      </ScrollView>
      <BottomNavigation
        activeTab={activeTab}
        layout={navigation}
        moreButtonRef={moreButtonRef}
        onNavigate={(tab) => {
          setActiveTab(tab);
          setMoreOpen(false);
        }}
        onOpenMore={() => setMoreOpen(true)}
      />
      <OverflowMenu
        activeTab={activeTab}
        items={navigation.overflow}
        onClose={() => setMoreOpen(false)}
        onNavigate={setActiveTab}
        returnFocusRef={moreButtonRef}
        visible={moreOpen}
      />
    </SafeAreaScreen>
  );
}
