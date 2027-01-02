import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { TASK_CLOSING_DEFAULT } from "@werft-ai/contracts";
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
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { createPostgresSessionPurge } from "./cleanup-purge.ts";
import {
  createPostgresSessionCleanup,
  DEFER_INACTIVE_SESSION,
  DELETE_INACTIVE_SESSION,
  SESSION_DEFER_REASON_SQL,
} from "./cleanup-sweep.ts";
import { putAway } from "./put-away.ts";
import { sessionStateIs } from "./session-state-sql.ts";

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

/** Somebody hears of every session here: who does is unused-heard.test.ts's. */
const notices = { ...slackSessionCleanupNotices, heard: async () => true };

const cleanup = () =>
  createPostgresSessionCleanup(db, slackSessionCloseParticipation, notices);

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
  // In its agent's workspace, as every session a person can see is.
  await db.execute(sql`
    UPDATE sessions s SET workspace_id = a.workspace_id
    FROM agent_releases r JOIN agents a ON a.id = r.agent_id
    WHERE s.id = ${sessionId}::uuid AND r.id = s.agent_release_id`);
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
  putAway(db, {
    cause: "person_hid",
    hiddenId: randomUUID(),
    sessions: [{ sessionId, relation: "own" }],
  });

/** The session is a task's: its time rules close it. */
const aTask = (sessionId: string) =>
  db
    .update(sessions)
    .set({ taskClosing: TASK_CLOSING_DEFAULT })
    .where(eq(sessions.id, sessionId));

/** The session's recovery decision is made. */
const recoveryDecided = (sessionId: string) =>
  db.execute(sql`
    UPDATE sessions SET admission_state = 'paused'
    WHERE id = ${sessionId}::uuid`);

/** A push request an earlier version left the session undecided. */
async function pushRequested(sessionId: string) {
  // Its receipts and repository are not the point here.
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(sql`
      INSERT INTO push_requests (id, owner_id, session_id, repository_id,
        checkpoint_revision, git_commit, target_branch, requested_by,
        request_receipt_id)
      VALUES (${randomUUID()}::uuid, ${randomUUID()}, ${sessionId}::uuid,
        'sample-app', 1, ${randomBytes(20).toString("hex")},
        ${`agent/${sessionId}`}, '{}'::jsonb, ${randomUUID()}::uuid)`);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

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
  last_used_at: Date | string;
};

async function rowOf(sessionId: string): Promise<CleanupRow | undefined> {
  const [row] = rowsOf<CleanupRow>(
    await db.execute(sql`
      SELECT state, notice_id, slack_notice, period_days, delete_after,
        notice_settled_at, deleted_at, purge_after, last_used_at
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

/** The row of the session alone among the hidden conversations. */
const hiddenRowOf = async (sessionId: string) =>
  rowsOf<{ state: string; returns: boolean }>(
    await db.execute(sql`
      SELECT state, deletion_hid AS returns FROM hidden_conversations
      WHERE only_session_id = ${sessionId}::uuid`),
  )[0];

/**
 * Books the session's deletion and, where it has a thread, has its line seen
 * sent; its seven days start.
 */
async function bookedAndSent(sessionId: string, periodDays: number) {
  expect((await run(periodDays))?.booked).toBe(1);
  if ((await linesOf(sessionId)).length > 0) {
    await lineEnds(sessionId, "sent");
    await run(periodDays);
  }
  expect((await rowOf(sessionId))?.slack_notice).not.toBe("pending");
}

describe("a session unused for the whole period", () => {
  test("its deletion is booked on the day itself, not five seconds before, and its thread is told then", async () => {
    const sessionId = await idleSession(30 * DAY - 5 * SECOND);
    await fixtureSessionThread(db, sessionId);

    expect(await run(30)).toMatchObject({ booked: 0, waiting: 0 });
    expect(await rowOf(sessionId)).toBeUndefined();

    await pass(10 * SECOND);
    expect(await run(30)).toMatchObject({ periodDays: 30, booked: 1 });
    expect(await rowOf(sessionId)).toMatchObject({
      state: "deleted",
      slack_notice: "pending",
      period_days: 30,
      delete_after: null,
    });
    expect(await hiddenRowOf(sessionId)).toEqual({
      state: "delete_scheduled",
      returns: true,
    });
    const lines = await linesOf(sessionId);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.kind).toBe("failure_notice");
    expect(lines[0]?.text).toContain("30");
    expect(lines[0]?.text).toContain("<!date^");

    // Once: the next run tells it nothing more.
    expect(await run(30)).toMatchObject({ booked: 0 });
    expect(await linesOf(sessionId)).toHaveLength(1);
  });

  test("nothing of the session itself is closed or written", async () => {
    const sessionId = await idleSession(40 * DAY, "paused");
    const { linkId } = await fixtureSessionThread(db, sessionId);
    const read = async () =>
      rowsOf(
        await db.execute(sql`
          SELECT s.admission_state, s.status, s.revision, s.lease_epoch,
            s.updated_at, s.dormant_since, s.last_turn_at,
            s.task_closed_reason,
            (SELECT l.closed_at FROM session_links l
              WHERE l.id = ${linkId}::uuid) AS link_closed_at
          FROM sessions s WHERE s.id = ${sessionId}::uuid`),
      );
    const before = await read();
    await bookedAndSent(sessionId, 30);
    expect(await read()).toEqual(before);
    expect(before[0]).toMatchObject({
      admission_state: "paused",
      link_closed_at: null,
    });
  });

  test("one with no thread is told on the console's list alone, and its days run from then", async () => {
    const sessionId = await idleSession(40 * DAY);
    expect((await run(30))?.booked).toBe(1);
    const row = await rowOf(sessionId);
    expect(row).toMatchObject({ state: "deleted", slack_notice: "no_thread" });
    expect(
      ms(row?.purge_after ?? null) - ms(row?.notice_settled_at ?? null),
    ).toBe(7 * DAY);
    expect(await linesOf(sessionId)).toEqual([]);
  });

  test("one whose only thread was revoked has none to tell", async () => {
    const sessionId = await idleSession(40 * DAY);
    const { linkId } = await fixtureSessionThread(db, sessionId);
    await db.execute(sql`
      UPDATE session_links SET revoked_at = now() WHERE id = ${linkId}::uuid`);
    expect((await run(30))?.booked).toBe(1);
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
    expect((await run(30))?.booked).toBe(1);
    expect(await linesOf(sessionId)).toHaveLength(1);
  });

  test("one that something keeps is not booked, whatever keeps it, a person's hiding too", async () => {
    const keeps: [string, (sessionId: string) => Promise<unknown>][] = [
      ["a person's answer", askedOfAPerson],
      ["work running", launchHoldingItsSlot],
      ["a recovery decision", awaitingRecovery],
      ["a person's hiding", hiddenByAnAdmin],
    ];
    for (const [what, keep] of keeps) {
      const sessionId = await idleSession(40 * DAY, "paused");
      await keep(sessionId);
      expect([what, await run(30)]).toEqual([
        what,
        expect.objectContaining({ booked: 0, waiting: 1 }),
      ]);
      expect(await rowOf(sessionId)).toBeUndefined();
      // Nor does it come due again while the next is read.
      await use(sessionId);
    }
  });

  test("one whose workspace holds work no checkpoint covers is not booked, and is counted held", async () => {
    const sessionId = await idleSession(40 * DAY, "active");
    await workUncovered(sessionId);
    expect(await run(30)).toMatchObject({ booked: 0, held: 1 });
    expect(await rowOf(sessionId)).toBeUndefined();
  });

  test("a run books at most its number, and the next goes on from where it stopped", async () => {
    await bareSessions(SESSION_CLEANUPS_PER_RUN + 5, 40 * DAY);
    const booked = async () =>
      Number(
        rowsOf<{ n: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS n FROM session_cleanups`),
        )[0]?.n,
      );
    expect((await run(30))?.booked).toBe(SESSION_CLEANUPS_PER_RUN);
    expect(await booked()).toBe(SESSION_CLEANUPS_PER_RUN);
    expect((await run(30))?.booked).toBe(5);
    expect(await booked()).toBe(SESSION_CLEANUPS_PER_RUN + 5);
    // All read: the next run starts over and finds none left.
    expect((await run(30))?.booked).toBe(0);
  });

  test("its receipt names the system, the period and the times, and nothing a person wrote", async () => {
    const sessionId = await idleSession(40 * DAY);
    await db
      .update(sessions)
      .set({ title: "a title a person gave" })
      .where(eq(sessions.id, sessionId));
    expect(await run(30)).toMatchObject({ booked: 1 });

    const receipts = await receiptsOf(sessionId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ status: "succeeded", actor: null });
    expect(Object.keys(receipts[0]?.result ?? {}).sort()).toEqual([
      "admission_state",
      "by",
      "deleted_at",
      "last_used_at",
      "period_days",
      "purge_after",
      "thread_told",
    ]);
    expect(receipts[0]?.result).toMatchObject({
      by: "inactive_cleanup",
      period_days: 30,
      thread_told: false,
      admission_state: "closed",
    });
    expect(JSON.stringify(receipts[0])).not.toContain("a title");

    await run(30);
    expect(await receiptsOf(sessionId)).toHaveLength(1);
  });

  test("none is booked without its receipt in the same transaction", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    await client.exec(`
      CREATE FUNCTION refuse_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'no receipt'; END $$;
      CREATE TRIGGER refuse_receipt BEFORE INSERT ON receipts
        FOR EACH ROW WHEN (NEW.operation = '${DELETE_INACTIVE_SESSION}')
        EXECUTE FUNCTION refuse_receipt();`);
    const failures: unknown[] = [];
    expect(await run(30, (error) => failures.push(error))).toMatchObject({
      booked: 0,
      failed: 1,
    });
    expect(failures).toHaveLength(1);
    expect(await rowOf(sessionId)).toBeUndefined();
    expect(await hiddenRowOf(sessionId)).toBeUndefined();
    expect(await linesOf(sessionId)).toEqual([]);

    await client.exec("DROP TRIGGER refuse_receipt ON receipts");
    expect(await run(30)).toMatchObject({ booked: 1, failed: 0 });
    expect(await receiptsOf(sessionId)).toHaveLength(1);
  });

  test("one an earlier release told it would be hidden is in use until its own day, and booked by the rule of now", async () => {
    const sessionId = await idleSession(28 * DAY);
    await fixtureSessionThread(db, sessionId);
    await db.execute(sql`
      INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
        last_used_at, notified_at, slack_notice, notice_settled_at,
        delete_after)
      VALUES (${sessionId}::uuid, 'notified', gen_random_uuid(), 30,
        now() - interval '28 days', now() - interval '8 days', 'sent',
        now() - interval '8 days', now() - interval '1 day')`);
    const before = await rowOf(sessionId);
    expect(await run(30)).toMatchObject({ booked: 0 });
    expect(await rowOf(sessionId)).toEqual(before);

    await pass(2 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ booked: 1 });
    expect(await rowOf(sessionId)).toMatchObject({
      state: "deleted",
      slack_notice: "pending",
      delete_after: null,
    });
    expect(await linesOf(sessionId)).toHaveLength(1);
  });
});

describe("how many a period would delete", () => {
  const counted = async (
    sessionId: string,
    periodDays: number,
    atMost = 50,
  ) => {
    const [row] = await db
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return cleanup().unused({
      workspaceId: row?.workspaceId ?? "",
      periodDays,
      atMost,
    });
  };

  test("the count is what the next run books: not those kept, held, booked or used since", async () => {
    const due = [await idleSession(70 * DAY), await idleSession(61 * DAY)];
    const workspaceOf = sql`(SELECT workspace_id FROM sessions
      WHERE id = ${due[0]}::uuid)`;
    const kept = await idleSession(70 * DAY, "paused");
    await askedOfAPerson(kept);
    const held = await idleSession(70 * DAY, "active");
    await workUncovered(held);
    const short = await idleSession(40 * DAY);
    await db.execute(sql`UPDATE sessions SET workspace_id = ${workspaceOf}`);

    const one = due[0] as string;
    expect(await counted(one, 60)).toEqual({ due: 2, more: false, booked: 0 });
    expect(await counted(one, 30)).toEqual({ due: 3, more: false, booked: 0 });
    expect(await counted(one, 30, 2)).toMatchObject({ due: 2, more: true });
    expect(await run(60)).toMatchObject({ booked: 2 });
    expect(await counted(one, 60)).toEqual({ due: 0, more: false, booked: 2 });
    expect(await rowOf(short)).toBeUndefined();
  });
});

describe("one run an hour, on one replica", () => {
  test("two runs at once book a session once: one takes the hour, one row, one line", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    await db.execute(sql`
      INSERT INTO session_cleanup_sweep (id, last_run_at)
      VALUES (true, now() - interval '2 hours')`);
    const runs = await Promise.all([cleanup().apply(30), cleanup().apply(30)]);
    expect(runs.filter((applied) => applied === null)).toHaveLength(1);
    expect(runs.find((applied) => applied !== null)?.booked).toBe(1);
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
    expect((await cleanup().apply(30))?.booked).toBe(1);
  });

  test("with the setting off and nothing booked, a run takes no hour and writes nothing", async () => {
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

describe("the seven days of a booked deletion", () => {
  const admissionOf = async (sessionId: string) =>
    rowsOf<{ admission_state: string }>(
      await db.execute(sql`
        SELECT admission_state FROM sessions WHERE id = ${sessionId}::uuid`),
    )[0]?.admission_state;

  test.each(["sent", "failed"] as const)(
    "run from when its line was seen %s, not from when it was queued",
    async (ended) => {
      const sessionId = await idleSession(40 * DAY, "paused");
      await fixtureSessionThread(db, sessionId);
      expect((await run(30))?.booked).toBe(1);

      // Ten days in the outbox: no days run, and nothing is closed.
      await pass(10 * DAY);
      expect(await run(30)).toMatchObject({ closed: 0 });
      expect(await rowOf(sessionId)).toMatchObject({
        state: "deleted",
        slack_notice: "pending",
      });

      await lineEnds(sessionId, ended);
      await run(30);
      const settled = await rowOf(sessionId);
      expect(settled?.slack_notice).toBe(ended);
      expect(
        ms(settled?.purge_after ?? null) -
          ms(settled?.notice_settled_at ?? null),
      ).toBe(7 * DAY);

      await pass(7 * DAY - HOUR);
      expect(await run(30)).toMatchObject({ closed: 0 });
      expect(await admissionOf(sessionId)).toBe("paused");
      await pass(2 * HOUR);
      expect(await run(30)).toMatchObject({ closed: 1 });
      expect(await admissionOf(sessionId)).toBe("closed");
    },
  );

  test("once set, they are not set again", async () => {
    const sessionId = await idleSession(40 * DAY);
    await fixtureSessionThread(db, sessionId);
    await bookedAndSent(sessionId, 30);
    const first = await rowOf(sessionId);
    await pass(DAY);
    await run(30);
    const later = await rowOf(sessionId);
    expect(ms(later?.purge_after ?? null)).toBe(
      ms(first?.purge_after ?? null) - DAY,
    );
  });

  describe("once the period is changed", () => {
    const begun = (sessionId: string) =>
      db.execute(sql`
        UPDATE session_cleanups SET state = 'purging', purge_claimed_at = now()
        WHERE session_id = ${sessionId}::uuid`);

    test.each([
      ["off", 0, "the hourly run"],
      ["longer than it was unused", 45, "the hourly run"],
      ["off", 0, "the daily job"],
      ["longer than it was unused", 45, "the daily job"],
    ] as const)(
      "%s (%d), a booking is let go by %s, its days over or not, and a purge begun goes on",
      async (_how, period, by) => {
        const over = await idleSession(33 * DAY, "paused");
        await bookedAndSent(over, 30);
        await pass(7 * DAY + HOUR);
        const running = await idleSession(40 * DAY, "paused");
        await bookedAndSent(running, 30);
        const purging = await idleSession(40 * DAY);
        await bookedAndSent(purging, 30);
        await begun(purging);
        // The runs that booked the later ones closed the first.
        expect(await admissionOf(over)).toBe("closed");

        const act = () =>
          by === "the daily job" ? cleanup().closeDue(period) : run(period);
        expect(await act()).toMatchObject({ released: 2, closed: 0 });
        expect((await rowOf(running))?.state).toBe("restored");
        expect((await rowOf(over))?.state).toBe("restored");
        expect((await rowOf(purging))?.state).toBe("purging");
        expect(await admissionOf(running)).toBe("paused");
        for (const sessionId of [running, over]) {
          expect(
            rowsOf<{ reason: string }>(
              await db.execute(sql`
                SELECT result ->> 'reason' AS reason FROM receipts
                WHERE operation = ${DEFER_INACTIVE_SESSION}
                  AND target_ref ->> 'session_id' = ${sessionId}`),
            ),
          ).toEqual([{ reason: "period_changed" }]);
        }
        // Off, with nothing booked, an hourly run does nothing at all.
        expect((await act())?.released ?? 0).toBe(0);
      },
    );

    test("to one it is due by as well, longer or shorter, its booking goes on", async () => {
      const sessionId = await idleSession(50 * DAY, "paused");
      await bookedAndSent(sessionId, 45);
      const before = await rowOf(sessionId);
      for (const period of [50, 30]) {
        expect(await run(period)).toMatchObject({ released: 0 });
        expect(await cleanup().closeDue(period)).toMatchObject({ released: 0 });
        expect(await rowOf(sessionId)).toEqual(before as CleanupRow);
      }
      await pass(7 * DAY + HOUR);
      expect(await run(50)).toMatchObject({ released: 0, closed: 1 });
    });

    test("one let go is booked again a whole period after that, not before", async () => {
      const sessionId = await idleSession(40 * DAY);
      await bookedAndSent(sessionId, 30);
      expect(await run(0)).toMatchObject({ released: 1 });
      await pass(30 * DAY - HOUR);
      expect(await run(30)).toMatchObject({ booked: 0 });
      await pass(2 * HOUR);
      expect(await run(30)).toMatchObject({ booked: 1 });
    });

    test("one a person hid once its days were over is let go, and stays hidden", async () => {
      const sessionId = await idleSession(40 * DAY);
      await bookedAndSent(sessionId, 30);
      await pass(7 * DAY + HOUR);
      await hiddenByAnAdmin(sessionId);
      expect(await run(0)).toMatchObject({ released: 1 });
      expect((await rowOf(sessionId))?.state).toBe("restored");
      expect(
        rowsOf<{ hidden: boolean }>(
          await db.execute(
            sql`SELECT ${sessionCleanedUp(sql`${sessionId}::uuid`)} AS hidden`,
          ),
        ),
      ).toEqual([{ hidden: true }]);
    });
  });

  describe("[보안] under an emergency stop of its thread", () => {
    const stopped = (on: boolean) =>
      db.execute(sql`
        UPDATE surface_bindings SET mode = ${on ? "off" : "on"},
          emergency_stopped_at = ${on ? sql`now()` : sql`NULL`},
          emergency_stop_reason = ${on ? "a drill" : null}`);

    test("none is booked until the stop is over, and its days run from then", async () => {
      const sessionId = await idleSession(40 * DAY, "paused");
      await fixtureSessionThread(db, sessionId);
      await stopped(true);
      expect(await run(30)).toMatchObject({ booked: 0, waiting: 1 });
      await pass(20 * DAY);
      expect(await run(30)).toMatchObject({ booked: 0 });
      expect(await rowOf(sessionId)).toBeUndefined();
      expect(await linesOf(sessionId)).toEqual([]);

      await stopped(false);
      await bookedAndSent(sessionId, 30);
      await pass(7 * DAY - HOUR);
      expect(await run(30)).toMatchObject({ closed: 0 });
      await pass(2 * HOUR);
      expect(await run(30)).toMatchObject({ closed: 1 });
    });

    test("a line it ended counts for nothing: the session is let go, and booked anew a whole period later", async () => {
      const sessionId = await idleSession(40 * DAY);
      await fixtureSessionThread(db, sessionId);
      expect((await run(30))?.booked).toBe(1);
      await stopped(true);
      await db.execute(sql`
        UPDATE slack_outbox SET status = 'failed',
          error_code = 'emergency_stopped'
        WHERE session_id = ${sessionId}::uuid`);
      expect(await run(30)).toMatchObject({ released: 1, booked: 0 });
      expect((await rowOf(sessionId))?.state).toBe("restored");
      expect(await hiddenRowOf(sessionId)).toBeUndefined();

      await stopped(false);
      await pass(30 * DAY - HOUR);
      expect(await run(30)).toMatchObject({ booked: 0 });
      await pass(2 * HOUR);
      await bookedAndSent(sessionId, 30);
      expect(await linesOf(sessionId)).toMatchObject([
        { status: "failed" },
        { status: "sent" },
      ]);
    });

    test("one whose days run already is not let go", async () => {
      const sessionId = await idleSession(40 * DAY);
      await fixtureSessionThread(db, sessionId);
      await bookedAndSent(sessionId, 30);
      await db.execute(sql`
        UPDATE slack_outbox SET status = 'failed',
          error_code = 'emergency_stopped'
        WHERE session_id = ${sessionId}::uuid`);
      await pass(HOUR);
      expect(await run(30)).toMatchObject({ released: 0 });
      expect((await rowOf(sessionId))?.slack_notice).toBe("sent");
    });

    test("one with no thread is booked as ever", async () => {
      const sessionId = await idleSession(40 * DAY);
      const [agent] = await db.select().from(schema.agents);
      const admin = await person(db, agent?.workspaceId ?? "", "owner");
      await db.update(schema.agents).set({
        status: "paused",
        emergencyStoppedAt: new Date(),
        emergencyStoppedBy: idOf(admin),
        emergencyStopReason: "a drill",
      });
      expect(await emergencyStopHolds(db, sessionId)).toBe(true);
      expect((await run(30))?.booked).toBe(1);
      expect((await rowOf(sessionId))?.slack_notice).toBe("no_thread");
    });
  });
});

describe("closing a session as its seven days run out", () => {
  async function booked(admissionState: "closed" | "paused") {
    const sessionId = await idleSession(40 * DAY, admissionState);
    await bookedAndSent(sessionId, 30);
    return sessionId;
  }
  const admissionOf = async (sessionId: string) =>
    rowsOf<{ admission_state: string }>(
      await db.execute(sql`
        SELECT admission_state FROM sessions WHERE id = ${sessionId}::uuid`),
    )[0]?.admission_state;

  test("an open one is closed by the system when they ran out, not before, by this run or the daily job's", async () => {
    for (const close of [
      () => run(30),
      () => cleanup().closeDue(30),
    ] as const) {
      const sessionId = await booked("paused");
      await pass(7 * DAY - HOUR);
      expect(await close()).toMatchObject({ closed: 0 });
      expect(await admissionOf(sessionId)).toBe("paused");

      await pass(2 * HOUR);
      expect(await close()).toMatchObject({ closed: 1 });
      expect(await admissionOf(sessionId)).toBe("closed");
      // Its purge takes it from here, and a task gets no reason.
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
      expect(await close()).toMatchObject({ closed: 0 });
    }
  });

  test("one already closed is left as it is", async () => {
    const sessionId = await booked("closed");
    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ closed: 0, held: 0, waiting: 0 });
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("one brought back before they ran out is not closed", async () => {
    const sessionId = await booked("paused");
    await pass(7 * DAY + HOUR);
    await db.execute(sql`
      UPDATE session_cleanups SET state = 'restored', restored_at = now()
      WHERE session_id = ${sessionId}::uuid`);
    expect(await run(30)).toMatchObject({ closed: 0 });
    expect(await admissionOf(sessionId)).toBe("paused");
  });

  /**
   * One whose days ran out and that `keep` then holds: the run closes
   * nothing, counts it as `counted`, and leaves it as it was.
   */
  async function keptPastItsDays(
    keep: (sessionId: string) => Promise<unknown>,
    counted: "waiting" | "held",
  ): Promise<string> {
    const sessionId = await booked("paused");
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

  test("one a close would lose work of is left open, and counted held", async () => {
    await keptPastItsDays(workUncovered, "held");
  });

  test("one kept by a person's answer is closed by the next run once the answer comes", async () => {
    const sessionId = await keptPastItsDays(askedOfAPerson, "waiting");
    await db.execute(sql`
      UPDATE pending_requests SET resolved_at = now()
      WHERE session_id = ${sessionId}::uuid`);
    expect(await run(30)).toMatchObject({ closed: 1, waiting: 0 });
    expect(await admissionOf(sessionId)).toBe("closed");
  });

  test("one kept by an input never answered is closed once that input's seven days end and its pass lets it go, not before", async () => {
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

  test("one with work running is not closed", async () => {
    await keptPastItsDays(launchHoldingItsSlot, "waiting");
  });

  // The close refuses it before what keeps it is read, so it is held. Its
  // time rules close it; one not a task is let go instead (below).
  test("a task waiting on a recovery decision is neither let go nor closed, and is counted held", async () => {
    await keptPastItsDays(async (sessionId) => {
      await aTask(sessionId);
      await awaitingRecovery(sessionId);
    }, "held");
  });
});

describe("a database restored from a backup, whose booked days ran out in the meantime", () => {
  /** A session booked, whose days then ran out with no run. */
  async function backedUp() {
    const sessionId = await idleSession(40 * DAY, "paused");
    await bookedAndSent(sessionId, 30);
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
        { ...slackSessionPurgeParticipation, heard: notices.heard },
      ).claim()
    ).claimed.length;

  test("its seven days start over when the cleanup last ran more than a day ago", async () => {
    const sessionId = await backedUp();
    await lastRun("25 hours");
    // The daily job leaves it to that run.
    expect(await cleanup().closeDue(30)).toMatchObject({ closed: 0 });
    expect(await cleanup().apply(30)).toMatchObject({ booked: 0, closed: 0 });
    const row = await rowOf(sessionId);
    expect(row?.state).toBe("deleted");
    expect(ms(row?.purge_after ?? null)).toBeGreaterThan(
      Date.now() + 7 * DAY - HOUR,
    );
  });

  test("the purge leaves it to that run, and takes it as before within the day", async () => {
    const sessionId = await backedUp();
    await db.execute(sql`
      UPDATE sessions SET admission_state = 'closed', status = 'stopped'
      WHERE id = ${sessionId}::uuid`);
    await lastRun("25 hours");
    expect(await purgeable()).toBe(0);
    await lastRun("23 hours");
    expect(await purgeable()).toBe(1);
  });

  test("a purge begun goes on, and a session a person brought back keeps its new period", async () => {
    const purging = await backedUp();
    const kept = await backedUp();
    await db.execute(sql`
      UPDATE session_cleanups SET state = 'purging', purge_claimed_at = now()
      WHERE session_id = ${purging}::uuid`);
    await db.execute(sql`
      UPDATE session_cleanups SET state = 'restored', restored_at = now()
      WHERE session_id = ${kept}::uuid`);
    await lastRun("25 hours");
    expect(await cleanup().apply(30)).toMatchObject({ booked: 0 });
    expect((await rowOf(purging))?.state).toBe("purging");
    expect((await rowOf(kept))?.state).toBe("restored");
  });
});

describe("letting go of a booked deletion with a decision still open", () => {
  /**
   * A session booked, its seven days out an hour ago, and then left with a
   * decision open by `open`.
   */
  async function bookedWith(
    open: (sessionId: string) => Promise<unknown>,
    options: { thread?: boolean } = {},
  ) {
    const sessionId = await idleSession(40 * DAY, "paused");
    if (options.thread) await fixtureSessionThread(db, sessionId);
    await bookedAndSent(sessionId, 30);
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

  const letGoRowOf = async (sessionId: string) =>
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

  const letGoReceiptsOf = async (sessionId: string) =>
    rowsOf<{ status: string; actor: unknown; result: Record<string, unknown> }>(
      await db.execute(sql`
        SELECT status, actor, result FROM receipts
        WHERE operation = ${DEFER_INACTIVE_SESSION}
          AND target_ref ->> 'session_id' = ${sessionId}`),
    );

  test("one waiting on a recovery decision as its days ran out is in sight again, still waiting on it", async () => {
    const sessionId = await bookedWith(awaitingRecovery, { thread: true });
    const before = await sessionRow(sessionId);

    expect(await run(30)).toMatchObject({ released: 1, held: 0, closed: 0 });
    expect(await sessionRow(sessionId)).toEqual(before);
    expect(before?.admission_state).toBe("recovery_required");
    expect(await hidden(sessionId)).toBe(false);
    expect(await hiddenRowOf(sessionId)).toBeUndefined();
    const row = await letGoRowOf(sessionId);
    expect(row).toMatchObject({
      state: "restored",
      deferred_reason: "recovery_required",
      restored_by_user_id: null,
    });
    expect(ms(row?.restored_at ?? null)).toBe(ms(row?.deferred_at ?? null));
    // Its thread is told nothing more.
    expect(await linesOf(sessionId)).toHaveLength(1);

    // Found where a person looks for what waits on them, and never booked
    // while it does, however long that is.
    const found = async () =>
      (
        await db
          .select({ id: sessions.id })
          .from(sessions)
          .where(sessionStateIs(db, "needs_look"))
      ).map(({ id }) => id);
    expect(await found()).toEqual([sessionId]);
    for (let month = 0; month < 3; month += 1) {
      await pass(31 * DAY);
      expect(await run(30)).toMatchObject({ booked: 0 });
    }
    expect(await found()).toEqual([sessionId]);
    expect(await hidden(sessionId)).toBe(false);
  });

  test("a push request an earlier version left undecided lets nothing go: the session is closed for its purge", async () => {
    const sessionId = await bookedWith(pushRequested);
    expect(await run(30)).toMatchObject({ released: 0, waiting: 0, closed: 1 });
    expect((await sessionRow(sessionId))?.admission_state).toBe("closed");
  });

  test("let go only once its days are over: not an hour before, but an hour after", async () => {
    const sessionId = await idleSession(40 * DAY, "paused");
    await bookedAndSent(sessionId, 30);
    await awaitingRecovery(sessionId);

    await pass(7 * DAY - HOUR);
    expect(await run(30)).toMatchObject({ released: 0 });
    expect((await letGoRowOf(sessionId))?.state).toBe("deleted");

    await pass(2 * HOUR);
    expect(await run(30)).toMatchObject({ released: 1 });
    expect((await letGoRowOf(sessionId))?.state).toBe("restored");
  });

  test("the defer reason as text, which a restore reads, picks the sessions the run lets go, and binds nothing", async () => {
    expect(SESSION_DEFER_REASON_SQL).not.toContain("$");
    const ids = {
      recovery: await idleSession(40 * DAY, "paused"),
      taskRecovery: await idleSession(40 * DAY, "paused"),
      nothing: await idleSession(40 * DAY, "paused"),
    };
    expect((await run(30))?.booked).toBe(3);
    await pass(7 * DAY + HOUR);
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
    expect(await run(30)).toMatchObject({ released: 1 });
    expect(await idsWhere(sql`c.deferred_at IS NOT NULL`)).toEqual(chosen);
    expect(chosen).toEqual([ids.recovery]);
  });

  test("one let go keeps its checkpoints and their output files", async () => {
    const sessionId = await bookedWith(async (id) => {
      await withCheckpoint(id);
      await awaitingRecovery(id);
    });
    const before = await checkpointsOf(sessionId);
    expect(before).toEqual({ checkpoints: 1, outputs: 2 });

    expect(await run(30)).toMatchObject({ released: 1 });
    expect(await checkpointsOf(sessionId)).toEqual(before);
  });

  test("one let go gets one receipt, however many runs: ids, times and the reason", async () => {
    const sessionId = await bookedWith(awaitingRecovery);
    expect(await run(30)).toMatchObject({ released: 1 });
    expect(await run(30)).toMatchObject({ released: 0 });

    const receipts = await letGoReceiptsOf(sessionId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.status).toBe("succeeded");
    expect(receipts[0]?.actor).toBeNull();
    expect(Object.keys(receipts[0]?.result ?? {}).sort()).toEqual([
      "admission_state",
      "by",
      "deferred_at",
      "deleted_at",
      "reason",
    ]);
    expect(receipts[0]?.result).toMatchObject({
      by: "inactive_cleanup",
      reason: "recovery_required",
      admission_state: "recovery_required",
    });
  });

  test("once its decision is made, it is booked again a whole period after it was let go, and no longer marked", async () => {
    const sessionId = await bookedWith(awaitingRecovery);
    expect(await run(30)).toMatchObject({ released: 1 });
    await recoveryDecided(sessionId);

    await pass(30 * DAY - HOUR);
    expect(await run(30)).toMatchObject({ booked: 0 });
    expect((await letGoRowOf(sessionId))?.state).toBe("restored");

    await pass(2 * HOUR);
    await bookedAndSent(sessionId, 30);
    expect(await letGoRowOf(sessionId)).toMatchObject({
      state: "deleted",
      deferred_reason: null,
      deferred_at: null,
    });
    expect(await hidden(sessionId)).toBe(true);

    await pass(7 * DAY + HOUR);
    expect(await run(30)).toMatchObject({ released: 0, closed: 1 });
  });

  test("what ends by itself is waited on, not let go: a person's open question", async () => {
    const sessionId = await bookedWith(askedOfAPerson);
    expect(await run(30)).toMatchObject({ released: 0, waiting: 1 });
    expect((await letGoRowOf(sessionId))?.state).toBe("deleted");
  });
});

describe("a thread muted, or told of no turns", () => {
  // The fixture's thread: it hears of every turn.
  const HEARS = { muted: false, reportMode: null } as const;
  const SILENCED = [{ muted: true }, { reportMode: "none" }] as const;

  type Line = typeof slackOutbox.$inferSelect;

  /** A session told in its thread: its link and its line as queued. */
  async function told(): Promise<{ linkId: string; line: Line }> {
    const sessionId = await idleSession(30 * DAY);
    const { linkId } = await fixtureSessionThread(db, sessionId);
    expect(await run(30)).toMatchObject({ booked: 1 });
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
      state: "deleted",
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
    "a deletion is booked only after the whole period, and not before the last use",
    async () => {
      await assertProperty(
        fc.asyncProperty(steps, async (list) => {
          for (const { row } of await walk(list)) {
            if (row?.state !== "deleted") continue;
            expect(
              ms(row.deleted_at) - ms(row.last_used_at),
            ).toBeGreaterThanOrEqual(row.period_days * DAY);
          }
        }),
        runs,
      );
    },
    TIMEOUT_MS,
  );

  test(
    "the day of a booked deletion, once its days run, never moves",
    async () => {
      await assertProperty(
        fc.asyncProperty(steps, async (list) => {
          const set = new Map<string, number>();
          for (const { row, gone } of await walk(list)) {
            if (row?.state !== "deleted" || row.purge_after === null) continue;
            const at = ms(row.purge_after) + gone;
            expect(set.get(row.notice_id) ?? at).toBe(at);
            set.set(row.notice_id, at);
          }
        }),
        runs,
      );
    },
    TIMEOUT_MS,
  );
});
