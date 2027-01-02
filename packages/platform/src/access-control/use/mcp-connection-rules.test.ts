import { describe, expect, test } from "bun:test";
import type {
  McpChannelGuests,
  McpConnectionOwner,
  McpPlace,
  McpPlaceChannel,
} from "../ports/mcp-connection-facts.ts";
import {
  type AgentAccountSaid,
  agentAccountSaid,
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
    askedFromOutside: null,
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
  const NOT_AGENTS: McpConnectionOwner[] = ["user", "workspace"];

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

  const PLACES: [string, McpPlace, readonly McpConnectionOwner[]][] = [
    ["on the web", { kind: "personal", insideAgent: true }, NOT_AGENTS],
    ["for a team", { kind: "team_web", insideAgent: true }, COMPANY],
    ["in a channel turned on", channels("on"), COMPANY],
  ];
  test.each(
    PLACES.flatMap(([at, place, used]) =>
      (["key", "comment", "unknown"] as const).map(
        (from) => [from, at, place, used] as const,
      ),
    ),
  )(
    "a %s of nobody known to be inside leaves out the agent's %s",
    (askedFromOutside, _at, place, used) => {
      expect(usedIn({ askedFromOutside, place })).toEqual([...used]);
    },
  );

  test("a value outside the types never opens the agent's", () => {
    for (const value of ["true", 1, {}]) {
      const loose = value as never;
      expect(
        mcpConnectionServes("agent", {
          place: { kind: "team_web", insideAgent: loose },
          askedBy: "user",
          askedFromOutside: null,
          guests: "absent",
        }),
      ).toBe(false);
      expect(usedIn({ askedFromOutside: loose })).toEqual(NOT_AGENTS);
      expect(usedIn({ place: channels(loose) })).toEqual([...COMPANY]);
      expect(usedIn({ place: channels("on"), guests: loose })).toEqual([
        ...COMPANY,
      ]);
    }
  });
});

describe("what the agent is told of its account not being used", () => {
  const personal = { kind: "personal", insideAgent: false } as const;
  const said = (over: Partial<McpSituation>) =>
    agentAccountSaid({
      place: personal,
      askedBy: "user",
      askedFromOutside: null,
      guests: "unknown",
      ...over,
    });

  test.each<[string, Partial<McpSituation>, AgentAccountSaid]>([
    [
      "someone inside, all readers inside",
      { place: { ...personal, todo: "new_session" } },
      { say: "new_session", named: true },
    ],
    [
      "someone inside, with a reader from outside",
      { place: { ...personal, todo: "new_session", outsiderReads: true } },
      { say: "not_here", named: false },
    ],
    [
      "a key on the web",
      { askedFromOutside: "key", place: { ...personal, todo: "new_key" } },
      { say: "new_key", named: true },
    ],
    [
      "[보안] a key somebody from outside made, on the web",
      {
        askedFromOutside: "key",
        place: { ...personal, todo: "new_key", outsidersKey: true },
      },
      { say: "ask_manager", named: false },
    ],
    [
      "[보안] a key somebody from outside made, in a channel",
      {
        askedFromOutside: "key",
        place: {
          kind: "channels",
          channels: [],
          todo: "new_key",
          outsidersKey: true,
        },
      },
      { say: "ask_manager", named: false },
    ],
    [
      "a key in a channel",
      {
        askedFromOutside: "key",
        place: { kind: "channels", channels: [], todo: "new_key" },
      },
      { say: "new_key", named: false },
    ],
    [
      "a comment, in a channel where the account would do",
      { askedFromOutside: "comment", place: channels("on") },
      { say: "not_for_comment", named: false },
    ],
    [
      "a comment, where a guest is in the channel",
      {
        askedFromOutside: "comment",
        place: channels("on"),
        guests: "present",
      },
      null,
    ],
    [
      "a comment, in a channel where it is off",
      { askedFromOutside: "comment", place: channels("off") },
      null,
    ],
    ["someone from outside", {}, null],
    ["a place that was not read", { place: null }, null],
  ])("%s", (_name, over, told) => {
    expect(said(over)).toEqual(told);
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
