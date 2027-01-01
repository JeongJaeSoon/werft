import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { HandoffId } from "@werft-ai/contracts";
import {
  attempts,
  createPostgresSessionControl,
  type Database,
  executions,
  receipts,
  reconcileExpiredLeases,
  sessionEndings,
  sessions,
  settleSessionEndings,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  deliverTurn,
  finalizeTurn,
  testWorkerGateway,
} from "@werft-ai/db/testing/gateway";
import { confirmExecutionGone } from "@werft-ai/db/testing/launches";
import { idOf } from "@werft-ai/db/testing/people";
import { claimLaunch, sessionRow } from "@werft-ai/db/testing/sessions";
import { armedWait } from "@werft-ai/db/testing/waits";
import { READ_HANDOFFS_TOOL } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  callTool,
  endLastTurn,
  handIn,
  handoffRow,
  handoffWorld,
  lookAgain,
  passOf,
  receiverSessionOf,
  silentFor,
  storeOf,
} from "../testing/handoffs.ts";

/**
 * Work another agent handed on, in a session whose worker went midway: no
 * person writes there, so whoever handed it on has to hear how it ended.
 */

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

const stands = async (id: HandoffId) => {
  const { state, endReason } = await handoffRow(db, id);
  return endReason === null ? state : `${state}: ${endReason}`;
};

const turnsOf = (sessionId: string) =>
  db
    .select({
      status: turns.status,
      message: turns.message,
      reason: turns.terminalReason,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));

/** The handed session: its first turn saved, its worker in the second. */
async function handed() {
  const world = await handoffWorld(db);
  const pass = async () => {
    await lookAgain(db);
    await passOf(db, world.sessions).runOnce();
  };
  const id = await handIn(db, world);
  await pass();
  const sessionId = await receiverSessionOf(db, id);
  const gateway = testWorkerGateway(db, testCatalog());
  const { worker } = await claimLaunch(db, gateway, sessionId, {
    egress_start_bind: true,
    workspace_restore: true,
    workspace_stale: true,
  });
  await deliverTurn(gateway, worker);
  const ask = async (key: string) =>
    expect(
      await storeOf(db).ask(sessionId, { text: `Which ${key}?`, key }),
    ).toMatchObject({ outcome: "written" });
  const answer = async (key: string) =>
    expect(
      await storeOf(db).answer(id, {
        giverAgentId: world.giver.agentId,
        askerUserId: idOf(world.asker),
        giver: {
          at: "session",
          sessionId: world.giverSessionId,
          turnSequence: 1,
        },
        personWroteAt: null,
        toldChannels: null,
        writing: { text: `The ${key}.`, key },
      }),
    ).toMatchObject({ outcome: "written" });
  await ask("total");
  await finalizeTurn(gateway, worker, "1", 0);
  await answer("total");
  await pass();
  expect(await deliverTurn(gateway, worker)).toBe("2");
  /** A call that changes something, and that nobody hears the end of. */
  const calls = () =>
    db.insert(receipts).values({
      id: randomUUID(),
      ownerId: world.workspaceId,
      operation: "call_mcp",
      targetRef: { session_id: sessionId, turn_id: "2", request_id: null },
      status: "accepted",
      result: {
        attempt_id: worker.scope.attempt_id,
        server_id: "tracker",
        tool: "create_issue",
      },
    });
  /** Its execution is seen gone. */
  const gone = async () => {
    await confirmExecutionGone(db, worker.executionId);
    expect(await sessionRow(db, sessionId)).toMatchObject({
      admissionState: "recovery_required",
      executionId: null,
    });
  };
  return {
    world,
    pass,
    id,
    sessionId,
    ask,
    answer,
    waits: () =>
      armedWait(db, {
        workspaceId: world.workspaceId as never,
        agentId: world.receiver.agentId as never,
        releaseId: world.receiver.releaseId,
        asker: world.asker,
        sessionId,
      }),
    /** Its worker goes, in a call that changes something nobody hears of. */
    async cut() {
      await calls();
      await gone();
    },
    gone,
    /** Its worker ends the turn as unknown in that call, and is still there. */
    async endsUnknown() {
      await calls();
      await gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: "2",
        finalize_key: `${worker.scope.attempt_id}:2`,
        final_source_sequence: 0,
        terminal: {
          status: "outcome_unknown",
          reason: "turn_timeout",
          result: null,
          usage: null,
        },
        checkpoint: null,
      });
      expect(await sessionRow(db, sessionId)).toMatchObject({
        admissionState: "recovery_required",
        executionId: worker.executionId,
      });
    },
    /** A person ends the session. */
    async terminates() {
      const { revision } = await sessionRow(db, sessionId);
      const { outcome } = await createPostgresSessionControl(
        db,
      ).terminateAtomic({
        principal: world.asker,
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        expectedRevision: revision,
        reason: null,
        now: new Date(),
      });
      expect(outcome).toBe("accepted");
    },
    /** The pass that settles endings, once `outcome` is known of the call. */
    async settle(outcome: "done" | "unknown") {
      await db
        .update(sessionEndings)
        .set({
          work: sql`(SELECT jsonb_agg(w || ${JSON.stringify({ outcome })}::jsonb)
            FROM jsonb_array_elements(${sessionEndings.work}) w)`,
          nextLookAt: sql`now() - interval '1 second'`,
        })
        .where(eq(sessionEndings.sessionId, sessionId));
      await settleSessionEndings(db, {
        limit: 100,
        onError: (_, error) => {
          throw error;
        },
      });
    },
  };
}

type Handed = Awaited<ReturnType<typeof handed>>;

/** What the giver's next turn starts with, once the one that handed is over. */
async function toldToGiver({ world, pass }: Handed) {
  await endLastTurn(db, world.giverSessionId, "completed", {
    result: "Handed on.",
  });
  await pass();
  return (await turnsOf(world.giverSessionId)).at(-1)?.message ?? "";
}

/** Failed, with nothing left there that would have it go on with the work. */
async function endedForGood(h: Handed) {
  expect(await stands(h.id)).toBe("ended: failed");
  expect((await sessionRow(db, h.sessionId)).admissionState).toBe(
    "recovery_required",
  );
  const left = (await turnsOf(h.sessionId)).map(({ status }) => status);
  expect(left).not.toContain("queued");
  const { rows } = await client.query(
    `SELECT 1 FROM agent_waits WHERE session_id = $1 AND state <> 'ended'
     UNION ALL SELECT 1 FROM queue_messages q JOIN turns t ON t.id = q.turn_id
       WHERE t.session_id = $1 AND t.status <> 'outcome_unknown'`,
    [h.sessionId],
  );
  expect(rows).toEqual([]);
}

/** What a handed session may have left as it is cut off. */
const left: Record<string, (h: Handed) => Promise<unknown>> = {
  nothing: async () => {},
  "an answer in line": async (h) => {
    await h.ask("currency");
    await h.answer("currency");
    await h.pass();
    expect((await turnsOf(h.sessionId)).at(-1)?.status).toBe("queued");
  },
  "a wait of its own": (h) => h.waits(),
  "both of them": async (h) => {
    await h.waits();
    await h.ask("currency");
    await h.answer("currency");
    await h.pass();
  },
  "a question with no answer yet": (h) => h.ask("currency"),
};

/** All of it that a pass could end: the work, its turns, its waits. */
const allOf = async ({ id, sessionId }: Handed) => ({
  stands: await stands(id),
  turns: await turnsOf(sessionId),
  waits: (
    await client.query(
      "SELECT state, end_reason FROM agent_waits WHERE session_id = $1",
      [sessionId],
    )
  ).rows,
});

describe("work cut off with nobody to confirm it fails, whatever was left there", () => {
  test.each(Object.keys(left))("%s", async (what) => {
    const h = await handed();
    await left[what]?.(h);
    await h.cut();
    await h.pass();
    expect(await stands(h.id)).not.toStartWith("ended");
    await h.settle("unknown");
    await h.pass();
    await endedForGood(h);

    const told = await toldToGiver(h);
    expect(told).toContain("cut off midway");
    expect(told).toContain('the tool "create_issue" of "tracker"');
    expect(told).toContain("check whether it was done, or ask the person");
    const [given] = await storeOf(db).givenBy({
      sessionId: h.world.giverSessionId,
    });
    expect(given?.cutOff).toMatchObject([{ tool: "create_issue" }]);
  });
});

test("work cut off with no save to go on from fails at once, whatever it waited for", async () => {
  const h = await handed();
  await h.waits();
  await db
    .update(sessions)
    .set({ checkpointRevision: null })
    .where(eq(sessions.id, h.sessionId));
  await h.cut();
  await h.pass();
  await endedForGood(h);
  const told = await toldToGiver(h);
  expect(told).toContain("cut off midway");
  expect(told).toContain("check whether it was done, or ask the person");
});

describe("work whose turn ended as unknown is left as it is until its worker is seen gone", () => {
  const unknown = async (what: string) => {
    const h = await handed();
    await left[what]?.(h);
    await h.endsUnknown();
    const before = await allOf(h);
    expect(before.stands).not.toStartWith("ended");
    await h.pass();
    expect(await allOf(h)).toEqual(before);
    return h;
  };

  test.each(Object.keys(left))("%s, then nobody confirms it", async (what) => {
    const h = await unknown(what);
    await h.gone();
    await h.pass();
    expect(await stands(h.id)).not.toStartWith("ended");
    await h.settle("unknown");
    await h.pass();
    await endedForGood(h);
    expect(await toldToGiver(h)).toContain(
      'the tool "create_issue" of "tracker"',
    );
  });

  test("an answer in line runs once all is confirmed", async () => {
    const h = await unknown("an answer in line");
    await h.gone();
    await h.settle("done");
    await h.pass();
    expect(await stands(h.id)).toBe("working");
    expect((await turnsOf(h.sessionId)).at(-1)?.status).toBe("queued");
  });

  test.each(["nothing", "both of them"])(
    "%s, with no save to go on from",
    async (what) => {
      const h = await handed();
      await left[what]?.(h);
      await db
        .update(sessions)
        .set({ checkpointRevision: null })
        .where(eq(sessions.id, h.sessionId));
      await h.endsUnknown();
      const before = await allOf(h);
      await h.pass();
      expect(await allOf(h)).toEqual(before);
      await h.gone();
      await h.pass();
      await endedForGood(h);
    },
  );

  test("a worker that says no more is asked to go, and the work ends with it", async () => {
    const h = await unknown("nothing");
    const { executionId } = await sessionRow(db, h.sessionId);
    if (executionId === null) throw new Error("the worker is not bound");
    await db
      .update(attempts)
      .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(attempts.executionId, executionId));
    await reconcileExpiredLeases(db, {});
    const [execution] = await db
      .select({ desiredState: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, executionId));
    expect(execution?.desiredState).toBe("terminated");
    await h.pass();
    expect(await stands(h.id)).toBe("working");
    await h.gone();
    await h.settle("unknown");
    await h.pass();
    await endedForGood(h);
  });

  test("a person who ends the session ends the work, its worker still there", async () => {
    const h = await unknown("both of them");
    await h.terminates();
    await h.pass();
    expect(await stands(h.id)).toStartWith("ended");
  });
});

test("an agent that asks after work whose worker is silent hears that nobody can say, and the work goes by the rules once it is seen gone", async () => {
  const h = await handed();
  const asks = async () =>
    (await callTool(db, h.world, h.world.giverSessionId, READ_HANDOFFS_TOOL))
      .text;
  await silentFor(db, h.sessionId, 14);
  expect(await asks()).toContain("The agent is at it.");
  await silentFor(db, h.sessionId, 15);
  const before = await allOf(h);
  await h.pass();
  const text = await asks();
  expect(text).toContain("whether the work finished is not confirmed yet");
  expect(text).toContain(
    "do not hand the work on again unless the person asks",
  );
  expect(await allOf(h)).toEqual(before);
  await h.cut();
  await h.settle("unknown");
  await h.pass();
  await endedForGood(h);
  expect(await asks()).not.toContain("not confirmed yet");
});

describe("an answer that comes while it is being confirmed", () => {
  const asked = async () => {
    const h = await handed();
    await h.waits();
    await h.ask("currency");
    await h.cut();
    await h.answer("currency");
    // Longer than an answer is tried for that a session will not take.
    await db.execute(sql`UPDATE handoff_messages
      SET created_at = created_at - interval '10 minutes'
      WHERE handoff_id = ${h.id}::uuid`);
    await h.pass();
    expect(await stands(h.id)).toBe("asking");
    return h;
  };

  test("goes in once the session goes on from its save", async () => {
    const h = await asked();
    await h.settle("done");
    await h.pass();
    expect(await stands(h.id)).toBe("working");
    const last = (await turnsOf(h.sessionId)).at(-1);
    expect(last?.status).toBe("queued");
    expect(last?.message).toContain("The currency.");
  });

  test("ends with work that failed, when nobody could confirm it", async () => {
    const h = await asked();
    await h.settle("unknown");
    await h.pass();
    await endedForGood(h);
  });
});

test("a turn that failed by itself is told as no cut", async () => {
  const h = await handed();
  await endLastTurn(db, h.sessionId, "failed", { reason: "engine_failed" });
  await h.pass();
  expect(await stands(h.id)).toBe("ended: failed");
  const told = await toldToGiver(h);
  expect(told).toContain("its turn failed or ended with no answer");
  expect(told).not.toContain("cut off");
});

test("work all confirmed, with nothing left to go on with, names nothing as unconfirmed", async () => {
  const h = await handed();
  await h.waits();
  await h.cut();
  await h.settle("done");
  await h.pass();
  expect(await stands(h.id)).toBe("working");
  await db.execute(sql`UPDATE agent_waits SET state = 'ended',
    ended_at = now(), end_reason = 'cancelled_by_agent', next_check_at = NULL,
    note = NULL WHERE session_id = ${h.sessionId}::uuid`);
  await h.pass();
  expect(await stands(h.id)).toBe("ended: failed");
  const told = await toldToGiver(h);
  expect(told).toContain("cut off midway");
  expect(told).not.toContain("Nobody could confirm");
});
