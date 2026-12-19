import type { CalendarMember } from "@family-manager/family-api/models";

import type { CalendarEditorDraft } from "./editorState";

export function audienceSummary(
  draft: CalendarEditorDraft,
  members: CalendarMember[],
  ownerMemberId?: string,
): string {
  if (draft.scope === "family") return "Everyone in the household can see it.";
  const names = draft.viewerMemberIds
    .map((id) => members.find((member) => member.id === id)?.display_name)
    .filter((name): name is string => name !== undefined);
  if (draft.scope === "personal") {
    const self = members.find(({ is_self }) => is_self);
    const owner = ownerMemberId
      ? members.find((member) => member.id === ownerMemberId)
      : self;
    if (!owner) return "This is a personal plan. Private notes stay private.";
    if (owner.kind === "child")
      return owner.is_self
        ? "You and your parents can see it. Private notes stay private."
        : "The child and their parents can see it. Private notes stay private.";
    return owner.is_self
      ? "Only you can see it. Private notes stay private."
      : "Only the parent who created it can see it. Private notes stay private.";
  }
  return names.length > 0
    ? `Visible to ${joinNames(names)}.`
    : "Choose who can see this event.";
}

function joinNames(names: string[]): string {
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
