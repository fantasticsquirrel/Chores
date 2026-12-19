import type { FamilyModule } from "@family-manager/family-api";

import { apiClient } from "../../../api";
import type { SourceCatalogOption } from "./catalogTypes";
import type { CalendarEditorContext } from "./types";

type SourceAccess = {
  householdId: number;
  userId: number;
  modules: Map<string, FamilyModule>;
};

function canView(access: SourceAccess, key: string): boolean {
  return access.modules.has(key);
}

function message(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "This catalog is unavailable.";
}

function selectedChildMemberIds(
  context: CalendarEditorContext,
  selectedMemberIds: string[],
): string[] {
  return context.members
    .filter(
      (member) =>
        member.kind === "child" && selectedMemberIds.includes(member.id),
    )
    .map((member) => member.id);
}

async function discoveryOptions(
  memberIds: string[],
): Promise<SourceCatalogOption[]> {
  if (!memberIds.length) return [];
  const response = await apiClient.calendarSourceOptions({
    kind: "discovery_activity",
    selected_child_member_ids: memberIds,
  });
  return response.options.map((item) => ({
    kind: "discovery_activity",
    id: item.source_id,
    label: item.title,
  }));
}

async function recipeOptions(
  access: SourceAccess,
): Promise<SourceCatalogOption[]> {
  const recipes = await apiClient.listRecipes({ active_only: true });
  return recipes
    .filter((item) => item.owner_user_id === access.userId && !item.archived_at)
    .map((item) => ({
      kind: "recipe",
      id: String(item.id),
      label: item.title,
    }));
}

async function choreOptions(
  memberIds: string[],
): Promise<SourceCatalogOption[]> {
  if (!memberIds.length) return [];
  const response = await apiClient.calendarSourceOptions({
    kind: "chore_reservation",
    selected_child_member_ids: memberIds,
  });
  return response.options.map((item) => ({
    kind: "chore_reservation",
    id: item.source_id,
    label: item.title,
  }));
}

export async function loadSourceCatalogs(
  access: SourceAccess,
  context: CalendarEditorContext,
  selectedMemberIds: string[],
): Promise<{ options: SourceCatalogOption[]; failures: string[] }> {
  const options: SourceCatalogOption[] = [];
  const failures: string[] = [];
  const memberIds = selectedChildMemberIds(context, selectedMemberIds);
  const loaders: Array<Promise<void>> = [];
  if (canView(access, "discovery-lab")) {
    loaders.push(
      discoveryOptions(memberIds)
        .then((items) => {
          options.push(...items);
        })
        .catch((error: unknown) => {
          failures.push(`Discovery Lab: ${message(error)}`);
        }),
    );
  }
  if (canView(access, "recipes")) {
    loaders.push(
      recipeOptions(access)
        .then((items) => {
          options.push(...items);
        })
        .catch((error: unknown) => {
          failures.push(`Recipes: ${message(error)}`);
        }),
    );
  }
  if (canView(access, "chores")) {
    loaders.push(
      choreOptions(memberIds)
        .then((items) => {
          options.push(...items);
        })
        .catch((error: unknown) => {
          failures.push(`Chores: ${message(error)}`);
        }),
    );
  }
  await Promise.all(loaders);
  return { options, failures };
}
