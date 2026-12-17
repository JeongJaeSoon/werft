import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parseAgentId, parseUserId } from "@werft-ai/contracts";
import {
  chooseMcpAccount,
  type McpAccountPlace,
  type McpServerConnections,
} from "./account-choice.ts";

const userId = parseUserId(randomUUID());
const agentId = parseAgentId(randomUUID());

const all: McpServerConnections = {
  user: userId,
  agent: agentId,
  workspace: true,
};
const noUser: McpServerConnections = { ...all, user: null };
const workspaceOnly: McpServerConnections = {
  user: null,
  agent: null,
  workspace: true,
};
const none: McpServerConnections = {
  user: null,
  agent: null,
  workspace: false,
};

const onChannel: McpAccountPlace = {
  kind: "channel",
  switchedOn: true,
  guests: "absent",
};
const offChannel: McpAccountPlace = {
  kind: "channel",
  switchedOn: false,
  guests: "absent",
};

const choose = (
  place: McpAccountPlace,
  connections: McpServerConnections,
  personalChosen = false,
) => chooseMcpAccount({ place, personalChosen, connections });

const asUser = {
  outcome: "use",
  account: { kind: "user", userId },
  announceSharedAccount: false,
} as const;
const asAgent = {
  outcome: "use",
  account: { kind: "agent", agentId },
  announceSharedAccount: false,
} as const;
const asWorkspace = {
  outcome: "use",
  account: { kind: "workspace" },
  announceSharedAccount: false,
} as const;

describe("chooseMcpAccount", () => {
  test("a switched-on channel with no guest goes agent, then workspace, never the person", () => {
    expect(choose(onChannel, all)).toEqual(asAgent);
    expect(choose(onChannel, workspaceOnly)).toEqual(asWorkspace);
    expect(choose(onChannel, { ...none, user: userId })).toEqual({
      outcome: "refused",
      reason: "no_connection",
    });
  });

  test("a switched-off channel takes only the workspace's", () => {
    expect(choose(offChannel, all)).toEqual(asWorkspace);
    expect(choose(offChannel, { ...none, agent: agentId })).toEqual({
      outcome: "refused",
      reason: "no_connection",
    });
  });

  test("a switched-on channel with a guest takes only the workspace's", () => {
    expect(choose({ ...onChannel, guests: "present" }, all)).toEqual(
      asWorkspace,
    );
  });

  test("a switched-on channel not known to be free of guests takes only the workspace's", () => {
    expect(choose({ ...onChannel, guests: "unknown" }, all)).toEqual(
      asWorkspace,
    );
  });

  test("a shared channel or a guest's turn has no account, even one the person chose", () => {
    const refused = { outcome: "refused", reason: "place_external" } as const;
    expect(choose({ kind: "external" }, all)).toEqual(refused);
    expect(choose({ kind: "external" }, all, true)).toEqual(refused);
  });

  test("a team-only web session goes agent, then workspace", () => {
    expect(choose({ kind: "team_web" }, all)).toEqual(asAgent);
    expect(choose({ kind: "team_web" }, workspaceOnly)).toEqual(asWorkspace);
  });

  test("a web session seen past the team takes only the workspace's", () => {
    expect(choose({ kind: "wide_web" }, all)).toEqual(asWorkspace);
  });

  test("a personal session goes person, agent, workspace, and says when it was not the person's", () => {
    const personal: McpAccountPlace = { kind: "personal" };
    expect(choose(personal, all)).toEqual(asUser);
    expect(choose(personal, noUser)).toEqual({
      ...asAgent,
      announceSharedAccount: true,
    });
    expect(choose(personal, workspaceOnly)).toEqual({
      ...asWorkspace,
      announceSharedAccount: true,
    });
    expect(choose(personal, none)).toEqual({
      outcome: "refused",
      reason: "no_connection",
    });
  });

  test("a request the person chose to run on their own account goes person, agent, workspace wherever it was asked", () => {
    const guestChannel: McpAccountPlace = {
      kind: "channel",
      switchedOn: false,
      guests: "present",
    };
    expect(choose(guestChannel, all, true)).toEqual(asUser);
    expect(choose({ kind: "wide_web" }, noUser, true)).toEqual({
      ...asAgent,
      announceSharedAccount: true,
    });
    expect(choose(offChannel, workspaceOnly, true)).toEqual({
      ...asWorkspace,
      announceSharedAccount: true,
    });
  });

  test("a value outside the types never opens the agent's or the person's account", () => {
    const loose = (value: unknown) => value as boolean;
    for (const value of ["true", 1, {}]) {
      expect(choose({ ...offChannel, switchedOn: loose(value) }, all)).toEqual(
        asWorkspace,
      );
      expect(choose({ kind: "wide_web" }, all, loose(value))).toEqual(
        asWorkspace,
      );
    }
  });

  test("an API key's turn takes its place's shared account, though the person has a connection", () => {
    expect(choose(onChannel, all)).toEqual(asAgent);
    expect(
      choose({ kind: "team_web" }, { ...workspaceOnly, user: userId }),
    ).toEqual(asWorkspace);
    expect(choose({ kind: "wide_web" }, { ...none, user: userId })).toEqual({
      outcome: "refused",
      reason: "no_connection",
    });
  });
});
