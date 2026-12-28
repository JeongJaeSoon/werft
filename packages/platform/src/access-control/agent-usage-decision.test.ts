import { describe, expect, test } from "bun:test";
import { decideUsage, type UsageFacts } from "./agent-usage-decision.ts";

const none: UsageFacts = {
  scope: "private",
  agentKey: false,
  personless: false,
  assistant: false,
  workspaceManager: false,
  directAdmin: false,
  usageTeams: [],
  adminTeams: [],
  managingAdmin: null,
  managingMember: null,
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
      decideUsage({ ...none, personless: true, workspaceManager: true }),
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
        workspaceManager: true,
        directAdmin: true,
        managingMember: "m",
      }),
    ).toEqual({ allowed: true, basis: "team", teamId: "a" });
    expect(
      decideUsage({ ...none, workspaceManager: true, directAdmin: true }),
    ).toEqual({ allowed: true, basis: "workspace", teamId: null });
    expect(decideUsage({ ...none, directAdmin: true })).toEqual({
      allowed: true,
      basis: "agent_admin",
      teamId: null,
    });
    expect(decideUsage({ ...none, adminTeams: ["t2", "t1"] })).toEqual({
      allowed: true,
      basis: "agent_admin",
      teamId: "t1",
    });
    expect(
      decideUsage({ ...none, managingAdmin: "m", managingMember: "m" }),
    ).toEqual({ allowed: true, basis: "agent_admin", teamId: "m" });
    expect(decideUsage({ ...none, managingMember: "m" })).toEqual({
      allowed: true,
      basis: "manager",
      teamId: "m",
    });
  });
});
