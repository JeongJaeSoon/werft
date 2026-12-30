import { describe, expect, test } from "bun:test";
import {
  CHANNEL_READ_TOOL_VALUES,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import { errorOf } from "../testing/agent-errors.ts";
import { ConversationTools } from "./conversation-tools.ts";
import type { ConversationTurnSource } from "./turn-source.ts";

type Answer = Awaited<ReturnType<ConversationTurnSource["handoffTool"]>>;

const turn = {
  turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
  lease_id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
};
const live = new AbortController().signal;
const HAND = {
  name: "hand_work",
  description: "Hands work to another agent.",
  input_schema: { type: "object", properties: {} },
};
const ASKED = { message: "Add up what was sold in May." };

/** A session given a tool that hands work on, whose searches find `found`. */
function handing(
  answer: () => Answer = () => ({
    outcome: "answered",
    text: "Handed over.",
    is_error: false,
  }),
) {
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
    waitTool: async () => ({ outcome: "none_set" }),
    scheduledWorkTool: async () => ({ outcome: "turn_not_held" }),
    async handoffTool(of, call) {
      calls.push({ of, ...call });
      return answer();
    },
  });
  const server = t.server(
    "key-1",
    ["reply"],
    [],
    CHANNEL_READ_TOOL_VALUES,
    [],
    [HAND],
  );
  const call = (name: string, input: Record<string, unknown>) => {
    const tool = server.tools.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.call(live, input);
  };
  return { t, server, calls, call, found };
}

describe("the tools a conversation turn hands work on with", () => {
  test("are those the control host gave, as it wrote them, and another tool server", () => {
    const { t, server } = handing();
    const without = t.server("key-2", ["reply"], [], CHANNEL_READ_TOOL_VALUES);
    expect(without.tools.some(({ name }) => name === HAND.name)).toBe(false);
    expect(without.binding).not.toBe(server.binding);
    expect(server.tools.find(({ name }) => name === HAND.name)).toMatchObject({
      description: HAND.description,
      inputSchema: HAND.input_schema,
    });
  });

  test("sends the held turn's call and gives the model the words it is answered with", async () => {
    const { t, calls, call } = handing();
    expect((await call(HAND.name, ASKED)).isError).toBe(true);
    expect(calls).toEqual([]);
    t.hold("key-1", turn);
    expect(await call(HAND.name, ASKED)).toEqual({
      text: "Handed over.",
      isError: false,
    });
    expect(calls).toEqual([{ of: turn, tool: HAND.name, args: ASKED }]);
  });

  test("a call the control host did not take reads as refused, with its reason", async () => {
    let answer: Answer = { outcome: "refused", reason: "a_later_reason" };
    const { t, call } = handing(() => answer);
    t.hold("key-1", turn);
    expect(errorOf(await call(HAND.name, ASKED)).code).toBe("forbidden");
    answer = { outcome: "refused", reason: "tool_call_limit" };
    expect(errorOf(await call(HAND.name, ASKED)).code).toBe("tool_calls_used");
    answer = { outcome: "turn_not_held" };
    expect(errorOf(await call(HAND.name, ASKED)).code).toBe("turn_over");
  });

  test("[보안] words that copy a post a search found are sent back, as another agent would read them", async () => {
    const { t, calls, call, found } = handing();
    t.hold("key-1", turn);
    await call("search_channels", { query: "refund" });
    const copied = await call(HAND.name, { message: `Look at: ${found}` });
    expect(copied.isError).toBe(true);
    expect(copied.text).not.toContain(found);
    expect(calls).toEqual([]);
    await call(HAND.name, ASKED);
    expect(calls).toHaveLength(1);
  });

  test("a call whose answer did not arrive says to call again with the same words", async () => {
    const { t, call } = handing(() => {
      throw new Error("socket closed");
    });
    t.hold("key-1", turn);
    const lost = await call(HAND.name, ASKED);
    expect(errorOf(lost)).toMatchObject({
      code: "call_unanswered",
      next: "retry_later",
      message: expect.stringContaining("not done twice"),
    });
  });
});
