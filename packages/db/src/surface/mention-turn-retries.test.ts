import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationTurnIdSchema } from "@werft-ai/contracts";
import { derivedSecretKey, SecretKey, sealWithKey } from "@werft-ai/platform";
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
