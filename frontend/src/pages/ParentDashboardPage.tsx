import {
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactElement,
} from "react";

import {
  createParentTodayController,
  type ParentTodayState,
} from "@family-manager/family-api/today";
import type {
  TodaySection,
  TodaySectionKey,
} from "@family-manager/family-api/models";

import { apiClient } from "../api";
import { useAuth } from "../auth/useAuth";
import { FamilyTreeHomeShortcut } from "../features/family-tree/forms/FamilyTreeHomeShortcut";
import { hasWebDashboardCard } from "../modules/registry";
import { Badge, Button, ButtonLink, Card, InlineNotice } from "../ui";

const SECTION_ORDER: TodaySectionKey[] = [
  "approvals",
  "due",
  "homeschool",
  "inbox",
];

const SECTION_COPY: Record<
  TodaySectionKey,
  {
    title: string;
    empty: string;
    unavailable: string;
  }
> = {
  approvals: {
    title: "Approvals",
    empty: "No submissions are waiting for review.",
    unavailable: "Approvals are unavailable.",
  },
  due: {
    title: "Chores due",
    empty: "No chores are due today.",
    unavailable: "Due chores are unavailable.",
  },
  homeschool: {
    title: "Homeschool",
    empty: "Attendance is up to date for today.",
    unavailable: "Homeschool attendance is unavailable.",
  },
  inbox: {
    title: "Inbox",
    empty: "No unread notifications.",
    unavailable: "The inbox is unavailable.",
  },
};

type TodaySectionCardProps = {
  canManageChores: boolean;
  canManageHomeschool: boolean;
  date: string;
  retrying: boolean;
  section: TodaySection;
  sectionKey: TodaySectionKey;
  onRetry: (section: TodaySectionKey) => void;
};

export function ParentDashboardPage(): ReactElement {
  const { status, user, moduleKeys, manageableModuleKeys } = useAuth();
  const isParent =
    status === "authenticated" &&
    (user?.role === "PARENT" || user?.role === "PARENT_ADMIN");
  const choresEnabled =
    hasWebDashboardCard("chores") && moduleKeys.includes("chores");
  const homeschoolEnabled =
    hasWebDashboardCard("homeschool") && moduleKeys.includes("homeschool");
  const canManageChores = manageableModuleKeys.includes("chores");
  const canManageHomeschool = manageableModuleKeys.includes("homeschool");
  const scopeKey = buildTodayScopeKey(
    status,
    user,
    moduleKeys,
    manageableModuleKeys,
  );

  // A fresh controller is the render boundary for identity, household, role,
  // and effective grants. Old snapshots cannot cross this key.
  const { controller } = useMemo(
    () => ({
      scopeKey,
      controller: createParentTodayController((section, options) =>
        apiClient.getParentToday(section, options),
      ),
    }),
    [scopeKey],
  );
  const state: ParentTodayState = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    if (isParent) void controller.refresh();
    else controller.clear();
    return () => controller.clear();
  }, [controller, isParent]);

  useEffect(() => {
    if (!isParent) return;
    const refresh = () => void controller.refresh();
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [controller, isParent]);

  const nextDayAt = state.data?.next_day_at;
  useEffect(() => {
    if (!isParent || nextDayAt === undefined) return;
    const boundary = Date.parse(nextDayAt);
    if (!Number.isFinite(boundary)) return;
    const delay = Math.max(0, boundary - Date.now());
    const timer = window.setTimeout(
      () => void controller.refresh(),
      Math.min(delay, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [controller, isParent, nextDayAt]);

  const data = isParent ? state.data : null;
  const visibleSections = data
    ? SECTION_ORDER.flatMap((sectionKey) => {
        const section = data.sections[sectionKey];
        if (section === undefined) return [];
        if (
          (sectionKey === "approvals" || sectionKey === "due") &&
          !choresEnabled
        )
          return [];
        if (sectionKey === "homeschool" && !homeschoolEnabled) return [];
        return [{ sectionKey, section }];
      })
    : [];

  return (
    <section className="dashboard-grid" aria-label="Parent dashboard">
      <Card className="dashboard-panel">
        <div className="panel-header-row">
          <div>
            <h1>Today</h1>
            {data ? (
              <p className="balance-meta">
                <time dateTime={data.date}>{formatHouseholdDate(data.date)}</time>
                {" · "}
                <span>{formatTimezone(data.timezone)} household time</span>
              </p>
            ) : null}
          </div>
        </div>
        {isParent && state.loading ? <p role="status">Loading today…</p> : null}
        {isParent && state.error !== null ? (
          <InlineNotice variant="error">
            Could not load Today: {state.error}{" "}
            <Button
              onClick={() => void controller.refresh()}
              disabled={state.loading}
            >
              Retry today
            </Button>
          </InlineNotice>
        ) : null}
        {data !== null && visibleSections.length === 0 ? (
          <p>No Today sections are available for your current access.</p>
        ) : null}
      </Card>

      {visibleSections.map(({ sectionKey, section }) => (
        <TodaySectionCard
          key={sectionKey}
          canManageChores={canManageChores}
          canManageHomeschool={canManageHomeschool}
          date={data?.date ?? ""}
          retrying={state.retrying[sectionKey] === true}
          section={section}
          sectionKey={sectionKey}
          onRetry={(key) => void controller.retry(key)}
        />
      ))}

      {choresEnabled && data?.household !== null && data?.household !== undefined ? (
        <Card className="dashboard-panel">
          <h2>Household summary</h2>
          <dl className="quick-actions">
            <div>
              <dt>Active Children</dt>
              <dd>{data.household.active_children}</dd>
            </div>
            <div>
              <dt>Total Amount Owed</dt>
              <dd>{formatMoney(data.household.total_owed_cents)}</dd>
            </div>
          </dl>
        </Card>
      ) : null}

      {isParent &&
      moduleKeys.includes("family-tree") &&
      hasWebDashboardCard("family-tree") ? (
        <FamilyTreeHomeShortcut />
      ) : null}

      <Card className="dashboard-panel">
        <div className="panel-header-row">
          <h2>Quick Actions</h2>
        </div>
        <div className="quick-actions">
          {choresEnabled ? (
            <>
              <ButtonLink variant="secondary" to="/parent/children">
                {canManageChores ? "Manage Children" : "View Children"}
              </ButtonLink>
              <ButtonLink variant="secondary" to="/board">
                {canManageChores ? "Open Review" : "View Review"}
              </ButtonLink>
              <ButtonLink variant="secondary" to="/parent/money">
                Money &amp; History
              </ButtonLink>
            </>
          ) : null}
          {homeschoolEnabled ? (
            <ButtonLink variant="secondary" to="/homeschool">
              {canManageHomeschool ? "Open Homeschool" : "View Homeschool"}
            </ButtonLink>
          ) : null}
          {hasWebDashboardCard("recipes") && moduleKeys.includes("recipes") ? (
            <ButtonLink variant="secondary" to="/recipes">
              Open Cookbook
            </ButtonLink>
          ) : null}
        </div>
      </Card>
    </section>
  );
}

function TodaySectionCard({
  canManageChores,
  canManageHomeschool,
  date,
  retrying,
  section,
  sectionKey,
  onRetry,
}: TodaySectionCardProps): ReactElement {
  const copy = SECTION_COPY[sectionKey];
  return (
    <Card className="dashboard-panel" as="section" aria-labelledby={`today-${sectionKey}`}>
      <div className="panel-header-row">
        <h2 id={`today-${sectionKey}`}>{copy.title}</h2>
        {section.status === "ok" ? (
          <Badge>{formatSectionCount(sectionKey, section.count)}</Badge>
        ) : null}
      </div>

      {section.status === "unavailable" ? (
        <InlineNotice variant="error">
          {copy.unavailable}{" "}
          <Button onClick={() => onRetry(sectionKey)} disabled={retrying}>
            {retrying
              ? `Retrying ${sectionKey}…`
              : `Retry ${sectionKey}`}
          </Button>
        </InlineNotice>
      ) : (
        <>
          {section.count === 0 ? <p>{copy.empty}</p> : null}
          {section.samples.length > 0 ? (
            <ul className="balance-list" aria-label={`${copy.title} highlights`}>
              {section.samples.map((sample) => (
                <li className="balance-item" key={sample.id}>
                  <div>
                    <p className="balance-name">{sample.label}</p>
                    <p className="balance-meta">
                      {formatSampleCount(sectionKey, sample.count)}
                    </p>
                  </div>
                  {sectionKey === "due" && sample.child_id !== null ? (
                    <ButtonLink
                      variant="secondary"
                      to={buildChoreLink(sample.child_id, date)}
                    >
                      {canManageChores ? "Manage" : "View"} {sample.label}’s chores
                    </ButtonLink>
                  ) : null}
                  {sectionKey === "homeschool" && sample.child_id !== null ? (
                    <ButtonLink
                      variant="secondary"
                      to={buildHomeschoolLink(sample.child_id, date)}
                    >
                      {canManageHomeschool ? "Log" : "View"} {sample.label}’s attendance
                    </ButtonLink>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {sectionKey === "approvals" ? (
            <div className="quick-actions">
              <ButtonLink variant="secondary" to="/board">
                {canManageChores ? "Review approvals" : "View approvals"}
              </ButtonLink>
            </div>
          ) : null}
          {sectionKey === "inbox" ? (
            <div className="quick-actions">
              <ButtonLink variant="secondary" to="/notifications">
                View notifications
              </ButtonLink>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}

function buildTodayScopeKey(
  status: string,
  user: ReturnType<typeof useAuth>["user"],
  moduleKeys: string[],
  manageableModuleKeys: string[],
): string {
  if (user === null) return `${status}:anonymous`;
  return [
    status,
    user.id,
    user.household_id,
    user.role,
    user.is_household_owner ? "owner" : "member",
    [...moduleKeys].sort().join(","),
    [...manageableModuleKeys].sort().join(","),
  ].join(":");
}

function buildChoreLink(childId: number, date: string): string {
  return `/parent/chores?childId=${encodeURIComponent(childId)}&date=${encodeURIComponent(date)}`;
}

function buildHomeschoolLink(childId: number, date: string): string {
  return `/homeschool?childId=${encodeURIComponent(childId)}&attendance=${encodeURIComponent(date)}`;
}

function formatHouseholdDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return value;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return value;
  // The API date is already the household's calendar day. Formatting it as a
  // UTC date keeps a browser in any device timezone from shifting that day.
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function formatTimezone(value: string): string {
  return value.replace(/[_/]/g, " ");
}

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function formatSectionCount(section: TodaySectionKey, count: number): string {
  switch (section) {
    case "approvals":
      return `${count} pending`;
    case "due":
      return `${count} due`;
    case "homeschool":
      return `${count} to log`;
    case "inbox":
      return `${count} unread`;
  }
}

function formatSampleCount(section: TodaySectionKey, count: number): string {
  switch (section) {
    case "approvals":
      return `${count} ${count === 1 ? "chore" : "chores"}`;
    case "due":
      return `${count} ${count === 1 ? "chore" : "chores"} due`;
    case "homeschool":
      return count === 1 ? "Attendance needed" : `${count} attendance items`;
    case "inbox":
      return `${count} unread`;
  }
}
