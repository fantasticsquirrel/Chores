import type {
  AuthSessionResponse,
  CalendarMember,
  CalendarSourceLinkKind,
  FamilyModule,
  RecipeSummary,
} from "@family-manager/family-api/models";

import { apiClient } from "../../../api/client";
import { datePart, type CalendarEditorDraft } from "./editorState";

export type EditorSourceOption = {
  kind: CalendarSourceLinkKind;
  sourceId: string;
  label: string;
};

export type EditorCatalogAccess = {
  calendarManage: boolean;
  parentManager: boolean;
  homeschoolManage: boolean;
  choresView: boolean;
  discoveryView: boolean;
  familyTreeView: boolean;
  recipesView: boolean;
};

export const EMPTY_CATALOG_ACCESS: EditorCatalogAccess = {
  calendarManage: false,
  parentManager: false,
  homeschoolManage: false,
  choresView: false,
  discoveryView: false,
  familyTreeView: false,
  recipesView: false,
};

export function catalogAccess(
  session: AuthSessionResponse,
  modules: FamilyModule[],
  hostCanManage: boolean,
): EditorCatalogAccess {
  const parent =
    session.user.role === "PARENT" || session.user.role === "PARENT_ADMIN";
  const module = (key: FamilyModule["key"]) =>
    modules.find((item) => item.key === key);
  const calendarManage =
    hostCanManage && module("calendar")?.can_manage === true;
  return {
    calendarManage,
    parentManager: parent && calendarManage,
    homeschoolManage:
      parent && calendarManage && module("homeschool")?.can_manage === true,
    choresView: parent && calendarManage && module("chores") !== undefined,
    discoveryView:
      parent && calendarManage && module("discovery-lab") !== undefined,
    familyTreeView:
      parent && calendarManage && module("family-tree") !== undefined,
    recipesView: parent && calendarManage && module("recipes") !== undefined,
  };
}

export function sourceKindAllowed(
  kind: CalendarSourceLinkKind,
  access: EditorCatalogAccess,
) {
  if (kind === "discovery_activity") return access.discoveryView;
  if (kind === "recipe") return access.recipesView;
  if (kind === "chore_reservation") return access.choresView;
  if (kind === "family_date") return access.familyTreeView;
  return false;
}

export async function discoveryOptions(
  draft: CalendarEditorDraft,
  members: CalendarMember[],
): Promise<EditorSourceOption[]> {
  const selected = members.filter(
    (member) =>
      member.kind === "child" &&
      member.active_until === null &&
      draft.participants.some(({ memberId }) => memberId === member.id),
  );
  if (selected.length === 0) return [];
  const response = await apiClient.calendarSourceOptions({
    kind: "discovery_activity",
    selected_child_member_ids: selected.map((member) => member.id),
  });
  return response.options.map((item) => ({
    kind: "discovery_activity",
    sourceId: item.source_id,
    label: item.title,
  }));
}

export async function recipeOptions(
  session: AuthSessionResponse,
): Promise<EditorSourceOption[]> {
  const recipes: RecipeSummary[] = await apiClient.listRecipes({
    active_only: true,
  });
  return recipes
    .filter(
      (recipe) =>
        recipe.owner_user_id === session.user.id && recipe.archived_at === null,
    )
    .map((recipe) => ({
      kind: "recipe",
      sourceId: String(recipe.id),
      label: recipe.title,
    }));
}

export async function choreOptions(
  draft: CalendarEditorDraft,
  members: CalendarMember[],
): Promise<EditorSourceOption[]> {
  const start = datePart(draft.start);
  const memberIds = [
    ...new Set(draft.participants.map(({ memberId }) => memberId)),
  ];
  const childMemberIds = members
    .filter(
      (member) =>
        member.kind === "child" &&
        member.active_until === null &&
        memberIds.includes(member.id),
    )
    .map((member) => member.id);
  if (childMemberIds.length === 0) return [];
  const [sourceOptions, layers] = await Promise.all([
    apiClient.calendarSourceOptions({
      kind: "chore_reservation",
      selected_child_member_ids: childMemberIds,
    }),
    apiClient.calendarLayers({
      start,
      end: addDays(start, 1),
      timezone: draft.timezone,
      layers: ["chores"],
      member_ids: memberIds,
      include_completed_chores: false,
      limit: 200,
    }),
  ]);
  const summary = layers.source_summaries.find(
    (item) => item.layer === "chores",
  );
  if (summary && summary.status !== "complete")
    throw new Error("Chore coverage is incomplete.");
  const eligible = new Set(layers.items.flatMap((item) => choreId(item.id)));
  return sourceOptions.options
    .filter((option) => eligible.has(Number(option.source_id)))
    .map((option) => ({
      kind: "chore_reservation",
      sourceId: option.source_id,
      label: option.title,
    }));
}

function choreId(value: string): number[] {
  const match = /^chore:(\d+):/.exec(value);
  return match ? [Number(match[1])] : [];
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
