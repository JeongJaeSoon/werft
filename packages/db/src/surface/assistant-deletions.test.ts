// What the assistant made or kept of a message goes with it once the message
// is deleted in Slack.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UserLocale } from "@werft-ai/contracts";
import {
  createAssistantRoutines,
  type OwnRoutineWords,
  readSources,
  type SourcePlace,
  storedSourceSet,
  type WorkerGateway,
} from "@werft-ai/platform";
import { webAddressDigests } from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { keepAskedAddresses } from "../conversations/assistant-words.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import type { Database } from "../queries.ts";
import { createPostgresAssistantRoutineCalls } from "../routines/assistant-routine-calls.ts";
import * as schema from "../schema.ts";
import { turns, users, webAddresses, webReadGrants } from "../schema.ts";
import {
  keepGivenOfSession,
  keepMetAddresses,
  sessionMetAddress,
} from "../sessions/web-addresses.ts";
import { callGateway } from "../testing/assistant-calls.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { personRoutines } from "../testing/person-routines.ts";
import { claimLaunch } from "../testing/sessions.ts";
import { testBox } from "../testing/web-address-key.ts";
import { requestsBehind } from "./file-origins.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let tools: ReturnType<typeof createAssistantRoutines>;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let routines: ReturnType<typeof personRoutines>;
let dm: Awaited<ReturnType<typeof world.person>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
  tools = createAssistantRoutines({
    calls: createPostgresAssistantRoutineCalls(db),
  });
  world = await dmTalkWorld(db, { kind: "assistant" });
  work = dmWork(db, world);
  routines = personRoutines(db, world);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  dm = await world.person();
});

const A = "https://a.example/page?id=1";
const WORDS: OwnRoutineWords = {
  name: "Morning",
  instructions: "Say what is new.",
  schedule: { kind: "daily", time: "09:00" },
  time_zone: "Asia/Seoul",
};

const deleted = (
  ts: string,
  records: Parameters<
    typeof createPostgresSlackSourceMarkStore
  >[1] = "disabled",
) =>
  createPostgresSlackSourceMarkStore(db, records).markDeleted({
    workspaceId: world.workspaceId,
    ...dm.place,
    ts,
    at: new Date(),
  });

/** A message of the person's, as Slack has it, and the session it opened. */
async function asked(text = "a routine") {
  const opened = await work.askedFor(dm, text);
  return { ...opened, ts: (await dm.mirrored(opened.messageId)).ts };
}

/** Another message, which the session goes on with in a turn of its own. */
async function wentOn(sessionId: string, text = "and this") {
  const { receipt, turnId } = await dm.writeOnWeb(text);
  await dm.askedForWork(turnId, sessionId);
  await work.effects(dm).route(turnId);
  return { ts: (await dm.mirrored(receipt.inputId)).ts };
}

/** A worker on the session, in the turn the person asked for with `turn`. */
async function working(sessionId: string) {
  const { worker } = await claimLaunch(db, gateway, sessionId, {});
  await gateway.nextInput(worker.principal, worker.scope);
  const call = { sessionId, attemptId: worker.scope.attempt_id };
  return {
    call,
    async in(turn: number) {
      await db
        .update(turns)
        .set({ status: "completed" })
        .where(
          and(eq(turns.sessionId, sessionId), eq(turns.status, "running")),
        );
      await db
        .update(turns)
        .set({
          status: "running",
          attemptId: call.attemptId,
          startedAt: new Date(),
          requesterKind: "user",
          requesterId: dm.userId,
          requesterAuth: {
            method: "web_session",
            web_session_id: randomUUID(),
          },
        })
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, turn)));
    },
    async draft(name: string, replaces: string | null = null) {
      const made = await tools.draft(call, { ...WORDS, name }, replaces);
      if (made.outcome !== "done") throw new Error(made.outcome);
      return made.routine.id;
    },
  };
}

const own = async (of = dm) =>
  (await routines.store.ofPerson(routines.personOf(of)))
    .map(({ routine }) => routine.name)
    .sort();
const told = async () =>
  (await dm.posted())
    .filter(({ kind }) => kind === "routine_notice")
    .map(({ body }) => body.text);

describe("a routine's draft", () => {
  test("goes with the message it was made from, from every read of it", async () => {
    const { sessionId, ts } = await asked();
    const at = await working(sessionId);
    await at.in(1);
    const id = await at.draft("Morning");
    expect(await own()).toEqual(["Morning"]);

    await deleted("1600000000.000001");
    expect(await own()).toEqual(["Morning"]);
    await deleted(ts);
    expect(await own()).toEqual([]);
    expect(await tools.list(at.call)).toEqual([]);
    expect(await routines.store.find(routines.personOf(dm), id)).toBeNull();
    const [row] = await db
      .select()
      .from(schema.personRoutines)
      .where(eq(schema.personRoutines.id, id));
    expect(row).toMatchObject({ name: "", instructions: "", cameOf: null });
  });

  test("of a later message goes with that one, and with the first of its session", async () => {
    const first = await asked();
    const at = await working(first.sessionId);
    await at.in(1);
    await at.draft("first");
    const second = await wentOn(first.sessionId);
    await at.in(2);
    await at.draft("second");
    await deleted(second.ts);
    expect(await own()).toEqual(["first"]);

    dm = await world.person();
    const again = await asked();
    const then = await working(again.sessionId);
    await wentOn(again.sessionId);
    await then.in(2);
    await then.draft("second");
    await deleted(again.ts);
    expect(await own()).toEqual([]);
  });

  test("written over another goes with the messages of both", async () => {
    const first = await asked();
    const at = await working(first.sessionId);
    await at.in(1);
    const id = await at.draft("first");
    // In a session of its own, which the first message did not open.
    const second = await asked("change it");
    const then = await working(second.sessionId);
    await then.in(1);
    // Nor was it told of the first.
    await db
      .update(turns)
      .set({ talkBefore: null })
      .where(eq(turns.sessionId, second.sessionId));
    expect(await requestsBehind(db, second.sessionId, 1)).toEqual([
      `${dm.place.teamId}/${dm.place.channelId}/${second.ts}`,
    ]);
    await then.draft("second", id);
    expect(await own()).toEqual(["second"]);
    await deleted(first.ts);
    expect(await own()).toEqual([]);
  });

  test("goes with the message that changed when it runs", async () => {
    const first = await asked();
    const at = await working(first.sessionId);
    await at.in(1);
    const id = await at.draft("first");
    const second = await asked("an hour later");
    const then = await working(second.sessionId);
    await then.in(1);
    const later = { schedule: WORDS.schedule, time_zone: "Asia/Tokyo" };
    await tools.reschedule(then.call, id, later);
    await deleted(second.ts);
    expect(await own()).toEqual([]);
  });

  test("stays once its person changed it, and goes when they saved it as it was", async () => {
    const first = await asked();
    const at = await working(first.sessionId);
    await at.in(1);
    const { store, personOf, auditOf } = routines;
    const save = async (id: string, over: object) => {
      const found = await store.find(personOf(dm), id);
      if (found === null) throw new Error("no draft");
      const saved = await store.save(
        personOf(dm),
        id,
        { ...found.routine, ...over, nextRunAt: null },
        auditOf(dm),
      );
      expect("routine" in saved).toBe(true);
    };
    await save(await at.draft("named"), { name: "Mine" });
    await save(await at.draft("told"), { instructions: "My words." });
    await save(await at.draft("timed"), {
      schedule: { kind: "daily", time: "10:00" },
    });
    const zoned = await at.draft("zoned");
    await save(zoned, { timeZone: "Asia/Tokyo" });
    await save(await at.draft("untouched"), {});
    // The assistant moving it on the person's word does not make it less theirs.
    const second = await asked("an hour later");
    const then = await working(second.sessionId);
    await then.in(1);
    await tools.reschedule(then.call, zoned, WORDS);
    await deleted(first.ts);
    await deleted(second.ts);
    expect(await own()).toEqual(["Mine", "timed", "told", "zoned"]);
  });

  test("stays once its person started it, as does the routine it changed", async () => {
    const { sessionId, ts } = await asked();
    const at = await working(sessionId);
    await at.in(1);
    const { store, personOf, auditOf } = routines;
    const start = (id: string) =>
      store.start(
        personOf(dm),
        id,
        { revision: 0, nextRunAt: Date.now() + 86_400_000 },
        auditOf(dm),
      );
    await start(await at.draft("started"));
    const mine = await routines.made(dm, { name: "mine" });
    await start(await at.draft("mine, changed", mine.id));
    const kept = await routines.made(dm, { name: "kept" });
    await at.draft("kept, changed", kept.id);
    await deleted(ts);
    expect(await own()).toEqual(["kept", "mine, changed", "started"]);
  });

  test("is not written in a turn whose message is deleted already", async () => {
    const { sessionId, ts } = await asked();
    const at = await working(sessionId);
    await at.in(1);
    // Marked, and the session not stopped yet.
    await db.insert(schema.deletedSources).values({
      workspaceId: world.workspaceId,
      ...dm.place,
      ts,
      deletedAt: new Date(),
    });
    expect((await tools.draft(at.call, WORDS, null)).outcome).toBe("not_asked");
  });

  test("stays when another workspace has the same place deleted", async () => {
    const { sessionId, ts } = await asked();
    const at = await working(sessionId);
    await at.in(1);
    await at.draft("Morning");
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: (await dmTalkWorld(db)).workspaceId,
      ...dm.place,
      ts,
      at: new Date(),
    });
    expect(await own()).toEqual(["Morning"]);
  });

  test.each([
    ["ko", "메시지가 삭제되어, 그 메시지로 만든 루틴 초안도 삭제했어요."],
    [
      "ja",
      "メッセージが削除されたため、そのメッセージから作ったルーティンの下書きも削除しました。",
    ],
    [
      "en",
      "A message was deleted, so the routine drafts made from it were deleted too.",
    ],
  ] as [UserLocale, string][])(
    "[보안] %s: its person is told once, and nothing of what it said",
    async (locale, line) => {
      await db.update(users).set({ locale }).where(eq(users.id, dm.userId));
      const { sessionId, ts } = await asked();
      const at = await working(sessionId);
      await at.in(1);
      await at.draft("Morning");
      await at.draft("Evening");
      await deleted(ts);
      await deleted(ts);
      expect(await told()).toEqual([line]);
    },
  );

  test("of nobody's tells nobody", async () => {
    const { ts } = await asked();
    await deleted(ts);
    expect(await told()).toEqual([]);
  });

  /** A draft whose message nothing else says anything of any more. */
  async function draftAlone() {
    const { sessionId, ts } = await asked();
    const at = await working(sessionId);
    await at.in(1);
    const id = await at.draft("Morning");
    await db.execute(sql`
      UPDATE turns SET sources = NULL, slack_message = NULL
      WHERE session_id = ${sessionId}::uuid`);
    await db.execute(sql`
      UPDATE conversation_turns SET sources = NULL
      WHERE conversation_id = ${dm.conversationId}::uuid`);
    await db.execute(sql`
      UPDATE conversation_inputs SET slack_ts = NULL, slack_channel_id = NULL,
        slack_team_id = NULL
      WHERE slack_channel_id = ${dm.channelId}`);
    await db.execute(sql`
      DELETE FROM slack_outbox WHERE channel_id = ${dm.channelId}`);
    return { ts, id };
  }

  test("has the deletion of its message recorded, though its session is purged", async () => {
    const { ts } = await draftAlone();
    const bucket = deletionBucket();
    await deleted(ts, bucket.store);
    expect(await own()).toEqual([]);
    expect(await bucket.store.list()).toHaveLength(1);
  });

  test("has none recorded once it is started, nor for another workspace", async () => {
    const { ts, id } = await draftAlone();
    const bucket = deletionBucket();
    await createPostgresSlackSourceMarkStore(db, bucket.store).markDeleted({
      workspaceId: (await dmTalkWorld(db)).workspaceId,
      ...dm.place,
      ts,
      at: new Date(),
    });
    expect(await bucket.store.list()).toEqual([]);
    await routines.store.start(
      routines.personOf(dm),
      id,
      { revision: 0, nextRunAt: Date.now() + 86_400_000 },
      routines.auditOf(dm),
    );
    await deleted(ts, bucket.store);
    expect(await bucket.store.list()).toEqual([]);
  });
});

describe("a web address", () => {
  const place = (sessionId: string) => ({
    personId: dm.userId as string,
    sessionId,
  });
  const met = (sessionId: string, address = A) =>
    sessionMetAddress(db, testBox, place(sessionId), address);
  const kept = async () =>
    (
      await db
        .select({ kind: webAddresses.kind })
        .from(webAddresses)
        .where(eq(webAddresses.personId, dm.userId))
    ).map(({ kind }) => kind);
  const found = (sessionId: string, address: string) =>
    keepMetAddresses(db, testBox, place(sessionId), "search", [
      webAddressDigests(address),
    ]);

  test("goes with the only message that had it, for whatever is asked next", async () => {
    const first = await asked(`read ${A}`);
    await found(first.sessionId, "https://found.example/");
    await db.insert(webReadGrants).values({
      tokenHash: Buffer.from(randomUUID()),
      sessionId: first.sessionId,
      attemptId: "a",
      address: A,
      network: "public",
      expiresAt: new Date(Date.now() + 30_000),
    });
    const second = await asked("and then?");
    expect(await met(second.sessionId)).toBe(true);

    await deleted(first.ts);
    expect(await kept()).toEqual([]);
    for (const { sessionId } of [first, second, await asked("again?")]) {
      expect(await met(sessionId)).toBe(false);
    }
    expect(
      await db
        .select()
        .from(webReadGrants)
        .where(eq(webReadGrants.sessionId, first.sessionId)),
    ).toEqual([]);
  });

  test("goes with a message only its turn names", async () => {
    const { turnId, ts } = await asked(`read ${A}`);
    await db.execute(sql`
      UPDATE conversation_inputs
      SET slack_ts = NULL, slack_channel_id = NULL, slack_team_id = NULL
      WHERE slack_channel_id = ${dm.channelId} AND slack_ts = ${ts}`);
    await db
      .update(schema.conversationTurns)
      .set({
        sources: storedSourceSet({
          direct: [{ inputId: null, place: { ...dm.place, ts } }],
          inherited: [],
          overflow: false,
        }),
      })
      .where(eq(schema.conversationTurns.id, turnId));
    await deleted(ts);
    expect(await kept()).toEqual([]);
  });

  test("goes from a session whose later message is deleted", async () => {
    const { sessionId } = await asked(`read ${A}`);
    const later = await wentOn(sessionId);
    await found(sessionId, "https://found.example/");
    await deleted(later.ts);
    expect(await met(sessionId, "https://found.example/")).toBe(false);
    expect(await met(sessionId)).toBe(true);
  });

  test("goes from a session whose purge was cut short", async () => {
    const { sessionId, ts } = await asked();
    await found(sessionId, "https://found.example/");
    await db.execute(sql`
      UPDATE sessions SET checkpoint_revision = 1
      WHERE id = ${sessionId}::uuid`);
    await db.execute(sql`
      INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
        last_used_at, notified_at, slack_notice, notice_settled_at,
        delete_after, deleted_at, purge_after, purge_claimed_at)
      VALUES (${sessionId}::uuid, 'purging', gen_random_uuid(), 30, now(),
        now(), 'sent', now(), now(), now(), now(), now())`);
    await deleted(ts);
    expect(await kept()).toEqual([]);
  });

  test("stays met by another message that has it, until that one is deleted", async () => {
    const first = await asked(`read ${A}`);
    const second = await asked(`${A} once more`);
    const third = await asked("and then?");
    await deleted(first.ts);
    expect(await met(third.sessionId)).toBe(true);
    await deleted(second.ts);
    expect(await met(third.sessionId)).toBe(false);
    expect(await kept()).toEqual([]);
  });

  test("stays where its message is there and one the assistant read is deleted", async () => {
    const post: SourcePlace = {
      teamId: world.teamId,
      channelId: "C0ELSEWHERE",
      ts: world.nextTs(),
    };
    const key = { inputId: null, place: post };
    const { receipt, turnId } = await dm.writeOnWeb(`read ${A}`);
    await createPostgresConversationReadToolStore(db).addDirectSources(
      turnId,
      [key],
      [],
    );
    const { sessionId } = await asked("look into it");
    await found(sessionId, "https://found.example/");
    await db
      .update(turns)
      .set({
        sources: storedSourceSet({
          direct: [
            { inputId: receipt.inputId, place: null },
            ...readSources([key]),
          ],
          inherited: [],
          overflow: false,
        }),
      })
      .where(eq(turns.sessionId, sessionId));
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: world.workspaceId,
      ...post,
      at: new Date(),
    });
    expect(await met(sessionId)).toBe(true);
    expect(await met(sessionId, "https://found.example/")).toBe(true);
  });

  test("is not met by a deleted message, or in its session, however late it is kept", async () => {
    const first = await asked(`read ${A}`);
    await deleted(first.ts);
    await keepAskedAddresses(db, testBox, first.turnId, `read ${A}`);
    await found(first.sessionId, "https://found.example/");
    const second = await asked("and then?");
    expect(await met(second.sessionId)).toBe(false);
    expect(await met(first.sessionId, "https://found.example/")).toBe(false);
    // What it gave a tool is kept: that is never read by.
    await keepGivenOfSession(db, testBox, first.sessionId, {
      addresses: [webAddressDigests("https://given.example/")],
      values: [],
    });
    expect(await kept()).toContain("given");
  });
});
