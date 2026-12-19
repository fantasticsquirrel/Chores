import type { EventWrite } from "@family-manager/family-api";

import type { CalendarEditorContext, CalendarEventChanges } from "./types";

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function nullable(value: string | undefined): string | null {
  return value ?? null;
}

function storedNullable(value: string | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

export function privateEventFieldsAvailable(
  context: CalendarEditorContext,
): boolean {
  if (!context.event) return context.mode !== "duplicate";
  const self = context.members.find(
    (member) => member.is_self && member.active_until === null,
  );
  return Boolean(
    self &&
    context.event.created_by_member_id === self.id &&
    context.event.reminder_rules !== undefined,
  );
}

export function canManageEventDisplay(context: CalendarEditorContext): boolean {
  if (!context.event)
    return context.actor_kind === "parent" && context.mode !== "request";
  return context.event.allowed_actions.includes("manage_display");
}

export function eventChangesFromWrite(
  draft: EventWrite,
  context: CalendarEditorContext,
): CalendarEventChanges {
  const current = context.event;
  if (!current) return {};
  const changes: CalendarEventChanges = {};
  const set = (
    key: keyof CalendarEventChanges,
    next: unknown,
    previous: unknown,
  ): void => {
    if (!equal(next, previous)) Object.assign(changes, { [key]: next });
  };

  set("title", draft.title, current.title);
  set("scope", draft.scope, current.scope);
  set("time", draft.time, current.time);
  set(
    "viewer_member_ids",
    draft.viewer_member_ids,
    current.viewers.map(({ member_id }) => member_id),
  );
  set(
    "participants",
    draft.participants,
    current.participants.map(({ member_id, role }) => ({ member_id, role })),
  );
  set(
    "guests",
    draft.guests,
    current.guests.map(({ display_name, role }) => ({ display_name, role })),
  );
  set(
    "description",
    nullable(draft.description),
    storedNullable(current.description),
  );
  set("place", nullable(draft.place), storedNullable(current.place));
  set("color", nullable(draft.color), storedNullable(current.color));
  set("tags", draft.tags, current.tags);
  set("busy_mode", draft.busy_mode, current.busy_mode);
  set("recurrence", draft.recurrence, current.recurrence);
  set(
    "transport_legs",
    draft.transport_legs,
    current.transport_legs.map(
      ({
        driver_member_id,
        kind,
        start,
        end,
        timezone,
        offset_choice,
        resource_ids,
      }) => ({
        driver_member_id,
        kind,
        start,
        end,
        timezone,
        ...(offset_choice ? { offset_choice } : {}),
        resource_ids,
      }),
    ),
  );
  set(
    "resource_reservations",
    draft.resource_reservations,
    current.resource_reservations,
  );

  if (privateEventFieldsAvailable(context)) {
    set(
      "private_notes",
      nullable(draft.private_notes),
      storedNullable(current.private_notes),
    );
    set(
      "directions_url",
      nullable(draft.directions_url),
      storedNullable(current.directions_url),
    );
    set(
      "meeting_url",
      nullable(draft.meeting_url),
      storedNullable(current.meeting_url),
    );
    set(
      "reminder_rules",
      draft.reminder_rules,
      current.reminder_rules?.map(
        ({ kind, amount, unit, local_time, channels }) => ({
          kind,
          ...(amount !== undefined ? { amount } : {}),
          ...(unit !== undefined ? { unit } : {}),
          ...(local_time !== undefined ? { local_time } : {}),
          channels,
        }),
      ) ?? [],
    );
  }
  if (canManageEventDisplay(context)) {
    set(
      "screen_publication",
      draft.screen_publication,
      current.screen_publication,
    );
  }
  if (
    current.allowed_actions.includes("manage_school_link") &&
    Object.prototype.hasOwnProperty.call(draft, "school_link")
  ) {
    set(
      "school_link",
      draft.school_link,
      current.school_link
        ? {
            student_member_ids: current.school_link.student_member_ids,
            subject_ids: current.school_link.subject_ids,
          }
        : null,
    );
  }
  set(
    "source_links",
    draft.source_links,
    current.source_links.map(({ kind, source_id }) => ({ kind, source_id })),
  );
  return changes;
}
