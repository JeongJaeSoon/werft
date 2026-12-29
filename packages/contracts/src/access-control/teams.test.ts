import { describe, expect, test } from "bun:test";
import {
  getTeamResponseSchema,
  listTeamsResponseSchema,
  setTeamManagingChannelRequestSchema,
  teamMemberPublicViewSchema,
  teamMemberViewSchema,
  teamViewSchema,
} from "./teams.ts";
import { memberViewSchema } from "./workspaces.ts";

const USER = "0b8f6a4e-1c2d-4e3f-8a9b-000000000002";
const base = {
  user_id: USER,
  email: "a@example.com",
  display_name: null,
  role: "member",
  added_by: null,
  added_at: "2026-10-23T09:00:00Z",
};

describe("teamMemberViewSchema disabled_at", () => {
  test("is required and nullable, like the members list's field", () => {
    expect(teamMemberViewSchema.safeParse(base).success).toBe(false);
    expect(
      teamMemberViewSchema.safeParse({ ...base, disabled_at: null }).success,
    ).toBe(true);
    expect(
      teamMemberViewSchema.safeParse({
        ...base,
        disabled_at: "2026-11-01T00:00:00Z",
      }).success,
    ).toBe(true);
    expect(
      teamMemberViewSchema.safeParse({ ...base, disabled_at: "yesterday" })
        .success,
    ).toBe(false);
  });

  test("shares its shape with memberViewSchema.disabled_at", () => {
    expect(teamMemberViewSchema.shape.disabled_at.toJSONSchema()).toEqual(
      memberViewSchema.shape.disabled_at.toJSONSchema(),
    );
  });
});

test("a managing channel is named by a whole channel id, and one saved before is still read", () => {
  const takes = (channel_id: string | null) =>
    setTeamManagingChannelRequestSchema.safeParse({ channel_id }).success;
  expect([takes("C0123ABCD"), takes("G0123ABCD"), takes(null)]).toEqual([
    true,
    true,
    true,
  ]);
  expect([takes("C1"), takes("D0123ABCD")]).toEqual([false, false]);
  expect(
    teamViewSchema.shape.managing_slack_channel_id.safeParse("C1").success,
  ).toBe(true);
});

describe("what every member reads of a team carries no email", () => {
  const team = {
    id: crypto.randomUUID(),
    workspace_id: crypto.randomUUID(),
    name: "research",
    member_count: 1,
    created_by: null,
    created_at: "2026-10-23T09:00:00Z",
    revision: 1,
  };

  test("the list names no one in a team", () => {
    const page = { items: [team], next_cursor: null };
    expect(listTeamsResponseSchema.safeParse(page).success).toBe(true);
    for (const extra of [{ email: base.email }, { members: [] }]) {
      expect(
        listTeamsResponseSchema.safeParse({
          ...page,
          items: [{ ...team, ...extra }],
        }).success,
      ).toBe(false);
    }
  });

  test("a list line names its managers by id and name only, and reads without them from an older api", () => {
    const manager = { user_id: USER, display_name: "가" };
    const read = (managers: unknown) =>
      listTeamsResponseSchema.safeParse({
        items: [{ ...team, managers }],
        next_cursor: null,
      }).success;
    expect(read([manager])).toBe(true);
    expect(read([])).toBe(true);
    expect(read([{ ...manager, display_name: null }])).toBe(true);
    expect(read(undefined)).toBe(true);
    for (const extra of [
      { email: base.email },
      { role: "manager" },
      { added_by: null },
      { added_at: base.added_at },
    ]) {
      expect(read([{ ...manager, ...extra }])).toBe(false);
    }
  });

  test("a public member is a name and a team role, nothing more", () => {
    const one = {
      user_id: crypto.randomUUID(),
      display_name: null,
      role: "manager",
    };
    expect(teamMemberPublicViewSchema.safeParse(one).success).toBe(true);
    for (const extra of [
      { email: base.email },
      { added_by: null },
      { added_at: base.added_at },
      { disabled_at: null },
    ]) {
      expect(
        teamMemberPublicViewSchema.safeParse({ ...one, ...extra }).success,
      ).toBe(false);
    }
    // A member with an email reads as the whole view or not at all.
    expect(
      getTeamResponseSchema.safeParse({
        ...team,
        members: [{ ...one, email: base.email }],
      }).success,
    ).toBe(false);
  });
});
