import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallClass,
  type ConversationCallId,
  type ConversationCallKey,
  type ConversationId,
  type ModelCallEnd,
  modelCallResultOf,
} from "@werft-ai/contracts";
import type { ProviderUsage } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, getTableName, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  achievementJudgmentExchanges,
  achievementJudgments,
  achievementJudgmentUsage,
  agentReleases,
  attempts,
  budgetReservations,
  conversationCalls,
  modelCallAddedDays,
  modelCalls,
  providerExchanges,
  providerUsage,
  sessions,
  turns,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { memoryBucket } from "../testing/archive-bucket.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { archiveModelCalls } from "./model-call-archives.ts";
import {
  type EndedModelCall,
  type ModelCallOwner,
  recordModelCall,
  recordUnreportedModelCalls,
} from "./model-calls.ts";
import { PROVIDER_EXCHANGE_LEASE_MS } from "./provider-exchanges.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // The rows a call hangs on are not under test: no foreign keys, no triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const RESERVE: ProviderUsage = {
  model: "claude-opus-5",
  inputTokens: 1_200,
  outputTokens: 32_768,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: true,
};
const ago = (ms: number) => new Date(Date.now() - ms);
const LEASE_PAST = 400_000;

/** A workspace with an agent, its release and its own connection. */
async function world() {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const releaseId = randomUUID();
  const connectionId = `conn-${randomUUID()}`;
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: `ws-${workspaceId.slice(0, 8)}`,
    name: "ws",
  });
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    connectionId,
    versionId: randomUUID(),
    cardSha256: "",
    runtimeConfigSnapshot: {},
    effectiveTools: [],
    policyPins: {},
    instructionsSnapshot: "",
    createdBy: randomUUID(),
    runtimeSpec: {},
    specSource: {},
    specSourceDigest: "",
    specDigest: "",
  } as unknown as typeof agentReleases.$inferInsert);
  return { workspaceId, agentId, releaseId, connectionId };
}
type World = Awaited<ReturnType<typeof world>>;

async function sessionOf(it: World) {
  const sessionId = randomUUID();
  const attemptId = `att-${randomUUID()}`;
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: it.workspaceId,
    workspaceId: it.workspaceId,
    agentReleaseId: it.releaseId,
    ...sessionPinColumns(),
    runtimeSpec: { connection: { id: it.connectionId } },
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date(Date.now() + 60_000),
  });
  return { sessionId, attemptId };
}

async function sessionCall(it: World, options: { leaseMs?: number } = {}) {
  const session = await sessionOf(it);
  const exchangeId = randomUUID();
  await db.insert(providerExchanges).values({
    exchangeId,
    ...session,
    reserve: RESERVE,
    openedAt: ago(LEASE_PAST),
    leaseExpiresAt: new Date(Date.now() + (options.leaseMs ?? 60_000)),
  });
  return { exchangeId, owner: { ...session, title: false } };
}

async function judgmentCall(it: World, options: { leaseMs?: number } = {}) {
  const { sessionId } = await sessionOf(it);
  const judgmentId = randomUUID();
  const exchangeId = randomUUID();
  await db.insert(achievementJudgments).values({
    id: judgmentId,
    workspaceId: it.workspaceId,
    ownerId: it.workspaceId,
    sessionId,
    trigger: "evidence",
    status: "running",
    nextAttemptAt: new Date(),
  });
  await db.insert(achievementJudgmentExchanges).values({
    exchangeId,
    judgmentId,
    connectionId: it.connectionId,
    reserve: RESERVE,
    openedAt: ago(LEASE_PAST),
    leaseExpiresAt: new Date(Date.now() + (options.leaseMs ?? 60_000)),
  });
  return { exchangeId, owner: { judgmentId }, sessionId };
}

async function conversationCall(
  it: World,
  callClass: ConversationCallClass,
  options: { state?: "in_flight" | "timed_out"; startedAgoMs?: number } = {},
) {
  const id = randomUUID() as ConversationCallId;
  const conversationId = randomUUID() as ConversationId;
  const requesterUserId = randomUUID();
  const exchangeId = randomUUID();
  const { state = "in_flight", startedAgoMs = 1_000 } = options;
  const timedOut = state === "timed_out";
  await db.insert(conversationCalls).values({
    id,
    workspaceId: it.workspaceId,
    agentId: it.agentId,
    tokenHash: randomBytes(32),
    rootKind: "none",
    connectionId: it.connectionId,
    path: "/v1/messages",
    model: RESERVE.model,
    maxTokens: 256,
    maxRequestBytes: 4_096,
    state,
    exchangeId,
    expiresAt: new Date(Date.now() + 60_000),
    startedAt: ago(startedAgoMs),
    endedAt: timedOut ? new Date() : null,
    unknownAt: timedOut ? new Date() : null,
    conversationId,
    requesterUserId,
    callClass,
    callKey: `in-${id}:${callClass}` as ConversationCallKey,
    attempt: 1,
  });
  await db.insert(budgetReservations).values({
    callId: id,
    workspaceId: it.workspaceId,
    rootKind: "none",
    unmetered: false,
    costUsd: 0.01,
    tokens: 100,
    state: "reserved",
    unknownAt: timedOut ? new Date() : null,
  });
  return {
    exchangeId,
    owner: { conversationCallId: id },
    conversationId,
    requesterUserId,
  };
}

const ended = (
  call: { exchangeId: string; owner: ModelCallOwner },
  seen: Partial<EndedModelCall> = {},
): EndedModelCall => ({
  exchangeId: call.exchangeId,
  owner: call.owner,
  model: RESERVE.model,
  endedAs: "succeeded",
  httpStatus: 200,
  streamError: null,
  providerRequestId: null,
  providerMessageId: null,
  firstHeaderMs: 700,
  durationMs: 9_000,
  endedAgoMs: 0,
  ...seen,
});
const record = (...of: Parameters<typeof ended>) =>
  recordModelCall(db, ended(...of));
const rows = () => db.select().from(modelCalls);
const endedAs = async (exchangeId: string) =>
  (await rows()).find((row) => row.exchangeId === exchangeId)?.endedAs;
const sweep = (options: { limit?: number; dryRun?: boolean } = {}) =>
  recordUnreportedModelCalls(db, { limit: 100, dryRun: false, ...options });

describe("a call's record", () => {
  test("every kind of call names its own workspace, agent, connection and session, beside another workspace's", async () => {
    const [here, there] = [await world(), await world()];
    const expected: Record<string, unknown>[] = [];
    for (const it of [here, there]) {
      const own = {
        workspaceId: it.workspaceId,
        agentId: it.agentId,
        connectionId: it.connectionId,
      };
      const session = await sessionCall(it);
      const title = await sessionCall(it);
      const titleOwner = { ...title.owner, title: true };
      const judged = await judgmentCall(it);
      expect(await record(session)).toBe("recorded");
      await record({ ...title, owner: titleOwner });
      await record(judged);
      expected.push(
        { ...own, kind: "session", sessionId: session.owner.sessionId },
        { ...own, kind: "session_title", sessionId: title.owner.sessionId },
        { ...own, kind: "achievement_judgment", sessionId: judged.sessionId },
      );
      for (const of of expected.slice(-3)) {
        Object.assign(of, { conversationId: null, requesterUserId: null });
      }
      for (const kind of ["m1", "m2", "summary"] as const) {
        const { exchangeId, owner, ...of } = await conversationCall(it, kind);
        await record({ exchangeId, owner });
        expected.push({ ...own, kind, sessionId: null, ...of });
      }
    }
    const kept = (await rows()).map(
      ({
        kind,
        workspaceId,
        agentId,
        connectionId,
        sessionId,
        conversationId,
        requesterUserId,
      }) => ({
        workspaceId,
        agentId,
        connectionId,
        kind,
        sessionId,
        conversationId,
        requesterUserId,
      }),
    );
    expect(kept).toHaveLength(12);
    expect(kept).toEqual(expect.arrayContaining(expected));
  });

  test("a call whose money is settled already is still recorded, and its times are the proxy's on the database's clock", async () => {
    const it = await world();
    const call = await sessionCall(it);
    await db.delete(providerExchanges);
    await db.insert(providerUsage).values({
      exchangeId: call.exchangeId,
      sessionId: call.owner.sessionId,
      attemptId: call.owner.attemptId,
      ...RESERVE,
      costUsd: 0.1,
      pricedBy: "table",
    });
    const judged = await judgmentCall(it);
    await db.delete(achievementJudgmentExchanges);
    await db.insert(achievementJudgmentUsage).values({
      exchangeId: judged.exchangeId,
      judgmentId: judged.owner.judgmentId,
      workspaceId: it.workspaceId,
      inputTokens: 1,
      costUsd: 0.1,
    });
    await record(call, { endedAgoMs: 60_000 });
    await record(judged, { firstHeaderMs: null, httpStatus: null });
    const [first, second] = await rows();
    expect(first).toMatchObject({ firstHeaderMs: 700, durationMs: 9_000 });
    const agoMs = Date.now() - (first?.endedAt.getTime() ?? 0);
    expect(agoMs).toBeGreaterThanOrEqual(60_000 - 1_000);
    expect(agoMs).toBeLessThan(60_000 + 8_000);
    expect(second).toMatchObject({ firstHeaderMs: null, httpStatus: null });
  });

  test("a call the owner named does not hold is refused and kept nowhere", async () => {
    const it = await world();
    const mine = await sessionCall(it);
    const theirs = await sessionCall(await world());
    const judged = await judgmentCall(it);
    const m1 = await conversationCall(it, "m1");
    const other = await conversationCall(it, "m1");
    const { sessionId, attemptId } = mine.owner;
    const claims: [string, ModelCallOwner][] = [
      [theirs.exchangeId, mine.owner],
      [theirs.exchangeId, { ...theirs.owner, sessionId } as ModelCallOwner],
      [mine.exchangeId, { ...theirs.owner, sessionId }],
      [mine.exchangeId, { ...theirs.owner, attemptId }],
      [mine.exchangeId, judged.owner],
      [judged.exchangeId, { judgmentId: randomUUID() }],
      [m1.exchangeId, other.owner],
      [randomUUID(), mine.owner],
    ];
    for (const [exchangeId, owner] of claims) {
      expect(await record({ exchangeId, owner })).toBe("unknown_call");
    }
    expect(await rows()).toEqual([]);
  });

  test.each(["in flight", "settled"] as const)(
    "a judgment that names another judgment's call, %s, is refused and the call is kept for its own",
    async (state) => {
      const [here, there] = [await world(), await world()];
      const claimant = await judgmentCall(here);
      const theirs = await judgmentCall(there);
      if (state === "settled") {
        await db
          .delete(achievementJudgmentExchanges)
          .where(
            eq(achievementJudgmentExchanges.exchangeId, theirs.exchangeId),
          );
        await db.insert(achievementJudgmentUsage).values({
          exchangeId: theirs.exchangeId,
          judgmentId: theirs.owner.judgmentId,
          workspaceId: there.workspaceId,
          inputTokens: 1,
          costUsd: 0.1,
        });
      }
      const { exchangeId } = theirs;
      expect(await record({ exchangeId, owner: claimant.owner })).toBe(
        "unknown_call",
      );
      expect(await rows()).toEqual([]);
      expect(await record(theirs)).toBe("recorded");
      expect(await rows()).toMatchObject([
        { workspaceId: there.workspaceId, sessionId: theirs.sessionId },
      ]);
    },
  );

  test("said twice it is one row, and the first word stands; only one nobody knew the end of is replaced", async () => {
    const it = await world();
    const call = await sessionCall(it, { leaseMs: -1_000 });
    const lost = await sessionCall(it, { leaseMs: -1_000 });
    await record(call, { endedAs: "error", httpStatus: 500 });
    await record(call);
    expect(await sweep()).toEqual({ unreported: 1 });
    expect(await endedAs(call.exchangeId)).toBe("error");
    expect(await endedAs(lost.exchangeId)).toBe("unreported");
    await record(lost, { durationMs: 500_000 });
    expect(await rows()).toHaveLength(2);
    expect(await endedAs(call.exchangeId)).toBe("error");
    expect(
      (await rows()).find((row) => row.exchangeId === lost.exchangeId),
    ).toMatchObject({ endedAs: "succeeded", durationMs: 500_000 });
  });

  test("it says when it was written, not when the call ended or its transaction began, and a late report says it again", async () => {
    const it = await world();
    const call = await sessionCall(it);
    const lost = await sessionCall(it, { leaseMs: -1_000 });
    const writtenAt = async (exchangeId: string) =>
      (await rows())
        .find((row) => row.exchangeId === exchangeId)
        ?.recordedAt.getTime();
    let slept = 0;
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_sleep(0.05)`);
      slept = Date.now() - 25;
      await recordModelCall(tx, ended(call, { endedAgoMs: 3_600_000 }));
    });
    expect(await writtenAt(call.exchangeId)).toBeGreaterThan(slept);
    await sweep();
    const long = ago(86_400_000);
    await db.update(modelCalls).set({ recordedAt: long });
    slept = Date.now() - 25;
    await record(call);
    await record(lost, { endedAgoMs: 3_600_000 });
    expect(await writtenAt(call.exchangeId)).toBe(long.getTime());
    expect(await writtenAt(lost.exchangeId)).toBeGreaterThan(slept);
  });
});

async function turn(
  owner: { sessionId: string; attemptId: string },
  sequence: number,
  status: string,
  startedAgoMs: number,
) {
  await db.insert(turns).values({
    sessionId: owner.sessionId,
    attemptId: owner.attemptId,
    sequence,
    message: "",
    status,
    startedAt: ago(startedAgoMs),
  } as typeof turns.$inferInsert);
}

test("a session's failed call keeps its attempt, the turn it went in and the provider's number for it, once the money's row is gone too", async () => {
  const it = await world();
  const first = await sessionCall(it);
  await turn(first.owner, 1, "completed", 60_000);
  await turn(first.owner, 2, "running", 20_000);
  const second = { ...first, exchangeId: randomUUID() };
  const [row] = await db.select().from(providerExchanges);
  if (row === undefined) throw new Error("no exchange");
  await db
    .insert(providerExchanges)
    .values({ ...row, exchangeId: second.exchangeId });
  // It went 25 s ago, in the first turn, and ended in the second.
  await record(first, {
    endedAs: "error",
    durationMs: 15_000,
    endedAgoMs: 10_000,
  });
  await record(second, {
    endedAs: "busy",
    httpStatus: 429,
    providerRequestId: "req_2",
  });
  const early = await sessionCall(it);
  await record(early, { endedAs: "error" });
  const judged = await judgmentCall(it);
  await record(judged);
  const m2 = await conversationCall(it, "m2");
  await record(m2);
  await db.delete(providerExchanges);
  const kept = new Map(
    (await rows()).map(
      ({ exchangeId, attemptId, turnSequence, providerRequestId }) => [
        exchangeId,
        { attemptId, turnSequence, providerRequestId },
      ],
    ),
  );
  const { attemptId } = first.owner;
  const none = { attemptId: null, turnSequence: null };
  expect(kept).toEqual(
    new Map([
      [
        first.exchangeId,
        { attemptId, turnSequence: 1, providerRequestId: null },
      ],
      [
        second.exchangeId,
        { attemptId, turnSequence: 2, providerRequestId: "req_2" },
      ],
      [
        early.exchangeId,
        {
          attemptId: early.owner.attemptId,
          turnSequence: null,
          providerRequestId: null,
        },
      ],
      [judged.exchangeId, { ...none, providerRequestId: null }],
      [m2.exchangeId, { ...none, providerRequestId: null }],
    ]),
  );
});

test("a call that checked an answer is a kind of its own, of the session checked", async () => {
  const it = await world();
  const { sessionId } = await sessionOf(it);
  const checking = async (options?: Parameters<typeof conversationCall>[2]) => {
    const call = await conversationCall(it, "m2", options);
    await db
      .update(conversationCalls)
      .set({
        checkedSessionId: sessionId,
        conversationId: null,
        callClass: null,
        callKey: null,
        attempt: null,
      })
      .where(eq(conversationCalls.exchangeId, call.exchangeId));
    return call;
  };
  await record(await checking());
  await checking({ startedAgoMs: LEASE_PAST });
  expect(await sweep()).toEqual({ unreported: 1 });
  expect(
    (await rows()).map(({ kind, sessionId, endedAs }) => ({
      kind,
      sessionId,
      endedAs,
    })),
  ).toEqual(
    expect.arrayContaining(
      ["succeeded", "unreported"].map((endedAs) => ({
        kind: "answer_check",
        sessionId,
        endedAs,
      })),
    ),
  );
});

describe("a call a person stopped", () => {
  test("a cut session call is stopped when the turn it was for was, whatever turn came after", async () => {
    const it = await world();
    const stopped = await sessionCall(it);
    await turn(stopped.owner, 1, "interrupted", 60_000);
    await turn(stopped.owner, 2, "running", 1_000);
    const running = await sessionCall(it);
    await turn(running.owner, 1, "running", 60_000);
    await record(stopped, { endedAs: "cut", endedAgoMs: 30_000 });
    await record(running, { endedAs: "cut", endedAgoMs: 30_000 });
    expect(await endedAs(stopped.exchangeId)).toBe("stopped");
    expect(await endedAs(running.exchangeId)).toBe("cut");
  });

  test.each(["succeeded", "busy", "error", "unreached", "broken"] as const)(
    "a call that ended as %s before the stop stays so",
    async (end) => {
      const call = await sessionCall(await world());
      await turn(call.owner, 1, "interrupted", 60_000);
      await record(call, { endedAs: end });
      expect(await endedAs(call.exchangeId)).toBe(end);
    },
  );

  test("a conversation's and a judgment's cut call is stopped in a workspace that is stopped, and in no other", async () => {
    const [stopped, open] = [await world(), await world()];
    await db
      .update(workspaces)
      .set({ settings: { kill_switch: true } })
      .where(eq(workspaces.id, stopped.workspaceId));
    for (const [it, end] of [
      [stopped, "stopped"],
      [open, "cut"],
    ] as const) {
      const m2 = await conversationCall(it, "m2");
      const judged = await judgmentCall(it);
      await record(m2, { endedAs: "cut" });
      await record(judged, { endedAs: "cut" });
      expect(await endedAs(m2.exchangeId)).toBe(end);
      expect(await endedAs(judged.exchangeId)).toBe(end);
    }
  });

  test("neither it nor one Werft cut counts as the model's failure", () => {
    const outcomes = (["stopped", "cut", "unreported"] as ModelCallEnd[]).map(
      (end) => modelCallResultOf({ end, httpStatus: 200 }).outcome,
    );
    expect(outcomes).toEqual(["stopped", "unknown", "unknown"]);
  });
});

describe("calls nothing said the end of", () => {
  test("each kind past its lease is recorded once as unreported, ended when its lease did", async () => {
    const LAPSED_AGO = LEASE_PAST - PROVIDER_EXCHANGE_LEASE_MS;
    const it = await world();
    const session = await sessionCall(it, { leaseMs: -LAPSED_AGO });
    await turn(session.owner, 1, "running", LEASE_PAST + 60_000);
    const turnCall = await conversationCall(it, "m2", {
      startedAgoMs: LEASE_PAST,
    });
    const lapsed = [
      session,
      await judgmentCall(it, { leaseMs: -LAPSED_AGO }),
      turnCall,
      await conversationCall(it, "summary", {
        startedAgoMs: LEASE_PAST,
        state: "timed_out",
      }),
    ];
    expect(await sweep({ dryRun: true })).toEqual({ unreported: 4 });
    expect(await rows()).toEqual([]);
    expect(await sweep()).toEqual({ unreported: 4 });
    expect(await sweep()).toEqual({ unreported: 0 });
    const kept = await rows();
    expect(new Set(kept.map((row) => row.exchangeId))).toEqual(
      new Set(lapsed.map((call) => call.exchangeId)),
    );
    expect(kept.map((row) => row.kind).sort()).toEqual([
      "achievement_judgment",
      "m2",
      "session",
      "summary",
    ]);
    expect(kept.find((row) => row.kind === "m2")).toMatchObject({
      conversationId: turnCall.conversationId,
      requesterUserId: turnCall.requesterUserId,
    });
    for (const row of kept) {
      expect(row).toMatchObject({
        workspaceId: it.workspaceId,
        agentId: it.agentId,
        connectionId: it.connectionId,
        // Which turn it went in is not guessed.
        attemptId: row.kind === "session" ? session.owner.attemptId : null,
        turnSequence: null,
        model: RESERVE.model,
        endedAs: "unreported",
        httpStatus: null,
        firstHeaderMs: null,
        durationMs: null,
      });
      const lapsedAgo = Date.now() - row.endedAt.getTime();
      expect(Math.abs(lapsedAgo - LAPSED_AGO)).toBeLessThan(30_000);
    }
  });

  test("a call under way, released or already settled is left, and a pass takes no more than its limit", async () => {
    const it = await world();
    await sessionCall(it);
    await judgmentCall(it);
    await conversationCall(it, "m1");
    await conversationCall(it, "m1", { state: "timed_out" });
    const released = await sessionCall(it, { leaseMs: -1_000 });
    await db
      .update(providerExchanges)
      .set({ releasedAt: new Date() })
      .where(eq(providerExchanges.exchangeId, released.exchangeId));
    const judged = await judgmentCall(it, { leaseMs: -1_000 });
    await db
      .update(achievementJudgmentExchanges)
      .set({ releasedAt: new Date() })
      .where(eq(achievementJudgmentExchanges.exchangeId, judged.exchangeId));
    const settled = await sessionCall(it, { leaseMs: -1_000 });
    await db.insert(providerUsage).values({
      exchangeId: settled.exchangeId,
      sessionId: settled.owner.sessionId,
      attemptId: settled.owner.attemptId,
      ...RESERVE,
      costUsd: 0.1,
      pricedBy: "table",
    });
    expect(await sweep()).toEqual({ unreported: 0 });
    for (let call = 0; call < 3; call += 1) {
      await sessionCall(it, { leaseMs: -1_000 });
    }
    expect(await sweep({ limit: 2 })).toEqual({ unreported: 2 });
    expect(await sweep({ limit: 2 })).toEqual({ unreported: 1 });
  });

  test("a call whose money is held is not moved to file storage, and one moved after that is never recorded again", async () => {
    const it = await world();
    const old = { leaseMs: -1_000, startedAgoMs: LEASE_PAST };
    const exchange = await sessionCall(it, old);
    const reserved = await sessionCall(it, old);
    await db.insert(budgetReservations).values({
      callId: reserved.exchangeId,
      workspaceId: it.workspaceId,
      rootKind: "none",
      unmetered: false,
      costUsd: 0.01,
      tokens: 100,
      state: "reserved",
    });
    const judgment = await judgmentCall(it, old);
    const inFlight = await conversationCall(it, "m2", old);
    const timedOut = await conversationCall(it, "m1", {
      ...old,
      state: "timed_out",
    });
    const all = [exchange, reserved, judgment, inFlight, timedOut];
    expect(await sweep()).toEqual({ unreported: all.length });
    // The day they ended on is long past, and its sums were checked.
    const day = ago(40 * 86_400_000);
    await db.update(modelCalls).set({ endedAt: day, recordedAt: day });
    await db.insert(modelCallAddedDays).values({
      day: day.toISOString().slice(0, 10),
      calls: 0,
      checked: true,
    });
    const move = () =>
      archiveModelCalls(db, memoryBucket(), {
        afterDays: 30,
        dryRun: false,
        unread: async () => undefined,
      });

    expect(await move()).toMatchObject({ calls: 0, failed: 0 });

    // As the passes that settle them leave each, one at a time.
    const releasedAt = new Date();
    const settle = [
      () =>
        db
          .update(providerExchanges)
          .set({ releasedAt })
          .where(eq(providerExchanges.exchangeId, exchange.exchangeId)),
      async () => {
        await db
          .delete(providerExchanges)
          .where(eq(providerExchanges.exchangeId, reserved.exchangeId));
        expect(await move()).toMatchObject({ calls: 0, failed: 0 });
        await db
          .delete(budgetReservations)
          .where(eq(budgetReservations.callId, reserved.exchangeId));
      },
      () => db.update(achievementJudgmentExchanges).set({ releasedAt }),
      async () => {
        const { conversationCallId } = inFlight.owner;
        await db
          .delete(budgetReservations)
          .where(eq(budgetReservations.callId, conversationCallId));
        expect(await move()).toMatchObject({ calls: 0, failed: 0 });
        await db
          .update(conversationCalls)
          .set({ state: "resolved", endedAt: releasedAt })
          .where(
            eq(conversationCalls.id, conversationCallId as ConversationCallId),
          );
      },
      () =>
        db
          .delete(budgetReservations)
          .where(
            eq(budgetReservations.callId, timedOut.owner.conversationCallId),
          ),
    ];
    for (const settled of settle) {
      await settled();
      expect(await move()).toMatchObject({ calls: 1, failed: 0 });
      expect(await sweep()).toEqual({ unreported: 0 });
    }
    expect(await rows()).toEqual([]);
  });
});

test("recording failed calls changes no other table: not a cost, a budget or a usage total", async () => {
  const it = await world();
  const calls = [
    await sessionCall(it),
    await judgmentCall(it),
    await conversationCall(it, "m2"),
  ];
  await sessionCall(it, { leaseMs: -1_000 });
  const tables = rowsOf<{ name: string }>(
    await db.execute(
      sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`,
    ),
  ).filter(({ name }) => name !== getTableName(modelCalls));
  const contents = async () => {
    const all: Record<string, unknown> = {};
    for (const { name } of tables) {
      const [row] = rowsOf<{ rows: unknown }>(
        await db.execute(
          sql`SELECT json_agg(to_json(t) ORDER BY t::text) AS rows FROM ${sql.identifier(name)} t`,
        ),
      );
      all[name] = row?.rows;
    }
    return all;
  };
  const before = await contents();
  expect(before.budget_reservations).not.toBeNull();
  for (const call of calls) {
    await record(call, { endedAs: "error", httpStatus: 529 });
  }
  await sweep();
  expect(await rows()).toHaveLength(4);
  expect(await contents()).toEqual(before);
});
