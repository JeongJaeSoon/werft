import { describe, expect, test } from "bun:test";
import { decideUsage, type UsageFacts } from "./agent-usage-decision.ts";

const none: UsageFacts = {
  scope: "private",
  agentKey: false,
  personless: false,
  assistant: false,
  workspaceAdmin: false,
  named: false,
  usageTeams: [],
  teams: [],
};

describe("decideUsage", () => {
  test("a workspace agent is open, a service key without a person included", () => {
    expect(
      decideUsage({ ...none, scope: "workspace", personless: true }),
    ).toEqual({ allowed: true, basis: "public", teamId: null });
  });

  test("the assistant is open to a person and to no caller without one", () => {
    const assistant = { ...none, scope: "workspace", assistant: true } as const;
    expect(decideUsage(assistant)).toMatchObject({ allowed: true });
    expect(decideUsage({ ...assistant, personless: true })).toEqual({
      allowed: false,
    });
    expect(
      decideUsage({ ...assistant, personless: true, agentKey: true }),
    ).toEqual({ allowed: false });
  });

  test("a private agent refuses a person with no grant", () => {
    expect(decideUsage(none)).toEqual({ allowed: false });
  });

  test("a service key with no agent refuses a private agent, whatever else is true", () => {
    expect(
      decideUsage({ ...none, personless: true, workspaceAdmin: true }),
    ).toEqual({ allowed: false });
  });

  test("each basis passes, in the recorded order", () => {
    expect(decideUsage({ ...none, agentKey: true })).toEqual({
      allowed: true,
      basis: "agent_key",
      teamId: null,
    });
    expect(
      decideUsage({
        ...none,
        usageTeams: ["b", "a"],
        workspaceAdmin: true,
        named: true,
        teams: [{ teamId: "m", relation: "manager" }],
      }),
    ).toEqual({ allowed: true, basis: "team", teamId: "a" });
    expect(decideUsage({ ...none, workspaceAdmin: true, named: true })).toEqual(
      { allowed: true, basis: "workspace", teamId: null },
    );
    expect(decideUsage({ ...none, named: true })).toEqual({
      allowed: true,
      basis: "manager",
      teamId: null,
    });
    // The team that makes them its manager, before one that does not.
    const teams = [
      { teamId: "a", relation: "team_member" },
      { teamId: "m", relation: "manager" },
    ] as const;
    expect(decideUsage({ ...none, teams })).toEqual({
      allowed: true,
      basis: "manager",
      teamId: "m",
    });
    expect(
      decideUsage({
        ...none,
        teams: [{ teamId: "a", relation: "team_member" }],
      }),
    ).toEqual({ allowed: true, basis: "team_member", teamId: "a" });
  });
});
