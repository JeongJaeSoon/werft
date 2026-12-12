import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationTurnIdSchema } from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  NOTICE_LOCALE_CASES,
  seedCardRelease,
  seedRequester,
} from "../testing/notice-locale-cases.ts";
import { createPostgresConversationRoutes } from "./conversation-routes.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows a pending route reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const WORKSPACE = randomUUID();
const INSTALLATION = randomUUID();
const AGENT = randomUUID();
const PERSON = randomUUID();
const TEAM = "T1";

// A person's mention in a channel thread, decided to route to a running task.
async function routedMentionTurn(channelId: string) {
  const conversationId = randomUUID();
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', $4, $5)`,
    [conversationId, WORKSPACE, AGENT, TEAM, channelId],
  );
  const topicId = randomUUID();
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
       conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', $5, $6, '100.000001')`,
    [topicId, WORKSPACE, AGENT, conversationId, TEAM, channelId],
  );
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id, decision,
       routed_session_id, slack_installation_id, release_id, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'user', $7, 'route_to_task',
       $8, $6, 'rel-1', now())`,
    [
      turnId,
      WORKSPACE,
      AGENT,
      conversationId,
      topicId,
      INSTALLATION,
      PERSON,
      randomUUID(),
    ],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, $3, $4, '100.000001', 'mention', $5)`,
    [WORKSPACE, AGENT, TEAM, channelId, turnId],
  );
  return turnId;
}

test("a route's line is written in the thread's notice language: the card's, else the requester's, else English", async () => {
  const routes = createPostgresConversationRoutes(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id, status)
     VALUES ($1, $2, 'A0ROUTES', $3, 'pending')`,
    [INSTALLATION, WORKSPACE, TEAM],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, agent_id, app_id, client_id, kind,
       state, redirect_url)
     VALUES ($1, $2, $3, 'A0ROUTES', '1.2', 'agent', 'created',
       'https://console.example/r')`,
    [randomUUID(), WORKSPACE, AGENT],
  );
  const said: string[] = [];
  for (const [at, one] of NOTICE_LOCALE_CASES.entries()) {
    await seedCardRelease(client, {
      releaseId: "rel-1",
      agentId: AGENT,
      card: one.card,
    });
    await seedRequester(client, { userId: PERSON, locale: one.requester });
    const turnId = await routedMentionTurn(`C${at}`);
    const route = await routes.pending(turnId);
    if (route === null) throw new Error("no route");
    await routes.settle(route, "refused", "taskNoRight", null);
    const { rows } = await client.query<{ body: { locale: string } }>(
      "SELECT body FROM slack_outbox WHERE conversation_turn_id = $1",
      [turnId],
    );
    said.push(rows[0]?.body.locale ?? "no row");
  }
  expect(said).toEqual(NOTICE_LOCALE_CASES.map((one) => one.expected));
});

test("a route reads its mention turn's trace context; a turn written with none reads null", async () => {
  const routes = createPostgresConversationRoutes(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const traced = await routedMentionTurn("C1");
  const traceparent = `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
  await client.query(
    "UPDATE conversation_turns SET trace_context = $1 WHERE id = $2",
    [traceparent, traced],
  );
  const untraced = await routedMentionTurn("C2");
  expect((await routes.pending(traced))?.traceContext).toBe(traceparent);
  expect((await routes.pending(untraced))?.traceContext).toBeNull();
});
