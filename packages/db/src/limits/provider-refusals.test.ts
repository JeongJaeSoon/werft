import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  calledModel,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationInputIdSchema,
  conversationTurnIdSchema,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  callerFor,
  conversationCallReserve,
  hashConversationCallToken,
  parseSettingsDocument,
  SecretKey,
  type TeamActor,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { writeSecretInTx } from "../secrets/index.ts";
import { createPostgresSettingsDocumentStore } from "../sessions/settings-document.ts";
import { createPostgresMentionTurnRetries } from "../surface/mention-turn-retries.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { issueTurnPermit } from "../testing/turn-permit.ts";
import {
  clearProviderRefusals,
  createProviderRefusals,
  providerRefused,
  readProviderRefusals,
} from "./provider-refusals.ts";

const connectionId = "conn-refused";
const MODEL = "claude-haiku-5";
const OTHER_MODEL = "claude-sonnet-5";
const LIMITS = { model: MODEL, maxTokens: 256, maxRequestBytes: 4_096 };

let client: PGlite;
let db: Database;
let base: Awaited<
  ReturnType<Awaited<ReturnType<typeof conversationTurnQueueFixture>>["turn"]>
>;
const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  base = await (await conversationTurnQueueFixture(db)).turn();
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** A call a person's queued turn made on the connection, its answer not in. */
async function sent(model = MODEL) {
  const calls = createPostgresConversationCalls(db);
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  const tokenHash = hashConversationCallToken(
    `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}${randomUUID()}`,
  );
  const issued = await issueTurnPermit(db, {
    turnId,
    tokenHash,
    workspaceId: base.scope.workspace_id,
    agentId: base.scope.agent_id,
    conversationId: base.scope.conversation_id,
    topicId: base.scope.topic_id,
    releaseId: null,
    connectionId,
    path: "/v1/messages",
    ...LIMITS,
    model,
    callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
    ttlMs: 180_000,
  });
  if (issued.outcome !== "issued") throw new Error(issued.outcome);
  const now = new Date();
  await createPostgresConversationTurnQueue(db, secret).enqueue(
    { ...base, turn_id: turnId },
    {
      inputId: conversationInputIdSchema.parse(randomUUID()),
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: "U0REFUSED" },
      takeBy: new Date(now.getTime() + 30_000),
      now,
    },
  );
  const callId = conversationCallIdSchema.parse(randomUUID());
  const granted = await calls.authorizeTurnCallAtomic({
    tokenHash,
    exchangeId: randomUUID(),
    callId,
    reserveFor: () => ({
      reserve: conversationCallReserve(LIMITS),
      unmetered: false,
      pricedBy: "table",
    }),
  });
  expect(granted.outcome).toBe("ok");
  // Its topic takes one call at a time: the next one's place.
  const settle = () =>
    db.execute(
      sql`UPDATE conversation_calls SET state = 'settled', ended_at = now(), usage = '{}', cost_usd = 0, tokens = 0 WHERE id = ${callId}`,
    );
  return { call: { conversationCallId: callId }, turnId, settle };
}

const never = async () => {
  throw new Error("no provider is asked of a call the platform wrote");
};
const refusals = () => createProviderRefusals(db, never);
const stands = (model = MODEL) => providerRefused(db, { connectionId, model });
const shown = async () =>
  (await readProviderRefusals(db)).map((it) => [it.connectionId, it.model]);

/** Saves the connection's key as the settings do, `agoMs` ago. */
async function savedKey(agoMs: number) {
  await db.transaction((tx) =>
    writeSecretInTx(
      tx,
      secret,
      {
        workspaceId: base.scope.workspace_id,
        owner: { kind: "connection", id: connectionId },
        purpose: "settings_credential",
      },
      randomBytes(16).toString("hex"),
    ),
  );
  await db.execute(
    sql`UPDATE secret_values SET updated_at = now() - ${agoMs}::int * interval '1 millisecond'`,
  );
}

test("a connection is listed with its own refusals; a key saved for it, or an owner trying it again, ends its refusals and no other connection's, and trying again leaves a receipt", async () => {
  const userId = randomUUID();
  const workspaceId = base.scope.workspace_id;
  await db.insert(schema.users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    displayName: "owner",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "owner" });
  const owner: TeamActor = {
    principal: callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    workspaceId,
    userId,
  };
  const store = createPostgresSettingsDocumentStore(db, secret);
  const { connections } = parseSettingsDocument({
    version: 1,
    connections: {
      [connectionId]: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: { kind: "api_key", stored: true },
      },
    },
    repositories: {},
  });
  const entry = connections[connectionId];
  if (entry === undefined) throw new Error("no entry");
  const target = { kind: "connection" as const, id: connectionId };
  const key = () => randomBytes(16).toString("hex");
  expect((await store.create({ ...target, entry }, key(), owner)).outcome).toBe(
    "done",
  );
  const refuse = () =>
    db.insert(schema.providerRefusals).values(
      [
        { connectionId, model: "", status: 401 as const },
        { connectionId, model: MODEL, status: 403 as const },
        { connectionId: "other", model: "", status: 401 as const },
      ].map((row) => ({
        ...row,
        firstRefusedAt: new Date(),
        lastRefusedAt: new Date(),
      })),
    );
  const other = [["other", null]];

  await refuse();
  expect(await store.listRows("connection")).toMatchObject([
    { id: connectionId, refusals: [{ model: null }, { model: MODEL }] },
  ]);
  expect((await store.setValue(target, key(), owner)).outcome).toBe("done");
  expect(await shown()).toEqual(other as never);

  await db.delete(schema.providerRefusals);
  await refuse();
  const retried = await store.retryConnection(connectionId, owner);
  if (retried.outcome !== "done") throw new Error(retried.outcome);
  expect(await shown()).toEqual(other as never);
  const receipts = await db
    .select({
      id: schema.receipts.id,
      operation: schema.receipts.operation,
      result: schema.receipts.result,
    })
    .from(schema.receipts);
  expect(receipts.find(({ id }) => id === retried.receiptId)).toMatchObject({
    operation: "retry_connection",
    result: { connection_id: connectionId },
  });

  expect((await store.retryConnection("missing", owner)).outcome).toBe(
    "not_found",
  );

  await db.delete(schema.providerRefusals);
  await refuse();
  const before = await shown();
  expect((await store.disable(target, owner)).outcome).toBe("done");
  expect(await store.retryConnection(connectionId, owner)).toEqual({
    outcome: "conflict",
    reason: "disabled",
  });
  expect(await shown()).toEqual(before);
});

describe("a provider's refusal of a call the platform wrote", () => {
  test("a 401 stands for every model of the connection, a 403 for the call's alone, each since it was first refused", async () => {
    const first = await sent();
    await refusals().recordRefusal({ call: first.call, status: 403 });
    expect([await stands(), await stands(OTHER_MODEL)]).toEqual([true, false]);
    const [since] = await readProviderRefusals(db);
    await refusals().recordRefusal({ call: first.call, status: 403 });
    expect(await readProviderRefusals(db)).toEqual([since as never]);

    await refusals().recordRefusal({ call: first.call, status: 401 });
    expect([await stands(), await stands(OTHER_MODEL)]).toEqual([true, true]);
    expect(await shown()).toEqual([
      [connectionId, null],
      [connectionId, MODEL],
    ]);
    expect(await providerRefused(db, { connectionId: "x", model: MODEL })).toBe(
      false,
    );
  });

  test("an agent written with a family's name meets the refusal of the model its calls went out with", async () => {
    const { call } = await sent(calledModel("haiku"));
    await refusals().recordRefusal({ call, status: 403 });
    expect([await stands("haiku"), await stands("sonnet")]).toEqual([
      true,
      false,
    ]);
  });

  test("a call from before the key was replaced, or right after, says nothing of the new key; a later one does", async () => {
    const { call } = await sent();
    await savedKey(30_000);
    await refusals().recordRefusal({ call, status: 401 });
    expect(await stands()).toBe(false);
    await savedKey(120_000);
    await refusals().recordRefusal({ call, status: 401 });
    expect(await stands()).toBe(true);
  });

  test("a call the provider answers ends the refusal it disproves, not one that came after the call started, nor another model's", async () => {
    const early = await sent();
    await refusals().recordRefusal({ call: early.call, status: 401 });
    await refusals().providerCallWorked(early.call);
    expect(await stands()).toBe(true);
    await refusals().recordRefusal({ call: early.call, status: 403 });
    await early.settle();

    const other = await sent(OTHER_MODEL);
    await refusals().providerCallWorked(other.call);
    expect(await shown()).toEqual([[connectionId, MODEL]]);
    await other.settle();

    const late = await sent();
    await refusals().providerCallWorked(late.call);
    expect(await shown()).toEqual([]);
  });

  test("the try of a person's turn whose call was refused says so until the refusal is cleared", async () => {
    const retries = createPostgresMentionTurnRetries(db, secret);
    const refused = async (turn: Awaited<ReturnType<typeof sent>>) =>
      (await retries.attemptOf(turn.turnId))?.providerRefused;
    const first = await sent();
    expect(await refused(first)).toBe(false);
    await refusals().recordRefusal({ call: first.call, status: 401 });
    expect(await refused(first)).toBe(true);
    await first.settle();

    // A try whose own call was not refused is not told the last one's.
    const next = await sent();
    expect(await refused(next)).toBe(false);

    await clearProviderRefusals(db, connectionId);
    expect(await refused(first)).toBe(false);
    expect(await stands()).toBe(false);
  });
});
