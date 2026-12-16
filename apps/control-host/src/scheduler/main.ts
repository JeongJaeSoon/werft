import {
  createPostgresSchedulerStore,
  recordExecutionSeats,
} from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import {
  LAUNCH_STARTS_AT_ONCE,
  messageOf,
  runScheduler,
  type SchedulerRunSummary,
} from "@werft-ai/platform";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import { withRoleDatabase } from "../job-database.ts";
import {
  PASS_DEGRADED_EXIT,
  PASS_LOOP_ROLES,
  PASS_SKIPPED_EXIT,
  type PassAnswer,
} from "../pass-loop/loop.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { schedulerBackendFor } from "./backend.ts";
import { schedulerConfigFromEnv, stopDeadlineMsOf } from "./config.ts";
import { latchOnConnectionLoss } from "./connection-latch.ts";
import { proxyRefusalNotice } from "./proxy-refusal.ts";
import { QUOTA_PREFLIGHT_MARKER_ENV } from "./quota-preflight.ts";

/**
 * The pass lock's client, one for the pass's own statements, and one for
 * each start out at the provider at once (see the connection budget in the
 * self-hosting database reference).
 */
export const SCHEDULER_ROLE_POOL_MAX = 1 + 1 + LAUNCH_STARTS_AT_ONCE;

/**
 * One scheduling pass (`main.ts scheduler --once`); the scheduler role runs
 * it under the pass loop. This is the only process that holds the execution
 * backend's credentials (the Docker socket, or the Kubernetes ServiceAccount);
 * workers never see them. `stop` ends the pass at its next safe point.
 */
export async function main(
  environment: NodeJS.ProcessEnv = process.env,
  options: { stop?: AbortSignal } = {},
): Promise<SchedulerRunSummary> {
  const config = schedulerConfigFromEnv(environment);
  const logger = createLogger({ level: config.logLevel });
  // The pass-lock client comes out of this pool too, so a frozen database
  // fails the lock query as well instead of holding the pass open.
  return withRoleDatabase(
    "scheduler",
    config.databaseUrl,
    logger,
    async ({ db, pool }) => {
      const { backend, preflight } = await schedulerBackendFor(
        config.execution,
        environment,
        logger,
      );
      const installationConfig = installationConfigOf(db, logger);
      const workspaceGcMinAgeSec = () =>
        installationConfig.get("workspace_gc_min_age_sec");
      // The API runs its line by this row, not by the scheduler's env. A
      // write that fails leaves the API on the last row, or on the default;
      // this pass still runs under its own count.
      await recordExecutionSeats(db, config.limits.executionSeats).catch(
        (error: unknown) => {
          logger.warn("Execution seats not recorded", {
            error: messageOf(error),
          });
        },
      );
      const latch = latchOnConnectionLoss(
        createPostgresSchedulerStore(db, {
          connectForLock: () => pool.connect(),
          logger,
          sessionBudget: installationConfig.sessionBudget,
        }),
        (error) => {
          logger.error(
            "Database connection lost; failing the rest of the pass",
            {
              error: messageOf(error),
            },
          );
        },
      );
      const store = latch.store;
      await preflight({
        logger,
        quotaMarker: environment[QUOTA_PREFLIGHT_MARKER_ENV],
        // Listed digests are unique: `image` is retracted only when all are.
        probeQuota: !config.retractedImages.some(
          ({ image }) => image === config.image,
        ),
        store,
        workspaceTtls: installationConfig.workspaceTtls,
        workspaceGcMinAgeSec,
      });
      const summary = await runScheduler({
        backend,
        drainDeadlineMs: config.drainDeadlineMs,
        image: config.image,
        ...(config.imageRuntime === undefined
          ? {}
          : { imageRuntime: config.imageRuntime }),
        olderImages: config.olderImages,
        retractedImages: config.retractedImages,
        engineOfKind: (kind) =>
          installedDescriptors.find((descriptor) => descriptor.kind === kind)
            ?.checkpointEngine,
        logger,
        // How long a pass launches for follows from the loop's interval.
        passIntervalMs: PASS_LOOP_ROLES.scheduler.intervalSec * 1000,
        proxyRefusalNotice,
        resources: config.resources,
        workerLimits: installationConfig.workerLimits,
        workerIdleSec: () => installationConfig.get("worker_idle_sec"),
        slotLimit: config.slotLimit,
        ownerSharePercent: () =>
          installationConfig.get("queue_owner_share_percent"),
        longWork: installationConfig.longWork,
        turnYield: installationConfig.turnYield,
        stopDeadlineMs: stopDeadlineMsOf(config.execution),
        store,
        workspaceTtls: installationConfig.workspaceTtls,
        workspaceGcMinAgeSec,
        ...(options.stop === undefined ? {} : { stop: options.stop }),
      });
      // The pass records a lost connection against each execution it was
      // reconciling and can still come back with a summary; the database being
      // gone is the process's failure, not theirs.
      const lost = latch.lost();
      if (lost !== undefined) throw lost;
      return summary;
    },
    { max: SCHEDULER_ROLE_POOL_MAX },
  );
}

/**
 * Non-zero when the pass left work undone, so the pass loop notices. A pass
 * that found the lock held did nothing and says so (PASS_SKIPPED_EXIT). One
 * that did everything it could but left a session it cannot help this pass
 * says that instead (PASS_DEGRADED_EXIT), unless something else
 * failed too.
 */
export function exitCodeFor(summary: SchedulerRunSummary): number {
  if (summary.skipped) return PASS_SKIPPED_EXIT;
  if (
    summary.failedLaunches.length > 0 ||
    summary.imageUnresolved ||
    summary.imagesRefused.length > 0 ||
    summary.killFailed.length > 0 ||
    // A network that could be neither removed nor repaired is a leaked
    // address pool or a worker without egress; both need someone to look.
    summary.networkScanFailed ||
    summary.networksFailed.length > 0 ||
    summary.orphansUnresolved.length > 0 ||
    summary.reclaimFailed.length > 0 ||
    summary.reconcileFailed.length > 0 ||
    summary.settingsUnread ||
    // A GC fault, not a GC judgement: `workspacesUnresolved` is deliberate
    // and stays out of this, but a scan or a removal that threw means disk
    // is being left behind for a reason nobody has looked at.
    summary.workspaceScanFailed ||
    summary.workspacesFailed.length > 0
  ) {
    return 1;
  }
  // A launch waiting out its backoff is one that is failing; one given up
  // on failed its session's input; so did a session out of replacements.
  // Each is one session's trouble, kept in the database, that a restart of
  // this loop would not fix.
  return summary.launchesBackingOff.length > 0 ||
    summary.launchesQuarantined.length > 0 ||
    summary.replacementsExhausted.length > 0
    ? PASS_DEGRADED_EXIT
    : 0;
}

/**
 * What the pass answers the loop: its exit code, and whether it stopped
 * launching at its time with sessions still in line, so the loop runs the
 * next pass at once.
 */
export function answerFor(summary: SchedulerRunSummary): PassAnswer {
  return { code: exitCodeFor(summary), more: summary.moreToLaunch };
}
