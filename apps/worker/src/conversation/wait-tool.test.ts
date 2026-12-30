import { describe, expect, test } from "bun:test";
import {
  CHANNEL_READ_TOOL_VALUES,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import {
  CONVERSATION_WAIT_INPUT_SCHEMA,
  CONVERSATION_WAIT_REFUSAL_VALUES,
  CONVERSATION_WAIT_TOOL,
  conversationWaitToolArgsSchema,
} from "@werft-ai/contracts/conversation-waits";
import { errorOf, expectWrong } from "../testing/agent-errors.ts";
import { ConversationTools } from "./conversation-tools.ts";
import type { ConversationTurnSource } from "./turn-source.ts";
import { waitToolAnswer } from "./wait-tool.ts";

type Answer = Awaited<ReturnType<ConversationTurnSource["waitTool"]>>;

const turn = {
  turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
  lease_id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
};
const live = new AbortController().signal;
const ASKED = {
  for: "pr_checks",
  pull_request_number: 12,
  note: "say how the checks went",
} as const;

/** A session given the wait tool, whose searches find `found`. */
function waiting(answer: () => Answer = () => ({ outcome: "none_set" })) {
  const calls: unknown[] = [];
  const found =
    "결제한 지 30일이 지나면 담당자가 승인해야 하고, 그 전에는 신청한 사람이 스스로 취소할 수 있습니다";
  const t = new ConversationTools({
    readTool: async () => ({
      outcome: "read",
      text: JSON.stringify({ posts: [{ text: found }] }),
    }),
    decisionTool: async () => ({ outcome: "accepted" }),
    followUpTool: async () => ({ outcome: "none_set" }),
    async waitTool(of, args) {
      calls.push({ of, args });
      return answer();
    },
    scheduledWorkTool: async () => ({ outcome: "turn_not_held" }),
    handoffTool: async () => ({ outcome: "turn_not_held" }),
  });
  const server = t.server("key-1", ["reply"], [], CHANNEL_READ_TOOL_VALUES, [
    CONVERSATION_WAIT_TOOL,
  ]);
  const call = (name: string, input: Record<string, unknown>) => {
    const tool = server.tools.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.call(live, input);
  };
  return { t, calls, call, found };
}

describe("the tool a conversation turn waits with", () => {
  test("is there only for a session started with it, which is another tool server", () => {
    const { t } = waiting();
    const without = t.server("key-2", ["reply"]);
    const given = t.server(
      "key-3",
      ["reply"],
      [],
      [],
      [CONVERSATION_WAIT_TOOL],
    );
    const names = (server: typeof given) =>
      server.tools.map(({ name }) => name);
    expect(names(without)).not.toContain(CONVERSATION_WAIT_TOOL);
    expect(names(given)).toContain(CONVERSATION_WAIT_TOOL);
    expect(given.binding).not.toBe(without.binding);
  });

  test("sends the held turn's call as the contract takes it, and says a wait is on or what was read", async () => {
    const until = "2026-12-31T00:00:00.000Z";
    let answer: Answer = { outcome: "waiting", until };
    const { t, calls, call } = waiting(() => answer);
    expect((await call(CONVERSATION_WAIT_TOOL, ASKED)).isError).toBe(true);
    expect(calls).toEqual([]);
    t.hold("key-1", turn);
    const on = await call(CONVERSATION_WAIT_TOOL, ASKED);
    expect(on.isError).toBe(false);
    expect(on.text).toContain(until);
    expect(calls).toEqual([{ of: turn, args: { action: "wait", ...ASKED } }]);
    const until_local = "2026-12-31 09:00 (Asia/Seoul)";
    answer = { outcome: "waiting", until, until_local };
    const local = await call(CONVERSATION_WAIT_TOOL, ASKED);
    expect(local.text).toContain(until_local);
    expect(local.text).not.toContain(until);
    answer = { outcome: "already_happened", facts: { failed: ["unit"] } };
    const happened = await call(CONVERSATION_WAIT_TOOL, ASKED);
    expect(happened.isError).toBe(false);
    expect(happened.text).toContain('{"failed":["unit"]}');
  });

  test("takes what its schema names and the contract judges; a call off it is not sent, and is told the field alone", async () => {
    const { t, calls, call } = waiting();
    t.hold("key-1", turn);
    const all = {
      ...ASKED,
      repository: "acme/api",
      until: "2026-12-31T00:00:00Z",
    };
    const reply = { for: "slack_reply", note: "go on with the answer" };
    expect(
      Object.keys(CONVERSATION_WAIT_INPUT_SCHEMA.properties ?? {}).sort(),
    ).toEqual([...Object.keys(all), "take_back", "thread"].sort());
    for (const [args, sent] of [
      [all, { action: "wait", ...all }],
      [reply, { action: "wait", ...reply }],
      [
        { ...reply, thread: "1765875600.0009" },
        { action: "wait", ...reply, thread: "1765875600.0009" },
      ],
      [
        { ...ASKED, take_back: true },
        { action: "cancel", for: "pr_checks", pull_request_number: 12 },
      ],
      [
        { for: "slack_reply", take_back: true },
        { action: "cancel", for: "slack_reply" },
      ],
    ]) {
      await call(CONVERSATION_WAIT_TOOL, args as Record<string, unknown>);
      expect(calls.splice(0)).toEqual([{ of: turn, args: sent }]);
      expect(conversationWaitToolArgsSchema.safeParse(sent).success).toBe(true);
    }
    for (const [wrong, field] of [
      [{ ...ASKED, repository: "../elsewhere" }, "repository"],
      [{ for: "pr_checks", pull_request_number: 12 }, "note"],
      [{ for: "pr_merged", note: "go on" }, "pull_request_number"],
    ] as const) {
      expectWrong(await call(CONVERSATION_WAIT_TOOL, wrong), field);
    }
    expect(calls).toEqual([]);
  });

  test("[보안] a note that copies a post a search found is sent back, as people see it past the turn", async () => {
    const { t, calls, call, found } = waiting();
    t.hold("key-1", turn);
    await call("search_channels", { query: "refund" });
    const copied = await call(CONVERSATION_WAIT_TOOL, {
      ...ASKED,
      note: found,
    });
    expect(copied.isError).toBe(true);
    expect(copied.text).not.toContain(found);
    expect(calls).toEqual([]);
    await call(CONVERSATION_WAIT_TOOL, ASKED);
    expect(calls).toHaveLength(1);
  });

  test("a call that did not arrive says it may not be waiting", async () => {
    const { t, call } = waiting(() => {
      throw new Error("socket closed");
    });
    t.hold("key-1", turn);
    const lost = await call(CONVERSATION_WAIT_TOOL, ASKED);
    expect(errorOf(lost).code).toBe("call_unanswered");
  });

  test("every refusal says why; one of a later control host says that it cannot be told", () => {
    const told = (reason: string) =>
      errorOf(waitToolAnswer({ outcome: "refused", reason }));
    for (const reason of CONVERSATION_WAIT_REFUSAL_VALUES) {
      expect([reason, told(reason).code]).not.toEqual([reason, "forbidden"]);
    }
    expect(told("dm_not_supported").message).toContain("A task can wait");
    // Never told apart: whether there is one is not said.
    expect(told("not_readable").message).toContain("can be used from here");
    expect(told("a_later_reason")).toMatchObject({
      code: "forbidden",
      reason: "withheld",
    });
    expect(errorOf(waitToolAnswer({ outcome: "turn_not_held" })).code).toBe(
      "turn_over",
    );
  });
});
