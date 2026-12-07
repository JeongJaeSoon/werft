import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationInputId,
  type ConversationTurnPriorityClass,
  conversationInputIdSchema,
} from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { keepProviderThrottle } from "../limits/provider-throttles.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { providerCallLine } from "../schema.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { askProviderLineFor } from "./provider-line-ask.ts";

// A conversation turn's call in the provider's line, as its rows read; a
// session call's is with the turns it reads (sessions/person-turn.test.ts).

const connectionId = "conn-line";
const model = "claude-haiku-5";

let client: PGlite;
let db: Database;
let fixture: Awaited<ReturnType<typeof conversationTurnQueueFixture>>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  fixture = await conversationTurnQueueFixture(db);
  await keepProviderThrottle(db, {
    connectionId,
    model,
    retryAfterSeconds: 30,
  });
}, 60_000);

afterEach(async () => {
  await client.close();
});

/**
 * A turn with a permit, and the hash of the permit's token; queued as a try
 * of `input` when given one.
 */
async function permitted(input?: {
  inputId: ConversationInputId;
  attempt: number;
  priorityClass: ConversationTurnPriorityClass;
}) {
  const turn = await fixture.turn();
  if (input !== undefined) {
    const now = new Date();
    await createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    ).enqueue(turn, {
      ...input,
      requester: { kind: "user", id: "U0LINE" },
      takeBy: new Date(now.getTime() + 30_000),
      now,
    });
  }
  const tokenHash = randomBytes(32);
  await db.execute(sql`
    INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
      connection_id, path, model, max_tokens, max_request_bytes, call_key,
      expires_at)
    VALUES (${turn.turn_id}::uuid, ${tokenHash}, 'user', ${connectionId},
      '/v1/messages', ${model}, 256, 4096, ${`turn-${turn.turn_id}:m2`},
      now() + interval '1 hour')`);
  return { turnId: turn.turn_id, tokenHash };
}

const ask = (tokenHash: Uint8Array) =>
  askProviderLineFor(db, { turnPermitTokenHash: tokenHash }, randomUUID());

const line = () =>
  db
    .select({
      key: providerCallLine.lineKey,
      grade: providerCallLine.grade,
      since: providerCallLine.waitingSince,
    })
    .from(providerCallLine);

const newInput = () => conversationInputIdSchema.parse(randomUUID());

describe("a conversation turn's call in the provider's line", () => {
  test("a mention's next try stands where its input's first try stood", async () => {
    const inputId = newInput();
    const first = await permitted({
      inputId,
      attempt: 1,
      priorityClass: "called",
    });
    expect(await ask(first.tokenHash)).toMatchObject({
      go: false,
      grade: "first",
    });
    const stood = await line();
    expect(stood.map((row) => row.key)).toEqual([`input:${inputId}`]);
    const next = await permitted({
      inputId,
      attempt: 2,
      priorityClass: "called",
    });
    expect((await ask(next.tokenHash)).go).toBe(false);
    expect(await line()).toEqual(stood);
  });

  test("a turn the agent took up from overheard posts waits in the second grade", async () => {
    const overheard = await permitted({
      inputId: newInput(),
      attempt: 1,
      priorityClass: "overheard",
    });
    expect(await ask(overheard.tokenHash)).toMatchObject({
      go: false,
      grade: "second",
    });
  });

  test("a permit whose turn was never queued stands under its turn, in the first grade", async () => {
    const { turnId, tokenHash } = await permitted();
    expect(await ask(tokenHash)).toMatchObject({ go: false, grade: "first" });
    expect((await line()).map((row) => row.key)).toEqual([`input:${turnId}`]);
  });

  test("a token that is no permit's goes, and stands in no row", async () => {
    expect(await ask(randomBytes(32))).toEqual({ go: true });
    expect(await line()).toEqual([]);
  });
});
