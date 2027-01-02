import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type SessionCatalog,
  WORKER_LEASE_LOST_END_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { fromDbNow } from "../db-clock.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresSessionReader,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  controlIntents,
  events,
  installationConfig,
  pendingRequests,
  receipts,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import {
  deliverTurn,
  finishTurn,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession, sendInput } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  answering,
  type SaidInTurn,
  saidInTurn,
} from "../testing/turn-events.ts";
import { turnAnsweredUnsaved } from "./answered-cut-turn.ts";
import {
  ANSWER_GIVEN_LINE,
  ANSWERED_INPUT_LINE,
  ANSWERED_INPUTS_LINE,
} from "./cut-off-input.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./cut-turn-retry-since.ts";
import {
  restoreExecutionAtomic,
  revokeExecutionAtomic,
} from "./execution-revocation.ts";

/**
 * A turn whose engine gave its last answer and ended it well, before the
 * platform lost its worker or its save: its answer stands, it does not run
 * again by itself, and the next turn is told. One whose stored events do not
 * show that end is as any other that was cut off.
 */

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let owner: ReturnType<typeof testCaller>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
  owner = testCaller(randomUUID());
  await db.insert(installationConfig).values({
    key: CUT_TURN_RETRY_SINCE_KEY,
    value: sql`to_jsonb(clock_timestamp() - interval '1 minute')`,
  });
});

afterEach(() => client.close());

const BINDS = { egress_start_bind: true } as const;

/** The worker's bind held its token: a cut-off turn of it may run again. */
async function held(attemptId: string) {
  const [credential] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  if (!credential) throw new Error("no egress_report credential");
  await createPostgresEgressForwardBinding(db).start({
    tokenHash: credential.tokenHash,
    client: "10.0.3.2" as never,
  });
}

/** A session whose first turn a claimed worker is running. */
async function firstRun() {
  const worker = await claimedSession(db, gateway, owner, {
    capabilities: BINDS,
  });
  await held(worker.scope.attempt_id);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return worker;
}

type Run = Awaited<ReturnType<typeof firstRun>>;

const say = (run: Run, said: readonly SaidInTurn[], sequence = 1) =>
  saidInTurn(db, { sessionId: run.sessionId, sequence }, said);

/** The worker went away with no word, and no person asked for the stop. */
const goneAway = (run: Pick<Run, "executionId">) =>
  createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: run.executionId,
    now: new Date(),
  });

/** The input the next worker is handed first, once any backoff is over. */
async function nextInputOf(sessionId: string) {
  await db
    .update(sessions)
    .set({ restoreRetryAt: fromDbNow(-1_000) })
    .where(eq(sessions.id, sessionId));
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
      capabilities: BINDS,
    },
  );
  const worker = { ...workerOf(claimed, launch.executionId), sessionId };
  await held(worker.scope.attempt_id);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return { worker, message: next.input.message };
}

const turnsOf = (sessionId: string) =>
  db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      why: turns.prependSkipReason,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));

const turnId = async (sessionId: string) => {
  const [row] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  if (row === undefined) throw new Error("no turn");
  return row.id;
};

const publicTurn = (sessionId: string, turn = "1") =>
  createPostgresSessionReader(db).getTurn(owner.ownerId, sessionId, turn);

/** A thread that the session's first turn is the thread's. */
async function threadOf(sessionId: string, muted = false) {
  const { linkId } = await fixtureSessionThread(db, sessionId);
  await db
    .update(schema.sessionLinks)
    .set({ createdAt: new Date(0), muted })
    .where(eq(schema.sessionLinks.id, linkId));
}

const owed = async () =>
  (await createPostgresSlackOutboxStore(db).unansweredTurns(10)).map(
    (turn) => ({
      turnId: turn.turnId,
      answered: turn.answeredUnsaved ?? false,
      said: turn.events.length,
    }),
  );

describe("a turn cut off once it had given its last answer", () => {
  test("does not run again, though it left no trace, and its stream and the public turn say so", async () => {
    const run = await firstRun();
    await say(run, answering("It is 1,204."));
    await goneAway(run);

    expect(await turnsOf(run.sessionId)).toEqual([
      { sequence: 1, status: "failed", why: null },
    ]);
    const [status] = await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(eq(events.sessionId, run.sessionId), eq(events.type, "status")),
      )
      .orderBy(sql`${events.id} DESC`)
      .limit(1);
    expect(status?.payload).toMatchObject({
      code: "WORKER_OWNERSHIP_LOST",
      retry: "answered",
    });
    expect(await publicTurn(run.sessionId)).toMatchObject({
      status: "failed",
      terminal_reason: "worker_gone",
      answer_not_saved: true,
    });
  });

  test("its thread is owed the answer, and only how it ended where it is muted", async () => {
    const run = await firstRun();
    await threadOf(run.sessionId);
    await say(run, answering("It is 1,204."));
    await goneAway(run);
    expect(await owed()).toEqual([{ turnId: 1, answered: true, said: 3 }]);
    await db.update(schema.sessionLinks).set({ muted: true });
    expect(await owed()).toEqual([{ turnId: 1, answered: true, said: 0 }]);
  });

  test("it waits at no save for a call outside to be confirmed, as one with no answer does", async () => {
    const left: Record<string, string | undefined> = {};
    for (const [name, said] of [
      ["answered", answering("I commented on it.")],
      ["not answered", [{ tool: "mcp__github__comment" }]],
    ] as const) {
      // A first turn that saved, and a second cut off with the call's end
      // not told to the platform.
      const run = await firstRun();
      await finishTurn(gateway, run, "1");
      await sendInput(db, owner, run.sessionId, "second input");
      expect(await deliverTurn(gateway, run)).toBe("2");
      await say(run, said, 2);
      await db.insert(receipts).values({
        id: randomUUID(),
        ownerId: owner.ownerId,
        operation: "call_mcp",
        status: "accepted",
        targetRef: { session_id: run.sessionId, turn_id: "2" },
        result: { server_id: "github", tool: "add_issue_comment" },
      });
      await goneAway(run);
      const [row] = await db
        .select({ state: sessions.admissionState })
        .from(sessions)
        .where(eq(sessions.id, run.sessionId));
      left[name] = row?.state;
    }
    expect(left).toEqual({
      answered: "active",
      "not answered": "recovery_required",
    });
  });

  test("the next turn is told that it was answered and not saved, with the request and the answer", async () => {
    const run = await firstRun();
    await say(run, answering("It is 1,204."));
    await goneAway(run);
    await sendInput(db, owner, run.sessionId, "second input");
    const { message } = await nextInputOf(run.sessionId);
    expect(message).toContain(
      `${ANSWERED_INPUT_LINE}\n\nfirst input\n\n${ANSWER_GIVEN_LINE}\n\nIt is 1,204.\n\n`,
    );
    expect(message).toEndWith("second input");
    expect(message).toContain("could not be saved");
  });

  test("so is the next turn where it may have done something outside", async () => {
    const run = await firstRun();
    await say(run, answering("It is 1,204."));
    await db
      .update(turns)
      .set({ forwardAllowedAt: new Date() })
      .where(eq(turns.sessionId, run.sessionId));
    await goneAway(run);
    await sendInput(db, owner, run.sessionId, "second input");
    const { message } = await nextInputOf(run.sessionId);
    expect(message).toContain(ANSWERED_INPUT_LINE);
    expect(message).toContain(`${ANSWER_GIVEN_LINE}`);
    expect(message).toContain("It is 1,204.");
  });

  test("what an earlier cut-off turn handed to it was answered with it", async () => {
    const run = await firstRun();
    await sendInput(db, owner, run.sessionId, "second input");
    await goneAway(run);
    const { worker } = await nextInputOf(run.sessionId);
    await say(worker as Run, answering("Both are done."), 2);
    await goneAway(worker);
    await sendInput(db, owner, run.sessionId, "third input");
    const { message } = await nextInputOf(run.sessionId);
    expect(message).toContain(ANSWERED_INPUTS_LINE);
    const at = [
      "first input",
      "second input",
      `${ANSWER_GIVEN_LINE}\n\nBoth are done.`,
      "third input",
    ].map((words) => message.indexOf(words));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((one, other) => one - other));
  });
});

const OTHER = { attemptId: "attempt-other" };

describe("a turn whose stored events do not show that it had answered runs again", () => {
  test.each<[string, readonly SaidInTurn[]]>([
    ["it said nothing", [{ ends: "success" }]],
    ["it spoke, and no end came", [{ text: "It is 1,204." }]],
    [
      "it spoke again after the end",
      [{ text: "One." }, { ends: "success" }, { text: "Two." }],
    ],
    [
      "a tool call was the last it did",
      [{ text: "Let me look." }, { tool: "Read" }, { ends: "success" }],
    ],
    [
      "the engine ended on an error",
      [{ text: "It is 1,204." }, { ends: "error_during_execution" }],
    ],
    [
      "the end says it was an error",
      [{ text: "It is 1,204." }, { ends: "success", isError: true }],
    ],
    [
      "only a subagent spoke",
      [{ text: "It is 1,204.", subagent: true }, { ends: "success" }],
    ],
    ["what it said was blank", [{ text: " \n\u00a0" }, { ends: "success" }]],
    [
      "it spoke on its own after the turn",
      [{ text: "It is 1,204.", after: true }, { ends: "success" }],
    ],
    [
      "the end is of what it said on its own",
      [{ text: "It is 1,204." }, { ends: "success", after: true }],
    ],
    [
      "an earlier attempt of it spoke",
      [{ text: "It is 1,204.", ...OTHER }, { ends: "success" }],
    ],
    [
      "an earlier attempt of it ended",
      [{ text: "It is 1,204." }, { ends: "success", ...OTHER }],
    ],
    [
      "the words are of no turn",
      [{ text: "It is 1,204.", turnId: null }, { ends: "success" }],
    ],
    [
      "the end is of no turn",
      [{ text: "It is 1,204." }, { ends: "success", turnId: null }],
    ],
  ])("%s", async (_, said) => {
    const run = await firstRun();
    await say(run, said);
    await goneAway(run);
    expect(await turnsOf(run.sessionId)).toEqual([
      { sequence: 1, status: "failed", why: null },
      { sequence: 2, status: "queued", why: "retry" },
    ]);
    expect((await publicTurn(run.sessionId))?.answer_not_saved).toBeUndefined();
  });
});

describe("the answer of a turn is not told", () => {
  const unsaid = async (run: Run) => {
    expect((await publicTurn(run.sessionId))?.answer_not_saved).toBeUndefined();
    expect(await owed()).toEqual([{ turnId: 1, answered: false, said: 0 }]);
  };

  test("where a stop of it was asked for", async () => {
    const run = await firstRun();
    await threadOf(run.sessionId);
    await say(run, answering("It is 1,204."));
    const receiptId = randomUUID();
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: owner.ownerId,
      operation: "interrupt",
      targetRef: { session_id: run.sessionId },
    });
    await db.insert(controlIntents).values({
      id: randomUUID(),
      sessionId: run.sessionId,
      kind: "interrupt",
      targetTurnId: await turnId(run.sessionId),
      attemptId: run.scope.attempt_id,
      receiptId,
      issuedAt: new Date(),
    });
    // However the turn then ended.
    await db
      .update(turns)
      .set({ status: "failed", terminalReason: "worker_gone" })
      .where(eq(turns.sessionId, run.sessionId));
    await unsaid(run);
  });

  test("where a person denied a call of it", async () => {
    const run = await firstRun();
    await threadOf(run.sessionId);
    await say(run, answering("It is 1,204."));
    await db.insert(pendingRequests).values({
      requestId: randomUUID(),
      sessionId: run.sessionId,
      turnId: await turnId(run.sessionId),
      attemptId: run.scope.attempt_id,
      kind: "permission",
      payload: { kind: "permission", tool: "Bash" },
      inputHash: "hash",
      expiresAt: new Date(),
      settledReason: "request_denied",
    });
    await db
      .update(turns)
      .set({ status: "failed", terminalReason: "worker_gone" })
      .where(eq(turns.sessionId, run.sessionId));
    await unsaid(run);
  });

  const stopOf = (run: Run) => ({
    sessionId: run.sessionId,
    reason: "unwanted work",
    now: new Date(),
  });

  test.each([
    ["its worker's lease ran out", true],
    ["its worker went away", false],
  ])(
    "where its session was emergency-stopped before it ended, lifted since or not, and %s",
    async (_, leaseLost) => {
      const run = await firstRun();
      await threadOf(run.sessionId);
      await say(run, answering("It is 1,204."));
      const endReason = leaseLost ? WORKER_LEASE_LOST_END_REASON : undefined;
      if (endReason !== undefined)
        await db
          .update(attempts)
          .set({ leaseExpiresAt: fromDbNow(-1_000), endReason })
          .where(eq(attempts.id, run.scope.attempt_id));
      expect(await revokeExecutionAtomic(db, stopOf(run))).toMatchObject({
        outcome: "revoked",
      });
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: run.executionId,
        now: new Date(),
        ...(endReason === undefined ? {} : { endReason }),
      });
      const untold = async () => {
        expect(
          (await publicTurn(run.sessionId))?.answer_not_saved,
        ).toBeUndefined();
        expect(
          await turnAnsweredUnsaved(db, {
            sessionId: run.sessionId,
            sequence: 1,
          }),
        ).toBe(false);
        for (const turn of await owed())
          expect(turn).toMatchObject({ answered: false, said: 0 });
      };
      await untold();
      expect(await restoreExecutionAtomic(db, stopOf(run))).toMatchObject({
        outcome: "restored",
      });
      await untold();
      await db
        .update(turns)
        .set({ status: "failed", terminalReason: "worker_ownership_lost" })
        .where(eq(turns.sessionId, run.sessionId));
      await unsaid(run);
    },
  );

  test("but is where the emergency stop came after it ended", async () => {
    const run = await firstRun();
    await threadOf(run.sessionId);
    await say(run, answering("It is 1,204."));
    await goneAway(run);
    expect(await revokeExecutionAtomic(db, stopOf(run))).toMatchObject({
      outcome: "revoked",
    });
    expect((await publicTurn(run.sessionId))?.answer_not_saved).toBe(true);
    expect(await owed()).toEqual([{ turnId: 1, answered: true, said: 3 }]);
  });

  test("where an earlier release has it run again already: that run answers", async () => {
    const run = await firstRun();
    await threadOf(run.sessionId);
    await goneAway(run);
    expect(await turnsOf(run.sessionId)).toHaveLength(2);
    await say(run, answering("It is 1,204."));
    expect((await publicTurn(run.sessionId))?.answer_not_saved).toBeUndefined();
    expect((await owed()).map(({ answered }) => answered)).toEqual([false]);
  });

  test.each([
    ["completed", null],
    ["failed", "engine_failed"],
    ["failed", "emergency_stopped"],
    ["failed", "conversation_hidden"],
    ["interrupted", "worker_gone"],
  ] as const)(
    "as unsaved of a turn %s for %s",
    async (status, terminalReason) => {
      const run = await firstRun();
      await say(run, answering("It is 1,204."));
      await db
        .update(turns)
        .set({ status, terminalReason })
        .where(eq(turns.sessionId, run.sessionId));
      expect(
        (await publicTurn(run.sessionId))?.answer_not_saved,
      ).toBeUndefined();
      // Nor to a run or a handoff, which read it of any turn.
      expect(
        await turnAnsweredUnsaved(db, {
          sessionId: run.sessionId,
          sequence: 1,
        }),
      ).toBe(false);
    },
  );

  test("as unsaved while the turn may still save: its worker holds it", async () => {
    const run = await firstRun();
    await say(run, answering("It is 1,204."));
    await db
      .update(attempts)
      .set({ leaseExpiresAt: fromDbNow(60_000) })
      .where(eq(attempts.id, run.scope.attempt_id));
    expect((await publicTurn(run.sessionId))?.answer_not_saved).toBeUndefined();
    expect(
      await turnAnsweredUnsaved(db, { sessionId: run.sessionId, sequence: 1 }),
    ).toBe(false);
  });
});

test.each(["worker_ownership_lost", "storage_unavailable"] as const)(
  "a turn ended for %s with its answer given says so too",
  async (terminalReason) => {
    const run = await firstRun();
    await say(run, answering("It is 1,204."));
    await db
      .update(turns)
      .set({ status: "failed", terminalReason })
      .where(eq(turns.sessionId, run.sessionId));
    expect((await publicTurn(run.sessionId))?.answer_not_saved).toBe(true);
  },
);
