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

/**
 * Every address a process reported within `withinMs`, by the database's
 * clock: a process that stopped reporting may still hold its addresses.
 */
export async function reportedComponentAddresses(
  db: Database,
  withinMs: number,
): Promise<string[]> {
  const rows = await db
    .select({ addresses: installationComponentAddresses.addresses })
    .from(installationComponentAddresses)
    .where(gt(installationComponentAddresses.reportedAt, ago(withinMs)));
  return [...new Set(rows.flatMap((row) => row.addresses))];
}

/** Drops the rows nothing reads any more: unreported for `olderThanMs`. */
export async function forgetComponentAddresses(
  db: Database,
  olderThanMs: number,
): Promise<void> {
  await db
    .delete(installationComponentAddresses)
    .where(lt(installationComponentAddresses.reportedAt, ago(olderThanMs)));
}
