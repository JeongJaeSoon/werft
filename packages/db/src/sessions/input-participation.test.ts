import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AcceptSessionInput,
  AppendMessageInput,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  FIRST_TS,
  SECOND_TS,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackMessageAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";
import type {
  InputFrom,
  SessionInputParticipation,
  StartFrom,
  TurnSources,
} from "./input-participation.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

// The acceptance of a session's input and the part a surface has in it: what
// the acceptance does with no surface taking part, where it calls a part, and
// what it does with a part's answer. The part here is a stand-in that records
// its calls; Slack's own is tried in input-admission-order.test.ts.

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

type Stage = SlackAcceptanceStage;

/** The stage's caller starting a session from no surface. */
function plainStart(
  s: Stage,
  more: Partial<AcceptSessionInput> = {},
): AcceptSessionInput {
  const { slackMessage: _m, slackInput: _i, ...plain } = slackStart(s);
  return { ...plain, channel: "web", ...more };
}

function plainReply(
  s: Stage,
  sessionId: string,
  more: Partial<AppendMessageInput> = {},
): AppendMessageInput {
  const {
    slackMessage: _m,
    slackInput: _i,
    ...plain
  } = slackReply(s, sessionId);
  return { ...plain, idempotencyKey: randomUUID(), channel: "web", ...more };
}

async function written() {
  const [row] = rowsOf<Record<string, number>>(
    await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM sessions) AS sessions,
        (SELECT count(*)::int FROM turns) AS turns,
        (SELECT count(*)::int FROM receipts) AS receipts,
        (SELECT count(*)::int FROM idempotency_keys) AS keys,
        (SELECT count(*)::int FROM queue_messages) AS queued`),
  );
  return row;
}

const sourcesOf = async (sessionId: string) =>
  rowsOf<{ sources: unknown }>(
    await db.execute(sql`
      SELECT sources FROM turns WHERE session_id = ${sessionId}::uuid
      ORDER BY sequence`),
  ).map((turn) => turn.sources);

describe("the acceptance with no surface taking part", () => {
  const alone = () => createPostgresSessionUnitOfWork(db);
  const NEEDS = "needs that surface's part in the acceptance";

  test("accepts an input that names no surface, and its turns carry no source", async () => {
    const s = await slackAcceptanceStage(db);
    const made = await alone().acceptInputAtomic(plainStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    const more = await alone().appendInputAtomic(plainReply(s, sessionId));
    expect(more.outcome).toBe("accepted");
    expect(await sourcesOf(sessionId)).toEqual([null, null]);
  });

  test("does not accept a new session that brings anything from a surface, and writes nothing", async () => {
    const s = await slackAcceptanceStage(db);
    const before = await written();
    for (const brought of [
      { slackMessage: slackMessageAt(FIRST_TS) },
      { slackInput: { topicId: s.topicId, engagement: "mention" } },
      { task: slackTask() },
    ] satisfies Partial<AcceptSessionInput>[]) {
      await expect(
        alone().acceptInputAtomic(plainStart(s, brought)),
      ).rejects.toThrow(NEEDS);
      expect(await written()).toEqual(before);
    }
  });

  test("does not accept an input to a session that brings anything from a surface, and writes nothing", async () => {
    const s = await slackAcceptanceStage(db);
    const made = await alone().acceptInputAtomic(plainStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    const before = await written();
    for (const brought of [
      { slackMessage: slackMessageAt(FIRST_TS) },
      { slackInput: { topicId: s.topicId, engagement: "mention" } },
      { carriedSources: { direct: [slackPlaceAt(FIRST_TS)], inherited: [] } },
      { conversationTurnId: randomUUID() },
    ] satisfies Partial<AppendMessageInput>[]) {
      await expect(
        alone().appendInputAtomic(plainReply(s, sessionId, brought)),
      ).rejects.toThrow(NEEDS);
      expect(await written()).toEqual(before);
    }
  });
});

describe("the acceptance and the part a surface has in it", () => {
  const SOURCES: TurnSources = {
    direct: [slackPlaceAt(FIRST_TS)],
    inherited: [],
  };
  const INPUT = "00000000-0000-4000-8000-0000000000b1";

  /** A part that records what it is called with, and answers as told. */
  function part(answers: Partial<SessionInputParticipation> = {}) {
    const calls: string[] = [];
    const handed: {
      start?: StartFrom;
      sources?: StartFrom;
      input?: InputFrom | null;
      taken?: Pick<StartFrom, "slackMessage" | "slackInput">;
    } = {};
    const participation: SessionInputParticipation = {
      readOrigin(origin) {
        calls.push("readOrigin");
        return answers.readOrigin?.(origin) ?? null;
      },
      async startRefused(tx, input) {
        calls.push("startRefused");
        handed.start = input.from;
        return (await answers.startRefused?.(tx, input)) ?? null;
      },
      async startSources(_tx, input) {
        calls.push("startSources");
        handed.sources = input.from;
        return SOURCES;
      },
      async handedOnEnded(tx, from) {
        calls.push("handedOnEnded");
        return (await answers.handedOnEnded?.(tx, from)) ?? false;
      },
      async lockBeforeSession() {
        calls.push("lockBeforeSession");
      },
      async sessionHeld(tx, sessionId) {
        calls.push("sessionHeld");
        return (await answers.sessionHeld?.(tx, sessionId)) ?? false;
      },
      async inputSources(tx, input) {
        calls.push("inputSources");
        handed.input = input.from;
        return (
          (await answers.inputSources?.(tx, input)) ?? {
            deleted: false,
            sources: SOURCES,
          }
        );
      },
      async takeInput(_tx, input) {
        calls.push("takeInput");
        handed.taken = input.from;
      },
      async taskInput() {
        calls.push("taskInput");
        return INPUT;
      },
    };
    return {
      calls,
      handed,
      uow: createPostgresSessionUnitOfWork(db, participation),
    };
  }

  async function session(s: Stage) {
    const made = await part().uow.acceptInputAtomic(slackStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    return made.response.session_id;
  }

  test("a new session given by its origin has it read once, before every other part, and hands on what was read", async () => {
    const s = await slackAcceptanceStage(db);
    const read = {
      slackMessage: slackMessageAt(FIRST_TS),
      slackInput: { topicId: s.topicId, engagement: "mention" as const },
      sources: undefined,
    };
    const { calls, handed, uow } = part({ readOrigin: () => read });
    const made = await uow.acceptInputAtomic({
      ...plainStart(s),
      channel: "slack",
      origin: { surface: "slack", ref: {} as never },
    });
    expect(made.outcome).toBe("accepted");
    expect(calls).toEqual([
      "readOrigin",
      "startRefused",
      "startSources",
      "takeInput",
    ]);
    expect(handed.start?.slackMessage).toBe(read.slackMessage);
    expect(handed.start?.slackInput).toBe(read.slackInput);
    expect(handed.start?.taskSources).toBeUndefined();
  });

  test("a new session calls each part once, in the acceptance's order, with the surface's fields as the caller gave them", async () => {
    const s = await slackAcceptanceStage(db);
    const input = slackStart(s, { task: slackTask() });
    const { calls, handed, uow } = part();
    const made = await uow.acceptInputAtomic(input);
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    expect(calls).toEqual([
      "startRefused",
      "startSources",
      "takeInput",
      "taskInput",
    ]);
    // The same objects: the acceptance takes none of them apart.
    expect(handed.start?.slackMessage).toBe(input.slackMessage);
    expect(handed.start?.slackInput).toBe(input.slackInput);
    expect(handed.start?.taskSources).toBe(input.task?.sources);
    // What the parts answered is what is stored.
    expect(await sourcesOf(made.response.session_id)).toEqual([SOURCES]);
    const [stored] = rowsOf<{ task_request: unknown }>(
      await db.execute(sql`
        SELECT task_request FROM sessions
        WHERE id = ${made.response.session_id}::uuid`),
    );
    expect(stored?.task_request).toEqual({
      inputId: INPUT,
      text: "write the notes",
    });
  });

  test("the surface's fields are read once: a caller that changes the input while it is accepted changes nothing of what is done with it", async () => {
    const s = await slackAcceptanceStage(db);
    const input = slackStart(s);
    const first = {
      slackMessage: input.slackMessage,
      slackInput: input.slackInput,
    };
    const limits = input.limits;
    // The limits are asked for between the refusals and the turn's insert.
    input.limits = () => {
      input.slackMessage = slackMessageAt(SECOND_TS);
      delete input.slackInput;
      return limits as Exclude<typeof limits, () => unknown>;
    };
    const { handed, uow } = part();
    const made = await uow.acceptInputAtomic(input);
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    // Before the limits were asked for and after, the parts get one message
    // and one intake, and the turn's own column holds that message.
    expect(handed.start?.slackMessage).toBe(first.slackMessage);
    expect(handed.sources?.slackMessage).toBe(first.slackMessage);
    expect(handed.taken?.slackMessage).toBe(first.slackMessage);
    expect(handed.taken?.slackInput).toBe(first.slackInput);
    const [turn] = rowsOf<{ slack_message: unknown }>(
      await db.execute(sql`
        SELECT slack_message FROM turns
        WHERE session_id = ${made.response.session_id}::uuid`),
    );
    expect(turn?.slack_message).toEqual(first.slackMessage);
  });

  test("a session that is no task asks for no task's input", async () => {
    const s = await slackAcceptanceStage(db);
    const { calls, uow } = part();
    expect((await uow.acceptInputAtomic(slackStart(s))).outcome).toBe(
      "accepted",
    );
    expect(calls).toEqual(["startRefused", "startSources", "takeInput"]);
  });

  test("an input to a session calls each part once, in the acceptance's order, with the surface's fields as the caller gave them", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await session(s);
    const input = slackReply(s, sessionId, {
      carriedSources: { direct: [], inherited: [slackPlaceAt(FIRST_TS)] },
    });
    const { calls, handed, uow } = part();
    expect((await uow.appendInputAtomic(input)).outcome).toBe("accepted");
    expect(calls).toEqual([
      "handedOnEnded",
      "lockBeforeSession",
      "sessionHeld",
      "inputSources",
      "takeInput",
    ]);
    expect(handed.input?.slackMessage).toBe(input.slackMessage);
    expect(handed.input?.slackInput).toBe(input.slackInput);
    expect(handed.input?.carriedSources).toBe(input.carriedSources);
    expect(await sourcesOf(sessionId)).toEqual([SOURCES, SOURCES]);
  });

  test("a new session a part refuses is refused in the part's word, at once, and nothing is written", async () => {
    const s = await slackAcceptanceStage(db);
    const before = await written();
    for (const word of ["source_deleted", "emergency_stopped"] as const) {
      const { calls, uow } = part({ startRefused: async () => word });
      expect(await uow.acceptInputAtomic(slackStart(s))).toEqual({
        outcome: word,
      });
      expect(calls).toEqual(["startRefused"]);
      expect(await written()).toEqual(before);
    }
  });

  test("an input a part refuses is refused where the part was asked, and nothing is written", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await session(s);
    const before = await written();
    const refusals = [
      {
        answers: { handedOnEnded: async () => true },
        result: { outcome: "conflict" },
        calls: ["handedOnEnded"],
      },
      {
        answers: { sessionHeld: async () => true },
        result: { outcome: "emergency_stopped" },
        calls: ["handedOnEnded", "lockBeforeSession", "sessionHeld"],
      },
      {
        answers: { inputSources: async () => ({ deleted: true }) },
        result: { outcome: "source_deleted" },
        calls: [
          "handedOnEnded",
          "lockBeforeSession",
          "sessionHeld",
          "inputSources",
        ],
      },
    ] satisfies {
      answers: Partial<SessionInputParticipation>;
      result: unknown;
      calls: string[];
    }[];
    for (const refusal of refusals) {
      const { calls, uow } = part(refusal.answers);
      const result: unknown = await uow.appendInputAtomic(
        slackReply(s, sessionId, { idempotencyKey: randomUUID() }),
      );
      expect(result).toEqual(refusal.result);
      expect(calls).toEqual(refusal.calls);
      expect(await written()).toEqual(before);
    }
  });
});
