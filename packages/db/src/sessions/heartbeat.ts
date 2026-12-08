import type { HeartbeatInput, HeartbeatResult } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { fromDbNow, parseDbNow } from "../db-clock.ts";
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

/**
 * The whole heartbeat as one statement: the fence is judged on the rows the
 * lock returned and on the clock read after it, as acquireFence judges it,
 * the writes follow under that lock, and the control hint is read in the
 * same statement. The lock wait is the connection's own lock_timeout, or,
 * over connections without one, a transaction's that bounds it the same.
 */
export async function heartbeat(
  db: Database,
  input: HeartbeatInput,
  lockWait: "connection" | "transaction" = "connection",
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
  const draining = sql.join(
    DRAINING_STATES.map((name) => sql`${name}`),
    sql`, `,
  );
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
      -- A hint: the worker's pendingControl poll is what actually hands
      -- anything over.
      CASE WHEN beat_judged.verdict <> 'ok' THEN false ELSE
        beat_judged."s_admission_state" IN (${draining})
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
        )
      END AS control_pending
    FROM beat_judged
  `;
  const [row] = rowsOf<BeatRow>(
    lockWait === "connection"
      ? await db.execute(statement)
      : await db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
          return tx.execute(statement);
        }),
  );
  if (!row) return { outcome: "stale_epoch" };
  if (row.verdict !== "ok") return { outcome: row.verdict };
  if (Number(row.beats) !== 1 || row.lease_ms === null) {
    throw new Error(`Fenced attempt write affected ${row.beats} rows`);
  }
  if (transcriptSets.length > 0 && Number(row.transcripts) !== 1) {
    throw new Error(
      `Fenced session transcript write affected ${row.transcripts} rows`,
    );
  }
  const at = parseDbNow(row.at_ms);
  const leaseExpiresAt = parseDbNow(row.lease_ms);
  const previous =
    ATTEMPT_PHASE_ORDER[row.a_state === "allocated" ? "starting" : row.a_state];
  // A stopping worker beats `draining` and then waits for the answer to the
  // nextInput it has out: that poll is told now, not at its next interval.
  // After the renewal has landed, neither part of it nor waited for: a
  // notification that cannot be raised costs the lease and this beat's
  // answer nothing, and the poll's interval is what covers one that is
  // missed.
  if (input.attemptState === "draining" && reported > (previous ?? -1)) {
    void notifyAfterCommit(db, "session_events", fence.sessionId).catch(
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
