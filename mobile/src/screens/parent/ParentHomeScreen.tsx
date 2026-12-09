import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { apiClient } from "../../api/client";
import type { AuthSessionResponse, FamilyModule } from "../../api/models";
import { ActionButton } from "../../components/ActionButton";
import { InlineNotice } from "../../components/InlineNotice";
import { ScreenHeader } from "../../components/ScreenHeader";
import { SectionCard } from "../../components/SectionCard";
import { hasMobileDashboardCard } from "../../modules/registry";
import type { AppTab } from "../../navigation/types";
import { cardStyles } from "../../styles/cards";
import { formStyles } from "../../styles/forms";
import { shellStyles } from "../../styles/shell";
import { formatCents, formatError, isParentRole } from "../../utils/format";
import { ParentTodayQueue } from "./ParentTodayQueue";
import { useParentToday } from "./useParentToday";

type DiscoveredAuthority = {
  acknowledged: boolean;
  modules: FamilyModule[];
  moduleKey: string;
  scope: string;
  startedFromKey: string;
};

function moduleAuthorityKey(modules: FamilyModule[]): string {
  return [...modules]
    .sort((left, right) => left.key.localeCompare(right.key))
    .map(
      (module) =>
        `${module.key}:${
          module.can_manage === true
            ? "manage"
            : module.can_manage === false
              ? "view"
              : "legacy"
        }`,
    )
    .join("|");
}

function isAccessDenial(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    [401, 403].includes(Number(error.status))
  );
}

export function ParentHomeScreen({
  modules,
  onModulesLoaded,
  onNavigate,
  session,
}: {
  modules: FamilyModule[];
  onModulesLoaded: (modules: FamilyModule[]) => void;
  onNavigate?: (
    tab: AppTab,
    context?: { childId?: number; date?: string },
  ) => void;
  session: AuthSessionResponse;
}) {
  const parent = isParentRole(session.user.role);
  const scope = `${session.user.id}:${session.user.household_id}:${session.user.role}`;
  const [clearedSession, setClearedSession] = useState<AuthSessionResponse | null>(null);
  const [deniedScope, setDeniedScope] = useState<string | null>(null);
  const sessionCleared = clearedSession === session;
  const blocked = sessionCleared || deniedScope === scope;
  const propsModuleKey = moduleAuthorityKey(modules);
  const [authority, setAuthority] = useState<DiscoveredAuthority | null>(null);
  const authorityValid =
    authority?.scope === scope &&
    (propsModuleKey === authority.moduleKey ||
      (!authority.acknowledged &&
        propsModuleKey === authority.startedFromKey));
  const effectiveModules = blocked ? [] : authorityValid ? authority.modules : modules;
  const effectiveModuleKey = moduleAuthorityKey(effectiveModules);
  const permissionScope = `${scope}:${effectiveModuleKey}`;
  const [moduleLoading, setModuleLoading] = useState(parent);
  const [moduleError, setModuleError] = useState<string | null>(null);
  const [treeCount, setTreeCount] = useState<{
    permissionScope: string;
    count: number;
  } | null>(null);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [discoveryRevision, setDiscoveryRevision] = useState(0);
  const discoveryGeneration = useRef(0);
  const treeRequest = useRef<AbortController | null>(null);
  const publish = useRef(onModulesLoaded);
  const scopeRef = useRef(scope);
  const propsModuleKeyRef = useRef(propsModuleKey);
  const effectiveModuleKeyRef = useRef(effectiveModuleKey);
  publish.current = onModulesLoaded;
  scopeRef.current = scope;
  propsModuleKeyRef.current = propsModuleKey;
  effectiveModuleKeyRef.current = effectiveModuleKey;

  const today = useParentToday({ enabled: parent && !blocked, permissionScope });
  const choresModule = effectiveModules.find((module) => module.key === "chores");
  const homeschoolModule = effectiveModules.find(
    (module) => module.key === "homeschool",
  );
  const choresEnabled =
    parent && hasMobileDashboardCard("chores") && choresModule !== undefined;
  const homeschoolEnabled =
    parent &&
    hasMobileDashboardCard("homeschool") &&
    homeschoolModule !== undefined;

  const discoverModules = useCallback(async () => {
    if (!parent || sessionCleared) return;
    const request = ++discoveryGeneration.current;
    const requestedScope = scope;
    const requestedPropsKey = propsModuleKeyRef.current;
    const requestedEffectiveKey = effectiveModuleKeyRef.current;
    const authentication = apiClient.authenticationGeneration;
    const current = () =>
      discoveryGeneration.current === request &&
      scopeRef.current === requestedScope &&
      effectiveModuleKeyRef.current === requestedEffectiveKey &&
      authentication === apiClient.authenticationGeneration;
    setModuleLoading(true);
    setModuleError(null);
    try {
      const response = await apiClient.getMyModules();
      if (!current()) return;
      setDeniedScope(null);
      const responseKey = moduleAuthorityKey(response.modules);
      setAuthority({
        acknowledged: responseKey === requestedPropsKey,
        modules: response.modules,
        moduleKey: responseKey,
        scope: requestedScope,
        startedFromKey: requestedPropsKey,
      });
      setDiscoveryRevision((revision) => revision + 1);
      publish.current(response.modules);
    } catch (error) {
      if (!current()) return;
      setModuleError(formatError(error));
      if (isAccessDenial(error)) {
        setDeniedScope(scope);
        setAuthority(null);
        setTreeCount(null);
        treeRequest.current?.abort();
        publish.current([]);
      }
    } finally {
      if (current()) setModuleLoading(false);
    }
  }, [parent, scope, sessionCleared]);

  useEffect(() => {
    if (authority?.scope !== scope) return;
    if (propsModuleKey === authority.moduleKey && !authority.acknowledged) {
      setAuthority((current) =>
        current === authority ? { ...current, acknowledged: true } : current,
      );
      return;
    }
    if (!authorityValid) {
      discoveryGeneration.current += 1;
      treeRequest.current?.abort();
      treeRequest.current = null;
      setTreeCount(null);
      setTreeError(null);
      setAuthority(null);
    }
  }, [authority, authorityValid, propsModuleKey, scope]);

  useEffect(() => {
    void discoverModules();
    return () => {
      discoveryGeneration.current += 1;
    };
  }, [discoverModules]);

  useEffect(() => {
    treeRequest.current?.abort();
    treeRequest.current = null;
    setTreeCount(null);
    setTreeError(null);
    const treeEnabled =
      parent &&
      authorityValid &&
      authority?.moduleKey === effectiveModuleKey &&
      effectiveModules.some((module) => module.key === "family-tree") &&
      hasMobileDashboardCard("family-tree");
    if (!treeEnabled) return;

    const controller = new AbortController();
    const requestedPermissionScope = permissionScope;
    treeRequest.current = controller;
    let active = true;
    void (async () => {
      try {
        const collection = await (Reflect.apply(
          apiClient.getFamilyTreeCollection,
          apiClient,
          [{ signal: controller.signal }],
        ) as ReturnType<typeof apiClient.getFamilyTreeCollection>);
        if (
          active &&
          !controller.signal.aborted &&
          effectiveModuleKeyRef.current === effectiveModuleKey
        ) {
          setTreeCount({
            permissionScope: requestedPermissionScope,
            count: collection.active_people_count,
          });
        }
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        setTreeError(formatError(error));
        if (isAccessDenial(error)) {
          const revoked = effectiveModules.filter(
            (module) => module.key !== "family-tree",
          );
          setAuthority({
            acknowledged: false,
            modules: revoked,
            moduleKey: moduleAuthorityKey(revoked),
            scope,
            startedFromKey: propsModuleKeyRef.current,
          });
          publish.current(revoked);
        }
      } finally {
        if (treeRequest.current === controller) treeRequest.current = null;
      }
    })();
    return () => {
      active = false;
      controller.abort();
      if (treeRequest.current === controller) treeRequest.current = null;
    };
  }, [
    authority?.moduleKey,
    authorityValid,
    discoveryRevision,
    effectiveModuleKey,
    parent,
    permissionScope,
    scope,
  ]);

  useEffect(
    () =>
      apiClient.subscribeAuthentication(() => {
        discoveryGeneration.current += 1;
        setClearedSession(session);
        publish.current([]);
        treeRequest.current?.abort();
        treeRequest.current = null;
        setAuthority(null);
        setTreeCount(null);
        setTreeError(null);
        setModuleError(null);
        setModuleLoading(false);
      }),
    [session],
  );

  const refresh = useCallback(() => {
    if (!blocked) void today.refresh();
    void discoverModules();
  }, [blocked, discoverModules, today.refresh]);

  function action(label: string, tab: AppTab) {
    return onNavigate ? (
      <ActionButton
        label={label}
        onPress={() => onNavigate(tab)}
        variant="secondary"
      />
    ) : null;
  }

  if (!parent) {
    return (
      <InlineNotice
        tone="warning"
        message="Parent Home is unavailable for this account."
      />
    );
  }

  return (
    <View>
      <ScreenHeader
        title="Home"
        subtitle="Today’s household actions"
        trailing={
          <ActionButton
            compact
            disabled={moduleLoading || today.state.loading}
            label={moduleLoading || today.state.loading ? "Refreshing" : "Refresh"}
            onPress={refresh}
            variant="secondary"
          />
        }
      />
      {moduleError !== null ? (
        <InlineNotice tone="error" message={moduleError} />
      ) : null}
      {treeError !== null ? (
        <InlineNotice tone="error" message={treeError} />
      ) : null}
      {!blocked && <ParentTodayQueue
        canManageChores={choresModule?.can_manage === true}
        canManageHomeschool={homeschoolModule?.can_manage === true}
        choresEnabled={choresEnabled}
        homeschoolEnabled={homeschoolEnabled}
        onNavigate={onNavigate}
        onRefresh={() => void today.refresh()}
        onRetry={(section) => void today.retry(section)}
        state={today.state}
      />}
      {choresEnabled && today.state.data?.household !== null &&
      today.state.data?.household !== undefined ? (
        <SectionCard title="Household summary">
          <View style={shellStyles.splitRow}>
            <Text>Active children</Text>
            <Text>{today.state.data.household.active_children}</Text>
          </View>
          <View style={shellStyles.splitRow}>
            <Text>Total amount owed</Text>
            <Text>{formatCents(today.state.data.household.total_owed_cents)}</Text>
          </View>
        </SectionCard>
      ) : null}
      {onNavigate ? (
        <SectionCard title="Quick Actions">
          <View style={formStyles.inlineButtons}>
            {choresEnabled ? (
              <>
                {action(
                  choresModule?.can_manage === true
                    ? "Manage Children"
                    : "View Children",
                  "children",
                )}
                {action(
                  choresModule?.can_manage === true
                    ? "Open Review"
                    : "View Review",
                  "review",
                )}
                {action("Money & History", "money")}
              </>
            ) : null}
            {homeschoolEnabled
              ? action(
                  homeschoolModule?.can_manage === true
                    ? "Open Homeschool"
                    : "View Homeschool",
                  "homeschool",
                )
              : null}
            {authorityValid &&
            treeCount?.permissionScope === permissionScope &&
            effectiveModules.some((module) => module.key === "family-tree") &&
            hasMobileDashboardCard("family-tree")
              ? action(
                  treeCount.count === 0
                    ? "Start your family tree"
                    : "Open family tree",
                  "family-tree",
                )
              : null}
            {effectiveModules.some((module) => module.key === "recipes")
              ? action("Open Cookbook", "recipes")
              : null}
          </View>
        </SectionCard>
      ) : null}
      <SectionCard title="Enabled modules">
        {effectiveModules.length === 0 ? (
          <Text style={shellStyles.mutedText}>No modules loaded yet.</Text>
        ) : (
          <View style={cardStyles.chipRow}>
            {effectiveModules.map((module) => (
              <View key={module.key} style={cardStyles.moduleChip}>
                <Text style={cardStyles.moduleChipText}>{module.name}</Text>
              </View>
            ))}
          </View>
        )}
      </SectionCard>
    </View>
  );
}
