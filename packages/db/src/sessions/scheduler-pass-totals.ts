import {
  SCHEDULER_PASS_DURATION_BUCKETS,
  type SchedulerPassPhase,
  type SchedulerPassRecord,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { schedulerPassTotals } from "../schema.ts";

export type SchedulerPassTotals = {
  completed: number;
  more: number;
  failed: number;
  durationSeconds: number;
  /** `durationLe[i]` counts the passes within `SCHEDULER_PASS_DURATION_BUCKETS[i]` s. */
  durationLe: number[];
  launches: number;
  reconciled: number;
  idleStops: number;
  workspacesScanned: number;
  phaseSeconds: Record<SchedulerPassPhase, number>;
  lastPassEndAt: Date;
};

const t = schedulerPassTotals;

/** Adds one pass to the totals; the first pass ever makes the row. */
export async function recordSchedulerPass(
  db: Database,
  pass: SchedulerPassRecord,
): Promise<void> {
  const seconds = pass.durationMs / 1_000;
  await db
    .insert(t)
    .values({
      completed: pass.outcome === "completed" ? 1 : 0,
      more: pass.outcome === "more" ? 1 : 0,
      failed: pass.outcome === "failed" ? 1 : 0,
      durationSeconds: seconds,
      durationLe: SCHEDULER_PASS_DURATION_BUCKETS.map((bound) =>
        seconds <= bound ? 1 : 0,
      ),
      launches: pass.launches,
      reconciled: pass.reconciled,
      idleStops: pass.idleStops,
      workspacesScanned: pass.workspacesScanned,
      reconcileSeconds: pass.phaseMs.reconcile / 1_000,
      makeRoomSeconds: pass.phaseMs.make_room / 1_000,
      fillSeconds: pass.phaseMs.fill / 1_000,
      workspacesSeconds: pass.phaseMs.workspaces / 1_000,
      lastPassEndAt: sql`now()`,
    })
    .onConflictDoUpdate({
      target: t.id,
      set: {
        completed: sql`${t.completed} + excluded.completed`,
        more: sql`${t.more} + excluded.more`,
        failed: sql`${t.failed} + excluded.failed`,
        durationSeconds: sql`${t.durationSeconds} + excluded.duration_seconds`,
        durationLe: sql`ARRAY(
          SELECT coalesce(stored, 0) + coalesce(pass, 0)
          FROM unnest(${t.durationLe}, excluded.duration_le)
            WITH ORDINALITY AS u(stored, pass, i)
          ORDER BY i)`,
        launches: sql`${t.launches} + excluded.launches`,
        reconciled: sql`${t.reconciled} + excluded.reconciled`,
        idleStops: sql`${t.idleStops} + excluded.idle_stops`,
        workspacesScanned: sql`${t.workspacesScanned} + excluded.workspaces_scanned`,
        reconcileSeconds: sql`${t.reconcileSeconds} + excluded.reconcile_seconds`,
        makeRoomSeconds: sql`${t.makeRoomSeconds} + excluded.make_room_seconds`,
        fillSeconds: sql`${t.fillSeconds} + excluded.fill_seconds`,
        workspacesSeconds: sql`${t.workspacesSeconds} + excluded.workspaces_seconds`,
        lastPassEndAt: sql`greatest(${t.lastPassEndAt}, excluded.last_pass_end_at)`,
      },
    });
}

/** The totals, or null before any pass wrote them (or an older scheduler runs). */
export async function readSchedulerPassTotals(
  db: Database,
): Promise<SchedulerPassTotals | null> {
  const [row] = await db.select().from(t).limit(1);
  if (row === undefined) return null;
  return {
    completed: Number(row.completed),
    more: Number(row.more),
    failed: Number(row.failed),
    durationSeconds: Number(row.durationSeconds),
    durationLe: SCHEDULER_PASS_DURATION_BUCKETS.map((_, i) =>
      Number(row.durationLe[i] ?? 0),
    ),
    launches: Number(row.launches),
    reconciled: Number(row.reconciled),
    idleStops: Number(row.idleStops),
    workspacesScanned: Number(row.workspacesScanned),
    phaseSeconds: {
      reconcile: Number(row.reconcileSeconds),
      make_room: Number(row.makeRoomSeconds),
      fill: Number(row.fillSeconds),
      workspaces: Number(row.workspacesSeconds),
    },
    lastPassEndAt: row.lastPassEndAt,
  };
}
