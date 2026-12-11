import type {
  HeartbeatInput,
  HeartbeatResult,
  WorkerFence,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { fromDbNow, parseDbNow } from "../db-clock.ts";
import {
  HEARTBEAT_BATCH_STATEMENT_MS,
  HEARTBEAT_LOCK_TIMEOUT_MS,
  HEARTBEAT_SINGLE_STATEMENT_MS,
} from "../pool.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  controlIntents,
  executions,
  pendingRequests,
  sessionRepositoryAttachments,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { openBoundaryStopWhere } from "./boundary-stop.ts";
import { DRAINING_STATES } from "./drain.ts";
import {
  fencedSession,
  lockedFenceVerdict,
  lockFenceRows,
  ownedAttempt,
} from "./fence.ts";
import { undelivered } from "./pending-control.ts";
import { pendingAttachmentWhere } from "./repository-attachments.ts";
import { openInterruptWhere } from "./turn-interrupts.ts";

// Heartbeats travel over a network and can land out of order. The durable
// state is the furthest phase the attempt has been reported to reach, so a
// late "starting" cannot walk a running attempt backwards for readers.
export const ATTEMPT_PHASE_ORDER: Record<string, number> = {
  starting: 0,
  running: 1,
  draining: 2,
};

export function leaseRemainingMs(leaseExpiresAt: Date, at: Date): number {
  return Math.max(0, leaseExpiresAt.getTime() - (at.getTime() + 1));
}

const epochMs = (value: SQL) =>
  sql`(extract(epoch from ${value}) * 1000)::text`;

type BeatRow = {
  verdict: "ok" | "stale_epoch" | "lease_expired";
  at_ms: string;
  a_state: string;
  s_auth_revision: number;
  lease_ms: string | null;
  beats: number | string;
  transcripts: number | string;
  control_pending: boolean;
};

/** Whether the beat may come back ok, judged on what its statement wrote. */
type BeatAnswer = HeartbeatResult | Error;

/**
 * The control hint read with a beat, for a fence whose values may be columns.
 * A hint: the worker's pendingControl poll is what actually hands anything
 * over.
 */
function controlPending(fence: WorkerFence, admissionState: SQL): SQL {
  const draining = sql.join(
    DRAINING_STATES.map((name) => sql`${name}`),
    sql`, `,
  );
  return sql`${admissionState} IN (${draining})
    OR EXISTS (SELECT 1 FROM ${pendingRequests} WHERE ${undelivered(fence)})
    OR EXISTS (
      SELECT 1 FROM ${controlIntents}
      INNER JOIN ${turns} ON ${turns.id} = ${controlIntents.targetTurnId}
      WHERE ${openInterruptWhere(fence)}
    )
    OR EXISTS (
      SELECT 1 FROM ${turns}
      WHERE ${openBoundaryStopWhere(fence)}
        AND ${turns.boundaryStopReason} IS NOT NULL
    )
    OR EXISTS (
      SELECT 1 FROM ${sessionRepositoryAttachments}
      WHERE ${pendingAttachmentWhere(fence.sessionId)}
    )`;
}

/**
 * The whole heartbeat as one statement: the fence is judged on the rows the
 * lock returned and on the clock read after it, as acquireFence judges it,
 * the writes follow under that lock, and the control hint is read in the
 * same statement. Its lock wait and its run are bounded by the transaction
 * it runs in.
 */
export async function heartbeat(
  db: Database,
  input: HeartbeatInput,
): Promise<HeartbeatResult> {
  const { fence, now } = input;
  // Columns of lockFenceRows are written by the names they come out under.
  // The first accepted call moves an allocated attempt to starting, as
  // acquireFence does; the reported phase only ever moves it forward.
  const current = sql`CASE WHEN "a_state" = 'allocated' THEN 'starting' ELSE "a_state" END`;
  const reported = ATTEMPT_PHASE_ORDER[input.attemptState] ?? -1;
  const notBehind = Object.keys(ATTEMPT_PHASE_ORDER).filter(
    (phase) => (ATTEMPT_PHASE_ORDER[phase] ?? -1) >= reported,
  );
  const keepsCurrent =
    reported < 0
      ? sql`true`
      : sql`${current} IN (${sql.join(
          notBehind.map((phase) => sql`${phase}`),
          sql`, `,
        )})`;
  const persistedAt = input.transcript?.persistedAt ?? null;
  const mirrorError = input.transcript?.mirrorError ?? null;
  // A mirror that has written nothing yet reports nulls on every beat until
  // its first batch lands; there is nothing to record. A late heartbeat
  // cannot walk the mirror mark backwards, and an error only sets the
  // reason: clearing is a checkpoint's to do.
  const transcriptSets = [
    ...(persistedAt === null
      ? []
      : [
          sql`"last_transcript_persisted_at" = GREATEST(${sessions.lastTranscriptPersistedAt}, ${persistedAt}::timestamptz)`,
        ]),
    ...(mirrorError === null
      ? []
      : [
          sql`"checkpoint_pending_reason" = 'mirror_error'`,
          sql`"checkpoint_pending_attempt_id" = ${fence.attemptId}`,
        ]),
  ];
  const transcript =
    transcriptSets.length === 0
      ? sql`SELECT NULL::text AS id WHERE false`
      : sql`UPDATE ${sessions} SET ${sql.join(transcriptSets, sql`, `)}
          WHERE ${fencedSession(fence)} AND EXISTS (SELECT 1 FROM beat)
          RETURNING ${sessions.id}`;
  const leaseTtl = sql`${input.leaseTtlMs}::double precision * interval '1 millisecond'`;
  const statement = sql`
    WITH fence_locked AS ${lockFenceRows(db, fence)},
    beat_clock AS (
      SELECT fence_locked.*, clock_timestamp() AS beat_at FROM fence_locked
    ),
    beat_judged AS (
      SELECT beat_clock.*, ${lockedFenceVerdict(fence, sql`beat_clock.beat_at`)} AS verdict
      FROM beat_clock
    ),
    beat AS (
      -- Overlapping heartbeats can commit out of order, and the loser must
      -- not shorten a lease the winner already extended, so every clock
      -- here only moves forward.
      UPDATE ${attempts} SET
        "lease_expires_at" = GREATEST(${attempts.leaseExpiresAt}, ${fromDbNow(input.leaseTtlMs)}),
        "last_heartbeat_at" = GREATEST(${attempts.lastHeartbeatAt}, ${now}::timestamptz),
        "state" = CASE WHEN ${keepsCurrent} THEN ${current} ELSE ${input.attemptState} END
      -- The lease is judged in the verdict alone: this scan filters the row
      -- as the statement's snapshot had it, before a renewal that committed
      -- during the lock wait, and would drop a lease that is held.
      FROM beat_judged
      WHERE beat_judged.verdict = 'ok' AND ${ownedAttempt(fence)}
      RETURNING ${attempts.leaseExpiresAt} AS lease_expires_at
    ),
    transcript AS (${transcript}),
    observed AS (
      -- Rewritten only when it would change what a reader sees: another
      -- state, or a time more than a lease behind.
      UPDATE ${executions} SET
        "observed_at" = GREATEST(${executions.observedAt}, ${now}::timestamptz),
        "observed_state" = 'running'
      FROM beat_judged
      WHERE ${executions.id} = beat_judged."a_execution_id"
        AND EXISTS (SELECT 1 FROM beat)
        AND (${executions.observedState} IS DISTINCT FROM 'running'
          OR ${executions.observedAt} IS NULL
          OR ${executions.observedAt} < ${now}::timestamptz - ${leaseTtl})
      RETURNING ${executions.id}
    ),
    renewed AS (
      -- Pushed out only once less than half its lifetime is left: a worker
      -- that keeps beating never comes near the end of it.
      UPDATE ${workerCredentials} SET
        "expires_at" = GREATEST(${workerCredentials.expiresAt}, ${fromDbNow(input.credentialTtlMs)})
      FROM beat_judged
      WHERE ${workerCredentials.attemptId} = ${fence.attemptId}
        AND ${workerCredentials.revokedAt} IS NULL
        AND EXISTS (SELECT 1 FROM beat)
        AND ${workerCredentials.expiresAt} < beat_judged.beat_at + ${input.credentialTtlMs / 2}::double precision * interval '1 millisecond'
      RETURNING ${workerCredentials.attemptId}
    )
    SELECT
      beat_judged.verdict,
      ${epochMs(sql`beat_judged.beat_at`)} AS at_ms,
      beat_judged."a_state",
      beat_judged."s_auth_revision",
      -- Read in this order, the writes lock their rows in the order every
      -- fenced write takes: attempt, session, execution, credentials.
      (SELECT ${epochMs(sql`lease_expires_at`)} FROM beat) AS lease_ms,
      (SELECT count(*) FROM beat) AS beats,
      (SELECT count(*) FROM transcript) AS transcripts,
      (SELECT count(*) FROM observed) AS observed,
      (SELECT count(*) FROM renewed) AS renewed,
      CASE WHEN beat_judged.verdict <> 'ok' THEN false ELSE
        ${controlPending(fence, sql`beat_judged."s_admission_state"`)}
      END AS control_pending
    FROM beat_judged
  `;
  const [row] = rowsOf<BeatRow>(
    await bounded(db, HEARTBEAT_SINGLE_STATEMENT_MS, statement),
  );
  if (!row) return { outcome: "stale_epoch" };
  const answer = answered(db, input, row);
  if (answer instanceof Error) throw answer;
  return answer;
}

// A connection of either pool may carry no lock_timeout of its own, and a
// statement_timeout far above what a beat can spend.
function bounded(db: Database, statementMs: number, statement: SQL) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('lock_timeout', ${String(HEARTBEAT_LOCK_TIMEOUT_MS)}, true),
        set_config('statement_timeout', ${String(statementMs)}, true)`,
    );
    return tx.execute(statement);
  });
}

/**
 * The columns of the batch row named `alias` where a fence's values go:
 * drizzle writes an SQL value in where it would bind a parameter, so the
 * single beat's own conditions judge every beat of the batch.
 */
function columnFence(alias: string): WorkerFence {
  const column = (name: string) =>
    sql`${sql.identifier(alias)}.${sql.identifier(name)}`;
  return {
    sessionId: column("session_id"),
    attemptId: column("attempt_id"),
    leaseEpoch: column("lease_epoch"),
    executionGeneration: column("execution_generation"),
    authRevision: column("auth_revision"),
  } as unknown as WorkerFence;
}

/**
 * Many workers' heartbeats as one statement and one commit, each written as
 * the single statement above writes it. A fence that does not hold answers
 * its own beat and no other: verdicts come back per row, and nothing in the
 * statement raises on one. Rows another transaction holds are skipped, not
 * waited on; those beats, and one for a binding the database does not hold,
 * come back undefined for the caller to send on their own. One beat per
 * session: two on one row would be written once.
 */
export async function heartbeatBatch(
  db: Database,
  inputs: readonly HeartbeatInput[],
): Promise<(BeatAnswer | undefined)[]> {
  const records = inputs.map((input, n) => ({
    n,
    session_id: input.fence.sessionId,
    attempt_id: input.fence.attemptId,
    lease_epoch: input.fence.leaseEpoch,
    execution_generation: input.fence.executionGeneration,
    auth_revision: input.fence.authRevision,
    reported_state: input.attemptState,
    beat_now: input.now.toISOString(),
    lease_ttl_ms: input.leaseTtlMs,
    credential_ttl_ms: input.credentialTtlMs,
    persisted_at: input.transcript?.persistedAt?.toISOString() ?? null,
    mirror_error: (input.transcript?.mirrorError ?? null) !== null,
  }));
  const j = columnFence("j");
  const ms = (value: SQL) => sql`${value} * interval '1 millisecond'`;
  const rank = (state: SQL) =>
    sql`COALESCE(CASE ${state} ${sql.join(
      Object.entries(ATTEMPT_PHASE_ORDER).map(
        ([phase, order]) => sql`WHEN ${phase} THEN ${sql.raw(String(order))}`,
      ),
      sql` `,
    )} END, -1)`;
  const current = sql`CASE WHEN beat_clock."a_state" = 'allocated' THEN 'starting' ELSE beat_clock."a_state" END`;
  const reported = sql`beat_clock.reported_state`;
  const wrote = sql`EXISTS (SELECT 1 FROM beat WHERE beat.attempt_id = j.attempt_id)`;
  const statement = sql`
    WITH beat_input AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb) AS i(
        n integer, session_id uuid, attempt_id text, lease_epoch integer,
        execution_generation integer, auth_revision integer,
        reported_state text, beat_now timestamptz,
        lease_ttl_ms double precision, credential_ttl_ms double precision,
        persisted_at timestamptz, mirror_error boolean)
    ),
    fence_locked AS (
      -- In session order, the order the rows of every fenced write are
      -- taken in.
      SELECT beat_input.*,
        ${sessions.leaseEpoch} AS s_lease_epoch,
        ${sessions.executionGeneration} AS s_execution_generation,
        ${sessions.authRevision} AS s_auth_revision,
        ${sessions.admissionState} AS s_admission_state,
        ${attempts.leaseEpoch} AS a_lease_epoch,
        ${attempts.executionGeneration} AS a_execution_generation,
        ${attempts.authRevision} AS a_auth_revision,
        ${attempts.state} AS a_state,
        ${attempts.leaseExpiresAt} AS a_lease_expires_at,
        ${attempts.executionId} AS a_execution_id
      FROM beat_input
      INNER JOIN ${sessions} ON ${sessions.id} = beat_input.session_id
      INNER JOIN ${attempts} ON ${attempts.id} = beat_input.attempt_id
        AND ${attempts.sessionId} = ${sessions.id}
      ORDER BY ${sessions.id}
      FOR UPDATE OF ${sessions}, ${attempts} SKIP LOCKED
    ),
    beat_clock AS (
      SELECT fence_locked.*, clock_timestamp() AS beat_at FROM fence_locked
    ),
    beat_judged AS (
      SELECT beat_clock.*,
        ${lockedFenceVerdict(columnFence("beat_clock"), sql`beat_clock.beat_at`)} AS verdict,
        CASE WHEN ${rank(reported)} < 0 OR ${rank(current)} >= ${rank(reported)}
          THEN ${current} ELSE ${reported} END AS next_state
      FROM beat_clock
    ),
    beat AS (
      UPDATE ${attempts} SET
        "lease_expires_at" = GREATEST(${attempts.leaseExpiresAt}, clock_timestamp() + ${ms(sql`j.lease_ttl_ms`)}),
        "last_heartbeat_at" = GREATEST(${attempts.lastHeartbeatAt}, j.beat_now),
        "state" = j.next_state
      FROM beat_judged AS j
      WHERE j.verdict = 'ok' AND ${ownedAttempt(j)}
      RETURNING ${attempts.id} AS attempt_id,
        ${attempts.leaseExpiresAt} AS lease_expires_at
    ),
    transcript AS (
      UPDATE ${sessions} SET
        "last_transcript_persisted_at" = CASE WHEN j.persisted_at IS NULL
          THEN ${sessions.lastTranscriptPersistedAt}
          ELSE GREATEST(${sessions.lastTranscriptPersistedAt}, j.persisted_at) END,
        "checkpoint_pending_reason" = CASE WHEN j.mirror_error
          THEN 'mirror_error' ELSE ${sessions.checkpointPendingReason} END,
        "checkpoint_pending_attempt_id" = CASE WHEN j.mirror_error
          THEN j.attempt_id ELSE ${sessions.checkpointPendingAttemptId} END
      FROM beat_judged AS j
      WHERE ${fencedSession(j)} AND ${wrote}
        AND (j.persisted_at IS NOT NULL OR j.mirror_error)
      RETURNING ${sessions.id} AS session_id
    ),
    observed AS (
      UPDATE ${executions} SET
        "observed_at" = GREATEST(${executions.observedAt}, j.beat_now),
        "observed_state" = 'running'
      FROM beat_judged AS j
      WHERE ${executions.id} = j."a_execution_id" AND ${wrote}
        AND (${executions.observedState} IS DISTINCT FROM 'running'
          OR ${executions.observedAt} IS NULL
          OR ${executions.observedAt} < j.beat_now - ${ms(sql`j.lease_ttl_ms`)})
      RETURNING ${executions.id} AS execution_id
    ),
    renewed AS (
      UPDATE ${workerCredentials} SET
        "expires_at" = GREATEST(${workerCredentials.expiresAt}, clock_timestamp() + ${ms(sql`j.credential_ttl_ms`)})
      FROM beat_judged AS j
      WHERE ${workerCredentials.attemptId} = j.attempt_id
        AND ${workerCredentials.revokedAt} IS NULL
        AND ${wrote}
        AND ${workerCredentials.expiresAt} < j.beat_at + ${ms(sql`j.credential_ttl_ms / 2`)}
      RETURNING ${workerCredentials.attemptId} AS attempt_id
    )
    SELECT
      j.n,
      j.verdict,
      ${epochMs(sql`j.beat_at`)} AS at_ms,
      j."a_state",
      j."s_auth_revision",
      -- Read in this order, the writes lock their rows in the order every
      -- fenced write takes: attempt, session, execution, credentials.
      (SELECT ${epochMs(sql`beat.lease_expires_at`)} FROM beat
        WHERE beat.attempt_id = j.attempt_id) AS lease_ms,
      (SELECT count(*) FROM beat WHERE beat.attempt_id = j.attempt_id) AS beats,
      (SELECT count(*) FROM transcript
        WHERE transcript.session_id = j.session_id) AS transcripts,
      (SELECT count(*) FROM observed
        WHERE observed.execution_id = j."a_execution_id") AS observed,
      (SELECT count(*) FROM renewed
        WHERE renewed.attempt_id = j.attempt_id) AS renewed,
      CASE WHEN j.verdict <> 'ok' THEN false ELSE
        ${controlPending(j, sql`j."s_admission_state"`)}
      END AS control_pending
    FROM beat_judged AS j
    ORDER BY j.n
  `;
  const rows = rowsOf<BeatRow & { n: number }>(
    await bounded(db, HEARTBEAT_BATCH_STATEMENT_MS, statement),
  );
  const answers: (BeatAnswer | undefined)[] = inputs.map(() => undefined);
  for (const row of rows) {
    const input = inputs[row.n];
    if (input !== undefined) answers[row.n] = answered(db, input, row);
  }
  return answers;
}

// What one beat's row says, once the statement that wrote it has committed.
function answered(
  db: Database,
  input: HeartbeatInput,
  row: BeatRow,
): BeatAnswer {
  if (row.verdict !== "ok") return { outcome: row.verdict };
  if (Number(row.beats) !== 1 || row.lease_ms === null) {
    return new Error(`Fenced attempt write affected ${row.beats} rows`);
  }
  const transcriptWritten =
    (input.transcript?.persistedAt ?? null) !== null ||
    (input.transcript?.mirrorError ?? null) !== null;
  if (transcriptWritten && Number(row.transcripts) !== 1) {
    return new Error(
      `Fenced session transcript write affected ${row.transcripts} rows`,
    );
  }
  const at = parseDbNow(row.at_ms);
  const leaseExpiresAt = parseDbNow(row.lease_ms);
  const reported = ATTEMPT_PHASE_ORDER[input.attemptState] ?? -1;
  const previous =
    ATTEMPT_PHASE_ORDER[row.a_state === "allocated" ? "starting" : row.a_state];
  // A stopping worker beats `draining` and then waits for the answer to the
  // nextInput it has out: that poll is told now, not at its next interval.
  // After the renewal has landed, neither part of it nor waited for: a
  // notification that cannot be raised costs the lease and this beat's
  // answer nothing, and the poll's interval is what covers one that is
  // missed.
  if (input.attemptState === "draining" && reported > (previous ?? -1)) {
    void notifyAfterCommit(db, "session_events", input.fence.sessionId).catch(
      () => {},
    );
  }
  return {
    outcome: "ok",
    leaseExpiresAt,
    leaseRemainingMs: leaseRemainingMs(leaseExpiresAt, at),
    authRevision: Number(row.s_auth_revision),
    controlPending: row.control_pending === true,
  };
}
