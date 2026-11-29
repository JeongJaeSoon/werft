import { eq, gt, lt, sql } from "drizzle-orm";

import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { installationComponentAddresses } from "../schema.ts";

/** The components that say what their own addresses are. */
export const REPORTING_COMPONENTS = [
  "api",
  "egress-proxy",
  "scheduler",
  "reconciler",
  "slack",
] as const;
export type ReportingComponent = (typeof REPORTING_COMPONENTS)[number];

/** The most addresses one report holds; a host with more has not reported. */
export const MAX_REPORTED_ADDRESSES = 1024;

const ago = (ms: number) =>
  sql`clock_timestamp() - ${ms}::double precision * interval '1 millisecond'`;

/**
 * Writes what one running process says its interface addresses are, in
 * place of what it said before. The row is the instance's own: an id held
 * by another component is left as it was, and false comes back. No other
 * row is read or written, so a report never takes an address off what
 * another process reported.
 */
export async function reportComponentAddresses(
  db: Database,
  report: {
    instanceId: string;
    component: ReportingComponent;
    addresses: readonly string[];
  },
): Promise<boolean> {
  const addresses = [...report.addresses];
  const written = await db
    .insert(installationComponentAddresses)
    .values({
      instanceId: report.instanceId,
      component: report.component,
      addresses,
      reportedAt: DB_NOW,
    })
    .onConflictDoUpdate({
      target: installationComponentAddresses.instanceId,
      set: { addresses, reportedAt: DB_NOW },
      setWhere: eq(installationComponentAddresses.component, report.component),
    })
    .returning({ instanceId: installationComponentAddresses.instanceId });
  return written.length === 1;
}

/** What one process reported, and whether it is still reporting. */
export type ReportedAddresses = {
  addresses: readonly string[];
  /** Reported within `liveMs`: the process is the one running now. */
  live: boolean;
};

/**
 * What each process reported within `heldMs`, by the database's clock: a
 * process that stopped reporting may still hold its addresses. `live`
 * marks the ones heard from within `liveMs`, the shorter time: a row from
 * a process that is gone says nothing of the one now at its address.
 */
export async function reportedComponentAddresses(
  db: Database,
  times: { heldMs: number; liveMs: number },
): Promise<ReportedAddresses[]> {
  return db
    .select({
      addresses: installationComponentAddresses.addresses,
      live: sql<boolean>`${installationComponentAddresses.reportedAt} > ${ago(times.liveMs)}`,
    })
    .from(installationComponentAddresses)
    .where(gt(installationComponentAddresses.reportedAt, ago(times.heldMs)));
}

/** Drops the rows of processes that last reported over `olderThanMs` ago. */
export async function forgetComponentAddresses(
  db: Database,
  olderThanMs: number,
): Promise<void> {
  await db
    .delete(installationComponentAddresses)
    .where(lt(installationComponentAddresses.reportedAt, ago(olderThanMs)));
}
