import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  channelSummaryLineIdSchema,
  conversationCallIdSchema,
  conversationIdSchema,
  conversationInputIdSchema,
  judgmentBatchIdSchema,
  scopeKeyOf,
} from "@werft-ai/contracts";
import type { ContextFragment } from "../ports/context-fragment-source.ts";
import { fitContext } from "./context-assembler.ts";
import type { JudgmentBatch } from "./judgment-batches.ts";
import { createM1Judge, type M1Release } from "./m1-judge.ts";
import {
  createM1BatchJudge,
  M1_SUMMARY_WRITE_ATTEMPTS,
  type M1JudgmentStore,
} from "./m1-judgments.ts";
import type { ChannelSummaryWriteResult } from "./ports/channel-summary-store.ts";
import { SOURCE_SET_LIMIT, type SourceKey } from "./source-sets.ts";

const ready: M1Release = {
  outcome: "ready",
  releaseId: "release-1",
  connectionId: "connection-1",
  model: "model-1",
  instructions: "",
};

type Input = JudgmentBatch["inputs"][number];
type LineWrite =
  | ChannelSummaryWriteResult
  | { outcome: "gate_closed" }
  | { outcome: "channel_gone" };

/**
 * One channel's buffer and summary behind the real judge, context fit and
 * batch judge: each catch-up reads the summary's lines back as context, as
 * the assembler does, and the store keeps every source a line was given.
 */
function channel(options: {
  answers: (string | null)[];
  /** Each write's outcome in turn; unset, the line is written. */
  writes?: LineWrite[];
}) {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const conversationId = conversationIdSchema.parse(randomUUID());
  const buffer = new Map<string, Input>();
  const lines: { text: string; sources: SourceKey[] }[] = [];
  const runs: string[] = [];
  const dropped: string[][] = [];
  const unjudged: string[][] = [];
  const logs: { message: string; fields?: Record<string, unknown> }[] = [];
  let version = 0;
  const writes = [...(options.writes ?? [])];
  const answers = [...options.answers];

  const fragments = (): ContextFragment[] =>
    lines.map((line) => ({
      kind: "channel_summary_line",
      scope: scopeKeyOf({
        kind: "channel",
        workspaceId,
        teamId: "T1",
        channelId: "C1",
      }),
      sources: line.sources,
      sourceAt: line.sources.map(() => new Date()),
      lineId: channelSummaryLineIdSchema.parse(randomUUID()),
      text: line.text,
      writtenByAgentId: agentId,
      writtenAt: new Date(),
    }));

  const judge = createM1Judge({
    gate: async () => true,
    release: async () => ready,
    context: {
      assemble: async (_ref, input) => ({
        ...fitContext({ ...input, fragments: fragments() }),
        unreadable: 0,
        summaryVersion: version,
      }),
    },
    executor: {
      run: (async (input: { messages: { content: string }[] }) => {
        runs.push(input.messages[0]?.content ?? "");
        const summary = answers.shift();
        if (summary === undefined) throw new Error("no more answers");
        return {
          outcome: "answered",
          callId: conversationCallIdSchema.parse(randomUUID()),
          value: { summary },
        };
      }) as never,
    },
  });

  const store: Pick<
    M1JudgmentStore,
    "recordBatch" | "writeSummaryLine" | "waiting" | "waited" | "dropCaughtUp"
  > = {
    waiting: async () => {},
    waited: async () => true,
    recordBatch: async () => {
      throw new Error("a catch-up writes no record");
    },
    writeSummaryLine: async (_batch, line) => {
      const write = writes.shift();
      if (write !== undefined) return write;
      lines.push({
        text: line.text,
        sources: line.sources.map(({ inputId, place }) => ({ inputId, place })),
      });
      version += 1;
      return {
        outcome: "written",
        version,
        lineIds: [channelSummaryLineIdSchema.parse(randomUUID())],
        skipped: [],
      };
    },
    dropCaughtUp: async (_batch, posts, dropOptions) => {
      const gone = posts.filter((id) => buffer.delete(id));
      dropped.push(gone);
      if (dropOptions?.unjudged === true) unjudged.push(gone);
      return gone.length;
    },
  };

  const batchJudge = createM1BatchJudge({
    judge,
    store,
    logger: {
      info: (message, fields) => logs.push({ message, fields: { ...fields } }),
      warn: () => {},
    },
  });

  let seq = 0;
  const base = Date.UTC(2026, 11, 8, 0, 0, 0);
  return {
    lines,
    runs,
    dropped,
    unjudged,
    logs,
    buffer,
    /** Holds `count` short posts, oldest first, or the bodies given. */
    post(count: number, body = (n: number) => `ok ${n}`) {
      const posted: Input[] = [];
      for (let i = 0; i < count; i++) {
        seq += 1;
        const input: Input = {
          inputId: conversationInputIdSchema.parse(randomUUID()),
          topicId: randomUUID() as never,
          ts: `1700.${String(seq).padStart(6, "0")}`,
          slackUserId: "U1",
          body: body(seq),
          receivedAt: new Date(base + seq * 1_000),
          editMark: null,
        };
        buffer.set(input.inputId, input);
        posted.push(input);
      }
      return posted;
    },
    /** A catch-up of everything the buffer holds, as one batch. */
    async catchUp() {
      const batch: JudgmentBatch = {
        id: judgmentBatchIdSchema.parse(randomUUID()),
        workspaceId,
        agentId,
        conversationId,
        teamId: "T1",
        channelId: "C1",
        releaseId: "release-1",
        inputs: [...buffer.values()],
      };
      return batchJudge.catchUp(batch);
    },
  };
}

const lastCatchUpLog = (logs: ReturnType<typeof channel>["logs"]) =>
  logs.filter((log) => log.message === "Overheard catch-up").at(-1)?.fields;

describe("a catch-up past the source limit", () => {
  test("300 short posts: it reads the newest 256 into a line and removes only those; the 44 oldest stay for the next catch-up", async () => {
    const ch = channel({ answers: ["people acknowledged the deploy"] });
    const posted = ch.post(300);

    const result = await ch.catchUp();

    expect(ch.lines).toHaveLength(1);
    expect(ch.lines[0]?.sources).toHaveLength(SOURCE_SET_LIMIT);
    expect(ch.dropped.map((ids) => ids.length)).toEqual([SOURCE_SET_LIMIT]);
    const oldest = posted.slice(0, 300 - SOURCE_SET_LIMIT);
    expect(result).toEqual({
      modelCalled: false,
      left: oldest.map((input) => input.inputId),
    });
    expect([...ch.buffer.keys()]).toEqual(oldest.map((input) => input.inputId));
    expect(lastCatchUpLog(ch.logs)).toMatchObject({
      read_count: SOURCE_SET_LIMIT,
      left_count: 300 - SOURCE_SET_LIMIT,
      dropped_count: SOURCE_SET_LIMIT,
      summary: "written",
    });
  });

  test("two in a row: the first line's 256 sources leave no room, so the next catch-up reads without that line, writes its own and removes the rest", async () => {
    const ch = channel({
      answers: ["people acknowledged the deploy", "a few more people agreed"],
    });
    ch.post(300);

    await ch.catchUp();
    expect(ch.lines[0]?.sources.length).toBeGreaterThan(250);
    const second = await ch.catchUp();

    expect(ch.runs).toHaveLength(2);
    expect(ch.runs[0]).not.toContain("[channel summary]");
    // The earlier line went out of the call to make room for the posts.
    expect(ch.runs[1]).not.toContain("[channel summary]");
    expect(ch.lines.map((line) => line.text)).toEqual([
      "people acknowledged the deploy",
      "a few more people agreed",
    ]);
    expect(ch.lines[1]?.sources).toHaveLength(300 - SOURCE_SET_LIMIT);
    expect(second).toEqual({ modelCalled: false, left: [] });
    expect(ch.buffer.size).toBe(0);
  });

  test("a summary line whose sources leave room stays in the call", async () => {
    const ch = channel({
      answers: ["people talked about lunch", "people talked about dinner"],
    });
    ch.post(3);
    await ch.catchUp();
    ch.post(3);
    await ch.catchUp();

    expect(ch.runs[1]).toContain("[channel summary] people talked about lunch");
    expect(ch.lines[1]?.sources).toHaveLength(6);
    expect(ch.buffer.size).toBe(0);
  });
});

describe("a catch-up whose line is not in the summary", () => {
  test("copied: no post is removed; the next catch-up reads them again", async () => {
    const long = (n: number) =>
      `the deploy of service number ${n} finished cleanly after the canary`;
    const ch = channel({
      answers: [long(1), "someone reported a clean deploy"],
    });
    const posted = ch.post(3, long);

    const result = await ch.catchUp();

    expect(ch.lines).toEqual([]);
    expect(ch.dropped).toEqual([]);
    expect(result).toEqual({ modelCalled: false, left: [] });
    expect(ch.buffer.size).toBe(3);
    expect(lastCatchUpLog(ch.logs)).toMatchObject({
      summary: "copied",
      dropped_count: 0,
    });

    await ch.catchUp();
    expect(ch.lines.map((line) => line.text)).toEqual([
      "someone reported a clean deploy",
    ]);
    expect(ch.dropped).toEqual([posted.map((input) => input.inputId)]);
    expect(ch.buffer.size).toBe(0);
  });

  test("invalid: no post is removed", async () => {
    const ch = channel({ answers: ["   "] });
    ch.post(3);

    await ch.catchUp();

    expect(ch.lines).toEqual([]);
    expect(ch.dropped).toEqual([]);
    expect(ch.buffer.size).toBe(3);
    expect(lastCatchUpLog(ch.logs)).toMatchObject({ summary: "invalid" });
  });

  test("lost on every version compare: no post is removed", async () => {
    const ch = channel({
      answers: ["people talked about the release"],
      writes: Array.from({ length: M1_SUMMARY_WRITE_ATTEMPTS }, (_, i) => ({
        outcome: "conflict" as const,
        version: i + 1,
      })),
    });
    ch.post(3);

    await ch.catchUp();

    expect(ch.lines).toEqual([]);
    expect(ch.dropped).toEqual([]);
    expect(ch.buffer.size).toBe(3);
    expect(lastCatchUpLog(ch.logs)).toMatchObject({ summary: "lost" });
  });

  test("channel gone: what it read goes, counted unjudged and logged", async () => {
    const ch = channel({
      answers: ["people talked about the release"],
      writes: [{ outcome: "channel_gone" }],
    });
    const posted = ch.post(3);

    await ch.catchUp();

    expect(ch.lines).toEqual([]);
    expect(ch.unjudged).toEqual([posted.map((input) => input.inputId)]);
    expect(ch.buffer.size).toBe(0);
    expect(lastCatchUpLog(ch.logs)).toMatchObject({
      summary: "channel_gone",
      dropped_count: 3,
    });
  });

  test("the gate closed under the line: nothing is removed", async () => {
    const ch = channel({
      answers: ["people talked about the release"],
      writes: [{ outcome: "gate_closed" }],
    });
    ch.post(3);

    await ch.catchUp();

    expect(ch.dropped).toEqual([]);
    expect(ch.buffer.size).toBe(3);
  });

  test("nothing worth keeping, as the model said: what it read goes with no line, logged apart from a line not written", async () => {
    const ch = channel({ answers: [null] });
    const posted = ch.post(3);

    await ch.catchUp();

    expect(ch.lines).toEqual([]);
    expect(ch.dropped).toEqual([posted.map((input) => input.inputId)]);
    expect(ch.unjudged).toEqual([]);
    expect(ch.buffer.size).toBe(0);
    expect(lastCatchUpLog(ch.logs)).toMatchObject({
      summary: "nothing_to_keep",
      dropped_count: 3,
    });
  });
});
