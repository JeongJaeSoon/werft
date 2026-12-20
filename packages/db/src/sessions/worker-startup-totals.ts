import { WORKER_START_KINDS, type WorkerStartKind } from "@werft-ai/contracts";
import type { WorkerStartupStore } from "@werft-ai/platform";
import { type AnyColumn, and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, workerLaunches, workerStartupTotals } from "../schema.ts";
import { acquireFence } from "./fence.ts";

/**
 * Upper bounds of the worker-startup histogram, in seconds: a reused
 * checkout is ready in about a second, a restore of a large workspace or a
 * Pod waiting for its image takes minutes.
 */
export const WORKER_STARTUP_BUCKETS = [
  0.5, 1, 2.5, 5, 10, 20, 30, 60, 120, 300,
] as const;

export const WORKER_STARTUP_PHASES = ["launch", "workspace", "engine"] as const;
export type WorkerStartupPhase = (typeof WORKER_STARTUP_PHASES)[number];

export type WorkerStartupPhaseTotals = {
  count: number;
  seconds: number;
  /** `le[i]` counts the startups within `WORKER_STARTUP_BUCKETS[i]` s. */
  le: number[];
};

export type WorkerStartupTotals = {
  startKind: WorkerStartKind;
  startups: number;
  phases: Record<WorkerStartupPhase, WorkerStartupPhaseTotals>;
};

const t = workerStartupTotals;

const within = (seconds: number | null) =>
  WORKER_STARTUP_BUCKETS.map((bound) =>
    seconds !== null && seconds <= bound ? 1 : 0,
  );

const addArrays = (column: AnyColumn, name: string) =>
  sql`ARRAY(
    SELECT coalesce(stored, 0) + coalesce(added, 0)
    FROM unnest(${column}, ${sql.raw(`excluded.${name}`)})
      WITH ORDINALITY AS u(stored, added, i)
    ORDER BY i)`;

/**
 * The time from a launch's slot to the attempt's claim, both stamped by the
 * database; null when the launch row is gone or its stamps run backwards.
 */
async function launchSeconds(
  tx: Database,
  attemptId: string,
): Promise<number | null> {
  const [row] = await tx
    .select({
      seconds: sql<
        number | null
      >`extract(epoch FROM ${attempts.startedAt} - ${workerLaunches.slotReservedAt})::float8`,
    })
    .from(attempts)
    .innerJoin(
      workerLaunches,
      and(
        eq(workerLaunches.executionId, attempts.executionId),
        eq(workerLaunches.claimedAttemptId, attempts.id),
      ),
    )
    .where(eq(attempts.id, attemptId));
  const seconds = row?.seconds ?? null;
  return seconds === null || seconds < 0 ? null : Number(seconds);
}

export function createPostgresWorkerStartups(db: Database): WorkerStartupStore {
  return {
    record: (fence, report) =>
      db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return { outcome: fenced.outcome };
        const launch = await launchSeconds(tx, fence.attemptId);
        const workspace = report.workspaceMs / 1_000;
        const engine = report.engineMs / 1_000;
        await tx
          .insert(t)
          .values({
            startKind: report.startKind,
            startups: 1,
            launchCount: launch === null ? 0 : 1,
            launchSeconds: launch ?? 0,
            launchLe: within(launch),
            workspaceSeconds: workspace,
            workspaceLe: within(workspace),
            engineSeconds: engine,
            engineLe: within(engine),
          })
          .onConflictDoUpdate({
            target: t.startKind,
            set: {
              startups: sql`${t.startups} + excluded.startups`,
              launchCount: sql`${t.launchCount} + excluded.launch_count`,
              launchSeconds: sql`${t.launchSeconds} + excluded.launch_seconds`,
              launchLe: addArrays(t.launchLe, "launch_le"),
              workspaceSeconds: sql`${t.workspaceSeconds} + excluded.workspace_seconds`,
              workspaceLe: addArrays(t.workspaceLe, "workspace_le"),
              engineSeconds: sql`${t.engineSeconds} + excluded.engine_seconds`,
              engineLe: addArrays(t.engineLe, "engine_le"),
            },
          });
        return { outcome: "ok" };
      }),
  };
}

const bucketsOf = (le: readonly (number | null)[]) =>
  WORKER_STARTUP_BUCKETS.map((_, i) => Number(le[i] ?? 0));

/** The totals by start kind, in WORKER_START_KINDS order; none before any report. */
export async function readWorkerStartupTotals(
  db: Database,
): Promise<WorkerStartupTotals[]> {
  const rows = await db.select().from(t);
  return rows
    .map((row) => {
      const startups = Number(row.startups);
      return {
        startKind: row.startKind,
        startups,
        phases: {
          launch: {
            count: Number(row.launchCount),
            seconds: Number(row.launchSeconds),
            le: bucketsOf(row.launchLe),
          },
          workspace: {
            count: startups,
            seconds: Number(row.workspaceSeconds),
            le: bucketsOf(row.workspaceLe),
          },
          engine: {
            count: startups,
            seconds: Number(row.engineSeconds),
            le: bucketsOf(row.engineLe),
          },
        },
      };
    })
    .sort(
      (a, b) =>
        WORKER_START_KINDS.indexOf(a.startKind) -
        WORKER_START_KINDS.indexOf(b.startKind),
    );
}
