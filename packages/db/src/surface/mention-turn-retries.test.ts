import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationTurnIdSchema,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  derivedSecretKey,
  PERSON_TURN_TAKE_MS,
  SecretKey,
  sealWithKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresMentionTurnRetries } from "./mention-turn-retries.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows a next try is read from; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const WORKSPACE = "00000000-0000-4000-8000-0000000008a1";
const INSTALLATION = "00000000-0000-4000-8000-0000000008a2";
const AGENT = "00000000-0000-4000-8000-0000000008a3";
const PERSON = "00000000-0000-4000-8000-0000000008a4";
const CONVERSATION = "00000000-0000-4000-8000-0000000008a5";
const TOPIC = "00000000-0000-4000-8000-0000000008a6";
const INPUT = "00000000-0000-4000-8000-0000000008a7";
const TURN = conversationTurnIdSchema.parse(
  "00000000-0000-4000-8000-0000000008a8",
);

test("a mention's next try is read with its turn's install, its message, its requester and its kept text", async () => {
  const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id,
       conversation_rollout)
     VALUES ($1, $2, 'notes', 'Notes', $3, 'on')`,
    [AGENT, WORKSPACE, PERSON],
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id,
       slack_installation_id, release_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7, 'rel-1')`,
    [TURN, WORKSPACE, AGENT, CONVERSATION, TOPIC, PERSON, INSTALLATION],
  );
  const kept = sealWithKey(
    derivedSecretKey(secret, "conversation-turn-queue"),
    Buffer.from(`conversation_turn_queue|${TURN}`, "utf8"),
    JSON.stringify({ input: { text: "deploy the docs" } }),
  );
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until)
     VALUES ($1, $2, 2, $3, 'queued', now(), 0, $4, $5,
       now() + interval '1 hour')`,
    [TURN, INPUT, TOPIC, kept.nonce, kept.ciphertext],
  );
  await client.query(
    `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
       channel_id, ts, kind, conversation_turn_id)
     VALUES ($1, $2, 'T1', 'C1', '100.000200', 'mention', $3)`,
    [WORKSPACE, AGENT, TURN],
  );

  const retries = createPostgresMentionTurnRetries(db, secret);
  const request: unknown = await retries.requestOf(TURN);
  expect(request).toEqual({
    workspaceId: "00000000-0000-4000-8000-0000000008a1",
    agentId: "00000000-0000-4000-8000-0000000008a3",
    conversationId: "00000000-0000-4000-8000-0000000008a5",
    topicId: "00000000-0000-4000-8000-0000000008a6",
    installationId: "00000000-0000-4000-8000-0000000008a2",
    message: { teamId: "T1", channelId: "C1", ts: "100.000200" },
    requesterUserId: "00000000-0000-4000-8000-0000000008a4",
    text: "deploy the docs",
    surfaceSubject: null,
    inputId: "00000000-0000-4000-8000-0000000008a7",
    attempt: 2,
  });
});

const TAKE_BY = new Date("2026-12-07T03:30:00.000Z");
const MINUTE_MS = 60_000;

/**
 * A mention's try its queue ended: queued to wait `takeMs` up to TAKE_BY,
 * ended `endedMs` after TAKE_BY for `reason`, in `topic`'s thread.
 */
async function endedTry(c: {
  takeMs: number;
  endedMs?: number;
  reason: string;
  topic?: string;
  /** Whether the mention is still this try's; a next try's otherwise. */
  mention?: boolean;
}) {
  const turn = conversationTurnIdSchema.parse(randomUUID());
  const topic = c.topic ?? randomUUID();
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id,
       slack_installation_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7)`,
    [turn, WORKSPACE, AGENT, CONVERSATION, topic, PERSON, INSTALLATION],
  );
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, priority_class, requester_kind, requester_id,
       outcome, ended_at)
     VALUES ($1, $2, 1, $3, 'ended', $4, $5, 'called', 'user', $6, $7, $8)`,
    [
      turn,
      randomUUID(),
      topic,
      TAKE_BY,
      c.takeMs,
      PERSON,
      JSON.stringify({ outcome: "failed", reason: c.reason }),
      new Date(TAKE_BY.getTime() + (c.endedMs ?? 0)),
    ],
  );
  if (c.mention !== false) {
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, 'T1', 'C1', $3, 'mention', $4)`,
      [WORKSPACE, AGENT, `100.${randomBytes(3).readUIntBE(0, 3)}`, turn],
    );
  }
  return turn;
}

/** A thread of the agent's Slack app to tell lines in. */
async function threadOf() {
  const topic = randomUUID();
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id,
       conversation_id, conversation_kind, slack_team_id, slack_channel_id,
       slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', 'T1', 'C1', '100.1')`,
    [topic, WORKSPACE, AGENT, CONVERSATION],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, 'A0EXPIRED', 'T1')`,
    [INSTALLATION, WORKSPACE],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       redirect_url)
     VALUES ($1, $2, 'agent', $3, 'creating', 'A0EXPIRED', 'https://example.test')`,
    [randomUUID(), WORKSPACE, AGENT],
  );
  return topic;
}

const retriesOf = () =>
  createPostgresMentionTurnRetries(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );

test("a try is read as waited out only when it ended untaken at or past its take time and that time was a mention's: not one ended at a lease, not one queued for 30 s, not one a runtime reported", async () => {
  const waitedOut = async (c: Parameters<typeof endedTry>[0]) =>
    (await retriesOf().attemptOf(await endedTry(c)))?.waitedOut;
  const P = PERSON_TURN_TAKE_MS;

  expect(await waitedOut({ takeMs: P, reason: "not_taken" })).toBe(true);
  expect(
    await waitedOut({ takeMs: P, endedMs: MINUTE_MS, reason: "not_taken" }),
  ).toBe(true);
  // Untaken at a lease, its seal opened by no key: before its take time.
  expect(
    await waitedOut({
      takeMs: P,
      endedMs: -15 * MINUTE_MS,
      reason: "not_taken",
    }),
  ).toBe(false);
  // Queued for 30 s, as an older slack role queues a mention.
  expect(await waitedOut({ takeMs: 30_000, reason: "not_taken" })).toBe(false);
  expect(await waitedOut({ takeMs: P, reason: "engine_failed" })).toBe(false);
  expect(await waitedOut({ takeMs: P, reason: "lease_expired" })).toBe(false);
});

test("the line to call again is the try's one last line, keyed as its answer would be: written once, and silent for a try a stop ended or whose mention moved on", async () => {
  const topic = await threadOf();
  const retries = retriesOf();
  const waited = await endedTry({
    takeMs: PERSON_TURN_TAKE_MS,
    reason: "not_taken",
    topic,
  });
  const stopped = await endedTry({
    takeMs: PERSON_TURN_TAKE_MS,
    reason: "emergency_stopped",
    topic,
  });
  const moved = await endedTry({
    takeMs: PERSON_TURN_TAKE_MS,
    reason: "not_taken",
    topic,
    mention: false,
  });

  expect(await retries.tell(waited, "expired")).toBe("enqueued");
  expect(await retries.tell(waited, "expired")).toBe("duplicate");
  expect(await retries.tell(stopped, "expired")).toBe("silent");
  expect(await retries.tell(moved, "expired")).toBe("silent");
  const rows = await client.query<{ dedupe_key: string; body: unknown }>(
    "SELECT dedupe_key, body FROM slack_outbox",
  );
  expect(rows.rows).toEqual([
    {
      dedupe_key: `conversation_reply:${waited}`,
      body: {
        text: SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].mentionExpired,
        locale: DEFAULT_USER_LOCALE,
      },
    },
  ]);
});
