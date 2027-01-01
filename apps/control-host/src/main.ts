// The control host's one executable
//
//   bun run src/main.ts <api|metrics>
//   bun run src/main.ts <scheduler|reconciler|slack> [--once|--health|--alive|--serve]
//   bun run src/main.ts reconciler --once --dry-run
//   bun run src/main.ts admin bootstrap-owner --email <address> --out <file>
//   bun run src/main.ts admin set-primary-owner --email <address>
//
// The role is named, never defaulted, so a container runs what its command
// says. `scheduler`, `reconciler` and `slack` are services: a supervised loop
// running passes in a child (pass-loop/). `--once` is one pass, `--serve` is
// the loop's child, and `--health` judges the status file the loop writes.
// `--alive` is for a probe that restarts: as `--health`, but it also passes
// while the passes wait for the API (PASS_WAITING_EXIT).
// Each role module is imported only when chosen: a process reads and
// validates only its own role's settings, and only the scheduler ever loads
// an execution backend.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Database } from "@werft-ai/db";
import {
  printError,
  type StructuredLogger,
  startProcess,
} from "@werft-ai/observability";
import { queueDatabaseUrl } from "./database-url.ts";
import type {
  PassAnswer,
  PassLoopLogger,
  PassLoopRoleName,
  PassWakeup,
} from "./pass-loop/loop.ts";
import type { PassWakeListener } from "./pass-loop/wake.ts";
import { LOG_SERVICES, onStopSignals } from "./role-start.ts";

const ROLES = ["api", "metrics", "scheduler", "reconciler", "slack"] as const;
const MODES = ["--once", "--health", "--alive", "--serve"] as const;
type Role = (typeof ROLES)[number];
type Mode = (typeof MODES)[number] | undefined;

const USAGE =
  "usage: bun run src/main.ts <api|metrics> | <scheduler|reconciler|slack> [--once|--health|--alive|--serve] | reconciler --once --dry-run";

function parse(
  args: readonly string[],
): { role: Role; mode: Mode; dryRun: boolean } | string {
  const [role, mode, ...rest] = args;
  if (!(ROLES as readonly (string | undefined)[]).includes(role)) {
    return `${USAGE} (got ${role ?? "nothing"})`;
  }
  // One reconciler pass that writes nothing, whatever the console says.
  const dryRun =
    role === "reconciler" &&
    mode === "--once" &&
    rest.length === 1 &&
    rest[0] === "--dry-run";
  if (rest.length > 0 && !dryRun) return `${USAGE} (got ${args.join(" ")})`;
  if (mode === undefined) return { role: role as Role, mode, dryRun };
  if (
    role === "api" ||
    role === "metrics" ||
    !(MODES as readonly string[]).includes(mode)
  ) {
    return `${USAGE} (got ${args.join(" ")})`;
  }
  return { role: role as Role, mode: mode as Mode, dryRun };
}

// `admin <command>`: an operator's one-shot command (cli/admin.ts), not a role.
if (process.argv[2] === "admin") {
  startProcess({ service: LOG_SERVICES.cli });
  const { runAdmin } = await import("./cli/admin.ts");
  process.exit(await runAdmin(process.argv.slice(3)));
}

const parsed = parse(process.argv.slice(2));
if (typeof parsed === "string") {
  printError(parsed);
  process.exit(2);
}
const { role, mode, dryRun } = parsed;
// Before any role module loads: a logger made at its top names the role too.
startProcess({ service: LOG_SERVICES[role] });
const telemetry = await roleTelemetry();
/** How long an exit waits for the last lines to reach the api. */
const TELEMETRY_CLOSE_MS = 1_000;

if (role === "api") {
  const { removedTimerSettingsWarning } = await import(
    "@werft-ai/contracts/settings"
  );
  const ignored = removedTimerSettingsWarning(process.env);
  if (ignored !== undefined) {
    const { createLogger } = await import("@werft-ai/observability");
    createLogger().warn(ignored, {});
  }
  // Serves until a signal stops it (api/shutdown.ts).
  await import("./api/server.ts");
} else if (role === "metrics") {
  const { serveMetrics } = await import("./metrics/server.ts");
  serveMetrics();
} else if (mode === "--health" || mode === "--alive") {
  const { checkHealth } = await import("./pass-loop/health.ts");
  const { PASS_LOOP_ROLES } = await import("./pass-loop/loop.ts");
  const { healthy, reason } = await checkHealth(
    process.env,
    PASS_LOOP_ROLES[role],
    new Date(),
    mode === "--alive" ? "alive" : "healthy",
  );
  (healthy ? console.log : printError)(reason);
  process.exitCode = healthy ? 0 : 1;
} else if (mode === "--once") {
  let stop: AbortSignal | undefined;
  if (role === "scheduler") {
    // A signal stops the pass at its next safe point, the checks it makes
    // for a lost pass lock, so no reservation starts after it; a second one
    // is the default and ends the process.
    const controller = new AbortController();
    onStopSignals(
      (name) =>
        controller.abort(new Error(`${name} received; the pass stopped early`)),
      { once: true },
    );
    stop = controller.signal;
  }
  const { code } = await passOrWait(() => runOnce(role, stop, dryRun));
  process.exitCode = code;
  const { PASS_WAITING_EXIT, WAITING_REASON } = await import(
    "./pass-loop/loop.ts"
  );
  // The loop says it for its own passes; here nothing else would.
  if (code === PASS_WAITING_EXIT) {
    printError(`nothing was done: ${WAITING_REASON}`);
  }
  await telemetry?.close(TELEMETRY_CLOSE_MS);
} else if (mode === "--serve") {
  const { servePasses } = await import("./pass-loop/loop.ts");
  servePasses((stop) => passOrWait(() => runOnce(role, stop)), {
    stopsAtSafePoint: role === "scheduler",
    beforeExit: async () => telemetry?.close(TELEMETRY_CLOSE_MS),
  });
} else {
  process.exitCode = await supervise(role);
  await telemetry?.close(TELEMETRY_CLOSE_MS);
}

/** Null for the api, which sends its own, and for a run that writes nothing. */
async function roleTelemetry() {
  if (
    role === "api" ||
    role === "metrics" ||
    mode === "--health" ||
    mode === "--alive" ||
    dryRun
  )
    return null;
  const { startRoleTelemetry } = await import("./wiring/role-telemetry.ts");
  return startRoleTelemetry(LOG_SERVICES[role], process.env);
}

/** A pass that did nothing for want of the API's deletions is no failure. */
async function passOrWait(
  pass: () => Promise<PassAnswer>,
): Promise<PassAnswer> {
  const { DeletionsNotReplayedError } = await import("./job-database.ts");
  const { PASS_WAITING_EXIT } = await import("./pass-loop/loop.ts");
  try {
    return await pass();
  } catch (error) {
    if (error instanceof DeletionsNotReplayedError) {
      return { code: PASS_WAITING_EXIT };
    }
    throw error;
  }
}

async function runOnce(
  role: PassLoopRoleName,
  stop: AbortSignal | undefined,
  dryRun = false,
): Promise<PassAnswer> {
  if (role === "reconciler") {
    // No SIGTERM handler: every write is a transaction re-judged under row
    // locks, so ending the pass anywhere loses nothing.
    const { main } = await import("./reconciler/main.ts");
    await main(process.env, { dryRun });
    return { code: 0 };
  }
  if (role === "slack") {
    // No SIGTERM handler either: an event claimed by a pass that ends early
    // is claimed again once its lease runs out.
    const { slackRoleStartup } = await import("./slack/role.ts");
    const { main, servedPass } = await import("./slack/main.ts");
    // Every pass, the loop's or one run by hand, passes the startup gate.
    await slackRoleStartup(process.env);
    await (mode === "--serve" ? servedPass : main)(process.env, telemetry);
    return { code: 0 };
  }
  const { answerFor, main } = await import("./scheduler/main.ts");
  return answerFor(await main(process.env, stop === undefined ? {} : { stop }));
}

async function supervise(role: PassLoopRoleName): Promise<number> {
  const {
    PASS_LOOP_ROLES,
    PassWakeup: Wakeup,
    passLoopConfigFromEnv,
    runPassLoop,
  } = await import("./pass-loop/loop.ts");
  const { createLogger, logFormatFromEnv, logLevelFromEnv } = await import(
    "@werft-ai/observability"
  );
  const config = passLoopConfigFromEnv(process.env, PASS_LOOP_ROLES[role]);
  // Every pass child logs at this level; a typo stops the loop here, once.
  const level = logLevelFromEnv(process.env.LOG_LEVEL);
  logFormatFromEnv(process.env.LOG_FORMAT);
  let passEnv: Record<string, string> | undefined;
  let everyImageRetracted = false;
  let checkNodes: ((logger: PassLoopLogger) => Promise<void>) | undefined;
  let inspect: {
    read: () => Promise<readonly string[]>;
    watchMs: number;
  } | null = null;
  let startIsolationChecks:
    | ((
        db: Database,
        logger: StructuredLogger,
      ) => { stop: () => Promise<void> } | null)
    | undefined;
  let wakeDatabaseUrl: string | undefined;
  let startupWarnings: string[] = [];
  // The passes would refuse a bad setting one by one; refuse it here, once.
  if (role === "scheduler") {
    const { schedulerConfigFromEnv, schedulerEnvWarnings } = await import(
      "./scheduler/config.ts"
    );
    startupWarnings = schedulerEnvWarnings(process.env);
    const { QUOTA_PREFLIGHT_MARKER_ENV, quotaOffNoteOf } = await import(
      "./scheduler/quota-preflight.ts"
    );
    const { databaseUrl, execution, image, resources, retractedImages } =
      schedulerConfigFromEnv(process.env);
    wakeDatabaseUrl = databaseUrl;
    const { ptraceScopeWarningFor } = await import(
      "./scheduler/ptrace-scope.ts"
    );
    const ptrace = ptraceScopeWarningFor(execution);
    if (ptrace !== undefined) startupWarnings.push(ptrace);
    everyImageRetracted = retractedImages.some(
      (retracted) => retracted.image === image,
    );
    // The first pass of every loop probes the workspace quota afresh.
    const marker = `${config.statusFile}.quota-verified`;
    await rm(marker, { force: true });
    await rm(quotaOffNoteOf(marker), { force: true });
    passEnv = { [QUOTA_PREFLIGHT_MARKER_ENV]: marker };
    const { nodeCapacityCheckFor } = await import(
      "./scheduler/node-capacity.ts"
    );
    checkNodes = nodeCapacityCheckFor(process.env, execution, resources);
    const { INSPECT_WATCH_MS, inspectedReaderFor } = await import(
      "./scheduler/inspected-addresses.ts"
    );
    const read = inspectedReaderFor(process.env, execution);
    inspect = read === null ? null : { read, watchMs: INSPECT_WATCH_MS };
    const checks = await import("./scheduler/isolation-checks.ts");
    startIsolationChecks = (db, logger) =>
      // A check Pod runs the worker image, and a retracted one runs nowhere.
      everyImageRetracted
        ? null
        : checks.startIsolationChecks({
            db,
            environment: process.env,
            execution,
            image,
            logger,
          });
  } else if (role === "slack") {
    const { slackRoleStartup } = await import("./slack/role.ts");
    await slackRoleStartup(process.env);
    wakeDatabaseUrl = queueDatabaseUrl(process.env);
  } else {
    queueDatabaseUrl(process.env);
  }
  const logger = createLogger({ level });
  // Once per loop, not per pass: the settings do not change under it.
  for (const warning of startupWarnings) logger.warn(warning, {});
  if (everyImageRetracted) {
    logger.error(
      "Every worker image in WORKER_IMAGES is retracted: no session launches until an unretracted image is listed; sessions with a checkpoint stop as runtime_retired",
      {},
    );
  }
  await checkNodes?.(logger);
  const { removedTimerSettingsWarning } = await import(
    "@werft-ai/contracts/settings"
  );
  const ignored = removedTimerSettingsWarning(process.env);
  if (ignored !== undefined) logger.warn(ignored, {});
  if (role === "slack") {
    const { slackApiUrlWarnings } = await import("./api/slack-config.ts");
    for (const warning of slackApiUrlWarnings(process.env)) {
      logger.warn(warning, {});
    }
  }
  // Every address of this process, for the API to hold off a private
  // upstream: its name answers with one of them alone.
  const { startRoleAddressReports } = await import("./api/address-reports.ts");
  const ownReports = startRoleAddressReports(
    role,
    queueDatabaseUrl(process.env),
    logger,
  );
  // And, where the deployment names them, every address of the containers
  // that say nothing themselves, read from the daemon this scheduler holds.
  const inspectedReports =
    inspect === null
      ? null
      : startRoleAddressReports(
          "inspected",
          queueDatabaseUrl(process.env),
          logger,
          inspect,
        );
  // On the reports' connection: both send a small statement now and then.
  const isolationChecks = startIsolationChecks?.(ownReports.db, logger);
  const addressReports = {
    stop: async () => {
      await Promise.all([
        ownReports.stop(),
        inspectedReports?.stop(),
        isolationChecks?.stop(),
      ]);
    },
  };
  let wakeup: PassWakeup | undefined;
  let wakeListener: PassWakeListener | undefined;
  if (wakeDatabaseUrl !== undefined) {
    // A person waits on the Slack role: it gathers wakes for as long as those
    // of one commit take, and those that come later while its pass runs.
    wakeup = role === "slack" ? new Wakeup(10) : new Wakeup();
    wakeListener = await passWakeListener(
      role,
      wakeDatabaseUrl,
      wakeup,
      logger,
    );
    // A first connect that fails retries in the background meanwhile.
    void wakeListener.start();
  }
  const shutdown = new AbortController();
  onStopSignals(
    (name) => {
      if (!shutdown.signal.aborted) {
        logger.info(`${name} received; stopping the ${role} loop`);
      }
      shutdown.abort();
      // Said now, not once the loop has ended: a pass that outlives the
      // stop's grace would take the word with it, and the row this process
      // leaves would stand for whatever takes its address.
      void addressReports.stop();
    },
    { once: false },
  );
  const name = {
    scheduler: "Scheduler",
    reconciler: "Reconciler",
    slack: "Slack",
  }[role];
  logger.info(`${name} loop started`, {
    interval_ms: config.intervalMs,
    kill_grace_ms: config.killGraceMs,
    max_consecutive_failures: config.maxConsecutiveFailures,
    pass_timeout_ms: config.passTimeoutMs,
    status_file: config.statusFile,
  });
  try {
    return await runPassLoop({
      name,
      command: [
        process.execPath,
        "run",
        join(import.meta.dir, "main.ts"),
        role,
        "--serve",
      ],
      ...(passEnv === undefined ? {} : { env: passEnv }),
      config,
      logger,
      signal: shutdown.signal,
      ...(wakeup === undefined ? {} : { wakeup }),
    });
  } finally {
    wakeup?.close();
    await wakeListener?.close();
    await addressReports.stop();
  }
}

async function passWakeListener(
  role: PassLoopRoleName,
  databaseUrl: string,
  wakeup: PassWakeup,
  logger: PassLoopLogger,
) {
  const { PassWakeListener, wakeSchedulerOn } = await import(
    "./pass-loop/wake.ts"
  );
  const { channel, onNotice } =
    role === "scheduler"
      ? {
          channel: (await import("@werft-ai/db/scheduler-wake"))
            .SCHEDULER_WAKE_CHANNEL,
          onNotice: wakeSchedulerOn(wakeup),
        }
      : {
          channel: (await import("@werft-ai/db/slack-wake")).SLACK_WAKE_CHANNEL,
          onNotice: () => wakeup.wake(),
        };
  return new PassWakeListener(databaseUrl, {
    channel,
    applicationName: `werft:${role}-listen`,
    onNotice,
    onListening: () => wakeup.wake(),
    logger,
  });
}
