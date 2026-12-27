import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import {
  SESSION_CLEANUPS_PER_RUN,
  type SessionCleanupApplied,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { eq, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { forgetUnansweredInputs } from "../conversations/conversation-turn-queue.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionLinks, sessions, slackOutbox, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { emergencyStopHolds } from "../surface/emergency-stop-hold.ts";
import { slackSessionCleanupNotices } from "../surface/session-cleanup-notice.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { slackSessionPurgeParticipation } from "../surface/session-purge-participation.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { fixtureUnansweredInput } from "../testing/unanswered-input.ts";
import { hideSessions } from "./admin-hidden.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { createPostgresSessionPurge } from "./cleanup-purge.ts";
import {
  createPostgresSessionCleanup,
  DEFER_INACTIVE_SESSION,
  DELETE_INACTIVE_SESSION,
  SESSION_DEFER_REASON_SQL,
} from "./cleanup-sweep.ts";

const SECOND = 1_000;
const HOUR = 3_600 * SECOND;
const DAY = 24 * HOUR;

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const cleanup = () =>
  createPostgresSessionCleanup(
    db,
    slackSessionCloseParticipation,
    slackSessionCleanupNotices,
  );

/** One run, as the first of its hour. */
async function run(
  periodDays: number,
  onFailure?: (error: unknown) => void,
): Promise<SessionCleanupApplied | null> {
  await db.execute(sql`
    UPDATE session_cleanup_sweep SET last_run_at = now() - interval '2 hours'`);
  return cleanup().apply(periodDays, onFailure);
}

/** Lets `ms` go by for every session: all they and their notices hold moves back. */
async function pass(ms: number) {
  const by = sql`make_interval(secs => ${ms / SECOND})`;
  await db.execute(sql`
    UPDATE sessions SET created_at = created_at - ${by},
      last_turn_at = last_turn_at - ${by}`);
  await db.execute(sql`
    UPDATE turns SET created_at = created_at - ${by},
      started_at = started_at - ${by}, ended_at = ended_at - ${by}`);
  await db.execute(sql`
    UPDATE session_cleanups SET last_used_at = last_used_at - ${by},
      notified_at = notified_at - ${by},
      notice_settled_at = notice_settled_at - ${by},
      delete_after = delete_after - ${by}, deleted_at = deleted_at - ${by},
      purge_after = purge_after - ${by}, restored_at = restored_at - ${by}`);
  await db.execute(sql`
    UPDATE session_cleanup_sweep
    SET after_created_at = after_created_at - ${by}`);
}

/** A person's use of the session now. */
const use = (sessionId: string) =>
  db.execute(sql`
    UPDATE sessions SET last_turn_at = now() WHERE id = ${sessionId}::uuid`);

/**
 * A session whose one turn completed `idleMs` ago and nothing since, in
 * `admissionState`: closed as most long unused are, or paused, open work a
 * close may end.
 */
async function idleSession(
  idleMs: number,
  admissionState: "closed" | "paused" | "active" = "closed",
): Promise<string> {
  const { sessionId } = await newPartitionedSession(
    db,
    `sweep-${randomUUID()}`,
  );
  const usedAt = new Date(Date.now() - idleMs);
  await db
    .update(sessions)
    .set({
      createdAt: new Date(usedAt.getTime() - DAY),
      lastTurnAt: usedAt,
      admissionState,
      ...(admissionState === "closed" ? { status: "stopped" as const } : {}),
    })
    .where(eq(sessions.id, sessionId));
  await db
    .update(turns)
    .set({
      status: "completed",
      createdAt: usedAt,
      startedAt: usedAt,
      endedAt: usedAt,
    })
    .where(eq(turns.sessionId, sessionId));
  return sessionId;
}

/**
 * Makes the session active with its turn delivered to an engine and no
 * checkpoint since: work only its workspace holds, which a close refuses.
 */
async function workUncovered(sessionId: string) {
  await db
    .update(sessions)
    .set({ admissionState: "active" })
    .where(eq(sessions.id, sessionId));
  await db.execute(sql`
    UPDATE turns SET delivery_started_at = started_at
    WHERE session_id = ${sessionId}::uuid`);
}

/** A question the session asked a person, open for a day more. */
const askedOfAPerson = (sessionId: string) =>
  db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id,
      attempt_id, kind, payload, input_hash, expires_at)
    SELECT ${`req-${randomUUID()}`}, t.session_id, t.id,
      ${randomUUID()}, 'question', '{}'::jsonb, ${randomUUID()},
      now() + interval '1 day'
    FROM turns t WHERE t.session_id = ${sessionId}::uuid`);

/** A launch for the session that still holds its slot. */
const launchHoldingItsSlot = (sessionId: string) =>
  db.execute(sql`
    INSERT INTO worker_launches (execution_id, generation, session_id,
      backend)
    VALUES (${`exec-${randomUUID()}`}, 1, ${sessionId}::uuid,
      'local-docker')`);

/** The session waits on a recovery decision. */
const awaitingRecovery = (sessionId: string) =>
  db.execute(sql`
    UPDATE sessions SET admission_state = 'recovery_required'
    WHERE id = ${sessionId}::uuid`);

const hiddenByAnAdmin = (sessionId: string) =>
  hideSessions(db, randomUUID(), [{ sessionId, relation: "own" }]);

/** The session is a task's: its time rules close it. */
const aTask = (sessionId: string) =>
  db
    .update(sessions)
    .set({ taskClosing: TASK_CLOSING_DEFAULT })
    .where(eq(sessions.id, sessionId));

/** A push request's receipts and repository are not the point here. */
async function withoutForeignKeys(write: SQL) {
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(write);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

/** A push request of the session waiting on a decision. */
const pushRequested = (sessionId: string) =>
  withoutForeignKeys(sql`
    INSERT INTO push_requests (id, owner_id, session_id, repository_id,
      checkpoint_revision, git_commit, target_branch, requested_by,
      request_receipt_id)
    VALUES (${randomUUID()}::uuid, ${randomUUID()}, ${sessionId}::uuid,
      'sample-app', 1, ${randomBytes(20).toString("hex")},
      ${`agent/${sessionId}`}, '{}'::jsonb, ${randomUUID()}::uuid)`);

/** The session's push requests are decided: rejected. */
const pushDecided = (sessionId: string) =>
  withoutForeignKeys(sql`
    UPDATE push_requests SET state = 'rejected', decided_at = now(),
      decided_by = '{}'::jsonb, decision_receipt_id = gen_random_uuid()
    WHERE session_id = ${sessionId}::uuid AND state = 'requested'`);

/** A checkpoint of the session naming two output files. */
async function withCheckpoint(sessionId: string) {
  await db.execute(sql`
    INSERT INTO checkpoints (session_id, revision, manifest_ref,
      manifest_sha256, committed_at)
    VALUES (${sessionId}::uuid, 1,
      ${`sessions/${sessionId}/checkpoints/1/manifest`},
      ${randomBytes(32).toString("hex")}, now() - interval '44 days')`);
  await db.execute(sql`
    INSERT INTO checkpoint_outputs (session_id, revision, object_key, bytes)
    VALUES (${sessionId}::uuid, 1, ${`sessions/${sessionId}/out/a.txt`}, 10),
      (${sessionId}::uuid, 1, ${`sessions/${sessionId}/out/b.txt`}, 20)`);
}

const checkpointsOf = async (sessionId: string) => {
  const [row] = rowsOf<{ checkpoints: number; outputs: number }>(
    await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM checkpoints
          WHERE session_id = ${sessionId}::uuid) AS checkpoints,
        (SELECT count(*)::int FROM checkpoint_outputs
          WHERE session_id = ${sessionId}::uuid) AS outputs`),
  );
  return row;
};

/** Sessions long closed with nothing but their row, made `count` at once. */
async function bareSessions(count: number, idleMs: number): Promise<void> {
  await db.execute(sql`
    INSERT INTO sessions (id, owner_id, repository_mode, status,
      admission_state, created_at)
    SELECT gen_random_uuid(), ${randomUUID()}, 'none', 'stopped', 'closed',
      now() - make_interval(secs => ${idleMs / SECOND}) - n * interval '1 second'
    FROM generate_series(1, ${count}::int) n`);
}

type CleanupRow = {
  state: string;
  notice_id: string;
  slack_notice: string;
  period_days: number;
  delete_after: Date | string | null;
  notice_settled_at: Date | string | null;
  deleted_at: Date | string | null;
  purge_after: Date | string | null;
};

async function rowOf(sessionId: string): Promise<CleanupRow | undefined> {
  const [row] = rowsOf<CleanupRow>(
    await db.execute(sql`
      SELECT state, notice_id, slack_notice, period_days, delete_after,
        notice_settled_at, deleted_at, purge_after
      FROM session_cleanups WHERE session_id = ${sessionId}::uuid`),
  );
  return row;
}

const linesOf = async (sessionId: string) =>
  rowsOf<{ dedupe_key: string; kind: string; text: string; status: string }>(
    await db.execute(sql`
      SELECT dedupe_key, kind, body ->> 'text' AS text, status
      FROM slack_outbox
      WHERE session_id = ${sessionId}::uuid
        AND dedupe_key LIKE 'session_cleanup_notice:%'
      ORDER BY seq`),
  );

/** The outbox ends the session's pending lines as `status`. */
const lineEnds = (sessionId: string, status: "sent" | "failed") =>
  db.execute(sql`
    UPDATE slack_outbox SET status = ${status}
    WHERE session_id = ${sessionId}::uuid AND status = 'pending'`);

const receiptsOf = async (sessionId: string) =>
  rowsOf<{ status: string; actor: unknown; result: Record<string, unknown> }>(
    await db.execute(sql`
      SELECT status, actor, result FROM receipts
      WHERE operation = ${DELETE_INACTIVE_SESSION}
        AND target_ref ->> 'session_id' = ${sessionId}`),
  );

const ms = (value: Date | string | null) =>
  value === null ? Number.NaN : new Date(value).getTime();

/**
 * Tells the session and, where it has a thread, has its line seen sent; its
 * notice days start.
 */
async function toldAndSent(sessionId: string, periodDays: number) {
  expect((await run(periodDays))?.notified).toBe(1);
  if ((await linesOf(sessionId)).length > 0) {
    await lineEnds(sessionId, "sent");
    await run(periodDays);
  }
  expect((await rowOf(sessionId))?.slack_notice).not.toBe("pending");
}

describe("telling a session long unused", () => {
  test("the notice goes at the period less seven days, not five seconds before: its row, and one line to its thread", async () => {
    const sessionId = await idleSession(23 * DAY - 5 * SECOND);
    await fixtureSessionThread(db, sessionId);

    expect(await run(30)).toMatchObject({ notified: 0, waiting: 0 });
    expect(await rowOf(sessionId)).toBeUndefined();

    await pass(10 * SECOND);
    expect(await run(30)).toMatchObject({ periodDays: 30, notified: 1 });
    expect(await rowOf(sessionId)).toMatchObject({
      state: "notified",
      slack_notice: "pending",
      period_days: 30,
      delete_after: null,
    });
    const lines = await linesOf(sessionId);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.kind).toBe("failure_notice");
    expect(lines[0]?.text).toContain("23");
    expect(lines[0]?.text).toContain("<!date^");

    // Told once: the next run tells it nothing more.
    expect(await run(30)).toMatchObject({ notified: 0 });
    expect(await linesOf(sessionId)).toHaveLength(1);
  });

  test("telling a session writes nothing to its row", async () => {
    const sessionId = await idleSession(40 * DAY, "paused");
    await fixtureSessionThread(db, sessionId);
    const read = async () =>
      rowsOf(
        await db.execute(sql`
          SELECT admission_state, status, revision, lease_epoch, updated_at,
            dormant_since, last_turn_at
          FROM sessions WHERE id = ${sessionId}::uuid`),
      );
    const before = await read();
    expect((await run(30))?.notified).toBe(1);
    expect(await read()).toEqual(before);
  });

  test("a session with no thread is told on the console's list alone, and its days run from then", async () => {
    const sessionId = await idleSession(40 * DAY);
    expect((await run(30))?.notified).toBe(1);
    const row = await rowOf(sessionId);
    expect(row).toMatchObject({ state: "notified", slack_notice: "no_thread" });
    expect(
      ms(row?.delete_after ?? null) - ms(row?.notice_settled_at ?? null),
    ).toBe(7 * DAY);
    expect(await linesOf(sessionId)).toEqual([]);
  });

  test("a session whose only thread was revoked has none to tell", async () => {
    const sessionId = await idleSession(40 * DAY);
    const { linkId } = await fixtureSessionThread(db, sessionId);
    await db.execute(sql`
      UPDATE session_links SET revoked_at = now() WHERE id = ${linkId}::uuid`);
    expect((await run(30))?.notified).toBe(1);
    expect((await rowOf(sessionId))?.slack_notice).toBe("no_thread");
    expect(await linesOf(sessionId)).toEqual([]);
  });

  test("a closed thread is told too: the line goes to the link closed last", async () => {
    const sessionId = await idleSession(40 * DAY);
    const { linkId } = await fixtureSessionThread(db, sessionId);
    await db.execute(sql`
      UPDATE session_links SET closed_at = now() - interval '39 days',
        closed_reason = 'completed'
      WHERE id = ${linkId}::uuid`);
    expect((await run(30))?.notified).toBe(1);
    expect(await linesOf(sessionId)).toHaveLength(1);
  });

  test("a session something keeps is neither told nor deleted, whatever keeps it", async () => {
    const keeps: [string, (sessionId: string) => Promise<unknown>][] = [
      ["a person's answer", askedOfAPerson],
      ["work running", launchHoldingItsSlot],
      ["a recovery decision", awaitingRecovery],
      ["an admin's hiding", hiddenByAnAdmin],
    ];
    for (const [what, keep] of keeps) {
      // Never told while kept.
      const untold = await idleSession(40 * DAY, "paused");
      await keep(untold);
      expect([what, await run(30)]).toEqual([
        what,
        expect.objectContaining({ notified: 0, waiting: 1 }),
      ]);
      expect(await rowOf(untold)).toBeUndefined();
      await db.execute(sql`
        UPDATE sessions SET last_turn_at = now() WHERE id = ${untold}::uuid`);

      // Told, its days out, then kept: not deleted.
      const told = await idleSession(40 * DAY, "paused");
      expect((await run(30))?.notified).toBe(1);
      await pass(7 * DAY + HOUR);
      await keep(told);
      expect([what, await run(30)]).toEqual([
        what,
        expect.objectContaining({ deleted: 0, waiting: 1 }),
      ]);
      expect((await rowOf(told))?.state).toBe("notified");
      await db.execute(sql`
        DELETE FROM session_cleanups WHERE session_id = ${told}::uuid`);
      // None of them comes due again while the next is told.
      await db.execute(sql`UPDATE sessions SET last_turn_at = now()`);
    }
  });

  test("a session whose workspace holds work no checkpoint covers is not told, and is counted held", async () => {
    const sessionId = await idleSession(40 * DAY, "active");
    await workUncovered(sessionId);
    expect(await run(30)).toMatchObject({ notified: 0, held: 1 });
    expect(await rowOf(sessionId)).toBeUndefined();
  });

  test("a run tells at most its number, and the next goes on from where it stopped", async () => {
    await bareSessions(SESSION_CLEANUPS_PER_RUN + 5, 40 * DAY);
    const told = async () =>
      Number(
        rowsOf<{ n: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS n FROM session_cleanups`),
        )[0]?.n,
      );
    expect((await run(30))?.notified).toBe(SESSION_CLEANUPS_PER_RUN);
    expect(await told()).toBe(SESSION_CLEANUPS_PER_RUN);
    expect((await run(30))?.notified).toBe(5);
    expect(await told()).toBe(SESSION_CLEANUPS_PER_RUN + 5);
    // All read: the next run starts over and finds none left to tell.
    expect((await run(30))?.notified).toBe(0);
  });
});

describe("one run an hour, on one replica", () => {
  test("two runs at once tell a session once: one takes the hour, one row, one line", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    await db.execute(sql`
      INSERT INTO session_cleanup_sweep (id, last_run_at)
      VALUES (true, now() - interval '2 hours')`);
    const runs = await Promise.all([cleanup().apply(30), cleanup().apply(30)]);
    expect(runs.filter((applied) => applied === null)).toHaveLength(1);
    expect(runs.find((applied) => applied !== null)?.notified).toBe(1);
    expect(await linesOf(sessionId)).toHaveLength(1);
  });

  test("a run within the hour of the last does nothing", async () => {
    await idleSession(40 * DAY);
    await db.execute(sql`
      INSERT INTO session_cleanup_sweep (id, last_run_at)
      VALUES (true, now() - interval '59 minutes')`);
    expect(await cleanup().apply(30)).toBeNull();
    await db.execute(sql`
      UPDATE session_cleanup_sweep SET last_run_at = now() - interval '61 minutes'`);
    expect((await cleanup().apply(30))?.notified).toBe(1);
  });

  test("with the setting off and nothing told or deleted, a run takes no hour and writes nothing", async () => {
    await idleSession(400 * DAY);
    expect(await cleanup().apply(0)).toBeNull();
    expect(
      rowsOf(await db.execute(sql`SELECT 1 FROM session_cleanup_sweep`)),
    ).toEqual([]);
    expect(
      rowsOf(await db.execute(sql`SELECT 1 FROM session_cleanups`)),
    ).toEqual([]);
  });

  test("a period that is neither 0 nor 30 to 3650 whole days is refused before any statement", async () => {
    for (const period of [1, 29, 3651, 30.5, -1, Number.NaN]) {
      await expect(cleanup().apply(period)).rejects.toThrow(RangeError);
    }
    expect(
      rowsOf(await db.execute(sql`SELECT 1 FROM session_cleanup_sweep`)),
    ).toEqual([]);
  });
});

describe("a notice's days", () => {
  test("seven days run from when the notice was seen sent, not from when it was queued", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    expect((await run(30))?.notified).toBe(1);

    // Three days in the outbox: no days run, and nothing is deleted.
    await pass(3 * DAY);
    await pass(7 * DAY);
    expect(await run(30)).toMatchObject({ deleted: 0 });
    expect(await rowOf(sessionId)).toMatchObject({
      state: "notified",
      slack_notice: "pending",
      delete_after: null,
    });

    await lineEnds(sessionId, "sent");
    await run(30);
    const settled = await rowOf(sessionId);
    expect(settled).toMatchObject({ state: "notified", slack_notice: "sent" });
    expect(
      ms(settled?.delete_after ?? null) -
        ms(settled?.notice_settled_at ?? null),
    ).toBe(7 * DAY);

    await pass(7 * DAY - HOUR);
    expect(await run(30)).toMatchObject({ deleted: 0 });
    expect((await rowOf(sessionId))?.state).toBe("notified");

    await pass(2 * HOUR);
    expect(await run(30)).toMatchObject({ deleted: 1 });
    expect((await rowOf(sessionId))?.state).toBe("deleted");
  });

  test("a line that could not go is settled as failed, and its days run from then", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    expect((await run(30))?.notified).toBe(1);
    await lineEnds(sessionId, "failed");
    await run(30);
    const row = await rowOf(sessionId);
    expect(row).toMatchObject({ state: "notified", slack_notice: "failed" });
    expect(
      ms(row?.delete_after ?? null) - ms(row?.notice_settled_at ?? null),
    ).toBe(7 * DAY);
  });

  describe("[보안] under an emergency stop of its thread", () => {
    const stopped = (on: boolean) =>
      db.execute(sql`
        UPDATE surface_bindings SET mode = ${on ? "off" : "on"},
          emergency_stopped_at = ${on ? sql`now()` : sql`NULL`},
          emergency_stop_reason = ${on ? "a drill" : null}`);

    test("it is told only once the stop is over, and its days run from then", async () => {
      const sessionId = await idleSession(40 * DAY);
      await fixtureSessionThread(db, sessionId);
      await stopped(true);
      expect(await run(30)).toMatchObject({ notified: 0, waiting: 1 });
      await pass(20 * DAY);
      expect(await run(30)).toMatchObject({ notified: 0, deleted: 0 });
      expect(await rowOf(sessionId)).toBeUndefined();
      expect(await linesOf(sessionId)).toEqual([]);

      await stopped(false);
      await toldAndSent(sessionId, 30);
      await pass(7 * DAY - HOUR);
      expect(await run(30)).toMatchObject({ deleted: 0 });
      await pass(2 * HOUR);
      expect(await run(30)).toMatchObject({ deleted: 1 });
    });

    test("a line it ended counts for nothing: the session is told anew after it", async () => {
      const sessionId = await idleSession(40 * DAY);
      await fixtureSessionThread(db, sessionId);
      expect((await run(30))?.notified).toBe(1);
      await stopped(true);
      await db.execute(sql`
        UPDATE slack_outbox SET status = 'failed',
          error_code = 'emergency_stopped'
        WHERE session_id = ${sessionId}::uuid`);
      expect(await run(30)).toMatchObject({ released: 1, notified: 0 });
      await pass(20 * DAY);
      expect(await run(30)).toMatchObject({ deleted: 0, notified: 0 });

      await stopped(false);
      await toldAndSent(sessionId, 30);
      expect(await linesOf(sessionId)).toMatchObject([
        { status: "failed" },
        { status: "sent" },
      ]);
      expect((await rowOf(sessionId))?.slack_notice).toBe("sent");
    });

    test("a notice whose days run already is not let go", async () => {
      const sessionId = await idleSession(40 * DAY);
      await fixtureSessionThread(db, sessionId);
      await toldAndSent(sessionId, 30);
      await db.execute(sql`
        UPDATE slack_outbox SET status = 'failed',
          error_code = 'emergency_stopped'
        WHERE session_id = ${sessionId}::uuid`);
      await pass(HOUR);
      expect(await run(30)).toMatchObject({ released: 0 });
      expect((await rowOf(sessionId))?.slack_notice).toBe("sent");
      // Nor what is kept of a session that was restored.
      await db.execute(sql`
        UPDATE session_cleanups SET state = 'restored', restored_at = now(),
          slack_notice = 'pending'
        WHERE session_id = ${sessionId}::uuid`);
      await pass(HOUR);
      expect(await run(30)).toMatchObject({ released: 0 });
      expect((await rowOf(sessionId))?.state).toBe("restored");
    });

    test("a session with no thread is told on the console's list as ever", async () => {
      const sessionId = await idleSession(40 * DAY);
      const [agent] = await db.select().from(schema.agents);
      const admin = await person(db, agent?.workspaceId ?? "", "admin");
      await db.update(schema.agents).set({
        status: "paused",
        emergencyStoppedAt: new Date(),
        emergencyStoppedBy: idOf(admin),
        emergencyStopReason: "a drill",
      });
      expect(await emergencyStopHolds(db, sessionId)).toBe(true);
      expect((await run(30))?.notified).toBe(1);
      expect((await rowOf(sessionId))?.slack_notice).toBe("no_thread");
    });
  });

  test("a notice's days, once set, are not set again", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    await toldAndSent(sessionId, 30);
    const first = await rowOf(sessionId);
    await pass(DAY);
    await run(30);
    const later = await rowOf(sessionId);
    expect(ms(later?.delete_after ?? null)).toBe(
      ms(first?.delete_after ?? null) - DAY,
    );
  });

  test("a session spoken to after its notice is let go, and told anew with a new line when it comes due again", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    await toldAndSent(sessionId, 30);
    const first = await rowOf(sessionId);

    await use(sessionId);
    expect(await run(30)).toMatchObject({ released: 1, notified: 0 });
    expect(await rowOf(sessionId)).toBeUndefined();

    await pass(23 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ notified: 1 });
    const second = await rowOf(sessionId);
    expect(second?.notice_id).not.toBe(first?.notice_id);
    expect(second?.slack_notice).toBe("pending");
    const lines = await linesOf(sessionId);
    expect(lines).toHaveLength(2);
    expect(new Set(lines.map((line) => line.dedupe_key)).size).toBe(2);
  });

  test("a session spoken to after its notice is not deleted when its days are out: it is let go", async () => {
    const sessionId = await idleSession(40 * DAY);
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    await use(sessionId);
    expect(await run(30)).toMatchObject({ deleted: 0, released: 1 });
    expect(await rowOf(sessionId)).toBeUndefined();
    expect(await receiptsOf(sessionId)).toEqual([]);
  });

  test("the notice line does not start the clock again: a session told stays told", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    await toldAndSent(sessionId, 30);
    expect(await run(30)).toMatchObject({ released: 0 });
    expect((await rowOf(sessionId))?.state).toBe("notified");
  });

  test("with the setting off nothing is told or deleted, and those told are let go", async () => {
    const told = await idleSession(40 * DAY);
    await toldAndSent(told, 30);
    await pass(7 * DAY + HOUR);
    const untold = await idleSession(400 * DAY);

    expect(await run(0)).toMatchObject({
      periodDays: 0,
      notified: 0,
      deleted: 0,
      released: 1,
    });
    expect(await rowOf(told)).toBeUndefined();
    expect(await rowOf(untold)).toBeUndefined();
    expect(await receiptsOf(told)).toEqual([]);
  });

  test("a longer period lets go the notices no longer due, and deletes none within it", async () => {
    const sessionId = await idleSession(40 * DAY);
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    // Unused 47 days and its notice days out, but the period is now 90.
    expect(await run(90)).toMatchObject({ deleted: 0, released: 1 });
    expect(await rowOf(sessionId)).toBeUndefined();
  });

  test("a shorter period never brings a notice's days forward", async () => {
    const sessionId = await idleSession(100 * DAY);
    await toldAndSent(sessionId, 90);
    const before = await rowOf(sessionId);
    await pass(DAY);
    expect(await run(30)).toMatchObject({ deleted: 0, released: 0 });
    const after = await rowOf(sessionId);
    expect(after?.state).toBe("notified");
    expect(ms(after?.delete_after ?? null)).toBe(
      ms(before?.delete_after ?? null) - DAY,
    );
  });
});

describe("deleting a session told", () => {
  test("a session deleted is hidden and nothing of it is closed", async () => {
    const sessionId = await idleSession(40 * DAY, "paused");
    const { linkId } = await fixtureSessionThread(db, sessionId);
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    const read = async () =>
      rowsOf(
        await db.execute(sql`
          SELECT s.admission_state, s.status, s.revision, s.lease_epoch,
            s.updated_at, s.dormant_since, s.task_closed_reason,
            (SELECT l.closed_at FROM session_links l
              WHERE l.id = ${linkId}::uuid) AS link_closed_at
          FROM sessions s WHERE s.id = ${sessionId}::uuid`),
      );
    const before = await read();

    expect(await run(30)).toMatchObject({ deleted: 1, closed: 0 });
    const row = await rowOf(sessionId);
    expect(row?.state).toBe("deleted");
    expect(ms(row?.purge_after ?? null) - ms(row?.deleted_at ?? null)).toBe(
      7 * DAY,
    );
    expect(await read()).toEqual(before);
    expect(before[0]).toMatchObject({
      admission_state: "paused",
      link_closed_at: null,
    });
  });

  test("its receipt names the system, the period and the times, and nothing a person wrote", async () => {
    const sessionId = await idleSession(40 * DAY);
    await db
      .update(sessions)
      .set({ title: "a title a person gave" })
      .where(eq(sessions.id, sessionId));
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deleted: 1 });

    const receipts = await receiptsOf(sessionId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ status: "succeeded", actor: null });
    expect(Object.keys(receipts[0]?.result ?? {}).sort()).toEqual([
      "admission_state",
      "by",
      "deleted_at",
      "last_used_at",
      "notified_at",
      "period_days",
      "purge_after",
      "slack_notice",
    ]);
    expect(receipts[0]?.result).toMatchObject({
      by: "inactive_cleanup",
      period_days: 30,
      slack_notice: "no_thread",
      admission_state: "closed",
    });
    expect(JSON.stringify(receipts[0])).not.toContain("a title");

    // Deleted once: a later run writes no second receipt.
    await run(30);
    expect(await receiptsOf(sessionId)).toHaveLength(1);
  });

  test("no session is deleted without its receipt in the same transaction", async () => {
    const sessionId = await idleSession(40 * DAY);
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    await client.exec(`
      CREATE FUNCTION refuse_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'no receipt'; END $$;
      CREATE TRIGGER refuse_receipt BEFORE INSERT ON receipts
        FOR EACH ROW WHEN (NEW.operation = '${DELETE_INACTIVE_SESSION}')
        EXECUTE FUNCTION refuse_receipt();`);
    const failures: unknown[] = [];
    expect(await run(30, (error) => failures.push(error))).toMatchObject({
      deleted: 0,
      failed: 1,
    });
    expect(failures).toHaveLength(1);
    expect((await rowOf(sessionId))?.state).toBe("notified");

    await client.exec("DROP TRIGGER refuse_receipt ON receipts");
    expect(await run(30)).toMatchObject({ deleted: 1, failed: 0 });
    expect(await receiptsOf(sessionId)).toHaveLength(1);
  });

  test("a session never told is never deleted, however long unused", async () => {
    const sessionId = await idleSession(400 * DAY);
    const applied = await run(30);
    expect(applied).toMatchObject({ notified: 1, deleted: 0 });
    expect((await rowOf(sessionId))?.state).toBe("notified");
  });

  test("a session told whose workspace holds work no checkpoint covers is not deleted, and is counted held", async () => {
    const sessionId = await idleSession(40 * DAY, "paused");
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    await workUncovered(sessionId);
    expect(await run(30)).toMatchObject({ deleted: 0, held: 1 });
    expect((await rowOf(sessionId))?.state).toBe("notified");
  });
});

describe("closing a deleted session as its restore days run out", () => {
  async function deleted(admissionState: "closed" | "paused") {
    const sessionId = await idleSession(40 * DAY, admissionState);
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deleted: 1 });
    return sessionId;
  }
  const admissionOf = async (sessionId: string) =>
    rowsOf<{ admission_state: string }>(
      await db.execute(sql`
        SELECT admission_state FROM sessions WHERE id = ${sessionId}::uuid`),
    )[0]?.admission_state;

  test("an open session deleted is closed when its restore days ran out, not before", async () => {
    const sessionId = await deleted("paused");

    await pass(7 * DAY - HOUR);
    expect(await run(30)).toMatchObject({ closed: 0 });
    expect(await admissionOf(sessionId)).toBe("paused");

    await pass(2 * HOUR);
    expect(await run(30)).toMatchObject({ closed: 1 });
    expect(await admissionOf(sessionId)).toBe("closed");
    // Still deleted: its purge takes it from here, and a task gets no reason.
    expect((await rowOf(sessionId))?.state).toBe("deleted");
    const [closed] = rowsOf<{ by: string; kind: string; reason: unknown }>(
      await db.execute(sql`
        SELECT e.payload -> 'actor' ->> 'by' AS by,
          e.payload -> 'actor' ->> 'kind' AS kind,
          (SELECT s.task_closed_reason FROM sessions s
            WHERE s.id = e.session_id) AS reason
        FROM events e
        WHERE e.session_id = ${sessionId}::uuid AND e.type = 'status'
          AND e.payload ->> 'admission_state' = 'closed'`),
    );
    expect(closed).toEqual({
      by: "inactive_cleanup",
      kind: "system",
      reason: null,
    });

    // Closed already: nothing more to close.
    expect(await run(30)).toMatchObject({ closed: 0 });
  });

  test("the setting turned off does not stop it: a deleted session goes on to its close", async () => {
    const sessionId = await deleted("paused");
    await pass(7 * DAY + HOUR);
    expect(await run(0)).toMatchObject({ periodDays: 0, closed: 1 });
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("a deleted session already closed is left as it is", async () => {
    const sessionId = await deleted("closed");
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ closed: 0, held: 0, waiting: 0 });
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("a session restored before its days ran out is not closed", async () => {
    const sessionId = await deleted("paused");
    await pass(7 * DAY + HOUR);
    await db.execute(sql`
      UPDATE session_cleanups SET state = 'restored', restored_at = now()
      WHERE session_id = ${sessionId}::uuid`);
    expect(await run(30)).toMatchObject({ closed: 0 });
    expect(await admissionOf(sessionId)).toBe("paused");
  });

  test("a deleted session a close would lose work of is left open, and counted held", async () => {
    const sessionId = await deleted("paused");
    await pass(7 * DAY + HOUR);
    await workUncovered(sessionId);
    expect(await run(30)).toMatchObject({ closed: 0, held: 1 });
    expect(await admissionOf(sessionId)).toBe("active");
  });

  /**
   * A deleted session whose restore days ran out and that `keep` then holds:
   * the run closes nothing, counts it as `counted`, and leaves it as it was.
   */
  async function keptPastItsDays(
    keep: (sessionId: string) => Promise<unknown>,
    counted: "waiting" | "held",
  ): Promise<string> {
    const sessionId = await deleted("paused");
    await pass(7 * DAY + HOUR);
    await keep(sessionId);
    const kept = await admissionOf(sessionId);

    expect(await run(30)).toMatchObject({
      closed: 0,
      waiting: counted === "waiting" ? 1 : 0,
      held: counted === "held" ? 1 : 0,
    });
    expect(await admissionOf(sessionId)).toBe(kept);
    expect((await rowOf(sessionId))?.state).toBe("deleted");
    return sessionId;
  }

  test("a deleted session waiting on a person's answer is not closed when its restore days ran out", async () => {
    await keptPastItsDays(askedOfAPerson, "waiting");
  });

  test("a deleted session kept past its restore days by a person's answer is closed by the next run once the answer comes", async () => {
    const sessionId = await keptPastItsDays(askedOfAPerson, "waiting");
    await db.execute(sql`
      UPDATE pending_requests SET resolved_at = now()
      WHERE session_id = ${sessionId}::uuid`);
    expect(await run(30)).toMatchObject({ closed: 1, waiting: 0 });
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("a deleted session kept by an input never answered is closed once that input's seven days end and its pass lets it go, not before", async () => {
    const sessionId = await keptPastItsDays(
      (sessionId) =>
        fixtureUnansweredInput(db, sessionId, new Date(Date.now() + DAY)),
      "waiting",
    );
    // Its days not over: the pass keeps the mark, and the run still waits.
    expect(await forgetUnansweredInputs(db, new Date(), 10)).toBe(0);
    expect(await run(30)).toMatchObject({ closed: 0, waiting: 1 });

    expect(
      await forgetUnansweredInputs(db, new Date(Date.now() + DAY + HOUR), 10),
    ).toBe(1);
    expect(await run(30)).toMatchObject({ closed: 1, waiting: 0 });
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("a deleted session with work running is not closed when its restore days ran out", async () => {
    await keptPastItsDays(launchHoldingItsSlot, "waiting");
  });

  test("a deleted session an admin hid too is neither closed nor put back, however many of its days run out", async () => {
    const sessionId = await keptPastItsDays(async (sessionId) => {
      await pushRequested(sessionId);
      await hiddenByAnAdmin(sessionId);
    }, "waiting");
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ closed: 0, waiting: 1 });
    expect((await rowOf(sessionId))?.state).toBe("deleted");
  });

  test("a deleted session whose thread keeps an input never answered is not closed when its restore days ran out", async () => {
    await keptPastItsDays(
      (sessionId) =>
        fixtureUnansweredInput(db, sessionId, new Date(Date.now() + DAY)),
      "waiting",
    );
  });

  // The close refuses it before what keeps it is read, so it is held. Its
  // time rules close it; one not a task is put back instead (below).
  test("a deleted task waiting on a recovery decision is neither put back nor closed, and is counted held", async () => {
    await keptPastItsDays(async (sessionId) => {
      await aTask(sessionId);
      await awaitingRecovery(sessionId);
    }, "held");
  });
});

describe("a database restored from a backup, whose notices and restore days ran out in the meantime", () => {
  /** A session told, or hidden too, whose days then ran out with no run. */
  async function backedUp(state: "notified" | "deleted") {
    const sessionId = await idleSession(40 * DAY, "paused");
    await toldAndSent(sessionId, 30);
    if (state === "deleted") {
      await pass(7 * DAY + HOUR);
      expect(await run(30)).toMatchObject({ deleted: 1 });
    }
    await pass(7 * DAY + HOUR);
    return sessionId;
  }
  const lastRun = (ago: string) =>
    db.execute(sql`
      UPDATE session_cleanup_sweep SET last_run_at = now() - ${ago}::interval`);
  const purgeable = async () =>
    (
      await createPostgresSessionPurge(
        db,
        "disabled",
        slackSessionCloseParticipation,
        slackSessionPurgeParticipation,
      ).claim()
    ).claimed.length;

  test.each(["notified", "deleted"] as const)(
    "a session it has as %s is told anew, with a whole notice before it, when the cleanup last ran more than a day ago",
    async (state) => {
      const sessionId = await backedUp(state);
      const before = await rowOf(sessionId);
      await lastRun("25 hours");
      expect(await cleanup().apply(30)).toMatchObject({
        notified: 1,
        deleted: 0,
        closed: 0,
      });
      const row = await rowOf(sessionId);
      expect(row).toMatchObject({
        state: "notified",
        deleted_at: null,
        purge_after: null,
      });
      expect(row?.notice_id).not.toBe(before?.notice_id);
      expect(ms(row?.delete_after ?? null)).toBeGreaterThan(
        Date.now() + 7 * DAY - HOUR,
      );
    },
  );

  test("the purge leaves a hidden session to that run, and takes it as before within the day", async () => {
    const sessionId = await backedUp("deleted");
    await db.execute(sql`
      UPDATE sessions SET admission_state = 'closed', status = 'stopped'
      WHERE id = ${sessionId}::uuid`);
    await lastRun("25 hours");
    expect(await purgeable()).toBe(0);
    await lastRun("23 hours");
    expect(await purgeable()).toBe(1);
  });

  test("with the setting off a hidden session is shown again, and one hidden within the day stays hidden", async () => {
    const sessionId = await backedUp("deleted");
    await lastRun("23 hours");
    await cleanup().apply(0);
    expect((await rowOf(sessionId))?.state).toBe("deleted");
    await lastRun("25 hours");
    await cleanup().apply(0);
    expect(await rowOf(sessionId)).toBeUndefined();
  });

  test("a purge begun goes on, and a session a person brought back keeps its new period", async () => {
    const purging = await backedUp("deleted");
    const kept = await backedUp("deleted");
    await db.execute(sql`
      UPDATE session_cleanups SET state = 'purging', purge_claimed_at = now()
      WHERE session_id = ${purging}::uuid`);
    await db.execute(sql`
      UPDATE session_cleanups SET state = 'restored', restored_at = now()
      WHERE session_id = ${kept}::uuid`);
    await lastRun("25 hours");
    expect(await cleanup().apply(30)).toMatchObject({ notified: 0 });
    expect((await rowOf(purging))?.state).toBe("purging");
    expect((await rowOf(kept))?.state).toBe("restored");
  });
});

describe("putting back a deleted session with a decision still open", () => {
  /**
   * A session deleted, in `admissionState`, its restore days out an hour
   * ago, and then left with a decision open by `open`.
   */
  async function deletedWith(
    admissionState: "closed" | "paused",
    open: (sessionId: string) => Promise<unknown>,
    options: { thread?: boolean } = {},
  ) {
    const sessionId = await idleSession(40 * DAY, admissionState);
    if (options.thread) await fixtureSessionThread(db, sessionId);
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deleted: 1 });
    await pass(7 * DAY + HOUR);
    await open(sessionId);
    return sessionId;
  }

  const sessionRow = async (sessionId: string) =>
    rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT admission_state, status, revision, updated_at, dormant_since,
          task_closed_reason
        FROM sessions WHERE id = ${sessionId}::uuid`),
    )[0];

  const hidden = async (sessionId: string) =>
    rowsOf<{ hidden: boolean }>(
      await db.execute(
        sql`SELECT ${sessionCleanedUp(sql`${sessionId}::uuid`)} AS hidden`,
      ),
    )[0]?.hidden;

  const deferredRowOf = async (sessionId: string) =>
    rowsOf<{
      state: string;
      deferred_reason: string | null;
      deferred_at: Date | string | null;
      restored_at: Date | string | null;
      restored_by_user_id: string | null;
    }>(
      await db.execute(sql`
        SELECT state, deferred_reason, deferred_at, restored_at,
          restored_by_user_id
        FROM session_cleanups WHERE session_id = ${sessionId}::uuid`),
    )[0];

  const deferLinesOf = async (sessionId: string) =>
    (await linesOf(sessionId)).filter((line) =>
      line.dedupe_key.endsWith(":deferred"),
    );

  const deferReceiptsOf = async (sessionId: string) =>
    rowsOf<{ status: string; actor: unknown; result: Record<string, unknown> }>(
      await db.execute(sql`
        SELECT status, actor, result FROM receipts
        WHERE operation = ${DEFER_INACTIVE_SESSION}
          AND target_ref ->> 'session_id' = ${sessionId}`),
    );

  test("an open session with a push request undecided as its restore days ran out is put back, not closed: shown again and open as it was, to go on", async () => {
    const sessionId = await deletedWith("paused", pushRequested);
    const before = await sessionRow(sessionId);

    expect(await run(30)).toMatchObject({ deferred: 1, closed: 0, held: 0 });
    expect(await sessionRow(sessionId)).toEqual(before);
    expect(before?.admission_state).toBe("paused");
    expect(await hidden(sessionId)).toBe(false);
    expect(await deferredRowOf(sessionId)).toMatchObject({
      state: "restored",
      deferred_reason: "push_request_undecided",
      restored_by_user_id: null,
    });
    const row = await deferredRowOf(sessionId);
    expect(ms(row?.restored_at ?? null)).toBe(ms(row?.deferred_at ?? null));

    // Put back, it is a session like any other: used, nothing closes it.
    await use(sessionId);
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deferred: 0, closed: 0 });
    expect(await sessionRow(sessionId)).toMatchObject({
      admission_state: "paused",
    });
  });

  test("a closed session with a push request undecided is put back closed", async () => {
    const sessionId = await deletedWith("closed", pushRequested);
    const before = await sessionRow(sessionId);

    expect(await run(30)).toMatchObject({ deferred: 1, closed: 0 });
    expect(await sessionRow(sessionId)).toEqual(before);
    expect(before?.admission_state).toBe("closed");
    expect(await hidden(sessionId)).toBe(false);
    expect((await deferredRowOf(sessionId))?.deferred_reason).toBe(
      "push_request_undecided",
    );
  });

  test("a session not a task waiting on a recovery decision is put back still waiting on it", async () => {
    const sessionId = await deletedWith("paused", awaitingRecovery);
    const before = await sessionRow(sessionId);

    expect(await run(30)).toMatchObject({ deferred: 1, held: 0, closed: 0 });
    expect(await sessionRow(sessionId)).toEqual(before);
    expect(before?.admission_state).toBe("recovery_required");
    expect(await hidden(sessionId)).toBe(false);
    expect((await deferredRowOf(sessionId))?.deferred_reason).toBe(
      "recovery_required",
    );
    expect((await deferReceiptsOf(sessionId))[0]?.result).toMatchObject({
      reason: "recovery_required",
    });
  });

  test("put back only once its restore days are over: not six days and 23 hours after its delete, but seven days and an hour", async () => {
    const sessionId = await idleSession(40 * DAY, "paused");
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deleted: 1 });
    await pushRequested(sessionId);

    await pass(6 * DAY + 23 * HOUR);
    expect(await run(30)).toMatchObject({ deferred: 0 });
    expect((await deferredRowOf(sessionId))?.state).toBe("deleted");

    await pass(2 * HOUR);
    expect(await run(30)).toMatchObject({ deferred: 1 });
    expect((await deferredRowOf(sessionId))?.state).toBe("restored");
  });

  test("the defer reason as text, which a restore reads, picks the sessions the run puts back, and binds nothing", async () => {
    expect(SESSION_DEFER_REASON_SQL).not.toContain("$");
    const ids = {
      pushRequest: await idleSession(40 * DAY, "paused"),
      recovery: await idleSession(40 * DAY, "paused"),
      taskRecovery: await idleSession(40 * DAY, "paused"),
      nothing: await idleSession(40 * DAY, "paused"),
    };
    expect((await run(30))?.notified).toBe(4);
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deleted: 4 });
    await pass(7 * DAY + HOUR);
    await pushRequested(ids.pushRequest);
    await awaitingRecovery(ids.recovery);
    await aTask(ids.taskRecovery);
    await awaitingRecovery(ids.taskRecovery);

    const idsWhere = async (where: SQL) =>
      rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT c.session_id AS id FROM session_cleanups c
          JOIN ${sessions} s ON s.id = c.session_id
          WHERE ${where} ORDER BY 1`),
      ).map((row) => row.id);
    const chosen = await idsWhere(
      sql`c.state = 'deleted' AND c.purge_after <= now()
        AND (${sql.raw(SESSION_DEFER_REASON_SQL)}) IS NOT NULL`,
    );
    expect(await run(30)).toMatchObject({ deferred: 2 });
    expect(await idsWhere(sql`c.deferred_at IS NOT NULL`)).toEqual(chosen);
    expect(chosen).toEqual([ids.pushRequest, ids.recovery].sort());
  });

  test("a session put back keeps its checkpoints and their output files", async () => {
    const sessionId = await deletedWith("paused", async (id) => {
      await withCheckpoint(id);
      await pushRequested(id);
    });
    const before = await checkpointsOf(sessionId);
    expect(before).toEqual({ checkpoints: 1, outputs: 2 });

    expect(await run(30)).toMatchObject({ deferred: 1 });
    expect(await checkpointsOf(sessionId)).toEqual(before);
  });

  test("a session put back gets one line in its thread and one receipt, however many runs", async () => {
    const sessionId = await deletedWith("paused", pushRequested, {
      thread: true,
    });

    expect(await run(30)).toMatchObject({ deferred: 1 });
    expect(await run(30)).toMatchObject({ deferred: 0 });

    const lines = await deferLinesOf(sessionId);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.kind).toBe("failure_notice");
    expect(lines[0]?.text).toBe(
      SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].cleanupDeferredSession,
    );
    const receipts = await deferReceiptsOf(sessionId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.status).toBe("succeeded");
    expect(receipts[0]?.actor).toBeNull();
    // Ids, times and the reason: nothing a person wrote.
    expect(Object.keys(receipts[0]?.result ?? {}).sort()).toEqual([
      "admission_state",
      "by",
      "deferred_at",
      "deleted_at",
      "reason",
      "thread_told",
    ]);
    expect(receipts[0]?.result).toMatchObject({
      by: "inactive_cleanup",
      reason: "push_request_undecided",
      admission_state: "paused",
      thread_told: true,
    });
  });

  test("a session put back with no thread is put back all the same, with its receipt and no line", async () => {
    const sessionId = await deletedWith("paused", pushRequested);
    expect(await run(30)).toMatchObject({ deferred: 1 });
    expect(await deferLinesOf(sessionId)).toEqual([]);
    expect((await deferReceiptsOf(sessionId))[0]?.result).toMatchObject({
      thread_told: false,
    });
  });

  test("a session put back is not told again before a whole period from then, and its put-off marks go when it is", async () => {
    const sessionId = await deletedWith("paused", pushRequested);
    expect(await run(30)).toMatchObject({ deferred: 1 });
    await pushDecided(sessionId);

    await pass(23 * DAY - HOUR);
    expect(await run(30)).toMatchObject({ notified: 0 });
    expect((await deferredRowOf(sessionId))?.state).toBe("restored");

    await pass(2 * HOUR);
    expect(await run(30)).toMatchObject({ notified: 1 });
    expect(await deferredRowOf(sessionId)).toMatchObject({
      state: "notified",
      deferred_reason: null,
      deferred_at: null,
    });
  });

  test("once its decision is made, the next period hides it as any other", async () => {
    const sessionId = await deletedWith("paused", pushRequested);
    expect(await run(30)).toMatchObject({ deferred: 1 });
    await pushDecided(sessionId);

    await pass(23 * DAY + HOUR);
    await toldAndSent(sessionId, 30);
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deleted: 1 });
    expect(await hidden(sessionId)).toBe(true);

    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ deferred: 0, closed: 1 });
    expect((await sessionRow(sessionId))?.admission_state).toBe("closed");
  });

  test("what ends by itself is waited on, not put back: a person's open question", async () => {
    const sessionId = await deletedWith("paused", askedOfAPerson);
    expect(await run(30)).toMatchObject({ deferred: 0, waiting: 1 });
    expect((await deferredRowOf(sessionId))?.state).toBe("deleted");
  });
});

describe("a thread muted, or told of no turns", () => {
  // The fixture's thread: it hears of every turn.
  const HEARS = { muted: false, reportMode: null, visibility: "full" } as const;
  const SILENCED = [
    { muted: true },
    { reportMode: "none" },
    // A summary link the start pass has not moved yet.
    { visibility: "summary" },
  ] as const;

  type Line = typeof slackOutbox.$inferSelect;

  /** A session told in its thread: its link and its line as queued. */
  async function told(): Promise<{ linkId: string; line: Line }> {
    const sessionId = await idleSession(23 * DAY);
    const { linkId } = await fixtureSessionThread(db, sessionId);
    expect(await run(30)).toMatchObject({ notified: 1 });
    const [line] = await db
      .select()
      .from(slackOutbox)
      .where(eq(slackOutbox.sessionId, sessionId));
    if (!line) throw new Error("no line");
    return { linkId, line };
  }

  /** Another row to the line's thread, as a turn's report is queued. */
  async function queued(
    line: Line,
    kind: "reply" | "failure_notice",
    key: string,
  ): Promise<string> {
    const id = randomUUID();
    await db.insert(slackOutbox).values({
      id,
      workspaceId: line.workspaceId,
      agentId: line.agentId,
      slackAppId: line.slackAppId,
      installationId: line.installationId,
      kind,
      channelId: line.channelId,
      threadTs: line.threadTs,
      sessionId: line.sessionId,
      sessionLinkId: line.sessionLinkId,
      body: { text: "said" },
      dedupeKey: `${key}:${randomUUID()}`,
    });
    return id;
  }

  const setLink = (
    linkId: string,
    to: Partial<typeof sessionLinks.$inferInsert>,
  ) => db.update(sessionLinks).set(to).where(eq(sessionLinks.id, linkId));

  const claimed = async () =>
    (
      await createPostgresSlackOutboxStore(db).claim({
        limit: 10,
        leaseMs: 60_000,
      })
    ).map((row) => row.id);

  const endOf = async (id: string) => {
    const [row] = await db
      .select({ status: slackOutbox.status, code: slackOutbox.errorCode })
      .from(slackOutbox)
      .where(eq(slackOutbox.id, id));
    return row;
  };

  test("the cleanup line goes to a thread muted or told of no turns", async () => {
    const { linkId, line } = await told();
    // The line as told, then one of each notice after it.
    let id = line.id;
    for (const silenced of SILENCED) {
      await setLink(linkId, { ...HEARS, ...silenced });

      await createPostgresSlackOutboxStore(db).closeUnaddressed();
      expect(await endOf(id)).toEqual({ status: "pending", code: null });
      expect(await claimed()).toEqual([id]);
      id = await queued(line, "failure_notice", "session_cleanup_notice");
    }
  });

  /**
   * Lines that are not the cleanup's, to the line's thread: a turn's reply
   * and its failure notice, and three that only look like the cleanup's.
   */
  const otherLines = async (line: Line) => [
    await queued(line, "reply", "reply"),
    await queued(line, "failure_notice", "failure"),
    // Its key, on a line of another kind.
    await queued(line, "reply", "session_cleanup_notice"),
    // Its key's start, further in.
    await queued(line, "failure_notice", "failure:session_cleanup_notice"),
    // Its key's start but for the underscores.
    await queued(line, "failure_notice", "session-cleanup-notice"),
  ];

  test("no other line goes there, but a turn's failure to a muted thread: the rest are closed as not addressed", async () => {
    const { linkId, line } = await told();
    // A thread that hears of its turns takes them all.
    const taken = await otherLines(line);
    expect(await claimed()).toEqual([line.id, ...taken]);

    for (const silenced of SILENCED) {
      await setLink(linkId, { ...HEARS, ...silenced });
      const others = await otherLines(line);

      // The two rows keyed 'failure:' are how its work failed.
      const kept = others.filter(
        (_, at) => "muted" in silenced && (at === 1 || at === 3),
      );
      expect(await claimed()).toEqual(kept);
      await createPostgresSlackOutboxStore(db).closeUnaddressed();
      for (const id of others.filter((id) => !kept.includes(id))) {
        expect(await endOf(id)).toEqual({
          status: "failed",
          code: "not_addressed",
        });
      }
    }
  });

  test("a thread revoked after its line was queued takes it no more, and the notice is settled as failed", async () => {
    const { linkId, line } = await told();
    await setLink(linkId, { revokedAt: new Date() });

    expect(await claimed()).toEqual([]);
    await createPostgresSlackOutboxStore(db).closeUnaddressed();
    expect(await endOf(line.id)).toEqual({
      status: "failed",
      code: "not_addressed",
    });
    await run(30);
    expect(await rowOf(line.sessionId ?? "")).toMatchObject({
      state: "notified",
      slack_notice: "failed",
    });
  });
});

describe("whatever the order of use, waiting, periods and runs", () => {
  type Step =
    | { kind: "wait"; days: number }
    | { kind: "use" }
    | { kind: "run"; periodDays: number };
  const step: fc.Arbitrary<Step> = fc.oneof(
    fc.record({
      kind: fc.constant("wait" as const),
      days: fc.integer({ min: 1, max: 40 }),
    }),
    fc.constant({ kind: "use" as const }),
    fc.record({
      kind: fc.constant("run" as const),
      periodDays: fc.constantFrom(0, 30, 45),
    }),
  );

  /**
   * Runs the steps on one bare session and returns what each run left:
   * the row, and the days gone by so far, so times read as if none were
   * moved back.
   */
  async function walk(steps: readonly Step[]) {
    await db.execute(sql`DELETE FROM session_cleanups`);
    await db.execute(sql`DELETE FROM sessions`);
    await bareSessions(1, 0);
    const [{ id }] = rowsOf<{ id: string }>(
      await db.execute(sql`SELECT id FROM sessions`),
    ) as [{ id: string }];
    let gone = 0;
    const seen: { row: CleanupRow | undefined; gone: number }[] = [];
    for (const s of steps) {
      if (s.kind === "wait") {
        await pass(s.days * DAY);
        gone += s.days * DAY;
      } else if (s.kind === "use") {
        await use(id);
      } else {
        await run(s.periodDays);
        seen.push({ row: await rowOf(id), gone });
      }
    }
    return seen;
  }
  const steps = fc.array(step, { minLength: 1, maxLength: 14 });
  const runs = { runs: 30 };
  // Above the daily job's time limit for one property.
  const TIMEOUT_MS = 15_000;

  test(
    "a session is deleted only seven days or more after its notice settled",
    async () => {
      await assertProperty(
        fc.asyncProperty(steps, async (list) => {
          for (const { row } of await walk(list)) {
            if (row?.state !== "deleted") continue;
            expect(
              ms(row.deleted_at) - ms(row.notice_settled_at),
            ).toBeGreaterThanOrEqual(7 * DAY);
          }
        }),
        runs,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a notice's delete time, once set, never moves",
    async () => {
      await assertProperty(
        fc.asyncProperty(steps, async (list) => {
          const set = new Map<string, number>();
          for (const { row, gone } of await walk(list)) {
            if (row === undefined || row.delete_after === null) continue;
            const at = ms(row.delete_after) + gone;
            expect(set.get(row.notice_id) ?? at).toBe(at);
            set.set(row.notice_id, at);
          }
        }),
        runs,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "a session is deleted only under a notice it was seen told with",
    async () => {
      await assertProperty(
        fc.asyncProperty(steps, async (list) => {
          const told = new Set<string>();
          for (const { row } of await walk(list)) {
            if (row?.state === "notified") told.add(row.notice_id);
            if (row?.state === "deleted") {
              expect(told.has(row.notice_id)).toBe(true);
            }
          }
        }),
        runs,
      );
    },
    TIMEOUT_MS,
  );
});
