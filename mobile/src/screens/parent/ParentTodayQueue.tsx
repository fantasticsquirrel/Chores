import type {
  ParentTodayState,
  TodaySection,
  TodaySectionKey,
  TodaySample,
} from "@family-manager/family-api";
import { Text, View } from "react-native";

import { ActionButton } from "../../components/ActionButton";
import { InlineNotice } from "../../components/InlineNotice";
import { SectionCard } from "../../components/SectionCard";
import type { AppTab } from "../../navigation/types";
import { cardStyles } from "../../styles/cards";
import { formStyles } from "../../styles/forms";
import { shellStyles } from "../../styles/shell";

type Navigate = (
  tab: AppTab,
  context?: { childId?: number; date?: string },
) => void;

const SECTION_LABELS: Record<TodaySectionKey, string> = {
  approvals: "Chore approvals",
  due: "Chores due",
  homeschool: "Homeschool attendance",
  inbox: "Inbox",
};

function countLabel(key: TodaySectionKey, count: number): string {
  if (key === "approvals")
    return `${count} pending ${count === 1 ? "submission" : "submissions"}`;
  if (key === "due") return `${count} ${count === 1 ? "chore" : "chores"} due`;
  if (key === "homeschool")
    return `${count} ${count === 1 ? "child needs" : "children need"} attendance`;
  return `${count} unread ${count === 1 ? "notification" : "notifications"}`;
}

function emptyLabel(key: TodaySectionKey): string {
  if (key === "approvals") return "No chore approvals are waiting.";
  if (key === "due") return "No chores are due today.";
  if (key === "homeschool") return "Attendance is complete for today.";
  return "No unread notifications.";
}

function sampleLabel(sample: TodaySample): string {
  return sample.count > 1 ? `${sample.label} · ${sample.count}` : sample.label;
}

function TodaySectionRow({
  canManage,
  date,
  onNavigate,
  onRetry,
  retrying,
  section,
  sectionKey,
}: {
  canManage: boolean;
  date: string;
  onNavigate?: Navigate;
  onRetry: (section: TodaySectionKey) => void;
  retrying: boolean;
  section: TodaySection;
  sectionKey: TodaySectionKey;
}) {
  const title = SECTION_LABELS[sectionKey];
  if (section.status === "unavailable") {
    return (
      <View style={cardStyles.reviewItem}>
        <Text style={formStyles.rowTitle}>{title}</Text>
        <Text style={shellStyles.mutedText}>Unavailable right now.</Text>
        <View style={cardStyles.itemButtonRow}>
          <ActionButton
            compact
            disabled={retrying}
            label={retrying ? `Retrying ${title.toLowerCase()}` : `Retry ${title.toLowerCase()}`}
            onPress={() => onRetry(sectionKey)}
            variant="secondary"
          />
        </View>
      </View>
    );
  }

  return (
    <View style={cardStyles.reviewItem}>
      <Text style={formStyles.rowTitle}>{title}</Text>
      <Text style={formStyles.rowMeta}>{countLabel(sectionKey, section.count)}</Text>
      {section.count === 0 ? (
        <Text style={shellStyles.mutedText}>{emptyLabel(sectionKey)}</Text>
      ) : (
        section.samples.slice(0, 3).map((sample) => (
          <Text key={`${sectionKey}:${sample.id}`} style={shellStyles.mutedText}>
            {sampleLabel(sample)}
          </Text>
        ))
      )}
      {section.count > 0 && onNavigate ? (
        <View style={cardStyles.itemButtonRow}>
          {sectionKey === "approvals" ? (
            <ActionButton
              compact
              label={canManage ? "Review approvals" : "View approvals"}
              onPress={() => onNavigate("review")}
              variant="secondary"
            />
          ) : null}
          {sectionKey === "due" ? (
            section.samples.slice(0, 3).map((sample) => (
              <ActionButton
                compact
                key={`due-action:${sample.id}`}
                label={`${canManage ? "Open" : "View"} ${sample.label} chores`}
                onPress={() =>
                  onNavigate("chores", {
                    childId: sample.child_id ?? undefined,
                    date,
                  })
                }
                variant="secondary"
              />
            ))
          ) : null}
          {sectionKey === "homeschool" ? (
            section.samples.filter((sample) => sample.child_id !== null).map((sample) => (
              <ActionButton
                key={sample.id}
                compact
                label={`${canManage ? "Record" : "View"} ${sample.label}’s attendance`}
                onPress={() => onNavigate("homeschool", {childId: sample.child_id ?? undefined, date})}
                variant="secondary"
              />
            ))
          ) : null}
          {sectionKey === "inbox" ? (
            <ActionButton
              compact
              label="View inbox"
              onPress={() => onNavigate("notifications")}
              variant="secondary"
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function ParentTodayQueue({
  canManageChores,
  canManageHomeschool,
  choresEnabled,
  homeschoolEnabled,
  onNavigate,
  onRefresh,
  onRetry,
  state,
}: {
  canManageChores: boolean;
  canManageHomeschool: boolean;
  choresEnabled: boolean;
  homeschoolEnabled: boolean;
  onNavigate?: Navigate;
  onRefresh: () => void;
  onRetry: (section: TodaySectionKey) => void;
  state: ParentTodayState;
}) {
  const data = state.data;
  const visibleKeys = (["approvals", "due", "homeschool", "inbox"] as const).filter(
    (key) => {
      if (data?.sections[key] === undefined) return false;
      if (key === "approvals" || key === "due") return choresEnabled;
      if (key === "homeschool") return homeschoolEnabled;
      return true;
    },
  );

  return (
    <SectionCard
      title="Today"
      subtitle={data === null ? "Daily action queue" : `${data.date} · ${data.timezone}`}
    >
      {state.loading && data === null ? (
        <Text accessibilityLiveRegion="polite" style={shellStyles.mutedText}>
          Loading today’s queue...
        </Text>
      ) : null}
      {state.error !== null ? (
        <>
          <InlineNotice tone="error" message={`Could not load today: ${state.error}`} />
          <ActionButton
            label="Retry today"
            onPress={onRefresh}
            variant="secondary"
          />
        </>
      ) : null}
      {data !== null && visibleKeys.length === 0 ? (
        <Text accessibilityLiveRegion="polite" style={shellStyles.mutedText}>
          No daily sections are available for your current access.
        </Text>
      ) : null}
      {data !== null
        ? visibleKeys.map((key) => (
            <TodaySectionRow
              canManage={key === "homeschool" ? canManageHomeschool : canManageChores}
              date={data.date}
              key={key}
              onNavigate={onNavigate}
              onRetry={onRetry}
              retrying={state.retrying[key] === true}
              section={data.sections[key]!}
              sectionKey={key}
            />
          ))
        : null}
    </SectionCard>
  );
}
