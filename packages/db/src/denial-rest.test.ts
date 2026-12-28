import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type SessionId, webSessionIdSchema } from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  egressClientAddressOf,
  WORKER_LEASE_LOST_END_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, max, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { fromDbNow } from "./db-clock.ts";
import { readInSession } from "./handoffs/handoff-rows.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresSessionStops,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  attempts,
  checkpoints,
  deletedSources,
  editedSources,
  installationConfig,
  pendingRequests,
  queueMessages,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerCredentials,
  workerLaunches,
} from "./schema.ts";
import { cleanupKeepOf } from "./sessions/cleanup-keep.ts";
import { closeWithoutSurface } from "./sessions/close-participation.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./sessions/cut-turn-retry-since.ts";
import { enqueueWithin } from "./sessions/enqueue.ts";
import {
  detachedReclaimable,
  endedTurnMark,
  idleWorkerCondition,
  lastTurnStatus,
  unfinishedTurnMark,
} from "./sessions/index.ts";
import { settleStaleStatuses } from "./sessions/session-events.ts";
import { expression } from "./sessions/session-fragments.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession, claimLaunch, sendInput } from "./testing/sessions.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

/**
 * After a person denies a call, only what a person sends takes the session on.
 * Whatever else waits in its queue, or comes, starts no turn: it is kept, and
 * goes to the agent as material with their next words.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  // A cut-off turn may run again by itself.
  const value = sql`to_jsonb(clock_timestamp() - interval '1 minute')`;
  await db
    .insert(installationConfig)
    .values({ key: CUT_TURN_RETRY_SINCE_KEY, value })
    .onConflictDoUpdate({ target: installationConfig.key, set: { value } });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no owner");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  owner = { ...admin, actor: { ...actor, webSessionId } };
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
});

const BINDS = { egress_start_bind: true } as const;

async function bind(attemptId: string) {
  const [credential] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  const address = egressClientAddressOf("10.0.3.2");
  if (!credential || !address) throw new Error("no credential to bind");
  await createPostgresEgressForwardBinding(db).start({
    tokenHash: credential.tokenHash,
    client: address,
  });
}

type Worker = Pick<
  Awaited<ReturnType<typeof claimedSession>>,
  "principal" | "scope" | "executionId" | "sessionId"
>;
type Running = Worker & { turnId: string };

const handed = async (worker: Worker) =>
  (await gateway.nextInput(worker.principal, worker.scope)).input ?? null;

async function takesTurn(
  worker: Worker,
): Promise<Running & { message: string }> {
  const input = await handed(worker);
  if (!input) throw new Error("no input delivered");
  return { ...worker, turnId: input.turn_id, message: input.message };
}

async function running(): Promise<Running> {
  const worker = await claimedSession(db, gateway, owner, {
    capabilities: BINDS,
  });
  await bind(worker.scope.attempt_id);
  return takesTurn(worker);
}

async function nextWorker(sessionId: string): Promise<Worker> {
  const { worker } = await claimLaunch(db, gateway, sessionId);
  await bind(worker.scope.attempt_id);
  return { ...worker, sessionId };
}

async function asks(worker: Running) {
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: {
      kind: "permission",
      tool: "Bash",
      input: { command: "rm -rf build" },
    },
  });
  return requestId;
}

const answers = (
  worker: Worker,
  requestId: string,
  decision: "allow" | "deny",
) =>
  createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  }).answer(owner, worker.sessionId, {
    idempotencyKey: randomUUID(),
    body: { request_id: requestId, kind: "permission", decision },
  });

const denies = (worker: Worker, requestId: string) =>
  answers(worker, requestId, "deny");

async function ends(worker: Running, reason = "interrupted") {
  const [saved] = await db
    .select({ revision: sessions.checkpointRevision })
    .from(sessions)
    .where(eq(sessions.id, worker.sessionId));
  const revision = (saved?.revision ?? -1) + 1;
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    finalize_key: `${worker.scope.attempt_id}:${worker.turnId}`,
    final_source_sequence: 0,
    terminal: { status: "interrupted", reason, result: null, usage: null },
    ...(reason === "interrupted_before_input"
      ? { checkpoint: null }
      : {
          checkpoint: {
            revision,
            manifest_ref: `manifests/${revision}.json`,
            manifest_sha256: "c".repeat(64),
          },
        }),
  });
}

/** A session that rests: its first turn ended on a denied call. */
async function atRest() {
  const worker = await running();
  await denies(worker, await asks(worker));
  await ends(worker);
  return worker;
}

/** What a waiting poll asks between its reads: whether to read again. */
const pending = ({ scope }: Worker) =>
  createPostgresWorkerUnitOfWork(db).nextInputPending({
    fence: {
      sessionId: scope.session_id,
      attemptId: scope.attempt_id,
      leaseEpoch: scope.lease_epoch,
      executionGeneration: scope.execution_generation,
      authRevision: scope.auth_revision,
    },
    budget: { costUsd: 1_000, tokens: null },
  });

/** As a wait, a bot or a notice sends one: signed in as no one. */
const noOneSends = (sessionId: string, message: string) => {
  const { webSessionId: _, ...actor } = owner.actor ?? { userId: "" };
  return sendInput(db, { ...owner, actor } as Caller, sessionId, message);
};

/** An input stored as `values` say who sent it. */
const sends = (
  sessionId: string,
  message: string,
  values: Partial<typeof turns.$inferInsert>,
) =>
  db.transaction(async (tx) => {
    const [last] = await tx
      .select({ sequence: max(turns.sequence) })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    const [turn] = await tx
      .insert(turns)
      .values({
        sessionId,
        sequence: (last?.sequence ?? 0) + 1,
        message,
        status: "queued",
        ...values,
      })
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await enqueueWithin(tx, {
      sessionId: sessionId as SessionId,
      turnId: turn.id,
      payload: { message },
    });
  });

const BY_ROUTINE = {
  requesterKind: "routine",
  requesterId: randomUUID(),
  requesterAuth: { method: "routine" },
  sentByPerson: false,
} as const;

const turnsOf = (sessionId: string) =>
  db
    .select({
      message: turns.message,
      status: turns.status,
      reason: turns.terminalReason,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

const queued = async (sessionId: string) =>
  (await turnsOf(sessionId))
    .filter((turn) => turn.status === "queued")
    .map((turn) => turn.message);

const setAside = async (sessionId: string) =>
  (await turnsOf(sessionId))
    .filter((turn) => turn.reason === "taken_along")
    .map((turn) => turn.message);

async function standing(sessionId: string) {
  const [row] = await db
    .select({
      admission: sessions.admissionState,
      status: sessions.status,
      listed: unassignedSessions.sessionId,
    })
    .from(sessions)
    .leftJoin(unassignedSessions, eq(unassignedSessions.sessionId, sessions.id))
    .where(eq(sessions.id, sessionId));
  return { ...row, listed: row?.listed != null };
}
const AT_REST = {
  admission: "active",
  status: "idle",
  listed: false,
} as const;

const MATERIAL = "While your work was stopped, the following came in";
const REFUSED = "A person refused these calls of yours";

/** The turn that `words` started, with `along` in it as material, in order. */
function expectWords(
  message: string | undefined,
  words: string,
  along: readonly string[],
) {
  expect(message).toEndWith(words);
  expect(message).toContain(REFUSED);
  if (along.length === 0) expect(message).not.toContain(MATERIAL);
  else expect(message).toContain(MATERIAL);
  const at = along.map((text) => message?.indexOf(text) ?? -1);
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((a, b) => a - b));
}

test("what no person sent starts no turn after a denial, whenever it came, and asks for no worker", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await noOneSends(worker.sessionId, "checks finished");
  await denies(worker, requestId);
  await ends(worker);
  expect(await handed(worker)).toBeNull();
  await noOneSends(worker.sessionId, "look at it again");
  expect(await handed(worker)).toBeNull();
  expect(await queued(worker.sessionId)).toEqual([]);
  expect(await setAside(worker.sessionId)).toEqual([
    "checks finished",
    "look at it again",
  ]);
  expect(await standing(worker.sessionId)).toEqual(AT_REST);
  expect(await pending(worker)).toBe(false);
  // Its worker may go to another's work, and its thread reads as stopped.
  const id = expression(sql`${sessions.id}`);
  const read = await db
    .select({
      idle: sql<boolean>`${idleWorkerCondition()}`,
      coming: sql<string | null>`${unfinishedTurnMark(id)}`,
      last: sql<string | null>`${endedTurnMark(id)}`,
      status: lastTurnStatus(sql`${sessions.id}`),
    })
    .from(sessions)
    .innerJoin(
      workerLaunches,
      eq(workerLaunches.executionId, sessions.executionId),
    )
    .where(eq(sessions.id, worker.sessionId));
  expect(read).toEqual([
    { idle: true, coming: null, last: "idle:1:cut", status: "interrupted" },
  ]);
  // Nor does the sweep of statuses that say something else take it up.
  const stale = await settleStaleStatuses(db, {
    limit: 100,
    dryRun: true,
    onError: () => {},
  });
  expect(stale).not.toContain(worker.sessionId);
});

test("a person's next words are the one turn that takes it on, with what came as material and what was refused", async () => {
  const worker = await atRest();
  await noOneSends(worker.sessionId, "checks finished");
  await noOneSends(worker.sessionId, "look at it again");
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  expect(await pending(worker)).toBe(true);
  const taken = await takesTurn(worker);
  const along = ["checks finished", "look at it again"];
  expectWords(taken.message, "do the docs instead", along);
  // Handed out once more, it reads the same.
  expect((await handed(worker))?.message).toBe(taken.message);
  await ends(taken);
  expect(await handed(worker)).toBeNull();

  // The rest is over: what comes now starts a turn as before.
  await noOneSends(worker.sessionId, "checks finished again");
  const after = await handed(worker);
  expect(after?.message).toEndWith("checks finished again");
  expect(after?.message).not.toContain(MATERIAL);
});

test("what a person sent before the denial takes it on at once, with what else waited, before it or behind", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await noOneSends(worker.sessionId, "checks finished");
  await sendInput(db, owner, worker.sessionId, "and then the docs");
  await noOneSends(worker.sessionId, "look at it again");
  await denies(worker, requestId);
  await ends(worker);
  const taken = await takesTurn(worker);
  const along = ["checks finished", "look at it again"];
  expectWords(taken.message, "and then the docs", along);
  await ends(taken);
  expect(await handed(worker)).toBeNull();
});

test("the turn of their words names the posts and the writers of what it takes along, also of what came behind it", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await sendInput(db, owner, worker.sessionId, "and then the docs");
  const post = { team_id: "T1", channel_id: "C1", ts: "1.000100" };
  const writer = { kind: "unknown", standing: "unknown" } as const;
  await sends(worker.sessionId, "a post of another", {
    requesterKind: "agent",
    sources: { direct: [post], inherited: [] },
    textAuthors: [writer],
  });
  await denies(worker, requestId);
  await ends(worker);
  await takesTurn(worker);
  const [words] = await db
    .select({ sources: turns.sources })
    .from(turns)
    .where(and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 2)));
  expect(words?.sources).toEqual({ direct: [], inherited: [post] });
  const heard = await readInSession(db, worker.sessionId, 2);
  expect(heard.sources).toEqual({ direct: [], inherited: [post] });
  expect(heard.textAuthors).toContainEqual(writer);
  const before = await readInSession(db, worker.sessionId, 1);
  expect(before.textAuthors).not.toContainEqual(writer);
});

test.each(["deleted", "edited"] as const)(
  "a post %s since it came does not go along, nor again once it did",
  async (how) => {
    const worker = await atRest();
    const [session] = await db
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    const workspaceId = session?.workspaceId;
    if (!workspaceId) throw new Error("no workspace");
    const post = (ts: string) => ({ team_id: "T1", channel_id: "C1", ts });
    const changes = async (ts: string) => {
      const at = { workspaceId, teamId: "T1", channelId: "C1", ts };
      const now = new Date();
      if (how === "deleted") {
        await db.insert(deletedSources).values({ ...at, deletedAt: now });
      } else {
        await db.insert(editedSources).values({ ...at, editedAt: now });
      }
    };
    for (const [ts, text] of [
      ["1.000100", "the first words"],
      ["1.000200", "the later words"],
      ["1.000300", "the words that stay"],
    ] as const) {
      await sends(worker.sessionId, text, {
        requesterKind: "agent",
        sources: { direct: [post(ts)], inherited: [] },
        textAuthors: [],
      });
    }
    await changes("1.000100");
    await sendInput(db, owner, worker.sessionId, "do the docs instead");
    const taken = await takesTurn(worker);
    expectWords(taken.message, "do the docs instead", [
      "the later words",
      "the words that stay",
    ]);
    expect(taken.message).not.toContain("the first words");

    await changes("1.000200");
    const again = (await handed(worker))?.message;
    expectWords(again, "do the docs instead", ["the words that stay"]);
    expect(again).not.toContain("the later words");
  },
);

test("a call denied again after their words rests it again, until the next", async () => {
  const worker = await atRest();
  await noOneSends(worker.sessionId, "the build is out");
  await sendInput(db, owner, worker.sessionId, "second");
  const second = await takesTurn(worker);
  await denies(worker, await asks(second));
  await ends(second);
  await noOneSends(worker.sessionId, "checks finished");
  expect(await handed(worker)).toBeNull();
  await sendInput(db, owner, worker.sessionId, "third");
  const third = await takesTurn(worker);
  expectWords(third.message, "third", ["checks finished"]);
  expect(third.message).not.toContain("the build is out");
});

describe("what was queued to go on from a turn before does not run at rest", () => {
  const goesOnFrom = (sessionId: string, turn: string, reason: string) =>
    sends(sessionId, "Go on.", {
      requesterKind: "agent",
      requesterAuth: {
        method: "unauthenticated",
        carried_from: { turn, reason },
      },
    });

  test("from the denied call", async () => {
    const worker = await atRest();
    await goesOnFrom(worker.sessionId, "1", "continuation");
    expect(await queued(worker.sessionId)).toEqual([]);
  });

  test("from a call that got no answer", async () => {
    const worker = await running();
    const left = await asks(worker);
    await denies(worker, await asks(worker));
    await ends(worker);
    await db
      .update(pendingRequests)
      .set({ settledReason: "expired" })
      .where(eq(pendingRequests.requestId, left));
    await goesOnFrom(worker.sessionId, "1", "continuation");
    expect(await queued(worker.sessionId)).toEqual([]);
  });

  test("from a turn no person sent, cut by the platform: its words are no material either", async () => {
    const worker = await atRest();
    await noOneSends(worker.sessionId, "checks finished");
    await goesOnFrom(worker.sessionId, "2", "boundary_stop");
    expect(await queued(worker.sessionId)).toEqual([]);
    await sendInput(db, owner, worker.sessionId, "do the docs instead");
    const taken = await takesTurn(worker);
    expectWords(taken.message, "do the docs instead", ["checks finished"]);
    expect(taken.message).not.toContain("Go on.");
  });
});

describe("the worker goes after the denial", () => {
  const goes = {
    "once it ended the turn": async (worker: Running) => {
      await ends(worker);
      await confirmExecutionGone(db, worker.executionId);
    },
    "with no word": (worker: Running) =>
      confirmExecutionGone(db, worker.executionId),
    "having lost its lease": async (worker: Running) => {
      await db
        .update(attempts)
        .set({ leaseExpiresAt: fromDbNow(-1_000) })
        .where(eq(attempts.id, worker.scope.attempt_id));
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: worker.executionId,
        now: new Date(),
        endReason: WORKER_LEASE_LOST_END_REASON,
      });
    },
  };

  test.each(Object.keys(goes) as (keyof typeof goes)[])(
    "%s: the turn does not run again by itself, what came is kept, and a person's words bring a worker for both",
    async (how) => {
      const worker = await running();
      const requestId = await asks(worker);
      await noOneSends(worker.sessionId, "checks finished");
      await denies(worker, requestId);
      await goes[how](worker);
      expect(await queued(worker.sessionId)).toEqual([]);
      expect(await standing(worker.sessionId)).toEqual(AT_REST);
      await noOneSends(worker.sessionId, "look at it again");
      expect(await standing(worker.sessionId)).toEqual(AT_REST);

      await sendInput(db, owner, worker.sessionId, "do the docs instead");
      expect(await standing(worker.sessionId)).toEqual({
        admission: "active",
        status: "queued",
        listed: true,
      });
      const input = await handed(await nextWorker(worker.sessionId));
      expectWords(input?.message, "do the docs instead", [
        "checks finished",
        "look at it again",
      ]);
    },
  );

  test.each(["with no word", "having lost its lease"] as const)(
    "%s, with nothing behind it: a denied turn does not run again, one nobody denied does",
    async (how) => {
      const denied = await running();
      await denies(denied, await asks(denied));
      await goes[how](denied);
      expect(await queued(denied.sessionId)).toEqual([]);

      const cut = await running();
      await asks(cut);
      await goes[how](cut);
      expect(await queued(cut.sessionId)).toHaveLength(1);
    },
  );

  test.each(["with no word", "having lost its lease"] as const)(
    "%s, at work on the person's next words: they run again with what came",
    async (how) => {
      const worker = await atRest();
      await noOneSends(worker.sessionId, "checks finished");
      await sendInput(db, owner, worker.sessionId, "do the docs instead");
      await goes[how](await takesTurn(worker));
      // Its next worker is not to wait out what a lost one costs.
      await db
        .update(sessions)
        .set({ restoreRetryAt: null })
        .where(eq(sessions.id, worker.sessionId));
      const input = await handed(await nextWorker(worker.sessionId));
      expectWords(input?.message, "do the docs instead", ["checks finished"]);
    },
  );
});

describe("the platform loses the worker at work on the person's words, with an input of no person's behind", () => {
  const noWait = (sessionId: string) =>
    db
      .update(sessions)
      .set({ restoreRetryAt: null })
      .where(eq(sessions.id, sessionId));
  const lost = {
    "with no word": (worker: Running) =>
      confirmExecutionGone(db, worker.executionId),
    "having lost its lease": async (worker: Running) => {
      await db
        .update(attempts)
        .set({ leaseExpiresAt: fromDbNow(-1_000) })
        .where(eq(attempts.id, worker.scope.attempt_id));
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: worker.executionId,
        now: new Date(),
        endReason: WORKER_LEASE_LOST_END_REASON,
      });
    },
    "having reached outside": async (worker: Running) => {
      await db
        .update(turns)
        .set({ forwardAllowedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(turns.sessionId, worker.sessionId),
            eq(turns.sequence, Number(worker.turnId)),
          ),
        );
      await confirmExecutionGone(db, worker.executionId);
    },
    "with no place to save": async (worker: Running) => {
      await gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: worker.turnId,
        finalize_key: `${worker.scope.attempt_id}:${worker.turnId}`,
        final_source_sequence: 0,
        terminal: {
          status: "failed",
          reason: "storage_unavailable",
          result: null,
          usage: null,
        },
        checkpoint: null,
      });
      await gateway.release(worker.principal, {
        ...worker.scope,
        reason: "the object store is unreachable",
      });
      await confirmExecutionGone(db, worker.executionId);
    },
  };

  test.each(Object.keys(lost) as (keyof typeof lost)[])(
    "%s: their words go on, with it and with what came before",
    async (how) => {
      const worker = await atRest();
      const id = worker.sessionId;
      await noOneSends(id, "checks finished");
      await sendInput(db, owner, id, "do the docs instead");
      const words = await takesTurn(worker);
      await noOneSends(id, "look at it again");
      await lost[how](words);
      await noWait(id);
      const next = await nextWorker(id);
      const taken = await takesTurn(next);
      expectWords(taken.message, "look at it again", [
        "checks finished",
        "do the docs instead",
      ]);
      expect(taken.message.split("checks finished")).toHaveLength(2);
      expect(await setAside(id)).toEqual(["checks finished"]);

      // The rest is over with it.
      await ends(taken);
      await noOneSends(id, "checks finished again");
      const after = await takesTurn(next);
      expect(after.message).not.toContain(MATERIAL);
      expect(after.message).not.toContain(REFUSED);
    },
  );

  test("and once more, at work on what went on from them: it runs again, still with what came", async () => {
    const worker = await atRest();
    const id = worker.sessionId;
    await noOneSends(id, "checks finished");
    await sendInput(db, owner, id, "do the docs instead");
    const words = await takesTurn(worker);
    await noOneSends(id, "look at it again");
    await lost["with no word"](words);
    await noWait(id);
    const second = await takesTurn(await nextWorker(id));
    await lost["with no word"](second);
    await noWait(id);
    const third = await takesTurn(await nextWorker(id));
    expectWords(third.message, "look at it again", ["checks finished"]);
  });

  test("a run of a denied call's turn is none of their words: it stays at rest", async () => {
    const worker = await atRest();
    const id = worker.sessionId;
    await sendInput(db, owner, id, "do the docs instead");
    const words = await takesTurn(worker);
    await denies(worker, await asks(words));
    await lost["with no word"](words);
    await noOneSends(id, "look at it again");
    expect(await queued(id)).toEqual([]);
  });

  test("the run of their words again is taken out of the line by a person: it rests again", async () => {
    const worker = await atRest();
    const id = worker.sessionId;
    await sendInput(db, owner, id, "do the docs instead");
    await lost["with no word"](await takesTurn(worker));
    expect(await queued(id)).toEqual(["do the docs instead"]);
    await createPostgresSessionStops(db).cancelQueued({
      principal: owner,
      sessionId: id,
      idempotencyKey: randomUUID(),
    });
    await noOneSends(id, "look at it again");
    expect(await queued(id)).toEqual([]);
    expect(await setAside(id)).toEqual(["look at it again"]);
  });

  test("an emergency stop is no loss: what comes after it waits for a person's words", async () => {
    const worker = await atRest();
    const id = worker.sessionId;
    await sendInput(db, owner, id, "do the docs instead");
    const words = await takesTurn(worker);
    await lost["having reached outside"](words);
    await noOneSends(id, "checks finished");
    expect(await queued(id)).toEqual(["checks finished"]);
    await db
      .update(turns)
      .set({ terminalReason: "emergency_stopped" })
      .where(and(eq(turns.sessionId, id), eq(turns.sequence, 2)));
    await noOneSends(id, "look at it again");
    expect(await queued(id)).toEqual([]);
  });
});

describe("the turn of the person's words does not come to them", () => {
  const inVain = {
    "stopped before the agent had it": async (worker: Worker) => {
      await ends(await takesTurn(worker), "interrupted_before_input");
    },
    "taken out of the line by a person": async (worker: Worker) => {
      await createPostgresSessionStops(db).cancelQueued({
        principal: owner,
        sessionId: worker.sessionId,
        idempotencyKey: randomUUID(),
      });
      expect(await queued(worker.sessionId)).toEqual([]);
    },
  };
  test.each(Object.keys(inVain) as (keyof typeof inVain)[])(
    "%s: the session rests still, and their next words bring what came",
    async (how) => {
      const worker = await atRest();
      await noOneSends(worker.sessionId, "checks finished");
      await sendInput(db, owner, worker.sessionId, "do the docs instead");
      await inVain[how](worker);
      await noOneSends(worker.sessionId, "look at it again");
      expect(await handed(worker)).toBeNull();
      await sendInput(db, owner, worker.sessionId, "the docs, please");
      const taken = await takesTurn(worker);
      expectWords(taken.message, "the docs, please", [
        "checks finished",
        "look at it again",
      ]);
    },
  );
});

test("a session stopped at rest and resumed is still at rest", async () => {
  const worker = await atRest();
  await noOneSends(worker.sessionId, "checks finished");
  await confirmExecutionGone(db, worker.executionId);
  const [stopped] = await db
    .update(sessions)
    .set({ admissionState: "stopped", status: "stopped" })
    .where(eq(sessions.id, worker.sessionId))
    .returning({ revision: sessions.revision });
  const resumed = await createPostgresSessionControl(db).resumeAtomic({
    principal: owner,
    sessionId: worker.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: "resume",
    expectedRevision: stopped?.revision ?? -1,
    now: new Date(),
  });
  expect(resumed.outcome).toBe("accepted");
  expect(await queued(worker.sessionId)).toEqual([]);
  expect(await setAside(worker.sessionId)).toEqual(["checks finished"]);
  expect(await standing(worker.sessionId)).toEqual(AT_REST);
});

test("what came does not keep a session at rest from being cleaned up", async () => {
  const worker = await atRest();
  await confirmExecutionGone(db, worker.executionId);
  await db
    .update(workerLaunches)
    .set({ slotReleasedAt: new Date() })
    .where(eq(workerLaunches.executionId, worker.executionId));
  const keep = () => cleanupKeepOf(db, worker.sessionId, closeWithoutSurface);
  const before = await keep();
  await noOneSends(worker.sessionId, "checks finished");
  expect(await keep()).toBe(before);
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  expect(await keep()).not.toBe(before);
});

test("what came does not keep the workspace volume of a session at rest", async () => {
  const worker = await atRest();
  await confirmExecutionGone(db, worker.executionId);
  await db
    .update(sessions)
    .set({ updatedAt: sql`now() - interval '2 days'` })
    .where(eq(sessions.id, worker.sessionId));
  const reclaimable = () =>
    detachedReclaimable(db, worker.sessionId, new Date(), 24 * 60 * 60 * 1_000);
  expect(await reclaimable()).toBe(true);
  await noOneSends(worker.sessionId, "checks finished");
  expect(await reclaimable()).toBe(true);
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  expect(await reclaimable()).toBe(false);
});

test("the receipt of what came says it does not run, a person's that it waits", async () => {
  const worker = await atRest();
  await noOneSends(worker.sessionId, "checks finished");
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  const said = await db
    .select({ status: receipts.status, error: receipts.error })
    .from(receipts)
    .where(
      sql`${receipts.operation} = 'append_message'
        AND ${receipts.targetRef} ->> 'session_id' = ${worker.sessionId}`,
    )
    .orderBy(sql`(${receipts.targetRef} ->> 'turn_id')::int`);
  expect(said).toEqual([
    {
      status: "failed",
      error: expect.objectContaining({ code: "CONTROL_SUPERSEDED" }),
    },
    { status: "accepted", error: null },
  ]);
});

describe("a message sent with a key", () => {
  const key = randomUUID();
  const other = randomUUID();
  test.each([
    ["the key that denied", key, key, true],
    ["another than denied", key, other, false],
    ["any, where a person denied", null, key, false],
  ] as const)("%s", async (_, denier, sender, takesOn) => {
    const worker = await atRest();
    if (denier !== null) {
      await db
        .update(pendingRequests)
        .set({
          answeredBy: {
            principal: { kind: "api_key", id: denier },
            actor_user_id: null,
            agent_id: null,
          },
        })
        .where(eq(pendingRequests.sessionId, worker.sessionId));
    }
    await sends(worker.sessionId, "go on with the docs", {
      requesterKind: "api_key",
      requesterId: sender,
      requesterAuth: { method: "service_key" },
      sentByPerson: false,
    });
    expect(await queued(worker.sessionId)).toEqual(
      takesOn ? ["go on with the docs"] : [],
    );
    if (takesOn) return;
    await sendInput(db, owner, worker.sessionId, "do the docs instead");
    expect(await queued(worker.sessionId)).toEqual(["do the docs instead"]);
  });
});

describe("a routine's run", () => {
  test("goes on from what it waited for though a call of it was denied", async () => {
    const worker = await running();
    await db
      .update(turns)
      .set(BY_ROUTINE)
      .where(eq(turns.sessionId, worker.sessionId));
    const requestId = await asks(worker);
    await noOneSends(worker.sessionId, "checks finished");
    await denies(worker, requestId);
    await ends(worker);
    expect(await standing(worker.sessionId)).toMatchObject({
      status: "queued",
    });
  });

  test.each([
    ["the run", BY_ROUTINE],
    [
      "what an earlier run waited for",
      {
        requesterKind: "agent",
        requesterAuth: {
          method: "wait",
          wait_id: randomUUID(),
          root: {
            requester_kind: "routine",
            requester_id: BY_ROUTINE.requesterId,
            requester_auth: BY_ROUTINE.requesterAuth,
          },
          carried_from: { turn: "1", reason: "wait" },
        },
        sentByPerson: false,
      },
    ],
  ])(
    "beside a person's denial: %s starts by itself, takes nothing that came along and ends no rest",
    async (_, by) => {
      const worker = await running();
      const requestId = await asks(worker);
      await noOneSends(worker.sessionId, "checks finished");
      await sends(worker.sessionId, "the weekly report", by);
      await denies(worker, requestId);
      await ends(worker);
      expect(await queued(worker.sessionId)).toEqual(["the weekly report"]);
      expect(await setAside(worker.sessionId)).toEqual(["checks finished"]);

      // Its own word to the queue is enough: who may have it run is not here.
      const [run] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, worker.sessionId),
            eq(turns.status, "queued"),
          ),
        );
      await db
        .update(turns)
        .set({
          status: "completed",
          deliveryStartedAt: sql`clock_timestamp()`,
          endedAt: sql`clock_timestamp()`,
        })
        .where(eq(turns.id, run?.id ?? -1));
      await db
        .delete(queueMessages)
        .where(eq(queueMessages.turnId, run?.id ?? -1));

      await noOneSends(worker.sessionId, "look at it again");
      expect(await handed(worker)).toBeNull();
      await sendInput(db, owner, worker.sessionId, "do the docs instead");
      const taken = await takesTurn(worker);
      expectWords(taken.message, "do the docs instead", [
        "checks finished",
        "look at it again",
      ]);
    },
  );
});

describe("a request of a turn before, its worker gone to save", () => {
  /** Leaves the turn's request open for an answer, its session active. */
  async function parks(worker: Running, requestId: string) {
    const [turn] = await db
      .update(turns)
      .set({
        status: "interrupted",
        endedAt: sql`now()`,
        terminalReason: "input_wait_parked",
      })
      .where(
        and(
          eq(turns.sessionId, worker.sessionId),
          eq(turns.sequence, Number(worker.turnId)),
        ),
      )
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await db
      .update(pendingRequests)
      .set({ parkedAt: sql`now()` })
      .where(eq(pendingRequests.requestId, requestId));
    await db.delete(queueMessages).where(eq(queueMessages.turnId, turn.id));
    await client.exec("SET session_replication_role = replica");
    await db.insert(checkpoints).values({
      sessionId: worker.sessionId,
      revision: 0,
      manifestRef: `manifests/${worker.sessionId}/0`,
      manifestSha256: "c".repeat(64),
      parentRevision: null,
      turnId: turn.id,
    });
    await client.exec("SET session_replication_role = origin");
    await db
      .update(sessions)
      .set({ checkpointRevision: 0 })
      .where(eq(sessions.id, worker.sessionId));
  }

  test("denied while a person's later turn runs: that turn goes on when the platform cuts it, and ends no rest", async () => {
    const worker = await running();
    const old = await asks(worker);
    await parks(worker, old);
    await sendInput(db, owner, worker.sessionId, "do the docs");
    const second = await takesTurn(worker);
    await denies(worker, old);
    await ends(second, "ran_long");
    expect(await queued(worker.sessionId)).toHaveLength(1);
    expect(await handed(worker)).not.toBeNull();
    await noOneSends(worker.sessionId, "checks finished");
    expect(await setAside(worker.sessionId)).toEqual(["checks finished"]);
  });

  test("denied while a person's later turn runs: that turn runs again when its worker is lost, and ends no rest", async () => {
    const worker = await running();
    const old = await asks(worker);
    await parks(worker, old);
    await sendInput(db, owner, worker.sessionId, "do the docs");
    await takesTurn(worker);
    await denies(worker, old);
    await confirmExecutionGone(db, worker.executionId);
    await db
      .update(sessions)
      .set({ restoreRetryAt: null })
      .where(eq(sessions.id, worker.sessionId));
    const input = await handed(await nextWorker(worker.sessionId));
    expect(input?.message).toContain("do the docs");
    await noOneSends(worker.sessionId, "checks finished");
    expect(await setAside(worker.sessionId)).toEqual(["checks finished"]);
  });

  test("denied while the session waits for a worker: it is out of the line", async () => {
    const worker = await running();
    const requestId = await asks(worker);
    await parks(worker, requestId);
    await confirmExecutionGone(db, worker.executionId);
    await noOneSends(worker.sessionId, "checks finished");
    expect(await standing(worker.sessionId)).toMatchObject({
      status: "queued",
      listed: true,
    });
    await denies(worker, requestId);
    expect(await standing(worker.sessionId)).toEqual(AT_REST);
  });

  test("allowed after another was denied: that work alone goes on, and the session rests again", async () => {
    const worker = await running();
    const old = await asks(worker);
    await parks(worker, old);
    await sendInput(db, owner, worker.sessionId, "do the docs");
    const second = await takesTurn(worker);
    await denies(worker, await asks(second));
    await ends(second);
    await noOneSends(worker.sessionId, "checks finished");
    await answers(worker, old, "allow");
    // What was allowed goes to the next worker, which is claimed with it.
    expect(await handed(worker)).toBeNull();
    await confirmExecutionGone(db, worker.executionId);
    const next = await nextWorker(worker.sessionId);
    const allowed = await takesTurn(next);
    expect(allowed.message).not.toContain(MATERIAL);
    await ends(allowed);
    await noOneSends(worker.sessionId, "look at it again");
    expect(await handed(next)).toBeNull();
    await sendInput(db, owner, worker.sessionId, "do the docs instead");
    const taken = await takesTurn(next);
    expectWords(taken.message, "do the docs instead", [
      "checks finished",
      "look at it again",
    ]);
  });
});
