import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationTurnIdSchema } from "@werft-ai/contracts";
import type {
  AcceptSessionInput,
  AppendMessageInput,
  MessageIntake,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import {
  FIRST_TS,
  SECOND_TS,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackMessageAt,
  slackOriginAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  slackTask,
} from "../testing/slack-acceptance.ts";
import type {
  InputFrom,
  OriginRead,
  SessionInputParticipation,
  StartFrom,
  TurnGiven,
  TurnSources,
} from "./input-participation.ts";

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
  const { origin: _o, ...plain } = slackStart(s);
  return { ...plain, channel: "web", ...more };
}

function plainReply(
  s: Stage,
  sessionId: string,
  more: Partial<AppendMessageInput> = {},
): AppendMessageInput {
  const { origin: _o, ...plain } = slackReply(s, sessionId);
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
const authorsOf = async (sessionId: string) =>
  rowsOf<{ text_authors: unknown }>(
    await db.execute(sql`
      SELECT text_authors FROM turns WHERE session_id = ${sessionId}::uuid
      ORDER BY sequence`),
  ).map((turn) => turn.text_authors);

describe("the acceptance with no surface taking part", () => {
  const alone = () => createPostgresSessionUnitOfWork(db);
  const NEEDS = "needs that surface's part in the acceptance";
  const ORIGIN_REFUSED = "the acceptance takes no input of this origin";

  test("accepts an input that names no surface, and its turns carry no source", async () => {
    const s = await slackAcceptanceStage(db);
    const made = await alone().acceptInputAtomic(plainStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    const more = await alone().appendInputAtomic(plainReply(s, sessionId));
    expect(more.outcome).toBe("accepted");
    expect(await sourcesOf(sessionId)).toEqual([null, null]);
    expect(await authorsOf(sessionId)).toEqual([[], []]);
  });

  test("does not accept a new session that brings anything from a surface, and writes nothing", async () => {
    const s = await slackAcceptanceStage(db);
    const before = await written();
    for (const [brought, refusal] of [
      [
        {
          channel: "slack",
          origin: slackOriginAt(FIRST_TS, {
            topic: { topicId: s.topicId, engagement: "mention" },
          }),
        },
        ORIGIN_REFUSED,
      ],
      [{ task: slackTask() }, "was not taken as an input"],
      [
        {
          readBefore: { sources: { direct: [], inherited: [] }, standings: [] },
        },
        NEEDS,
      ],
    ] satisfies [Partial<AcceptSessionInput>, string][]) {
      await expect(
        alone().acceptInputAtomic(plainStart(s, brought)),
      ).rejects.toThrow(refusal);
      expect(await written()).toEqual(before);
    }
  });

  test("does not accept an input to a session that brings anything from a surface, and writes nothing", async () => {
    const s = await slackAcceptanceStage(db);
    const made = await alone().acceptInputAtomic(plainStart(s));
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const sessionId = made.response.session_id;
    const before = await written();
    for (const [brought, refusal] of [
      [
        {
          channel: "slack",
          origin: slackOriginAt(SECOND_TS, {
            sources: { direct: [slackPlaceAt(FIRST_TS)], inherited: [] },
            standings: [],
          }),
        },
        ORIGIN_REFUSED,
      ],
      [
        { conversationTurnId: conversationTurnIdSchema.parse(randomUUID()) },
        NEEDS,
      ],
    ] satisfies [Partial<AppendMessageInput>, string][]) {
      await expect(
        alone().appendInputAtomic(plainReply(s, sessionId, brought)),
      ).rejects.toThrow(refusal);
      expect(await written()).toEqual(before);
    }
  });
});

test("a first turn whose message says nothing of what it carries still rests on what was read before it", async () => {
  const restsOn = {
    direct: [{ team_id: "T1", channel_id: "C1", ts: FIRST_TS }],
    inherited: [],
  };
  const given = await slackSessionInputParticipation.startSources(db, {
    workspaceId: null,
    sessionId: randomUUID(),
    from: {
      place: slackMessageAt(SECOND_TS),
      carriesSources: true,
      part: { sources: null, standings: [] },
    },
    readBefore: { sources: restsOn, restsOn, standings: [] },
  });
  expect(given.sources).toEqual(restsOn);
});

describe("the acceptance and the part a surface has in it", () => {
  const SOURCES: TurnSources = {
    direct: [slackPlaceAt(FIRST_TS)],
    inherited: [],
  };
  const GIVEN: TurnGiven = {
    sources: SOURCES,
    textAuthors: [{ kind: "user", id: "00000000-0000-4000-8000-0000000000d1" }],
  };
  const INPUT = "00000000-0000-4000-8000-0000000000b1";

  /**
   * A part that records what it is called with, and answers as told; left
   * untold, it reads an origin as Slack's part does.
   */
  function part(
    answers: Partial<SessionInputParticipation<MessageIntake>> = {},
  ) {
    const calls: string[] = [];
    const handed: {
      read?: OriginRead<MessageIntake> | null;
      start?: StartFrom<MessageIntake>;
      sources?: StartFrom<MessageIntake>;
      input?: InputFrom<MessageIntake> | null;
      taken?: StartFrom<MessageIntake>;
    } = {};
    const participation: SessionInputParticipation<MessageIntake> = {
      readOrigin(origin) {
        calls.push("readOrigin");
        handed.read = (
          answers.readOrigin ?? slackSessionInputParticipation.readOrigin
        )(origin);
        return handed.read;
      },
      async startRefused(tx, input) {
        calls.push("startRefused");
        handed.start = input.from;
        return (await answers.startRefused?.(tx, input)) ?? null;
      },
      async startSources(_tx, input) {
        calls.push("startSources");
        handed.sources = input.from;
        return GIVEN;
      },
      async handedOnEnded(tx, from) {
        calls.push("handedOnEnded");
        return (await answers.handedOnEnded?.(tx, from)) ?? false;
      },
      async threadLinkGone() {
        calls.push("threadLinkGone");
        return false;
      },
      async linkTaskEnded() {
        calls.push("linkTaskEnded");
        return false;
      },
      async turnTaskEnded() {
        calls.push("turnTaskEnded");
        return false;
      },
      async lockBeforeSession() {
        calls.push("lockBeforeSession");
      },
      async sessionHeld(tx, sessionId) {
        calls.push("sessionHeld");
        return (await answers.sessionHeld?.(tx, sessionId)) ?? false;
      },
      async goesOnStopped(tx, from) {
        calls.push("goesOnStopped");
        return (await answers.goesOnStopped?.(tx, from)) ?? false;
      },
      async inputSources(tx, input) {
        calls.push("inputSources");
        handed.input = input.from;
        return (
          (await answers.inputSources?.(tx, input)) ?? {
            deleted: false,
            given: GIVEN,
          }
        );
      },
      async directSourceEditedSince() {
        calls.push("directSourceEditedSince");
        return false;
      },
      async takeInput(_tx, input) {
        calls.push("takeInput");
        handed.taken = input.from;
      },
      async takeWords(_tx, _sessionId, of) {
        if (of !== undefined) calls.push("takeWords");
      },
      async taskInput() {
        calls.push("taskInput");
        return INPUT;
      },
      async attachLink() {
        calls.push("attachLink");
      },
      async attachAsked() {
        calls.push("attachAsked");
      },
      async openThread() {
        calls.push("openThread");
      },
      async holdThread() {
        throw new Error("no thread goes on here");
      },
      async linkThread() {
        throw new Error("no thread goes on here");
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
      place: slackMessageAt(FIRST_TS),
      carriesSources: false,
      part: { topic: { topicId: s.topicId, engagement: "mention" as const } },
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
    expect(handed.start).toBe(read);
  });

  test("a new session calls each part once, in the acceptance's order, with its origin as the part read it", async () => {
    const s = await slackAcceptanceStage(db);
    const input = slackStart(s, { task: slackTask() });
    const { calls, handed, uow } = part();
    const made = await uow.acceptInputAtomic(input);
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    expect(calls).toEqual([
      "readOrigin",
      "startRefused",
      "startSources",
      "takeInput",
      "taskInput",
    ]);
    // The same objects: the acceptance takes none of them apart.
    expect(handed.read?.part).toBe(input.origin?.intake as MessageIntake);
    expect(handed.start).toBe(handed.read ?? undefined);
    expect(handed.sources).toBe(handed.read ?? undefined);
    expect(handed.taken).toBe(handed.read ?? undefined);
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

  test("the origin is read once: a caller that changes the input while it is accepted changes nothing of what is done with it", async () => {
    const s = await slackAcceptanceStage(db);
    const input = slackStart(s);
    const limits = input.limits;
    // The limits are asked for between the refusals and the turn's insert.
    input.limits = () => {
      input.origin = slackOriginAt(SECOND_TS);
      return limits as Exclude<typeof limits, () => unknown>;
    };
    const { calls, handed, uow } = part();
    const made = await uow.acceptInputAtomic(input);
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    // Before the limits were asked for and after, the parts get one read,
    // and the turn's own column holds its message.
    expect(calls.filter((call) => call === "readOrigin")).toHaveLength(1);
    const first = handed.read ?? undefined;
    expect(first?.place).toEqual(slackMessageAt(FIRST_TS));
    expect(handed.start).toBe(first);
    expect(handed.sources).toBe(first);
    expect(handed.taken).toBe(first);
    const [turn] = rowsOf<{ slack_message: unknown }>(
      await db.execute(sql`
        SELECT slack_message FROM turns
        WHERE session_id = ${made.response.session_id}::uuid`),
    );
    expect(turn?.slack_message).toEqual(slackMessageAt(FIRST_TS));
  });

  test("a session that is no task asks for no task's input", async () => {
    const s = await slackAcceptanceStage(db);
    const { calls, uow } = part();
    expect((await uow.acceptInputAtomic(slackStart(s))).outcome).toBe(
      "accepted",
    );
    expect(calls).toEqual([
      "readOrigin",
      "startRefused",
      "startSources",
      "takeInput",
    ]);
  });

  test("an input to a session calls each part once, in the acceptance's order, with its origin as the part read it", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await session(s);
    const sources = { direct: [], inherited: [slackPlaceAt(FIRST_TS)] };
    const input = slackReply(s, sessionId, {
      origin: slackOriginAt(SECOND_TS, {
        topic: { topicId: s.topicId, engagement: "bound" },
        sources,
        standings: [],
      }),
    });
    const { calls, handed, uow } = part();
    expect((await uow.appendInputAtomic(input)).outcome).toBe("accepted");
    expect(calls).toEqual([
      "readOrigin",
      "handedOnEnded",
      "lockBeforeSession",
      "sessionHeld",
      "goesOnStopped",
      "inputSources",
      "takeInput",
    ]);
    expect(handed.input?.origin).toBe(handed.read ?? undefined);
    expect(handed.read?.part.sources).toBe(sources);
    expect(handed.taken).toBe(handed.read ?? undefined);
    expect(await sourcesOf(sessionId)).toEqual([SOURCES, SOURCES]);
    expect(await authorsOf(sessionId)).toEqual([
      GIVEN.textAuthors,
      GIVEN.textAuthors,
    ]);
  });

  test("a new session a part refuses is refused in the part's word, at once, and nothing is written", async () => {
    const s = await slackAcceptanceStage(db);
    const before = await written();
    for (const word of [
      "source_deleted",
      "emergency_stopped",
      "conflict",
    ] as const) {
      const { calls, uow } = part({ startRefused: async () => word });
      expect(await uow.acceptInputAtomic(slackStart(s))).toEqual({
        outcome: word,
      });
      expect(calls).toEqual(["readOrigin", "startRefused"]);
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
        calls: ["readOrigin", "handedOnEnded"],
      },
      {
        answers: { sessionHeld: async () => true },
        result: { outcome: "emergency_stopped" },
        calls: [
          "readOrigin",
          "handedOnEnded",
          "lockBeforeSession",
          "sessionHeld",
        ],
      },
      {
        answers: { goesOnStopped: async () => true },
        result: { outcome: "conflict" },
        calls: [
          "readOrigin",
          "handedOnEnded",
          "lockBeforeSession",
          "sessionHeld",
          "goesOnStopped",
        ],
      },
      {
        answers: { inputSources: async () => ({ deleted: true }) },
        result: { outcome: "source_deleted" },
        calls: [
          "readOrigin",
          "handedOnEnded",
          "lockBeforeSession",
          "sessionHeld",
          "goesOnStopped",
          "inputSources",
        ],
      },
    ] satisfies {
      answers: Partial<SessionInputParticipation<MessageIntake>>;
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
