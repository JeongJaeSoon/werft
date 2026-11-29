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
/** The wait after a report that failed, once one has landed. */
export const RETRY_MS = 5_000;
/**
 * The waits after the first, second and later reports in a row that did
 * not land, while none has yet. Until one lands the API holds everything
 * private closed for this process, and the API is often still starting (this
 * process may be up first): it is tried again soon, a second apart at most.
 */
export const FIRST_RETRY_MS = [250, 500, 1_000] as const;

/**
 * How long to wait after the `failures`-th report in a row that did not
 * land: the pause once one has, and a short one before. Never longer than
 * `retryMs`.
 */
export function retryWait(
  failures: number,
  landed: boolean,
  retryMs: number = RETRY_MS,
): number {
  if (landed) return retryMs;
  const index = Math.min(Math.max(failures, 1), FIRST_RETRY_MS.length) - 1;
  return Math.min(FIRST_RETRY_MS[index] ?? retryMs, retryMs);
}

/** What a process logs when its last report, that it stopped, did not land. */
export const STOP_UNSAID =
  "Stop not reported; for up to 45 seconds this process's last report stands for whatever answers at its addresses";

const nameOf = (error: unknown): string =>
  error instanceof Error ? error.name : "error";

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
 * tried again, at once when the addresses change: soon while none has
 * landed, after a pause once one has. The id
 * a process reports under is made here, at random, and goes nowhere but
 * into its reports.
 *
 * `stop` ends them with one last report that says this process stopped: the
 * API then holds its addresses off as before and no longer takes its row
 * for whatever answers at them next. It is the caller's to call as the stop
 * is asked for, not after everything else has ended: a process killed
 * first has said nothing, and its row stands for 45 seconds. So does one
 * whose last report did not land, which `unsaid` is told.
 */
export function startAddressReports(deps: {
  report: (report: {
    instanceId: string;
    addresses: readonly string[];
    /** Only on the last report of a process on its way out. */
    stopped?: true;
  }) => Promise<void>;
  failed: (error: unknown) => void;
  unsaid?: (error: unknown) => void;
  interfaces?: () => readonly string[];
  watchMs?: number;
  repeatMs?: number;
  retryMs?: number;
  now?: () => number;
}): { stop: () => Promise<void> } {
  const instanceId = randomUUID();
  const interfaces = deps.interfaces ?? interfaceAddresses;
  const now = deps.now ?? (() => performance.now());
  const repeatMs = deps.repeatMs ?? REPEAT_MS;
  const retryMs = deps.retryMs ?? RETRY_MS;
  // What the last report tried said, landed or not, and when the next is
  // due: the same addresses wait for it, changed ones do not.
  let tried: string | null = null;
  let told: readonly string[] | null = null;
  let due = Number.NEGATIVE_INFINITY;
  let sending = false;
  // The report on its way, settled either way.
  let under: Promise<void> = Promise.resolve();
  let failing = false;
  // Reports in a row that did not land.
  let failures = 0;
  // Whether any report was written: until one is, there is no row.
  let landed = false;
  let stopped = false;
  let stopping: Promise<void> | null = null;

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
    told = addresses;
    const report = deps.report({ instanceId, addresses });
    under = report.then(
      () => undefined,
      () => undefined,
    );
    try {
      await report;
      landed = true;
      failing = false;
      failures = 0;
      due = now() + repeatMs;
    } catch (error) {
      if (!failing) deps.failed(error);
      failing = true;
      failures += 1;
      due = now() + retryWait(failures, landed, retryMs);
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
      stopping ??= (async () => {
        stopped = true;
        clearInterval(timer);
        // A report on its way is let land first; one written after this
        // word leaves it standing all the same.
        await under;
        // No report landed: there is no row to mark, and the word writes
        // none. A row keeps what it holds, whatever goes with the word.
        if (!landed || told === null) return;
        try {
          await deps.report({ instanceId, addresses: told, stopped: true });
        } catch (error) {
          // Unsaid, the row counts as running for 45 seconds more.
          deps.unsaid?.(error);
        }
      })();
      return stopping;
    },
  };
}

/**
 * A pool for the address reports alone: reading or writing them takes no
 * connection of the pool the process does its other work on. Small
 * statements: a slow database holds one for 2 seconds of connecting and 3
 * of the query at most.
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
 * for it. `stop` says the process stopped and ends the connection, waiting
 * no longer on a report than the pool holds one; called again, it is the
 * same stop.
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
    unsaid: (error) => logger.warn(STOP_UNSAID, { error: nameOf(error) }),
  });
  let stopping: Promise<void> | null = null;
  return {
    stop: () => {
      stopping ??= reports.stop().then(() => pool.end());
      return stopping;
    },
  };
}
