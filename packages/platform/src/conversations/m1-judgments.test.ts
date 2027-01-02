import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTopicId,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationJudgmentIdSchema,
  conversationTopicIdSchema,
  EGRESS_EXCHANGES_AT_ONCE,
  judgmentBatchIdSchema,
  type TaskProposalId,
  type TaskProposalStartResult,
} from "@werft-ai/contracts";
import {
  type JudgmentBatch,
  type JudgmentBatchStore,
  OVERHEARD_FRESH_MS,
  runJudgmentBatches,
} from "./judgment-batches.ts";
import type {
  M1CatchUp,
  M1Judge,
  M1Judgment,
  M1Record,
  M1Subject,
} from "./m1-judge.ts";
import {
  type ClaimedReplyJudgment,
  createM1BatchJudge,
  createM1JudgmentRunner,
  M1_RUN_BUDGET_MS,
  M1_SUMMARY_WRITE_ATTEMPTS,
  type M1BatchWrite,
  type M1JudgmentStore,
  type M1ReadPost,
  type M1ReplyStart,
  type M1ReplyWrite,
  type M1Spoken,
  type M1Waiting,
  runReplyJudgments,
} from "./m1-judgments.ts";
import type {
  NoOpenQuestion,
  OpenQuestion,
  UnreadAnswerReason,
} from "./open-question.ts";
import type { ChannelSummaryWriteResult } from "./ports/channel-summary-store.ts";

const quietLogger = { warn: () => {}, info: () => {} };

function batchOf(...ts: string[]): JudgmentBatch {
  return {
    id: judgmentBatchIdSchema.parse(randomUUID()),
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    conversationId: conversationIdSchema.parse(randomUUID()),
    teamId: "T1",
    channelId: "C1",
    releaseId: "release-1",
    inputs: ts.map((t) => ({
      inputId: conversationInputIdSchema.parse(randomUUID()),
      topicId: randomUUID() as never,
      ts: t,
      slackUserId: "U1",
      body: `post ${t}`,
      receivedAt: new Date(),
      editMark: null,
    })),
  };
}

function recordOf(
  subject: M1Subject,
  verdict: M1Record["verdict"],
  refs = subject.posts.map((post) => post.ts),
): M1Record {
  return {
    verdict,
    refs,
    sources: { keys: [], overflow: false },
    releaseId: "release-1",
    callKey: `${subject.key}:m1` as never,
    attempts: verdict.outcome === "not_called" ? 0 : 1,
    summary: null,
    target: null,
  };
}

const judgeOf = (
  answer: (
    subject: M1Subject,
    options: Parameters<M1Judge["judge"]>[1],
  ) => Promise<M1Judgment>,
  caughtUp: (subject: M1Subject) => Promise<M1CatchUp> = async () => ({
    outcome: "not_caught_up",
    reason: "no_active_settings",
  }),
): M1Judge & {
  subjects: M1Subject[];
  rejudged: boolean[];
  caughtUpSubjects: M1Subject[];
} => {
  const subjects: M1Subject[] = [];
  const rejudged: boolean[] = [];
  const caughtUpSubjects: M1Subject[] = [];
  return {
    subjects,
    rejudged,
    caughtUpSubjects,
    namingBots: async () => null,
    judge: async (subject, options) => {
      subjects.push(subject);
      rejudged.push(options.rejudge === true);
      return answer(subject, options);
    },
    catchUp: async (subject) => {
      caughtUpSubjects.push(subject);
      return caughtUp(subject);
    },
  };
};

// A judge that waits out a 429 once, given back till 5 s.
const judgeWaitingOnce = () =>
  judgeOf(async (subject, options) => {
    await options?.wait?.start(new Date(5_000));
    await options?.wait?.resume();
    return judgedQuiet(subject);
  });

// A judge whose judgment waited what it judged out, all but the posts `left`.
const judgeWaitingOut = (left = 0) =>
  judgeOf(async (subject) => ({
    record: null,
    left: left === 0 ? [] : subject.posts.slice(-left),
    modelCalled: true,
    waitedOut: true,
  }));

function waitsOf() {
  const waits: unknown[] = [];
  return {
    waits,
    waiting: async (on: M1Waiting, until: Date) => {
      waits.push(["waiting", on, until.getTime()]);
    },
    waited: async (on: M1Waiting) => {
      waits.push(["waited", on]);
      return true;
    },
  };
}

type Recorded = {
  record: M1Record;
  judged: readonly string[];
  read: readonly M1ReadPost[];
  final: boolean;
  readAt?: string;
};

type LineWrite =
  | ChannelSummaryWriteResult
  | { outcome: "gate_closed" }
  | { outcome: "channel_gone" };

/**
 * A batch store whose writes answer `writes` in turn, then "written"; its
 * summary lines answer `lineWrites` alike.
 */
function batchStore(writes: M1BatchWrite[] = [], lineWrites: LineWrite[] = []) {
  const recorded: Recorded[] = [];
  const lines: { text: string; expectedVersion: number }[] = [];
  const order: ("line" | "record")[] = [];
  const dropped: (readonly string[])[] = [];
  const unjudged: (readonly string[])[] = [];
  const kept: (readonly string[])[] = [];
  const store: Pick<
    M1JudgmentStore,
    | "recordBatch"
    | "writeSummaryLine"
    | "answerStarted"
    | "waiting"
    | "waited"
    | "dropCaughtUp"
  > = {
    answerStarted: async () => {},
    waiting: async () => {},
    waited: async () => true,
    dropCaughtUp: async (_batch, posts, options) => {
      dropped.push(posts);
      if (options?.unjudged === true) unjudged.push(posts);
      return posts.length;
    },
    writeSummaryLine: async (_batch, line) => {
      lines.push({ text: line.text, expectedVersion: line.expectedVersion });
      order.push("line");
      return (
        lineWrites.shift() ?? {
          outcome: "written",
          version: line.expectedVersion + 1,
          lineIds: [randomUUID() as never],
          skipped: [],
          deleted: [],
        }
      );
    },
    recordBatch: async (_batch, record, judged, options = {}) => {
      order.push("record");
      kept.push(options.left ?? []);
      recorded.push({
        record,
        judged: judged.map((post) => post.inputId),
        read: judged,
        final: options.final === true,
        ...(options.readAt === undefined ? {} : { readAt: options.readAt }),
      });
      return (
        writes.shift() ?? {
          outcome: "written",
          judgmentId: randomUUID() as never,
        }
      );
    },
  };
  return { recorded, lines, order, dropped, unjudged, kept, store };
}

const judgedQuiet = (subject: M1Subject): M1Judgment => ({
  record: recordOf(subject, {
    outcome: "judged",
    decision: "quiet",
    reason: "human_conversation",
  }),
  left: [],
  modelCalled: true,
});

function loggerOf() {
  const infos: { message: string; fields: unknown }[] = [];
  return {
    infos,
    logger: {
      warn: () => {},
      info: (message: string, fields?: unknown) =>
        infos.push({ message, fields }),
    },
  };
}

describe("createM1BatchJudge", () => {
  test("records the batch and removes the posts it judged, not those left", async () => {
    const batch = batchOf("1.1", "1.2");
    const [first, second] = batch.inputs;
    if (first === undefined || second === undefined) throw new Error("two");
    const judge = judgeOf(async (subject) => ({
      record: recordOf(
        subject,
        { outcome: "judged", decision: "quiet", reason: "human_conversation" },
        ["1.1"],
      ),
      left: subject.posts.slice(1),
      modelCalled: true,
    }));
    const { recorded, store } = batchStore();
    const result = await createM1BatchJudge({ judge, store }).judge(batch);
    expect(judge.subjects[0]?.grade).toBe("buffer_m1");
    expect(judge.subjects[0]?.key).toBe(batch.id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.judged).toEqual([first.inputId]);
    expect(result).toEqual({ modelCalled: true, left: [second.inputId] });
  });

  test("a concurrency-limited batch keeps every post for the next one", async () => {
    const batch = batchOf("1.1", "1.2");
    const judge = judgeOf(async (subject) => ({
      record: recordOf(subject, {
        outcome: "not_called",
        decision: "quiet",
        reason: "concurrency_limited",
      }),
      left: [],
      modelCalled: false,
    }));
    const { recorded, store } = batchStore();
    const result = await createM1BatchJudge({ judge, store }).judge(batch);
    expect(recorded[0]?.record.verdict.reason).toBe("concurrency_limited");
    expect(recorded[0]?.judged).toEqual([]);
    expect(result).toEqual({
      modelCalled: false,
      left: batch.inputs.map((input) => input.inputId),
      deferred: true,
    });
  });

  test("a judgment waiting out a 429 tells the store it waits till its wait's end, and that it is back after", async () => {
    const batch = batchOf("1.1");
    const { store } = batchStore();
    const { waits, waiting, waited } = waitsOf();
    await createM1BatchJudge({
      judge: judgeWaitingOnce(),
      store: { ...store, waiting, waited },
    }).judge(batch);
    expect(waits).toEqual([
      ["waiting", { batch: batch.id }, 5_000],
      ["waited", { batch: batch.id }],
    ]);
  });

  test("a batch's judgment may wait till its newest post is three minutes old, past which no answer to it is worth saying", async () => {
    const batch = batchOf("1.1", "1.2");
    const [older, newest] = batch.inputs;
    if (older === undefined || newest === undefined) throw new Error("two");
    older.receivedAt = new Date("2026-12-07T00:00:00Z");
    newest.receivedAt = new Date("2026-12-07T00:00:40Z");
    const tills: (number | undefined)[] = [];
    await createM1BatchJudge({
      judge: judgeOf(async (subject, options) => {
        tills.push(options?.wait?.till.getTime());
        return judgedQuiet(subject);
      }),
      store: batchStore().store,
    }).judge(batch);
    expect(OVERHEARD_FRESH_MS).toBe(3 * 60_000);
    expect(tills).toEqual([newest.receivedAt.getTime() + OVERHEARD_FRESH_MS]);
  });

  test("a judgment that waited its batch out on the provider's limit records and removes nothing: the posts it judged stay in the batch for a catch-up, those it left go to a later batch, and it is not judged again", async () => {
    const batch = batchOf("1.1", "1.2", "1.3");
    const third = batch.inputs[2];
    if (third === undefined) throw new Error("three");
    const judge = judgeWaitingOut(1);
    const { recorded, dropped, store } = batchStore();
    const result = await createM1BatchJudge({ judge, store }).judge(batch);
    expect(judge.subjects).toHaveLength(1);
    expect(recorded).toEqual([]);
    expect(dropped).toEqual([]);
    expect(result).toEqual({ modelCalled: true, left: [third.inputId] });
  });

  test.each([
    ["failed", "provider_error"],
    ["not_called", "budget_refused"],
    ["not_called", "input_too_large"],
  ] as const)(
    "a judgment with no answer (%s, %s) is recorded and removes no post: they stay in the batch for a catch-up",
    async (outcome, reason) => {
      const batch = batchOf("1.1", "1.2");
      const judge = judgeOf(async (subject) => ({
        record: recordOf(subject, {
          outcome,
          decision: "quiet",
          reason,
        } as M1Record["verdict"]),
        left: [],
        modelCalled: outcome === "failed",
      }));
      const { recorded, store } = batchStore();
      const result = await createM1BatchJudge({ judge, store }).judge(batch);
      expect(judge.subjects).toHaveLength(1);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.record.verdict.reason).toBe(reason);
      expect(recorded[0]?.judged).toEqual([]);
      expect(result).toEqual({ modelCalled: outcome === "failed", left: [] });
    },
  );

  test("a judgment that lost its wait is not judged again: its voided result is final, and only what the context had no room for is left to a later batch", async () => {
    const batch = batchOf("1.1", "1.2");
    const roomless = batch.inputs[1]?.inputId;
    if (roomless === undefined) throw new Error("two");
    const judge = judgeOf(async (subject, options) => {
      await options?.wait?.resume();
      return {
        record: recordOf(
          subject,
          {
            outcome: "judged",
            decision: "quiet",
            reason: "human_conversation",
          },
          ["1.1"],
        ),
        left: subject.posts.slice(1),
        modelCalled: true,
      };
    });
    const { recorded, store } = batchStore([
      {
        outcome: "voided",
        reason: "voided_by_edit",
        remaining: [],
        readAt: new Date(0).toISOString(),
      },
    ]);
    const result = await createM1BatchJudge({
      judge,
      store: { ...store, waited: async () => false },
    }).judge(batch);
    expect(judge.subjects).toHaveLength(1);
    expect(recorded.map((each) => each.final)).toEqual([true]);
    expect(result).toEqual({ modelCalled: true, left: [roomless] });
  });

  test("no record (gate closed) writes nothing", async () => {
    const judge = judgeOf(async () => ({
      record: null,
      left: [],
      modelCalled: false,
    }));
    const { recorded, store } = batchStore();
    await createM1BatchJudge({ judge, store }).judge(batchOf("1.1"));
    expect(recorded).toEqual([]);
  });
});

describe("createM1BatchJudge's catch-up", () => {
  test("reads the batch into one summary line with no judgment and no record, removes the posts the call read, and leaves the rest to a later one", async () => {
    const batch = batchOf("1.1", "1.2", "1.3");
    const [first, second, third] = batch.inputs;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("three");
    }
    const judge = judgeOf(
      async () => {
        throw new Error("no judgment");
      },
      async (subject) => ({
        outcome: "caught_up",
        read: subject.posts.slice(0, 2),
        left: subject.posts.slice(2),
        summary: {
          text: "people talked about the release",
          expectedVersion: 7,
          sources: [],
          messages: subject.posts.map((post) => post.body),
        },
      }),
    );
    const { recorded, lines, dropped, store } = batchStore();
    const result = await createM1BatchJudge({ judge, store }).catchUp(batch);
    expect(judge.subjects).toEqual([]);
    expect(judge.caughtUpSubjects).toHaveLength(1);
    expect(judge.caughtUpSubjects[0]?.posts).toHaveLength(3);
    expect(lines).toEqual([
      { text: "people talked about the release", expectedVersion: 7 },
    ]);
    expect(recorded).toEqual([]);
    expect(dropped).toEqual([[first.inputId, second.inputId]]);
    expect(result).toEqual({ modelCalled: false, left: [third.inputId] });
  });

  test("a catch-up not made, or whose gate closed, removes and records nothing: its posts stay in the batch for the next", async () => {
    for (const outcome of ["not_caught_up", "closed"] as const) {
      const judge = judgeOf(
        async () => {
          throw new Error("no judgment");
        },
        async (): Promise<M1CatchUp> =>
          outcome === "closed"
            ? { outcome }
            : { outcome, reason: "no_active_settings" },
      );
      const { recorded, lines, dropped, store } = batchStore();
      const result = await createM1BatchJudge({ judge, store }).catchUp(
        batchOf("1.1", "1.2"),
      );
      expect(lines).toEqual([]);
      expect(recorded).toEqual([]);
      expect(dropped).toEqual([]);
      expect(result).toEqual({ modelCalled: false, left: [] });
    }
  });
});

describe("the summary line", () => {
  const draftOf = (subject: M1Subject, text: string, expectedVersion = 4) => ({
    text,
    expectedVersion,
    sources: subject.posts.flatMap((post) => post.sources),
    messages: subject.posts.map((post) => post.body),
  });
  const judgedWith = (text: string | null, expectedVersion = 4) =>
    judgeOf(async (subject) => ({
      record: recordOf(subject, {
        outcome: "judged",
        decision: "quiet",
        reason: "human_conversation",
      }),
      left: [],
      modelCalled: true,
      summary: text === null ? null : draftOf(subject, text, expectedVersion),
    }));

  test("is added before the record, on the version the call read", async () => {
    const { recorded, lines, order, store } = batchStore();
    await createM1BatchJudge({
      judge: judgedWith("someone asked where the deploy doc is"),
      store,
    }).judge(batchOf("1.1"));
    expect(order).toEqual(["line", "record"]);
    expect(lines).toEqual([
      { text: "someone asked where the deploy doc is", expectedVersion: 4 },
    ]);
    expect(recorded[0]?.record.summary).toBe("written");
  });

  test("a judgment past three minutes of its post's receipt still adds its line and its record, and makes no unasked turn", async () => {
    const batch = batchOf("1.1");
    const post = batch.inputs[0];
    if (post === undefined) throw new Error("one");
    const spoken: unknown[] = [];
    const { recorded, lines, store } = batchStore();
    await createM1BatchJudge({
      judge: judgeOf(async (subject) => ({
        record: {
          ...recordOf(subject, {
            outcome: "judged",
            decision: "speak",
            reason: "needs_agent",
          }),
          target: "1.1",
        },
        left: [],
        modelCalled: true,
        summary: draftOf(subject, "someone asked where the deploy doc is"),
      })),
      store,
      speaker: { speak: async (each) => void spoken.push(each) },
      clock: () => post.receivedAt.getTime() + OVERHEARD_FRESH_MS + 1,
    }).judge(batch);
    expect(lines).toEqual([
      { text: "someone asked where the deploy doc is", expectedVersion: 4 },
    ]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.record.summary).toBe("written");
    expect(recorded[0]?.judged).toEqual([post.inputId]);
    expect(spoken).toEqual([]);
  });

  test("a lost compare writes again on the version it names, then gives up", async () => {
    const conflict = (version: number) => ({
      outcome: "conflict" as const,
      version,
    });
    const once = batchStore([], [conflict(5)]);
    await createM1BatchJudge({
      judge: judgedWith("a person said the build is broken"),
      store: once.store,
    }).judge(batchOf("1.1"));
    expect(once.lines.map((line) => line.expectedVersion)).toEqual([4, 5]);
    expect(once.recorded[0]?.record.summary).toBe("written");

    const always = batchStore([], [conflict(5), conflict(6), conflict(7)]);
    await createM1BatchJudge({
      judge: judgedWith("a person said the build is broken"),
      store: always.store,
    }).judge(batchOf("1.1"));
    expect(always.lines).toHaveLength(M1_SUMMARY_WRITE_ATTEMPTS);
    expect(always.lines.map((line) => line.expectedVersion)).toEqual([4, 5, 6]);
    expect(always.recorded[0]?.record.summary).toBe("lost");
    // The judgment is recorded and its posts removed all the same.
    expect(always.recorded[0]?.judged).toHaveLength(1);
  });

  test("one that copies a message the call read is not written", async () => {
    const base = batchOf("1.1");
    const body =
      "the deploy to production is blocked until the database migration finishes tonight";
    const batch = {
      ...base,
      inputs: base.inputs.map((input) => ({ ...input, body })),
    };
    const copied = `someone said ${body.slice(10, 60)}`;
    const { recorded, lines, store } = batchStore();
    await createM1BatchJudge({
      judge: judgedWith(copied),
      store,
    }).judge(batch);
    expect(lines).toEqual([]);
    expect(recorded[0]?.record.summary).toBe("copied");
  });

  test("a source marked since it was read, or a closed gate, adds no line", async () => {
    const skipped = batchStore(
      [],
      [
        {
          outcome: "written",
          version: 4,
          lineIds: [],
          skipped: [],
          deleted: [],
        },
      ],
    );
    await createM1BatchJudge({
      judge: judgedWith("someone asked for a review"),
      store: skipped.store,
    }).judge(batchOf("1.1"));
    expect(skipped.recorded[0]?.record.summary).toBe("skipped");

    const closed = batchStore([], [{ outcome: "gate_closed" }]);
    await createM1BatchJudge({
      judge: judgedWith("someone asked for a review"),
      store: closed.store,
    }).judge(batchOf("1.1"));
    expect(closed.recorded[0]?.record.summary).toBeNull();

    // A deleted channel's: the record says why.
    const gone = batchStore([], [{ outcome: "channel_gone" }]);
    await createM1BatchJudge({
      judge: judgedWith("someone asked for a review"),
      store: gone.store,
    }).judge(batchOf("1.1"));
    expect(gone.recorded[0]?.record.summary).toBe("channel_gone");
  });

  test("an empty or too long line, or none, is not written", async () => {
    for (const [text, summary] of [
      [" ", "invalid"],
      ["x".repeat(2001), "invalid"],
      [null, null],
    ] as const) {
      const { recorded, lines, store } = batchStore();
      await createM1BatchJudge({ judge: judgedWith(text), store }).judge(
        batchOf("1.1"),
      );
      expect(lines).toEqual([]);
      expect(recorded[0]?.record.summary).toBe(summary);
    }
  });

  test("a voided result's call and the one again each write their own line", async () => {
    const batch = batchOf("1.1", "1.2");
    const [, two] = batch.inputs;
    if (!two) throw new Error("two");
    const { recorded, lines, order, store } = batchStore([
      {
        outcome: "voided",
        reason: "voided_by_delete",
        remaining: [
          { inputId: two.inputId, ts: "1.2", body: two.body, editMark: null },
        ],
        readAt: "t1",
      },
    ]);
    await createM1BatchJudge({
      judge: judgedWith("someone asked for a review"),
      store,
    }).judge(batch);
    expect(order).toEqual(["line", "record", "line", "record"]);
    expect(lines).toHaveLength(2);
    expect(recorded[1]?.record.summary).toBe("written");
  });
});

describe("a batch's posts that name other agents or bots alone", () => {
  // Judges the rest quiet, telling apart the posts that start with the name.
  const judgeTelling = () => ({
    ...judgeOf(async (subject) => judgedQuiet(subject)),
    namingBots: async (subject: M1Subject) => {
      const posts = subject.posts.filter((post) => post.body.startsWith("<@"));
      return posts.length === 0
        ? null
        : {
            posts,
            record: recordOf(
              { ...subject, posts },
              {
                outcome: "not_called",
                decision: "quiet",
                reason: "addressed_to_other_agent",
              },
            ),
          };
    },
  });
  const named = (batch: JudgmentBatch, at: number) => {
    const input = batch.inputs[at];
    if (input === undefined) throw new Error("no such post");
    input.body = "<@U0NEXT> look";
    return input;
  };

  test("are recorded apart, the rest kept, and the rest judged without them", async () => {
    const batch = batchOf("1.1", "1.2", "1.3");
    const second = named(batch, 1);
    const judge = judgeTelling();
    const { recorded, kept, store } = batchStore();
    const result = await createM1BatchJudge({ judge, store }).judge(batch);
    expect(
      recorded.map(({ record, judged }) => [
        record.verdict.reason,
        record.refs,
        judged.length,
      ]),
    ).toEqual([
      ["addressed_to_other_agent", ["1.2"], 1],
      ["human_conversation", ["1.1", "1.3"], 2],
    ]);
    expect(recorded[0]?.judged).toEqual([second.inputId]);
    expect(kept[0]).toEqual(
      batch.inputs.filter((post) => post !== second).map((p) => p.inputId),
    );
    expect(judge.subjects.map((s) => s.posts.map((p) => p.ts))).toEqual([
      ["1.1", "1.3"],
    ]);
    expect(result).toEqual({ modelCalled: true, left: [] });
  });

  test("being all of it, the judge is not asked", async () => {
    const batch = batchOf("1.1", "1.2");
    named(batch, 0);
    named(batch, 1);
    const judge = judgeTelling();
    const { recorded, store } = batchStore();
    const result = await createM1BatchJudge({ judge, store }).judge(batch);
    expect(judge.subjects).toEqual([]);
    expect(recorded.map(({ record }) => record.refs)).toEqual([["1.1", "1.2"]]);
    expect(result).toEqual({ modelCalled: false, left: [] });
  });

  test.each([
    ["no longer naming them alone is judged with the rest", "anyone?", 1],
    ["still naming them alone is left to them", "<@U0NEXT> look here", 2],
  ])(
    "one edited before its record is written is read again: %s",
    async (_name, body, records) => {
      const batch = batchOf("1.1", "1.2");
      const first = named(batch, 0);
      const judge = judgeTelling();
      const { recorded, store } = batchStore([
        {
          outcome: "voided",
          reason: "voided_by_edit",
          remaining: [
            { inputId: first.inputId, ts: "1.1", body, editMark: "m1" },
          ],
          readAt: "t1",
        },
      ]);
      await createM1BatchJudge({ judge, store }).judge(batch);
      expect(
        recorded.filter(
          ({ record }) => record.verdict.reason === "addressed_to_other_agent",
        ),
      ).toHaveLength(records);
      expect(recorded.at(-1)?.readAt).toBe("t1");
      expect(judge.subjects.map((s) => s.posts.map((p) => p.body))).toEqual([
        records === 1 ? [body, "post 1.2"] : ["post 1.2"],
      ]);
    },
  );
});

describe("createM1BatchJudge when posts change during judgment", () => {
  test("one of three deleted while judged: judged once more on the two left, then no more", async () => {
    const batch = batchOf("1.1", "1.2", "1.3");
    const [one, two, three] = batch.inputs;
    if (!one || !two || !three) throw new Error("three");
    const judge = judgeOf(async (subject) => judgedQuiet(subject));
    const { recorded, store } = batchStore([
      {
        outcome: "voided",
        reason: "voided_by_delete",
        remaining: [two, three].map(({ inputId, ts, body }) => ({
          inputId,
          ts,
          body,
          editMark: null,
        })),
        readAt: "t1",
      },
    ]);
    const { infos, logger } = loggerOf();
    const result = await createM1BatchJudge({ judge, store, logger }).judge(
      batch,
    );
    expect(judge.rejudged).toEqual([false, true]);
    expect(judge.subjects[1]?.posts.map((post) => post.ts)).toEqual([
      "1.2",
      "1.3",
    ]);
    expect(recorded.map((write) => [write.judged.length, write.final])).toEqual(
      [
        [3, false],
        [2, true],
      ],
    );
    expect(result).toEqual({ modelCalled: true, left: [] });
    expect(infos).toEqual([
      {
        message: "M1 judgment voided",
        fields: { call_key: `${batch.id}:m1`, reason: "voided_by_delete" },
      },
    ]);
    expect(JSON.stringify(infos)).not.toContain("post 1.");
  });

  test("every post deleted: no call again", async () => {
    const judge = judgeOf(async (subject) => judgedQuiet(subject));
    const { recorded, store } = batchStore([
      {
        outcome: "voided",
        reason: "voided_by_delete",
        remaining: [],
        readAt: "t1",
      },
    ]);
    await createM1BatchJudge({ judge, store }).judge(batchOf("1.1", "1.2"));
    expect(judge.subjects).toHaveLength(1);
    expect(recorded).toHaveLength(1);
  });

  test("an edit: judged once more on the buffer's new text; edited again, no third call", async () => {
    const batch = batchOf("1.1");
    const [only] = batch.inputs;
    if (!only) throw new Error("one");
    const judge = judgeOf(async (subject) => judgedQuiet(subject));
    const { recorded, store } = batchStore([
      {
        outcome: "voided",
        reason: "voided_by_edit",
        remaining: [
          {
            inputId: only.inputId,
            ts: "1.1",
            body: "new text",
            editMark: "m1",
          },
        ],
        readAt: "t1",
      },
      {
        outcome: "voided",
        reason: "voided_by_edit",
        remaining: [],
        readAt: "t2",
      },
    ]);
    await createM1BatchJudge({ judge, store }).judge(batch);
    expect(judge.subjects.map((subject) => subject.posts[0]?.body)).toEqual([
      "post 1.1",
      "new text",
    ]);
    expect(recorded.map((write) => write.read[0]?.body)).toEqual([
      "post 1.1",
      "new text",
    ]);
    expect(recorded[1]?.final).toBe(true);
    // The judgment again is checked against what it read, when it read it.
    expect(recorded[1]?.read[0]?.editMark).toBe("m1");
    expect(recorded[1]?.readAt).toBe("t1");
  });

  test("voided again: what the context had no room for is not removed with what it judged, but goes to a later batch", async () => {
    const batch = batchOf("1.1", "1.2");
    const [one, two] = batch.inputs;
    if (!one || !two) throw new Error("two");
    // The older post has no room in the call, the first time and again.
    const judge = judgeOf(async (subject) => ({
      ...judgedQuiet(subject),
      left: subject.posts.filter((post) => post.ts === "1.1"),
    }));
    const editedAt = new Date();
    const { store, kept, recorded } = batchStore([
      {
        outcome: "voided",
        reason: "voided_by_edit",
        remaining: [
          {
            inputId: two.inputId,
            ts: "1.2",
            body: "edited",
            editedAt,
            editMark: "m1",
          },
        ],
        readAt: "t1",
      },
      {
        outcome: "voided",
        reason: "voided_by_edit",
        remaining: [],
        readAt: "t2",
      },
    ]);
    const result = await createM1BatchJudge({ judge, store }).judge(batch);
    expect(judge.subjects).toHaveLength(2);
    // Its line is dated by the edit it was made from, which so leaves it.
    expect(judge.subjects[1]?.posts).toMatchObject([
      { ts: "1.2", body: "edited", editedAt },
    ]);
    expect(recorded[1]?.final).toBe(true);
    expect(kept[1]).toEqual([one.inputId]);
    expect(result).toEqual({ modelCalled: true, left: [one.inputId] });
  });

  test("the gate closed at the write: nothing judged again", async () => {
    const judge = judgeOf(async (subject) => judgedQuiet(subject));
    const { store } = batchStore([{ outcome: "closed" }]);
    await createM1BatchJudge({ judge, store }).judge(batchOf("1.1"));
    expect(judge.subjects).toHaveLength(1);
  });
});

describe("runJudgmentBatches with a deferred batch", () => {
  test("finishes it, does not fail it, and goes on judging the other channels without closing it again", async () => {
    const blocked = batchOf("1.1");
    const other = { ...batchOf("2.1"), channelId: "C2" };
    const finished: unknown[] = [];
    const failed: unknown[] = [];
    const asked: unknown[] = [];
    const due = [blocked, other];
    const store: JudgmentBatchStore = {
      closeNext: async (options) => {
        asked.push(options?.skip ?? []);
        const batch = due.shift();
        return batch === undefined ? null : { outcome: "judging", batch };
      },
      finish: async (_id, result) => {
        finished.push(result);
        return "finished";
      },
      fail: async (id) => {
        failed.push(id);
      },
    };
    const judged: string[] = [];
    const run = await runJudgmentBatches({
      store,
      judge: {
        judge: async (batch) => {
          judged.push(batch.channelId);
          return batch === blocked
            ? {
                modelCalled: false,
                left: batch.inputs.map((input) => input.inputId),
                deferred: true,
              }
            : { modelCalled: true, left: [] };
        },
        catchUp: async () => {
          throw new Error("no catch-up");
        },
      },
      logger: quietLogger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(judged).toEqual(["C1", "C2"]);
    const skip = [{ agentId: blocked.agentId, teamId: "T1", channelId: "C1" }];
    expect(asked).toEqual([[], skip, skip]);
    expect(failed).toEqual([]);
    expect(finished).toHaveLength(2);
    expect(run).toEqual({ judged: 2, caughtUp: 0, failed: 0 });
  });
});

describe("runReplyJudgments", () => {
  function replyStore(
    claims: ClaimedReplyJudgment[],
    writes: M1ReplyWrite[] = [],
  ) {
    const finished: {
      id: string;
      record: M1Record | null;
      options?: Parameters<M1JudgmentStore["finishReply"]>[2];
    }[] = [];
    const store: Pick<
      M1JudgmentStore,
      | "claimReplies"
      | "finishReply"
      | "heldWorkClosed"
      | "answerStarted"
      | "keepUnread"
      | "waiting"
      | "waited"
    > = {
      answerStarted: async () => {},
      keepUnread: async () => {},
      waiting: async () => {},
      waited: async () => true,
      claimReplies: async () => claims.splice(0, 1),
      heldWorkClosed: async () => false,
      finishReply: async (id, record, options) => {
        finished.push({ id, record, ...(options ? { options } : {}) });
        return writes.shift() ?? (record === null ? "dropped" : "written");
      },
    };
    return { store, finished };
  }

  function claimOf(): ClaimedReplyJudgment {
    const inputId = conversationInputIdSchema.parse(randomUUID());
    return {
      id: conversationJudgmentIdSchema.parse(randomUUID()),
      freshTill: new Date(Date.now() + 120_000),
      subject: {
        grade: "m1_engaged",
        workspaceId: randomUUID(),
        agentId: randomUUID(),
        conversationId: conversationIdSchema.parse(randomUUID()),
        teamId: "T1",
        channelId: "C1",
        topicId: null,
        key: inputId,
        posts: [
          {
            inputId,
            ts: "1.1",
            body: "thanks all",
            receivedAt: new Date(),
            editMark: null,
            sources: [],
          },
        ],
      },
    };
  }

  test("judges each reply and writes its record", async () => {
    const claim = claimOf();
    const { store, finished } = replyStore([claim]);
    const judge = judgeOf(async (subject) => ({
      record: recordOf(subject, {
        outcome: "judged",
        decision: "quiet",
        reason: "already_handled",
      }),
      left: [],
      modelCalled: true,
    }));
    const run = await runReplyJudgments({
      store,
      judge,
      logger: quietLogger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(judge.subjects).toEqual([claim.subject]);
    expect(finished[0]?.record?.verdict.outcome).toBe("judged");
    expect(run).toEqual({ judged: 1, dropped: 0, voided: 0 });
  });

  test("a judgment waiting out a 429 gives back its thread till its wait's end, and takes it back after", async () => {
    const claim = claimOf();
    const { store } = replyStore([claim]);
    const { waits, waiting, waited } = waitsOf();
    await runReplyJudgments({
      store: { ...store, waiting, waited },
      judge: judgeWaitingOnce(),
      logger: quietLogger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(waits).toEqual([
      ["waiting", { reply: claim.id }, 5_000],
      ["waited", { reply: claim.id }],
    ]);
  });

  test("a judgment that lost its wait ends its thread's pass: its record is final, and the replies claimed after it, taken back by the store, are not judged", async () => {
    const thread = [claimOf(), claimOf()];
    const [first] = thread;
    if (first === undefined) throw new Error("two");
    const { store, finished } = replyStore([]);
    const lines: unknown[] = [];
    const judge = judgeOf(async (subject, options) => {
      await options?.wait?.resume();
      return {
        record: recordOf(subject, {
          outcome: "failed",
          decision: "quiet",
          reason: "provider_error",
        }),
        left: [],
        modelCalled: true,
      };
    });
    const run = await runReplyJudgments({
      store: {
        ...store,
        claimReplies: async () => thread.splice(0),
        waited: async (on) => {
          lines.push(on);
          return false;
        },
      },
      judge,
      logger: quietLogger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(lines).toEqual([{ reply: first.id }]);
    expect(judge.subjects).toEqual([first.subject]);
    expect(finished.map((each) => [each.id, each.options?.final])).toEqual([
      [first.id, true],
    ]);
    expect(run).toEqual({ judged: 1, dropped: 0, voided: 0 });
  });

  test("a reply's judgment may wait till the time the store gives the reply up", async () => {
    const claim = claimOf();
    const tills: (Date | undefined)[] = [];
    await runReplyJudgments({
      store: replyStore([claim]).store,
      judge: judgeOf(async (subject, options) => {
        tills.push(options?.wait?.till);
        return judgedQuiet(subject);
      }),
      logger: quietLogger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(tills).toEqual([claim.freshTill]);
  });

  test("a judgment that waited its reply out on the provider's limit records nothing: the reply is given up with its thread named, not failed, and the replies claimed after it, taken back by the store, are not judged", async () => {
    const thread = [claimOf(), claimOf()];
    const [first] = thread;
    if (first === undefined) throw new Error("two");
    const { store, finished } = replyStore([]);
    const judge = judgeWaitingOut();
    const run = await runReplyJudgments({
      store: { ...store, claimReplies: async () => thread.splice(0) },
      judge,
      logger: quietLogger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(judge.subjects).toEqual([first.subject]);
    expect(finished).toHaveLength(1);
    expect(finished[0]?.record).toBeNull();
    expect(finished[0]?.options?.waitedOut).toEqual(first.subject);
    expect(run).toEqual({ judged: 0, dropped: 1, voided: 0 });
  });

  test("a judge that throws drops the reply and logs no text", async () => {
    const claim = claimOf();
    const { store, finished } = replyStore([claim]);
    const warned: unknown[] = [];
    const run = await runReplyJudgments({
      store,
      judge: judgeOf(async () => {
        throw new Error("boom");
      }),
      logger: { warn: (message, fields) => warned.push({ message, fields }) },
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(finished).toEqual([
      {
        id: claim.id,
        record: null,
        options: { read: { body: "thanks all", editMark: null } },
      },
    ]);
    expect(run).toEqual({ judged: 0, dropped: 1, voided: 0 });
    expect(JSON.stringify(warned)).not.toContain("thanks all");
  });

  test("an engaged reply edited while judged is judged once more on its new text", async () => {
    const claim = claimOf();
    const { store, finished } = replyStore(
      [claim],
      [
        {
          voided: "voided_by_edit",
          rejudge: { body: "new text", editMark: "m1", readAt: "t1" },
        },
        "written",
      ],
    );
    const judge = judgeOf(async (subject) => judgedQuiet(subject));
    const run = await runReplyJudgments({
      store,
      judge,
      logger: quietLogger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(judge.rejudged).toEqual([false, true]);
    expect(judge.subjects[1]?.posts[0]?.body).toBe("new text");
    expect(finished.map((write) => write.options)).toEqual([
      { letGo: true, read: { body: "thanks all", editMark: null } },
      {
        letGo: true,
        read: { body: "new text", editMark: "m1" },
        readAt: "t1",
        final: true,
      },
    ]);
    expect(run).toEqual({ judged: 1, dropped: 0, voided: 0 });
  });

  test("a reply voided with nothing to judge again calls no more and logs its key", async () => {
    const claim = claimOf();
    const { store } = replyStore(
      [claim],
      [{ voided: "voided_by_delete", rejudge: null }],
    );
    const judge = judgeOf(async (subject) => judgedQuiet(subject));
    const { infos, logger } = loggerOf();
    const run = await runReplyJudgments({
      store,
      judge,
      logger,
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(judge.subjects).toHaveLength(1);
    expect(run).toEqual({ judged: 0, dropped: 0, voided: 1 });
    expect(infos).toEqual([
      {
        message: "M1 judgment voided",
        fields: {
          call_key: `${claim.subject.key}:m1`,
          reason: "voided_by_delete",
        },
      },
    ]);
  });

  describe("a reply whose judgment could not be read", () => {
    const unreadClaim = (
      overrides: Partial<ClaimedReplyJudgment> = {},
      reply: { grade?: M1Subject["grade"]; body?: string } = {},
    ): ClaimedReplyJudgment => {
      const claim = claimOf();
      const [post] = claim.subject.posts;
      if (post === undefined) throw new Error("one");
      return {
        ...claim,
        held: true,
        called: true,
        ...overrides,
        subject: {
          ...claim.subject,
          grade: reply.grade ?? "m1_engaged",
          topicId: conversationTopicIdSchema.parse(randomUUID()),
          posts: [{ ...post, body: reply.body ?? "and on Friday?" }],
        },
      };
    };
    const run = async (
      claim: ClaimedReplyJudgment,
      unread = true,
      writes: M1ReplyWrite[] = [],
    ) => {
      const spoken: M1Spoken[] = [];
      const { store, finished } = replyStore([claim], writes);
      await runReplyJudgments({
        store,
        judge: judgeOf(async (subject) => ({
          record: recordOf(subject, {
            outcome: "failed",
            decision: "quiet",
            reason: "malformed",
          }),
          left: [],
          modelCalled: true,
          ...(unread ? { unread: true as const } : {}),
        })),
        speaker: { speak: async (each) => void spoken.push(each) },
        logger: quietLogger,
        deadline: Number.POSITIVE_INFINITY,
      });
      return { spoken, record: finished.at(-1)?.record };
    };

    test.each(["m1_engaged", "m1"] as const)(
      "of a thread the agent was called in (%s) is answered once, and its record says why",
      async (grade) => {
        const { spoken, record } = await run(unreadClaim({}, { grade }));
        expect(spoken.map((each) => each.target.ts)).toEqual(["1.1"]);
        expect(record?.verdict).toEqual({
          outcome: "failed",
          decision: "speak",
          reason: "malformed",
        });
        expect(record?.target).toBe("1.1");
      },
    );

    test.each(["<@U0BOT> Fri?", "<@U0BEA> and <@U0BOT|agent>, Fri?"])(
      "edited to name the agent, alone or with others, is answered (%s)",
      async (body) => {
        const { spoken } = await run(
          unreadClaim({ botUserIds: ["U0BOT"] }, { body }),
        );
        expect(spoken).toHaveLength(1);
      },
    );

    test.each([
      [
        "of a thread no one called the agent in",
        unreadClaim({ called: false }),
      ],
      ["a session's turn took", unreadClaim({ held: false })],
      [
        "naming another person",
        unreadClaim({ botUserIds: ["U0BOT"] }, { body: "<@U0BEA> and you?" }),
      ],
      [
        "naming a group",
        unreadClaim({}, { body: "<!subteam^S0OPS|@ops> look" }),
      ],
      ["of work going on", unreadClaim({}, { grade: "m1_to_task" })],
    ])("%s stays quiet", async (_name, claim) => {
      const { spoken, record } = await run(claim);
      expect(spoken).toEqual([]);
      expect(record?.verdict.decision).toBe("quiet");
      expect(record?.target).toBeNull();
    });

    test("whose next try was stopped stays quiet", async () => {
      const { spoken, record } = await run(unreadClaim(), false);
      expect(spoken).toEqual([]);
      expect(record?.verdict.decision).toBe("quiet");
    });

    test("is not answered when the gate closed at its write (an emergency stop)", async () => {
      const { spoken } = await run(unreadClaim(), true, ["dropped"]);
      expect(spoken).toEqual([]);
    });

    test("edited while judged to name another person stays quiet", async () => {
      const { spoken, record } = await run(unreadClaim(), true, [
        {
          voided: "voided_by_edit",
          rejudge: { body: "<@U0BEA> and you?", editMark: "m1", readAt: "t1" },
        },
        "written",
      ]);
      expect(spoken).toEqual([]);
      expect(record?.verdict.decision).toBe("quiet");
    });
  });

  describe("a reply read as starting its thread's open proposal", () => {
    const proposalId = randomUUID() as TaskProposalId;
    const heldClaim = (): ClaimedReplyJudgment => {
      const claim = claimOf();
      return {
        ...claim,
        held: true,
        replier: "U1",
        subject: {
          ...claim.subject,
          topicId: conversationTopicIdSchema.parse(randomUUID()),
        },
      };
    };
    const spoke = (taskReplyKind?: "start") =>
      judgeOf(async (subject) => ({
        record: {
          ...recordOf(subject, {
            outcome: "judged",
            decision: "speak",
            reason: "needs_agent",
          }),
          target: "1.1",
          ...(taskReplyKind === undefined ? {} : { taskReplyKind, proposalId }),
        },
        left: [],
        modelCalled: true,
      }));
    const run = async (
      claim: ClaimedReplyJudgment,
      judge: ReturnType<typeof spoke>,
      result: TaskProposalStartResult | Error = "started",
    ) => {
      const spoken: M1Spoken[] = [];
      const starts: M1ReplyStart[] = [];
      const recorded: unknown[][] = [];
      const warned: unknown[] = [];
      await runReplyJudgments({
        store: replyStore([claim]).store,
        judge,
        speaker: { speak: async (each) => void spoken.push(each) },
        proposals: {
          start: async (reply) => {
            starts.push(reply);
            if (result instanceof Error) throw result;
            return result;
          },
          recordStart: async (...args) => void recorded.push(args),
        },
        logger: { warn: (message, fields) => warned.push({ message, fields }) },
        deadline: Number.POSITIVE_INFINITY,
      });
      return { spoken, starts, recorded, warned };
    };

    test("starts it as its replier, with the reply's text, records what came of it, and makes no turn", async () => {
      const claim = heldClaim();
      const { spoken, starts, recorded } = await run(
        claim,
        spoke("start"),
        "already_started",
      );
      expect(spoken).toEqual([]);
      expect(starts).toEqual([
        {
          judgmentId: claim.id,
          proposalId,
          workspaceId: claim.subject.workspaceId,
          agentId: claim.subject.agentId,
          teamId: "T1",
          channelId: "C1",
          topicId: claim.subject.topicId as ConversationTopicId,
          slackUserId: "U1",
          reply: { ts: "1.1", body: "thanks all" },
        },
      ]);
      expect(recorded).toEqual([[claim.id, "already_started"]]);
    });

    test("any other speak of the thread is a turn, and starts nothing", async () => {
      const { spoken, starts } = await run(heldClaim(), spoke());
      expect(spoken).toHaveLength(1);
      expect(starts).toEqual([]);
    });

    test("one with no replier, or not held, starts nothing and makes no turn", async () => {
      const { replier: _, ...unnamed } = heldClaim();
      for (const claim of [unnamed, { ...heldClaim(), held: false }]) {
        const { spoken, starts, warned } = await run(claim, spoke("start"));
        expect(spoken).toEqual([]);
        expect(starts).toEqual([]);
        expect(warned).toHaveLength(1);
      }
    });

    test("a start that throws is logged without the reply's text, and records nothing", async () => {
      const { recorded, warned } = await run(
        heldClaim(),
        spoke("start"),
        new Error("boom"),
      );
      expect(recorded).toEqual([]);
      expect(warned).toHaveLength(1);
      expect(JSON.stringify(warned)).not.toContain("thanks all");
    });
  });

  describe("a reply whose writer the agent asked back", () => {
    /** The judge's word on it: an answer, or not, once it has read the question. */
    const run = async (
      isAnswer: boolean,
      options: {
        openTo?: () => Promise<OpenQuestion | NoOpenQuestion>;
        answered?: () => Promise<void>;
        writes?: M1ReplyWrite[];
        held?: false;
        notRead?: UnreadAnswerReason;
      } = {},
    ) => {
      const plain = claimOf();
      const claim = {
        ...plain,
        held: options.held ?? true,
        replier: "U1",
        subject: {
          ...plain.subject,
          topicId: conversationTopicIdSchema.parse(randomUUID()),
        },
      };
      const did: string[] = [];
      const warned: unknown[] = [];
      const told: unknown[] = [];
      const asked: ClaimedReplyJudgment[] = [];
      const { store } = replyStore([claim], options.writes);
      await runReplyJudgments({
        store: {
          ...store,
          answerStarted: async () => void did.push("started"),
        },
        judge: judgeOf(async (subject, given) => {
          const question = (await given?.questionTo?.()) ?? null;
          if (options.notRead !== undefined && question !== null) {
            return {
              record: recordOf(subject, {
                outcome: "not_called",
                decision: "quiet",
                reason: "budget_refused",
              }),
              left: [],
              modelCalled: false,
              notRead: { question, why: options.notRead },
            };
          }
          return {
            record: {
              ...recordOf(subject, {
                outcome: "judged",
                decision: "speak",
                reason: "needs_agent",
              }),
              target: "1.1",
              ...(isAnswer && question !== null ? { answers: question } : {}),
            },
            left: [],
            modelCalled: true,
            saidKind: isAnswer ? "answer" : "other",
          };
        }),
        speaker: { speak: async () => void did.push("own turn") },
        questions: {
          openTo: async (reply) => {
            asked.push(reply);
            return options.openTo === undefined
              ? {
                  text: "Which?",
                  answered:
                    options.answered ??
                    (async () => void did.push("their call")),
                  notRead: async (why) => void did.push(`told ${why}`),
                }
              : options.openTo();
          },
        },
        logger: {
          warn: (message, fields) => warned.push({ message, fields }),
          info: (_message, fields) => told.push(fields),
        },
        deadline: Number.POSITIVE_INFINITY,
      });
      return { claim, did, warned, asked, told };
    };

    test("why no question was open, and what the model said it is, are logged in set words", async () => {
      const word = async (...asked: Parameters<typeof run>) => {
        const { claim, told } = await run(...asked);
        return told.map((fields) => {
          expect(fields).toMatchObject({ judgment_id: claim.id });
          const { judgment_id: _, ...rest } = fields as Record<string, unknown>;
          return rest;
        });
      };
      expect(await word(true)).toEqual([{ question: "open", kind: "answer" }]);
      expect(await word(false)).toEqual([{ question: "open", kind: "other" }]);
      expect(await word(false, { openTo: async () => "no_bot_token" })).toEqual(
        [{ question: "no_bot_token", kind: "other" }],
      );
      const failing = async () => {
        throw new Error("boom");
      };
      expect(await word(false, { openTo: failing })).toEqual([
        { question: "not_read", kind: "other" },
      ]);
      // Not looked for, so nothing is said of it.
      expect(await word(false, { held: false })).toEqual([]);
    });

    test("one that answers is its writer's call of the agent, and no turn of the agent's own", async () => {
      const { claim, did, asked } = await run(true);
      expect(asked).toEqual([claim]);
      expect(did).toEqual(["their call", "started"]);
    });

    test("one that does not is answered as any other", async () => {
      expect((await run(false)).did).toEqual(["own turn", "started"]);
    });

    test("with nothing asked, or what was asked not read, it is answered as any other", async () => {
      const none = await run(true, {
        openTo: async () => "last_post_asks_nothing",
      });
      expect(none.did).toEqual(["own turn", "started"]);
      const unread = await run(true, {
        openTo: async () => {
          throw new Error("boom");
        },
      });
      expect(unread.did).toEqual(["own turn", "started"]);
      expect(unread.warned).toHaveLength(1);
    });

    test("one not handed on is left due for a later pass, with no turn in its place", async () => {
      const { did, warned } = await run(true, {
        answered: async () => {
          throw new Error("boom");
        },
      });
      expect(did).toEqual([]);
      expect(warned).toHaveLength(1);
      expect(JSON.stringify(warned)).not.toContain("thanks all");
    });

    test("one no judgment was made of tells its writer why, once it is written so, and is no turn", async () => {
      expect((await run(true, { notRead: "budget" })).did).toEqual([
        "told budget",
      ]);
      expect(
        (await run(true, { notRead: "budget", writes: ["dropped"] })).did,
      ).toEqual([]);
    });

    test("one whose gate closed at its write calls nothing", async () => {
      expect((await run(true, { writes: ["dropped"] })).did).toEqual([]);
    });
  });
});

describe("createM1JudgmentRunner", () => {
  type Place = { agentId: string; teamId: string; channelId: string };
  const agentId = randomUUID();
  const placeKey = (place: Place) =>
    `${place.agentId}:${place.teamId}:${place.channelId}`;
  const skipped = (place: Place, skip: readonly Place[] = []) =>
    skip.some((each) => placeKey(each) === placeKey(place));

  function replyIn(channelId: string, ts = "1.1"): ClaimedReplyJudgment {
    const inputId = conversationInputIdSchema.parse(randomUUID());
    return {
      id: conversationJudgmentIdSchema.parse(randomUUID()),
      freshTill: new Date("2026-12-07T00:02:00Z"),
      subject: {
        grade: "m1_engaged",
        workspaceId: randomUUID(),
        agentId,
        conversationId: conversationIdSchema.parse(randomUUID()),
        teamId: "T1",
        channelId,
        topicId: null,
        key: inputId,
        posts: [
          {
            inputId,
            ts,
            body: `reply ${ts}`,
            receivedAt: new Date(),
            editMark: null,
            sources: [],
          },
        ],
      },
    };
  }

  const batchIn = (channelId: string): JudgmentBatch => ({
    ...batchOf("9.1"),
    agentId,
    channelId,
  });

  /**
   * Stores over waiting replies (each entry one thread's replies, claimed
   * together) and due batches, honoring `skip` as the PostgreSQL ones do.
   */
  function storesOf(threads: ClaimedReplyJudgment[][], due: JudgmentBatch[]) {
    const asked: ("reply" | "batch")[] = [];
    const claimReplies = async (options?: { skip?: readonly Place[] }) => {
      asked.push("reply");
      const at = threads.findIndex(
        ([head]) => head !== undefined && !skipped(head.subject, options?.skip),
      );
      return at === -1 ? [] : (threads.splice(at, 1)[0] ?? []);
    };
    const store = {
      gateOpen: async () => true,
      writeSummaryLine: async () => ({ outcome: "gate_closed" }),
      recordBatch: async () => ({
        outcome: "written",
        judgmentId: randomUUID(),
      }),
      claimReplies,
      heldWorkClosed: async () => false,
      resumeAnswers: async () => ({}),
      answerStarted: async () => {},
      finishReply: async () => "written",
    } as unknown as M1JudgmentStore;
    const batches: JudgmentBatchStore = {
      closeNext: async (options) => {
        asked.push("batch");
        const at = due.findIndex((batch) => !skipped(batch, options?.skip));
        const batch = at === -1 ? undefined : due.splice(at, 1)[0];
        return batch === undefined ? null : { outcome: "judging", batch };
      },
      finish: async () => "finished",
      fail: async () => {},
    };
    return { store, batches, asked };
  }

  test("a reply waiting behind batches that take the whole 30 seconds is judged in the same pass, first", async () => {
    let now = 0;
    const { store, batches } = storesOf(
      [[replyIn("C9")]],
      ["C1", "C2", "C3", "C4", "C5"].map(batchIn),
    );
    const judge = judgeOf(async (subject) => {
      if (subject.grade === "buffer_m1") now += 10_000;
      return judgedQuiet(subject);
    });
    const runner = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => now,
    });
    const { replies } = await runner.runOnce();
    expect(replies).toEqual({ judged: 1, dropped: 0, voided: 0 });
    expect(judge.subjects[0]?.grade).toBe("m1_engaged");
    expect(now).toBeGreaterThanOrEqual(M1_RUN_BUDGET_MS);
  });

  test("a catch-up batch is caught up, not judged, and counted apart; each close is given the installation's disk bytes", async () => {
    const { store, batches } = storesOf([], []);
    const batch = batchIn("C1");
    const disks: (number | undefined)[] = [];
    let given = false;
    const judge = judgeOf(
      async () => {
        throw new Error("no judgment");
      },
      async (subject) => ({
        outcome: "caught_up",
        read: [...subject.posts],
        left: [],
        summary: null,
      }),
    );
    const runner = createM1JudgmentRunner({
      batches: {
        ...batches,
        closeNext: async (options) => {
          disks.push(options?.diskBytes);
          if (given) return null;
          given = true;
          return { outcome: "catch_up", batch };
        },
      },
      store: { ...store, dropCaughtUp: async () => 0 },
      judge,
      logger: quietLogger,
      diskBytes: 5 * 1024 * 1024,
    });
    const { batches: run } = await runner.runOnce();
    expect(run).toEqual({ judged: 0, caughtUp: 1, failed: 0 });
    expect(judge.caughtUpSubjects).toHaveLength(1);
    expect(judge.subjects).toEqual([]);
    expect(disks.length).toBeGreaterThan(1);
    expect([...new Set(disks)]).toEqual([5 * 1024 * 1024]);
  });

  test("a pass with nothing due looks once, and one place looks while others judge", async () => {
    const threads: ClaimedReplyJudgment[][] = [];
    const { store, batches, asked } = storesOf(threads, []);
    const { judge, settle, releaseAll } = heldJudge();
    const runner = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => 0,
      recheckMs: 500,
    });
    await runner.runOnce();
    expect(asked).toEqual(["reply", "batch"]);

    asked.length = 0;
    threads.push([replyIn("C1")], [replyIn("C2")], [replyIn("C3")]);
    const pass = runner.runOnce();
    await settle();
    expect(judge.subjects).toHaveLength(3);
    // The three that were due, and the look that found no fourth.
    expect(asked).toEqual(["reply", "reply", "reply", "reply", "batch"]);
    await releaseAll();
    await pass;
  });

  test("a place that could not look goes on looking while another judges", async () => {
    const threads = [[replyIn("C1")]];
    const { store, batches } = storesOf(threads, []);
    const { judge, settle, releaseAll } = heldJudge();
    const { claimReplies } = store;
    let looks = 0;
    const runner = createM1JudgmentRunner({
      batches,
      store: {
        ...store,
        claimReplies: async (options) => {
          looks += 1;
          if (looks === 2) throw new Error("connection lost");
          return claimReplies(options);
        },
      },
      judge,
      logger: quietLogger,
      clock: () => 0,
      recheckMs: 1,
    });
    const failed = runner.runOnce().catch((error: unknown) => String(error));
    await settle();
    threads.push([replyIn("C2")]);
    await settle();
    expect(judge.subjects.map((subject) => subject.channelId)).toEqual([
      "C1",
      "C2",
    ]);
    await releaseAll();
    expect(await failed).toContain("connection lost");
  });

  /** Channels C1, C2, … for `count` threads of one reply each. */
  const threadsIn = (count: number) =>
    Array.from({ length: count }, (_, at) => [replyIn(`C${at + 1}`)]);

  test("judges as many at once as the egress proxy runs exchanges for one client, the next once a place frees", async () => {
    const { store, batches } = storesOf(
      threadsIn(EGRESS_EXCHANGES_AT_ONCE + 2),
      [],
    );
    let running = 0;
    let most = 0;
    const releases: (() => void)[] = [];
    const judge = judgeOf(async (subject) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running -= 1;
      return judgedQuiet(subject);
    });
    const pass = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => 0,
    }).runOnce();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    await settle();
    expect(judge.subjects).toHaveLength(EGRESS_EXCHANGES_AT_ONCE);
    expect(running).toBe(EGRESS_EXCHANGES_AT_ONCE);
    releases.shift()?.();
    await settle();
    expect(judge.subjects).toHaveLength(EGRESS_EXCHANGES_AT_ONCE + 1);
    expect(running).toBe(EGRESS_EXCHANGES_AT_ONCE);
    while (releases.length > 0) {
      releases.shift()?.();
      await settle();
    }
    const { replies } = await pass;
    expect(replies.judged).toBe(EGRESS_EXCHANGES_AT_ONCE + 2);
    expect(most).toBe(EGRESS_EXCHANGES_AT_ONCE);
  });

  /** A judge that holds each call until released, counting those running. */
  function heldJudge() {
    const state = { running: 0, most: 0 };
    const releases: (() => void)[] = [];
    const judge = judgeOf(async (subject) => {
      state.running += 1;
      state.most = Math.max(state.most, state.running);
      await new Promise<void>((resolve) => releases.push(resolve));
      state.running -= 1;
      return judgedQuiet(subject);
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    const releaseAll = async () => {
      while (releases.length > 0) {
        releases.shift()?.();
        await settle();
      }
    };
    return { judge, state, releases, settle, releaseAll };
  }

  test("while a batch waits, threads take all places but one and the last judges the batch", async () => {
    const { store, batches } = storesOf(
      threadsIn(EGRESS_EXCHANGES_AT_ONCE + 1),
      [batchIn("C0")],
    );
    const { judge, state, settle, releaseAll } = heldJudge();
    const pass = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => 0,
    }).runOnce();
    await settle();
    expect(judge.subjects.map((subject): string => subject.grade)).toEqual([
      ...Array.from(
        { length: EGRESS_EXCHANGES_AT_ONCE - 1 },
        () => "m1_engaged",
      ),
      "buffer_m1",
    ]);
    expect(state.running).toBe(EGRESS_EXCHANGES_AT_ONCE);
    await releaseAll();
    const { batches: batchRun, replies } = await pass;
    expect(replies.judged).toBe(EGRESS_EXCHANGES_AT_ONCE + 1);
    expect(batchRun.judged).toBe(1);
    expect(state.most).toBe(EGRESS_EXCHANGES_AT_ONCE);
  });

  test("with no batch waiting, threads take every place; a batch due meanwhile takes the next place that frees", async () => {
    const due: JudgmentBatch[] = [];
    const { store, batches } = storesOf(
      threadsIn(EGRESS_EXCHANGES_AT_ONCE + 1),
      due,
    );
    const { judge, state, releases, settle, releaseAll } = heldJudge();
    const pass = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => 0,
    }).runOnce();
    await settle();
    expect(judge.subjects.map((subject) => subject.channelId)).toEqual(
      threadsIn(EGRESS_EXCHANGES_AT_ONCE).map((_, at) => `C${at + 1}`),
    );
    expect(state.running).toBe(EGRESS_EXCHANGES_AT_ONCE);
    due.push(batchIn("C0"));
    releases.shift()?.();
    await settle();
    expect(
      judge.subjects
        .slice(EGRESS_EXCHANGES_AT_ONCE)
        .map((subject) => [subject.grade, subject.channelId]),
    ).toEqual([["buffer_m1", "C0"]]);
    await releaseAll();
    const { batches: batchRun, replies } = await pass;
    expect(replies.judged).toBe(EGRESS_EXCHANGES_AT_ONCE + 1);
    expect(batchRun.judged).toBe(1);
  });

  test("a judgment that throws gives its channel back: the channel's next reply is judged in the same pass", async () => {
    let now = 0;
    const failing = replyIn("C1", "1.1");
    const next = replyIn("C1", "2.1");
    const { store, batches } = storesOf([[failing], [next]], []);
    store.finishReply = async (id) => {
      if (id === failing.id) throw new Error("connection lost");
      return "written";
    };
    const judge = judgeOf(async (subject) => judgedQuiet(subject));
    const pass = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => {
        now += 100;
        return now;
      },
      recheckMs: 1,
    }).runOnce();
    await expect(pass).rejects.toThrow("connection lost");
    expect(judge.subjects.map((subject) => subject.posts[0]?.ts)).toEqual([
      "1.1",
      "2.1",
    ]);
    expect(now).toBeLessThan(M1_RUN_BUDGET_MS);
  });

  test("never judges two of one channel at once: its M1 call has one place", async () => {
    const { store, batches } = storesOf(
      [[replyIn("C1", "1.1")], [replyIn("C1", "2.1")]],
      [batchIn("C1")],
    );
    const running = new Map<string, number>();
    let most = 0;
    const judge = judgeOf(async (subject) => {
      const now = (running.get(subject.channelId) ?? 0) + 1;
      running.set(subject.channelId, now);
      most = Math.max(most, now);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running.set(subject.channelId, now - 1);
      return judgedQuiet(subject);
    });
    const { batches: batchRun, replies } = await createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => 0,
    }).runOnce();
    expect(most).toBe(1);
    expect(replies.judged).toBe(2);
    expect(batchRun.judged).toBe(1);
  });

  test("a notice has the runner look at once, with no pass on and by an idle place of one that is; one notice brings every thread waiting then", async () => {
    const threads: ClaimedReplyJudgment[][] = [];
    const { store, batches } = storesOf(threads, []);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const judge = judgeOf(async (subject) => {
      if (subject.channelId === "C1") await held;
      return judgedQuiet(subject);
    });
    let notice = Promise.withResolvers<void>();
    const runner = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      recheckMs: 500,
      wakeup: {
        wait: (signal) => {
          notice = Promise.withResolvers<void>();
          signal.addEventListener("abort", () => notice.resolve());
          return notice.promise;
        },
      },
    }).start(60_000);
    const judgedIn = () => judge.subjects.map((subject) => subject.channelId);

    threads.push([replyIn("C1")]);
    notice.resolve();
    await Bun.sleep(20);
    expect(judgedIn()).toEqual(["C1"]);

    threads.push([replyIn("C2")], [replyIn("C3")]);
    notice.resolve();
    await Bun.sleep(20);
    expect(judgedIn()).toEqual(["C1", "C2", "C3"]);
    release();
    await runner.stop();
  });

  test("a reply that comes while one place judges is taken by an idle place at its next look, not after that judgment", async () => {
    const threads: ClaimedReplyJudgment[][] = [];
    const { store, batches } = storesOf(threads, [batchIn("C1")]);
    let release = () => {};
    const judge = judgeOf(async (subject) => {
      if (subject.grade === "buffer_m1") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return judgedQuiet(subject);
    });
    const pass = createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => 0,
      recheckMs: 10,
    }).runOnce();
    const settle = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    await settle(5);
    threads.push([replyIn("C9")]);
    await settle(60);
    expect(judge.subjects.map((subject) => subject.grade)).toEqual([
      "buffer_m1",
      "m1_engaged",
    ]);
    release();
    const { batches: batchRun, replies } = await pass;
    expect(batchRun.judged).toBe(1);
    expect(replies.judged).toBe(1);
  });

  test("a thread's replies claimed together are judged in order by one, all of them past the deadline", async () => {
    let now = 0;
    const thread = [replyIn("C1", "1.1"), replyIn("C1", "1.2")];
    const { store, batches } = storesOf([thread], []);
    const judge = judgeOf(async (subject) => {
      now += M1_RUN_BUDGET_MS;
      return judgedQuiet(subject);
    });
    const { replies } = await createM1JudgmentRunner({
      batches,
      store,
      judge,
      logger: quietLogger,
      clock: () => now,
    }).runOnce();
    expect(judge.subjects.map((subject) => subject.posts[0]?.ts)).toEqual([
      "1.1",
      "1.2",
    ]);
    expect(replies.judged).toBe(2);
  });

  describe("a judgment that begins a wait on the provider's limit", () => {
    const settle = (ms = 5) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    /** What a pass a waiting judgment held on to is seen as, half a second on. */
    const held = () => settle(500).then(() => "held by the wait" as const);
    const none = { judged: 0, caughtUp: 0, failed: 0 };
    const noReply = { judged: 0, dropped: 0, voided: 0 };

    /**
     * A judge whose first judgment in `channelId` gives back what it holds
     * and waits till `end` is called; every other is judged at once.
     */
    function judgeWaitingIn(channelId: string) {
      let end = () => {};
      const over = new Promise<void>((resolve) => {
        end = resolve;
      });
      let waits = 1;
      const judge = judgeOf(async (subject, options) => {
        if (subject.channelId === channelId && waits > 0) {
          waits -= 1;
          await options.wait.start(new Date(10_000));
          await over;
          await options.wait.resume();
        }
        return judgedQuiet(subject);
      });
      return { judge, end };
    }

    const waitingStore = (store: M1JudgmentStore): M1JudgmentStore => ({
      ...store,
      waiting: async () => {},
      waited: async () => true,
    });

    test("the pass whose batch began a wait takes the next channel's batch and ends without it; the next pass passes its channel by, and the batch is judged once its wait is over, counted in the pass after", async () => {
      const due = [batchIn("C1"), batchIn("C2")];
      const { store, batches } = storesOf([], due);
      const { judge, end } = judgeWaitingIn("C1");
      const runner = createM1JudgmentRunner({
        batches,
        store: waitingStore(store),
        judge,
        logger: quietLogger,
        clock: () => 0,
        recheckMs: 1,
      });

      const first = await Promise.race([runner.runOnce(), held()]);
      due.push(batchIn("C1"), batchIn("C3"));
      const second = await Promise.race([runner.runOnce(), held()]);
      const taken = judge.subjects.map((subject) => subject.channelId);
      end();
      await settle();
      const third = await runner.runOnce();

      expect(first).toEqual({
        batches: { ...none, judged: 1 },
        replies: noReply,
      });
      expect(second).toEqual({
        batches: { ...none, judged: 1 },
        replies: noReply,
      });
      expect(taken).toEqual(["C1", "C2", "C3"]);
      // The batch that waited, and its channel's next one.
      expect(third.batches).toEqual({ ...none, judged: 2 });
      expect(judge.subjects.map((subject) => subject.channelId)).toEqual([
        "C1",
        "C2",
        "C3",
        "C1",
      ]);
    });

    test("a thread whose first reply's judgment began a wait leaves the pass with its later reply unjudged: the place judges another channel's thread and passes by another thread of its channel, which a pass takes once the wait is over and the thread's replies are judged in order", async () => {
      const thread = [replyIn("C1", "1.1"), replyIn("C1", "1.2")];
      const { store, batches } = storesOf(
        [thread, [replyIn("C2", "2.1")], [replyIn("C1", "3.1")]],
        [],
      );
      const { judge, end } = judgeWaitingIn("C1");
      const runner = createM1JudgmentRunner({
        batches,
        store: waitingStore(store),
        judge,
        logger: quietLogger,
        clock: () => 0,
        recheckMs: 1,
      });
      const judgedTs = () =>
        judge.subjects.map((subject) => subject.posts[0]?.ts);

      const first = await Promise.race([runner.runOnce(), held()]);
      const before = judgedTs();
      end();
      await settle();
      const second = await runner.runOnce();

      expect(first).toEqual({
        batches: none,
        replies: { ...noReply, judged: 1 },
      });
      expect(before).toEqual(["1.1", "2.1"]);
      expect(judgedTs()).toEqual(["1.1", "2.1", "1.2", "3.1"]);
      expect(second.replies).toEqual({ ...noReply, judged: 3 });
    });

    test("a judgment that fails after it left its pass is logged and thrown at no pass, and its channel is taken again", async () => {
      const due = [batchIn("C1")];
      const { store, batches } = storesOf([], due);
      const { judge, end } = judgeWaitingIn("C1");
      const warned: string[] = [];
      let failing = true;
      const runner = createM1JudgmentRunner({
        batches: {
          ...batches,
          finish: async () => {
            if (!failing) return "finished";
            failing = false;
            throw new Error("connection lost");
          },
        },
        store: waitingStore(store),
        judge,
        logger: { info: () => {}, warn: (message) => warned.push(message) },
        clock: () => 0,
        recheckMs: 1,
      });

      const first = await Promise.race([runner.runOnce(), held()]);
      end();
      await settle();
      due.push(batchIn("C1"));
      const next = await runner.runOnce();

      expect(first).toEqual({ batches: none, replies: noReply });
      expect(warned).toEqual(["M1 judgment failed after its wait"]);
      expect(next.batches).toEqual({ ...none, judged: 1 });
    });

    test("a stop waits for a judgment in the waiting line, as for one in a pass", async () => {
      const { store, batches } = storesOf([], [batchIn("C1")]);
      const { judge, end } = judgeWaitingIn("C1");
      let finished = 0;
      const polling = createM1JudgmentRunner({
        batches: {
          ...batches,
          finish: async () => {
            finished += 1;
            return "finished";
          },
        },
        store: waitingStore(store),
        judge,
        logger: quietLogger,
      }).start(1);
      while (judge.subjects.length === 0) await settle(1);
      // Passes go on meanwhile, with nothing to take.
      await settle(20);

      let stopped = false;
      const stopping = polling.stop().then(() => {
        stopped = true;
      });
      await settle(20);
      const before = [stopped, finished];
      end();
      await stopping;

      expect(before).toEqual([false, 0]);
      expect(finished).toBe(1);
    });
  });
});
