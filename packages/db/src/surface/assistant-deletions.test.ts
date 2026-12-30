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
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import { createPostgresAssistantRoutineCalls } from "../routines/assistant-routine-calls.ts";
import * as schema from "../schema.ts";
import { turns, users, webAddresses, webReadGrants } from "../schema.ts";
import {
  keepGivenOfSession,
  keepMetAddresses,
  sessionMetAddress,
} from "../sessions/web-addresses.ts";
import { rowsOf } from "../statement-rows.ts";
import { callGateway } from "../testing/assistant-calls.ts";
import { deletionBucket } from "../testing/deletion-bucket.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { idOf, person } from "../testing/people.ts";
import { personRoutines } from "../testing/person-routines.ts";
import { claimLaunch } from "../testing/sessions.ts";
import { testBox } from "../testing/web-address-key.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { requestsBehind } from "./file-origins.ts";
import { mirrorPosted } from "./slack-input-holds.ts";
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
const place = (sessionId: string) => ({
  personId: dm.userId as string,
  sessionId,
});
const met = (sessionId: string, address = A) =>
  sessionMetAddress(db, testBox, place(sessionId), address);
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
      addresses: ["https://given.example/"],
      values: [],
    });
    expect(await kept()).toContain("given");
  });
});

/** The same as asked(), before Slack has the message. */
const unmirrored = (text = "a routine") => work.askedFor(dm, text);
describe("what is made before Slack has the message", () => {
  test("a draft goes once the message is there and deleted", async () => {
    const opened = await unmirrored();
    const at = await working(opened.sessionId);
    await at.in(1);
    await at.draft("Morning");
    const { ts } = await dm.mirrored(opened.messageId);
    expect(await requestsBehind(db, opened.sessionId, 1)).toEqual([
      `${dm.place.teamId}/${dm.place.channelId}/${ts}`,
    ]);
    await deleted(ts);
    expect(await own()).toEqual([]);
    expect(await told()).toHaveLength(1);
  });

  test("a draft of a later message", async () => {
    const first = await asked();
    const at = await working(first.sessionId);
    const { receipt, turnId } = await dm.writeOnWeb("and this");
    await dm.askedForWork(turnId, first.sessionId);
    await work.effects(dm).route(turnId);
    await at.in(2);
    await at.draft("second");
    const { ts } = await dm.mirrored(receipt.inputId);
    await deleted(ts);
    expect(await own()).toEqual([]);
  });

  test("a draft it wrote over", async () => {
    const first = await asked();
    const at = await working(first.sessionId);
    await at.in(1);
    const id = await at.draft("first");
    const second = await unmirrored("change it");
    const then = await working(second.sessionId);
    await then.in(1);
    await then.draft("second", id);
    const { ts } = await dm.mirrored(second.messageId);
    await deleted(ts);
    expect(await own()).toEqual([]);
  });

  test("a draft whose time it changed", async () => {
    const first = await asked();
    const at = await working(first.sessionId);
    await at.in(1);
    const id = await at.draft("first");
    const second = await unmirrored("an hour later");
    const then = await working(second.sessionId);
    await then.in(1);
    await tools.reschedule(then.call, id, {
      schedule: WORDS.schedule,
      time_zone: "Asia/Tokyo",
    });
    const { ts } = await dm.mirrored(second.messageId);
    await deleted(ts);
    expect(await own()).toEqual([]);
  });

  test("its addresses, those its session found, and its reads", async () => {
    const first = await unmirrored(`read ${A}`);
    await keepMetAddresses(db, testBox, place(first.sessionId), "search", [
      webAddressDigests("https://found.example/"),
    ]);
    await db.insert(webReadGrants).values({
      tokenHash: Buffer.from(randomUUID()),
      sessionId: first.sessionId,
      attemptId: "a",
      address: A,
      network: "public",
      expiresAt: new Date(Date.now() + 30_000),
    });
    const { ts } = await dm.mirrored(first.messageId);
    expect(await met(first.sessionId)).toBe(true);
    await deleted(ts);
    const second = await asked("and then?");
    expect(await met(second.sessionId)).toBe(false);
    expect(await met(first.sessionId, "https://found.example/")).toBe(false);
    const left = await db
      .select()
      .from(webAddresses)
      .where(eq(webAddresses.personId, dm.userId));
    expect(left).toEqual([]);
    expect(
      await db
        .select()
        .from(webReadGrants)
        .where(eq(webReadGrants.sessionId, first.sessionId)),
    ).toEqual([]);
    const [s] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, first.sessionId as never));
    expect(s?.sourceDeletedAt).not.toBeNull();
  });
});

describe("a deletion told before the message's place is known", () => {
  const early = async (messageId: string) => {
    const ts = world.nextTs();
    await deleted(ts);
    const [inst] = rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT id FROM slack_installations WHERE team_id = ${dm.place.teamId}`),
    );
    await db.transaction((tx) =>
      mirrorPosted(
        tx,
        {
          workspaceId: world.workspaceId,
          inputId: messageId as never,
          installationId: inst?.id as string,
          channelId: dm.place.channelId,
          threadTs: "",
        },
        ts,
      ),
    );
    return ts;
  };
  test("takes the draft, and tells its person once", async () => {
    const first = await unmirrored();
    const at = await working(first.sessionId);
    await at.in(1);
    await at.draft("Morning");
    const ts = await early(first.messageId);
    expect(await own()).toEqual([]);
    await deleted(ts);
    expect(await told()).toHaveLength(1);
  });
  test("takes its address, for whatever is asked next", async () => {
    const first = await unmirrored(`read ${A}`);
    await early(first.messageId);
    expect(
      await db
        .select({ kind: webAddresses.kind })
        .from(webAddresses)
        .where(eq(webAddresses.personId, dm.userId)),
    ).toEqual([]);
    const second = await asked("and then?");
    expect(await met(second.sessionId)).toBe(false);
  });
  test("takes what its session found", async () => {
    const first = await unmirrored(`read ${A}`);
    await keepMetAddresses(db, testBox, place(first.sessionId), "search", [
      webAddressDigests("https://found.example/"),
    ]);
    const found = await db
      .select()
      .from(webAddresses)
      .where(eq(webAddresses.sessionId, first.sessionId));
    await early(first.messageId);
    expect(await met(first.sessionId, "https://found.example/")).toBe(false);
    // Nor is what it still comes upon kept.
    await keepMetAddresses(db, testBox, place(first.sessionId), "search", [
      webAddressDigests("https://found.example/"),
    ]);
    expect(
      await db
        .select({ kind: webAddresses.kind })
        .from(webAddresses)
        .where(eq(webAddresses.sessionId, first.sessionId)),
    ).toEqual([]);
    // Nor read, if one was on its way in meanwhile.
    await db.insert(webAddresses).values(found);
    expect(await met(first.sessionId, "https://found.example/")).toBe(false);
  });
});

test("a person who linked another Slack account since is told nothing in the DM before", async () => {
  const { sessionId, ts } = await asked();
  const at = await working(sessionId);
  await at.in(1);
  await at.draft("Morning");
  await db.execute(sql`
    UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked'
    WHERE user_id = ${dm.userId}::uuid AND provider = 'slack'`);
  await db.execute(sql`
    INSERT INTO linked_accounts
    SELECT (jsonb_populate_record(la, jsonb_build_object(
      'id', gen_random_uuid(), 'status', 'active', 'revoked_at', NULL, 'revoked_reason', NULL, 'external_user_id', 'UNEWACCOUNT',
      'created_at', now() + interval '1 hour',
      'linked_at', now() + interval '1 hour',
      'verified_at', now() + interval '1 hour'))).*
    FROM linked_accounts la
    WHERE la.user_id = ${dm.userId}::uuid AND la.provider = 'slack'`);
  await deleted(ts);
  expect(await own()).toEqual([]);
  expect(await told()).toEqual([]);
});

describe("a conversation an owner deletes for good", () => {
  const topicOf = async (inputId: string) => {
    const [row] = rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT topic_id::text AS id FROM conversation_inputs
        WHERE id = ${inputId}::uuid`),
    );
    if (row === undefined) throw new Error("no message");
    return row.id;
  };
  /** Hides the thread's conversation, and carries its deletion out. */
  async function deletedForGood(topicId: string, sessionId: string) {
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(eq(turns.sessionId, sessionId));
    await db.execute(sql`
      UPDATE worker_launches SET slot_released_at = now()
      WHERE session_id = ${sessionId}::uuid`);
    const owner = await person(db, world.workspaceId, "owner");
    await markDeletionsReplayed(db, await servedBy(db));
    const hidden = await createPostgresConversationHiding(db, "disabled").hide({
      workspaceId: world.workspaceId,
      userId: idOf(owner),
      viewer: { userId: idOf(owner), apiKeyId: null, agentIds: [] },
      all: true,
      principal: owner,
      receiptId: randomUUID(),
      ref: { by: "id", id: topicId },
      reason: "sensitive",
      keep: [],
    });
    if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
    await db.execute(sql`
      UPDATE hidden_conversations SET state = 'delete_scheduled',
        delete_after = now() - interval '1 second',
        delete_reason = 'personal_data',
        delete_by_user_id = ${idOf(owner)}::uuid
      WHERE id = ${hidden.hiddenId}::uuid`);
    const deletion = createPostgresConversationDeletion(db, "disabled");
    const purge = createPostgresSessionPurge(db, "disabled");
    const pass = () =>
      deletion.run((error) => {
        throw error;
      });
    await pass();
    for (const claim of (await purge.claim()).claimed) {
      await purge.finish(claim, {
        rows: await purge.rows(claim.sessionId),
        objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
      });
    }
    await pass();
    const [row] = rowsOf<{ state: string }>(
      await db.execute(sql`
        SELECT state FROM hidden_conversations
        WHERE id = ${hidden.hiddenId}::uuid`),
    );
    expect(row?.state).toBe("deleted");
  }

  test.each(["in Slack", "not in Slack yet"])(
    "takes the drafts its person left as they were, with its message %s, and its addresses, and tells them once",
    async (where) => {
      // Where the person's DM is, is known from what it has already.
      await asked("hello");
      const text = `read ${A}`;
      const mirrored = where === "in Slack";
      const first = await (mirrored ? asked(text) : unmirrored(text));
      const at = await working(first.sessionId);
      await at.in(1);
      const { store, personOf, auditOf } = routines;
      await at.draft("untouched");
      await at.draft("untouched too");
      const saved = await at.draft("saved");
      const found = await store.find(personOf(dm), saved);
      if (found === null) throw new Error("no draft");
      await store.save(
        personOf(dm),
        saved,
        { ...found.routine, name: "Mine", nextRunAt: null },
        auditOf(dm),
      );
      await store.start(
        personOf(dm),
        await at.draft("started"),
        { revision: 0, nextRunAt: Date.now() + 86_400_000 },
        auditOf(dm),
      );
      const other = await (mirrored
        ? asked("another one")
        : unmirrored("another one"));
      const beside = await working(other.sessionId);
      await beside.in(1);
      await beside.draft("of another thread");
      const talk = await topicOf(first.messageId);
      for (const { sessionId } of [first, other]) {
        await keepMetAddresses(db, testBox, place(sessionId), "search", [
          webAddressDigests("https://found.example/"),
        ]);
      }

      await deletedForGood(first.topicId, first.sessionId);
      expect(await own()).toEqual(["Mine", "of another thread", "started"]);
      expect(await told()).toHaveLength(1);
      expect(await met(first.sessionId, "https://found.example/")).toBe(false);
      expect(await met(other.sessionId, "https://found.example/")).toBe(true);
      // The message itself is in the talk, which is there yet.
      expect(await met(other.sessionId)).toBe(true);

      await deletedForGood(talk, other.sessionId);
      expect(await own()).toEqual(["Mine", "started"]);
      expect(await told()).toHaveLength(2);
      const next = await asked("and then?");
      expect(await met(next.sessionId)).toBe(false);
    },
  );
});
