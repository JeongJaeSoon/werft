import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import { derivedSecretKey, SecretKey, sealWithKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  endWaitingDmTries,
  stopChannelConversationTurns,
} from "../conversations/channel-turn-stops.ts";
import {
  createPostgresConversationTurnQueue,
  forgetUnansweredInputs,
  keepUnansweredInput,
  keptTurnRequest,
  UNANSWERED_INPUT_KEPT_DAYS,
} from "../conversations/conversation-turn-queue.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the queue rows and the inputs they point at; foreign keys are not
  // under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const NOW = new Date("2026-12-20T03:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const workspace = randomUUID();
const agent = randomUUID();
const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

/**
 * A Slack mention's try: its turn, its input (a message at `ts`) and its
 * queue row in `state`, its sealed input kept until `keptUntil` when ended.
 */
async function tryOf(c: {
  state: "queued" | "ended";
  createdAt?: Date;
  endedAt?: Date;
  keptUntil?: Date;
  ts?: string;
  channel?: string;
  dm?: boolean;
  /** Another try in a conversation this one joins: a channel has just one. */
  conversation?: string;
}): Promise<ConversationTurnId> {
  const turn = conversationTurnIdSchema.parse(randomUUID());
  const channel =
    c.channel ?? `C${randomBytes(4).toString("hex").toUpperCase()}`;
  const ts = c.ts ?? `${Math.floor(Date.now() / 1000)}.${randomInt(1e6)}`;
  const conversation = c.conversation ?? randomUUID();
  const topic = randomUUID();
  const input = randomUUID();
  if (c.conversation === undefined)
    await client.query(
      c.dm === true
        ? `INSERT INTO conversations (id, workspace_id, agent_id, kind,
           person_user_id)
         VALUES ($1, $2, $3, 'dm', $4)`
        : `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id,
           channel_id)
         VALUES ($1, $2, $3, 'channel', 'T1', $4)`,
      [conversation, workspace, agent, c.dm === true ? randomUUID() : channel],
    );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id,
       slack_installation_id, release_id, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', $6, 'slack_user', 'U1', $7, 'rel-1',
       $8::timestamptz)`,
    [
      turn,
      workspace,
      agent,
      conversation,
      topic,
      c.state === "queued" ? "running" : "no_decision",
      randomUUID(),
      c.state === "queued" ? null : (c.endedAt ?? NOW).toISOString(),
    ],
  );
  await client.query(
    `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
       slack_team_id, slack_channel_id, slack_ts, requester_kind, requester_id,
       turn_id)
     VALUES ($1, $2, $3, $4, 1, 'T1', $5, $6, 'slack_user', 'U1', 1)`,
    [input, workspace, agent, topic, channel, ts],
  );
  const created = (c.createdAt ?? NOW).toISOString();
  await client.query(
    `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
       state, take_by, take_ms, turn_nonce, turn_ciphertext, input_kept_until,
       outcome, ended_at, created_at)
     VALUES ($1, $2, 1, $3, $4, $5::timestamptz, 0, $6, $7, $8::timestamptz,
       $9::jsonb, $10::timestamptz, $5::timestamptz)`,
    [
      turn,
      input,
      topic,
      c.state,
      created,
      randomBytes(24),
      randomBytes(48),
      c.state === "ended" ? (c.keptUntil ?? NOW).toISOString() : null,
      c.state === "ended"
        ? JSON.stringify({ outcome: "failed", reason: "runtime_failed" })
        : null,
      c.state === "ended" ? (c.endedAt ?? created) : null,
    ],
  );
  return turn;
}

/** A try given up unanswered at `at`. */
async function givenUp(
  at: Date,
  c: {
    ts?: string;
    channel?: string;
    dm?: boolean;
    conversation?: string;
  } = {},
): Promise<ConversationTurnId> {
  const turn = await tryOf({
    state: "ended",
    endedAt: at,
    keptUntil: new Date(at.getTime() + HOUR_MS),
    ...c,
  });
  await keepUnansweredInput(db, turn, at);
  return turn;
}

async function rowOf(turn: ConversationTurnId) {
  const { rows } = await client.query<{
    sealed: boolean;
    kept_until: Date | null;
    unanswered_at: Date | null;
  }>(
    `SELECT turn_ciphertext IS NOT NULL AND turn_nonce IS NOT NULL AS sealed,
       input_kept_until AS kept_until, input_unanswered_at AS unanswered_at
     FROM conversation_turn_queue WHERE turn_id = $1`,
    [turn],
  );
  const [row] = rows;
  return {
    sealed: row?.sealed,
    keptUntil: row?.kept_until?.toISOString() ?? null,
    unansweredAt: row?.unanswered_at?.toISOString() ?? null,
  };
}

describe("a message given up unanswered", () => {
  test("is kept 7 days from when it was given up, as UNANSWERED_INPUT_KEPT_DAYS says, its input sealed as it was", async () => {
    expect(UNANSWERED_INPUT_KEPT_DAYS).toBe(7);
    const turn = await givenUp(NOW);

    expect(await rowOf(turn)).toEqual({
      sealed: true,
      keptUntil: "2026-12-27T03:00:00.000Z",
      unansweredAt: "2026-12-20T03:00:00.000Z",
    });
  });

  test("is kept once: given up again later, its days still run from the first", async () => {
    const turn = await givenUp(NOW);

    await keepUnansweredInput(db, turn, new Date(NOW.getTime() + DAY_MS));

    expect(await rowOf(turn)).toMatchObject({
      keptUntil: "2026-12-27T03:00:00.000Z",
      unansweredAt: "2026-12-20T03:00:00.000Z",
    });
  });

  test("a try whose input is already gone is not marked kept", async () => {
    const turn = await tryOf({ state: "ended" });
    await client.query(
      `UPDATE conversation_turn_queue SET turn_nonce = NULL,
         turn_ciphertext = NULL, input_kept_until = NULL WHERE turn_id = $1`,
      [turn],
    );

    await keepUnansweredInput(db, turn, NOW);

    expect(await rowOf(turn)).toEqual({
      sealed: false,
      keptUntil: null,
      unansweredAt: null,
    });
  });

  test("is read by no try after it: a next try finds no kept request", async () => {
    // Its input sealed as a lease seals it, kept an hour by the database's
    // clock: a next try reads it until it is given up.
    const turn = await tryOf({
      state: "ended",
      keptUntil: new Date(Date.now() + HOUR_MS),
    });
    const sealed = sealWithKey(
      derivedSecretKey(secret, "conversation-turn-queue"),
      Buffer.from(`conversation_turn_queue|${turn}`, "utf8"),
      JSON.stringify({ input: { text: "deploy the docs" } }),
    );
    await client.query(
      `UPDATE conversation_turn_queue SET turn_nonce = $2, turn_ciphertext = $3
       WHERE turn_id = $1`,
      [turn, sealed.nonce, sealed.ciphertext],
    );
    expect(await keptTurnRequest(db, secret, turn)).toBe("deploy the docs");

    await keepUnansweredInput(db, turn, new Date());

    expect(await keptTurnRequest(db, secret, turn)).toBeNull();
    expect((await rowOf(turn)).sealed).toBe(true);
  });
});

describe("the pass that lets go of unanswered inputs past their keep", () => {
  test("keeps one given up 6 days 23 hours ago and lets go of one given up 7 days and a second ago: 1 let go", async () => {
    const young = await givenUp(ago(7 * DAY_MS - HOUR_MS));
    const old = await givenUp(ago(7 * DAY_MS + 1_000));

    expect(await forgetUnansweredInputs(db, NOW, 10)).toBe(1);

    expect(await rowOf(young)).toEqual({
      sealed: true,
      keptUntil: "2026-12-20T04:00:00.000Z",
      unansweredAt: "2026-12-13T04:00:00.000Z",
    });
    expect(await rowOf(old)).toEqual({
      sealed: false,
      keptUntil: null,
      unansweredAt: null,
    });
    // Run again, nothing more goes.
    expect(await forgetUnansweredInputs(db, NOW, 10)).toBe(0);
  });

  test("lets one go exactly 7 days after it was given up", async () => {
    const turn = await givenUp(ago(7 * DAY_MS));

    expect(await forgetUnansweredInputs(db, NOW, 10)).toBe(1);
    expect((await rowOf(turn)).sealed).toBe(false);
  });

  test("leaves a message not judged yet, 8 days on: one still queued, and an ended try not given up whose keep ran out", async () => {
    const queued = await tryOf({ state: "queued", createdAt: ago(8 * DAY_MS) });
    const waiting = await tryOf({
      state: "ended",
      createdAt: ago(8 * DAY_MS),
      endedAt: ago(8 * DAY_MS),
      keptUntil: ago(8 * DAY_MS - HOUR_MS),
    });

    expect(await forgetUnansweredInputs(db, NOW, 10)).toBe(0);

    expect(await rowOf(queued)).toEqual({
      sealed: true,
      keptUntil: null,
      unansweredAt: null,
    });
    expect(await rowOf(waiting)).toEqual({
      sealed: true,
      keptUntil: "2026-12-12T04:00:00.000Z",
      unansweredAt: null,
    });
  });

  test("lets go of at most `limit` a pass", async () => {
    for (let n = 0; n < 3; n++) await givenUp(ago(8 * DAY_MS));

    expect(await forgetUnansweredInputs(db, NOW, 2)).toBe(2);
    expect(await forgetUnansweredInputs(db, NOW, 2)).toBe(1);
  });

  test("the queue's own sweep leaves an unanswered input past its keep to this pass, and lets go of another kept input past its hour", async () => {
    const unanswered = await givenUp(ago(8 * DAY_MS));
    const other = await tryOf({
      state: "ended",
      endedAt: ago(2 * HOUR_MS),
      keptUntil: ago(HOUR_MS),
    });

    await createPostgresConversationTurnQueue(db, secret).outcome(other, NOW);

    expect((await rowOf(unanswered)).sealed).toBe(true);
    expect((await rowOf(other)).sealed).toBe(false);
    expect(await forgetUnansweredInputs(db, NOW, 10)).toBe(1);
  });
});

describe("an unanswered input and what else lets inputs go", () => {
  test("a message Slack deleted has its unanswered input let go at once; another message's stays", async () => {
    const deletedTs = "1765000000.000100";
    const deleted = await givenUp(NOW, { ts: deletedTs, channel: "CDEL" });
    const kept = await givenUp(NOW, {
      ts: "1765000000.000200",
      channel: "CKEEP",
    });

    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: workspace,
      teamId: "T1",
      channelId: "CDEL",
      ts: deletedTs,
      at: NOW,
    });

    expect(await rowOf(deleted)).toEqual({
      sealed: false,
      keptUntil: null,
      unansweredAt: null,
    });
    expect((await rowOf(kept)).sealed).toBe(true);
  });

  test("turning one-to-one conversations off ends a DM try waiting for its next try, not one already given up unanswered", async () => {
    const unanswered = await givenUp(NOW, { dm: true });
    const waiting = await tryOf({
      state: "ended",
      dm: true,
      keptUntil: new Date(NOW.getTime() + HOUR_MS),
    });

    const ended = await endWaitingDmTries(db, agent, "dm_turned_off");

    expect(ended).toEqual([waiting]);
    expect(await rowOf(unanswered)).toMatchObject({
      sealed: true,
      unansweredAt: "2026-12-20T03:00:00.000Z",
    });
  });

  test("stopping a channel ends a mention try waiting for its next try, not one already given up unanswered", async () => {
    const channel = "CSTOP";
    const unanswered = await givenUp(NOW, { channel });
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM conversations WHERE channel_id = $1`,
      [channel],
    );
    const waiting = await tryOf({
      state: "ended",
      channel,
      conversation: rows[0]?.id,
      keptUntil: new Date(NOW.getTime() + HOUR_MS),
    });

    await stopChannelConversationTurns(
      db,
      { workspaceId: workspace, agentId: agent, channelId: channel },
      sql`${"T1"}`,
    );

    expect((await rowOf(waiting)).sealed).toBe(false);
    expect(await rowOf(unanswered)).toEqual({
      sealed: true,
      keptUntil: "2026-12-27T03:00:00.000Z",
      unansweredAt: "2026-12-20T03:00:00.000Z",
    });
  });

  test("a message Slack deleted leaves the unanswered input of a message with the same ts in another channel of the team", async () => {
    const ts = "1765000000.000300";
    const deleted = await givenUp(NOW, { ts, channel: "CDELSAME" });
    const sameTs = await givenUp(NOW, { ts, channel: "COTHERSAME" });

    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: workspace,
      teamId: "T1",
      channelId: "CDELSAME",
      ts,
      at: NOW,
    });

    expect((await rowOf(deleted)).sealed).toBe(false);
    expect(await rowOf(sameTs)).toEqual({
      sealed: true,
      keptUntil: "2026-12-27T03:00:00.000Z",
      unansweredAt: "2026-12-20T03:00:00.000Z",
    });
  });
});
