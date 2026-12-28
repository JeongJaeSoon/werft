import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallId,
  type ConversationId,
  type ConversationTurnId,
  conversationCallKeySchema,
} from "@werft-ai/contracts";
import type { ModelCallReader, ModelCallStore } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  conversationCalls,
  events,
  modelCalls,
  sessionShares,
  sessions,
} from "../schema.ts";
import { createPostgresTelemetryIngestStore } from "../sessions/telemetry-ingest-store.ts";
import { projectToolCalls } from "../sessions/tool-calls.ts";
import { createPostgresModelCallStore } from "./model-call-store.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // What a call hangs on is not under test: no foreign keys, no triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

const workspaceId = randomUUID();
const agentId = randomUUID();
const userId = randomUUID();
const everyCall: ModelCallReader = {
  workspaceId,
  viewer: { userId, apiKeyId: null, agentIds: [agentId] },
  agentIds: null,
  hiddenAgentIds: [],
};

async function session(hidden = false) {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: workspaceId,
    workspaceId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
  });
  if (hidden) {
    await db.insert(sessionShares).values({
      sessionId: id,
      ownerId: workspaceId,
      workspaceId,
      scope: "people",
    });
  }
  return id;
}

async function call(values: Partial<typeof modelCalls.$inferInsert>) {
  const row = {
    exchangeId: randomUUID(),
    kind: "session",
    workspaceId,
    agentId,
    connectionId: "conn-a",
    model: "model-a",
    endedAs: "succeeded",
    endedAt: new Date(),
    attemptId: "att-1",
    ...values,
  } as const;
  await db.insert(modelCalls).values(row);
  return row.exchangeId;
}

let sequence = 0;
/** A use of a tool as the worker stores it, and the id of its event. */
async function use(
  sessionId: string,
  neutral: { provider_message_id?: string } | null,
  name: string,
  attemptId = "att-1",
) {
  sequence += 1;
  const [row] = await db
    .insert(events)
    .values({
      sessionId,
      type: "tool_use",
      attemptId,
      sourceSequence: sequence,
      payload: {
        type: "assistant",
        tool_call: { id: `use-${sequence}`, name, input: {} },
      },
      neutral,
    })
    .returning({ id: events.id });
  await projectToolCalls(db, {
    batchSize: 1000,
    budgetMs: 60_000,
    marginSeconds: 0,
  });
  return Number(row?.id);
}

const toolsOf = async (id: string) => {
  const [row] = await db
    .select()
    .from(modelCalls)
    .where(eq(modelCalls.exchangeId, id));
  if (row === undefined) throw new Error("no such call");
  const { tools } = createPostgresModelCallStore(db);
  const endedAt = row.endedAt.toISOString();
  return (
    await tools(everyCall, { ...row, endedAt, turnCall: null, tokens: null })
  ).map(({ name }) => name);
};
const modelCallsOfTools = (
  db: Database,
  ...of: Parameters<ModelCallStore["ofTools"]>
) => createPostgresModelCallStore(db).ofTools(...of);

test("a call and the tools it asked for are found from each other, by the answer's number alone", async () => {
  const sessionId = await session();
  const first = await call({ sessionId, providerMessageId: "msg_a" });
  const second = await call({ sessionId, providerMessageId: "msg_b" });
  const unnumbered = await call({ sessionId });
  const uses = {
    bash: await use(sessionId, { provider_message_id: "msg_a" }, "Bash"),
    again: await use(sessionId, { provider_message_id: "msg_a" }, "Bash"),
    read: await use(sessionId, { provider_message_id: "msg_a" }, "Read"),
    edit: await use(sessionId, { provider_message_id: "msg_b" }, "Edit"),
    // At the same moment as the unnumbered call, and still not taken for its.
    unnumbered: await use(sessionId, {}, "Grep"),
    unknown: await use(
      sessionId,
      { provider_message_id: "msg_unknown" },
      "Glob",
    ),
    noNeutral: await use(sessionId, null, "Write"),
  };
  expect(await toolsOf(first)).toEqual(["Bash", "Bash", "Read"]);
  expect(await toolsOf(second)).toEqual(["Edit"]);
  expect(await toolsOf(unnumbered)).toEqual([]);
  expect(await modelCallsOfTools(db, everyCall, Object.values(uses))).toEqual(
    new Map([
      [uses.bash, first],
      [uses.again, first],
      [uses.read, first],
      [uses.edit, second],
    ]),
  );
  // Moved to the archive, an event says nothing until it is restored.
  await db.delete(events).where(eq(events.id, uses.edit));
  expect(await toolsOf(second)).toEqual([]);
  expect(await modelCallsOfTools(db, everyCall, [uses.edit])).toEqual(
    new Map(),
  );
});

test("one number is one attempt's: another's is no match, and one given to two calls names neither", async () => {
  const [sessionId, other] = [await session(), await session()];
  const providerMessageId = "msg_same";
  const own = await call({ sessionId, providerMessageId });
  await call({ sessionId: other, providerMessageId });
  await call({ sessionId, attemptId: "att-2", providerMessageId });
  const used = await use(
    sessionId,
    { provider_message_id: providerMessageId },
    "Bash",
  );
  expect(await toolsOf(own)).toEqual(["Bash"]);
  expect(await modelCallsOfTools(db, everyCall, [used])).toEqual(
    new Map([[used, own]]),
  );
  const twin = await call({ sessionId, providerMessageId });
  expect([await toolsOf(own), await toolsOf(twin)]).toEqual([[], []]);
  expect(await modelCallsOfTools(db, everyCall, [used])).toEqual(new Map());
});

test("a tool's model call is told to no one who may not open it", async () => {
  const [open, hidden] = [await session(), await session(true)];
  const providerMessageId = "msg_seen";
  const seen = await call({ sessionId: open, providerMessageId });
  await call({ sessionId: hidden, providerMessageId });
  const uses = [
    await use(open, { provider_message_id: providerMessageId }, "Bash"),
    await use(hidden, { provider_message_id: providerMessageId }, "Bash"),
  ];
  const told = async (reader: Partial<ModelCallReader>) => [
    ...(
      await modelCallsOfTools(db, { ...everyCall, ...reader }, uses)
    ).values(),
  ];
  expect(await told({})).toEqual([seen]);
  expect(await told({ agentIds: [agentId] })).toEqual([seen]);
  expect(await told({ agentIds: [randomUUID()] })).toEqual([]);
  expect(await told({ agentIds: [], own: true })).toEqual([]);
  expect(await told({ workspaceId: randomUUID() })).toEqual([]);
});

test("a span's answer finds its call in its own attempt or turn alone", async () => {
  const sessionId = await session();
  const attemptId = "att-1";
  const own = await call({ sessionId, providerMessageId: "msg_1" });
  await call({ sessionId, providerMessageId: "msg_twice" });
  await call({ sessionId, providerMessageId: "msg_twice" });
  const conversationId = randomUUID() as ConversationId;
  const conversationTurnId = randomUUID() as ConversationTurnId;
  const talk = await call({
    kind: "m2",
    conversationId,
    attemptId: null,
    providerMessageId: "msg_1",
  });
  await db.insert(conversationCalls).values({
    id: randomUUID() as ConversationCallId,
    workspaceId,
    agentId,
    tokenHash: Buffer.from(talk),
    rootKind: "user",
    connectionId: "conn-a",
    path: "/v1/messages",
    model: "model-a",
    maxTokens: 1,
    maxRequestBytes: 1,
    state: "in_flight",
    exchangeId: talk,
    startedAt: new Date(),
    expiresAt: new Date(),
    callKey: conversationCallKeySchema.parse(`turn-${conversationTurnId}:m2`),
    callClass: "m2",
    attempt: 1,
    conversationId,
    conversationTurnId,
  });
  const store = createPostgresTelemetryIngestStore(db);
  const messageId = "msg_1";
  expect(
    await store.modelCallsOf([
      { messageId: "msg_none", sessionId, attemptId },
      { messageId, conversationTurnId },
      { messageId, sessionId, attemptId },
      { messageId, sessionId, attemptId: "att-2" },
      { messageId, sessionId: await session(), attemptId },
      { messageId, conversationTurnId: randomUUID() },
      { messageId: "msg_twice", sessionId, attemptId },
      { messageId },
    ]),
  ).toEqual([
    undefined,
    talk,
    own,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});
