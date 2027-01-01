import { CONVERSATION_TOPIC_SESSION_IDLE_MS } from "@werft-ai/contracts";
import {
  addUpModelCallDays,
  announceLapsedInputWaits,
  createPostgresAccessEnds,
  createPostgresConversationCalls,
  createPostgresConversationDeletion,
  createPostgresConversationRuntimeTokenStore,
  createPostgresLookAroundStops,
  createPostgresRoutinePausedLines,
  createPostgresRoutineProposalMessages,
  createPostgresRoutineProposalStarts,
  createPostgresSessionCleanup,
  createPostgresSlackOutboxStore,
  createPostgresSlackUninstallPurge,
  createPostgresTaskCloses,
  createPostgresTaskProposalMessages,
  createPostgresTaskProposalStore,
  createPostgresTopicSessionLedger,
  type Database,
  deleteDepartedTraces,
  deleteExpiredWebSessions,
  expireOverdueInterrupts,
  expireOverdueTerminations,
  expireParkedGroups,
  finishEarlierRecordDeletes,
  forgetRestartedNotes,
  interruptRevokedTurns,
  noteDatabaseInUse,
  parkDueRequests,
  processedSlackInboundPayloadPurge,
  projectToolCalls,
  pruneChannelSummaryHistory,
  purgeDepartedMemory,
  purgeEndedAuthAttemptWindows,
  purgeExpiredSlackChannelMembers,
  purgeFailedSlackInboundPayloads,
  purgeGitHubWebhookDeliveries,
  purgeJudgmentBuffer,
  purgeLateEditedTexts,
  purgeUnknownSlackSourceMarks,
  reconcileAgentOwnership,
  reconcileExpiredLeases,
  reconcileOverdueInterrupts,
  reconcileProviderExchanges,
  recordUnreportedModelCalls,
  releaseSharedTakeoverMarks,
  remindParkedGroups,
  runWaitWakes,
  settleEndedAttemptExchanges,
  settleExpiredJudgmentExchanges,
  settleSessionEndings,
  settleStaleStatuses,
  sweepSlackPostAuthors,
  syncHandOffClosing,
  unknownBudgetByAccount,
} from "@werft-ai/db";
import { settleWork } from "@werft-ai/db/github-work";
import { SEQUENTIAL_ROLE_POOL_MAX } from "@werft-ai/db/pool";
import type * as schema from "@werft-ai/db/schema";
import {
  collectNoticesOfReceipts,
  dropOldSystemNotices,
} from "@werft-ai/db/system-notices";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  expireTaskProposals,
  INTERRUPT_RECEIPT_DEADLINE_MS,
  INTERRUPT_SETTLE_DEADLINE_MS,
  InstallationConfigUnavailableError,
  type SessionCleanupApplied,
  stopIgnoredLookArounds,
  TERMINATE_DEADLINE_MS,
} from "@werft-ai/platform";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { purgeFailure, withDeletionRecords } from "../api/deletion-records.ts";
import { queueDatabaseUrl } from "../database-url.ts";
import { withRoleDatabase } from "../job-database.ts";
import { judgmentBufferDiskBytesFromEnv } from "../judgment-buffer-disk.ts";
import { roleLogger } from "../role-logger.ts";
import { cardTokenPurgeStep } from "../slack/card-token-purge.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import { createAuditExportStep } from "./audit-export.ts";
import {
  runDeadUnknownBudgetSettle,
  runUnknownBudgetReport,
  settleDeadUnknownIn,
} from "./budget-unknown.ts";
import { runConversationCallReconciler } from "./conversation-calls.ts";
import { runDepartedMembers } from "./departed-members.ts";
import { runEndedAttemptExchangeSettle } from "./ended-attempt-exchanges.ts";
import { runJudgmentExchangeSettle } from "./judgment-exchanges.ts";
import { runMemorySecretScan } from "./memory-secrets.ts";
import { runModelCallDays, runUnreportedModelCalls } from "./model-calls.ts";
import { runPendingDeletionRecords } from "./pending-deletion-records.ts";
import { runProviderExchangeReconciler } from "./provider-exchanges.ts";
import {
  type ReconcilerLogger,
  type ReconcilerRun,
  runReconciler,
} from "./reconcile.ts";
import { runRuntimeExpiry } from "./runtime-expiry.ts";
import { runSessionEndingPass } from "./session-endings.ts";
import {
  runSessionForkCopy,
  sessionForkCopyOver,
} from "./session-fork-copy.ts";
import { runSharedTakeoverRelease } from "./shared-takeover-release.ts";
import { runSystemNotices } from "./system-notices.ts";
import { runTaskProposalExpiry } from "./task-proposal-expiry.ts";
import { runWaitWakePass } from "./wait-wakes.ts";

// Measured on 18M events (packages/db/bench/tool-calls.ts, deleted in
// 06c9dc351; read it at 06c9dc351^): a batch of results alone took 4s at
// 20,000 and up to 99s while backfill writes piled up. The pass (60s,
// PASS_LOOP_ROLES.reconciler) must also fit this budget plus the last batch's statements, each cut at
// the job pool's 10s.
const TOOL_CALL_BATCH_SIZE = 5_000;
const TOOL_CALL_BUDGET_MS = 10_000;
// The rest are looked at in the next pass, the longest due first.
const SESSION_ENDINGS_A_PASS = 100;
// Sign-in keys can be made faster than one batch a pass deletes.
const AUTH_ATTEMPT_PURGE_BUDGET_MS = 2_000;
const EARLIER_DELETES_BUDGET_MS = 5_000;
// Kept between passes, which share a process: each goes on after the last.
const purgeProcessedPayloads = processedSlackInboundPayloadPurge({
  pageSize: 1_000,
  budgetMs: 2_000,
  restMs: 24 * 60 * 60_000,
});
const runAuditExport = createAuditExportStep();

/**
 * Whether this pass only reports: `--dry-run` makes it one whatever the
 * console says, and nothing turns a dry run off. Otherwise the console's
 * `reconciler_dry_run`, read once for the whole pass. While it cannot be
 * read this throws, before any step: the pass writes nothing and the loop
 * counts it failed.
 */
export async function passDryRun(
  db: Database,
  logger: Pick<ReconcilerLogger, "warn">,
  forced: boolean,
): Promise<boolean> {
  if (forced) return true;
  return installationConfigOf(db, logger).get("reconciler_dry_run");
}

export async function main(
  environment: NodeJS.ProcessEnv = process.env,
  options: { dryRun?: boolean } = {},
): Promise<void> {
  const databaseUrl = queueDatabaseUrl(environment);
  const logger = roleLogger(environment);
  await withRoleDatabase(
    "reconciler",
    databaseUrl,
    logger,
    ({ db }) =>
      reconcilerPass(db, environment, logger, options.dryRun === true),
    { max: SEQUENTIAL_ROLE_POOL_MAX },
  );
}

/**
 * Every step of one pass on `db`. A setting a step needs that cannot be read
 * skips only that step, and so does a failure to stop revoked turns; the
 * others run, and the pass then fails.
 */
export async function reconcilerPass(
  db: NodePgDatabase<typeof schema>,
  environment: NodeJS.ProcessEnv,
  logger: StructuredLogger,
  forcedDryRun: boolean,
  purgeProcessed = purgeProcessedPayloads,
): Promise<void> {
  const dryRun = await passDryRun(db, logger, forcedDryRun);
  const unread: { error?: InstallationConfigUnavailableError } = {};
  await reconcileOnce(db, environment, logger, dryRun, (error) => {
    unread.error = error;
  });
  // Before the passes that settle such calls, which take their rows away.
  await runUnreportedModelCalls({
    dryRun,
    logger,
    record: (options) => recordUnreportedModelCalls(db, options),
  });
  // Before the ledger's pass, so a call it settles is not first logged
  // as expired unsettled.
  await runEndedAttemptExchangeSettle({
    dryRun,
    logger,
    settle: (options) => settleEndedAttemptExchanges(db, options),
  });
  await runJudgmentExchangeSettle({
    dryRun,
    logger,
    settle: (options) => settleExpiredJudgmentExchanges(db, options),
  });
  await runProviderExchangeReconciler({
    dryRun,
    logger,
    reconcile: (options) => reconcileProviderExchanges(db, options),
  });
  const conversationCalls = createPostgresConversationCalls(db);
  await runConversationCallReconciler({
    dryRun,
    logger,
    releaseExpired: (options) => conversationCalls.releaseExpired(options),
    timeOutStale: (options) => conversationCalls.timeOutStale(options),
    markUnknown: (options) => conversationCalls.markUnknown(options),
    unknownByAgent: (options) => conversationCalls.unknownByAgent(options),
  });
  await runDeadUnknownBudgetSettle({
    dryRun,
    logger,
    settle: settleDeadUnknownIn(db),
  });
  await runUnknownBudgetReport({
    logger,
    unknownByAccount: (limit) => unknownBudgetByAccount(db, limit),
  });
  await runTaskProposalExpiry({
    logger,
    dryRun,
    closedPerPass: () =>
      installationConfigOf(db, logger).get("task_proposals_closed_per_pass"),
    expire: async (options) => {
      const tasks = await expireTaskProposals({
        ...options,
        store: createPostgresTaskProposalStore(db),
        messages: createPostgresTaskProposalMessages(db),
      });
      // A routine draft's proposal closes by the same pass, as many again.
      const routines = await expireTaskProposals({
        ...options,
        store: createPostgresRoutineProposalStarts(db),
        messages: createPostgresRoutineProposalMessages(db),
      });
      return {
        expired: [...tasks.expired, ...routines.expired],
        unclosed: [...tasks.unclosed, ...routines.unclosed],
      };
    },
    stopIgnored: (runIds) =>
      stopIgnoredLookArounds(
        {
          store: createPostgresLookAroundStops(db),
          paused: createPostgresRoutinePausedLines(
            db,
            createPostgresSlackOutboxStore(db),
          ),
          logger,
        },
        runIds,
      ),
  });
  // Recover a permission notification missed while an API replica was down.
  let unstopped: { error: unknown } | undefined;
  if (!dryRun) {
    try {
      await interruptRevokedTurns(db);
    } catch (error) {
      unstopped = { error };
      logger.error("Turns whose requester lost their right were not stopped", {
        error: String(error),
      });
    }
  }
  await runWaitWakePass({
    logger,
    dryRun,
    wake: async (onError) => {
      await forgetRestartedNotes(db);
      await settleWork(db);
      return runWaitWakes(
        db,
        await installationConfigOf(db, logger).sessionBudget(),
        onError,
      );
    },
  });
  await runSessionEndingPass({
    logger,
    dryRun,
    settle: (onError) =>
      settleSessionEndings(db, { limit: SESSION_ENDINGS_A_PASS, onError }),
  });
  await runSharedTakeoverRelease({
    logger,
    dryRun,
    release: () => releaseSharedTakeoverMarks(db),
  });
  await runSystemNotices({
    logger,
    dryRun,
    collect: (limit) => collectNoticesOfReceipts(db, limit),
    dropOld: (limit) => dropOldSystemNotices(db, limit),
  });
  await withDeletionRecords(logger, environment, (records) =>
    runDepartedMembers({
      logger,
      dryRun,
      ends: createPostgresAccessEnds(db),
      deleteTraces: () => deleteDepartedTraces(db),
      purgeMemory: () => purgeDepartedMemory(db, records),
    }),
  );
  await runRuntimeExpiry({
    logger,
    dryRun,
    store: createPostgresConversationRuntimeTokenStore(db),
  });
  if (!dryRun) {
    await createPostgresTopicSessionLedger(db).forgetIdle(
      new Date(Date.now() - CONVERSATION_TOPIC_SESSION_IDLE_MS),
    );
    await cardTokenPurgeStep(db, logger);
    await withDeletionRecords(logger, environment, async (records) => {
      await runPendingDeletionRecords({ db, logger, records });
      await noteDatabaseInUse(db);
      const deleted = await createPostgresConversationDeletion(db, records).run(
        (error) =>
          logger.warn(purgeFailure("Conversation deletion", error), {
            error: String(error),
          }),
      );
      if (Object.values(deleted).some((n) => n > 0)) {
        logger.info("Hidden conversations deleted", {
          finished_count: deleted.finished,
          waiting_count: deleted.waiting,
          failed_count: deleted.failed,
        });
      }
    });
    const finished = await finishEarlierRecordDeletes(db, {
      budgetMs: EARLIER_DELETES_BUDGET_MS,
      onFailure: (conversationId, error) =>
        logger.warn("What an earlier delete left was not deleted", {
          conversation_id: conversationId,
          error: String(error),
        }),
    });
    if (finished > 0) {
      logger.info("What earlier deletes of conversation records left deleted", {
        conversations: finished,
      });
    }
    try {
      const rows = await purgeProcessed(db);
      if (rows > 0) {
        logger.info("Payloads of processed Slack events cleared", { rows });
      }
    } catch (error) {
      logger.warn("Payloads of processed Slack events were not cleared", {
        error: String(error),
      });
    }
  }
  await runModelCallDays({
    dryRun,
    logger,
    addUp: (options) => addUpModelCallDays(db, options),
  });
  await runAuditExport({
    db,
    dryRun,
    enabled: () => installationConfigOf(db, logger).get("audit_export_enabled"),
    environment,
    logger,
  });
  await runMemorySecretScan({ db, dryRun, logger });
  // Last: it may spend its whole budget on one large object.
  await runSessionForkCopy({
    logger,
    dryRun,
    ...sessionForkCopyOver(db, environment, logger),
  });
  // After every step that could still run: the loop counts the pass failed.
  if (unread.error !== undefined) throw unread.error;
  if (unstopped !== undefined) throw unstopped.error;
}

/**
 * The pass's cleanup of sessions long unused, by the period the installation
 * saved, read once a pass. A pass that cannot read it skips the step: it
 * tells, lets go and deletes nothing, writes no summary line, and hands the
 * error to `onUnread` so the pass can fail once its other steps ran.
 */
export function sessionCleanupStep(
  db: Database,
  logger: Pick<ReconcilerLogger, "warn">,
  onUnread: (error: InstallationConfigUnavailableError) => void,
): () => Promise<SessionCleanupApplied | null> {
  return async () => {
    let periodDays: number;
    try {
      periodDays = await installationConfigOf(db, logger).get(
        "session_cleanup_after_days",
      );
    } catch (error) {
      if (!(error instanceof InstallationConfigUnavailableError)) throw error;
      onUnread(error);
      logger.warn(
        "Inactive session cleanup skipped: its setting cannot be read",
        {
          error: error.message,
          setting: error.key,
        },
      );
      return null;
    }
    return createPostgresSessionCleanup(db).apply(periodDays, (error) =>
      logger.warn("Inactive session cleanup failed for a session", {
        error: String(error),
      }),
    );
  };
}

/** One pass over `db`; every write in it is re-judged under row locks. */
export function reconcileOnce(
  db: NodePgDatabase<typeof schema>,
  environment: NodeJS.ProcessEnv,
  logger: ReconcilerLogger,
  dryRun: boolean,
  onSettingUnread: (error: InstallationConfigUnavailableError) => void = () =>
    undefined,
): Promise<ReconcilerRun> {
  const diskBytes = judgmentBufferDiskBytesFromEnv(environment);
  return runReconciler({
    dryRun,
    logger,
    reconcileLeases: (options) => reconcileExpiredLeases(db, options),
    reconcileInterrupts: (options) =>
      reconcileOverdueInterrupts(db, {
        ...options,
        deadlineMs: INTERRUPT_SETTLE_DEADLINE_MS,
      }),
    expireInterrupts: (options) =>
      expireOverdueInterrupts(db, {
        ...options,
        deadlineMs: INTERRUPT_RECEIPT_DEADLINE_MS,
        logger,
      }),
    expireTerminations: (options) =>
      expireOverdueTerminations(db, {
        ...options,
        deadlineMs: TERMINATE_DEADLINE_MS,
        logger,
      }),
    parkDue: (options) => parkDueRequests(db, options),
    expireParked: (options) => expireParkedGroups(db, options),
    remindParked: (options) => remindParkedGroups(db, options),
    settleStatuses: (options) =>
      settleStaleStatuses(db, {
        ...options,
        onError: (sessionId, error) =>
          logger.warn("Session status not settled", {
            session_id: sessionId,
            error: String(error),
          }),
      }),
    announceInputReturns: (options) => announceLapsedInputWaits(db, options),
    deleteExpiredWebSessions: (options) =>
      deleteExpiredWebSessions(db, options),
    purgeFailedSlackInboundPayloads: (options) =>
      purgeFailedSlackInboundPayloads(db, options),
    purgeJudgmentBuffer: (options) =>
      purgeJudgmentBuffer(db, { ...options, diskBytes }),
    purgeSlackSourceMarks: async (options) => ({
      ...(await purgeUnknownSlackSourceMarks(db, options)),
      texts: await purgeLateEditedTexts(db, options),
    }),
    sweepSlackPostAuthors: (options) => sweepSlackPostAuthors(db, options),
    pruneChannelSummaryHistory: (options) =>
      pruneChannelSummaryHistory(db, options),
    purgeSlackChannelMembers: (options) =>
      purgeExpiredSlackChannelMembers(db, options),
    purgeAuthAttemptWindows: (options) =>
      purgeEndedAuthAttemptWindows(db, {
        ...options,
        budgetMs: AUTH_ATTEMPT_PURGE_BUDGET_MS,
      }),
    purgeGitHubWebhookDeliveries: (options) =>
      purgeGitHubWebhookDeliveries(db, options),
    syncHandOffClosing: (options) => syncHandOffClosing(db, options),
    applyTaskTimeRules: (limit) =>
      createPostgresTaskCloses(db).applyTimeRules(limit),
    applySessionCleanup: sessionCleanupStep(db, logger, onSettingUnread),
    purgeSlackUninstalls: () =>
      withDeletionRecords(logger, environment, (records) =>
        createPostgresSlackUninstallPurge(db, records).run(
          new Date(),
          (error) =>
            logger.warn(purgeFailure("Removed Slack install purge", error), {
              error: String(error),
            }),
        ),
      ),
    overdueSlackUninstalls: () =>
      createPostgresSlackUninstallPurge(db, "disabled").overdue(new Date()),
    reconcileOwnership: (options) => reconcileAgentOwnership(db, options),
    projectToolCalls: () =>
      projectToolCalls(db, {
        batchSize: TOOL_CALL_BATCH_SIZE,
        budgetMs: TOOL_CALL_BUDGET_MS,
        // Logged as it happens: a pass the watchdog kills never reaches
        // the summary line.
        onTimeout: (size, retrySize) =>
          logger.info("Tool call batch timed out", {
            batch_size: size,
            retry_size: retrySize,
          }),
      }),
  });
}
