import type {
  AnnouncedInputReturn,
  ChannelSummaryHistoryPrune,
  JudgmentBufferPurge,
  OwnershipReconciled,
  ReconciledInterrupt,
  ReconciledLease,
  SlackUninstallPurgeRun,
  ToolCallProjection,
} from "@werft-ai/db";
import type {
  SessionCleanupApplied,
  TaskTimeRulesApplied,
} from "@werft-ai/platform";

export type LeaseReconcileOptions = {
  dryRun: boolean;
  limit: number;
  now: Date;
};

export type ReconcilerRun = {
  leases: ReconciledLease[];
  interrupts: ReconciledInterrupt[];
  interruptsOverdue: number;
  terminationsOverdue: number;
  // Sessions whose turn this pass parked on requests unanswered too long.
  parkedDue: string[];
  // Sessions whose parked requests this pass expired.
  parkedExpired: string[];
  // Sessions whose parked approval waits this pass told anyone of.
  reminded: string[];
  inputReturns: AnnouncedInputReturn[];
  webSessionsDeleted: number;
  // Failed Slack inbox rows whose payload this pass cleared.
  slackInboundPayloadsPurged: number;
  // Buffered Slack messages past their time (and of those, the unjudged), or
  // of a channel no longer heard; and ended judgment batches past M1's window.
  judgmentBufferPurged: JudgmentBufferPurge;
  // Marks of deleted and edited Slack messages nothing points at, and the
  // edited texts whose message did not come.
  slackSourceMarksPurged: { deleted: number; edited: number; texts: number };
  // Kept authors of Slack messages nothing points at.
  slackPostAuthorsPurged: number;
  // Channel summary versions no longer current at any time in the last 7
  // days, and the lines only they held.
  channelSummaryHistoryPruned: ChannelSummaryHistoryPrune;
  slackMembersPurged: number;
  // Hand-off sessions given closing rules, and taken-back ones losing them.
  handOffClosing: { filled: number; cleared: number };
  // What this pass's time rules did to open tasks; null on a dry run,
  // which sets aside and closes none.
  taskTimeRules: TaskTimeRulesApplied | null;
  // What this pass's cleanup of sessions long unused did; null on a dry run,
  // within the hour of the last run, or off with nothing to see to.
  sessionCleanup: SessionCleanupApplied | null;
  // What removed Slack installs brought in, deleted; null on a dry run.
  slackUninstallPurge: SlackUninstallPurgeRun | null;
  ownership: OwnershipReconciled;
  // null on a dry run, which projects nothing.
  toolCalls: ToolCallProjection | null;
};

export type ReconcilerLogger = {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

// The most tasks one pass starts closing on their time rules; the rest stay due
// for a later pass (each pass draws its own at random).
export const TASK_TIME_CLOSES_PER_PASS = 50;

// The fill (packages/db sessions/neutral-fields.ts) passes rows once 60 seconds old
// and runs every 15 seconds; holding the cursor this long past a row it could
// pass, it has stopped.
const FILL_HOLD_WARN_SECONDS = 300;

/** The rows one pass takes of each kind it works through. */
export const RECONCILER_BATCH_SIZE = 100;

export async function runReconciler(input: {
  /** The console's `reconciler_dry_run`, read once for the pass. */
  dryRun: boolean;
  logger: ReconcilerLogger;
  now?: Date;
  // Gateway-bound sessions: fence the attempt and ask for its execution to
  // go. Their judgement waits for the scheduler to confirm the removal.
  reconcileLeases(options: LeaseReconcileOptions): Promise<ReconciledLease[]>;
  // Terminate receipts past their deadline become unknown. The scheduler
  // sweeps too, but it may not run at all while Docker is down.
  expireTerminations(options: LeaseReconcileOptions): Promise<number>;
  // Interrupts left unsettled past their deadline by a worker that keeps its
  // lease: its execution goes down the terminate path. Runs after the lease
  // pass so an attempt that pass already fenced is not fenced twice.
  reconcileInterrupts(
    options: LeaseReconcileOptions,
  ): Promise<ReconciledInterrupt[]>;
  // Interrupt receipts still open past their later deadline become unknown,
  // for when nothing confirms the kill above.
  expireInterrupts(options: LeaseReconcileOptions): Promise<number>;
  // Requests past their park time: the system park opens on the turn, and
  // the worker's next poll hands it over.
  parkDue(options: { dryRun: boolean; limit: number }): Promise<string[]>;
  // Parked requests past their deadline: settled expired, and their group
  // closed, before the pass below reports what ended.
  expireParked(options: { dryRun: boolean; limit: number }): Promise<string[]>;
  // Parked turns still waiting: the line of the stage each is at, once per
  // stage and person, after the pass above settled the ones that lapsed.
  remindParked(options: { dryRun: boolean; limit: number }): Promise<string[]>;
  // Sessions whose status is not what their turns say, left by a release that
  // kept it otherwise. Before the waits below, which read it.
  settleStatuses(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<string[]>;
  // Waits for input the stream still reports after they ended with nothing
  // written (expiry, a lost attempt). Last, so the lease pass above has
  // already fenced what it fences and this reports the result in one go.
  announceInputReturns(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<AnnouncedInputReturn[]>;
  // Audit rows (authorization decisions, tool call audits, egress refusals)
  // are no step's: they stay past retention, which only bounds what is shown.
  // Web sessions 30 days past expiry.
  deleteExpiredWebSessions(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<number>;
  // Payloads of Slack inbox rows that failed and were received 7 days ago.
  purgeFailedSlackInboundPayloads(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<number>;
  // Slack messages held for the judgment, whole: replies held for their own
  // judgment once their 10 minutes are up, any once the agent stopped hearing
  // their channel, and the oldest overheard ones once the buffer passed its
  // disk. Before the marks below, which a buffered message keeps.
  purgeJudgmentBuffer(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<JudgmentBufferPurge>;
  // Delete and edit marks of Slack messages nothing points at, made more
  // than the judgment buffer's lifetime and an hour ago; and the edited texts
  // whose message did not come within 15 minutes.
  purgeSlackSourceMarks(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<{ deleted: number; edited: number; texts: number }>;
  // Who wrote a Slack message nothing points at any more.
  sweepSlackPostAuthors(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<number>;
  // Old versions of channel summaries, past their 7 days of history.
  pruneChannelSummaryHistory(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<ChannelSummaryHistoryPrune>;
  // Slack channel member lists and voids past their TTL.
  purgeSlackChannelMembers(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<number>;
  // Sign-in attempt windows that ended long ago.
  purgeAuthAttemptWindows(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<number>;
  // GitHub webhook deliveries past their 7 days or their workspace's limit.
  purgeGitHubWebhookDeliveries(options: { dryRun: boolean }): Promise<number>;
  // DM hand-offs to a standalone session given the closing rules a DM's task
  // has, or those taken back losing them. Before the closes below, so a
  // hand-off filled now is a task they see.
  syncHandOffClosing(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<{ filled: number; cleared: number }>;
  // Open tasks idle, or quiet past their limits, at most `limit` of them:
  // set aside, or closed as abandoned when left to a recovery decision.
  applyTaskTimeRules(limit: number): Promise<TaskTimeRulesApplied>;
  // Sessions long unused: told, their notices let go, deleted, and the
  // deleted closed as their restore days run out. After the time rules, so a
  // task they closed this pass is read closed. Null when it did not run.
  applySessionCleanup(): Promise<SessionCleanupApplied | null>;
  // The booked deletes of removed Slack installs whose day came.
  purgeSlackUninstalls(): Promise<SlackUninstallPurgeRun>;
  // Those still not done after the 14th business day: warned of every pass.
  overdueSlackUninstalls(): Promise<{ installationId: string; dueAt: Date }[]>;
  // Agents no one live administers get their ownerless mark; agents that
  // have someone again lose it.
  reconcileOwnership(options: {
    dryRun: boolean;
    limit: number;
  }): Promise<OwnershipReconciled>;
  // Tool calls for the usage API, from the events since the last pass. Last,
  // because it spends what is left of its own time budget catching up.
  projectToolCalls(): Promise<ToolCallProjection>;
}): Promise<ReconcilerRun> {
  const { dryRun } = input;
  const limit = RECONCILER_BATCH_SIZE;
  const now = input.now ?? new Date();
  const leases = await input.reconcileLeases({ dryRun, limit, now });
  input.logger.info("Expired lease reconciliation completed", {
    dry_run: dryRun,
    ended_count: leases.filter(({ action }) => action === "ended").length,
    fenced_count: leases.filter(({ action }) => action === "fenced").length,
    // session_ids also names the ended ones; this says which were fenced.
    fenced_session_ids: leases
      .filter(({ action }) => action === "fenced")
      .map(({ sessionId }) => sessionId),
    reconciled_count: leases.length,
    session_ids: leases.map(({ sessionId }) => sessionId),
  });
  const interrupts = await input.reconcileInterrupts({ dryRun, limit, now });
  input.logger.info("Overdue interrupt executions sent to terminate", {
    dry_run: dryRun,
    fenced_count: interrupts.length,
    session_ids: interrupts.map(({ sessionId }) => sessionId),
  });
  const interruptsOverdue = await input.expireInterrupts({
    dryRun,
    limit,
    now,
  });
  input.logger.info("Overdue interrupt receipts marked unknown", {
    dry_run: dryRun,
    overdue_count: interruptsOverdue,
  });
  const terminationsOverdue = await input.expireTerminations({
    dryRun,
    limit,
    now,
  });
  input.logger.info("Overdue terminate receipts marked unknown", {
    dry_run: dryRun,
    overdue_count: terminationsOverdue,
  });
  // Nothing after it depends on this stage: a failure parks nothing this
  // pass and leaves the rest of the pass to run.
  const parkedDue = await input
    .parkDue({ dryRun, limit })
    .catch((error: unknown) => {
      input.logger.warn("Unanswered requests not parked", {
        dry_run: dryRun,
        error,
      });
      return [];
    });
  input.logger.info("Unanswered requests parked", {
    dry_run: dryRun,
    session_ids: parkedDue,
  });
  const parkedExpired = await input.expireParked({ dryRun, limit });
  input.logger.info("Expired parked requests settled", {
    dry_run: dryRun,
    session_ids: parkedExpired,
  });
  // Nothing after it depends on this stage either: a failure tells no one
  // this pass, and the next pass tells them of the stage it finds.
  const reminded = await input
    .remindParked({ dryRun, limit })
    .catch((error: unknown) => {
      input.logger.warn("Parked approval waits not reminded", {
        dry_run: dryRun,
        error,
      });
      return [];
    });
  input.logger.info("Parked approval waits reminded", {
    dry_run: dryRun,
    session_ids: reminded,
  });
  // Nor on this one: the next pass finds the same sessions again.
  const statusesSettled = await input
    .settleStatuses({ dryRun, limit })
    .catch((error: unknown) => {
      input.logger.warn("Session statuses not settled", {
        dry_run: dryRun,
        error,
      });
      return [];
    });
  input.logger.info("Session statuses settled from their turns", {
    dry_run: dryRun,
    session_ids: statusesSettled,
  });
  const inputReturns = await input.announceInputReturns({ dryRun, limit });
  input.logger.info("Ended input waits announced", {
    dry_run: dryRun,
    announced_count: inputReturns.length,
    session_ids: inputReturns.map(({ sessionId }) => sessionId),
  });
  const webSessionsDeleted = await input.deleteExpiredWebSessions({
    dryRun,
    limit,
  });
  input.logger.info("Expired web sessions deleted", {
    dry_run: dryRun,
    deleted_count: webSessionsDeleted,
  });
  const slackInboundPayloadsPurged =
    await input.purgeFailedSlackInboundPayloads({ dryRun, limit });
  input.logger.info("Failed Slack inbound payloads purged", {
    dry_run: dryRun,
    purged_count: slackInboundPayloadsPurged,
  });
  const judgmentBufferPurged = await input.purgeJudgmentBuffer({
    dryRun,
    limit,
  });
  input.logger.info("Judgment buffer purged", {
    dry_run: dryRun,
    expired_count: judgmentBufferPurged.expired,
    unjudged_count: judgmentBufferPurged.unjudged,
    unlistened_count: judgmentBufferPurged.unlistened,
    disk_dropped_count: judgmentBufferPurged.diskDropped,
    batches_count: judgmentBufferPurged.batches,
  });
  if (!judgmentBufferPurged.diskRead) {
    input.logger.warn(
      "Judgment buffer size not read; no overheard message removed for the disk",
    );
  }
  const slackSourceMarksPurged = await input.purgeSlackSourceMarks({
    dryRun,
    limit,
  });
  input.logger.info("Unknown Slack source marks purged", {
    dry_run: dryRun,
    deleted_count: slackSourceMarksPurged.deleted,
    edited_count: slackSourceMarksPurged.edited,
    edited_text_count: slackSourceMarksPurged.texts,
  });
  const slackPostAuthorsPurged = await input.sweepSlackPostAuthors({
    dryRun,
    limit,
  });
  input.logger.info("Unused Slack post authors purged", {
    dry_run: dryRun,
    purged_count: slackPostAuthorsPurged,
  });
  const channelSummaryHistoryPruned = await input.pruneChannelSummaryHistory({
    dryRun,
    limit,
  });
  input.logger.info("Old channel summary versions pruned", {
    dry_run: dryRun,
    channel_count: channelSummaryHistoryPruned.channels,
    version_count: channelSummaryHistoryPruned.versions,
    line_count: channelSummaryHistoryPruned.lines,
  });
  const slackMembersPurged = await input.purgeSlackChannelMembers({
    dryRun,
    limit,
  });
  input.logger.info("Expired Slack channel member lists deleted", {
    dry_run: dryRun,
    deleted_count: slackMembersPurged,
  });
  const authAttemptsPurged = await input.purgeAuthAttemptWindows({
    dryRun,
    limit,
  });
  input.logger.info("Ended sign-in attempt windows deleted", {
    dry_run: dryRun,
    deleted_count: authAttemptsPurged,
  });
  const webhookDeliveriesPurged = await input.purgeGitHubWebhookDeliveries({
    dryRun,
  });
  input.logger.info("Old GitHub webhook deliveries deleted", {
    dry_run: dryRun,
    deleted_count: webhookDeliveriesPurged,
  });
  const handOffClosing = await input.syncHandOffClosing({ dryRun, limit });
  input.logger.info("Hand-off closing rules synced", {
    dry_run: dryRun,
    filled_count: handOffClosing.filled,
    cleared_count: handOffClosing.cleared,
  });
  const taskTimeRules = dryRun
    ? null
    : await input.applyTaskTimeRules(TASK_TIME_CLOSES_PER_PASS);
  input.logger.info("Task time rules applied", {
    dry_run: dryRun,
    ...(taskTimeRules === null
      ? {}
      : {
          dormant_count: taskTimeRules.dormant,
          closed_count: taskTimeRules.closed,
          // Due, but kept: their workspace holds work no checkpoint covers.
          held_count: taskTimeRules.held,
        }),
  });
  const sessionCleanup = dryRun ? null : await input.applySessionCleanup();
  if (sessionCleanup !== null) {
    // Counts only: which session is in its receipt and the console's list.
    input.logger.info("Inactive session cleanup applied", {
      dry_run: dryRun,
      period_days: sessionCleanup.periodDays,
      notified_count: sessionCleanup.notified,
      released_count: sessionCleanup.released,
      deleted_count: sessionCleanup.deleted,
      closed_count: sessionCleanup.closed,
      deferred_count: sessionCleanup.deferred,
      // Due, but kept: their workspace holds work no checkpoint covers.
      held_count: sessionCleanup.held,
      // Due, but kept by what they wait on or what runs for them.
      waiting_count: sessionCleanup.waiting,
      failed_count: sessionCleanup.failed,
    });
  }
  const slackUninstallPurge = dryRun
    ? null
    : await input.purgeSlackUninstalls();
  if (
    slackUninstallPurge !== null &&
    Object.values(slackUninstallPurge).some((n) => n > 0)
  ) {
    input.logger.info("Removed Slack installs purged", {
      finished_count: slackUninstallPurge.finished,
      waiting_count: slackUninstallPurge.waiting,
      failed_count: slackUninstallPurge.failed,
    });
  }
  if (!dryRun) {
    for (const overdue of await input.overdueSlackUninstalls()) {
      input.logger.warn("Removed Slack install purge is overdue", {
        installation_id: overdue.installationId,
        due_at: overdue.dueAt.toISOString(),
      });
    }
  }
  const ownership = await input.reconcileOwnership({ dryRun, limit });
  input.logger.info("Agent ownership reconciled", {
    dry_run: dryRun,
    flagged_count: ownership.flagged.length,
    cleared_count: ownership.cleared.length,
    flagged_agent_ids: ownership.flagged,
  });
  const toolCalls = dryRun ? null : await input.projectToolCalls();
  input.logger.info("Tool calls projected", {
    dry_run: dryRun,
    ...(toolCalls === null
      ? {}
      : {
          events_read: toolCalls.eventsRead,
          batches: toolCalls.batches,
          applied_through: toolCalls.appliedThrough,
          caught_up: toolCalls.caughtUp,
          timed_out_batches: toolCalls.timedOut,
        }),
  });
  if ((toolCalls?.heldByFillSeconds ?? 0) >= FILL_HOLD_WARN_SECONDS) {
    // Calls are delayed, not lost: the projection reads them once filled.
    input.logger.warn(
      "Tool call projection is waiting on the event neutral field fill",
      {
        applied_through: toolCalls?.appliedThrough,
        fill_idle_seconds: Math.round(toolCalls?.heldByFillSeconds ?? 0),
      },
    );
  }
  return {
    leases,
    interrupts,
    interruptsOverdue,
    terminationsOverdue,
    parkedDue,
    parkedExpired,
    reminded,
    inputReturns,
    webSessionsDeleted,
    slackInboundPayloadsPurged,
    judgmentBufferPurged,
    slackSourceMarksPurged,
    slackPostAuthorsPurged,
    channelSummaryHistoryPruned,
    slackMembersPurged,
    handOffClosing,
    taskTimeRules,
    sessionCleanup,
    slackUninstallPurge,
    ownership,
    toolCalls,
  };
}
