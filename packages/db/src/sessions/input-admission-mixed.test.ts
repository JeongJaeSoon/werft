import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationTurnIdSchema } from "@werft-ai/contracts";
import type {
  AcceptSessionInput,
  AppendMessageInput,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  FIRST_TS,
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackOriginAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  slackTask,
  THIRD_TS,
} from "../testing/slack-acceptance.ts";

// The rows the acceptance of a Slack input writes, against the build before
// the session contract lost its Slack fields: during a rolling deploy both
// builds work one database, each reading what the other wrote. The "earlier
// build" lookups below keep that build's conditions (tables, key scope,
// containment), not its whole functions. That both builds write the same
// rows for the same input, and go on from the rows the earlier build wrote
// for a Slack input, is the golden rows' to show (input-admission-order.test.ts).

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

type Stage = SlackAcceptanceStage;
const uow = () => createPostgresSessionUnitOfWork(db);
const LINK = "00000000-0000-4000-8000-0000000006a1";
const TURN = conversationTurnIdSchema.parse(
  "00000000-0000-4000-8000-0000000006a2",
);

async function created(s: Stage, more: Partial<AcceptSessionInput> = {}) {
  const result = await uow().acceptInputAtomic(slackStart(s, more));
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  return result.response.session_id;
}

/** A conversation turn's hand-off of its message to the session. */
const handOff = (
  s: Stage,
  sessionId: string,
  more: Partial<AppendMessageInput> = {},
) =>
  slackReply(s, sessionId, {
    idempotencyKey: `conversation_route:${TURN}`,
    conversationTurnId: TURN,
    origin: slackOriginAt(SECOND_TS, {
      topic: { topicId: s.topicId, engagement: "mention" },
      sources: { direct: [slackPlaceAt(THIRD_TS)], inherited: [] },
      standings: [],
    }),
    ...more,
  });

// The earlier build's replay lookup: the key's row in its scope.
async function earlierReplay(scope: {
  principal: string;
  operation: string;
  resource: string;
  key: string;
}) {
  return rowsOf<{ payload_hash: string; result: unknown }>(
    await db.execute(sql`
      SELECT k.payload_hash, r.result
      FROM idempotency_keys k JOIN receipts r ON r.id = k.receipt_id
      WHERE k.principal = ${scope.principal}
        AND k.operation = ${scope.operation}
        AND k.resource = ${scope.resource}
        AND k.key = ${scope.key}
      LIMIT 1`),
  )[0];
}

// The part of an earlier acceptance a replay reads: the receipt's result and
// the key that names it. Not its turn, nor the receipt's actor and request id,
// which a replay does not read.
async function earlierAcceptance(
  s: Stage,
  input: {
    sessionId: string;
    resource: string;
    key: string;
    payloadHash: string;
    turn: string;
  },
) {
  const receiptId = randomUUID();
  const result = {
    turn_id: input.turn,
    receipt_id: receiptId,
    receipt_status: "accepted" as const,
  };
  await db.execute(sql`
    INSERT INTO receipts (id, owner_id, actor, request_id, operation,
      target_ref, result)
    VALUES (${receiptId}::uuid, ${s.workspaceId}, NULL, NULL,
      'append_message',
      ${JSON.stringify({ session_id: input.sessionId, turn_id: input.turn, request_id: null })}::jsonb,
      ${JSON.stringify(result)}::jsonb)`);
  await db.execute(sql`
    INSERT INTO idempotency_keys (principal, operation, resource, key,
      payload_hash, receipt_id)
    VALUES (${s.workspaceId}, 'append_message', ${input.resource},
      ${input.key}, ${input.payloadHash}, ${receiptId}::uuid)`);
  return result;
}

const turnCount = async (sessionId: string) =>
  rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS n FROM turns WHERE session_id = ${sessionId}::uuid`),
  )[0]?.n;

describe("rows this build writes, read by the earlier build", () => {
  test("a hand-off is found by the earlier build's replay lookup, under the turn's id in the session's hand-off space", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await created(s);
    const handed = await uow().appendInputAtomic(handOff(s, sessionId));
    if (handed.outcome !== "accepted") throw new Error(handed.outcome);
    expect(
      await earlierReplay({
        principal: s.workspaceId,
        operation: "append_message",
        resource: `${sessionId}:conversation_turn`,
        key: TURN,
      }),
    ).toEqual({ payload_hash: "append", result: handed.response });
  });

  test("a reply's turn is found by the earlier build's lookup of the turn a Slack message became", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await created(s);
    expect(
      (await uow().appendInputAtomic(slackReply(s, sessionId))).outcome,
    ).toBe("accepted");
    const place = { team_id: SLACK_TEAM, channel_id: SLACK_CHANNEL };
    const found = async (ts: string) =>
      rowsOf<{ sequence: number }>(
        await db.execute(sql`
          SELECT sequence FROM turns
          WHERE session_id = ${sessionId}::uuid
            AND slack_message @> ${JSON.stringify({ ...place, ts })}::jsonb
          LIMIT 1`),
      )[0]?.sequence;
    expect(await found(FIRST_TS)).toBe(1);
    expect(await found(SECOND_TS)).toBe(2);
  });

  test("a task session made under a link's id is found by the earlier build's lookup of the session made under that key", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await created(s, {
      idempotencyKey: LINK,
      task: slackTask(),
    });
    const [made] = rowsOf<{ session_id: string | null }>(
      await db.execute(sql`
        SELECT r.result->>'session_id' AS session_id
        FROM idempotency_keys k JOIN receipts r ON r.id = k.receipt_id
        WHERE k.principal = ${s.workspaceId} AND k.operation = 'create_session'
          AND k.resource = 'sessions' AND k.key = ${LINK}
        LIMIT 1`),
    );
    expect(made?.session_id).toBe(sessionId);
  });
});

describe("rows the earlier build wrote, gone on from by this build", () => {
  test("a hand-off it accepted is answered as it answered it, whatever key comes with it; another body is a conflict", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await created(s);
    const earlier = await earlierAcceptance(s, {
      sessionId,
      resource: `${sessionId}:conversation_turn`,
      key: TURN,
      payloadHash: "append",
      turn: "2",
    });
    for (const idempotencyKey of [`conversation_route:${TURN}`, "another"]) {
      expect(
        await uow().appendInputAtomic(
          handOff(s, sessionId, { idempotencyKey }),
        ),
      ).toEqual({ outcome: "replayed", response: earlier });
    }
    expect(
      await uow().appendInputAtomic(
        handOff(s, sessionId, { payloadHash: "another" }),
      ),
    ).toEqual({ outcome: "conflict" });
    expect(await turnCount(sessionId)).toBe(1);
  });

  test("a reply it accepted is answered as it answered it", async () => {
    const s = await slackAcceptanceStage(db);
    const sessionId = await created(s);
    const reply = slackReply(s, sessionId);
    const earlier = await earlierAcceptance(s, {
      sessionId,
      resource: sessionId,
      key: reply.idempotencyKey,
      payloadHash: reply.payloadHash,
      turn: "2",
    });
    expect(await uow().appendInputAtomic(reply)).toEqual({
      outcome: "replayed",
      response: earlier,
    });
    expect(await turnCount(sessionId)).toBe(1);
  });
});
