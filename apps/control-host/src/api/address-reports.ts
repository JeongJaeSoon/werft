import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import {
  type INSPECTED_COMPONENT,
  type ReportingComponent,
  reportComponentAddresses,
} from "@werft-ai/db/component-addresses";
import { createEnforcedPool } from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import type { StructuredLogger } from "@werft-ai/observability";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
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
 * not land, where the receiver may be starting: before any report has
 * landed, or after one has when the receiver is away. Until a report lands
 * again its row ages, and once it is too old the API holds everything
 * private closed for this process, and public endpoints wait too: it is
 * tried again soon, a second apart at most.
 */
export const FIRST_RETRY_MS = [250, 500, 1_000] as const;
/**
 * How long a run of failures is tried again soon; after it, every
 * `RETRY_MS`, so that many processes whose receiver stays away do not
 * keep asking it every second.
 */
export const FIRST_RETRY_FOR_MS = 60_000;
/**
 * Each soon wait is up to this share shorter or longer, at random, so that
 * processes started together do not ask together.
 */
export const FIRST_RETRY_JITTER = 0.25;

/**
 * How long to wait after the `failures`-th report in a row that did not
 * land, `failingMs` after the first of them: a short wait while `soon`
 * and the run is young, else the pause. Never longer than `retryMs`.
 * `random` is in [0, 1).
 */
export function retryWait(
  failures: number,
  failingMs: number,
  soon: boolean,
  retryMs: number = RETRY_MS,
  random: () => number = Math.random,
): number {
  if (!soon || failingMs >= FIRST_RETRY_FOR_MS) return retryMs;
  const index = Math.min(Math.max(failures, 1), FIRST_RETRY_MS.length) - 1;
  const base = FIRST_RETRY_MS[index] ?? retryMs;
  const spread = 1 - FIRST_RETRY_JITTER + 2 * FIRST_RETRY_JITTER * random();
  return Math.min(Math.round(base * spread), retryMs);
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
 * tried again, at once when the addresses change, and soon: the database
 * it fails on may be starting or restarting. The id
 * a process reports under is made here, at random, and goes nowhere but
 * into its reports.
 *
 * `stop` ends them with one last report that says this process stopped: the
 * API then holds its addresses off as before and no longer takes its row
 * for whatever answers at them next. It is the caller's to call as the stop
 * is asked for, not after everything else has ended: a process killed
 * first has said nothing, and its row stands for 45 seconds. So does one
 * whose last report did not land, which `unsaid` is told.
 *
 * `interfaces` may be awaited where the addresses are another's, asked of
 * what holds them: one read at a time, and one that answers after the stop
 * is not reported.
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
  interfaces?: () => readonly string[] | Promise<readonly string[]>;
  watchMs?: number;
  repeatMs?: number;
  retryMs?: number;
  now?: () => number;
  random?: () => number;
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
  let reading = false;
  // The report on its way, settled either way.
  let under: Promise<void> = Promise.resolve();
  let failing = false;
  // Reports in a row that did not land since the last that did, and when
  // the first of them settled.
  let failures = 0;
  let failingSince = 0;
  // Whether any report was written: until one is, there is no row.
  let landed = false;
  let stopped = false;
  let stopping: Promise<void> | null = null;
  // Each retry is woken on time; the watch only ticks every quarter second.
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function look(): Promise<void> {
    if (sending || reading || stopped) return;
    let addresses: string[];
    try {
      let read = interfaces();
      if (read instanceof Promise) {
        reading = true;
        read = await read.finally(() => {
          reading = false;
        });
        // The stop's word is the last under this id.
        if (stopped) return;
      }
      addresses = [...new Set(read)].sort();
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
      if (failures === 0) failingSince = now();
      failures += 1;
      due =
        now() +
        retryWait(failures, now() - failingSince, true, retryMs, deps.random);
      clearTimeout(retry);
      // Rounded up: a timer may wake a fraction early, before it is due.
      retry = setTimeout(() => void look(), Math.ceil(due - now()) + 1);
      retry.unref();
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
        clearTimeout(retry);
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
 * same stop. With `inspect`, the reports are not of this process: they are
 * what it reads of the containers that report nothing, under a component
 * of their own. `db` is that connection, for other small statements of the
 * process; it takes none once `stop` is called.
 */
export function startRoleAddressReports(
  component: ReportingComponent | typeof INSPECTED_COMPONENT,
  databaseUrl: string,
  logger: StructuredLogger,
  inspect?: { read: () => Promise<readonly string[]>; watchMs: number },
): { db: NodePgDatabase<typeof schema>; stop: () => Promise<void> } {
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
        inspect === undefined
          ? "Own addresses not reported; the API registers and grants nothing private while it cannot tell them"
          : "The addresses of the containers that report none were not read or not reported; the API registers and grants nothing private while it cannot tell them",
        // The name alone: a failed query's message spells out what it was
        // given, the instance id among it.
        { error: error instanceof Error ? error.name : "error" },
      ),
    unsaid: (error) => logger.warn(STOP_UNSAID, { error: nameOf(error) }),
    ...(inspect === undefined
      ? {}
      : { interfaces: inspect.read, watchMs: inspect.watchMs }),
  });
  let stopping: Promise<void> | null = null;
  return {
    db,
    stop: () => {
      stopping ??= reports.stop().then(() => pool.end());
      return stopping;
    },
  };
}
