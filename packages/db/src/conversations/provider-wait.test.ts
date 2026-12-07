import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_MODEL_CALL_LIMIT,
  type ConversationCallId,
  type ConversationInputId,
  type ConversationTurnId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationInputIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  conversationCallReserve,
  hashConversationCallToken,
  PROVIDER_REQUEST_BYTES_A_TOKEN,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { keepProviderThrottle } from "../limits/provider-throttles.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresMentionTurnRetries } from "../surface/mention-turn-retries.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import {
  countedTries,
  createPostgresConversationTurnQueue,
} from "./conversation-turn-queue.ts";
import { askProviderLineFor, createProviderLine } from "./provider-line-ask.ts";

// A conversation turn's try that waits on its provider: what marks it, what
// ends the mark, and what its input and its turn then count.

const connectionId = "conn-wait";
const MODEL = "claude-haiku-5";
const LIMITS = { model: MODEL, maxTokens: 256, maxRequestBytes: 4_096 };

let client: PGlite;
let db: Database;
let fixture: Awaited<ReturnType<typeof conversationTurnQueueFixture>>;
let base: Awaited<ReturnType<typeof fixture.turn>>;
const secret = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  fixture = await conversationTurnQueueFixture(db);
  base = await fixture.turn();
}, 60_000);

afterEach(async () => {
  await client.close();
});

const held = () =>
  keepProviderThrottle(db, {
    connectionId,
    model: MODEL,
    retryAfterSeconds: 30,
  });

/** A turn with a permit, queued as the `attempt`th try of `inputId`. */
async function tryOf(inputId: ConversationInputId, attempt: number) {
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  const plain = `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}${randomUUID()}`;
  const tokenHash = hashConversationCallToken(plain);
  const issued = await createPostgresConversationCalls(
    db,
  ).issueTurnPermitAtomic({
    turnId,
    tokenHash,
    workspaceId: base.scope.workspace_id,
    agentId: base.scope.agent_id,
    conversationId: base.scope.conversation_id,
    topicId: base.scope.topic_id,
    requester: { kind: "operator", id: "ops@host" },
    releaseId: null,
    root: { kind: "key", keyKind: "operator", createdByUserId: null },
    connectionId,
    path: "/v1/messages",
    ...LIMITS,
    callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
    ttlMs: 180_000,
  });
  if (issued.outcome !== "issued") throw new Error(issued.outcome);
  const now = new Date();
  await createPostgresConversationTurnQueue(db, secret()).enqueue(
    { ...base, turn_id: turnId },
    {
      inputId,
      attempt,
      priorityClass: "called",
      requester: { kind: "user", id: "U0WAIT" },
      takeBy: new Date(now.getTime() + 30_000),
      now,
    },
  );
  return { turnId, tokenHash };
}

const newInput = () => conversationInputIdSchema.parse(randomUUID());
const asks = (tokenHash: Uint8Array) =>
  askProviderLineFor(db, { turnPermitTokenHash: tokenHash }, randomUUID());

/** One call of the permit's turn, granted or not. */
async function call(tokenHash: Uint8Array) {
  const exchangeId = randomUUID();
  const callId = conversationCallIdSchema.parse(randomUUID());
  const granted = await createPostgresConversationCalls(
    db,
  ).authorizeTurnCallAtomic({
    tokenHash,
    exchangeId,
    callId,
    reserveFor: () => ({
      reserve: conversationCallReserve(LIMITS),
      unmetered: false,
      pricedBy: "table",
    }),
  });
  return { outcome: granted.outcome, exchangeId, callId };
}

/** The call's report, as the proxy sends one for an answer with no usage. */
async function ended(of: { callId: ConversationCallId; exchangeId: string }) {
  const settled = await createPostgresConversationCalls(db).settleAtomic({
    ...of,
    usage: {
      model: MODEL,
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      speed: "standard",
      inferenceGeo: "unknown",
      webSearchRequests: 0,
      webFetchRequests: 0,
      codeExecutionRequests: 0,
      estimated: false,
    },
    priceFor: () => ({ costUsd: 0, pricedBy: "table" }),
  });
  expect(settled.outcome).toBe("settled");
}

/** The provider answered the call 429; `askedAgain` as the proxy reports it. */
const answered429 = (
  of: { callId: ConversationCallId; exchangeId: string },
  askedAgain: boolean,
) =>
  createProviderLine(db).recordThrottle({
    call: { conversationCallId: of.callId },
    model: MODEL,
    retryAfterSeconds: 1,
    exchangeId: of.exchangeId,
    askedAgain,
  });

async function counted(inputId: ConversationInputId, attempt: number) {
  const [row] = rowsOf<{ counted: number }>(
    await db.execute(
      sql`SELECT ${countedTries(sql`${inputId}::uuid`, sql`${attempt}::int`)} AS counted`,
    ),
  );
  return row?.counted;
}

const attemptOf = (turnId: ConversationTurnId) =>
  createPostgresMentionTurnRetries(db, secret()).attemptOf(turnId);

describe("a conversation turn's try that waits on its provider", () => {
  test("tries that each ended told to wait their turn in the provider's line are no tries of their input, however many; one whose call went is", async () => {
    await held();
    const inputId = newInput();
    let last = await tryOf(inputId, 1);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      if (attempt > 1) last = await tryOf(inputId, attempt);
      expect((await asks(last.tokenHash)).go).toBe(false);
    }
    expect(await counted(inputId, 5)).toBe(0);
    expect(await attemptOf(last.turnId)).toMatchObject({
      attempt: 5,
      counted: 0,
      waitedOnProvider: true,
    });

    // The wait over, the try's call goes: it is a try like any other.
    await db.execute(
      sql`UPDATE provider_throttles SET throttled_until = now() - interval '1 minute', probe_out_at = NULL`,
    );
    expect((await asks(last.tokenHash)).go).toBe(true);
    expect((await call(last.tokenHash)).outcome).toBe("ok");
    expect(await counted(inputId, 5)).toBe(1);
    expect(await attemptOf(last.turnId)).toMatchObject({
      counted: 1,
      waitedOnProvider: false,
    });
  });

  test("a try whose call its provider answered 429 is none of its input's either, until a call of it goes", async () => {
    const inputId = newInput();
    const first = await tryOf(inputId, 1);
    const sent = await call(first.tokenHash);
    expect(sent.outcome).toBe("ok");
    expect(await counted(inputId, 1)).toBe(1);

    await answered429(sent, false);
    await ended(sent);

    expect(await counted(inputId, 1)).toBe(0);
    expect(await attemptOf(first.turnId)).toMatchObject({
      waitedOnProvider: true,
      callInFlight: false,
    });
    expect((await call(first.tokenHash)).outcome).toBe("ok");
    expect(await counted(inputId, 1)).toBe(1);
  });

  test("tries that each ended on their provider's 429 are no tries of their input, however many: a fourth is not past what an input gets", async () => {
    const inputId = newInput();
    let last = await tryOf(inputId, 1);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      if (attempt > 1) last = await tryOf(inputId, attempt);
      const sent = await call(last.tokenHash);
      expect([attempt, sent.outcome]).toEqual([attempt, "ok"]);
      await answered429(sent, false);
      await ended(sent);
    }
    expect(await counted(inputId, 4)).toBe(0);
    expect(await attemptOf(last.turnId)).toMatchObject({
      attempt: 4,
      counted: 0,
      waitedOnProvider: true,
      callInFlight: false,
    });
  });

  test("calls the proxy asked again are left out of the turn's count: more of them than a turn may make refuse no call of it", async () => {
    const { tokenHash } = await tryOf(newInput(), 1);
    for (
      let round = 0;
      round < CONVERSATION_TURN_MODEL_CALL_LIMIT + 3;
      round += 1
    ) {
      const sent = await call(tokenHash);
      expect([round, sent.outcome]).toEqual([round, "ok"]);
      await answered429(sent, true);
      await ended(sent);
    }
    const sent = await call(tokenHash);
    expect(sent.outcome).toBe("ok");
  });

  test("a call asked again and reported so twice is left out once, and a 429 the engine was handed counts: the turn's last call is still its last", async () => {
    const { tokenHash } = await tryOf(newInput(), 1);
    const caught = await call(tokenHash);
    await answered429(caught, true);
    await answered429(caught, true);
    await ended(caught);
    const handed = await call(tokenHash);
    await answered429(handed, false);
    await ended(handed);
    for (let made = 2; made <= CONVERSATION_TURN_MODEL_CALL_LIMIT; made += 1) {
      const sent = await call(tokenHash);
      expect([made, sent.outcome]).toEqual([made, "ok"]);
      await ended(sent);
    }

    expect((await call(tokenHash)).outcome).toBe("turn_limited");
  });

  test("a waiting try whose call is larger than all its provider gives in a minute ends on that: a counted try, not one that waits, and the try behind it goes", async () => {
    const minuteInputTokens = 50_000;
    await keepProviderThrottle(db, {
      connectionId,
      model: MODEL,
      retryAfterSeconds: 30,
      minuteInputTokens,
    });
    const inputId = newInput();
    const large = await tryOf(inputId, 1);
    expect((await asks(large.tokenHash)).go).toBe(false);
    await db.execute(
      sql`UPDATE provider_call_line SET waiting_since = now() - interval '30 seconds'`,
    );
    const behind = await tryOf(newInput(), 1);
    expect((await asks(behind.tokenHash)).go).toBe(false);
    await db.execute(
      sql`UPDATE provider_throttles SET throttled_until = now() - interval '1 second'`,
    );
    expect((await asks(behind.tokenHash)).go).toBe(false);

    // Asked again with the bytes of its text, none of it marked for the cache.
    expect(
      await askProviderLineFor(
        db,
        { turnPermitTokenHash: large.tokenHash },
        randomUUID(),
        minuteInputTokens * PROVIDER_REQUEST_BYTES_A_TOKEN + 1,
      ),
    ).toEqual({ go: false, tooLarge: true });

    expect(await counted(inputId, 1)).toBe(1);
    expect(await attemptOf(large.turnId)).toMatchObject({
      callTooLarge: true,
      waitedOnProvider: false,
    });
    expect((await asks(behind.tokenHash)).go).toBe(true);
  });

  test("a try whose call its provider answered as too large ends on that, whatever marks the call carried; its turn's other tries do not", async () => {
    const inputId = newInput();
    const first = await tryOf(inputId, 1);
    const sent = await call(first.tokenHash);
    await createProviderLine(db).callTooLarge(sent.callId);
    await ended(sent);
    expect(await attemptOf(first.turnId)).toMatchObject({
      counted: 1,
      callTooLarge: true,
      waitedOnProvider: false,
    });
    const other = await tryOf(newInput(), 1);
    expect(await attemptOf(other.turnId)).toMatchObject({
      callTooLarge: false,
    });
  });
});
