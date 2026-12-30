import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { type ConversationTurnId, parseSessionId } from "@werft-ai/contracts";
import { endMentionTurns } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import { giveUpDecisions, threadOfSession } from "../conversations/index.ts";
import { createPostgresMentionTurnStatuses } from "../conversations/mention-turn-statuses.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import {
  endedByPrevious,
  openedByPrevious,
  previousTaskKey,
} from "../testing/previous-release.ts";
import { createPostgresMentionTurnRetries } from "./mention-turn-retries.ts";
import { createPostgresWebTasks } from "./web-tasks.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

/** A pass of this version over the turns that are due. */
const pass = (dm: Dm, over: Parameters<typeof work.effects>[1] = {}) =>
  endMentionTurns({
    statuses: createPostgresMentionTurnStatuses(db),
    queue: createPostgresConversationTurnQueue(db, world.secretKey),
    replies: world.replies,
    tasks: work.effects(dm, over),
    calls: {
      endTurn: async () => ({
        ended: "already_ended",
        state: "decided",
        refusal: null,
      }),
    },
    retries: createPostgresMentionTurnRetries(db, world.secretKey),
    answers: { ended: async () => false },
    takeMs: 1_000,
    claimMs: 60_000,
    limit: 50,
    deadline: Date.now() + 60_000,
    logger: { info() {}, warn() {} },
  } as unknown as Parameters<typeof endMentionTurns>[0]);

/** What the talk shows of the message its turn answers. */
async function shown(dm: Dm, messageId: string) {
  const talk = await createPostgresDmTalkReadStore(db).talk({
    workspaceId: world.workspaceId,
    conversationId: dm.conversationId,
    cursor: undefined,
    limit: 50,
  });
  const message = talk.items.find((item) => item.id === messageId);
  if (message?.kind !== "message") throw new Error("not in the talk");
  const turn = message.turns.at(-1);
  return {
    open: talk.open,
    refused: turn?.task_refused,
    threads: message.threads.length,
    answer: turn?.answer ?? null,
    late: turn?.slack_late,
  };
}

const effectOf = async (turnId: ConversationTurnId) =>
  (
    await client.query<{ task_effect: string | null }>(
      "SELECT task_effect FROM conversation_turns WHERE id = $1",
      [turnId],
    )
  ).rows[0]?.task_effect;

const inputsOf = async (sessionId: string) =>
  (
    await client.query<{ message: string }>(
      "SELECT message FROM turns WHERE session_id = $1 ORDER BY sequence",
      [sessionId],
    )
  ).rows.map(({ message }) => message);

describe("what a web turn decided is done once, whichever Slack role ended it", () => {
  test("work it asked for is opened, and stands as under way until then", async () => {
    const dm = await world.person({ linked: false });
    const { receipt, turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    expect(await endedByPrevious(db)).toEqual([turnId]);
    expect(await shown(dm, receipt.inputId)).toMatchObject({
      open: true,
      refused: undefined,
      threads: 0,
    });

    expect(await pass(dm)).toMatchObject({ spawned: 1, failed: 0 });
    expect(await shown(dm, receipt.inputId)).toMatchObject({
      open: false,
      refused: undefined,
      threads: 1,
    });
    expect(await pass(dm)).toMatchObject({ spawned: 0, failed: 0 });
    const due = await createPostgresMentionTurnStatuses(db).due(
      100,
      60_000,
      new Date(),
    );
    expect(due.map((turn) => turn.turnId)).not.toContain(turnId);
  });

  test("a message for a thread reaches it", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "write the report");
    await pass(dm);
    const { turnId } = await dm.writeOnWeb("make it shorter");
    await dm.askedForWork(turnId, report.sessionId);
    expect(await endedByPrevious(db)).toEqual([turnId]);

    expect(await pass(dm)).toMatchObject({ routed: 1, failed: 0 });
    expect(await pass(dm)).toMatchObject({ routed: 0, failed: 0 });
    expect((await inputsOf(report.sessionId)).slice(1)).toEqual([
      "make it shorter",
    ]);
  });

  test("its answer is posted to the DM", async () => {
    const dm = await world.person();
    await dm.writeInSlack("hello");
    const { receipt, turnId } = await dm.writeOnWeb("when is it?");
    await dm.mirrored(receipt.inputId);
    await dm.decided(turnId, "on Friday");
    expect(await endedByPrevious(db)).toEqual([turnId]);

    await pass(dm);
    await pass(dm);
    const posted = await dm.posted();
    expect(posted.filter(({ body }) => body.text === "on Friday")).toHaveLength(
      1,
    );
  });

  test.each([
    ["more than a day ago", "24 hours 1 minute", "failed", true],
    ["within the day", "23 hours 50 minutes", "pending", undefined],
  ])(
    "an answer given %s goes to the DM or stays on the web alone",
    async (_when, ago, status, late) => {
      const dm = await world.person();
      await dm.writeInSlack("hello");
      const { receipt, turnId } = await dm.writeOnWeb("when is it?");
      await dm.mirrored(receipt.inputId);
      await dm.decided(turnId, "on Friday");
      await client.query(
        `UPDATE conversation_turns SET created_at = now() - interval '4 days',
           ended_at = now() - $2::interval WHERE id = $1`,
        [turnId, ago],
      );
      await endedByPrevious(db);
      await pass(dm);
      await world.outbox.closeUnaddressed();
      const { rows } = await client.query<{ status: string }>(
        "SELECT status FROM slack_outbox WHERE conversation_turn_id = $1",
        [turnId],
      );
      expect(rows).toEqual([{ status }]);
      expect(await shown(dm, receipt.inputId)).toMatchObject({
        answer: "on Friday",
        late,
      });
      // Not tried again.
      await pass(dm);
      expect(
        (await dm.posted()).filter(({ body }) => body.text === "on Friday"),
      ).toHaveLength(1);
    },
  );

  test("an emergency stop gives it up", async () => {
    const dm = await world.person({ linked: false });
    const { receipt, turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    await endedByPrevious(db);
    await giveUpDecisions(db, sql`t.id = ${turnId}::uuid`, "agent");

    expect(await pass(dm)).toMatchObject({ spawned: 0 });
    expect(await shown(dm, receipt.inputId)).toMatchObject({
      open: false,
      refused: "stopped",
      threads: 0,
    });
  });
});

describe("work v0.8.0 opened for a web message", () => {
  /** As that version opens it: private, its parent the DM, in no thread. */
  const opens = async (dm: Dm, turnId: ConversationTurnId) =>
    (
      await work.createSession(work.effects(dm).caller, {
        idempotencyKey: previousTaskKey(turnId),
        body: { agent_release_id: world.releaseId, message: "look into it" },
        shareScope: "private",
        parentConversationId: dm.conversationId,
      })
    ).session_id;
  const asked = async () => {
    const dm = await world.person({ linked: false });
    const { receipt, turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    const sessionId = await opens(dm, turnId);
    return { dm, turnId, sessionId, messageId: receipt.inputId };
  };
  const threadsOf = async (dm: Dm) =>
    (
      await createPostgresDmTalkReadStore(db).threads({
        workspaceId: world.workspaceId,
        conversationId: dm.conversationId,
        cursor: undefined,
        limit: 50,
      })
    ).items.map(({ session }) => session?.id);
  const sessionsOf = async (dm: Dm) =>
    (
      await client.query(
        "SELECT 1 FROM sessions WHERE parent_conversation_id = $1",
        [dm.conversationId],
      )
    ).rows.length;

  test("is a thread of the talk, and the message is in it", async () => {
    const { dm, turnId, sessionId, messageId } = await asked();
    await openedByPrevious(db, turnId, sessionId);
    expect(await endedByPrevious(db)).toEqual([turnId]);
    expect(await threadsOf(dm)).toEqual([]);

    await pass(dm);
    await pass(dm);
    expect(await threadsOf(dm)).toEqual([sessionId]);
    expect(await shown(dm, messageId)).toMatchObject({
      open: false,
      refused: undefined,
      threads: 1,
    });
    expect(await sessionsOf(dm)).toBe(1);
  });

  test("is not opened a second time where that version noted nothing yet", async () => {
    const { dm, sessionId } = await asked();
    expect(await pass(dm)).toMatchObject({ spawned: 1, failed: 0 });
    expect(await threadsOf(dm)).toEqual([sessionId]);
    expect(await sessionsOf(dm)).toBe(1);
  });

  test("leaves a message its person took out meanwhile where it is", async () => {
    const { dm, turnId, sessionId, messageId } = await asked();
    await openedByPrevious(db, turnId, sessionId);
    const store = createPostgresWebTasks(db, world.secretKey);
    const late = await store.pendingTask(turnId);
    if (late === null) throw new Error("no task");
    await pass(dm);
    await client.query(
      "UPDATE conversation_message_threads SET moved_at = now() WHERE message_id = $1",
      [messageId],
    );
    const opened = { effect: "opened", sessionId: parseSessionId(sessionId) };
    await store.settleTask(late, opened as never, null);
    expect((await shown(dm, messageId)).threads).toBe(0);
  });

  test("in a topic of that version is the work of the thread the topic is now, for what is moved there too", async () => {
    const { dm, turnId, sessionId } = await asked();
    await openedByPrevious(db, turnId, sessionId);
    await endedByPrevious(db);
    const { rows } = await client.query<{ id: string }>(
      "UPDATE conversation_topics SET floor = false WHERE conversation_id = $1 RETURNING id",
      [dm.conversationId],
    );
    await pass(dm);
    expect(await threadsOf(dm)).toEqual([sessionId]);

    const { receipt } = await dm.writeOnWeb("and this");
    const topicId = await db.transaction((tx) =>
      threadOfSession(tx, receipt.topicId, sessionId),
    );
    expect(topicId as string).toBe(rows[0]?.id as string);
    expect(await threadsOf(dm)).toEqual([sessionId]);
  });
});

describe("a message no session took is shown as failed", () => {
  test("one for a thread its person may not write in any more", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "write the report");
    const { receipt, turnId } = await dm.writeOnWeb("make it shorter");
    await dm.askedForWork(turnId, report.sessionId);
    await pass(dm, { allowed: false });
    expect(await effectOf(turnId)).toBe("refused");
    expect(await shown(dm, receipt.inputId)).toMatchObject({
      open: false,
      refused: "failed",
    });
  });

  test("one an emergency stop met before it was handed on", async () => {
    const dm = await world.person({ linked: false });
    const report = await work.askedFor(dm, "write the report");
    const { receipt, turnId } = await dm.writeOnWeb("make it shorter");
    await dm.askedForWork(turnId, report.sessionId);
    await giveUpDecisions(db, sql`t.id = ${turnId}::uuid`, "agent");
    await pass(dm);
    expect(await inputsOf(report.sessionId)).toHaveLength(1);
    expect(await shown(dm, receipt.inputId)).toMatchObject({
      open: false,
      refused: "failed",
    });
  });

  test.each(["new work", "a thread"])(
    "one for %s that no pass is to look at again",
    async (where) => {
      const dm = await world.person({ linked: false });
      const report = await work.askedFor(dm, "write the report");
      const { receipt, turnId } = await dm.writeOnWeb("make it shorter");
      await dm.askedForWork(
        turnId,
        where === "a thread" ? report.sessionId : undefined,
      );
      // As a turn there was before the database marked them.
      await client.query(
        "UPDATE conversation_turns SET web_effects_due = NULL WHERE id = $1",
        [turnId],
      );
      await endedByPrevious(db);
      await pass(dm);
      expect(await effectOf(turnId)).toBeNull();
      expect(await shown(dm, receipt.inputId)).toMatchObject({
        open: false,
        refused: "failed",
      });
    },
  );
});
