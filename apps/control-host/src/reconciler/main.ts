import type * as schema from "@werft-ai/db";
import {
  announceLapsedInputWaits,
  createPostgresConversationCalls,
  createPostgresSessionCleanup,
  createPostgresTaskCloses,
  createPostgresTaskProposalMessages,
  createPostgresTaskProposalStore,
  type Database,
  deleteExpiredWebSessions,
  expireAuthzDecisions,
  expireEgressDenials,
  expireOverdueInterrupts,
  expireOverdueTerminations,
  expireParkedGroups,
  expireToolCallAudits,
  parkDueRequests,
  projectToolCalls,
  pruneChannelSummaryHistory,
  purgeEndedAuthAttemptWindows,
  purgeExpiredEnvStart,
  purgeExpiredSlackChannelMembers,
  purgeFailedSlackInboundPayloads,
  purgeJudgmentBuffer,
  purgeUnknownSlackSourceMarks,
  reconcileAgentOwnership,
  reconcileExpiredLeases,
  reconcileOverdueInterrupts,
  reconcileProviderExchanges,
  remindParkedGroups,
  settleEndedAttemptExchanges,
  settleExpiredJudgmentExchanges,
  syncHandOffClosing,
  unknownBudgetByAccount,
} from "@werft-ai/db";
import { SEQUENTIAL_ROLE_POOL_MAX } from "@werft-ai/db/pool";
import {
  expireTaskProposals,
  INTERRUPT_RECEIPT_DEADLINE_MS,
  INTERRUPT_SETTLE_DEADLINE_MS,
  InstallationConfigUnavailableError,
  type SessionCleanupApplied,
  TERMINATE_DEADLINE_MS,
} from "@werft-ai/platform";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { queueDatabaseUrl } from "../database-url.ts";
import { withRoleDatabase } from "../job-database.ts";
import { judgmentBufferDiskBytesFromEnv } from "../judgment-buffer-disk.ts";
import { roleLogger } from "../role-logger.ts";
import { installationConfigOf } from "../wiring/installation-config.ts";
import {
  runDeadUnknownBudgetSettle,
  runUnknownBudgetReport,
  settleDeadUnknownIn,
} from "./budget-unknown.ts";
import { runConversationCallReconciler } from "./conversation-calls.ts";
import { runEndedAttemptExchangeSettle } from "./ended-attempt-exchanges.ts";
import { runJudgmentExchangeSettle } from "./judgment-exchanges.ts";
import { runProviderExchangeReconciler } from "./provider-exchanges.ts";
import {
  type ReconcilerLogger,
  type ReconcilerRun,
  reconcilerSettings,
  runReconciler,
} from "./reconcile.ts";
import {
  runSessionForkCopy,
  sessionForkCopyOver,
} from "./session-fork-copy.ts";
import { runTaskProposalExpiry } from "./task-proposal-expiry.ts";

// Measured on 18M events (packages/db/bench/tool-calls.ts, deleted in
// 06c9dc351; read it at 06c9dc351^): a batch of results alone took 4s at
// 20,000 and up to 99s while backfill writes piled up. The pass (60s,
// PASS_LOOP_ROLES.reconciler) must also fit this budget plus the last batch's statements, each cut at
// the job pool's 10s.
const TOOL_CALL_BATCH_SIZE = 5_000;
const TOOL_CALL_BUDGET_MS = 10_000;
// Sign-in keys can be made faster than one batch a pass deletes.
const AUTH_ATTEMPT_PURGE_BUDGET_MS = 2_000;

const PASS_SETTINGS = ["RECONCILER_DRY_RUN"] as const;

/** The named variables that are set; an unset one stays absent, not undefined. */
function setVariables<K extends string>(
  environment: NodeJS.ProcessEnv,
  names: readonly K[],
): { [name in K]?: string } {
  const set: { [name in K]?: string } = {};
  for (const name of names) {
    const value = environment[name];
    if (value !== undefined) set[name] = value;
  }
  return set;
}

export async function main(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const databaseUrl = queueDatabaseUrl(environment);
  const logger = roleLogger(environment);
  await withRoleDatabase(
    "reconciler",
    databaseUrl,
    logger,
    async ({ db }) => {
      await reconcileOnce(db, environment, logger);
      // Before the ledger's pass, so a call it settles is not first logged
      // as expired unsettled.
      await runEndedAttemptExchangeSettle({
        environment: setVariables(environment, PASS_SETTINGS),
        logger,
        settle: (options) => settleEndedAttemptExchanges(db, options),
      });
      await runJudgmentExchangeSettle({
        environment: setVariables(environment, PASS_SETTINGS),
        logger,
        settle: (options) => settleExpiredJudgmentExchanges(db, options),
      });
      await runProviderExchangeReconciler({
        environment: setVariables(environment, PASS_SETTINGS),
        logger,
        reconcile: (options) => reconcileProviderExchanges(db, options),
      });
      const conversationCalls = createPostgresConversationCalls(db);
      await runConversationCallReconciler({
        environment: setVariables(environment, PASS_SETTINGS),
        logger,
        releaseExpired: (options) => conversationCalls.releaseExpired(options),
        timeOutStale: (options) => conversationCalls.timeOutStale(options),
        markUnknown: (options) => conversationCalls.markUnknown(options),
        unknownByAgent: (options) => conversationCalls.unknownByAgent(options),
      });
      await runDeadUnknownBudgetSettle({
        environment: setVariables(environment, PASS_SETTINGS),
        logger,
        settle: settleDeadUnknownIn(db),
      });
      await runUnknownBudgetReport({
        environment: {},
        logger,
        unknownByAccount: (limit) => unknownBudgetByAccount(db, limit),
      });
      await runTaskProposalExpiry({
        logger,
        dryRun: reconcilerSettings(setVariables(environment, PASS_SETTINGS))
          .dryRun,
        closedPerPass: () =>
          installationConfigOf(db, logger).get(
            "task_proposals_closed_per_pass",
          ),
        expire: (options) =>
          expireTaskProposals({
            ...options,
            store: createPostgresTaskProposalStore(db),
            messages: createPostgresTaskProposalMessages(db),
          }),
      });
      // Last: it may spend its whole budget on one large object.
      await runSessionForkCopy({
        logger,
        dryRun: reconcilerSettings(setVariables(environment, PASS_SETTINGS))
          .dryRun,
        ...sessionForkCopyOver(db, environment, logger),
      });
    },
    { max: SEQUENTIAL_ROLE_POOL_MAX },
  );
}

/**
 * The pass's cleanup of sessions long unused, by the period the installation
 * saved, read once a pass. A pass that cannot read it skips the step: it
 * tells, lets go and deletes nothing, and writes no summary line.
 */
export function sessionCleanupStep(
  db: Database,
  logger: Pick<ReconcilerLogger, "warn">,
): () => Promise<SessionCleanupApplied | null> {
  return async () => {
    let periodDays: number;
    try {
      periodDays = await installationConfigOf(db, logger).get(
        "session_cleanup_after_days",
      );
    } catch (error) {
      if (!(error instanceof InstallationConfigUnavailableError)) throw error;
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
): Promise<ReconcilerRun> {
  const diskBytes = judgmentBufferDiskBytesFromEnv(environment);
  return runReconciler({
    environment: setVariables(environment, [
      "HEARTBEAT_TTL_SEC",
      ...PASS_SETTINGS,
    ]),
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
    announceInputReturns: (options) => announceLapsedInputWaits(db, options),
    expireDecisions: (options) => expireAuthzDecisions(db, options),
    expireToolAudits: (options) => expireToolCallAudits(db, options),
    expireEgressDenials: (options) => expireEgressDenials(db, options),
    deleteExpiredWebSessions: (options) =>
      deleteExpiredWebSessions(db, options),
    purgeExpiredEnvStart: (options) => purgeExpiredEnvStart(db, options),
    purgeFailedSlackInboundPayloads: (options) =>
      purgeFailedSlackInboundPayloads(db, options),
    purgeJudgmentBuffer: (options) =>
      purgeJudgmentBuffer(db, { ...options, diskBytes }),
    purgeSlackSourceMarks: (options) =>
      purgeUnknownSlackSourceMarks(db, options),
    pruneChannelSummaryHistory: (options) =>
      pruneChannelSummaryHistory(db, options),
    purgeSlackChannelMembers: (options) =>
      purgeExpiredSlackChannelMembers(db, options),
    purgeAuthAttemptWindows: (options) =>
      purgeEndedAuthAttemptWindows(db, {
        ...options,
        budgetMs: AUTH_ATTEMPT_PURGE_BUDGET_MS,
      }),
    syncHandOffClosing: (options) => syncHandOffClosing(db, options),
    applyTaskTimeRules: (limit) =>
      createPostgresTaskCloses(db).applyTimeRules(limit),
    applySessionCleanup: sessionCleanupStep(db, logger),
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
