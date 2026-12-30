import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  ADMISSION_STATE_VALUES,
  TASK_CLOSING_DEFAULT,
  TASK_LIMITS_DEFAULT,
} from "@werft-ai/contracts";
import { REQUEST_DENIED } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresCheckpointStore } from "../checkpoints/checkpoint-store.ts";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresTaskCloses,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  idempotencyKeys,
  pendingRequests,
  receipts,
  sessionOutcomes,
  sessions,
  turns,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackOutsideStopNotices } from "../surface/outside-stop-notices.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { slackSessionInputParticipation } from "../surface/session-input-participation.ts";
import { launchSession } from "../testing/launches.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { armedWait, waitPastEnd, waitWorld } from "../testing/waits.ts";
import { cancelWait } from "../waits/wait-store.ts";
import { closeAtomic, taskClosePayloadHash } from "./close-control.ts";
import { closeWithoutSurface } from "./close-participation.ts";
import { enqueueWithin } from "./enqueue.ts";
import { decideRecoveryAtomic as decideRecoveryWith } from "./recovery-control.ts";
import {
  readSessionTask as readSessionTaskWith,
  turnClock,
} from "./task-close.ts";
import { recordTaskClosedReason } from "./task-fields.ts";

const decideRecoveryAtomic = (
  db: Database,
  input: Parameters<typeof decideRecoveryWith>[1],
) =>
  decideRecoveryWith(db, input, {
    ...slackSessionInputParticipation,
    ...slackOutsideStopNotices,
  });
const readSessionTask = (db: Database, sessionId: string) =>
  readSessionTaskWith(db, sessionId, slackSessionCloseParticipation);

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

type PullState = "open" | "merged" | "closed";

async function pullRequest(
  sessionId: string,
  number: string,
  state: PullState,
) {
  const [session] = await db
    .select({ ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  await db.insert(sessionOutcomes).values({
    id: randomUUID(),
    ownerId: session?.ownerId ?? "",
    sessionId,
    type: "github_pull_request",
    url: `https://github.com/acme/app/pull/${number}`,
    externalId: number,
    state,
    stateChangedAt: new Date(),
  });
}

async function taskWithPullRequest(
  name: string,
  state: PullState = "merged",
): Promise<string> {
  const { sessionId } = await newPartitionedSession(db, name);
  await db
    .update(sessions)
    .set({ taskClosing: TASK_CLOSING_DEFAULT })
    .where(eq(sessions.id, sessionId));
  await pullRequest(sessionId, name, state);
  return sessionId;
}

const taskOf = async (sessionId: string) =>
  (
    await db
      .select({
        admission: sessions.admissionState,
        reason: sessions.taskClosedReason,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
  )[0];

/** Whether the time rules set the session aside. */
const dormantOf = async (sessionId: string) =>
  (
    await db
      .select({ since: sessions.dormantSince })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
  )[0]?.since != null;

/** A pass of the time rules: the tasks it set aside and closed. */
const timeRules = async (
  limit = 50,
  sweep = createPostgresTaskCloses(db),
): Promise<number> => {
  const applied = await sweep.applyTimeRules(limit);
  return applied.dormant + applied.closed;
};

test("a task the close keeps refusing does not hold the ones after it out of every pass", async () => {
  const [stuck, next] = [
    await taskWithPullRequest("1"),
    await taskWithPullRequest("2"),
  ].sort();
  if (stuck === undefined || next === undefined) throw new Error("no tasks");
  // A legacy pod binding: closeAtomic answers unsupported every time.
  await db
    .update(sessions)
    .set({ podId: "legacy-pod" })
    .where(eq(sessions.id, stuck));
  const sweep = createPostgresTaskCloses(db);

  expect(await sweep.closeOnPullRequests(1)).toBe(0);
  expect(await sweep.closeOnPullRequests(1)).toBe(1);
  expect(await taskOf(next)).toEqual({
    admission: "closed",
    reason: "completed",
  });
  // Past the last one the pass finds none and starts over: the one refused
  // before is tried again and, no longer refused, closes.
  await db.update(sessions).set({ podId: null }).where(eq(sessions.id, stuck));
  expect(await sweep.closeOnPullRequests(1)).toBe(0);
  expect(await sweep.closeOnPullRequests(1)).toBe(1);
  expect(await taskOf(stuck)).toEqual({
    admission: "closed",
    reason: "completed",
  });
});

test("pull request close: a session that waits for something is not closed, by either way, and is once its wait ends", async () => {
  const closes = createPostgresTaskCloses(db);
  // Another session's wait keeps none of these open.
  await armedWait(db, await waitWorld(db));
  for (const end of ["cancelled", "expired"] as const) {
    const world = await waitWorld(db);
    const { sessionId } = world;
    await db
      .update(sessions)
      .set({ taskClosing: TASK_CLOSING_DEFAULT })
      .where(eq(sessions.id, sessionId));
    await pullRequest(sessionId, "412", "merged");
    const wait = await armedWait(db, world, {
      target: {
        kind: "pr_merged",
        repositoryId: "acme/api",
        pullRequestNumber: 412,
      },
    });
    expect(await closes.closeOnPullRequests(10)).toBe(0);
    expect((await taskOf(sessionId))?.admission).toBe("active");

    if (end === "expired") await waitPastEnd(db, wait);
    else {
      const now = new Date();
      await cancelWait(db, world.workspaceId, wait, "agent", now);
    }
    expect(await closes.closeOnPullRequests(10)).toBe(1);
    expect(await taskOf(sessionId)).toEqual({
      admission: "closed",
      reason: "completed",
    });
  }
});

test("pull request close: a wait armed after the pass chose the session keeps it open", async () => {
  const world = await waitWorld(db);
  await db
    .update(sessions)
    .set({ taskClosing: TASK_CLOSING_DEFAULT })
    .where(eq(sessions.id, world.sessionId));
  await pullRequest(world.sessionId, "412", "merged");
  let armed = false;
  const closes = createPostgresTaskCloses(
    afterCandidates(async (candidates) => {
      if (armed || candidates[0]?.id !== world.sessionId) return;
      armed = true;
      await armedWait(db, world);
    }),
  );
  expect(await closes.closeOnPullRequests(10)).toBe(0);
  expect(armed).toBe(true);
  expect((await taskOf(world.sessionId))?.admission).toBe("active");
});

const HIDDEN_STATES = ["deleted", "purging"] as const;

/** Hidden as the cleanup's deletion hides it, its admission untouched. */
async function hide(sessionId: string, state: (typeof HIDDEN_STATES)[number]) {
  await db.execute(sql`
    INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
      last_used_at, notified_at, slack_notice, notice_settled_at, delete_after,
      deleted_at, purge_after, purge_claimed_at)
    VALUES (${sessionId}::uuid, ${state}, ${randomUUID()}::uuid, 30, now(),
      now(), 'sent', now(), now(), now(), now() + interval '7 days',
      ${state === "purging" ? sql`now()` : sql`NULL`})`);
}

/** Brought back as an owner's restore brings it. */
async function restore(sessionId: string) {
  await db.execute(sql`
    UPDATE session_cleanups SET state = 'restored', restored_at = now()
    WHERE session_id = ${sessionId}::uuid`);
}

test("pull request close: a hidden session is no candidate, and is one again once restored", async () => {
  for (const [index, state] of HIDDEN_STATES.entries()) {
    const sessionId = await taskWithPullRequest(String(index + 1));
    await hide(sessionId, state);
    const sweep = createPostgresTaskCloses(db);
    expect(await sweep.closeOnPullRequests(10)).toBe(0);
    expect(await taskOf(sessionId)).toEqual({
      admission: "active",
      reason: null,
    });
    await restore(sessionId);
    expect(await sweep.closeOnPullRequests(10)).toBe(1);
    expect(await taskOf(sessionId)).toEqual({
      admission: "closed",
      reason: "completed",
    });
  }
});

/** The database, with `then` run right after the pass reads its candidates. */
function afterCandidates(
  then: (
    candidates: { id: string }[],
    statement: Parameters<Database["execute"]>[0],
  ) => Promise<void>,
): Database {
  return new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key !== "execute") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (...args: Parameters<Database["execute"]>) => {
        const rows = await target.execute(...args);
        await then(rowsOf<{ id: string }>(rows), args[0]);
        return rows;
      };
    },
  });
}

test.each([
  ["open", { admission: "active", reason: null }],
  ["merged", { admission: "closed", reason: "completed" }],
] as const)(
  "a pull request saved %s after the pass chose a task to cancel is what its close judges",
  async (state, after) => {
    const sessionId = await taskWithPullRequest("1", "closed");
    const sweep = createPostgresTaskCloses(
      afterCandidates(() => pullRequest(sessionId, "2", state)),
    );
    expect(await sweep.closeOnPullRequests(10)).toBe(state === "open" ? 0 : 1);
    expect(await taskOf(sessionId)).toEqual(after);
  },
);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Every admission state a session has; a close takes a task from four alone. */
const ADMISSIONS = ADMISSION_STATE_VALUES;
type Admission = (typeof ADMISSIONS)[number];
const CLOSES_FROM: readonly Admission[] = [
  "active",
  "paused",
  "stopped",
  "recovery_required",
];

/** What a stopped session resumes from, so a close takes it (resumableFromStopped). */
const RESTORE_POINT = { checkpointRevision: 1 };

const INTERPRETATION = {
  goal: "Fix the flaky test",
  doneWhen: "It passes ten times",
  limits: { ...TASK_LIMITS_DEFAULT },
};

let threads = 0;

/**
 * A Slack thread of the session, open or closed, as its link (a primary one,
 * the hand-off of a session handed to from a DM) and its topic.
 */
async function slackThread(
  sessionId: string,
  options: { closed?: boolean; createdAt?: Date } = {},
) {
  const n = ++threads;
  const thread = {
    workspaceId: randomUUID(),
    agentId: randomUUID(),
    appRow: randomUUID(),
    topicId: randomUUID(),
    appId: `A0CLOCK${n}`,
    channelId: `C0CLOCK${n}`,
  };
  const installationId = randomUUID();
  // Only the rows the close reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(sql`
      INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
        client_id, redirect_url)
      VALUES (${thread.appRow}::uuid, ${thread.workspaceId}::uuid, 'agent',
        ${thread.agentId}::uuid, 'created', ${thread.appId}, ${`${n}.clock`},
        'https://example.invalid/slack/callback')`);
    await db.execute(sql`
      INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
      VALUES (${installationId}::uuid, ${thread.workspaceId}::uuid,
        ${thread.appId}, 'T0CLOCK')`);
    await db.execute(sql`
      INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at, closed_at,
        closed_reason)
      VALUES (gen_random_uuid(), ${thread.workspaceId}::uuid, ${thread.workspaceId},
        ${sessionId}::uuid, ${installationId}::uuid, gen_random_uuid(),
        ${`${thread.channelId}:800.000001`}, ${thread.channelId}, '800.000001',
        '800.000001', ${thread.agentId}::uuid, 'rel-clock',
        ${options.createdAt ?? new Date(Date.now() - 30 * DAY)},
        ${options.closed ? sql`now() - interval '20 days', 'completed'` : sql`NULL, NULL`})`);
    await db.execute(sql`
      INSERT INTO conversation_topics (id, workspace_id, agent_id,
        conversation_id, conversation_kind, slack_team_id, slack_channel_id,
        slack_thread_ts)
      VALUES (${thread.topicId}::uuid, ${thread.workspaceId}::uuid,
        ${thread.agentId}::uuid, gen_random_uuid(), 'channel', 'T0CLOCK',
        ${thread.channelId}, '800.000001')`);
  } finally {
    // The close itself runs under every trigger and key.
    await client.exec("SET session_replication_role = origin");
  }
  return thread;
}

/**
 * What a close of a task left to a recovery decision leaves: the system's
 * abandon of its unknown turn `turn`, by `by`, the turn still unknown, and
 * the workspace kept 14 days from a close made since `closedFrom`.
 */
async function expectSystemAbandon(
  sessionId: string,
  by: string,
  turn: number,
  closedFrom: number,
) {
  const decisions = (
    await db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, sessionId))
      .orderBy(events.id)
  )
    .map(({ payload }) => payload as Record<string, unknown>)
    .filter(({ subtype }) => subtype === "recovery_decision")
    .map(({ decision, target_turn_id, actor }) => ({
      decision,
      target_turn_id,
      actor,
    }));
  expect(decisions).toEqual([
    {
      decision: "abandon",
      target_turn_id: String(turn),
      actor: { kind: "system", by },
    },
  ]);
  const [unknown] = await db
    .select({ status: turns.status })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, turn)));
  expect(unknown?.status).toBe("outcome_unknown");
  const [kept] = await db
    .select({ until: sessions.workspaceRetainedUntil })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const until = kept?.until?.getTime() ?? 0;
  expect(until).toBeGreaterThanOrEqual(closedFrom - 1_000 + 14 * DAY);
  expect(until).toBeLessThanOrEqual(Date.now() + 1_000 + 14 * DAY);
}

/**
 * The close receipts of session `sessionId`: none for one no close took;
 * else the one its close left, succeeded with its result, keyed by its
 * reason's hash and named by its session_closed record.
 */
async function expectCloseReceipt(
  sessionId: string,
  closed: {
    reason: Parameters<typeof taskClosePayloadHash>[0];
    cancelled: number;
  } | null,
) {
  const found = await db
    .select({
      id: receipts.id,
      status: receipts.status,
      result: receipts.result,
      hash: idempotencyKeys.payloadHash,
    })
    .from(receipts)
    .leftJoin(idempotencyKeys, eq(idempotencyKeys.receiptId, receipts.id))
    .where(
      and(
        eq(receipts.operation, "close"),
        sql`${receipts.targetRef} ->> 'session_id' = ${sessionId}`,
      ),
    );
  if (closed === null) {
    expect(found).toEqual([]);
    return;
  }
  expect(found.map(({ id: _, ...receipt }) => receipt)).toEqual([
    {
      status: "succeeded",
      result: {
        resulting_admission_state: "closed",
        checkpoint_revision: RESTORE_POINT.checkpointRevision,
        cancelled_turn_count: closed.cancelled,
      },
      hash: taskClosePayloadHash(closed.reason),
    },
  ]);
  const named = (
    await db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.sessionId, sessionId), eq(events.type, "system")))
  )
    .map(
      ({ payload }) =>
        (payload as { close_receipt_id?: unknown }).close_receipt_id,
    )
    .filter((id) => id !== undefined);
  expect(named).toEqual(found.map(({ id }) => id));
}

/** A status a session in `admission` has. */
const statusIn = (admission: Admission) =>
  admission === "recovery_required"
    ? "failed"
    : admission === "closed"
      ? "stopped"
      : "idle";

let pullRequests = 0;

// P12: what a task's pull requests close it with, against the rule written
// out apart from the SQL: one merged, completed; else one closed with none
// open, cancelled. A session handed to from a DM counts one settled at or
// after the hand-off alone (#2414); one waiting on a recovery decision is
// abandoned by the system first (#2438).
test("a pass closes by its pull requests, once, each task in a state a close takes from whose event rules and pull requests close it, and no other", async () => {
  type Evented = {
    eventRules: boolean;
    admission: Admission;
    /** Opened as a task, or a session handed to from a DM: never, or at `handedAgo`. */
    kind: "task" | "standalone" | "handed";
    handedAgo: number;
    prs: { state: "open" | "merged" | "closed"; ago: number }[];
  };
  // Pull requests settle within a day either side of the hand-off.
  const evented: fc.Arbitrary<Evented> = fc
    .record({
      eventRules: fc.constantFrom(true, true, true, false),
      admission: fc.constantFrom(...ADMISSIONS),
      kind: fc.constantFrom("task", "standalone", "handed", "handed"),
      handedAgo: fc.integer({ min: 0, max: 48 }).map((h) => h * HOUR),
      prs: fc.array(
        fc.record({
          state: fc.constantFrom("open", "merged", "closed"),
          offset: fc.integer({ min: -24, max: 24 }),
        }),
        { minLength: 1, maxLength: 3 },
      ),
    })
    .map(({ prs, ...task }) => ({
      ...task,
      prs: prs.map(({ state, offset }) => ({
        state,
        ago: Math.max(0, task.handedAgo + offset * HOUR),
      })),
    }));

  function reason(task: Evented) {
    if (!task.eventRules || !CLOSES_FROM.includes(task.admission)) return null;
    const since = ({ ago }: { ago: number }) =>
      task.kind !== "handed" || ago <= task.handedAgo;
    const settled = (state: string) =>
      task.prs.some((pr) => pr.state === state && since(pr));
    if (settled("merged")) return "completed";
    if (settled("closed") && !task.prs.some(({ state }) => state === "open")) {
      return "cancelled";
    }
    return null;
  }

  async function eventedTask(task: Evented, anchor: number) {
    const { sessionId, ownerId } = await newPartitionedSession(db, "evented");
    const recovery = task.admission === "recovery_required";
    await db
      .update(sessions)
      .set({
        taskClosing: { ...TASK_CLOSING_DEFAULT, eventRules: task.eventRules },
        taskInterpretation: task.kind === "task" ? INTERPRETATION : null,
        admissionState: task.admission,
        status: statusIn(task.admission),
        ...RESTORE_POINT,
      })
      .where(eq(sessions.id, sessionId));
    if (recovery) {
      await db
        .update(turns)
        .set({ status: "outcome_unknown", outcomeUnknown: true })
        .where(eq(turns.sessionId, sessionId));
    }
    if (task.kind === "handed") {
      await slackThread(sessionId, {
        createdAt: new Date(anchor - task.handedAgo),
      });
    }
    for (const pr of task.prs) {
      const at = new Date(anchor - pr.ago);
      const number = String(++pullRequests);
      await db.insert(sessionOutcomes).values({
        id: randomUUID(),
        ownerId,
        sessionId,
        type: "github_pull_request",
        url: `https://github.com/acme/app/pull/${number}`,
        externalId: number,
        state: pr.state,
        stateChangedAt: at,
        mergedAt: pr.state === "merged" ? at : null,
        closedAt: pr.state === "closed" ? at : null,
      });
    }
    return sessionId;
  }

  const t = (over: Partial<Evented>): Evented => ({
    eventRules: true,
    admission: "paused",
    kind: "task",
    handedAgo: 0,
    prs: [],
    ...over,
  });
  const pr = (state: "open" | "merged" | "closed", ago = 0) => ({ state, ago });
  const example = [
    t({ admission: "recovery_required", prs: [pr("merged")] }),
    t({ admission: "recovery_required", prs: [pr("closed")] }),
    t({ prs: [pr("merged"), pr("open")] }),
    t({ prs: [pr("closed"), pr("open")] }),
    t({ admission: "stopped", prs: [pr("closed")] }),
    t({ admission: "active", prs: [pr("merged")] }),
    t({ eventRules: false, prs: [pr("merged")] }),
    t({ admission: "pausing", prs: [pr("merged")] }),
    t({ admission: "resuming", prs: [pr("closed")] }),
    t({ admission: "closing", prs: [pr("merged")] }),
    t({ admission: "closed", prs: [pr("closed")] }),
    t({}),
    t({ kind: "standalone", prs: [pr("merged", 30 * HOUR)] }),
    t({ kind: "handed", handedAgo: 10 * HOUR, prs: [pr("merged", 20 * HOUR)] }),
    t({ kind: "handed", handedAgo: 10 * HOUR, prs: [pr("merged", 10 * HOUR)] }),
    t({ kind: "handed", handedAgo: 10 * HOUR, prs: [pr("closed", 5 * HOUR)] }),
    t({
      kind: "handed",
      handedAgo: 10 * HOUR,
      prs: [pr("closed", 5 * HOUR), pr("open", 20 * HOUR)],
    }),
    t({
      kind: "handed",
      admission: "recovery_required",
      handedAgo: 10 * HOUR,
      prs: [pr("closed", 20 * HOUR)],
    }),
  ];

  await assertProperty(
    fc.asyncProperty(
      fc.array(evented, { minLength: 16, maxLength: 16 }),
      async (plan) => {
        // The tasks of a run before are no task any more.
        await db.execute(
          sql`UPDATE sessions SET task_closing = NULL WHERE task_closed_reason IS NULL`,
        );
        const anchor = Date.now();
        const ids: string[] = [];
        for (const task of plan) ids.push(await eventedTask(task, anchor));
        const reasons = plan.map(reason);
        const closedFrom = Date.now();
        // Two passes at once, as two replicas' are: one of them closes each.
        const counts = await Promise.all([
          createPostgresTaskCloses(db).closeOnPullRequests(100),
          createPostgresTaskCloses(db).closeOnPullRequests(100),
        ]);
        const after: unknown[] = [];
        for (const id of ids) after.push(await taskOf(id));
        expect(after).toEqual(
          plan.map((task, index) => {
            const closed = reasons[index] ?? null;
            return closed === null
              ? { admission: task.admission, reason: null }
              : { admission: "closed", reason: closed };
          }),
        );
        expect(counts[0] + counts[1]).toBe(
          reasons.filter((r) => r !== null).length,
        );
        for (const [index, id] of ids.entries()) {
          const closed = reasons[index] ?? null;
          // The first input's turn is still queued but on one left to a
          // recovery decision, whose turn is unknown.
          const cancelled =
            plan[index]?.admission === "recovery_required" ? 0 : 1;
          await expectCloseReceipt(
            id,
            closed === null ? null : { reason: closed, cancelled },
          );
          if (closed === null) continue;
          expect((await readSessionTask(db, id))?.closed_by).toBe(
            "pull_request_event",
          );
          if (plan[index]?.admission === "recovery_required") {
            await expectSystemAbandon(id, "pull_request_event", 1, closedFrom);
          }
        }
        expect(
          await createPostgresTaskCloses(db).closeOnPullRequests(100),
        ).toBe(0);
      },
    ),
    { runs: 3, examples: [[example]] },
  );
}, 15_000);

// 94S-2539 (M14): who the status event of a close names.
describe("the actor a task's close is recorded as", () => {
  const actorsOf = async (sessionId: string) =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(and(eq(events.sessionId, sessionId), eq(events.type, "status")))
    )
      .map(({ payload }) => (payload as { actor?: unknown }).actor)
      .filter((actor) => actor !== undefined);

  test("a pull request's close names the pull request event, not the owner", async () => {
    const sessionId = await taskWithPullRequest("1", "merged");
    expect(await createPostgresTaskCloses(db).closeOnPullRequests(10)).toBe(1);
    expect(await actorsOf(sessionId)).toEqual([
      { kind: "system", by: "pull_request_event" },
    ]);
    expect(await readSessionTask(db, sessionId)).toMatchObject({
      closed_reason: "completed",
      closed_by: "pull_request_event",
    });
  });

  test("its requester's close names the owner it closed under", async () => {
    const sessionId = await taskWithPullRequest("1", "open");
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    const ownerId = session?.ownerId ?? "";
    expect(
      await createPostgresTaskCloses(db).close({
        principal: { ownerId },
        sessionId,
        reason: "cancelled",
      }),
    ).toBe("closed");
    expect(await actorsOf(sessionId)).toEqual([{ owner_id: ownerId }]);
    // The detail names the kind, never the owner.
    expect(await readSessionTask(db, sessionId)).toMatchObject({
      closed_reason: "cancelled",
      closed_by: "requester",
    });
  });
});

describe("the time a task closed", () => {
  const closedAtOf = async (sessionId: string) =>
    (await readSessionTask(db, sessionId))?.closed_at;

  test("is written with the first reason, and a second close moves neither", async () => {
    const sessionId = await taskWithPullRequest("1", "open");
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(await closedAtOf(sessionId)).toBeNull();
    expect(
      await createPostgresTaskCloses(db).close({
        principal: { ownerId: session?.ownerId ?? "" },
        sessionId,
        reason: "cancelled",
      }),
    ).toBe("closed");
    const first = await closedAtOf(sessionId);
    expect(first).toEqual(expect.any(String));
    await db.execute(sql`SELECT pg_sleep(0.02)`);
    expect(await recordTaskClosedReason(db, sessionId, "failed")).toBe(false);
    expect(await closedAtOf(sessionId)).toBe(first);
    expect(await readSessionTask(db, sessionId)).toMatchObject({
      closed_reason: "cancelled",
    });
  });

  test("is null on a task closed before the time was kept", async () => {
    const sessionId = await taskWithPullRequest("1", "open");
    await db
      .update(sessions)
      .set({ admissionState: "closed", taskClosedReason: "completed" })
      .where(eq(sessions.id, sessionId));
    expect(await readSessionTask(db, sessionId)).toMatchObject({
      closed_reason: "completed",
      closed_at: null,
    });
  });
});

// Backdate the rows so the time rules still read the real database clock.
describe("a task's time rules", () => {
  /**
   * A paused task whose `count` turns (1 by default) each ran `minutes`
   * and ended `days` ago. Paused: closeAtomic closes it with no drain.
   */
  async function quietTask(
    name: string,
    days: number,
    options: {
      count?: number;
      minutes?: number;
      task?: boolean;
      launched?: boolean;
    } = {},
  ): Promise<string> {
    const { sessionId } = await newPartitionedSession(db, name);
    if (options.launched === true) {
      const { executionId } = await launchSession(db, { sessionId });
      await db
        .update(sessions)
        .set({ executionId })
        .where(eq(sessions.id, sessionId));
    }
    const at = new Date(Date.now() - days * DAY);
    const minutes = options.minutes ?? 1;
    await db
      .update(sessions)
      .set({
        taskClosing: options.task === false ? null : TASK_CLOSING_DEFAULT,
        taskInterpretation:
          options.task === false
            ? null
            : {
                goal: "Fix the flaky test",
                doneWhen: "It passes ten times",
                limits: { ...TASK_LIMITS_DEFAULT },
              },
        admissionState: "paused",
        status: "idle",
        createdAt: new Date(at.getTime() - DAY),
        lastTurnAt: at,
      })
      .where(eq(sessions.id, sessionId));
    const ran = {
      status: "completed",
      createdAt: new Date(at.getTime() - minutes * 60_000),
      startedAt: new Date(at.getTime() - minutes * 60_000),
      endedAt: at,
    };
    await db.update(turns).set(ran).where(eq(turns.sessionId, sessionId));
    for (let sequence = 2; sequence <= (options.count ?? 1); sequence += 1) {
      await db
        .insert(turns)
        .values({ sessionId, sequence, message: `turn ${sequence}`, ...ran });
    }
    return sessionId;
  }

  /**
   * A post in a Slack thread of the session at `at`: an input taken into its
   * topic, or a message the inbox took in, a person's, a bot's, or one kept
   * from before the inbox marked bots (no mark).
   */
  async function threadPost(
    sessionId: string,
    post: "input" | "person" | "bot" | "unmarked",
    options: { at: Date; closed: boolean },
  ) {
    const thread = await slackThread(sessionId, { closed: options.closed });
    await client.exec("SET session_replication_role = replica");
    try {
      if (post === "input") {
        await db.execute(sql`
          INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
            seq, requester_kind, requester_id, slack_team_id, slack_channel_id,
            slack_ts, turn_id, received_at)
          SELECT gen_random_uuid(), ${thread.workspaceId}::uuid,
            ${thread.agentId}::uuid, ${thread.topicId}::uuid, 1, 'slack_user',
            'U0CLOCK', 'T0CLOCK', ${thread.channelId}, '800.000002', t.id,
            ${options.at}
          FROM turns t WHERE t.session_id = ${sessionId}::uuid AND t.sequence = 1`);
      } else {
        await db.execute(sql`
          INSERT INTO slack_inbound_events (id, workspace_id, agent_id, team_id,
            slack_app_id, app_id, event_id, event_type, status, from_bot,
            conversation_key, received_at)
          VALUES (gen_random_uuid(), ${thread.workspaceId}::uuid,
            ${thread.agentId}::uuid, 'T0CLOCK', ${thread.appRow}::uuid,
            ${thread.appId}, ${`Ev${randomUUID()}`}, 'message', 'processed',
            ${post === "unmarked" ? null : post === "bot"},
            ${`${thread.appRow}:${thread.channelId}:800.000001`}, ${options.at})`);
      }
    } finally {
      await client.exec("SET session_replication_role = origin");
    }
  }

  /**
   * Runs `then` with the database's now() standing at `at`: a now() on the
   * search path ahead of pg_catalog's. clock_timestamp() still runs.
   */
  async function frozenNow(at: number, then: () => Promise<void>) {
    const [path] = rowsOf<{ search_path: string }>(
      await db.execute(sql`SHOW search_path`),
    );
    await client.exec(`CREATE SCHEMA IF NOT EXISTS frozen_clock;
      CREATE OR REPLACE FUNCTION frozen_clock.now() RETURNS timestamptz
        LANGUAGE sql STABLE
        AS 'SELECT current_setting(''frozen_clock.at'')::timestamptz';
      SET frozen_clock.at = '${new Date(at).toISOString()}';
      SET search_path = ${path?.search_path}, frozen_clock, pg_catalog`);
    try {
      await then();
    } finally {
      await client.exec(`SET search_path = ${path?.search_path}`);
    }
  }

  // P12: one database of tasks in every state, one pass, and the time rules
  // written out apart from the SQL. A task comes due once its last activity
  // is its idle days old, or its quiet days once it reached its limits and
  // does not wait on a recovery decision (#2438); never while a turn runs, or
  // is queued but behind that decision, nor while it settles. Due, one left
  // to a recovery decision closes as abandoned and any other is set aside,
  // open. The detail's estimate is when that comes.
  test("a pass sets aside, once, each open task its time rules make due, closes as abandoned only one left to a recovery decision, and touches no other; the detail's estimate is when that is due", async () => {
    const SHORTER = { eventRules: true, idleDays: 9, quietAfterLimitDays: 3 };
    // Quiet days no sooner than the idle ones: the idle days are the rule.
    const QUIET_LATER = {
      eventRules: true,
      idleDays: 5,
      quietAfterLimitDays: 8,
    };
    const CLOSINGS = [TASK_CLOSING_DEFAULT, SHORTER, QUIET_LATER];
    type Later =
      | "answer"
      | "input"
      | "person"
      | "unmarked"
      | "bot"
      | "closed_input"
      | "closed_person";
    /** Activity: a request answered, or an open thread's input or person's post. */
    const COUNTS: readonly Later[] = ["answer", "input", "person", "unmarked"];
    type Timed = {
      closing: (typeof CLOSINGS)[number] | null;
      admission: Admission;
      turns: number;
      minutes: number;
      /** One more turn, queued or running, besides the `turns` that ran. */
      hold: "queued" | "running" | null;
      /** How long before the pass its turns ended. */
      ranAgo: number;
      later: { what: Later; ago: number } | null;
    };
    // On the task's own due days, a millisecond or a second either side of
    // them (the pass's clock stands still: frozenNow), or any hour of 20 days.
    const ago = fc.oneof(
      {
        weight: 2,
        arbitrary: fc
          .constantFrom(-1_000, -1, 0, 1, 1_000)
          .map((edge) => ({ edge })),
      },
      {
        weight: 1,
        arbitrary: fc
          .integer({ min: 0, max: 20 * 24 })
          .map((hours) => ({ ms: hours * HOUR })),
      },
    );
    const timed: fc.Arbitrary<Timed> = fc
      .record({
        closing: fc.option(fc.constantFrom(...CLOSINGS), { freq: 8 }),
        // Undecided and paused tasks twice as often: the most rules meet there.
        admission: fc.constantFrom(
          ...ADMISSIONS,
          "recovery_required",
          "paused",
        ),
        turns: fc.constantFrom(1, 2, 39, 40),
        minutes: fc.constantFrom(1, 30, 61, 121),
        hold: fc.constantFrom(null, null, "queued", "running"),
        ranAgo: ago,
        later: fc.option(
          fc.record({
            what: fc.constantFrom<Later>(
              "answer",
              "input",
              "person",
              "unmarked",
              "bot",
              "closed_input",
              "closed_person",
            ),
            ago,
          }),
          { freq: 2 },
        ),
      })
      .map((raw) => {
        const { days } = limitsOf(raw);
        const at = (a: { edge: number } | { ms: number }) =>
          "edge" in a ? days * DAY + a.edge : a.ms;
        return {
          ...raw,
          ranAgo: at(raw.ranAgo),
          later: raw.later && { what: raw.later.what, ago: at(raw.later.ago) },
        };
      });

    /** Its limits, and the days its time rules give it once idle. */
    function limitsOf(
      task: Pick<Timed, "closing" | "admission" | "turns" | "minutes" | "hold">,
    ) {
      const closing = task.closing ?? TASK_CLOSING_DEFAULT;
      const reached =
        task.turns + (task.hold === null ? 0 : 1) >=
          TASK_LIMITS_DEFAULT.turns ||
        task.turns * task.minutes >= TASK_LIMITS_DEFAULT.hours * 60;
      const quiet = reached && task.admission !== "recovery_required";
      const days = quiet
        ? Math.min(closing.idleDays, closing.quietAfterLimitDays)
        : closing.idleDays;
      return { closing, reached, quiet, days };
    }

    function rules(task: Timed) {
      const { closing, reached, quiet, days } = limitsOf(task);
      const lastAgo =
        task.later !== null && COUNTS.includes(task.later.what)
          ? Math.min(task.ranAgo, task.later.ago)
          : task.ranAgo;
      const closes = CLOSES_FROM.includes(task.admission);
      const held =
        task.hold === "running" ||
        (task.hold === "queued" && task.admission !== "recovery_required");
      return {
        lastAgo,
        reached,
        days,
        rule:
          quiet && closing.quietAfterLimitDays < closing.idleDays
            ? "quiet_after_limit"
            : "idle",
        closes,
        due: task.closing !== null && closes && !held && lastAgo >= days * DAY,
      };
    }

    async function timedTask(task: Timed, anchor: number) {
      const { sessionId } = await newPartitionedSession(db, "timed");
      const ended = anchor - task.ranAgo;
      const started = ended - task.minutes * 60_000;
      const recovery = task.admission === "recovery_required";
      await db
        .update(sessions)
        .set({
          taskClosing: task.closing,
          taskInterpretation: task.closing === null ? null : INTERPRETATION,
          admissionState: task.admission,
          status: statusIn(task.admission),
          ...RESTORE_POINT,
          createdAt: new Date(started - DAY),
          lastTurnAt: new Date(ended),
        })
        .where(eq(sessions.id, sessionId));
      const ran = {
        status: "completed",
        createdAt: new Date(started),
        startedAt: new Date(started),
        endedAt: new Date(ended),
      };
      await db.update(turns).set(ran).where(eq(turns.sessionId, sessionId));
      if (task.turns > 1) {
        await db.insert(turns).values(
          Array.from({ length: task.turns - 1 }, (_, index) => ({
            sessionId,
            sequence: index + 2,
            message: `turn ${index + 2}`,
            ...ran,
          })),
        );
      }
      if (recovery) {
        await db
          .update(turns)
          .set({ status: "outcome_unknown", outcomeUnknown: true })
          .where(
            and(eq(turns.sessionId, sessionId), eq(turns.sequence, task.turns)),
          );
      }
      if (task.hold !== null) {
        await db.insert(turns).values({
          sessionId,
          sequence: task.turns + 1,
          message: "one more thing",
          status: task.hold,
          createdAt: new Date(started),
          startedAt: task.hold === "running" ? new Date(started) : null,
        });
      }
      const later = task.later;
      if (later === null) return sessionId;
      const at = new Date(anchor - later.ago);
      if (later.what === "answer") {
        const [turn] = await db
          .select({ id: turns.id })
          .from(turns)
          .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
        if (turn === undefined) throw new Error("no turn");
        // Taken over and answered, its pause kept: no continuation.
        await db.insert(pendingRequests).values({
          requestId: randomUUID(),
          sessionId,
          turnId: turn.id,
          attemptId: "attempt-1",
          kind: "permission",
          payload: {},
          inputHash: "hash",
          expiresAt: new Date(anchor + DAY),
          answer: { behavior: "allow" },
          answeredAt: at,
        });
      } else {
        const closed = later.what.startsWith("closed_");
        const post =
          later.what === "closed_input"
            ? "input"
            : later.what === "closed_person"
              ? "person"
              : later.what;
        await threadPost(sessionId, post, { at, closed });
      }
      return sessionId;
    }

    const t = (over: Partial<Timed>): Timed => ({
      closing: TASK_CLOSING_DEFAULT,
      admission: "paused",
      turns: 1,
      minutes: 1,
      hold: null,
      ranAgo: 0,
      later: null,
      ...over,
    });
    const after6Days = (what: Later): Timed["later"] => ({
      what,
      ago: 6 * DAY,
    });
    const example: Timed[] = [
      t({ ranAgo: 14 * DAY + 1_000 }),
      t({ ranAgo: 14 * DAY - 1_000 }),
      t({ closing: null, ranAgo: 60 * DAY }),
      t({ turns: 40, ranAgo: 7 * DAY + 1_000 }),
      t({ minutes: 121, ranAgo: 7 * DAY + 1_000 }),
      t({ turns: 39, minutes: 3, ranAgo: 7 * DAY + 1_000 }),
      t({ turns: 40, ranAgo: 7 * DAY - 1_000 }),
      t({ turns: 39, hold: "queued", ranAgo: 30 * DAY }),
      t({ turns: 39, hold: "running", ranAgo: 30 * DAY }),
      ...(["input", "person", "bot", "unmarked"] as const).map((what) =>
        t({ ranAgo: 15 * DAY, later: after6Days(what) }),
      ),
      t({ ranAgo: 15 * DAY, later: after6Days("closed_input") }),
      t({ ranAgo: 15 * DAY, later: after6Days("closed_person") }),
      t({ turns: 40, ranAgo: 15 * DAY, later: after6Days("answer") }),
      ...(["pausing", "stopping", "resuming"] as const).map((admission) =>
        t({ admission, ranAgo: 15 * DAY }),
      ),
      t({ admission: "active", ranAgo: 15 * DAY }),
      t({
        admission: "stopped",
        turns: 2,
        minutes: 61,
        ranAgo: 7 * DAY + 1_000,
      }),
      t({ admission: "recovery_required", ranAgo: 13 * DAY + 23 * HOUR }),
      t({ admission: "recovery_required", ranAgo: 14 * DAY + 1_000 }),
      t({ admission: "recovery_required", turns: 40, ranAgo: 8 * DAY }),
      t({
        admission: "recovery_required",
        hold: "queued",
        ranAgo: 15 * DAY,
      }),
      t({ closing: SHORTER, turns: 40, ranAgo: 3 * DAY + 1_000 }),
      t({ closing: QUIET_LATER, turns: 40, ranAgo: 5 * DAY + 1_000 }),
      t({ closing: QUIET_LATER, turns: 40, ranAgo: 5 * DAY - 1_000 }),
      t({ closing: null, admission: "recovery_required", ranAgo: 60 * DAY }),
      t({ ranAgo: 14 * DAY }),
      t({ ranAgo: 14 * DAY - 1 }),
      t({ ranAgo: 14 * DAY + 1 }),
      t({ turns: 40, ranAgo: 7 * DAY }),
      t({ turns: 40, ranAgo: 7 * DAY - 1 }),
      t({ admission: "recovery_required", turns: 40, ranAgo: 14 * DAY }),
      t({ ranAgo: 15 * DAY, later: { what: "person", ago: 14 * DAY } }),
      t({ ranAgo: 15 * DAY, later: { what: "answer", ago: 14 * DAY - 1 } }),
      t({ admission: "closing", ranAgo: 30 * DAY }),
      t({ admission: "closed", ranAgo: 30 * DAY }),
    ];

    await assertProperty(
      fc.asyncProperty(
        fc.array(timed, { minLength: 20, maxLength: 20 }),
        async (plan) => {
          // The tasks of a run before are no task any more.
          await db.execute(
            sql`UPDATE sessions SET task_closing = NULL WHERE task_closed_reason IS NULL`,
          );
          const anchor = Date.now();
          const ids: string[] = [];
          for (const task of plan) ids.push(await timedTask(task, anchor));
          const model = plan.map(rules);

          await frozenNow(anchor, async () => {
            const estimates: unknown[] = [];
            for (const id of ids) {
              const task = await readSessionTask(db, id);
              estimates.push(
                task === null
                  ? null
                  : {
                      limits_reached: task.limits_reached,
                      last_activity_at: task.last_activity_at,
                      estimated_close_at: task.estimated_close_at,
                      estimated_close_rule: task.estimated_close_rule,
                    },
              );
            }
            const iso = (ms: number) => new Date(ms).toISOString();
            expect(estimates).toEqual(
              plan.map((task, index) => {
                const m = model[index];
                if (task.closing === null || m === undefined) return null;
                const at = anchor - m.lastAgo;
                return {
                  limits_reached: m.reached,
                  last_activity_at: iso(at),
                  estimated_close_at: m.closes ? iso(at + m.days * DAY) : null,
                  estimated_close_rule: m.closes ? m.rule : null,
                };
              }),
            );

            // Two passes at once, as two replicas' are: one of them acts on
            // each, and a pass after finds none.
            const counts = await Promise.all([
              createPostgresTaskCloses(db).applyTimeRules(100),
              createPostgresTaskCloses(db).applyTimeRules(100),
            ]);
            const after: unknown[] = [];
            for (const id of ids) {
              after.push({
                ...(await taskOf(id)),
                dormant: await dormantOf(id),
              });
            }
            const closes = (task: Timed, index: number) =>
              model[index]?.due === true &&
              task.admission === "recovery_required";
            const setsAside = (task: Timed, index: number) =>
              model[index]?.due === true &&
              task.admission !== "recovery_required";
            expect(after).toEqual(
              plan.map((task, index) =>
                closes(task, index)
                  ? { admission: "closed", reason: "abandoned", dormant: false }
                  : {
                      admission: task.admission,
                      reason: null,
                      dormant: setsAside(task, index),
                    },
              ),
            );
            expect({
              dormant: counts[0].dormant + counts[1].dormant,
              closed: counts[0].closed + counts[1].closed,
              held: counts[0].held + counts[1].held,
            }).toEqual({
              dormant: plan.filter(setsAside).length,
              closed: plan.filter(closes).length,
              held: 0,
            });
            expect(
              await createPostgresTaskCloses(db).applyTimeRules(100),
            ).toEqual({ dormant: 0, closed: 0, held: 0 });
          });
          for (const [index, id] of ids.entries()) {
            const task = plan[index];
            if (task === undefined) continue;
            const due = model[index]?.due === true;
            const recovery = task.admission === "recovery_required";
            // Input queued behind a recovery decision is cancelled by it.
            // Setting aside closes nothing: no receipt, nothing cancelled.
            await expectCloseReceipt(
              id,
              due && recovery
                ? { reason: "abandoned", cancelled: task.hold === null ? 0 : 1 }
                : null,
            );
            const dormant = (
              await db
                .select({ payload: events.payload })
                .from(events)
                .where(and(eq(events.sessionId, id), eq(events.type, "system")))
            ).filter(
              ({ payload }) =>
                (payload as { subtype?: string }).subtype === "task_dormant",
            );
            expect(dormant.map(({ payload }) => payload)).toEqual(
              due && !recovery
                ? [
                    {
                      type: "system",
                      subtype: "task_dormant",
                      rule: model[index]?.rule,
                      actor: { kind: "system", by: "idle_rule" },
                    },
                  ]
                : [],
            );
            if (due && !recovery) {
              expect(await readSessionTask(db, id)).toMatchObject({
                estimated_close_at: null,
                estimated_close_rule: null,
                dormant_since: expect.any(String),
                closed_reason: null,
                closed_by: null,
              });
            }
            if (!due || !recovery) continue;
            expect(await readSessionTask(db, id)).toMatchObject({
              estimated_close_at: null,
              closed_reason: "abandoned",
              closed_by: "idle_rule",
            });
            const closes = (
              await db
                .select({ payload: events.payload })
                .from(events)
                .where(and(eq(events.sessionId, id), eq(events.type, "status")))
            ).filter(
              ({ payload }) =>
                (payload as { admission_state?: string }).admission_state ===
                "closed",
            );
            expect(closes).toHaveLength(1);
            if (task.admission === "recovery_required") {
              await expectSystemAbandon(id, "idle_rule", task.turns, anchor);
            }
          }
        },
      ),
      { runs: 3, examples: [[example]] },
    );
  }, 15_000);

  test("time rules: a hidden session is no candidate, and is one again once restored", async () => {
    for (const [index, state] of HIDDEN_STATES.entries()) {
      const sessionId = await quietTask(String(index + 1), 15);
      await hide(sessionId, state);
      expect(await createPostgresTaskCloses(db).applyTimeRules(50)).toEqual({
        dormant: 0,
        closed: 0,
        held: 0,
      });
      expect(await dormantOf(sessionId)).toBe(false);
      await restore(sessionId);
      expect(await createPostgresTaskCloses(db).applyTimeRules(50)).toEqual({
        dormant: 1,
        closed: 0,
        held: 0,
      });
      expect(await dormantOf(sessionId)).toBe(true);
    }
  });

  // The pass reads the turns of the tasks old enough on their own row alone.
  // What it finds due is what it found when it read every task's turns.
  test("a pass that reads the turns of tasks old enough on their own row finds due the ones reading every task's turns found, on the day and either side of it", async () => {
    type Scene = {
      /** How long before the pass its turns ended; null for a task with none. */
      ended: number | null;
      count?: number;
      created?: number;
      /** Its last turn stamp, when not the end of its turns. */
      stamp?: number | null;
      open?: "queued" | "running";
      /** A person's post in its open thread. */
      post?: number;
      /** A task handed to a standalone session has closing rules and no limits. */
      limits?: false;
      admission?: "recovery_required";
    };
    const SCENES: Record<string, Scene> = {
      "idle 14 days": { ended: 14 * DAY },
      "a millisecond short of 14 days": { ended: 14 * DAY - 1 },
      "a millisecond past 14 days": { ended: 14 * DAY + 1 },
      "no turn, created 14 days ago": { ended: null, created: 14 * DAY },
      "no turn, created a millisecond short of 14 days": {
        ended: null,
        created: 14 * DAY - 1,
      },
      "a turn queued": { ended: 30 * DAY, open: "queued" },
      "a turn running": { ended: 30 * DAY, open: "running" },
      "past its limits, quiet 7 days": { ended: 7 * DAY, count: 40 },
      "past its limits, a millisecond short of 7 days": {
        ended: 7 * DAY - 1,
        count: 40,
      },
      "within its limits, idle 10 days": { ended: 10 * DAY },
      "a turn after its last turn stamp": { ended: 6 * DAY, stamp: 20 * DAY },
      "a last turn stamp after its turns": { ended: 20 * DAY, stamp: 13 * DAY },
      "no last turn stamp, its turns 14 days old": {
        ended: 14 * DAY,
        stamp: null,
      },
      "a person's post 6 days ago": { ended: 15 * DAY, post: 6 * DAY },
      "no limits, 40 turns, idle 10 days": {
        ended: 10 * DAY,
        count: 40,
        limits: false,
      },
      "no limits, idle 14 days": { ended: 14 * DAY, limits: false },
      "no limits, no turn, created 14 days ago": {
        ended: null,
        created: 14 * DAY,
        limits: false,
      },
      "past its limits, left to a recovery decision 10 days": {
        ended: 10 * DAY,
        count: 40,
        admission: "recovery_required",
      },
    };
    const anchor = Date.now();
    const ago = (ms: number) => new Date(anchor - ms);
    const labels = new Map<string, string>();
    for (const [label, scene] of Object.entries(SCENES)) {
      const { sessionId } = await newPartitionedSession(db, "bound");
      labels.set(sessionId, label);
      const stamp = scene.stamp === undefined ? scene.ended : scene.stamp;
      await db
        .update(sessions)
        .set({
          taskClosing: TASK_CLOSING_DEFAULT,
          taskInterpretation: scene.limits === false ? null : INTERPRETATION,
          admissionState: scene.admission ?? "paused",
          status: statusIn(scene.admission ?? "paused"),
          createdAt: ago(scene.created ?? 30 * DAY),
          lastTurnAt: stamp === null ? null : ago(stamp),
        })
        .where(eq(sessions.id, sessionId));
      if (scene.ended === null) {
        // Only its turns go; the keys to them are not under test.
        await client.exec("SET session_replication_role = replica");
        try {
          await db.delete(turns).where(eq(turns.sessionId, sessionId));
        } finally {
          await client.exec("SET session_replication_role = origin");
        }
        continue;
      }
      const ran = {
        status: "completed",
        createdAt: ago(scene.ended),
        startedAt: ago(scene.ended),
        endedAt: ago(scene.ended),
      };
      await db.update(turns).set(ran).where(eq(turns.sessionId, sessionId));
      const count = scene.count ?? 1;
      if (count > 1) {
        await db.insert(turns).values(
          Array.from({ length: count - 1 }, (_, index) => ({
            sessionId,
            sequence: index + 2,
            message: `turn ${index + 2}`,
            ...ran,
          })),
        );
      }
      if (scene.open !== undefined) {
        await db.insert(turns).values({
          sessionId,
          sequence: count + 1,
          message: "one more thing",
          status: scene.open,
          createdAt: ago(scene.ended),
          startedAt: scene.open === "running" ? ago(scene.ended) : null,
        });
      }
      if (scene.post !== undefined) {
        await threadPost(sessionId, "person", {
          at: ago(scene.post),
          closed: false,
        });
      }
    }
    const named = (rows: { id: string }[]) =>
      rows.map(({ id }) => labels.get(id)).sort();
    const DUE = [
      "a millisecond past 14 days",
      "idle 14 days",
      "no last turn stamp, its turns 14 days old",
      "no limits, idle 14 days",
      "no limits, no turn, created 14 days ago",
      "no turn, created 14 days ago",
      "past its limits, quiet 7 days",
    ];

    await frozenNow(anchor, async () => {
      // The pass's statement as it was when it read every task's turns.
      const everyTask = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT s.id FROM sessions s
            ${turnClock(slackSessionCloseParticipation, "open")}
          WHERE s.admission_state IN
              ('active', 'paused', 'stopped', 'recovery_required')
            AND s.task_closing IS NOT NULL
            AND s.task_closed_reason IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM turns q
              WHERE q.session_id = s.id AND (q.status = 'running'
                OR (q.status = 'queued'
                  AND s.admission_state <> 'recovery_required')))
            AND (a.at <= now() - make_interval(
                days => (s.task_closing ->> 'idleDays')::int)
              OR (a.at <= now() - make_interval(
                  days => (s.task_closing ->> 'quietAfterLimitDays')::int)
                AND (a.turns
                    >= (s.task_interpretation -> 'limits' ->> 'turns')::int
                  OR a.worked >= make_interval(hours =>
                    (s.task_interpretation -> 'limits' ->> 'hours')::int))
                AND s.admission_state <> 'recovery_required'))
            AND (s.dormant_since IS NULL
              OR s.admission_state = 'recovery_required')
            AND NOT EXISTS (
              SELECT 1 FROM session_cleanups hidden
              WHERE hidden.session_id = s.id
                AND hidden.state IN ('deleted', 'purging'))`),
      );
      expect(named(everyTask)).toEqual(DUE);

      let candidates: { id: string }[] | undefined;
      const sweep = createPostgresTaskCloses(
        afterCandidates(async (rows) => {
          candidates ??= rows;
        }),
      );
      expect(await sweep.applyTimeRules(50)).toEqual({
        dormant: 7,
        closed: 0,
        held: 0,
      });
      expect(named(candidates ?? [])).toEqual(DUE);
    });
  });

  test("a pass reads the turns of the tasks alone whose own row is as old as a rule that can make them due", async () => {
    // Within their limits and idle under 14 days: none is due. Two are as
    // old as their quiet days, which only their turns tell do not count.
    for (const [name, days] of [
      ["1", 10],
      ["2", 8],
      ["3", 6],
      ["4", 1],
    ] as const) {
      await quietTask(name, days);
    }
    // As old as their quiet days too, which never make these two due: one
    // has no limits to reach, one waits on a recovery decision.
    await db
      .update(sessions)
      .set({ taskInterpretation: null })
      .where(eq(sessions.id, await quietTask("5", 10)));
    await db
      .update(sessions)
      .set({ admissionState: "recovery_required", status: "failed" })
      .where(eq(sessions.id, await quietTask("6", 10)));
    // Made 20 days ago but worked 1 day ago: the work is what its age is read
    // from, so its turns are not read.
    await db
      .update(sessions)
      .set({ createdAt: new Date(Date.now() - 20 * DAY) })
      .where(eq(sessions.id, await quietTask("7", 1)));
    let statement: Parameters<Database["execute"]>[0] | undefined;
    const sweep = createPostgresTaskCloses(
      afterCandidates(async (_, ran) => {
        statement ??= ran;
      }),
    );
    expect(await sweep.applyTimeRules(50)).toEqual({
      dormant: 0,
      closed: 0,
      held: 0,
    });
    if (statement === undefined) throw new Error("no statement");
    const [explained] = rowsOf<{ "QUERY PLAN": unknown }>(
      await db.execute(sql`EXPLAIN (ANALYZE, FORMAT JSON) ${statement}`),
    );
    type Node = Record<string, unknown> & { Plans?: Node[] };
    /** How many times each scan of the turns the clock aggregates ran. */
    const turnReads = (node: Node): number[] => [
      ...(node["Relation Name"] === "turns" && node.Alias === "t"
        ? [Number(node["Actual Loops"])]
        : []),
      ...(node.Plans ?? []).flatMap(turnReads),
    ];
    const [{ Plan }] = explained?.["QUERY PLAN"] as [{ Plan: Node }];
    expect(turnReads(Plan)).toEqual([2]);
  });

  test("setting a task aside is the system's, by its time rules, one record on its stream and nothing else of it changed", async () => {
    const sessionId = await quietTask("1", 15);
    const row = async () =>
      (
        await db
          .select({
            admission: sessions.admissionState,
            status: sessions.status,
            revision: sessions.revision,
            updatedAt: sessions.updatedAt,
            leaseEpoch: sessions.leaseEpoch,
          })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
      )[0];
    const before = await row();
    expect(await createPostgresTaskCloses(db).applyTimeRules(50)).toEqual({
      dormant: 1,
      closed: 0,
      held: 0,
    });
    expect(await row()).toEqual(before);
    expect(await dormantOf(sessionId)).toBe(true);
    const stream = await db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, sessionId));
    expect(stream).toEqual([
      {
        type: "system",
        payload: {
          type: "system",
          subtype: "task_dormant",
          rule: "idle",
          actor: { kind: "system", by: "idle_rule" },
        },
      },
    ]);
    await expectCloseReceipt(sessionId, null);
    // Set aside once: a pass after leaves it.
    expect(await timeRules()).toBe(0);
  });

  test("a person's new input starts the clock again", async () => {
    const sessionId = await quietTask("1", 20, { count: 40 });
    await db.insert(turns).values({
      sessionId,
      sequence: 41,
      message: "still there?",
      status: "completed",
      createdAt: new Date(Date.now() - 6 * DAY),
      startedAt: new Date(Date.now() - 6 * DAY),
      endedAt: new Date(Date.now() - 6 * DAY),
    });
    expect(await timeRules()).toBe(0);
    // Another day of quiet past its limits and it closes.
    await db.execute(sql`
      UPDATE turns SET created_at = created_at - interval '1 day 1 hour',
        started_at = started_at - interval '1 day 1 hour',
        ended_at = ended_at - interval '1 day 1 hour'
      WHERE session_id = ${sessionId}::uuid AND sequence = 41`);
    expect(await timeRules()).toBe(1);
    expect(await taskOf(sessionId)).toEqual({
      admission: "paused",
      reason: null,
    });
    expect(await dormantOf(sessionId)).toBe(true);
  });

  test("a request answered on a paused task starts the clock again, though no turn follows", async () => {
    const sessionId = await quietTask("1", 15, { count: 40 });
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .limit(1);
    if (turn === undefined) throw new Error("no turn");
    // Taken over and answered six days ago, its pause kept: no continuation.
    await db.insert(pendingRequests).values({
      requestId: randomUUID(),
      sessionId,
      turnId: turn.id,
      attemptId: "attempt-1",
      kind: "permission",
      payload: {},
      inputHash: "hash",
      expiresAt: new Date(Date.now() + DAY),
      answer: { behavior: "allow" },
      answeredAt: new Date(Date.now() - 6 * DAY),
    });
    expect(await timeRules()).toBe(0);
    expect(await taskOf(sessionId)).toEqual({
      admission: "paused",
      reason: null,
    });
  });

  test("an input saved after the pass chose the task is what setting it aside judges", async () => {
    const sessionId = await quietTask("1", 15);
    const sweep = createPostgresTaskCloses(
      afterCandidates(async () => {
        await db.insert(turns).values({
          sessionId,
          sequence: 2,
          message: "wait, one more thing",
          status: "queued",
        });
      }),
    );
    expect(await timeRules(50, sweep)).toBe(0);
    expect(await taskOf(sessionId)).toEqual({
      admission: "paused",
      reason: null,
    });
    expect(await dormantOf(sessionId)).toBe(false);
  });

  test("a pass sets aside at most its limit, and the next pass the rest", async () => {
    const ids = [
      await quietTask("1", 15),
      await quietTask("2", 15),
      await quietTask("3", 15),
    ];
    const sweep = createPostgresTaskCloses(db);
    expect(await timeRules(2, sweep)).toBe(2);
    expect(await timeRules(2, sweep)).toBe(1);
    expect(await timeRules(2, sweep)).toBe(0);
    for (const id of ids) {
      expect(await taskOf(id)).toEqual({ admission: "paused", reason: null });
      expect(await dormantOf(id)).toBe(true);
    }
  });

  test("a task the rules keep leaving does not hold another out of every pass", async () => {
    const stuck = await quietTask("1", 15);
    const next = await quietTask("2", 15);
    // A legacy pod binding: never set aside.
    await db
      .update(sessions)
      .set({ podId: "legacy-pod" })
      .where(eq(sessions.id, stuck));
    // Each pass makes its sweep anew (reconcileOnce): no cursor carries over.
    for (let pass = 0; pass < 40; pass += 1) {
      if ((await timeRules(1)) === 1) break;
    }
    expect(await dormantOf(next)).toBe(true);
    expect(await dormantOf(stuck)).toBe(false);
    expect(await taskOf(stuck)).toEqual({
      admission: "paused",
      reason: null,
    });
  });

  describe("a task set aside", () => {
    /** A turn queued for it, the way every queued turn enters the queue. */
    async function queueTurn(sessionId: string, sequence: number) {
      await db.transaction(async (tx) => {
        const [turn] = await tx
          .insert(turns)
          .values({
            sessionId,
            sequence,
            message: "back to it",
            status: "queued",
          })
          .returning({ id: turns.id });
        if (turn === undefined) throw new Error("no turn inserted");
        await enqueueWithin(tx, {
          sessionId,
          turnId: turn.id,
          payload: { message: "back to it" },
        });
      });
    }

    test.each([
      // Never ran a turn: no restore point needed, its volume kept.
      ["active", { checkpointRevision: null }],
      ["paused", RESTORE_POINT],
      ["stopped", RESTORE_POINT],
    ] as const)(
      "a %s task idle 14 days is set aside, open, not closed",
      async (admissionState, checkpoint) => {
        const sessionId = await quietTask("1", 14.01);
        await db
          .update(sessions)
          .set({ admissionState, ...checkpoint })
          .where(eq(sessions.id, sessionId));
        expect(await createPostgresTaskCloses(db).applyTimeRules(50)).toEqual({
          dormant: 1,
          closed: 0,
          held: 0,
        });
        expect(await taskOf(sessionId)).toEqual({
          admission: admissionState,
          reason: null,
        });
        expect(await dormantOf(sessionId)).toBe(true);
      },
    );

    test("an active task whose last turn ran past any checkpoint is not set aside, and the pass counts it held", async () => {
      const sessionId = await quietTask("1", 15);
      await db
        .update(sessions)
        .set({ admissionState: "active", checkpointRevision: null })
        .where(eq(sessions.id, sessionId));
      // Delivered to the engine: it ran, and no checkpoint has it.
      await db
        .update(turns)
        .set({ deliveryStartedAt: sql`started_at` })
        .where(eq(turns.sessionId, sessionId));
      expect(await createPostgresTaskCloses(db).applyTimeRules(50)).toEqual({
        dormant: 0,
        closed: 0,
        held: 1,
      });
      expect(await dormantOf(sessionId)).toBe(false);
      expect(await taskOf(sessionId)).toEqual({
        admission: "active",
        reason: null,
      });
      // Still held, and counted, on every pass after.
      expect(await createPostgresTaskCloses(db).applyTimeRules(50)).toEqual({
        dormant: 0,
        closed: 0,
        held: 1,
      });
    });

    test("a turn queued for a task set aside brings it back", async () => {
      const sessionId = await quietTask("1", 15);
      await timeRules();
      expect(await dormantOf(sessionId)).toBe(true);
      await queueTurn(sessionId, 2);
      expect(await dormantOf(sessionId)).toBe(false);
      // Back with a turn queued: not set aside again while it waits.
      await db.execute(
        sql`UPDATE turns SET created_at = now() - interval '20 days' WHERE session_id = ${sessionId}::uuid`,
      );
      expect(await timeRules()).toBe(0);

      // After a person's denial what comes is no work: it moves no day.
      const [turn] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
      if (turn === undefined) throw new Error("no turn");
      const at = new Date(Date.now() - 20 * DAY);
      await db.insert(pendingRequests).values({
        requestId: `req_${randomUUID()}`,
        createdAt: at,
        sessionId,
        turnId: turn.id,
        attemptId: "attempt-1",
        kind: "permission",
        payload: { kind: "permission", tool: "Bash", input: {} },
        inputHash: "a".repeat(64),
        expiresAt: at,
        answeredAt: at,
        settledReason: REQUEST_DENIED,
      });
      await queueTurn(sessionId, 3);
      expect(await timeRules()).toBe(1);
      expect(await dormantOf(sessionId)).toBe(true);
      await queueTurn(sessionId, 4);
      expect(await dormantOf(sessionId)).toBe(true);
    });

    test("a paused task set aside and then resumed is back: its mark cleared", async () => {
      const sessionId = await quietTask("1", 15);
      await db
        .update(sessions)
        .set(RESTORE_POINT)
        .where(eq(sessions.id, sessionId));
      await timeRules();
      expect(await dormantOf(sessionId)).toBe(true);
      const [paused] = await db
        .select({ ownerId: sessions.ownerId, revision: sessions.revision })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (!paused) throw new Error("no session");
      const resumed = await createPostgresSessionControl(db).resumeAtomic({
        principal: { ownerId: paused.ownerId },
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        expectedRevision: paused.revision,
        now: new Date(),
      });
      expect(resumed.outcome).toBe("accepted");
      expect((await taskOf(sessionId))?.admission).toBe("resuming");
      expect(await dormantOf(sessionId)).toBe(false);
    });

    test("a task set aside keeps its thread link open, and checkpoint collection never counts it done, as it does a closed one", async () => {
      const sessionId = await quietTask("1", 15);
      await slackThread(sessionId);
      const undecided = await quietTask("2", 15);
      await slackThread(undecided);
      await db
        .update(sessions)
        .set({ admissionState: "recovery_required", status: "failed" })
        .where(eq(sessions.id, undecided));
      expect(await createPostgresTaskCloses(db).applyTimeRules(50)).toEqual({
        dormant: 1,
        closed: 1,
        held: 0,
      });
      // The link closes after its session does (closeFinishedLinks, which
      // takes a closed session's alone): the pass itself touches neither.
      const links = rowsOf<{ session_id: string; closed: boolean }>(
        await db.execute(sql`
          SELECT session_id, closed_at IS NOT NULL AS closed
          FROM session_links WHERE session_id IN (${sessionId}::uuid, ${undecided}::uuid)`),
      );
      expect(
        Object.fromEntries(links.map((l) => [l.session_id, l.closed])),
      ).toEqual({ [sessionId]: false, [undecided]: false });
      expect((await taskOf(sessionId))?.admission).toBe("paused");
      expect((await taskOf(undecided))?.admission).toBe("closed");
      // Closed a day with no push request open: settled.
      await db
        .update(sessions)
        .set({ updatedAt: new Date(Date.now() - 30 * DAY) })
        .where(eq(sessions.id, undecided));
      expect(
        await createPostgresCheckpointStore(db).settleCollection(undecided),
      ).toBe(true);
      // Settled once closed a day: never while set aside, however long.
      await db
        .update(sessions)
        .set({ updatedAt: new Date(Date.now() - 30 * DAY) })
        .where(eq(sessions.id, sessionId));
      expect(
        await createPostgresCheckpointStore(db).settleCollection(sessionId),
      ).toBe(false);
    });
  });

  // 94S-2541: the session detail's task reads the close's own reckoning.
  describe("the session detail's task", () => {
    test("an open task shows its rules and limits as it was opened with them", async () => {
      const sessionId = await quietTask("1", 2, { count: 3, minutes: 10 });
      await db
        .update(sessions)
        .set({
          taskClosing: {
            eventRules: false,
            idleDays: 9,
            quietAfterLimitDays: 3,
          },
        })
        .where(eq(sessions.id, sessionId));
      expect(await readSessionTask(db, sessionId)).toEqual({
        closing: {
          event_rules: false,
          idle_days: 9,
          quiet_after_limit_days: 3,
        },
        limits: { ...TASK_LIMITS_DEFAULT },
        turns: 3,
        worked_ms: 30 * 60_000,
        limits_reached: false,
        last_activity_at: expect.any(String),
        estimated_close_at: expect.any(String),
        estimated_close_rule: "idle",
        dormant_since: null,
        closed_reason: null,
        closed_by: null,
        closed_at: null,
      });
    });

    test("past its limits the shorter of its two rules is the one it is due by", async () => {
      for (const [quietAfterLimitDays, idleDays, rule] of [
        [20, 14, "idle"],
        [14, 14, "idle"],
        [7, 14, "quiet_after_limit"],
      ] as const) {
        const sessionId = await quietTask(rule + quietAfterLimitDays, 2, {
          count: TASK_LIMITS_DEFAULT.turns,
        });
        await db
          .update(sessions)
          .set({
            taskClosing: { eventRules: true, idleDays, quietAfterLimitDays },
          })
          .where(eq(sessions.id, sessionId));
        expect(await readSessionTask(db, sessionId)).toMatchObject({
          limits_reached: true,
          estimated_close_rule: rule,
        });
      }
    });

    test("a person's close with no reason still says who closed it", async () => {
      const sessionId = await quietTask("1", 2);
      const [row] = await db
        .select({ ownerId: sessions.ownerId, revision: sessions.revision })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const closed = await closeAtomic(db, {
        principal: { ownerId: row?.ownerId ?? "" },
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        expectedRevision: row?.revision ?? 0,
        reason: null,
        now: new Date(),
        work: closeWithoutSurface,
      });
      expect(closed.outcome).toBe("accepted");
      expect(await readSessionTask(db, sessionId)).toMatchObject({
        closed_reason: null,
        closed_by: "requester",
      });
    });

    test("a session that is no task has none", async () => {
      const sessionId = await quietTask("1", 2, { task: false });
      expect(await readSessionTask(db, sessionId)).toBeNull();
    });

    test("GET /v1/sessions/{id}'s detail carries it, null on a session that is no task", async () => {
      const reader = createPostgresSessionReader(db);
      for (const task of [true, false]) {
        const sessionId = await quietTask(String(task), 2, { task });
        const [row] = await db
          .select({ ownerId: sessions.ownerId })
          .from(sessions)
          .where(eq(sessions.id, sessionId));
        const detail = await reader.getSession(row?.ownerId ?? "", sessionId);
        expect(detail?.task ?? null).toEqual(
          task ? await readSessionTask(db, sessionId) : null,
        );
        if (task) expect(detail?.task?.closing.idle_days).toBe(14);
      }
    });

    test("a turn whose clock went back counts no negative time", async () => {
      const sessionId = await quietTask("1", 2);
      await db
        .update(turns)
        .set({ endedAt: sql`started_at - interval '1 second'` })
        .where(eq(turns.sessionId, sessionId));
      expect((await readSessionTask(db, sessionId))?.worked_ms).toBe(0);
    });

    test("its time rules' close reads as abandoned by the idle rule, whatever a worker's stream wrote after", async () => {
      const sessionId = await quietTask("1", 15);
      // The one task the rules close: left to a recovery decision.
      await db
        .update(sessions)
        .set({ admissionState: "recovery_required", status: "failed" })
        .where(eq(sessions.id, sessionId));
      await timeRules();
      // A worker's status carries its own source sequence; it names no closer.
      await db.insert(events).values({
        sessionId,
        type: "status",
        payload: {
          phase: "stopped",
          admission_state: "closed",
          actor: { kind: "operator", by: "operator_cli" },
        },
        attemptId: "attempt-1",
        sourceSequence: 1,
      });
      expect(await readSessionTask(db, sessionId)).toMatchObject({
        estimated_close_at: null,
        closed_reason: "abandoned",
        closed_by: "idle_rule",
      });
    });
  });

  describe("a task left to a recovery decision no person made", () => {
    /** A quiet task whose one turn stopped `days` ago, its outcome unknown. */
    async function undecidedTask(
      name: string,
      days: number,
      options: Parameters<typeof quietTask>[2] = {},
    ) {
      const sessionId = await quietTask(name, days, options);
      await db
        .update(sessions)
        .set({ admissionState: "recovery_required", status: "failed" })
        .where(eq(sessions.id, sessionId));
      await db
        .update(turns)
        .set({ status: "outcome_unknown", outcomeUnknown: true })
        .where(eq(turns.sessionId, sessionId));
      return sessionId;
    }

    const turnOf = async (sessionId: string) =>
      (
        await db
          .select({ status: turns.status, endedAt: turns.endedAt })
          .from(turns)
          .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)))
      )[0];

    const systemOf = async (sessionId: string) =>
      (
        await db
          .select({ payload: events.payload })
          .from(events)
          .where(eq(events.sessionId, sessionId))
          .orderBy(events.id)
      )
        .map(({ payload }) => payload as Record<string, unknown>)
        .filter(
          (payload) =>
            payload.subtype === "recovery_decision" ||
            payload.subtype === "session_closed" ||
            payload.admission_state === "closed",
        )
        .map(({ subtype, decision, target_turn_id, actor }) => ({
          subtype,
          decision,
          target_turn_id,
          actor,
        }));

    const retainedUntilOf = async (sessionId: string) =>
      (
        await db
          .select({ until: sessions.workspaceRetainedUntil })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
      )[0]?.until ?? null;

    /** Kept 14 days from a close made between `from` and now. */
    const expectRetainedFrom = async (sessionId: string, from: number) => {
      const until = (await retainedUntilOf(sessionId))?.getTime() ?? 0;
      expect(until).toBeGreaterThanOrEqual(from - 1_000 + 14 * DAY);
      expect(until).toBeLessThanOrEqual(Date.now() + 1_000 + 14 * DAY);
    };

    test("14 days after its turn stopped, the system abandons it and closes it, the turn left unknown and its end kept", async () => {
      const sessionId = await undecidedTask("1", 14.01);
      const before = await turnOf(sessionId);
      const closedFrom = Date.now();
      expect(await timeRules()).toBe(1);
      await expectRetainedFrom(sessionId, closedFrom);
      const [owner] = await db
        .select({ ownerId: sessions.ownerId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(
        (
          await createPostgresSessionReader(db).getSession(
            owner?.ownerId ?? "",
            sessionId,
          )
        )?.workspace_retained_until,
      ).toBe((await retainedUntilOf(sessionId))?.toISOString() ?? "");
      expect(await taskOf(sessionId)).toEqual({
        admission: "closed",
        reason: "abandoned",
      });
      expect(await turnOf(sessionId)).toEqual({
        status: "outcome_unknown",
        endedAt: before?.endedAt ?? null,
      });
      const system = { kind: "system", by: "idle_rule" };
      expect(await systemOf(sessionId)).toEqual([
        {
          subtype: "recovery_decision",
          decision: "abandon",
          target_turn_id: "1",
          actor: system,
        },
        {
          subtype: undefined,
          decision: undefined,
          target_turn_id: undefined,
          actor: system,
        },
        {
          subtype: "session_closed",
          decision: undefined,
          target_turn_id: undefined,
          actor: undefined,
        },
      ]);
      expect(await timeRules()).toBe(0);
    });

    test("input queued behind the decision does not hold it open, and the close cancels it", async () => {
      const sessionId = await undecidedTask("1", 14.01);
      await db.insert(turns).values({
        sessionId,
        sequence: 2,
        message: "and then?",
        status: "queued",
        createdAt: new Date(Date.now() - 15 * DAY),
      });
      expect(await timeRules()).toBe(1);
      const [queued] = await db
        .select({ status: turns.status })
        .from(turns)
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
      expect(queued).toEqual({ status: "cancelled" });
    });

    /** A person's abandon of the unknown turn. */
    async function abandonByPerson(sessionId: string) {
      const [row] = await db
        .select({ ownerId: sessions.ownerId, revision: sessions.revision })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const decided = await decideRecoveryAtomic(db, {
        principal: { ownerId: row?.ownerId ?? "" },
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        decision: {
          decision: "abandon",
          expected_revision: row?.revision ?? 0,
          target_turn_id: "1",
          reason: "Not worth going on",
        },
        now: new Date(),
      });
      expect(decided.outcome).toBe("accepted");
      return row?.ownerId;
    }

    test("a person's decision within the 14 days wins: the system abandons nothing, nothing resumes, and the decision is the clock", async () => {
      const sessionId = await undecidedTask("1", 13);
      const before = await turnOf(sessionId);
      const worked = (await readSessionTask(db, sessionId))?.worked_ms;
      const decidedAt = Date.now();
      const ownerId = await abandonByPerson(sessionId);
      // The turn keeps the time it ended: the wait for the decision is no work.
      expect((await turnOf(sessionId))?.endedAt).toEqual(
        before?.endedAt ?? null,
      );
      const task = await readSessionTask(db, sessionId);
      expect(task?.worked_ms).toBe(worked ?? -1);
      expect(Date.parse(task?.last_activity_at ?? "")).toBeGreaterThanOrEqual(
        decidedAt - 1_000,
      );
      expect(await timeRules()).toBe(0);
      expect(await taskOf(sessionId)).toEqual({
        admission: "stopped",
        reason: null,
      });
      expect(
        (
          await db
            .select({ status: turns.status })
            .from(turns)
            .where(eq(turns.sessionId, sessionId))
        ).map(({ status }) => status),
      ).toEqual(["cancelled"]);
      expect((await systemOf(sessionId)).map(({ actor }) => actor)).toEqual([
        { owner_id: ownerId },
      ]);
      expect(await retainedUntilOf(sessionId)).toBeNull();
    });

    test("a reclaim claim from before does not hold the close; while it is pending, or once it removed the workspace, no keep is shown", async () => {
      const sessionId = await undecidedTask("1", 14.01);
      await db
        .update(sessions)
        .set({
          workspaceReclaimClaimedAt: new Date(),
          workspaceReclaimId: randomUUID(),
          workspaceReclaimWorkspaceId: "ap-ws-1",
        })
        .where(eq(sessions.id, sessionId));
      expect(await timeRules()).toBe(1);
      expect((await taskOf(sessionId))?.admission).toBe("closed");
      // The mark the Slack line reads is written all the same.
      const until = (await retainedUntilOf(sessionId))?.toISOString();
      expect(until).toBeDefined();
      const [row] = await db
        .select({ ownerId: sessions.ownerId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const shown = async () =>
        (
          await createPostgresSessionReader(db).getSession(
            row?.ownerId ?? "",
            sessionId,
          )
        )?.workspace_retained_until;
      expect(await shown()).toBeNull();

      const settle = (removed: boolean) =>
        db
          .update(sessions)
          .set({
            workspaceReclaimClaimedAt: null,
            workspaceReclaimId: null,
            workspaceReclaimWorkspaceId: null,
            workspaceReclaimedAt: removed ? new Date() : null,
          })
          .where(eq(sessions.id, sessionId));
      // Released (the volume was in use): it is kept, and says so.
      await settle(false);
      expect(await shown()).toBe(until ?? "");
      // Removed: nothing left to keep.
      await settle(true);
      expect(await shown()).toBeNull();
    });

    test("a person's recovery close keeps no workspace: it is reclaimed at once, as before", async () => {
      const sessionId = await undecidedTask("1", 13);
      const [row] = await db
        .select({ ownerId: sessions.ownerId, revision: sessions.revision })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      const decided = await decideRecoveryAtomic(db, {
        principal: { ownerId: row?.ownerId ?? "" },
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        decision: {
          decision: "close",
          expected_revision: row?.revision ?? 0,
          reason: "Done with it",
        },
        now: new Date(),
      });
      expect(decided.outcome).toBe("accepted");
      expect((await taskOf(sessionId))?.admission).toBe("closed");
      expect(await retainedUntilOf(sessionId)).toBeNull();
    });

    test("a person's abandon committed after the pass chose the task stands: the system records no abandon", async () => {
      const sessionId = await undecidedTask("1", 15);
      let decided = false;
      const sweep = createPostgresTaskCloses(
        afterCandidates(async (candidates) => {
          if (decided) return;
          expect(candidates.map(({ id }) => id)).toEqual([sessionId]);
          decided = true;
          await abandonByPerson(sessionId);
        }),
      );
      // The decision's time restarts the clock, so the stopped task is not due.
      expect(await timeRules(50, sweep)).toBe(0);
      expect(decided).toBe(true);
      expect(await taskOf(sessionId)).toEqual({
        admission: "stopped",
        reason: null,
      });
      expect((await turnOf(sessionId))?.status).toBe("cancelled");
      expect(
        (await systemOf(sessionId)).filter(
          ({ actor }) => (actor as { kind?: string }).kind === "system",
        ),
      ).toEqual([]);
    });

    test("one left after a restore failure, no turn unknown, is abandoned with no turn named", async () => {
      const sessionId = await quietTask("1", 14.01);
      await db
        .update(sessions)
        .set({ admissionState: "recovery_required", status: "failed" })
        .where(eq(sessions.id, sessionId));
      expect(await timeRules()).toBe(1);
      expect(await taskOf(sessionId)).toEqual({
        admission: "closed",
        reason: "abandoned",
      });
      expect((await systemOf(sessionId))[0]).toEqual({
        subtype: "recovery_decision",
        decision: "abandon",
        target_turn_id: null,
        actor: { kind: "system", by: "idle_rule" },
      });
    });

    test("one whose exit is not seen yet is left, as a person's abandon is", async () => {
      const sessionId = await undecidedTask("1", 15, { launched: true });
      expect(await timeRules()).toBe(0);
      expect((await taskOf(sessionId))?.admission).toBe("recovery_required");
    });

    test("a requester's close still leaves it to a recovery decision", async () => {
      const sessionId = await undecidedTask("1", 15);
      const [row] = await db
        .select({ ownerId: sessions.ownerId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(
        await createPostgresTaskCloses(db).close({
          principal: { ownerId: row?.ownerId ?? "" },
          sessionId,
          reason: "completed",
        }),
      ).toBe("refused");
      expect((await taskOf(sessionId))?.admission).toBe("recovery_required");
    });

    test("one that is no task stays left to a decision however long", async () => {
      const sessionId = await undecidedTask("1", 60);
      await db
        .update(sessions)
        .set({ taskClosing: null })
        .where(eq(sessions.id, sessionId));
      expect(await timeRules()).toBe(0);
      expect((await taskOf(sessionId))?.admission).toBe("recovery_required");
    });

    test("they count in a pass's limit", async () => {
      await undecidedTask("1", 15);
      await undecidedTask("2", 15);
      await quietTask("3", 15);
      const sweep = createPostgresTaskCloses(db);
      expect(await timeRules(2, sweep)).toBe(2);
      expect(await timeRules(2, sweep)).toBe(1);
    });
  });
});

test("a close of a session no longer there is not_found, not closed work", async () => {
  expect(
    await createPostgresTaskCloses(db).close({
      principal: { ownerId: randomUUID() },
      sessionId: randomUUID(),
      reason: "completed",
    }),
  ).toBe("not_found");
});
