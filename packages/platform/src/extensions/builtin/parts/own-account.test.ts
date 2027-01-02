import { beforeEach, expect, test } from "bun:test";
import type { Connects } from "../../ports/account-need-store.ts";
import { createWerftMcpServer } from "../server.ts";
import {
  CONNECTION_TOOL,
  OWN_ACCOUNT_SERVERS_LISTED,
  OWN_ACCOUNT_TOOL,
  ownAccountPart,
} from "./own-account.ts";

// The thread reads what the model answers, so what the tool tells the model
// never says whether the person has connected an account.

const GRANT = { sessionId: "session-1", attemptId: "att_1" };

let inThread: boolean;
let inSlack: boolean;
let usable: string[];
let insideOnly: boolean;
let slackUnlinked: boolean;
let unconnected: { name: string; connects: Connects }[];
let goesOn: boolean;
let noted: unknown[];

beforeEach(() => {
  goesOn = true;
  inThread = true;
  inSlack = true;
  insideOnly = true;
  slackUnlinked = false;
  usable = ["calendar", "linear"];
  unconnected = [];
  noted = [];
});

const handle = createWerftMcpServer({
  parts: [
    ownAccountPart({
      needs: {
        inSlack: async () => inSlack,
        inChannelThread: async () => inThread,
        servers: async () => usable,
        note: async ({ server, answeredRest, ...call }) => {
          if (!usable.includes(server)) return false;
          if (slackUnlinked) return "slack_unlinked";
          noted.push([server, answeredRest, call.sessionId, call.attemptId]);
          return { insideOnly };
        },
        unconnected: async () => unconnected,
        waitFor: async ({ server, ...call }) => {
          const found = unconnected.find(({ name }) => name === server);
          if (found === undefined) return false;
          noted.push([server, call.sessionId, call.attemptId]);
          return { goesOn, connects: found.connects };
        },
      },
    }),
  ],
  version: "v1",
});

const send = (method: string, params: object = {}) =>
  handle(GRANT, { jsonrpc: "2.0", id: 1, method, params }, "req-1");
const call = async (args: object = {}, name = OWN_ACCOUNT_TOOL) => {
  const answer = await send("tools/call", {
    name,
    arguments: args,
  });
  return answer as {
    result?: {
      isError?: boolean;
      content: { text: string }[];
      structuredContent?: unknown;
    };
    error?: { message: string };
  };
};
const listed = async () =>
  (
    (await send("tools/list")) as { result: { tools: { name: string }[] } }
  ).result.tools.map(({ name }) => name);

test("lists the servers by name, and notes nothing", async () => {
  const { result } = await call();
  expect(result?.isError).toBeUndefined();
  expect(result?.content[0]?.text).toBe(
    `${OWN_ACCOUNT_SERVERS_LISTED} ${usable.join(", ")}`,
  );
  // An engine keeps structured content in place of the text it is known by.
  expect(result?.structuredContent).toBeUndefined();
  expect(noted).toEqual([]);
});

test("with no such server it says so", async () => {
  usable = [];
  const { result } = await call();
  expect(result?.content[0]?.text).toBe(
    "No MCP server can be used that way in this turn.",
  );
});

test("notes the one named, for this call's own session and attempt", async () => {
  const { result } = await call({ server: "calendar" });
  expect(result?.isError).toBeUndefined();
  // Nothing else was asked for, so the turn's answer is not shown.
  expect(noted).toEqual([["calendar", false, "session-1", "att_1"]]);
  expect(result?.content[0]?.text).not.toMatch(/connected|calendar/);
});

test("says so when the turn's answer gives them the other part of what they asked", async () => {
  const { result } = await call({ server: "calendar", other_part: true });
  expect(noted).toEqual([["calendar", true, "session-1", "att_1"]]);
  expect(result?.content[0]?.text).toContain("answer only the other part");
  expect(result?.content[0]?.text).not.toMatch(/connected|calendar/);
});

test("where someone from outside may read the answer, it is to say that guidance went to the person, and name no service", async () => {
  insideOnly = false;
  for (const other_part of [true, false]) {
    const { result } = await call({ server: "calendar", other_part });
    const text = result?.content[0]?.text;
    expect(text).toContain("needs an account connection");
    expect(text).toContain("sent the guidance privately");
    expect(text).toContain("do not name or hint at the service");
    expect(text).not.toContain("calendar");
  }
});

test("one who cannot be asked for want of a linked Slack account is told that, what to do and to ask again", async () => {
  slackUnlinked = true;
  const { result } = await call({ server: "calendar" });
  const text = result?.content[0]?.text;
  expect(result?.isError).toBeUndefined();
  expect(text).toContain("link their Slack account first");
  expect(text).toContain("under My account");
  expect(text).toContain("ask again");
  expect(text).toContain("do not name or hint at the service");
  expect(text).not.toMatch(/calendar|goes on separately/);
  expect(noted).toEqual([]);
});

test("a server not in the list is an error, and names none", async () => {
  const { result } = await call({ server: "payroll" });
  expect(result?.isError).toBe(true);
  expect(result?.content[0]?.text).not.toMatch(/payroll|calendar|linear/);
  expect(noted).toEqual([]);
});

test("a session answering in no channel's thread neither finds it nor calls it", async () => {
  expect(await listed()).toContain(OWN_ACCOUNT_TOOL);
  inThread = false;
  expect(await listed()).not.toContain(OWN_ACCOUNT_TOOL);
  expect((await call({ server: "calendar" })).error?.message).toBe(
    "Unknown tool",
  );
  expect(noted).toEqual([]);
});

test("a session answering in Slack is listed the connection tool before a turn lacks one", async () => {
  expect(await listed()).toContain(CONNECTION_TOOL);
  expect((await call({}, CONNECTION_TOOL)).result?.content[0]?.text).toBe(
    "This turn waits for no connection of an MCP server.",
  );
  inSlack = false;
  expect(await listed()).not.toContain(CONNECTION_TOOL);
});

test("work that stops for a connection is noted for this call, once it names one of them", async () => {
  unconnected = [{ name: "tracker", connects: "asker" }];
  const wrong = await call({ server: "payroll" }, CONNECTION_TOOL);
  expect(wrong.result?.isError).toBe(true);
  expect(noted).toEqual([]);
  const { result } = await call({ server: "tracker" }, CONNECTION_TOOL);
  expect(result?.isError).toBeUndefined();
  expect(noted).toEqual([["tracker", "session-1", "att_1"]]);
  expect(result?.content[0]?.text).toContain("Do not tell them to ask again");
  // Only a person's word goes on with it: nothing is promised.
  goesOn = false;
  const told = await call({ server: "tracker" }, CONNECTION_TOOL);
  expect(told.result?.isError).toBeUndefined();
  expect(told.result?.content[0]?.text).toContain("they can ask again");
  expect(told.result?.content[0]?.text).not.toContain("goes on with this work");
});

test("whose account is missing is said of each: the asker's under My account, the agent's by a manager", async () => {
  const theirs = /My account/;
  const agents = /agent manager/;
  unconnected = [
    { name: "tracker", connects: "asker" },
    { name: "billing", connects: "manager" },
  ];
  const { result } = await call({}, CONNECTION_TOOL);
  expect(result?.structuredContent).toEqual({
    servers: [
      { name: "tracker", needs: expect.stringMatching(theirs) },
      { name: "billing", needs: expect.stringMatching(agents) },
    ],
  });
  for (const goes of [true, false]) {
    goesOn = goes;
    for (const [server, says, not] of [
      ["tracker", theirs, agents],
      ["billing", agents, theirs],
    ] as const) {
      const noted = await call({ server }, CONNECTION_TOOL);
      expect(noted.result?.content[0]?.text).toMatch(says);
      expect(noted.result?.content[0]?.text).not.toMatch(not);
    }
  }
});
