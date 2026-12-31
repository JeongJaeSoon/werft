import { expect, test } from "bun:test";
import {
  AUDIT_TOOL_CALLS_MAX_CHARS,
  type RoutineLocalTime,
} from "@werft-ai/contracts";
import { companyRules } from "@werft-ai/testkit/company-rules";
import type { Caller } from "../access-control/policy.ts";
import type { AuditMcpAccounts } from "./ports/session-unit-of-work.ts";
import { sessionReads } from "./session-reads.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const SOURCE = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2e";
const LINK = "https://example.slack.com/archives/C1/p1";

const turn = (
  channel: string,
  slack_permalink: string | null,
  turn_id = "0",
) => ({
  turn_id,
  channel,
  slack_permalink,
  source_deleted_at: null as string | null,
  message: `from ${channel}`,
  terminal_reason: null,
});

// Every other read gives a turn whose Slack instruction was deleted like this.
const deletedTurn = {
  ...turn("slack", LINK, "4"),
  source_deleted_at: "2026-12-07T05:00:00.000Z",
  message: "",
};

const LINK_ITEMS = [
  turn("slack", LINK, "a"),
  // A platform rerun of a Slack input: no link.
  turn("slack", null, "b"),
  turn("web", null, "c"),
  // A link alone marks Slack words too.
  turn("web", LINK, "d"),
];
const FORK = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2f";

function auditRead(
  hiddenTitles: Set<string> | null,
  items = LINK_ITEMS,
  answered: [string, boolean][] = [],
) {
  const asked: string[][] = [];
  const reads = sessionReads(
    {
      authorization: {
        authorize: async () => ({ outcome: "allow" }),
      },
      rulesOf: async () => companyRules({ name: "사번", regex: /staff-\d+/g }),
      reader: {
        listTurns: async () => ({ items, next_cursor: null }),
        auditStoredTexts: async (
          _owner: string,
          _session: string,
          ids: string[],
        ) =>
          new Map(
            ids.map((id) => {
              const read = items.find((item) => item.turn_id === id);
              return [
                id,
                read?.source_deleted_at
                  ? {
                      message: "deleted in Slack",
                      terminal_reason: "because",
                      answer: "answer",
                    }
                  : {
                      message: read?.message,
                      author_kind: read?.channel === "slack" ? "guest" : null,
                      terminal_reason: null,
                      answer: "answer",
                    },
              ];
            }),
          ),
        auditToolCalls: async () =>
          new Map([["a", [{ name: "Bash", count: 2 }]]]),
        auditAnsweredInSlack: async () => new Map(answered),
        auditHiddenTitles: async (_owner: string, ids: string[]) => {
          asked.push(ids);
          return hiddenTitles;
        },
      },
    } as never,
    {
      detailOf: async () => ({
        title: "from slack",
        forked_from: { session_id: SOURCE, title: "source" },
        forks: [{ id: FORK, title: "fork" }],
      }),
    } as never,
  );
  const caller = { ownerId: "w", subject: {} } as never as Caller;
  return {
    asked,
    read: reads.auditRead(caller, SESSION, { limit: 50 }),
  };
}

test("an audit read of a session leaves out Slack instructions and their titles while the setting is on", async () => {
  const { asked, read } = auditRead(new Set([SESSION, SOURCE, FORK]));
  const answer = await read;
  expect(asked).toEqual([[SESSION, SOURCE, FORK]]);
  expect(
    answer.turns.items.map((item) => [
      item.message,
      item.message_hidden,
      item.slack_permalink,
    ]),
  ).toEqual([
    ["", true, LINK],
    ["", true, null],
    ["from web", false, null],
    ["", true, LINK],
  ]);
  expect(answer.title_hidden).toBe(true);
  expect(answer.session.title).toBeNull();
  expect(answer.session.forked_from?.title).toBeNull();
  expect(answer.session.forks?.map((fork) => fork.title)).toEqual([null]);
});

test("an audit read says who wrote each Slack instruction it shows, and nothing of one it leaves out", async () => {
  const kindsOf = async (hiddenTitles: Set<string> | null) =>
    (await auditRead(hiddenTitles).read).turns.items.map(
      (item) => item.author_kind,
    );
  expect(await kindsOf(null)).toEqual(["guest", "guest", null, null]);
  expect(await kindsOf(new Set())).toEqual([null, null, null, null]);
});

test("a turn whose instruction is left out carries only the fields named for it", async () => {
  const item = {
    ...turn("slack", LINK),
    person_message: "words",
    brief: { goal: "goal", done_when: "when" },
    added_later: "words",
  };
  const [hidden] = (await auditRead(new Set(), [item]).read).turns.items;
  expect(JSON.stringify(hidden)).not.toMatch(/words|goal|when/);
  expect(hidden).toMatchObject({ turn_id: "0", slack_permalink: LINK });
  const [shown] = (await auditRead(null, [item]).read).turns.items;
  expect(shown).toMatchObject({ person_message: "words", brief: item.brief });
});

test("an audit read's turns name their routine as other reads do", async () => {
  const startingRoutine = {
    id: "r",
    name: "nightly",
    agentId: "a",
    scheduleText: "daily",
    schedule: { kind: "daily" as const, time: "09:00" as RoutineLocalTime },
    timeZone: "Asia/Seoul",
    deleted: false,
  };
  const item = { ...turn("web", null), startingRoutine };
  const answer = await auditRead(null, [item]).read;
  expect(answer.turns.items[0]).not.toHaveProperty("startingRoutine");
  expect(answer.turns.items[0]).toMatchObject({
    routine: { id: "r", name: "nightly" },
  });
});

test("an audit read shows what Slack deleted, unless the setting hides it", async () => {
  const shown = await auditRead(null, [deletedTurn]).read;
  expect(shown.turns.items[0]).toMatchObject({
    message: "deleted in Slack",
    terminal_reason: "because",
    source_deleted_at: deletedTurn.source_deleted_at,
  });
  const hidden = await auditRead(new Set(), [deletedTurn]).read;
  expect(hidden.turns.items[0]).toMatchObject({
    message: "",
    message_hidden: true,
    terminal_reason: "because",
  });
});

test("the agent's answer stays while Slack instructions are hidden", async () => {
  const answer = await auditRead(new Set([SESSION]), [
    ...LINK_ITEMS,
    deletedTurn,
  ]).read;
  expect(
    answer.turns.items.map((item) => [item.message_hidden, item.answer]),
  ).toEqual([
    [true, "answer"],
    [true, "answer"],
    [false, "answer"],
    [true, "answer"],
    [true, "answer"],
  ]);
});

test("an audit read names each turn's tools and how often they ran", async () => {
  const answer = await auditRead(null).read;
  expect(answer.turns.items.map((item) => item.tools)).toEqual([
    [{ name: "Bash", count: 2 }],
    [],
    [],
    [],
  ]);
});

test("a refused audit read reaches no answer and no tool call", async () => {
  // A reader with no methods: any read would fail with another error.
  const reads = sessionReads(
    {
      authorization: {
        authorize: async () => ({
          outcome: "deny",
          reason_code: "justification_required",
        }),
      },
      reader: {},
    } as never,
    {} as never,
  );
  const caller = { ownerId: "w", subject: {} } as never as Caller;
  await expect(
    reads.auditRead(caller, SESSION, { limit: 50 }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
});

test("a later page of an audit read is judged and recorded again", async () => {
  const judged: string[] = [];
  let outcome = "deny";
  // A reader with no methods: a read past the refusal would fail otherwise.
  const reads = sessionReads(
    {
      authorization: {
        authorize: async () => {
          judged.push(outcome);
          return { outcome, reason_code: "justification_required" };
        },
      },
      reader: {},
    } as never,
    {
      detailOf: async () => {
        throw new Error("read");
      },
    } as never,
  );
  const caller = { ownerId: "w", subject: {} } as never as Caller;
  const later = () =>
    reads.auditRead(caller, SESSION, { cursor: "next", limit: 50 });
  await expect(later()).rejects.toMatchObject({ code: "FORBIDDEN" });
  outcome = "allow";
  await expect(later()).rejects.toThrow("read");
  expect(judged).toEqual(["deny", "allow"]);
});

test("where answers were typed decides over the turn's channel", async () => {
  const { read } = auditRead(
    new Set(),
    [turn("web", null, "1"), turn("slack", null, "2")],
    [
      ["1", true],
      ["2", false],
    ],
  );
  expect((await read).turns.items.map((item) => item.message_hidden)).toEqual([
    true,
    false,
  ]);
});

test("with the setting off an audit read of a session shows it all", async () => {
  const answer = await auditRead(null).read;
  expect(answer.turns.items.map((item) => item.message)).toEqual([
    "from slack",
    "from slack",
    "from web",
    "from web",
  ]);
  expect(answer.title_hidden).toBe(false);
  expect(answer.session.title).toBe("from slack");
});

const AT = "2026-12-24T05:00:00.000Z";
const frame = (
  event: "tool_use" | "tool_result",
  data: unknown,
  deleted = false,
) => ({
  id: `${event}-${JSON.stringify(data).length}`,
  event,
  data: {
    data,
    occurred_at: AT,
    ...(deleted && { source_deleted_at: "2026-12-07T05:00:00.000Z" }),
  },
});
const call = (id: string, input: unknown, deleted = false, name = "Bash") =>
  frame(
    "tool_use",
    { type: "assistant", tool_call: { id, name, input } },
    deleted,
  );
const result = (id: string, text: string, deleted = false) =>
  frame(
    "tool_result",
    { tool_result: { tool_call_id: id, is_error: false, text } },
    deleted,
  );

function toolRead(
  frames: unknown[],
  outcome = "allow",
  accounts: AuditMcpAccounts = { tools: [], beforeOrIn: false },
) {
  const asked: unknown[] = [];
  const reads = sessionReads(
    {
      authorization: {
        authorize: async (request: { resource: unknown }) => {
          asked.push(request.resource);
          return { outcome, reason_code: "role" };
        },
      },
      reader: {
        auditMcpAccounts: async () => accounts,
        readEvents: async () => ({ items: frames, more: false }),
      },
    } as never,
    {} as never,
  );
  const caller = { ownerId: "w", subject: {} } as never as Caller;
  return {
    asked,
    read: (turnId = "3") =>
      reads.auditReadToolCalls(caller, SESSION, turnId, {
        justification: "incident",
      }),
  };
}

test("a tool call read pairs each call with its result and records the turn", async () => {
  const { asked, read } = toolRead([
    call("a", { command: "ls" }),
    result("a", "file.txt"),
    call("b", {}),
  ]);
  expect(await read()).toEqual({
    calls: [
      {
        tool_call_id: "a",
        name: "Bash",
        input: { command: "ls" },
        result: { is_error: false, text: "file.txt" },
      },
      { tool_call_id: "b", name: "Bash", input: {}, result: null },
    ],
    withheld: false,
    truncated: false,
  });
  expect(asked).toMatchObject([{ kind: "session", id: SESSION, turn_id: 3 }]);
});

test("a turn whose Slack instruction was deleted gives its calls by name alone", async () => {
  const { read } = toolRead([
    call("a", { command: "cat secret" }, true),
    result("a", "the words", true),
  ]);
  expect(await read()).toEqual({
    calls: [{ tool_call_id: "a", name: "Bash", result: null }],
    withheld: true,
    truncated: false,
  });
});

/** Each call by name with its input, answered; what a read shows in place of the answer. */
async function shownInstead(
  accounts: AuditMcpAccounts,
  calls: [name: string, input?: unknown, answer?: string][],
) {
  const { read } = toolRead(
    calls.flatMap(([name, input = {}, answer = "words of the server"], at) => [
      call(`c${at}`, input, false, name),
      result(`c${at}`, answer),
    ]),
    "allow",
    accounts,
  );
  const answer = await read();
  return answer.calls.map((one) => {
    if (one.result_withheld === undefined) {
      expect(one.result?.is_error).toBe(false);
      return "shown";
    }
    // Which tool, when and how it went are said; what came back is not.
    expect(one.input).toBeDefined();
    expect(one.result).toBeNull();
    expect(one.result_withheld).toMatchObject({ is_error: false, at: AT });
    return one.result_withheld.reason;
  });
}

test("a result a person's own connection may have brought back is not sent, nor one of an unrecorded connection", async () => {
  const accounts: AuditMcpAccounts = {
    tools: [
      { server: "docs", tool: "search", account: "personal" },
      { server: "docs", tool: "list files", account: "personal" },
      { server: "docs", tool: "read", account: "shared" },
      { server: "wiki", tool: "search", account: "unrecorded" },
      { server: "github_", tool: "search", account: "personal" },
      { server: "werft_", tool: "search", account: "unrecorded" },
    ],
    beforeOrIn: true,
  };
  expect(
    await shownInstead(accounts, [
      ["mcp__docs__search"],
      ["mcp__docs__search"],
      ["mcp__docs__list_files"],
      ["mcp__docs__read"],
      ["mcp__wiki__search"],
      ["mcp__gone__search"],
      ["mcp__github__open_pull_request"],
      ["mcp__werft__ask"],
      ["mcp__github___search"],
      ["mcp__werft___search"],
      ["Bash", { command: "ls" }],
    ]),
  ).toEqual([
    "personal_connection",
    "personal_connection",
    "personal_connection",
    "shown",
    "connection_not_recorded",
    "connection_not_recorded",
    "shown",
    "shown",
    "personal_connection",
    "connection_not_recorded",
    "may_hold_personal",
  ]);
});

test("what comes from the workspace or a command is not sent either, once a turn so far used such a connection", async () => {
  const calls: [string, unknown, string?][] = [
    ["Read", { file_path: "projects/s1/tool-results/m1.txt" }],
    ["Bash", { command: "cat /workspace/o.json" }],
    ["Bash", { command: "date" }, "the list is in tool-results/m1.txt"],
    ["Grep", { pattern: "x", path: "/workspace" }],
    ["Glob", { pattern: "*" }],
    ["Edit", { file_path: "/workspace/a.md" }],
    // A subagent's account of what it read, and a tool not known here.
    ["Agent", { prompt: "sum it up" }],
    ["SomeLaterTool", {}],
  ];
  expect(await shownInstead({ tools: [], beforeOrIn: true }, calls)).toEqual(
    calls.map(() => "may_hold_personal"),
  );
  expect(await shownInstead({ tools: [], beforeOrIn: false }, calls)).toEqual(
    calls.map(() => "shown"),
  );
  expect(
    await shownInstead({ tools: [], beforeOrIn: true }, [
      ["WebSearch"],
      ["WebFetch", { url: "https://example.com" }],
      ["AskUserQuestion"],
    ]),
  ).toEqual(["shown", "shown", "shown"]);
});

test("a tool call read stops once inputs and results pass the size of one answer", async () => {
  const { read } = toolRead([
    call("a", {}),
    result("a", "x".repeat(AUDIT_TOOL_CALLS_MAX_CHARS)),
    call("b", {}),
  ]);
  const answer = await read();
  expect(answer.truncated).toBe(true);
  expect(answer.calls.map((one) => one.tool_call_id)).toEqual(["a"]);
});

test("a tool call read refused, or naming no turn, reads no event", async () => {
  const refused = toolRead([], "deny");
  await expect(refused.read()).rejects.toMatchObject({ code: "FORBIDDEN" });
  const { asked, read } = toolRead([call("a", {})]);
  for (const turnId of ["x", "0", "2147483648"]) {
    await expect(read(turnId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
  expect(asked).toEqual([]);
});

test("[보안] an audit read of a routine's run shows what the rules hide in what it was asked as hidden", async () => {
  const startingRoutine = {
    id: "r",
    name: "nightly",
    agentId: "a",
    scheduleText: "daily",
    schedule: { kind: "daily" as const, time: "09:00" as RoutineLocalTime },
    timeZone: "Asia/Seoul",
    deleted: false,
  };
  const words = { message: "about staff-1", person_message: "ask staff-1" };
  const { turns } = await auditRead(null, [
    { ...turn("web", null, "0"), ...words, startingRoutine },
    { ...turn("web", null, "1"), ...words },
  ] as never).read;
  expect(
    turns.items.map(({ message, person_message }) => [message, person_message]),
  ).toEqual([
    ["about [Hidden value: 사번]", "ask [Hidden value: 사번]"],
    ["about staff-1", "ask staff-1"],
  ]);
});
