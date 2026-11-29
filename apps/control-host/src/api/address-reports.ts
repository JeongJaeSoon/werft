import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import * as schema from "@werft-ai/db";
import {
  type ReportingComponent,
  reportComponentAddresses,
} from "@werft-ai/db";
import { createEnforcedPool } from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

/**
 * How often the interfaces are read: an address taken on a network joined
 * while running is unknown to the API for this long and the report's way.
 */
const WATCH_MS = 250;
/**
 * A report is sent again this often, changed or not: the API takes a
 * process for running while its last report is under 45 seconds old.
 */
const REPEAT_MS = 10_000;
/** The wait after a report that failed. */
const RETRY_MS = 5_000;

/** Every address this host answers on. */
export function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((entries) =>
    (entries ?? []).map((entry) => entry.address),
  );
}

/**
 * Tells `report` every interface address of this process: at once, again
 * whenever they change, and every 10 seconds. The API holds them all off an
 * upstream registered as on the internal network, where the process's name
 * answers with one of them alone. A report that fails is told once and
 * tried again after a pause, or at once when the addresses change. The id
 * a process reports under is made here, at random, and goes nowhere but
 * into its reports.
 */
export function startAddressReports(deps: {
  report: (report: {
    instanceId: string;
    addresses: readonly string[];
  }) => Promise<void>;
  failed: (error: unknown) => void;
  interfaces?: () => readonly string[];
  watchMs?: number;
  repeatMs?: number;
  retryMs?: number;
  now?: () => number;
}): { stop: () => void } {
  const instanceId = randomUUID();
  const interfaces = deps.interfaces ?? interfaceAddresses;
  const now = deps.now ?? (() => performance.now());
  const repeatMs = deps.repeatMs ?? REPEAT_MS;
  const retryMs = deps.retryMs ?? RETRY_MS;
  // What the last report tried said, landed or not, and when the next is
  // due: the same addresses wait for it, changed ones do not.
  let tried: string | null = null;
  let due = Number.NEGATIVE_INFINITY;
  let sending = false;
  let failing = false;
  let stopped = false;

  async function look(): Promise<void> {
    if (sending || stopped) return;
    let addresses: string[];
    try {
      addresses = [...new Set(interfaces())].sort();
    } catch (error) {
      // Read again at the next tick; whatever they are then is sent.
      if (!failing) deps.failed(error);
      failing = true;
      tried = null;
      return;
    }
    const spelled = addresses.join(",");
    if (spelled === tried && now() < due) return;
    sending = true;
    tried = spelled;
    try {
      await deps.report({ instanceId, addresses });
      failing = false;
      due = now() + repeatMs;
    } catch (error) {
      if (!failing) deps.failed(error);
      failing = true;
      due = now() + retryMs;
    } finally {
      sending = false;
    }
    // Addresses that changed while this one was on its way go out now.
    void look();
  }

  void look();
  const timer = setInterval(() => void look(), deps.watchMs ?? WATCH_MS);
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/**
 * A pool for the address reports alone: they take no connection of the pool
 * the process does its other work on, so nothing that holds one of those
 * waits for another. Small statements: a slow database holds one for 2
 * seconds of connecting and 3 of the query at most.
 */
export function createAddressPool(
  databaseUrl: string,
  logger: StructuredLogger,
  name: string,
  max: number,
): Pool {
  return createEnforcedPool(
    databaseUrl,
    logger,
    name,
    { connectMs: 2_000, statementMs: 2_000, queryMs: 3_000 },
    { max },
  );
}

/**
 * The reports of a role that serves no request of its own (the scheduler,
 * the reconciler, Slack), written to the database on one connection kept
 * for it. `stop` ends the reports and the connection, waiting no longer
 * on a report under way than the pool holds one.
 */
export function startRoleAddressReports(
  component: ReportingComponent,
  databaseUrl: string,
  logger: StructuredLogger,
): { stop: () => Promise<void> } {
  const pool = createAddressPool(
    databaseUrl,
    logger,
    `${component}-addresses`,
    1,
  );
  const db = drizzle(pool, { schema });
  const reports = startAddressReports({
    report: async (report) => {
      await reportComponentAddresses(db, { component, ...report });
    },
    failed: (error) =>
      logger.warn(
        "Own addresses not reported; the API registers and grants nothing private while it cannot tell them",
        // The name alone: a failed query's message spells out what it was
        // given, the instance id among it.
        { error: error instanceof Error ? error.name : "error" },
      ),
  });
  return {
    stop: async () => {
      reports.stop();
      await pool.end();
    },
  };
}
