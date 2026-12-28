import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTopicId, WaitId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { createPostgresWaitArmStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresToldFollowUps } from "../surface/follow-up-notices.ts";
import {
  type FollowUpWorld,
  followUpArmInput,
  followUpHeld,
  followUpTurn,
} from "../testing/follow-ups.ts";
import { idOf } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { turnsOf, type WaitWorld, waitWorld } from "../testing/waits.ts";

/**
 * One request to look again later is kept by the thread's conversation or by
 * the session that is its work, never both, and turned off from either.
 */

const ASKED_TS = "1700000000.000200";
const THREAD = { teamId: "T1", channelId: "C1", threadTs: "100.1" };

let client: PGlite;
let db: Database;
let world: WaitWorld;
let place: FollowUpWorld;
let topicId: ConversationTopicId;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  await fixtureSessionThread(db, world.sessionId);
  await db.execute(sql`UPDATE session_links SET surface_ref = 'C1:100.1'`);
  const store = createPostgresConversationStore(db);
  const { workspaceId, agentId } = world;
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: THREAD.teamId,
    channelId: THREAD.channelId,
  });
  place = { workspaceId, agentId, conversationId: conversation.id };
  topicId = (await store.findOrCreateThreadTopic(conversation.id, THREAD)).id;
}, 60_000);

afterEach(async () => {
  await client.close();
});

const asker = () => ({ kind: "user" as const, id: idOf(world.asker) });
const thread = () => ({ agentId: world.agentId, topicId });
const told = () => createPostgresToldFollowUps(db);
const seoul = async () => "Asia/Seoul";

/** The conversation sets one in a turn of the asker's, for the message `sourceTs`. */
async function inConversation(sourceTs = ASKED_TS, askedBy = asker()) {
  const turnId = await followUpTurn(db, place, topicId);
  const { holder, release } = await followUpHeld(db, turnId);
  try {
    const armed = await told().armAtomic({
      ...followUpArmInput(place, turnId, { askedBy, sourceTs }),
      holder,
    });
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    return armed;
  } finally {
    await release();
  }
}

/** The session's turn runs, come from the Slack message `ts`. */
async function sessionCall(ts = ASKED_TS) {
  const attemptId = randomUUID();
  const last = (await turnsOf(db, world.sessionId)).at(-1);
  if (last === undefined) throw new Error("no turn");
  await db
    .update(turns)
    .set({
      status: "running",
      attemptId,
      slackMessage: {
        team_id: THREAD.teamId,
        channel_id: THREAD.channelId,
        ts,
        thread_ts: THREAD.threadTs,
        permalink: null,
      },
    })
    .where(eq(turns.id, last.id));
  return { sessionId: world.sessionId, attemptId };
}

const inSession = async (ts = ASKED_TS) =>
  createPostgresWaitArmStore(db).armTime(
    await sessionCall(ts),
    {
      id: randomUUID() as WaitId,
      at: { afterMinutes: 10 },
      note: "look at the queue again",
    },
    seoul,
  );

/** What is still to come, in the conversation and in the session. */
async function toCome() {
  const [open] = rowsOf<{ conversation: number; session: number }>(
    await db.execute(sql`
      SELECT (SELECT count(*)::int FROM conversation_follow_ups
          WHERE state IN ('pending', 'held')) AS conversation,
        (SELECT count(*)::int FROM agent_waits
          WHERE target_kind = 'time' AND state <> 'ended') AS session`),
  );
  return open;
}

describe("one message asking to look again", () => {
  test("set in the conversation, the session sets none for it", async () => {
    await inConversation();
    expect(await inSession()).toEqual({
      outcome: "refused",
      reason: "set_in_thread",
    });
    expect(await toCome()).toEqual({ conversation: 1, session: 0 });
  });

  test("turned off by a person, the session does not bring it back", async () => {
    const { followUp } = await inConversation();
    await told().cancelAtomic({
      workspaceId: world.workspaceId,
      target: { id: followUp.id },
      by: { kind: "person", userId: null },
    });
    expect(await inSession()).toMatchObject({ reason: "set_in_thread" });
    expect(await toCome()).toEqual({ conversation: 0, session: 0 });
  });

  test("taken back by the agent to leave it to the session, the session sets it", async () => {
    const { followUp } = await inConversation();
    await told().cancelAtomic({
      workspaceId: world.workspaceId,
      target: { id: followUp.id },
      by: { kind: "agent" },
    });
    expect(await inSession()).toMatchObject({ outcome: "armed" });
    expect(await toCome()).toEqual({ conversation: 0, session: 1 });
  });
});

describe("a later message in the thread", () => {
  test("another time set in the session takes the conversation's place, and names it", async () => {
    const { followUp } = await inConversation();
    expect(await inSession("1700000000.000300")).toMatchObject({
      outcome: "armed",
      replaced: new Date(followUp.dueAt),
    });
    expect(await toCome()).toEqual({ conversation: 0, session: 1 });
  });

  test("another time set in the conversation takes the session's place, and says so", async () => {
    const set = await inSession();
    if (set.outcome !== "armed") throw new Error(set.reason);
    const { replacedNote } = await inConversation("1700000000.000300");
    expect(replacedNote).toContain(set.dueAt.toISOString());
    expect(await toCome()).toEqual({ conversation: 1, session: 0 });
  });

  test("taken back in the session, the conversation's is off too", async () => {
    const { followUp } = await inConversation();
    const call = await sessionCall("1700000000.000300");
    const store = createPostgresWaitArmStore(db);
    expect(await store.takeBackTime(call)).toEqual(new Date(followUp.dueAt));
    expect(await toCome()).toEqual({ conversation: 0, session: 0 });
  });

  test("taken back in the conversation, the session's is off too", async () => {
    await inSession();
    expect(await told().openIn(thread())).toBe(true);
    expect(await told().cancelInSession(thread(), asker())).toBe(true);
    expect(await toCome()).toEqual({ conversation: 0, session: 0 });
    expect(await told().cancelInSession(thread(), asker())).toBe(false);
  });

  test("another person's is neither replaced nor taken back, from either", async () => {
    const other = { kind: "user" as const, id: randomUUID() };
    await inSession();
    expect(await told().cancelInSession(thread(), other)).toBe(false);
    await inConversation("1700000000.000300", other);
    expect(await toCome()).toEqual({ conversation: 1, session: 1 });
    await createPostgresWaitArmStore(db).takeBackTime(
      await sessionCall("1700000000.000400"),
    );
    expect(await toCome()).toEqual({ conversation: 1, session: 0 });
  });
});
