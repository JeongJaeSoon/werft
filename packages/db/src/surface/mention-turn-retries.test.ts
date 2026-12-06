import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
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

test("the tries to tell they wait: mention tries in their queue 10 s or more, none with its input's waiting or retrying line, none unasked or out to a runtime; the waiting line is no part of its try", async () => {
  const at = new Date("2026-12-07T03:00:00.000Z");
  const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  let posted = 0;
  // One try per case: its age at `at`, its queue state, how it was called,
  // and the line its input already has.
  const tryOf = async (c: {
    ageMs: number;
    state?: "queued" | "leased";
    mention?: boolean;
    line?:
      | "mention_wait_notice:"
      | "mention_retry_notice:"
      | "conversation_reply:";
  }) => {
    const turn = conversationTurnIdSchema.parse(randomUUID());
    const input = randomUUID();
    posted += 1;
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
         topic_id, origin, state, requester_kind, requester_id,
         slack_installation_id, created_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7, $8)`,
      [
        turn,
        WORKSPACE,
        AGENT,
        CONVERSATION,
        randomUUID(),
        PERSON,
        INSTALLATION,
        new Date(at.getTime() - c.ageMs).toISOString(),
      ],
    );
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
         state, take_by, take_ms, lease_id, runtime_id, lease_expires_at,
         turn_nonce, turn_ciphertext)
       VALUES ($1, $2, 1, $3, $4, now(), 0, $5, $6, $7, $8, $8)`,
      // A waiting try holds its sealed turn; what it says is not read here.
      c.state === "leased"
        ? [
            turn,
            input,
            randomUUID(),
            "leased",
            randomUUID(),
            randomUUID(),
            at,
            null,
          ]
        : [
            turn,
            input,
            randomUUID(),
            "queued",
            null,
            null,
            null,
            randomBytes(12),
          ],
    );
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, 'T1', 'C1', $3, $4, $5)`,
      [
        WORKSPACE,
        AGENT,
        `100.${posted}`,
        c.mention === false ? "reply" : "mention",
        turn,
      ],
    );
    if (c.line !== undefined) {
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, body, dedupe_key,
           conversation_turn_id)
         VALUES ($1, $2, $3, $4, $5, 'conversation_reply', 'C1', '100.1', '{}',
           $6, $7)`,
        [
          randomUUID(),
          WORKSPACE,
          AGENT,
          randomUUID(),
          INSTALLATION,
          `${c.line}${input}`,
          turn,
        ],
      );
    }
    return turn;
  };
  const waited = await tryOf({ ageMs: 10_000 });
  const older = await tryOf({ ageMs: 60 * 60_000 });
  await tryOf({ ageMs: 9_999 });
  await tryOf({ ageMs: 30_000, state: "leased" });
  await tryOf({ ageMs: 30_000, mention: false });
  const waitLined = await tryOf({
    ageMs: 30_000,
    line: "mention_wait_notice:",
  });
  await tryOf({ ageMs: 30_000, line: "mention_retry_notice:" });
  const answered = await tryOf({
    ageMs: 30_000,
    state: "leased",
    line: "conversation_reply:",
  });

  const retries = createPostgresMentionTurnRetries(db, secret);
  expect(await retries.waitedPast(10_000, 10, at)).toEqual([older, waited]);
  // A line on the wait is no part of the try: one that then ends with no
  // decision is tried again. A row of the try's own (its answer) is.
  expect((await retries.attemptOf(waitLined))?.wentOut).toBe(false);
  expect((await retries.attemptOf(answered))?.wentOut).toBe(true);
  expect(await retries.waitedPast(10_000, 1, at)).toEqual([older]);
});
