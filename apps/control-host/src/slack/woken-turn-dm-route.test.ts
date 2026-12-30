// A turn of the DM's talk that an agent's hand-back woke, handed on to work the
// person has open already: what goes along with it. The stores and the pass are
// the real ones.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTurnId,
  type HandoffId,
  scopesForRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { FOLLOW_UP_TEAM } from "@werft-ai/db/testing/follow-ups";
import { callerFor, sourceSetOf, storedSourceSet } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  type ThreadHandoffs,
  threadHandoffs,
} from "../testing/thread-handoffs.ts";
import { type WokenTurnWorld, wokenTurnWorld } from "../testing/woken-turns.ts";

const DM = "D0ASKER";
const FACT = "the plan is due in May";

let w: WokenTurnWorld;
let h: ThreadHandoffs;
let receiver: string;

beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  h = await threadHandoffs(w);
  receiver = await h.receiver();
}, 60_000);

afterEach(async () => {
  await w.client.close();
});

const sql = <Row>(text: string, ...values: unknown[]) =>
  w.client.query<Row>(text, values);

/** The person's own open work with the agent, begun before any of the talk. */
async function openWork(): Promise<string> {
  const { session_id } = await h.sessions.createSession(
    callerFor(
      {
        kind: "user",
        id: w.person.userId,
        workspace_id: w.world.workspaceId,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    {
      idempotencyKey: randomUUID(),
      body: { agent_id: w.world.agentId, message: "write the plan" },
      shareScope: "private",
    },
  );
  return session_id;
}

/** The talk's turn the hand-back woke, which hands it on to `sessionId`. */
async function wokenFor(sessionId: string): Promise<ConversationTurnId> {
  const { workspaceId, agentId } = w.world;
  const conversations = schema.createPostgresConversationStore(w.db);
  const dm = await conversations.findOrCreateConversation({
    kind: "dm",
    workspaceId,
    agentId,
    personUserId: w.person.userId,
  });
  const topicId = await conversations.findOrCreateFloorTopic(dm.id, {
    teamId: FOLLOW_UP_TEAM,
    channelId: DM,
  });
  await sql(
    "UPDATE surface_bindings SET surface_kind = 'dm', external_surface_id = NULL",
  );
  const { turnId } = await w.askedTurn(topicId);
  await sql(
    `UPDATE conversation_turns SET conversation_id = $2,
       slack_subject = slack_subject #- '{subject,surface,channel_id}'
     WHERE id = $1`,
    turnId,
    dm.id,
  );
  await sql("UPDATE conversation_engagements SET channel_id = $1", DM);
  await sql(
    `INSERT INTO conversation_topic_summaries (id, topic_id, text, from_at)
     VALUES ($1, $2, $3, now())`,
    randomUUID(),
    topicId,
    FACT,
  );
  h.now.sharing = null;
  await h.within(turnId, async (held) =>
    expect(
      await h.handOff(held, receiver, { request: "List what is due." }),
    ).toMatchObject({ isError: false }),
  );
  await w.answered(turnId);
  await h.apiPass();
  const [given] = await h.given();
  await h.done(given?.id as HandoffId, `As ${FACT}, file by April.`);
  await h.apiPass();
  await h.wakes();
  const woken = await w.runNext({
    tool: "route_to_task",
    task_id: sessionId,
    reason: "it belongs to the plan",
  } as Parameters<typeof w.runNext>[0]);
  // As those of an agent that has no memory are handed out.
  await sql("UPDATE conversation_turns SET memory_folder_ids = '{}'");
  return woken.turnId;
}

/** The work's last message, and whose the work stays. */
async function reached(sessionId: string) {
  const { rows } = await sql<{
    message: string;
    sources: unknown;
    stays_private: boolean;
  }>(
    `SELECT t.message, t.sources, s.stays_private
     FROM turns t JOIN sessions s ON s.id = t.session_id
     WHERE t.session_id = $1 ORDER BY t.sequence DESC LIMIT 1`,
    sessionId,
  );
  const [row] = rows;
  if (row === undefined) throw new Error("no work");
  return row;
}

test("[보안] work a woken turn is handed on to with the talk's notes among what it held stays its person's own", async () => {
  const sessionId = await openWork();
  expect((await reached(sessionId)).stays_private).toBe(false);
  await wokenFor(sessionId);
  await w.endings();
  expect(await reached(sessionId)).toMatchObject({
    message: expect.stringContaining(FACT),
    stays_private: true,
  });
}, 60_000);

test("[보안] a woken turn hands on every post of what it held, and leaves the work as it is", async () => {
  const sessionId = await openWork();
  const turnId = await wokenFor(sessionId);
  const ts = w.nextTs();
  await sql(
    "UPDATE conversation_turns SET told = $2 WHERE id = $1",
    turnId,
    JSON.stringify({
      sources: storedSourceSet({
        direct: [
          {
            inputId: null,
            place: { teamId: FOLLOW_UP_TEAM, channelId: DM, ts },
          },
        ],
        inherited: [],
        overflow: false,
      }),
      notes: false,
    }),
  );
  await w.endings();
  const work = await reached(sessionId);
  expect(work.message).toContain(FACT);
  expect(work.stays_private).toBe(false);
  expect(
    sourceSetOf(work.sources).inherited.map((key) => key.place?.ts),
  ).toContain(ts);
}, 60_000);
