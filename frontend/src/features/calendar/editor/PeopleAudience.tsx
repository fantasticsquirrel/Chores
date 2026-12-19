import type {
  CalendarMember,
  ParticipationRole,
} from "@family-manager/family-api";
import type { ReactElement } from "react";

import { Button, FormField, Select, TextInput } from "../../../ui";
import { proposalRoster } from "../lib/calendarEventProposal";
import { draftKey, type EditorState } from "./editorState";

type Props = {
  members: CalendarMember[];
  actorKind: "parent" | "child";
  personalOwnerMemberId?: string;
  proposalAudience: boolean;
  directPersonalOnly: boolean;
  state: EditorState;
  errors: Record<string, string>;
  onChange: (patch: Partial<EditorState>) => void;
};

function memberNames(members: CalendarMember[], ids: string[]): string {
  const names = members
    .filter((member) => ids.includes(member.id))
    .map((member) => member.display_name);
  return names.length ? names.join(", ") : "no one yet";
}

export function PeopleAudience({
  members,
  actorKind,
  personalOwnerMemberId,
  proposalAudience,
  directPersonalOnly,
  state,
  errors,
  onChange,
}: Props): ReactElement {
  const attendingIds = members
    .filter((member) => state.participantRoles[member.id])
    .map((member) => member.id);
  const audience =
    state.scope === "family"
      ? "the whole family"
      : state.scope === "personal"
        ? personalAudience(members, actorKind, personalOwnerMemberId)
        : memberNames(members, state.viewers);
  const audienceMembers = proposalAudience
    ? proposalRoster(members)
    : members.filter((member) => member.can_view);

  return (
    <>
      <fieldset className="calendar-editor__fieldset">
        <legend>People attending</legend>
        <p className="calendar-editor__hint">
          Required people and drivers block a suggested time. Optional people
          can have a clash without blocking every alternative.
        </p>
        <div className="calendar-editor__people-grid">
          {members
            .filter((member) => member.can_schedule)
            .map((member) => (
              <div className="calendar-editor__person" key={member.id}>
                <span
                  className="calendar-editor__avatar"
                  style={{ backgroundColor: member.accent }}
                  aria-hidden="true"
                />
                <span>{member.display_name}</span>
                <Select
                  density="compact"
                  aria-label={`${member.display_name} attendance role`}
                  value={state.participantRoles[member.id] ?? ""}
                  onChange={(event) => {
                    const role = event.target.value as ParticipationRole | "";
                    onChange({
                      participantRoles: {
                        ...state.participantRoles,
                        [member.id]: role,
                      },
                      ...(!role && state.schoolStudents.includes(member.id)
                        ? {
                            schoolStudents: state.schoolStudents.filter(
                              (id) => id !== member.id,
                            ),
                            schoolTouched: true,
                          }
                        : {}),
                    });
                  }}
                >
                  <option value="">Not attending</option>
                  <option value="required">Required</option>
                  <option value="optional">Optional</option>
                  <option value="driver">Driver</option>
                  <option value="follower">Following</option>
                </Select>
              </div>
            ))}
        </div>
        {errors.participants ? (
          <p className="calendar-editor__field-error">{errors.participants}</p>
        ) : null}
      </fieldset>

      <div className="calendar-editor__guests">
        <div className="calendar-editor__section-heading">
          <div>
            <h3>Guests</h3>
            <p>Names are shared with people who can see this plan.</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              onChange({
                guests: [
                  ...state.guests,
                  {
                    key: draftKey("guest"),
                    display_name: "",
                    role: "optional",
                  },
                ],
              })
            }
          >
            Add guest
          </Button>
        </div>
        {state.guests.map((guest, index) => (
          <div className="calendar-editor__repeat-row" key={guest.key}>
            <FormField label={`Guest ${index + 1} name`}>
              <TextInput
                maxLength={120}
                value={guest.display_name}
                onChange={(event) =>
                  onChange({
                    guests: state.guests.map((item) =>
                      item.key === guest.key
                        ? { ...item, display_name: event.target.value }
                        : item,
                    ),
                  })
                }
              />
            </FormField>
            <FormField label="Role">
              <Select
                value={guest.role}
                onChange={(event) =>
                  onChange({
                    guests: state.guests.map((item) =>
                      item.key === guest.key
                        ? {
                            ...item,
                            role: event.target.value as "required" | "optional",
                          }
                        : item,
                    ),
                  })
                }
              >
                <option value="required">Required</option>
                <option value="optional">Optional</option>
              </Select>
            </FormField>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                onChange({
                  guests: state.guests.filter((item) => item.key !== guest.key),
                })
              }
            >
              Remove guest
            </Button>
          </div>
        ))}
      </div>

      {!directPersonalOnly ? (
        <fieldset className="calendar-editor__fieldset">
          <legend>Who can see it?</legend>
          <div className="calendar-editor__choice-row">
            <label>
              <input
                type="radio"
                name="calendar-scope"
                checked={state.scope === "personal"}
                onChange={() =>
                  onChange({
                    scope: "personal",
                    ...(state.screenMode === "title"
                      ? { screenMode: "hidden" as const }
                      : {}),
                  })
                }
              />
              Personal
            </label>
            <label>
              <input
                type="radio"
                name="calendar-scope"
                checked={state.scope === "selected"}
                onChange={() =>
                  onChange({
                    scope: "selected",
                    ...(state.screenMode === "title"
                      ? { screenMode: "hidden" as const }
                      : {}),
                  })
                }
              />
              Selected people
            </label>
            {actorKind === "parent" || proposalAudience ? (
              <label>
                <input
                  type="radio"
                  name="calendar-scope"
                  checked={state.scope === "family"}
                  onChange={() => onChange({ scope: "family" })}
                />
                Whole family
              </label>
            ) : null}
          </div>
          {state.scope === "selected" ? (
            <div className="calendar-editor__people-grid">
              {audienceMembers.map((member) => (
                <label
                  className="calendar-editor__person-choice"
                  key={member.id}
                >
                  <input
                    type="checkbox"
                    checked={state.viewers.includes(member.id)}
                    onChange={(event) =>
                      onChange({
                        viewers: event.target.checked
                          ? [...state.viewers, member.id]
                          : state.viewers.filter((id) => id !== member.id),
                      })
                    }
                  />
                  <span
                    className="calendar-editor__avatar"
                    style={{ backgroundColor: member.accent }}
                    aria-hidden="true"
                  />
                  {member.display_name}
                </label>
              ))}
            </div>
          ) : null}
          {errors.audience ? (
            <p className="calendar-editor__field-error">{errors.audience}</p>
          ) : null}
          <div className="calendar-editor__audience-preview" role="status">
            <strong>Audience:</strong> {audience}. <strong>Attending:</strong>{" "}
            {memberNames(members, attendingIds)}.
          </div>
        </fieldset>
      ) : null}
    </>
  );
}

function personalAudience(
  members: CalendarMember[],
  actorKind: "parent" | "child",
  ownerMemberId?: string,
): string {
  if (!ownerMemberId)
    return actorKind === "child"
      ? "you and your parents; private notes stay private"
      : "only you; private notes stay private";
  const owner = members.find((member) => member.id === ownerMemberId);
  if (!owner) return "this is a personal plan; private notes stay private";
  if (owner.kind === "child")
    return owner.is_self
      ? "you and your parents; private notes stay private"
      : "the child and their parents can see it; private notes stay private";
  return owner.is_self
    ? "only you; private notes stay private"
    : "only the parent who created it can see it; private notes stay private";
}
