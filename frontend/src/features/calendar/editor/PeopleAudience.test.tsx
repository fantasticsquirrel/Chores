import type { CalendarMember } from "@family-manager/family-api";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createInitialState } from "./editorState";
import { PeopleAudience } from "./PeopleAudience";

function member(kind: "parent" | "child"): CalendarMember {
  return {
    id: `${kind}-self`,
    kind,
    display_name: kind === "child" ? "Sam" : "Alex",
    accent: "#456789",
    active_from: null,
    active_until: null,
    is_self: true,
    can_view: true,
    can_schedule: true,
  };
}

function renderAudience(
  actorKind: "parent" | "child",
  options: { members?: CalendarMember[]; personalOwnerMemberId?: string } = {},
) {
  const members = options.members ?? [member(actorKind)];
  const state = createInitialState({
    mode: "create",
    actor_kind: actorKind,
    can_manage: true,
    timezone: "Europe/Berlin",
    week_start: "MO",
    time_format: "24h",
    members,
    initial_date: "2027-01-08",
    preselected_member_ids: [],
  });
  state.scope = "personal";
  return render(
    <PeopleAudience
      actorKind={actorKind}
      directPersonalOnly={false}
      errors={{}}
      members={members}
      onChange={vi.fn()}
      personalOwnerMemberId={options.personalOwnerMemberId}
      proposalAudience={false}
      state={state}
    />,
  );
}

describe("personal calendar audience copy", () => {
  it("explains supervised child and parent visibility without exposing private notes", () => {
    const child = renderAudience("child");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Audience: you and your parents; private notes stay private",
    );
    child.unmount();

    renderAudience("parent");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Audience: only you; private notes stay private",
    );
  });

  it("uses the persisted child creator when a parent supervises the plan", () => {
    renderAudience("parent", {
      members: [member("parent"), { ...member("child"), is_self: false }],
      personalOwnerMemberId: "child-self",
    });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Audience: the child and their parents can see it; private notes stay private",
    );
  });

  it("does not infer a missing owner from attendees", () => {
    renderAudience("parent", {
      members: [member("parent"), { ...member("child"), is_self: false }],
      personalOwnerMemberId: "missing-creator",
    });

    expect(screen.getByRole("status")).toHaveTextContent(
      "Audience: this is a personal plan; private notes stay private",
    );
    expect(screen.getByRole("status")).not.toHaveTextContent("Sam");
  });
});
