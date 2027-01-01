import {
  egressDenialMethodSchema,
  type SessionAchievement,
} from "@werft-ai/contracts";
import type {
  AgentStore,
  ApiConnectionRequestStore,
  DeletionRecords,
  MemberStore,
  ReadBy,
  SecretBox,
  SessionReader,
  TurnRecord,
} from "@werft-ai/platform";
import { createPostgresManagingTeamStoreWith as createManagingTeamStoreWith } from "./access-control/managing-team-change.ts";
import { createPostgresMemberStore as createMemberStoreWith } from "./access-control/members.ts";
import {
  createPostgresSessionShareStore as createSessionShareStore,
  sessionAudienceCount,
} from "./access-control/session-shares.ts";
import { createPostgresPushLooks as createPushLooksWith } from "./action/push-looks.ts";
import { createPostgresPushTargets as createPushTargetsWith } from "./action/push-targets.ts";
import {
  createPostgresAgentBudgetStore as createAgentBudgetStoreWith,
  readAgentBudget,
} from "./agents/agent-budget.ts";
import { sessionAgentStopOf } from "./agents/agent-emergency-stop.ts";
import { createPostgresAgentStore as createAgentStoreWith } from "./agents/agents.ts";
import { createCheckpointHistorySource as createCheckpointHistoryWith } from "./checkpoints/checkpoint-history.ts";
import { conversationTurnEnded } from "./conversations/conversation-turns.ts";
import {
  dropFollowUpsOfRestart,
  forgetFollowUpNotes,
} from "./conversations/follow-up-wake.ts";
import { conversationTurnRuns } from "./conversations/handoff-turns.ts";
import { createPostgresTopicHandoffWakes as createTopicHandoffWakesWith } from "./conversations/handoff-wakes.ts";
import {
  firstInstallationRowNeitherOpensWith,
  rewrapInstallationMasterKeyWith,
} from "./conversations/master-key-rewrap.ts";
import {
  lastReplyAt,
  overviewReplies,
  overviewReplyCounts,
} from "./conversations/overview-replies.ts";
import { conversationSessionSourceParticipation as sessionSources } from "./conversations/session-source-participation.ts";
import { sortMemory } from "./conversations/sort-memory.ts";
import {
  conversationIsDm,
  timelineReplies,
} from "./conversations/timeline-replies.ts";
import { sessionAddressesTold } from "./conversations/told-addresses.ts";
import { conversationTurnMemory } from "./conversations/turn-voices.ts";
import { withTurnWords } from "./conversations/turn-words.ts";
import { createTalkToldStoreWith } from "./conversations/web-task-drafts.ts";
import {
  createWorkReadStoreWith,
  takeWords,
} from "./conversations/work-reads.ts";
import { storePendingRecords } from "./deletion-records.ts";
import {
  agentOwnConnections,
  cutAgentOwnConnections,
} from "./extensions/api-connections/agent-own-connections.ts";
import { createPostgresApiConnectionRequestStore } from "./extensions/api-connections/requests.ts";
import {
  agentOwnRepositories,
  cutAgentRepositories,
} from "./github/agent-github.ts";
import { createPostgresGitHubGateStore as createGitHubGateStoreWith } from "./github/github-settings.ts";
import {
  createPostgresHandoffReader as createHandoffReaderWith,
  createPostgresHandoffStore as createHandoffStoreWith,
  handedSessions,
  stoppedHandoffsLine,
  tellSilentHandoffs,
  untoldAnswers,
  withoutUnseenCalls,
  withoutUnseenWords,
} from "./handoffs/index.ts";
import { settleDeadUnknownBudgetWith } from "./limits/budget-unknown.ts";
import {
  budgetChoiceOfCall,
  recordBudgetAccountRefusal,
  recordSessionLimitRefusal,
} from "./limits/exchange-budget.ts";
import { createProviderExchangeLedger as createProviderExchangeLedgerWith } from "./limits/provider-exchanges.ts";
import { lockFolder, purgeAgentMemory } from "./memory/index.ts";
import { createMemoryFileStoreWith } from "./memory/memory-files.ts";
import { createMemoryStoreWith } from "./memory/memory-store.ts";
import type { Database } from "./queries.ts";
import { routineCutTurnRequester } from "./routines/cut-turn-requester.ts";
import { readStartingRoutines, withPersonRoutine } from "./routines/index.ts";
import { routineRunTokens } from "./routines/run-token-pause.ts";
import { stoppedRoutines } from "./routines/stopped-routines.ts";
import {
  countRoutinesOn,
  countRoutinesStoppedByTeam,
  lockRoutinesOn,
  stopRoutinesOfTeam,
} from "./routines/team-change-routines.ts";
import { createPostgresSchedulerStore as createSchedulerStoreWith } from "./scheduler/scheduler-store.ts";
import { confirmTokenRevoked } from "./secrets/token-revocations.ts";
import {
  createPostgresAchievementJudgments as createAchievementJudgmentsWith,
  createPostgresJudgmentEgress as createJudgmentEgressWith,
} from "./sessions/achievement-judgments.ts";
import { agentsNamedIn } from "./sessions/agent-names.ts";
import {
  remindParkedGroups as remindParkedGroupsWith,
  tellParkExpired,
} from "./sessions/approval-reminders.ts";
import { attemptMayCallProvider } from "./sessions/attempt-may-call.ts";
import { attemptRestores } from "./sessions/attempt-requesters.ts";
import { actionsWhileHeld } from "./sessions/available-actions.ts";
import { createPostgresSessionCleanupAdmin as createSessionCleanupAdminWith } from "./sessions/cleanup-admin.ts";
import { createPostgresSessionPurge as createSessionPurgeWith } from "./sessions/cleanup-purge.ts";
import { createPostgresSessionCleanup as createSessionCleanupWith } from "./sessions/cleanup-sweep.ts";
import { createPostgresConsoleChanges as createConsoleChangesWith } from "./sessions/console-changes.ts";
import { withContinueRefused } from "./sessions/continue-refused.ts";
import { createPostgresSessionControl as createSessionControlWith } from "./sessions/control-unit-of-work.ts";
import { releaseSharedTakeoverMarks as releaseSharedTakeoverMarksWith } from "./sessions/departed-turns.ts";
import {
  cancelAddressRequests,
  cancelAddressRequestsOfPerson,
  countAddressRequests,
  createEgressAllowRequestStoreWith,
} from "./sessions/egress-allow-requests.ts";
import { egressCaKeyRewrap } from "./sessions/egress-ca.ts";
import {
  type EgressDenialReport,
  keepOwnRefusal,
  recordEgressDenial as recordEgressDenialWith,
} from "./sessions/egress-denials.ts";
import {
  agentOwnAddresses,
  cutAgentAddresses,
} from "./sessions/egress-destinations.ts";
import {
  settleAtHeldIn,
  settleEstimatedIn,
} from "./sessions/ended-attempt-exchanges.ts";
import { createPostgresEndingNoticeStore as createEndingNoticeStoreWith } from "./sessions/ending-rows.ts";
import { createPostgresTurnInterrupts as createTurnInterruptsWith } from "./sessions/interrupt-control.ts";
import { withMessageFiles } from "./sessions/message-files.ts";
import { createOverviewStoreWith } from "./sessions/overview-reads.ts";
import { expireParkedGroups as expireParkedGroupsWith } from "./sessions/parked-group.ts";
import { createPostgresWorkerPendingStore as createWorkerPendingStoreWith } from "./sessions/pending-control.ts";
import { createPostgresPendingRequests as createPendingRequestsWith } from "./sessions/pending-requests.ts";
import {
  createPostgresSessionReader as createSessionReaderWith,
  createPostgresSessionUnitOfWork as createSessionUnitOfWorkWith,
} from "./sessions/postgres-unit-of-work.ts";
import { interruptRevokedTurns as interruptRevokedTurnsWith } from "./sessions/revoked-turns.ts";
import {
  settleSessionEndings as settleSessionEndingsWith,
  tellWaitEnded,
} from "./sessions/session-endings.ts";
import { createPostgresSessionFleet as createSessionFleetWith } from "./sessions/session-fleet.ts";
import { createPostgresSessionOutcomes as createSessionOutcomesWith } from "./sessions/session-outcomes.ts";
import type { SignalTelling } from "./sessions/signal-windows.ts";
import { sessionStatusReads as sessionStatusReadsWith } from "./sessions/status-reads.ts";
import { createPostgresSessionStops as createSessionStopsWith } from "./sessions/stop-control.ts";
import { createPostgresTaskCloses as createTaskClosesWith } from "./sessions/task-close.ts";
import {
  cancelRequestsOfTeamChange,
  countWaitingRequests,
  lockWaitingSessions,
} from "./sessions/team-change-requests.ts";
import { createTimelineStoreWith } from "./sessions/timeline-events.ts";
import { withStartingRoutines } from "./sessions/usage-record.ts";
import { withoutWithheldPlace } from "./sessions/withheld-from-viewer.ts";
import { createPostgresWorkerUnitOfWork as createWorkerUnitOfWorkWith } from "./sessions/worker-unit-of-work.ts";
import {
  createPostgresWorkspaceMcpEgressStore as createWorkspaceMcpEgressStoreWith,
  sessionPlaceChannelsOf,
  sessionToolsPlaceOf,
} from "./sessions/workspace-mcp-egress.ts";
import { accessEndsStores } from "./surface/access-ends-stores.ts";
import { absentConnectionsLine } from "./surface/account-needs.ts";
import {
  enqueueAddressRequestsCancelledDms,
  enqueueAddressRequestsDecidedDms,
} from "./surface/address-requests-cancelled-notices.ts";
import { agentLaterWork } from "./surface/agent-later-work.ts";
import {
  approvalExpiryLost,
  enqueueApprovalCall,
  enqueueApprovalWaitDm,
  enqueueApprovalWaitLine,
  takeApprovalStage,
} from "./surface/approval-wait-notices.ts";
import { askedLanguageLine } from "./surface/asked-language.ts";
import { slackAskerKind } from "./surface/asker-kind.ts";
import { slackSessionStopParticipation } from "./surface/channel-stop.ts";
import { linkedOutsidePublicChannel } from "./surface/closed-slack-place.ts";
import { markPullRequestTold } from "./surface/code-channel-stops.ts";
import { endDepartedAsks } from "./surface/departed-asks.ts";
import { detachingShareStore } from "./surface/detached-threads.ts";
import {
  emergencyStopBindingOf,
  emergencyStopHolds,
  sessionHeld,
} from "./surface/emergency-stop-hold.ts";
import { slackEndingNotices } from "./surface/ending-notices.ts";
import { withLateAnswers } from "./surface/late-answers.ts";
import { tellMcpRefusal } from "./surface/mcp-refusal-notices.ts";
import { memoryChannels } from "./surface/memory-channels.ts";
import { slackSessionThreadNotices } from "./surface/model-cut-notices.ts";
import { slackOutsideStopNotices } from "./surface/outside-stop-notices.ts";
import { tellPullRequestFound } from "./surface/pull-request-found.ts";
import {
  returnsBudgetNotices,
  returnsUnconfirmedNotices,
} from "./surface/returns-unconfirmed-notices.ts";
import { slackSessionCleanupNotices } from "./surface/session-cleanup-notice.ts";
import { slackSessionCloseParticipation } from "./surface/session-close-participation.ts";
import { withUnreadFiles } from "./surface/session-files.ts";
import { slackSessionInputParticipation } from "./surface/session-input-participation.ts";
import { sessionProgressOf } from "./surface/session-progress.ts";
import { slackSessionPurgeParticipation } from "./surface/session-purge-participation.ts";
import { slackSessionPlaceParticipation } from "./surface/session-slack-place.ts";
import { createPostgresChannelMemberStore as createChannelMemberStoreWith } from "./surface/slack-channel-members.ts";
import { authorsToAsk } from "./surface/slack-post-authors.ts";
import { withSentFiles, withUnsentFiles } from "./surface/slack-sent-files.ts";
import { withStoppedThreadPosts } from "./surface/stopped-thread-posts.ts";
import { stopsWork } from "./surface/stopped-work.ts";
import { threadPostsParticipation } from "./surface/thread-post-words.ts";
import {
  slackIdOfWaitAsker,
  slackWaitNotices,
  tellNoWaitInDm,
} from "./surface/wait-notices.ts";
import {
  judgedTurnsOf,
  saveBlockTold,
  withheldChanges,
  withoutWithheldCalls,
  withoutWithheldFiles,
  withoutWithheldNames,
  withoutWithheldPushFiles,
} from "./surface/withheld-files.ts";
import {
  cancelSessionWaits,
  createPostgresConversationWaitStore as createConversationWaitStoreWith,
  createPostgresSessionRestartStore as createSessionRestartStoreWith,
  createPostgresStoppedWaitStore as createStoppedWaitStoreWith,
  createPostgresThreadWaitWakes as createThreadWaitWakesWith,
  createPostgresWaitArmStore as createWaitArmStoreWith,
  createPostgresWaitAuthorStore as createWaitAuthorStoreWith,
  createPostgresWaitReadStore as createWaitReadStoreWith,
  endWaitsOfHandedWork,
  endWaitsOfRestart,
  forgetWaitNotes,
  openSessionWaits,
  recheckBudgetHeldWaits,
  runWaitWakes as runWaitWakesWith,
  sessionHasOpenWait,
  type WaitWakeParts,
} from "./waits/index.ts";

export * from "./access-control/agent-admins.ts";
export * from "./access-control/agent-authority.ts";
export {
  createPostgresAgentCallerLimitsStore,
  createPostgresCallerLimitGate,
} from "./access-control/agent-caller-limits.ts";
export * from "./access-control/agent-identities.ts";
export * from "./access-control/agent-ownership.ts";
export * from "./access-control/api-key-records.ts";
export * from "./access-control/api-keys.ts";
export * from "./access-control/audit-events.ts";
export * from "./access-control/auth-attempts.ts";
export * from "./access-control/authz-decisions.ts";
export { departedMembers } from "./access-control/departed-members.ts";
export { deleteDepartedTraces } from "./access-control/departed-traces.ts";
export * from "./access-control/identity.ts";
export * from "./access-control/identity-reader.ts";
export * from "./access-control/identity-store.ts";
export * from "./access-control/invites.ts";
export * from "./access-control/linked-accounts.ts";
export {
  createPostgresLinkedSlackAccountStore,
  type LinkedSlackTeam,
  linkedSlackTeams,
} from "./access-control/linked-slack-accounts.ts";
export * from "./access-control/login-methods.ts";
export * from "./access-control/login-providers.ts";
export * from "./access-control/login-sessions.ts";
export * from "./access-control/login-settings.ts";
export { signInBlocked } from "./access-control/member-blocks.ts";
export * from "./access-control/member-teams.ts";
export { createPostgresPermissionStore } from "./access-control/permission-store.ts";
export * from "./access-control/primary-owner.ts";
export { createPostgresProfileStore } from "./access-control/profiles.ts";
export * from "./access-control/session-shares.ts";
export * from "./access-control/view-marks.ts";
export * from "./access-control/workspace-settings.ts";
export * from "./action/pull-requests.ts";
export * from "./action/session-pushes.ts";
export * from "./agents/agents.ts";
export * from "./agents/release-mcp.ts";
export * from "./agents/repository-configs.ts";
export { applyDeletionRecords } from "./apply-deletion-records.ts";
export {
  listSlotHoldingWorkerSessions,
  listUnreleasedLaunchImages,
  listUpgradeSessions,
  type RuntimeFingerprint,
} from "./checkpoints/checkpoint-runtime.ts";
export * from "./checkpoints/checkpoint-store.ts";
export * from "./commit-notices.ts";
export { auditTargetNames } from "./conversations/audit-target-names.ts";
export * from "./conversations/channel-summaries.ts";
export * from "./conversations/context-fragments.ts";
export * from "./conversations/conversation-access.ts";
export * from "./conversations/conversation-call-store.ts";
export { createPostgresConversationInputStore } from "./conversations/conversation-inputs.ts";
export { createPostgresConversationReadToolStore } from "./conversations/conversation-read-tools.ts";
export * from "./conversations/conversation-store.ts";
export * from "./conversations/conversation-turn-list.ts";
export {
  CONVERSATION_TURN_QUEUE_CHANNEL,
  createPostgresConversationTurnQueue,
  tellPlaceFreed,
} from "./conversations/conversation-turn-queue.ts";
export { beginConversationTurn } from "./conversations/conversation-turns.ts";
export { createPostgresDirectMessageReadStore } from "./conversations/direct-message-reads.ts";
export { createPostgresDmTalkReadStore } from "./conversations/dm-talk-reads.ts";
export { createPostgresWorkStore } from "./conversations/find-work.ts";
export { followUpChain } from "./conversations/follow-up-chain.ts";
export { createPostgresFollowUpStore } from "./conversations/follow-ups.ts";
export { createPostgresConversationHandingStore } from "./conversations/handoff-turns.ts";
export type {
  DueTopicReturns,
  TopicReturnsJudged,
} from "./conversations/handoff-wakes.ts";
export {
  bookedDeletions,
  releasedDeletions,
} from "./conversations/hidden-conversations.ts";
export { createPostgresJudgmentBatchStore } from "./conversations/judgment-batches.ts";
export {
  createPostgresJudgmentBufferStore,
  holdBufferedInput,
  JUDGMENT_BUFFER_TTL_MS,
  type JudgmentBufferPurge,
  purgeJudgmentBuffer,
} from "./conversations/judgment-buffer.ts";
export {
  createPostgresLookAroundProposals,
  lookAroundRead,
  lookAroundTargetOf,
  lookAroundTaskSeen,
} from "./conversations/look-around-proposals.ts";
export { createPostgresMentionTurnStatuses } from "./conversations/mention-turn-statuses.ts";
export { providerCallGradeOf } from "./conversations/provider-call-grade.ts";
export { createProviderLine } from "./conversations/provider-line-ask.ts";
export { createPostgresRoutineRunTurns } from "./conversations/routine-run-turns.ts";
export { createPostgresConversationRuntimeTokenStore } from "./conversations/runtime-tokens.ts";
export * from "./conversations/session-parents.ts";
export { createPostgresSessionThreadStore } from "./conversations/session-thread-store.ts";
export { takeMentionCarried } from "./conversations/slack-turn-inputs.ts";
export { syncHandOffClosing } from "./conversations/standalone-tasks.ts";
export { createPostgresTaskProposalStore } from "./conversations/task-proposals.ts";
export { createPostgresTeamTalkReadStore } from "./conversations/team-talk-reads.ts";
export { createPostgresTopicSessionLedger } from "./conversations/topic-session-ledger.ts";
export { createPostgresTalkFoldStore } from "./conversations/topic-summaries.ts";
export { slackAskerOf, teamTalkTurn } from "./conversations/turn-asker.ts";
export { slackIdOfWaitAsker };
export { createPostgresChannelReadStore } from "./conversations/turn-channel-reads.ts";
export { recordTurnRepositoryRead } from "./conversations/turn-repository-reads.ts";
export * from "./conversations/turn-telemetry.ts";
export { createPostgresWebTaskDrafts } from "./conversations/web-task-drafts.ts";
export { decodeEventCursor, encodeEventCursor } from "./cursors.ts";
export {
  deletionRecordNotWritten,
  storePendingRecords,
} from "./deletion-records.ts";
export {
  type EgressRequestEnd,
  endEgressRequests,
} from "./extensions/api-connections/requests.ts";
export * from "./extensions/api-connections/store.ts";
export { githubAppInstalled } from "./extensions/builtin/connected-apps.ts";
export * from "./extensions/builtin/status.ts";
export { createPostgresSkillDefaultInstallStore } from "./extensions/bundles/default-installs.ts";
export * from "./extensions/bundles/extension-bundles.ts";
export { createPostgresMcpAccountAskStore } from "./extensions/mcp/account-asks.ts";
export * from "./extensions/mcp/agent-workspace-mcp.ts";
export * from "./extensions/mcp/workspace-mcp.ts";
export { createPostgresSkillGitSourceStore } from "./extensions/skills/skill-git-sources.ts";
export { createPostgresSkillRepositoryStore } from "./extensions/skills/skill-repositories.ts";
export * from "./github/agent-github.ts";
export * from "./github/agent-pushed-branches.ts";
export * from "./github/catalog-repositories.ts";
export * from "./github/github-app-manifest-states.ts";
export * from "./github/github-apps.ts";
export * from "./github/github-installations.ts";
export * from "./github/github-oauth.ts";
export * from "./github/github-packages.ts";
export * from "./github/github-pins.ts";
export * from "./github/github-settings.ts";
export * from "./github/github-webhook-deliveries.ts";
export * from "./github/github-webhook-settings.ts";
export * from "./github/mcp-egress.ts";
export * from "./github/session-identity.ts";
export * from "./inbound/index.ts";
export * from "./limits/budget-accounts.ts";
export * from "./limits/budget-alerts.ts";
export * from "./limits/budget-unknown.ts";
export {
  topicCallInProgress,
  unknownPriceCallsIn,
} from "./limits/conversation-calls.ts";
export {
  budgetChoiceOfCall,
  recordBudgetAccountRefusal,
  recordInstallationHostsHeld,
  recordSessionLimitRefusal,
} from "./limits/exchange-budget.ts";
export { addUpModelCallDays } from "./limits/model-call-days.ts";
export * from "./limits/model-calls.ts";
export {
  type ExpiredProviderExchange,
  PROVIDER_EXCHANGE_KEEP_DAYS,
  PROVIDER_EXCHANGE_LEASE_MS,
  reconcileProviderExchanges,
} from "./limits/provider-exchanges.ts";
export {
  createProviderRefusals,
  providerRefused,
} from "./limits/provider-refusals.ts";
export {
  type ProviderThrottleReport,
  recordProviderThrottle,
} from "./limits/provider-throttles.ts";
export * from "./memory/access-settings.ts";
export { purgeMemoryOfDeletedAgents } from "./memory/agent-purge.ts";
export * from "./memory/deletion-replay.ts";
export { purgeDepartedMemory } from "./memory/departed-purge.ts";
export * from "./memory/memory-store.ts";
export * from "./memory/refusal-list.ts";
export * from "./migration-head.ts";
export * from "./monitoring/index.ts";
export { oneRead } from "./one-read.ts";
export * from "./queries.ts";
export {
  createPostgresLookAroundStops,
  createPostgresRoutineProposalStarts,
  createPostgresRoutineStore,
} from "./routines/index.ts";
export { createPostgresLookAroundChannels } from "./routines/look-around-channels.ts";
export { createPostgresLookAroundMarks } from "./routines/look-around-marks.ts";
export { createPostgresLookAroundReads } from "./routines/look-around-reads.ts";
export { createPostgresAgentRoutineDigestStore } from "./routines/routine-digest-settings.ts";
export * from "./scheduler/isolation-checks.ts";
export * from "./scheduler/pass-lock.ts";
export * from "./scheduler/scheduler-store.ts";
export * from "./schema.ts";
export * from "./secrets/key-custody.ts";
export type { MasterKeyRewrap } from "./secrets/master-key-rewrap.ts";
export { createPostgresSecretStore } from "./secrets/secret-values.ts";
export { createPostgresMcpTokenRevocationStore } from "./secrets/token-revocations.ts";
export * from "./sessions/achievement-judgments.ts";
export * from "./sessions/achievement-rules.ts";
export { attachmentConfigurationDelivery } from "./sessions/attachment-configuration.ts";
export {
  AUDIT_EXPORT_KEY_FILE,
  readAuditExportKey,
} from "./sessions/audit-export-key.ts";
export * from "./sessions/audit-export-status.ts";
export * from "./sessions/audit-exports.ts";
export { SESSION_DEFER_REASON_SQL } from "./sessions/cleanup-sweep.ts";
export * from "./sessions/commit-attributions.ts";
export * from "./sessions/control-unit-of-work.ts";
export { markCutTurnRetrySince } from "./sessions/cut-turn-retry-since.ts";
export * from "./sessions/database-server-addresses.ts";
export { createPostgresEgressAccessRead } from "./sessions/egress-access-reads.ts";
export {
  addEgressAccessBatch,
  type EgressAccessAddress,
  type EgressAccessBatch,
  type EgressAccessBatchOutcome,
  type EgressAccessTally,
  recordEgressAccess,
} from "./sessions/egress-accesses.ts";
export const createPostgresEgressAllowRequestStore = (db: Database) =>
  createEgressAllowRequestStoreWith(db, enqueueAddressRequestsDecidedDms);
export { createPostgresEgressCaStore } from "./sessions/egress-ca.ts";
export {
  createPostgresEgressDenialRead,
  type EgressDenialOutcome,
  type EgressDenialReport,
} from "./sessions/egress-denials.ts";
export {
  allowedEgressAddressesByWorkspace,
  createPostgresEgressDestinationStore,
  savedRedirectHosts,
} from "./sessions/egress-destinations.ts";
export { createPostgresEgressForwardRead } from "./sessions/egress-forward.ts";
export { createPostgresEgressLogRead } from "./sessions/egress-log-reads.ts";
export { createPostgresEgressForwardBinding } from "./sessions/egress-token-address.ts";
export * from "./sessions/ended-attempt-exchanges.ts";
export { createPostgresSessionEndingReadStore } from "./sessions/ending-rows.ts";
export * from "./sessions/execution-revocation.ts";
export * from "./sessions/execution-seats.ts";
export { createPostgresEgressForwardMark } from "./sessions/forward-allowed-turn.ts";
export {
  noteFreshDatabase,
  takeFreshDatabase,
} from "./sessions/fresh-database.ts";
export { heartbeatLane } from "./sessions/heartbeat-batch.ts";
export * from "./sessions/installation-config.ts";
export * from "./sessions/installation-settings.ts";
export * from "./sessions/interrupt-control.ts";
export * from "./sessions/judgment-exchanges.ts";
export { createPostgresLaunchRecordRead } from "./sessions/launch-record-reads.ts";
export * from "./sessions/lease-reconcile.ts";
export * from "./sessions/mcp-confirms.ts";
export * from "./sessions/mcp-egress.ts";
export { createPostgresMessageFiles } from "./sessions/message-files.ts";
export * from "./sessions/neutral-fields.ts";
export { openTurnsSince } from "./sessions/open-turns-since.ts";
export * from "./sessions/pending-control.ts";
export {
  markPostAuthorsSince,
  POST_AUTHORS_SINCE_KEY,
} from "./sessions/post-authors-since.ts";
export * from "./sessions/postgres-unit-of-work.ts";
export {
  createPostgresProgressNoteStore,
  progressNoteOf,
  type StoredProgressNote,
} from "./sessions/progress-notes.ts";
export {
  attachedRepositoryEnvironment,
  claimRepositoryEnvironment,
  createPostgresRepositoryCommandStore,
  repositoryTurnInstructions,
} from "./sessions/repository-commands.ts";
export {
  claimConfigRead,
  pendingConfigReads,
  sessionConfigKeys,
  sessionRepositoryInputs,
} from "./sessions/repository-inputs.ts";
export { lockedNotRunnable } from "./sessions/runnable-gates.ts";
export * from "./sessions/scheduler-wake.ts";
export {
  parkDueRequests,
  timedParkDecision,
  timedParkTerms,
} from "./sessions/timed-park.ts";
export * from "./slack-wake.ts";
export { releaseBookedDeletions } from "./surface/booked-deletions.ts";

/**
 * Slack's part of an approval wait's lines: who a person is in the agent's
 * live install, and a private channel's members as its cached list reads
 * them, never asking Slack while the pass waits.
 */
const approvalWaitDeps = (
  db: Database,
): Parameters<typeof remindParkedGroupsWith>[1] => {
  const members = createChannelMemberStoreWith(db);
  return {
    subjects: (input) => members.subject(input),
    notices: {
      take: takeApprovalStage,
      expiryLost: approvalExpiryLost,
      line: enqueueApprovalWaitLine,
      call: enqueueApprovalCall,
      dm: enqueueApprovalWaitDm,
    },
    members: {
      async answerMembership(question) {
        const subject = await members.subject(question);
        if (subject === null) return "unknowable";
        const read = await members.cached(
          subject.installationId,
          question.channelId,
        );
        if (read.memberIds === null) return "unconfirmed";
        return read.memberIds.includes(subject.slackUserId)
          ? "member"
          : "not_member";
      },
    },
  };
};

const sessionEndingParts = {
  people: approvalWaitDeps,
  servedTitle: sessionSources.servedTitle,
  ...slackOutsideStopNotices,
  ...slackEndingNotices,
};

/**
 * The reconciler's pass over the sessions people ended while they worked, and
 * over the work handed on whose worker is silent.
 */
export const settleSessionEndings = async (
  db: Database,
  options: Parameters<typeof settleSessionEndingsWith>[2],
) =>
  (await settleSessionEndingsWith(db, sessionEndingParts, options)) +
  (await tellSilentHandoffs(db, sessionEndingParts, options));

/** What the inbox lists of the ended sessions no message told a person of. */
export const createPostgresEndingNoticeStore = (db: Database) =>
  createEndingNoticeStoreWith(db, { ...sessionSources, ...slackEndingNotices });

/** The approval wait reminders. */
export const remindParkedGroups = (
  db: Database,
  options: Parameters<typeof remindParkedGroupsWith>[2],
) => remindParkedGroupsWith(db, approvalWaitDeps(db), options);

/*
 * The session runtime's factories as the product runs them: with Slack's
 * and the conversations' part in each. This is the one place the two are put together; the names
 * are the session factories', so a caller of @werft-ai/db passes no part.
 */

/** A parked turn carried on keeps its sources, and its refusals tell the thread. */
const continuationSources = {
  ...sessionSources,
  notices: slackSessionThreadNotices,
};

/** The acceptance of a session's input: a parked turn it wakes keeps its sources. */
export function createPostgresSessionUnitOfWork(db: Database, box?: SecretBox) {
  return createSessionUnitOfWorkWith(
    db,
    slackSessionInputParticipation,
    continuationSources,
    handedSessions,
    box,
  );
}
/**
 * The acceptance alone, for an installation no surface takes part in. A
 * refusal still tells the thread, which writes nothing where none is.
 */
export const createSessionUnitOfWorkWithoutSurface = (
  db: Database,
  participation?: Parameters<typeof createSessionUnitOfWorkWith>[1],
) =>
  createSessionUnitOfWorkWith(db, participation, {
    continuedSources: async () => null,
    notices: slackSessionThreadNotices,
  });

/** The pending store: an approval no one can give tells the thread. */
export const createPostgresWorkerPendingStore = (
  db: Database,
  logger?: SignalTelling["logger"],
) => createWorkerPendingStoreWith(db, slackSessionThreadNotices, logger);

/** Keeps a refusal the forward proxy reported, and tells the agent's managers when they come often. */
export const recordEgressDenial = (
  db: Database,
  report: EgressDenialReport,
  logger?: SignalTelling["logger"],
) =>
  recordEgressDenialWith(db, report, {
    notices: slackSessionThreadNotices,
    logger,
  });

export const createPostgresPushTargets = (db: Database) =>
  createPushTargetsWith(db, sessionHeld);

export const createPostgresPushLooks = (db: Database) =>
  createPushLooksWith(db, tellPullRequestFound);

export const createPostgresGitHubGateStore = (db: Database) =>
  createGitHubGateStoreWith(db, sessionHeld, emergencyStopHolds);

/** The exchange ledger, settling a call cut before its answer as the reconciler does. */
export const createProviderExchangeLedger = (
  db: Database,
  options: Omit<
    Parameters<typeof createProviderExchangeLedgerWith>[1],
    "settleEstimated" | "mayCall"
  >,
) =>
  createProviderExchangeLedgerWith(db, {
    ...options,
    mayCall: attemptMayCallProvider,
    settleEstimated: settleEstimatedIn,
  });

/** What an exchange's open holds its call on and keeps its refusal in. */
export const providerExchangeStores = (
  db: Database,
  options: Parameters<typeof createProviderExchangeLedger>[1],
) => ({
  ledger: createProviderExchangeLedger(db, options),
  budgetOf: (call: Parameters<typeof budgetChoiceOfCall>[1]) =>
    budgetChoiceOfCall(db, call),
  recordAccountRefusal: (
    refusal: Parameters<typeof recordBudgetAccountRefusal>[1],
  ) => recordBudgetAccountRefusal(db, refusal),
  recordSessionRefusal: (
    refusal: Parameters<typeof recordSessionLimitRefusal>[1],
  ) => recordSessionLimitRefusal(db, refusal),
});

/**
 * The session reads: a deleted source withholds what it gave, a task's
 * detail counts its threads' activity, and a session's detail says whether
 * an emergency stop holds it and names the binding whose stop holds its
 * channel.
 */
export const createPostgresSessionReader = (
  db: Database,
  options?: Parameters<typeof createSessionReaderWith>[2],
): SessionReader => {
  const sources = { ...sessionSources, readStartingRoutines };
  const reader = createSessionReaderWith(
    db,
    sources,
    options,
    slackSessionCloseParticipation,
  );
  const turnsAsRead = async <T extends TurnRecord>(
    ownerId: string,
    sessionId: string,
    turns: T[],
    readBy: ReadBy | undefined,
  ): Promise<T[]> => {
    let found = await withTurnWords(db, sessionId, turns);
    // What Slack gave them, what of them it did not take, and their files.
    for (const read of [
      withLateAnswers,
      withStoppedThreadPosts,
      withUnreadFiles,
      withUnsentFiles,
      withMessageFiles,
      withSentFiles,
      withoutWithheldFiles,
    ]) {
      found = await read(db, sessionId, found);
    }
    found = await withContinueRefused(db, sessionId, found, {
      held: emergencyStopHolds,
      sources,
    });
    found = await withPersonRoutine(db, ownerId, sessionId, found);
    found = await withoutWithheldPlace(db, sessionId, found, readBy);
    const seen = await withoutUnseenWords(db, sessionId, found, readBy);
    const messages = seen.map(({ message }) => message);
    const named = await agentsNamedIn(db, sessionId, messages, readBy);
    return withStartingRoutines(
      db,
      ownerId,
      seen.map((turn) => ({ ...turn, message: named(turn.message) })),
      sources,
    );
  };
  return {
    ...reader,
    async listTurns(ownerId, sessionId, query, readBy) {
      const page = await reader.listTurns(ownerId, sessionId, query);
      if (!page) return page;
      return {
        ...page,
        items: await turnsAsRead(ownerId, sessionId, page.items, readBy),
      };
    },
    async getTurn(ownerId, sessionId, turnId, readBy) {
      const turn = await reader.getTurn(ownerId, sessionId, turnId);
      if (!turn) return turn;
      const [shown] = await turnsAsRead(ownerId, sessionId, [turn], readBy);
      return shown ?? null;
    },
    async readEvents(ownerId, sessionId, query, readBy) {
      const page = await reader.readEvents(ownerId, sessionId, query);
      if (!page) return page;
      const items = await withoutWithheldCalls(db, sessionId, page.items);
      return {
        ...page,
        items: await withoutUnseenCalls(db, sessionId, items, readBy),
      };
    },
    async getReceipt(ownerId, receiptId) {
      const receipt = await reader.getReceipt(ownerId, receiptId);
      return receipt && withoutWithheldPushFiles(db, receipt);
    },
    async getSession(ownerId, sessionId, viewer) {
      const session = await reader.getSession(ownerId, sessionId, viewer);
      if (!session) return session;
      // A stop refuses start_fresh whatever the session's state says.
      const held = await emergencyStopHolds(db, session.id);
      const stop = await sessionAgentStopOf(db, session.id);
      const binding = await emergencyStopBindingOf(db, session.id);
      const cause = session.durability.checkpoint_pending_cause;
      return {
        ...(held ? actionsWhileHeld(session) : session),
        durability: {
          ...session.durability,
          checkpoint_pending_cause: await saveBlockTold(db, session.id, cause),
        },
        emergency_stop_binding_id: binding?.id ?? null,
        emergency_stop_channel_only: binding?.only ?? null,
        stoppedPlace: binding?.place ?? null,
        emergency_stopped: held,
        agent_emergency_stop: stop,
        audience_count: await sessionAudienceCount(db, session.id),
        progress: await sessionProgressOf(db, session.id),
      };
    },
  };
};

/** A departed person's turns stop as their own interrupt and stop would. */
const departedTurnsSurface = {
  ...continuationSources,
  queuedInputCancelled: slackSessionStopParticipation.queuedInputCancelled,
  ...slackOutsideStopNotices,
};

const onAccessCut: Parameters<typeof createMemberStoreWith>[2] = (
  tx,
  userId,
  workspaceId,
) => endDepartedAsks(tx, userId, workspaceId, cancelAddressRequestsOfPerson);

export const createPostgresMemberStore = (db: Database): MemberStore => ({
  ...createMemberStoreWith(db, departedTurnsSurface, onAccessCut),
  confirmTokenRevoked: (input) => confirmTokenRevoked(db, input),
});

export const { createPostgresAccessEnds, createPostgresLoginDirectoryStore } =
  accessEndsStores(departedTurnsSurface, onAccessCut);

/** Interrupt active turns whose requesters may no longer submit input. */
export const interruptRevokedTurns = (db: Database, workspaceId?: string) =>
  interruptRevokedTurnsWith(db, continuationSources, workspaceId);

/** The upgrade pass over takeover marks, telling threads as a disable does. */
export const releaseSharedTakeoverMarks = (db: Database) =>
  releaseSharedTakeoverMarksWith(db, departedTurnsSurface);

/**
 * Every table with something sealed, the authorities' keys opened and
 * sealed in their store alone. Put together here: the sessions index does
 * not load the store, which access-control loads it through.
 */
export const rewrapInstallationMasterKey = (
  db: Database,
  from: SecretBox,
  to: SecretBox,
) => rewrapInstallationMasterKeyWith(db, from, to, egressCaKeyRewrap);

export const firstInstallationRowNeitherOpens = (
  db: Database,
  from: SecretBox,
  to: SecretBox,
) => firstInstallationRowNeitherOpensWith(db, from, to, egressCaKeyRewrap);

/**
 * The owner's controls: a resume or recovery waits on a channel's stop, and
 * a resumed parked turn carries its sources on.
 */
export const createPostgresSessionControl = (
  db: Database,
  options?: Parameters<typeof createSessionControlWith>[2],
) =>
  createSessionControlWith(
    db,
    {
      sessionHeld: slackSessionInputParticipation.sessionHeld,
      continuedSources: sessionSources.continuedSources,
      notices: slackSessionThreadNotices,
      ...slackOutsideStopNotices,
    },
    options,
  );

/**
 * What the worker's side reads of a session's sources and Slack place,
 * whether a cut-off turn's routine still runs, and the Slack thread its
 * notices go to.
 */
const workerSources = {
  ...sessionSources,
  ...slackSessionPlaceParticipation,
  ...threadPostsParticipation,
  stoppedHandoffs: stoppedHandoffsLine,
  absentConnections: absentConnectionsLine,
  askedLanguage: askedLanguageLine,
  ...routineCutTurnRequester,
  ...slackAskerKind,
  notices: slackSessionThreadNotices,
  ...slackOutsideStopNotices,
  ...routineRunTokens,
  tellWaitEnded: (tx: Database, turn: Parameters<typeof tellWaitEnded>[2]) =>
    tellWaitEnded(
      tx,
      { ...sessionEndingParts, approvals: approvalWaitDeps(tx) },
      turn,
    ),
};

/**
 * The agents, a deletion ending what each would do later on its own and
 * deleting its memory. `deletions` is left out only where no agent is deleted.
 */
export function createPostgresAgentStore(
  db: Database,
  deletions: DeletionRecords = "disabled",
): AgentStore {
  const store = createAgentStoreWith(db, {
    async lock(tx, agent) {
      // Before the sessions: whoever writes an agent's memory holds this first.
      await lockFolder(tx, agent.agentId);
      await agentLaterWork.lock(tx, agent);
    },
    end: async (tx, agent) => ({
      routineIds: await agentLaterWork.end(tx, agent),
      memoryFiles: await purgeAgentMemory(tx, deletions, agent),
    }),
  });
  return {
    ...store,
    async archive(input) {
      const result = await store.archive(input);
      if (result.outcome === "archived" && deletions !== "disabled") {
        // One the store does not take now is written by the reconciler.
        await storePendingRecords(db, deletions).catch(() => {});
      }
      return result;
    },
  };
}

/**
 * The change of an agent's managing team, with what each domain cuts and
 * stops for it.
 */
export const createPostgresManagingTeamStore = (db: Database) =>
  createManagingTeamStoreWith(db, {
    connections: { own: agentOwnConnections, cut: cutAgentOwnConnections },
    addresses: { own: agentOwnAddresses, cut: cutAgentAddresses },
    repositories: { own: agentOwnRepositories, cut: cutAgentRepositories },
    routines: {
      countOn: countRoutinesOn,
      countStopped: countRoutinesStoppedByTeam,
      lock: lockRoutinesOn,
      stop: stopRoutinesOfTeam,
    },
    requests: {
      count: countWaitingRequests,
      lock: lockWaitingSessions,
      cancel: (tx, input) =>
        cancelRequestsOfTeamChange(tx, input, continuationSources),
    },
    addressRequests: {
      count: countAddressRequests,
      async cancel(tx, by) {
        const cancelled = await cancelAddressRequests(tx, by);
        await enqueueAddressRequestsCancelledDms(tx, { ...by, cancelled });
        return cancelled;
      },
    },
  });

export { createPostgresLoginDirectoryAdminStore } from "./surface/access-ends-stores.ts";
export { createPostgresAccountAskPassStore } from "./surface/account-ask-pass.ts";
export { createPostgresAccountNeedStore } from "./surface/account-needs.ts";
export { createPostgresAccountNoticeStore } from "./surface/account-notices.ts";
export { createPostgresAddressAskStore } from "./surface/address-asks.ts";
export * from "./surface/connection-waits.ts";

/** The session shares: a narrower share detaches the session's channel threads. */
export const createPostgresSessionShareStore = (db: Database) =>
  detachingShareStore(db, createSessionShareStore);

/**
 * The requester's stops: cancelled input changes the thread's status, and what
 * the session waits for outside goes on, kept while it rests. A restart ends the
 * session's waits, to be armed again, and its thread's follow-up.
 */
export const createPostgresSessionStops = (db: Database) =>
  createSessionStopsWith(db, {
    ...continuationSources,
    queuedInputCancelled: slackSessionStopParticipation.queuedInputCancelled,
    waitsTakenBack: cancelSessionWaits,
    waitsOpen: async (tx, sessionId) =>
      (await openSessionWaits(tx, sessionId)) +
      (await untoldAnswers(tx, sessionId)),
    ...stopsWork,
    async contextRestarted(tx, restart) {
      await endWaitsOfRestart(tx, restart);
      await dropFollowUpsOfRestart(tx, restart);
    },
  });

/** A session's restarts, and what each ended armed again. */
export const createPostgresSessionRestartStore = (db: Database) =>
  createSessionRestartStoreWith(db, slackWaitNotices);

/** Deletes the notes restarts left once no one may arm their wait again. */
export const forgetRestartedNotes = async (db: Database) =>
  (await forgetWaitNotes(db)) + (await forgetFollowUpNotes(db));

/** The workspace MCP egress, judging a session's place by its Slack threads. */
export const createPostgresWorkspaceMcpEgressStore = (db: Database) =>
  createWorkspaceMcpEgressStoreWith(
    db,
    slackSessionPlaceParticipation,
    tellMcpRefusal,
  );

/** An API connection's requests. */
export const createPostgresApiConnectionRequests = (
  db: Database,
  secretKey: () => SecretBox,
  logger?: SignalTelling["logger"],
): ApiConnectionRequestStore => ({
  ...createPostgresApiConnectionRequestStore(db, { secretKey }),
  // A refusal goes on the sessions' own list, which only they write.
  async refused({ sessionId, attemptId, turnId }, { method, ...refusal }) {
    await keepOwnRefusal(
      db,
      {
        sessionId,
        attemptId,
        turnId,
        ...refusal,
        // A method a row cannot hold is left out rather than the refusal.
        method: egressDenialMethodSchema.safeParse(method).data,
      },
      { notices: slackSessionThreadNotices, logger },
    );
  },
});

/** The agents' memory, judging who reads a turn's answers by its Slack channels. */
export const createPostgresMemoryStore = (
  db: Database,
  deletions: DeletionRecords,
  merge?: Parameters<typeof createMemoryStoreWith>[4],
) =>
  createMemoryStoreWith(
    db,
    slackSessionPlaceParticipation,
    deletions,
    conversationTurnMemory,
    merge,
  );

/** What a DM's turns held, judging the DM's readers by the same. */
export const createPostgresTalkToldStore = (db: Database) =>
  createTalkToldStoreWith(db, slackSessionPlaceParticipation);

/** What an agent was told of its other work, by the same Slack channels. */
export const createPostgresWorkReadStore = (db: Database) =>
  createWorkReadStoreWith(db, slackSessionPlaceParticipation);

/** The agents' memory files a person reads and changes, by the same channels. */
export const createPostgresMemoryFileStore = (
  db: Database,
  deletions: DeletionRecords,
) =>
  createMemoryFileStoreWith(db, memoryChannels, deletions, (viewer) =>
    sessionSources.servedTitle("sessions", { db, viewer }),
  );

/** `sortMemory`, by the same Slack channels. */
export const sortAgentMemory = (
  db: Database,
  slack: Parameters<typeof sortMemory>[2],
) => sortMemory(db, slackSessionPlaceParticipation, slack);

/** The Slack channels a session's answers land in, to ask Slack about. */
export const createPostgresSessionPlaceChannels =
  (db: Database) => (of: Parameters<typeof sessionPlaceChannelsOf>[2]) =>
    sessionPlaceChannelsOf(db, slackSessionPlaceParticipation, of);

/**
 * Whether a session's Slack channels let it use connected tools, and whether
 * an attempt only brings back what the session already held.
 */
export const createPostgresSessionToolsStore = (db: Database) => ({
  placeOf: (of: Parameters<typeof sessionToolsPlaceOf>[2]) =>
    sessionToolsPlaceOf(db, slackSessionPlaceParticipation, of),
  attemptRestores: (attempt: Parameters<typeof attemptRestores>[1]) =>
    attemptRestores(db, attempt),
});

/** The overview: a day's results, and what stands now. */
export const createPostgresOverviewStore = (db: Database) =>
  createOverviewStoreWith(db, {
    sources: sessionSources,
    replyCounts: overviewReplyCounts,
    lastReplyAt,
    replies: overviewReplies,
    stoppedRoutines,
  });

/** The home timeline: no event of a session asked for outside a public channel. */
export const createPostgresTimelineStore = (db: Database) =>
  createTimelineStoreWith(db, {
    linkedOutsidePublicChannel,
    conversationIsDm,
    servedTitle: sessionSources.servedTitle,
    replies: timelineReplies,
  });

/**
 * The agents' budgets: a wait the budget held is judged again as soon as one
 * takes the agent's own work.
 */
export const createPostgresAgentBudgetStore = (db: Database) =>
  createAgentBudgetStoreWith(db, { budgetOpen: recheckBudgetHeldWaits });

const waitWakeParts = {
  ...routineCutTurnRequester,
  ...slackAskerKind,
  budgetOf: readAgentBudget,
  tell: slackWaitNotices,
} satisfies WaitWakeParts;

/** The waits a session's agent arms and takes back. */
export const createPostgresWaitArmStore = (db: Database) =>
  createWaitArmStoreWith(db, {
    budgetOf: readAgentBudget,
    tell: slackWaitNotices,
  });

/** The waits a conversation's turn arms in its thread. */
export const createPostgresConversationWaitStore = (db: Database) =>
  createConversationWaitStoreWith(db, {
    tell: slackWaitNotices,
    tellNoWaitInDm: (turnId) => tellNoWaitInDm(db, turnId),
  });

/** The pass that wakes the waits armed in threads. */
export const createPostgresThreadWaitWakes = (db: Database) =>
  createThreadWaitWakesWith(db, { tell: slackWaitNotices });

/** The waits due to be read from GitHub, and what the reads saw. */
export const createPostgresWaitReadStore = (
  db: Database,
  onError: Parameters<typeof createWaitReadStoreWith>[2] = (_, error) => {
    throw error;
  },
  sessionBudget?: Parameters<typeof createWaitReadStoreWith>[3],
) => createWaitReadStoreWith(db, waitWakeParts, onError, sessionBudget);

/** The work agents hand each other: a session with a wait open goes on. */
export const createPostgresHandoffStore = (
  db: Database,
  onError: Parameters<typeof createHandoffStoreWith>[1]["onError"],
  onUnread: Parameters<typeof createHandoffStoreWith>[1]["onUnread"],
) =>
  createHandoffStoreWith(db, {
    goesOn: sessionHasOpenWait,
    endWaits: endWaitsOfHandedWork,
    placeOf: slackSessionPlaceParticipation.place,
    takeWords,
    tellUnconfirmed: returnsUnconfirmedNotices.tellSession,
    tellBudget: returnsBudgetNotices.tellSession,
    conversationTurnRuns,
    onError,
    onUnread,
  });

/** What came back to threads, for the person who asked as Slack knows them now. */
export const createPostgresTopicHandoffWakes = (db: Database) =>
  createTopicHandoffWakesWith(db, {
    ...slackAskerKind,
    tellUnconfirmed: returnsUnconfirmedNotices.tellTopic,
    tellBudget: returnsBudgetNotices.tellTopic,
  });

/** The work a session was handed and handed on, a deleted source's title withheld. */
export const createPostgresHandoffReader = (db: Database) =>
  createHandoffReaderWith(db, sessionSources.servedTitle);

/** The reconciler's pass that wakes the waits armed in sessions. */
export const runWaitWakes = (
  db: Database,
  sessionBudget: Parameters<typeof runWaitWakesWith>[1],
  onError: Parameters<typeof runWaitWakesWith>[3],
) => runWaitWakesWith(db, sessionBudget, waitWakeParts, onError);

/** The waits whose writers Slack is asked about again. */
export const createPostgresWaitAuthorStore = (db: Database) =>
  createWaitAuthorStoreWith(db, authorsToAsk);

/** The stopped waits an inbox lists, a deleted source's title withheld. */
export const createPostgresStoppedWaitStore = (db: Database) =>
  createStoppedWaitStoreWith(db, sessionSources);

export {
  createPostgresWaitListStore,
  openWaitsOf,
  shortWaitUntil,
  type WaitWakesApplied,
} from "./waits/index.ts";

/** The outcomes, and the task closes, on the activity and hand-off of a task's threads. */
export const createPostgresSessionOutcomes = (db: Database) =>
  createSessionOutcomesWith(db, markPullRequestTold);
export const createPostgresTaskCloses = (db: Database) =>
  createTaskClosesWith(db, slackSessionCloseParticipation);

/** The cleanup of sessions long unused, telling their Slack threads. */
export const createPostgresSessionCleanup = (db: Database) =>
  createSessionCleanupWith(
    db,
    slackSessionCloseParticipation,
    slackSessionCleanupNotices,
  );

/** The owner's list and restore of the sessions the cleanup told or hid. */
export const createPostgresSessionCleanupAdmin = (db: Database) =>
  createSessionCleanupAdminWith(db, sessionSources);

/** The purge of deleted sessions, with what Slack holds of them. */
export const createPostgresSessionPurge = (
  db: Database,
  records: DeletionRecords,
) =>
  createSessionPurgeWith(
    db,
    records,
    slackSessionCloseParticipation,
    slackSessionPurgeParticipation,
  );

/** The pending requests: a deleted source hides its request and title. */
export const createPostgresPendingRequests = (db: Database, box?: SecretBox) =>
  createPendingRequestsWith(
    db,
    { ...continuationSources, ...stopsWork, withheldTurns: judgedTurnsOf },
    box,
  );

/** What `get_status` reads of a session. */
export const sessionStatusReads = (db: Database) => ({
  ...sessionStatusReadsWith(db, sessionSources),
  addressesTold: sessionAddressesTold(db),
});

/** A session's checkpoints, which name no file that nobody is given. */
export const createCheckpointHistorySource = (db: Database) =>
  createCheckpointHistoryWith(db, withheldChanges);

/**
 * The achievement judgments: a session with a deleted source is not judged,
 * and a file that nobody is given is not named.
 */
export const createPostgresAchievementJudgments = (
  db: Database,
): ReturnType<typeof createAchievementJudgmentsWith> => {
  const store = createAchievementJudgmentsWith(db, sessionSources);
  const named = async (items: readonly SessionAchievement[]) =>
    (await withoutWithheldNames(db, items)).map((item) =>
      item.title === null
        ? { ...item, evidence_id: null, payload: null }
        : item,
    );
  return {
    ...store,
    async list(ownerId, sessionId, viewer) {
      const listed = await store.list(ownerId, sessionId, viewer);
      return listed && { ...listed, items: await named(listed.items) };
    },
    async review(input) {
      const result = await store.review(input);
      if (result.outcome !== "reviewed") return result;
      const [achievement = result.achievement] = await named([
        result.achievement,
      ]);
      return { ...result, achievement };
    },
  };
};

/** The judge's calls, of the sessions that are judged alone. */
export const createPostgresJudgmentEgress = (db: Database) =>
  createJudgmentEgressWith(db, sessionSources);

/** The fleet's reads across sessions, with the same sources withheld. */
export const createPostgresSessionFleet = (db: Database) =>
  createSessionFleetWith(db, sessionSources);

/** The console stream's reads, with the same sources withheld. */
export const createPostgresConsoleChanges = (db: Database) =>
  createConsoleChangesWith(db, sessionSources);

/** The reconciler's pass over lapsed parks: a turn carried on keeps its sources. */
export const expireParkedGroups = (
  db: Database,
  options: Parameters<typeof expireParkedGroupsWith>[2],
) =>
  expireParkedGroupsWith(db, continuationSources, options, (tx, input) =>
    tellParkExpired(tx, approvalWaitDeps(tx), input, { stage: "expired" }),
  );

/** The interrupts: a parked turn carried on keeps its sources. */
export const createPostgresTurnInterrupts = (
  db: Database,
  options?: Parameters<typeof createTurnInterruptsWith>[2],
) =>
  createTurnInterruptsWith(
    db,
    { ...continuationSources, ...slackOutsideStopNotices, ...stopsWork },
    options,
  );

/**
 * The worker's side: a delivered input leaves out a deleted source's, and a
 * parked turn carried on keeps its sources.
 */
export const createPostgresWorkerUnitOfWork = (
  db: Database,
  options?: Parameters<typeof createWorkerUnitOfWorkWith>[2],
) => createWorkerUnitOfWorkWith(db, workerSources, options);

/** The scheduler, whose worker side reads sources as createPostgresWorkerUnitOfWork does. */
export const createPostgresSchedulerStore = (
  db: Database,
  options: Parameters<typeof createSchedulerStoreWith>[2],
) => createSchedulerStoreWith(db, workerSources, options);

/** The reconciler's settle of unknown reservations whose call can no longer run. */
export const settleDeadUnknownBudget = (
  db: Database,
  input: Parameters<typeof settleDeadUnknownBudgetWith>[2],
) =>
  settleDeadUnknownBudgetWith(
    db,
    { conversationTurnEnded, settleSessionCall: settleAtHeldIn },
    input,
  );

export {
  credentialLifetimesSection,
  workspaceSettingsSection,
} from "./access-control/setting-section.ts";
export * from "./agents/agent-budget.ts";
export * from "./agents/agent-emergency-stop.ts";
export * from "./agents/channel-search.ts";
export * from "./agents/dm-enabled.ts";
export * from "./agents/public-web-read.ts";
export { agentNameOf } from "./agents/release-agent-name.ts";
export {
  type ActiveAgentCard,
  activeAgentCard,
} from "./agents/session-agents-md.ts";
export * from "./agents/web-search.ts";
export * from "./agents/workspace-emergency-stop.ts";
export { apiConnectionsSection } from "./extensions/api-connections/setting-section.ts";
export { mcpServersSection } from "./extensions/mcp/setting-section.ts";
export {
  githubCeilingSection,
  githubPackagesSection,
  repositoriesSection,
} from "./github/setting-section.ts";
export { createHandoffSaidStops } from "./handoffs/handoff-said-stops.ts";
export { archiveModelCalls } from "./limits/model-call-archives.ts";
export { movedCallsUnread } from "./limits/moved-call-readers.ts";
export { memoryCeilingSection } from "./memory/setting-section.ts";
export type {
  ArchivedObjectSource,
  ArchiveObjectStore,
} from "./sessions/archive-objects.ts";
export { LOST_VERSION } from "./sessions/archive-objects.ts";
export * from "./sessions/image-packages.ts";
export * from "./sessions/repository-attachments.ts";
export * from "./sessions/response-language.ts";
export * from "./sessions/session-attribution.ts";
export {
  archiveSessionEvents,
  restoreSessionEvents,
} from "./sessions/session-event-archives.ts";
export * from "./sessions/session-events.ts";
export { createPostgresSessionForks } from "./sessions/session-forks.ts";
export { sessionStatesOf } from "./sessions/session-state-sql.ts";
export * from "./sessions/session-titles.ts";
export {
  achievementJudgeSection,
  connectionsSection,
  egressSection,
  installationConfigSection,
} from "./sessions/setting-section.ts";
export * from "./sessions/settings-document.ts";
export { endSourceDeletedSession } from "./sessions/source-deletion.ts";
export * from "./sessions/stop-control.ts";
export * from "./sessions/storage-counter-check.ts";
export { endHandedSession } from "./sessions/system-terminate.ts";
export * from "./sessions/task-close.ts";
export * from "./sessions/task-fields.ts";
export * from "./sessions/telemetry-ingest-store.ts";
export * from "./sessions/told-errors.ts";
export * from "./sessions/tool-calls.ts";
export { expireOverdueInterrupts } from "./sessions/turn-interrupts.ts";
export * from "./sessions/worker-startup-totals.ts";
export {
  type SessionPlaceChannel,
  type SessionPlaceParticipation,
  sessionWorkspaceMcpOf,
} from "./sessions/workspace-mcp-egress.ts";
export { sealWorkspaceStamp } from "./sessions/workspace-stamp.ts";
export { createPostgresSettingsTransferStore } from "./settings/settings-transfer-store.ts";
export { notDeleted } from "./soft-delete.ts";
export { endLaterWorkOfDeletedAgents } from "./surface/agent-later-work.ts";
export * from "./surface/agent-proactive.ts";
export * from "./surface/asked-turns.ts";
export * from "./surface/assistant-stores.ts";
export { agentsBoundTo } from "./surface/binding-reads.ts";
export * from "./surface/bot-talk-facts.ts";
export * from "./surface/bound-replies.ts";
export * from "./surface/channel-introduction-turns.ts";
export * from "./surface/channel-introductions.ts";
export { createChannelOwners } from "./surface/channel-owners.ts";
export * from "./surface/channel-scope.ts";
export * from "./surface/code-channel-asks.ts";
export * from "./surface/code-channels.ts";
export {
  type ConversationDeletionRun,
  createPostgresConversationDeletion,
} from "./surface/conversation-deletion.ts";
export { createPostgresConversationHiding } from "./surface/conversation-hiding.ts";
export * from "./surface/conversation-proposals.ts";
export { finishEarlierRecordDeletes } from "./surface/conversation-records.ts";
export * from "./surface/conversation-replies.ts";
export * from "./surface/conversation-rollout.ts";
export * from "./surface/conversation-routes.ts";
export * from "./surface/conversation-tasks.ts";
export { createPostgresDmMoveStore } from "./surface/dm-moves.ts";
export { nameEarlierNotices } from "./surface/earlier-notices.ts";
export {
  EDITED_TEXT_RETENTION_MS,
  type EditedTexts,
  purgeLateEditedTexts,
} from "./surface/edited-texts.ts";
export {
  createPostgresLateFollowUps,
  createPostgresToldFollowUps,
} from "./surface/follow-up-notices.ts";
export * from "./surface/handoff-lines.ts";
export { keepWebReadRefusal, threadOfRoutineRun } from "./surface/index.ts";
export * from "./surface/judgment-answers.ts";
export * from "./surface/judgment-review.ts";
export * from "./surface/look-around-posts.ts";
export * from "./surface/m1-judgments.ts";
export * from "./surface/mcp-connection-impact.ts";
export * from "./surface/member-notices.ts";
export * from "./surface/mention-turn-retries.ts";
export * from "./surface/package-stores.ts";
export { createPostgresPostRemovalStore } from "./surface/post-removals.ts";
export * from "./surface/publish-dms.ts";
export * from "./surface/publish-notices.ts";
export * from "./surface/repository-docker-notices.ts";
export { createPostgresRoutineCardStore } from "./surface/routine-cards.ts";
export {
  routineContinueKey,
  routineDigestKey,
} from "./surface/routine-digest-rows.ts";
export * from "./surface/routine-digests.ts";
export * from "./surface/routine-proposals.ts";
export * from "./surface/routine-run-notices.ts";
export * from "./surface/scheduled-work.ts";
export * from "./surface/session-files.ts";
export * from "./surface/session-links.ts";
export {
  readByMembersOnly,
  slackThreadPlace,
} from "./surface/session-slack-place.ts";
export * from "./surface/shadow-day-results.ts";
export { createPostgresSharedChannelReader } from "./surface/shared-channel-use.ts";
export * from "./surface/slack-exports.ts";
export * from "./surface/spoke-first.ts";
export * from "./surface/surface-binding-listen.ts";
export * from "./surface/surface-bindings.ts";
export * from "./surface/surface-guest-pause.ts";
export * from "./surface/task-proposal-messages.ts";
export * from "./surface/thread-files.ts";
export { createPostgresThreadPeopleReader } from "./surface/thread-people.ts";
export * from "./surface/thread-personal-sessions.ts";
export * from "./surface/thread-posts.ts";
export * from "./surface/unjoined-bindings.ts";
export { createPostgresUnsureAnswerStore } from "./surface/unsure-answers.ts";
export * from "./surface/web-tasks.ts";
export * from "./surface/welcome-due.ts";
export { createWithheldFilesReader } from "./surface/withheld-files.ts";
export * from "./usage/agent-usage.ts";
export { fillCacheHourWrites } from "./usage/cache-hour-writes.ts";
export * from "./usage/metrics-reader.ts";
export { createPostgresModelCallStore } from "./usage/model-call-store.ts";
export * from "./usage/usage-reader.ts";
