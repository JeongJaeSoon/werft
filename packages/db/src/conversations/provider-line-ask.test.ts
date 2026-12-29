import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallClass,
  type ConversationCallId,
  type ConversationCallKey,
  type ConversationInputId,
  type ConversationTurnPriorityClass,
  conversationInputIdSchema,
} from "@werft-ai/contracts";
import { SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { keepProviderThrottle } from "../limits/provider-throttles.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  conversationCalls,
  providerCallLine,
  providerThrottles,
} from "../schema.ts";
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
  requester?: { kind: "user" | "agent"; id: string };
}) {
  const turn = await fixture.turn();
  if (input !== undefined) {
    const now = new Date();
    await createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    ).enqueue(turn, {
      ...input,
      requester: input.requester ?? { kind: "user", id: "U0LINE" },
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

/**
 * A one-call conversation call of the class, issued and not yet bound, and
 * the hash of its token; a `callKey` with `attempt` makes it a later attempt
 * of that call. A call of no class is one an image from before issued.
 */
async function issued(
  callClass: ConversationCallClass | null,
  callKey = `${randomUUID()}:${callClass}`,
  attempt = 1,
  checkedSessionId: string | null = null,
) {
  const turn = await fixture.turn();
  const tokenHash = randomBytes(32);
  await db.insert(conversationCalls).values({
    id: randomUUID() as ConversationCallId,
    workspaceId: turn.scope.workspace_id,
    agentId: turn.scope.agent_id,
    tokenHash,
    rootKind: "user",
    connectionId,
    path: "/v1/messages",
    model,
    maxTokens: 256,
    maxRequestBytes: 4_096,
    expiresAt: new Date(Date.now() + 60_000),
    checkedSessionId,
    ...(callClass === null
      ? {}
      : {
          conversationId: turn.scope.conversation_id,
          callClass,
          callKey: callKey as ConversationCallKey,
          attempt,
        }),
  });
  return { tokenHash, callKey, agentId: turn.scope.agent_id };
}

const askCall = (tokenHash: Uint8Array) =>
  askProviderLineFor(
    db,
    { conversationCallTokenHash: tokenHash },
    randomUUID(),
  );

/**
 * The provider's wait ran out a second ago, the line still standing, and the
 * head's probe a while ago.
 */
const providerWaitOver = () =>
  db.update(providerThrottles).set({
    throttledUntil: sql`clock_timestamp() - interval '1 second'`,
    lastOutAt: sql`clock_timestamp() - interval '1 minute'`,
    probeOutAt: sql`clock_timestamp() - interval '1 minute'`,
  });

/** The row first waited `seconds` ago: PGlite's clock ties within one ms. */
const waitingFor = (key: string, seconds: number) =>
  db
    .update(providerCallLine)
    .set({
      waitingSince: sql`clock_timestamp() - make_interval(secs => ${seconds}::int)`,
    })
    .where(eq(providerCallLine.lineKey, key));

const line = () =>
  db
    .select({
      key: providerCallLine.lineKey,
      grade: providerCallLine.grade,
      since: providerCallLine.waitingSince,
    })
    .from(providerCallLine);

const newInput = () => conversationInputIdSchema.parse(randomUUID());

/** Each row's owner key by its line key. */
const owners = async () =>
  Object.fromEntries(
    (
      await db
        .select({
          key: providerCallLine.lineKey,
          owner: providerCallLine.ownerKey,
        })
        .from(providerCallLine)
    ).map((row) => [row.key, row.owner]),
  );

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

  test("a turn's row is under the requester its queue row orders it by: a person's mention the person's, an overheard turn the agent's, a turn never queued no one's", async () => {
    const mention = newInput();
    const overheard = newInput();
    const agentId = randomUUID();
    const asked = [
      await permitted({
        inputId: mention,
        attempt: 1,
        priorityClass: "called",
      }),
      await permitted({
        inputId: overheard,
        attempt: 1,
        priorityClass: "overheard",
        requester: { kind: "agent", id: agentId },
      }),
      await permitted(),
    ];
    for (const { tokenHash } of asked) {
      expect((await ask(tokenHash)).go).toBe(false);
    }
    expect(await owners()).toEqual({
      [`input:${mention}`]: "user:U0LINE",
      [`input:${overheard}`]: `agent:${agentId}`,
      [`input:${asked[2]?.turnId}`]: null,
    });
  });

  test("a token that is no permit's goes, and stands in no row", async () => {
    expect(await ask(randomBytes(32))).toEqual({ go: true });
    expect(await line()).toEqual([]);
  });
});

describe("a judgment or summary call in the provider's line", () => {
  test("a judgment call and a summary call wait in the second grade, each under its call key", async () => {
    const judgment = await issued("m1");
    const summary = await issued("summary");
    expect(await askCall(judgment.tokenHash)).toMatchObject({
      go: false,
      grade: "second",
    });
    expect(await askCall(summary.tokenHash)).toMatchObject({
      go: false,
      grade: "second",
    });
    expect((await line()).map((row) => [row.key, row.grade]).sort()).toEqual(
      [
        [`call:${judgment.callKey}`, "second"],
        [`call:${summary.callKey}`, "second"],
      ].sort(),
    );
  });

  test("a judgment call that waited longer still stands behind a first-grade call that waits, and goes once none does", async () => {
    const judgment = await issued("m1");
    const person = await permitted({
      inputId: newInput(),
      attempt: 1,
      priorityClass: "called",
    });
    expect(await askCall(judgment.tokenHash)).toMatchObject({ go: false });
    expect(await ask(person.tokenHash)).toMatchObject({
      go: false,
      grade: "first",
    });
    await waitingFor(`call:${judgment.callKey}`, 60);
    await providerWaitOver();
    expect(await askCall(judgment.tokenHash)).toMatchObject({
      go: false,
      grade: "second",
    });
    expect(await ask(person.tokenHash)).toEqual({ go: true, grade: "first" });
    await providerWaitOver();
    expect(await askCall(judgment.tokenHash)).toEqual({
      go: true,
      grade: "second",
    });
  });

  test("a judgment call and a summary call are under their agent's key", async () => {
    const judgment = await issued("m1");
    const summary = await issued("summary");
    for (const { tokenHash } of [judgment, summary]) {
      expect((await askCall(tokenHash)).go).toBe(false);
    }
    expect(await owners()).toEqual({
      [`call:${judgment.callKey}`]: `agent:${judgment.agentId}`,
      [`call:${summary.callKey}`]: `agent:${summary.agentId}`,
    });
  });

  test("a judgment's next attempt stands where its first attempt stood", async () => {
    const first = await issued("m1");
    expect((await askCall(first.tokenHash)).go).toBe(false);
    const stood = await line();
    const next = await issued("m1", first.callKey, 2);
    expect((await askCall(next.tokenHash)).go).toBe(false);
    expect(await line()).toEqual(stood);
  });

  test("a call that checks a session's answer waits in the second grade, though it has no class", async () => {
    const { tokenHash } = await issued(null, undefined, 1, randomUUID());
    expect(await askCall(tokenHash)).toMatchObject({
      go: false,
      grade: "second",
    });
    expect((await line()).map((row) => row.grade)).toEqual(["second"]);
  });

  test("a call of no class, and a token that is no call's, go and stand in no row", async () => {
    const classless = await issued(null);
    expect(await askCall(classless.tokenHash)).toEqual({ go: true });
    expect(await askCall(randomBytes(32))).toEqual({ go: true });
    expect(await line()).toEqual([]);
  });
});
