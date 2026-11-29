import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import * as schema from "@werft-ai/db";
import {
  type ReportingComponent,
  reportComponentAddresses,
} from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";

/** How often the interfaces are read: a network joined is told about this soon. */
const WATCH_MS = 1_000;
/** A report is sent again this often, changed or not, so its row stays read. */
const REPEAT_MS = 30_000;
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
 * whenever they change, and every 30 seconds. The API holds them all off an
 * upstream registered as on the internal network, where the process's name
 * answers with one of them alone. A report that fails is told once and
 * tried again; until one lands the API opens nothing private.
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
  // What the last report that landed said, and when the next is due.
  let sent: string | null = null;
  let due = Number.NEGATIVE_INFINITY;
  let sending = false;
  let failing = false;

  async function look(): Promise<void> {
    if (sending) return;
    const addresses = [...new Set(interfaces())].sort();
    const spelled = addresses.join(",");
    // After a failure nothing is sent until the pause is over, changed or
    // not; otherwise a change is sent at once.
    if (now() < due && (failing || spelled === sent)) return;
    sending = true;
    try {
      await deps.report({ instanceId, addresses });
      sent = spelled;
      failing = false;
      due = now() + repeatMs;
    } catch (error) {
      if (!failing) deps.failed(error);
      failing = true;
      due = now() + retryMs;
    } finally {
      sending = false;
    }
  }

  void look();
  const timer = setInterval(() => void look(), deps.watchMs ?? WATCH_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

/**
 * The reports of a role that serves no request of its own (the scheduler,
 * the reconciler, Slack), written to the database on one connection kept
 * for it. `stop` ends the reports and the connection.
 */
export function startRoleAddressReports(
  component: ReportingComponent,
  databaseUrl: string,
  logger: StructuredLogger,
): { stop: () => Promise<void> } {
  const pool = createEnforcedPool(
    databaseUrl,
    logger,
    `${component}-addresses`,
    JOB_POOL_TIMEOUTS,
    { max: 1 },
  );
  const db = drizzle(pool, { schema });
  const reports = startAddressReports({
    report: async (report) => {
      await reportComponentAddresses(db, { component, ...report });
    },
    failed: (error) =>
      logger.warn(
        "Own addresses not reported; the API registers and grants nothing private while it cannot tell them",
        { error: error instanceof Error ? error.message : String(error) },
      ),
  });
  return {
    stop: async () => {
      reports.stop();
      await pool.end();
    },
  };
}
