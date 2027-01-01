import { describe, expect, test } from "bun:test";
import type {
  McpChannelGuests,
  McpConnectionOwner,
  McpPlace,
  McpPlaceChannel,
} from "../ports/mcp-connection-facts.ts";
import {
  chosenMcpConnection,
  type McpSituation,
  mcpConnectionServes,
  ownAccountMode,
  workspaceAccountServes,
} from "./mcp-connection-rules.ts";

test.each([
  ["auto", true],
  ["default", true],
  ["plan", false],
  ["bypassPermissions", false],
  ["acceptEdits", false],
  ["dontAsk", false],
  ["a mode of a later release", false],
  [undefined, false],
])("a person's own account in permission mode %s: %p", (mode, may) => {
  expect(ownAccountMode(mode)).toBe(may);
});

const ALL = { user: true, agent: true, workspace: true };

/** The connections that serve the situation, in the order they are used. */
function usedIn(over: Partial<McpSituation>): McpConnectionOwner[] {
  const situation: McpSituation = {
    place: { kind: "personal", insideAgent: true },
    askedBy: "user",
    guests: "absent",
    ...over,
  };
  const left = { ...ALL };
  const used: McpConnectionOwner[] = [];
  for (;;) {
    const owner = chosenMcpConnection(situation, left);
    if (owner === null) return used;
    used.push(owner);
    left[owner] = false;
  }
}

const channels = (
  ...switches: McpPlaceChannel["agentAccount"][]
): McpPlace => ({
  kind: "channels",
  channels: switches.map((agentAccount) => ({
    installationId: null,
    channelId: null,
    agentAccount,
  })),
});

describe("the connections a call may use, in order", () => {
  const PERSONAL = ["user", "agent", "workspace"] as const;
  const SHARED = ["agent", "workspace"] as const;
  const COMPANY = ["workspace"] as const;

  test.each<[string, McpPlace | null, readonly McpConnectionOwner[]]>([
    [
      "a personal session, its person inside the agent",
      { kind: "personal", insideAgent: true },
      PERSONAL,
    ],
    [
      "a personal session, its person not inside",
      { kind: "personal", insideAgent: false },
      ["user", "workspace"],
    ],
    [
      "a team's session, all inside",
      { kind: "team_web", insideAgent: true },
      SHARED,
    ],
    [
      "a team's session, not all inside",
      { kind: "team_web", insideAgent: false },
      COMPANY,
    ],
    ["a session seen past the team", { kind: "wide_web" }, COMPANY],
    ["a place that was not read", null, COMPANY],
    ["a channel turned on", channels("on"), SHARED],
    ["a channel turned off", channels("off"), COMPANY],
    ["a channel paused for a guest", channels("paused"), COMPANY],
    ["channels all turned on", channels("on", "on"), SHARED],
    ["channels one of which is off", channels("on", "off"), COMPANY],
    ["no channel to name", channels(), COMPANY],
  ])("%s", (_name, place, used) => {
    expect(usedIn({ place })).toEqual([...used]);
  });

  test.each<[McpChannelGuests, readonly McpConnectionOwner[]]>([
    ["absent", SHARED],
    ["present", COMPANY],
    ["unknown", COMPANY],
  ])("a channel turned on, its guests %s", (guests, used) => {
    expect(usedIn({ place: channels("on"), guests })).toEqual([...used]);
  });

  test("a channel another organization reads leaves only the company's, whatever else holds", () => {
    for (const place of [
      channels("on"),
      { kind: "personal", insideAgent: true } as const,
      { kind: "team_web", insideAgent: true } as const,
    ]) {
      expect(usedIn({ place, shared: true })).toEqual([...COMPANY]);
    }
  });

  test("a turn of a routine or an API key leaves out the person's own, and no other's turn does", () => {
    for (const askedBy of ["routine", "api_key"]) {
      expect(usedIn({ askedBy })).toEqual([...SHARED]);
    }
    for (const askedBy of ["user", "agent", null]) {
      expect(usedIn({ askedBy })).toEqual([...PERSONAL]);
    }
  });

  test("a value outside the types never opens the agent's", () => {
    for (const value of ["true", 1, {}]) {
      const loose = value as never;
      expect(
        mcpConnectionServes("agent", {
          place: { kind: "team_web", insideAgent: loose },
          askedBy: "user",
          guests: "absent",
        }),
      ).toBe(false);
      expect(usedIn({ place: channels(loose) })).toEqual([...COMPANY]);
      expect(usedIn({ place: channels("on"), guests: loose })).toEqual([
        ...COMPANY,
      ]);
    }
  });
});

test("the assistant takes the company's only for a server that takes no account", () => {
  for (const authKind of ["none", "oauth", "bearer"]) {
    expect(workspaceAccountServes({ assistant: false, authKind })).toBe(true);
    expect(workspaceAccountServes({ assistant: true, authKind })).toBe(
      authKind === "none",
    );
  }
});
