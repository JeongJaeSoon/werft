import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerCapabilities } from "@werft-ai/contracts";
import {
  sessionAgentText,
  WORKER_LEASE_LOST_END_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { fromDbNow } from "./db-clock.ts";
import {
  createPostgresSessionControl,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  agentReleases,
  agentVersions,
  attempts,
  checkpoints,
  sessions,
  turns,
} from "./schema.ts";
import { NEW_WORKER_LINE } from "./sessions/cut-off-input.ts";
import { cancelQueuedInput, stoppedBy } from "./sessions/queued-input.ts";
import {
  checkpointOf,
  finalizeTurn,
  finishTurn,
  runNextTurn,
  type TestWorker,
  testWorkerGateway,
} from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "./testing/sessions.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  TEST_MODEL,
} from "./testing/spec-pins.ts";

/**
 * The agent's instructions reach a work session twice: whole in the claim's
 * runtime_config, for a worker that announced `agents_md`, and as a turn's
 * preface when they changed since the session's previous turn. A resumed
 * engine replays the system prompt it recorded, so the preface is what tells
 * it of a change, on whichever attempt the next turn runs.
 */

const OWNER = testCaller(randomUUID());
const CAPABLE: WorkerCapabilities = { agents_md: true };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
});

afterEach(async () => {
  await client.close();
});

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");
/** What a session of the fixture agent follows when its card holds `text`. */
const told = (text: string | null) =>
  sessionAgentText({ name: "fixture agent", agentsMd: text });
const cardOf = (text: string | null) =>
  text === null ? {} : { agents_md: text };

/** A session on a release whose card holds `text`. */
async function sessionWith(text: string | null) {
  const release = await makeFixtureRelease(db, { card: cardOf(text) });
  const sessionId = await queuedSession(db, {
    principal: OWNER,
    agentReleaseId: release,
  });
  return { release, sessionId };
}

/** A later release of the agent, made active, whose card holds `text`. */
async function activatedWith(
  earlier: string,
  text: string | null,
  spec: Parameters<typeof activatedRelease>[2] = {},
) {
  const [row] = await db
    .select({ version: agentVersions })
    .from(agentReleases)
    .innerJoin(agentVersions, eq(agentVersions.id, agentReleases.versionId))
    .where(eq(agentReleases.id, earlier));
  if (!row) throw new Error("no version");
  const { agents_md: _, ...card } = row.version.card as Record<string, unknown>;
  const versionId = randomUUID();
  const next = { ...card, ...cardOf(text) };
  await db.insert(agentVersions).values({
    ...row.version,
    id: versionId,
    versionNo: row.version.versionNo + 1,
    card: next,
    contentSha256: digestOf(JSON.stringify(next)),
  });
  return activatedRelease(db, earlier, spec, { versionId });
}

/** The worker ends a turn whose input it never sent to its engine. */
const endedUnsent = (
  worker: TestWorker,
  turnId: string,
  status: "interrupted" | "failed",
  reason: string,
  checkpoint: ReturnType<typeof checkpointOf> | null = null,
) =>
  gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status, reason, result: null, usage: null },
    checkpoint,
  });

/** The worker's restore passed over the pointer and stands on `revision`. */
const fellBack = (worker: TestWorker, revision: number) =>
  db
    .update(sessions)
    .set({
      checkpointFallbackRevision: revision,
      checkpointRestoreAttemptId: worker.scope.attempt_id,
    })
    .where(eq(sessions.id, worker.scope.session_id));

/** The worker's lease runs out mid-turn and the scheduler sees it gone. */
async function leaseLost(worker: TestWorker) {
  await db
    .update(attempts)
    .set({ leaseExpiresAt: fromDbNow(-1_000) })
    .where(eq(attempts.id, worker.scope.attempt_id));
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
    endReason: WORKER_LEASE_LOST_END_REASON,
  });
}

async function next(worker: TestWorker) {
  const answer = await gateway.nextInput(worker.principal, worker.scope);
  if (!answer.input) throw new Error("no input delivered");
  return answer.input;
}

async function turnRow(sessionId: string, turnId: string) {
  const [row] = await db
    .select({ digest: turns.agentsMdDigest, message: turns.message })
    .from(turns)
    .where(
      and(eq(turns.sessionId, sessionId), eq(turns.sequence, Number(turnId))),
    );
  return row;
}

/**
 * The session's first turn ran under `before` on one worker, which went;
 * `after` is in force when the next worker claims the second.
 */
async function secondTurn(before: string | null, after: string | null) {
  const { release, sessionId } = await sessionWith(before);
  const first = await claimLaunch(db, gateway, sessionId, CAPABLE);
  await runNextTurn(gateway, first.worker);
  await confirmExecutionGone(db, first.worker.executionId);
  if (after !== before) await activatedWith(release, after);
  await sendInput(db, OWNER, sessionId, "second input");
  return { sessionId, ...(await claimLaunch(db, gateway, sessionId, CAPABLE)) };
}

const RESTARTS: WorkerCapabilities = { ...CAPABLE, workspace_restore: true };

/**
 * The session's first turn ran under "Be brief."; a new context was asked
 * for once `after` was in force, and a second input waits for its worker.
 */
async function restarted(after: string) {
  const { release, sessionId } = await sessionWith("Be brief.");
  const { worker } = await claimLaunch(db, gateway, sessionId, CAPABLE);
  await runNextTurn(gateway, worker);
  await confirmExecutionGone(db, worker.executionId);
  const later = await activatedWith(release, after);
  await db
    .update(sessions)
    .set({ contextRestartRequestedAt: new Date() })
    .where(eq(sessions.id, sessionId));
  await sendInput(db, OWNER, sessionId, "second input");
  return { later, sessionId };
}

describe("agent instructions in the claim", () => {
  test("a worker that announced agents_md is handed the instructions whole", async () => {
    const text = `Answer as the release reviewer. ${randomUUID()}`;
    const { sessionId } = await sessionWith(text);
    const { claimed } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    expect(claimed.runtime_config.agents_md).toBe(told(text));
  });

  test("a worker that did not announce agents_md is handed none, and its claim goes through", async () => {
    const { sessionId } = await sessionWith("Be brief.");
    const { claimed } = await claimLaunch(db, gateway, sessionId, {});
    expect(claimed.session_id).toBe(sessionId);
    expect("agents_md" in claimed.runtime_config).toBe(false);
  });

  test("a preview session keeps its own release's instructions when another release is active", async () => {
    const { release, sessionId } = await sessionWith("own");
    await db
      .update(sessions)
      .set({ preview: true })
      .where(eq(sessions.id, sessionId));
    await activatedWith(release, "active");
    const { claimed } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    expect(claimed.runtime_config.agents_md).toBe(told("own"));
  });
});

describe("a turn's preface", () => {
  test("the first turn carries none and records the digest it was handed out under", async () => {
    const text = `Be brief. ${randomUUID()}`;
    const { sessionId } = await sessionWith(text);
    const { worker } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    const first = await next(worker);
    expect(first.preface).toBeUndefined();
    expect((await turnRow(sessionId, first.turn_id))?.digest).toBe(
      digestOf(told(text)),
    );
  });

  test("unchanged instructions add no preface", async () => {
    const { worker } = await secondTurn("Be brief.", "Be brief.");
    expect((await next(worker)).preface).toBeUndefined();
  });

  test("changed instructions come whole as the preface, the turn records their digest, and the person's input stays theirs", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, claimed, worker } = await secondTurn("Be brief.", after);
    expect(claimed.runtime_config.agents_md).toBe(told(after));
    const second = await next(worker);
    expect(second.preface).toEqual({ agents_md: told(after) });
    expect(second.message).toBe(`${NEW_WORKER_LINE}\n\nsecond input`);
    expect(await turnRow(sessionId, second.turn_id)).toEqual({
      digest: digestOf(told(after)),
      message: "second input",
    });
  });

  test("instructions taken out come as a preface of the agent's name alone", async () => {
    const { sessionId, worker } = await secondTurn("Be brief.", null);
    const second = await next(worker);
    expect(second.preface).toEqual({ agents_md: told(null) });
    expect((await turnRow(sessionId, second.turn_id))?.digest).toBe(
      digestOf(told(null)),
    );
  });

  test("a third turn is weighed against the second, not the first", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, worker } = await secondTurn("Be brief.", after);
    await runNextTurn(gateway, worker);
    await sendInput(db, OWNER, sessionId, "third input");
    expect((await next(worker)).preface).toBeUndefined();
  });

  test("an earlier turn that was never handed out is passed over", async () => {
    const { sessionId } = await sessionWith("Be brief.");
    const { worker } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    await runNextTurn(gateway, worker);
    await sendInput(db, OWNER, sessionId, "withdrawn input");
    await cancelQueuedInput(db, {
      sessionId,
      now: new Date(),
      ...stoppedBy("emergency stop"),
    });
    await sendInput(db, OWNER, sessionId, "third input");
    const third = await next(worker);
    expect(third.message).toBe("third input");
    expect(third.preface).toBeUndefined();
  });

  for (const [status, reason] of [
    ["interrupted", "interrupted_before_input"],
    ["failed", "turn_timeout_before_input"],
  ] as const) {
    test(`a turn that ended ${reason} leaves its preface to the next turn, and only to that one`, async () => {
      const after = `Be thorough. ${randomUUID()}`;
      const { sessionId, worker } = await secondTurn("Be brief.", after);
      await endedUnsent(worker, (await next(worker)).turn_id, status, reason);
      await sendInput(db, OWNER, sessionId, "third input");
      const third = await next(worker);
      expect(third.preface).toEqual({ agents_md: told(after) });
      expect(third.message).toBe(`${NEW_WORKER_LINE}\n\nthird input`);
      await finishTurn(gateway, worker, third.turn_id, false);
      await sendInput(db, OWNER, sessionId, "fourth input");
      expect((await next(worker)).preface).toBeUndefined();
    });
  }

  test("a turn a lost worker took with it leaves its preface to the next worker's", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, worker } = await secondTurn("Be brief.", after);
    await next(worker);
    await leaseLost(worker);
    await sendInput(db, OWNER, sessionId, "third input");
    const { worker: replacing } = await claimLaunch(
      db,
      gateway,
      sessionId,
      CAPABLE,
    );
    expect((await next(replacing)).preface).toEqual({ agents_md: told(after) });
  });

  test("a turn that server shutdowns cut again and again carries its preface once: not its continuations, nor the person's reply once it is held", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, worker } = await secondTurn("Be brief.", after);
    let current = worker;
    const handed = [];
    // The turn and its three continuations; the fourth shutdown holds it.
    for (let revision = 1; revision <= 4; revision += 1) {
      const { turn_id, preface } = await next(current);
      handed.push(preface);
      await gateway.finalize(current.principal, {
        ...current.scope,
        turn_id,
        finalize_key: `${current.scope.attempt_id}:${turn_id}`,
        final_source_sequence: 0,
        terminal: {
          status: "interrupted",
          reason: "worker_drained",
          result: null,
          usage: null,
        },
        checkpoint: checkpointOf(sessionId, revision),
      });
      await confirmExecutionGone(db, current.executionId);
      if (revision === 4) await sendInput(db, OWNER, sessionId, "go on");
      current = (await claimLaunch(db, gateway, sessionId, CAPABLE)).worker;
    }
    const reply = await next(current);
    expect(reply.message).toBe(`${NEW_WORKER_LINE}\n\ngo on`);
    expect([...handed, reply.preface]).toEqual([
      { agents_md: told(after) },
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("when a lost worker took the session's only turn, the next worker's claim has the instructions and its first turn carries none", async () => {
    const { release, sessionId } = await sessionWith("Be brief.");
    const { worker } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    await next(worker);
    await leaseLost(worker);
    await activatedWith(release, "Be thorough.");
    await sendInput(db, OWNER, sessionId, "second input");
    const replacing = await claimLaunch(db, gateway, sessionId, CAPABLE);
    expect(replacing.claimed.runtime_config.agents_md).toBe(
      told("Be thorough."),
    );
    expect((await next(replacing.worker)).preface).toBeUndefined();
  });

  test("a restore that fell back past the turn that carried a preface brings it back once", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, worker } = await secondTurn("Be brief.", after);
    await runNextTurn(gateway, worker);
    await confirmExecutionGone(db, worker.executionId);
    await sendInput(db, OWNER, sessionId, "third input");
    const { worker: replacing } = await claimLaunch(
      db,
      gateway,
      sessionId,
      CAPABLE,
    );
    await fellBack(replacing, 0);
    const third = await next(replacing);
    expect(third.preface).toEqual({ agents_md: told(after) });
    // Unsaved, so the session still stands on the earlier checkpoint.
    await finishTurn(gateway, replacing, third.turn_id, false);
    await sendInput(db, OWNER, sessionId, "fourth input");
    expect((await next(replacing)).preface).toBeUndefined();
  });

  test("a restore that fell back to the turn that carried a preface adds none", async () => {
    const { sessionId, worker } = await secondTurn("Be brief.", "Be thorough.");
    await runNextTurn(gateway, worker);
    await confirmExecutionGone(db, worker.executionId);
    await sendInput(db, OWNER, sessionId, "third input");
    const { worker: replacing } = await claimLaunch(
      db,
      gateway,
      sessionId,
      CAPABLE,
    );
    await fellBack(replacing, 1);
    expect((await next(replacing)).preface).toBeUndefined();
  });

  test("a restore that fell back past the turn that carried a preface still brings it back when the next turn left a checkpoint and never took its input", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { sessionId, worker } = await secondTurn("Be brief.", after);
    await runNextTurn(gateway, worker);
    await confirmExecutionGone(db, worker.executionId);
    await sendInput(db, OWNER, sessionId, "third input");
    const { worker: replacing } = await claimLaunch(
      db,
      gateway,
      sessionId,
      CAPABLE,
    );
    await fellBack(replacing, 0);
    const third = await next(replacing);
    expect(third.preface).toEqual({ agents_md: told(after) });
    await endedUnsent(
      replacing,
      third.turn_id,
      "interrupted",
      "interrupted_before_input",
      checkpointOf(sessionId, 2),
    );
    await sendInput(db, OWNER, sessionId, "fourth input");
    expect((await next(replacing)).preface).toEqual({ agents_md: told(after) });
  });

  test("on checkpoints from before their attempt was recorded, a fallback is judged by the session's own, not by another session's taken at later turns", async () => {
    // Another session's revisions 0 and 1, taken at its turns 3 and 4.
    const other = await sessionWith("Be brief.");
    const { worker: theirs } = await claimLaunch(
      db,
      gateway,
      other.sessionId,
      CAPABLE,
    );
    for (const revision of [null, null, 0, 1]) {
      const { turn_id } = await next(theirs);
      await finalizeTurn(gateway, theirs, turn_id, revision);
      await sendInput(db, OWNER, other.sessionId, "more");
    }
    const after = `Be thorough. ${randomUUID()}`;
    const { release, sessionId } = await sessionWith("Be brief.");
    const claim = () => claimLaunch(db, gateway, sessionId, CAPABLE);
    const { worker } = await claim();
    await runNextTurn(gateway, worker);
    await sendInput(db, OWNER, sessionId, "second input");
    await runNextTurn(gateway, worker);
    await confirmExecutionGone(db, worker.executionId);
    await activatedWith(release, after);
    await sendInput(db, OWNER, sessionId, "third input");
    const { worker: changed } = await claim();
    await runNextTurn(gateway, changed);
    await confirmExecutionGone(db, changed.executionId);
    await db.update(checkpoints).set({ attemptId: null });
    await sendInput(db, OWNER, sessionId, "fourth input");
    const { worker: replacing } = await claim();
    await fellBack(replacing, 1);
    expect((await next(replacing)).preface).toEqual({ agents_md: told(after) });
  });

  for (const lost of [false, true]) {
    test(`a context restarted under changed instructions starts with them and carries none${lost ? ", its first worker lost before a checkpoint too" : ""}`, async () => {
      const { sessionId } = await restarted("Be thorough.");
      let started = await claimLaunch(db, gateway, sessionId, RESTARTS);
      if (lost) {
        await next(started.worker);
        await leaseLost(started.worker);
        await sendInput(db, OWNER, sessionId, "third input");
        started = await claimLaunch(db, gateway, sessionId, RESTARTS);
      }
      expect(started.claimed.runtime_config.agents_md).toBe(
        told("Be thorough."),
      );
      expect((await next(started.worker)).preface).toBeUndefined();
    });
  }

  test("in a restarted context that took no input yet, instructions changed back to the given up context's come as a preface", async () => {
    const { later, sessionId } = await restarted("Be thorough.");
    const { worker } = await claimLaunch(db, gateway, sessionId, RESTARTS);
    await endedUnsent(
      worker,
      (await next(worker)).turn_id,
      "interrupted",
      "interrupted_before_input",
    );
    await activatedWith(later, "Be brief.", { model: "not-served" });
    await sendInput(db, OWNER, sessionId, "third input");
    expect((await next(worker)).preface).toEqual({
      agents_md: told("Be brief."),
    });
  });

  test("the first turn after an operator's start_fresh carries none: its claim has the changed instructions", async () => {
    const { sessionId, worker } = await secondTurn("Be brief.", "Be thorough.");
    await confirmExecutionGone(db, worker.executionId);
    // As checkpoints that no longer restore leave it.
    const [held] = await db
      .update(sessions)
      .set({ admissionState: "recovery_required", status: "failed" })
      .where(eq(sessions.id, sessionId))
      .returning({ revision: sessions.revision });
    expect(
      await createPostgresSessionControl(db).decideRecoveryAtomic({
        principal: OWNER,
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        decision: {
          decision: "start_fresh",
          expected_revision: held?.revision ?? 0,
          reason: "go on",
        },
        now: new Date(),
      }),
    ).toMatchObject({ outcome: "accepted" });
    const fresh = await claimLaunch(db, gateway, sessionId, CAPABLE);
    expect(fresh.claimed.runtime_config.agents_md).toBe(told("Be thorough."));
    const second = await next(fresh.worker);
    expect(second.message).toBe(`${NEW_WORKER_LINE}\n\nsecond input`);
    expect(second.preface).toBeUndefined();
  });

  test("with no input sent yet, a change is weighed against what the worker's claim put in the system prompt", async () => {
    const { release, sessionId } = await sessionWith("Be brief.");
    const { worker } = await claimLaunch(db, gateway, sessionId, CAPABLE);
    const unsent = async (message: string) => {
      const { turn_id, preface } = await next(worker);
      await endedUnsent(
        worker,
        turn_id,
        "interrupted",
        "interrupted_before_input",
      );
      await sendInput(db, OWNER, sessionId, message);
      return preface;
    };
    expect(await unsent("second input")).toBeUndefined();
    expect(await unsent("third input")).toBeUndefined();
    // A release the session cannot follow keeps its worker, and its
    // instructions are the session's all the same.
    await activatedWith(release, "Be thorough.", { model: "not-served" });
    expect(await unsent("fourth input")).toEqual({
      agents_md: told("Be thorough."),
    });
    expect((await next(worker)).preface).toEqual({
      agents_md: told("Be thorough."),
    });
  });

  test("a turn handed out again carries the same preface", async () => {
    const after = `Be thorough. ${randomUUID()}`;
    const { worker } = await secondTurn("Be brief.", after);
    const handed = await next(worker);
    const again = await next(worker);
    expect(again.turn_id).toBe(handed.turn_id);
    expect(again.preface).toEqual({ agents_md: told(after) });
  });
});
