import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_TURN_FRESH_TEXT_MAX,
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  channelSummaryLineIdSchema,
  scopeKeyOf,
} from "@werft-ai/contracts";
import type {
  ContextFragment,
  ContextFragmentSource,
} from "../ports/context-fragment-source.ts";
import {
  CONTEXT_CAP_BYTES,
  fitContext,
  POST_CHAR_LIMIT,
  renderContext,
  topicTurnContexts,
} from "./context-assembler.ts";
import type { ConversationKey } from "./ports/conversation-store.ts";

const W = "00000000-0000-4000-8000-0000000000a1";
const A = "00000000-0000-4000-8000-0000000000b1";
const key: ConversationKey = {
  kind: "channel",
  workspaceId: W,
  agentId: A,
  teamId: "T1",
  channelId: "C1",
};
const own = scopeKeyOf({
  kind: "channel",
  workspaceId: W,
  teamId: "T1",
  channelId: "C1",
});
const topic = {
  workspaceId: W,
  agentId: A,
  conversationId: "00000000-0000-4000-8000-0000000000d1" as ConversationId,
  topicId: "00000000-0000-4000-8000-0000000000e1" as ConversationTopicId,
};
const at = (minute: number) => new Date(Date.UTC(2026, 10, 24, 0, minute));
const place = (ts: string) => ({ teamId: "T1", channelId: "C1", ts });

const line: ContextFragment = {
  kind: "channel_summary_line",
  scope: own,
  sources: [{ inputId: null, place: place("1.1") }],
  sourceAt: [at(1)],
  lineId: channelSummaryLineIdSchema.parse(
    "00000000-0000-4000-8000-000000000011",
  ),
  text: "the summary",
  writtenByAgentId: A,
  writtenAt: at(1),
};
const answer = (n: number, minute: number): ContextFragment => ({
  kind: "conversation_turn",
  scope: own,
  sources: [{ inputId: null, place: place(`2.${n}`) }],
  turnId: `00000000-0000-4000-8000-00000000002${n}` as ConversationTurnId,
  answer: `answer ${n}`,
  endedAt: at(minute),
});
const now = {
  inputId: null,
  body: "what now?",
  sources: [],
  receivedAt: at(9),
};

function sourceOf(fragments: ContextFragment[]) {
  const asked: unknown[] = [];
  const deleted: unknown[] = [];
  const source: ContextFragmentSource = {
    read: async (conversation, options) => {
      asked.push({ conversation, options });
      return { fragments, unreadable: 0 };
    },
    conversationOf: async (ref) =>
      ref.conversationId === topic.conversationId ? key : null,
    recordsDeletedAt: async () => null,
    anyDeleted: async (workspaceId, sources) => {
      deleted.push({ workspaceId, sources });
      return true;
    },
  };
  return { source, asked, deleted };
}

describe("a topic's earlier answers in the context", () => {
  test("go after the engagements and before buffered posts, oldest first", () => {
    const result = fitContext({
      instructions: "",
      current: [now],
      fragments: [answer(2, 5), line, answer(1, 3)],
    });
    if (result.outcome !== "fitted") throw new Error(result.outcome);
    expect(result.fragments.map((f) => f.kind)).toEqual([
      "channel_summary_line",
      "conversation_turn",
      "conversation_turn",
    ]);
    expect(
      result.fragments.flatMap((f) =>
        f.kind === "conversation_turn" ? [f.answer] : [],
      ),
    ).toEqual(["answer 1", "answer 2"]);
    // What they came from is what the call came from.
    expect(result.sources.keys).toContainEqual({
      inputId: null,
      place: place("2.1"),
    });
  });

  test("are cut oldest first, after the summary's back and before buffered posts", () => {
    const long = (n: number, minute: number): ContextFragment => ({
      ...(answer(n, minute) as Extract<
        ContextFragment,
        { kind: "conversation_turn" }
      >),
      answer: "x".repeat(CONTEXT_CAP_BYTES / 3),
    });
    const result = fitContext({
      instructions: "",
      current: [now],
      fragments: [long(1, 1), long(2, 2), long(3, 3)],
    });
    if (result.outcome !== "fitted") throw new Error(result.outcome);
    expect(
      result.fragments.map((f): string | null =>
        f.kind === "conversation_turn" ? f.turnId : null,
      ),
    ).toEqual([
      "00000000-0000-4000-8000-000000000022",
      "00000000-0000-4000-8000-000000000023",
    ]);
  });
});

describe("renderContext", () => {
  test("lays out the instructions, the pieces in order and the current posts, within the cap", () => {
    const result = fitContext({
      instructions: "be brief",
      current: [now],
      fragments: [line, answer(1, 3)],
    });
    if (result.outcome !== "fitted") throw new Error(result.outcome);
    const text = renderContext(result);
    expect(text).toBe(
      [
        "be brief",
        "[channel summary] the summary",
        "[your earlier answer] answer 1",
        "[now] what now?",
      ].join("\n"),
    );
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(
      result.bytes,
    );
  });
});

describe("topicTurnContexts", () => {
  test("assembles the topic's context, its earlier answers asked for by its topic", async () => {
    const s = sourceOf([line, answer(1, 3)]);
    const assembled = await topicTurnContexts(s.source).assemble(topic, {
      instructions: "",
      current: now,
    });

    expect(assembled).toEqual({
      outcome: "assembled",
      text: [
        "[channel summary] the summary",
        "[your earlier answer] answer 1",
        "[now] what now?",
      ].join("\n"),
      sources: {
        keys: [
          { inputId: null, place: place("1.1") },
          { inputId: null, place: place("2.1") },
        ],
        overflow: false,
      },
    });
    expect(s.asked).toEqual([
      { conversation: key, options: { topicId: topic.topicId } },
    ]);
  });

  test("keeps the turn's own input whole, past the cut of a post", async () => {
    const contexts = topicTurnContexts(sourceOf([]).source);
    const long = `${"a".repeat(POST_CHAR_LIMIT)} and the end`;
    expect(
      await contexts.assemble(topic, {
        instructions: "",
        current: { ...now, body: long },
      }),
    ).toMatchObject({ outcome: "assembled", text: `[now] ${long}` });
    // Past what a turn may carry, or what its first request may once escaped,
    // it is the runtime's to start from the input alone.
    for (const body of [
      "a".repeat(CONVERSATION_TURN_FRESH_TEXT_MAX),
      String.fromCharCode(0).repeat(9_000),
    ]) {
      expect(
        (
          await contexts.assemble(topic, {
            instructions: "",
            current: { ...now, body },
          })
        ).outcome,
      ).toBe("too_large");
    }
  });

  test("refuses a conversation that is not the agent's", async () => {
    const contexts = topicTurnContexts(sourceOf([]).source);
    expect(
      await contexts.assemble(
        { ...topic, conversationId: crypto.randomUUID() as ConversationId },
        { instructions: "", current: now },
      ),
    ).toEqual({ outcome: "unknown_conversation" });
  });

  test("carries long instructions whole, past the cap, without cutting another piece for them", async () => {
    const piece = (n: number) => ({
      ...(answer(n, n) as Extract<
        ContextFragment,
        { kind: "conversation_turn" }
      >),
      answer: "a".repeat(5_000),
    });
    const fragments = [piece(1), piece(2), piece(3)];
    const instructions = "지".repeat(10 * 1024);
    expect(new TextEncoder().encode(instructions).length).toBeGreaterThan(
      CONTEXT_CAP_BYTES,
    );
    const assembled = await topicTurnContexts(
      sourceOf(fragments).source,
    ).assemble(topic, { instructions, current: now });
    if (assembled.outcome !== "assembled") throw new Error(assembled.outcome);
    expect(assembled.text.startsWith(`${instructions}\n`)).toBe(true);
    expect(assembled.sources.keys).toHaveLength(3);
  });

  test("without instructions no piece gives way: past what a new session may start from, the turn is refused", async () => {
    // Under the byte cap as written, past a session's bound once escaped.
    const piece = {
      ...(answer(1, 1) as Extract<
        ContextFragment,
        { kind: "conversation_turn" }
      >),
      answer: "\u0001".repeat(9_000),
    };
    expect(
      (
        await topicTurnContexts(sourceOf([piece]).source).assemble(topic, {
          instructions: "",
          current: now,
        })
      ).outcome,
    ).toBe("too_large");
  });

  test("past what a new session may start from, other pieces give way to the instructions, and they alone past it are refused", async () => {
    const piece = (n: number) => ({
      ...(answer(n, n) as Extract<
        ContextFragment,
        { kind: "conversation_turn" }
      >),
      answer: "a".repeat(5_000),
    });
    const contexts = topicTurnContexts(
      sourceOf([piece(1), piece(2), piece(3), piece(4)]).source,
    );
    const frame = "\n[now] what now?".length;
    // Room for one answer and no second.
    const roomForOne = "x".repeat(CONVERSATION_TURN_FRESH_TEXT_MAX - 6_000);
    const one = await contexts.assemble(topic, {
      instructions: roomForOne,
      current: now,
    });
    if (one.outcome !== "assembled") throw new Error(one.outcome);
    expect(one.sources.keys).toEqual([{ inputId: null, place: place("2.4") }]);
    expect(one.text.startsWith(`${roomForOne}\n`)).toBe(true);

    const fits = "x".repeat(CONVERSATION_TURN_FRESH_TEXT_MAX - frame);
    const alone = await contexts.assemble(topic, {
      instructions: fits,
      current: now,
    });
    expect(alone).toMatchObject({
      outcome: "assembled",
      text: `${fits}\n[now] what now?`,
    });
    expect(
      (
        await contexts.assemble(topic, {
          instructions: `${fits}x`,
          current: now,
        })
      ).outcome,
    ).toBe("too_large");
  });

  test("asks about deleted sources only when there are some", async () => {
    const s = sourceOf([]);
    const contexts = topicTurnContexts(s.source);
    expect(await contexts.anyDeleted(W, [])).toBe(false);
    expect(s.deleted).toEqual([]);
    const sources = [{ inputId: null, place: place("1.1") }];
    expect(await contexts.anyDeleted(W, sources)).toBe(true);
    expect(s.deleted).toEqual([{ workspaceId: W, sources }]);
  });
});

describe("the channel summary a read tool shows", () => {
  test("is the summary lines of the conversation's own scopes, with their sources, nothing else read", async () => {
    const elsewhere: ContextFragment = {
      ...line,
      scope: scopeKeyOf({
        kind: "channel",
        workspaceId: W,
        teamId: "T1",
        channelId: "C0OTHER",
      }),
      text: "another channel's line",
    };
    const s = sourceOf([line, answer(1, 3), elsewhere]);
    const contexts = topicTurnContexts(s.source);
    expect(await contexts.channelSummary(topic)).toEqual({
      outcome: "read",
      lines: [{ text: "the summary", writtenAt: at(1), sources: line.sources }],
    });
    expect(
      await contexts.channelSummary({
        ...topic,
        conversationId:
          "00000000-0000-4000-8000-0000000000d2" as ConversationId,
      }),
    ).toEqual({ outcome: "unknown_conversation" });
  });
});
