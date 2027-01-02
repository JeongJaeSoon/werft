import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";

import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  installationComponentAddresses,
  installationHostAddresses,
} from "../schema.ts";

/** The components that say what their own addresses are. */
export const REPORTING_COMPONENTS = [
  "api",
  "egress-proxy",
  "scheduler",
  "reconciler",
  "slack",
] as const;
export type ReportingComponent = (typeof REPORTING_COMPONENTS)[number];

/**
 * The component a scheduler reports under for the containers that say
 * nothing themselves: what it read of them from the container runtime.
 * Not one of `REPORTING_COMPONENTS`: no name answers with it, so its rows
 * add addresses to hold off and stand for no process at any of them.
 */
export const INSPECTED_COMPONENT = "inspected";

/** The most addresses one report holds; a host with more has not reported. */
export const MAX_REPORTED_ADDRESSES = 1024;

/**
 * How long the API reads a row for, and how long it takes one for a running
 * process. Held off for as long as a name's answer is remembered: a process
 * that stopped reporting may still hold its addresses. Counted as the
 * process running now for much less: a row left by one that ended without
 * saying so says nothing of the one now at its address, and for these 45
 * seconds it stands for it all the same. Four reports fit in it.
 */
export const COMPONENT_ADDRESS_TIMES = { heldMs: 5 * 60_000, liveMs: 45_000 };

const ago = (ms: number) =>
  sql`clock_timestamp() - ${ms}::double precision * interval '1 millisecond'`;

/**
 * Writes what one running process says its interface addresses are, in
 * place of what it said before. The row is the instance's own: an id held
 * by another component is left as it was, and false comes back. No other
 * row is read or written, so a report never takes an address off what
 * another process reported. `stopped` is a process's last word, on its way
 * out: it marks the row and changes nothing else of it, so what the process
 * last reported is held off for as long as it would have been, and the row
 * is no longer a running process's. The word is final: a report under the
 * same id written after it (one sent before it and written late) leaves
 * the mark. With no row of the id the word writes none, and false comes
 * back: to an API from before the mark, a row it made would be a process
 * that reported just now.
 */
export async function reportComponentAddresses(
  db: Database,
  report: {
    instanceId: string;
    component: ReportingComponent | typeof INSPECTED_COMPONENT;
    addresses: readonly string[];
    stopped?: boolean;
  },
): Promise<boolean> {
  if (report.stopped === true) {
    // The mark alone: the last report and its time stay as they are, and
    // an API from before the mark goes by that time as it did.
    const marked = await db
      .update(installationComponentAddresses)
      .set({ stoppedAt: DB_NOW })
      .where(
        and(
          eq(installationComponentAddresses.instanceId, report.instanceId),
          eq(installationComponentAddresses.component, report.component),
        ),
      )
      .returning({ instanceId: installationComponentAddresses.instanceId });
    return marked.length === 1;
  }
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
      // The mark, once there, is left: the process of this id stopped.
      set: { addresses, reportedAt: DB_NOW },
      setWhere: eq(installationComponentAddresses.component, report.component),
    })
    .returning({ instanceId: installationComponentAddresses.instanceId });
  return written.length === 1;
}

/** What one process reported, and whether it is still reporting. */
export type ReportedAddresses = {
  /** The component the process is of. */
  component: string;
  addresses: readonly string[];
  /**
   * Reported within `liveMs` and not as stopped: the process is the one
   * running now.
   */
  live: boolean;
};

/**
 * What each process reported within `heldMs`, by the database's clock: a
 * process that stopped reporting may still hold its addresses. `live`
 * marks the ones heard from within `liveMs`, the shorter time, that did
 * not say they stopped: a row from a process that is gone says nothing of
 * the one now at its address.
 */
export async function reportedComponentAddresses(
  db: Database,
  times: { heldMs: number; liveMs: number },
): Promise<ReportedAddresses[]> {
  return db
    .select({
      component: installationComponentAddresses.component,
      addresses: installationComponentAddresses.addresses,
      live: sql<boolean>`${and(
        gt(installationComponentAddresses.reportedAt, ago(times.liveMs)),
        isNull(installationComponentAddresses.stoppedAt),
      )}`,
    })
    .from(installationComponentAddresses)
    .where(gt(installationComponentAddresses.reportedAt, ago(times.heldMs)));
}

/**
 * Every egress proxy that may have run at some time since `since`, by the id
 * it reports under; one that went without a word among them.
 */
export async function egressProxiesSince(
  db: Database,
  since: Date,
): Promise<string[]> {
  const { instanceId, component, reportedAt, stoppedAt } =
    installationComponentAddresses;
  const rows = await db
    .select({ instanceId })
    .from(installationComponentAddresses)
    .where(
      and(
        eq(component, "egress-proxy"),
        gt(
          reportedAt,
          new Date(since.getTime() - COMPONENT_ADDRESS_TIMES.liveMs),
        ),
        or(isNull(stoppedAt), gt(stoppedAt, since)),
      ),
    );
  return rows.map((row) => row.instanceId);
}

/** An address one of the installation's own host names answered with. */
export type HostAddress = { host: string; address: string };

/** Writes that the names answered with these now, by the database's clock. */
export async function keepHostAddresses(
  db: Database,
  answered: readonly HostAddress[],
): Promise<void> {
  if (answered.length === 0) return;
  await db
    .insert(installationHostAddresses)
    .values(
      // In one order: two processes writing the same rows wait, never both.
      answered
        .map(({ host, address }) => ({ host, address, answeredAt: DB_NOW }))
        .sort(
          (a, b) =>
            a.host.localeCompare(b.host) || a.address.localeCompare(b.address),
        ),
    )
    .onConflictDoUpdate({
      target: [
        installationHostAddresses.host,
        installationHostAddresses.address,
      ],
      set: { answeredAt: DB_NOW },
    });
}

/** What the names answered any API process with within `withinMs`. */
export const recentHostAddresses = (
  db: Database,
  withinMs: number,
): Promise<HostAddress[]> =>
  db
    .select({
      host: installationHostAddresses.host,
      address: installationHostAddresses.address,
    })
    .from(installationHostAddresses)
    .where(gt(installationHostAddresses.answeredAt, ago(withinMs)));

/**
 * Drops the rows of processes that last reported, and of addresses a name
 * last answered with, over `olderThanMs` ago.
 */
export async function forgetComponentAddresses(
  db: Database,
  olderThanMs: number,
): Promise<void> {
  await db
    .delete(installationComponentAddresses)
    .where(lt(installationComponentAddresses.reportedAt, ago(olderThanMs)));
  await db
    .delete(installationHostAddresses)
    .where(lt(installationHostAddresses.answeredAt, ago(olderThanMs)));
}
