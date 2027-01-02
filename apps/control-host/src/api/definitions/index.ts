import { agentCallerLimitsApi } from "./access-control/agent-caller-limits.ts";
import { agentIdentitiesApi } from "./access-control/agent-identities.ts";
import { agentUsageApi } from "./access-control/agent-usage.ts";
import { apiKeysApi } from "./access-control/api-keys.ts";
import { auditLogApi } from "./access-control/audit-log.ts";
import { authApi } from "./access-control/auth.ts";
import { invitesApi } from "./access-control/invites.ts";
import { linkedAccountsApi } from "./access-control/linked-accounts.ts";
import { loginDirectoriesApi } from "./access-control/login-directories.ts";
import { loginProvidersApi } from "./access-control/login-providers.ts";
import { loginSessionsApi } from "./access-control/login-sessions.ts";
import { loginSettingsApi } from "./access-control/login-settings.ts";
import { memberPhotoApi } from "./access-control/member-photo.ts";
import { membersApi } from "./access-control/members.ts";
import { outputRetentionApi } from "./access-control/output-retention.ts";
import { passwordResetApi } from "./access-control/password-reset.ts";
import { permissionsApi } from "./access-control/permissions.ts";
import { reauthApi } from "./access-control/reauth.ts";
import { sessionSharesApi } from "./access-control/session-shares.ts";
import { teamsApi } from "./access-control/teams.ts";
import { viewMarksApi } from "./access-control/view-marks.ts";
import { workspaceEmergencyStopApi } from "./access-control/workspace-emergency-stop.ts";
import { workspacesApi } from "./access-control/workspaces.ts";
import { pullRequestsApi } from "./action/pull-requests.ts";
import { agentBudgetApi } from "./agents/agent-budget.ts";
import { agentBudgetAlertsApi } from "./agents/agent-budget-alerts.ts";
import { agentEmergencyStopApi } from "./agents/agent-emergency-stop.ts";
import { agentHistoryApi } from "./agents/agent-history.ts";
import { agentsApi } from "./agents/agents.ts";
import { assistantApi } from "./agents/assistant.ts";
import { autoModeAllowRulesApi } from "./agents/auto-mode-allow-rules.ts";
import { builtinToolsApi } from "./agents/builtin-tools.ts";
import { channelSearchApi } from "./agents/channel-search.ts";
import { dmSettingsApi } from "./agents/dm-settings.ts";
import { publicWebReadApi } from "./agents/public-web-read.ts";
import { repositoryDockerNoticesApi } from "./agents/repository-docker-notices.ts";
import { routinesApi } from "./agents/routines.ts";
import { webSearchApi } from "./agents/web-search.ts";
import { appApi } from "./app.ts";
import { apiConnectionsApi } from "./extensions/api-connections/routes.ts";
import { agentMcpApi } from "./extensions/mcp/agent-mcp.ts";
import { personalMcpConnectionsApi } from "./extensions/mcp/personal-mcp-connections.ts";
import { workspaceMcpServersApi } from "./extensions/mcp/workspace-mcp-servers.ts";
import { skillRepositoriesApi } from "./extensions/skills/skill-repositories.ts";
import { skillsApi } from "./extensions/skills/skills.ts";
import { agentGithubApi } from "./github/agent-github.ts";
import { githubAppApi } from "./github/github-app.ts";
import { githubRepositoriesApi } from "./github/github-repositories.ts";
import { githubSettingsApi } from "./github/github-settings.ts";
import { githubWebhookApi } from "./github/github-webhook.ts";
import { githubWebhookSettingsApi } from "./github/github-webhook-settings.ts";
import { githubWorkApi } from "./github/github-work.ts";
import { repositoryEnvironmentsApi } from "./github/repository-environments.ts";
import { sessionHandoffsApi } from "./handoffs/session-handoffs.ts";
import { conversationRuntimeTokensApi } from "./limits/conversation-runtime-tokens.ts";
import { installationConfigApi } from "./limits/installation-config.ts";
import { installationStatusApi } from "./limits/installation-status.ts";
import { lostCheckpointNoticesApi } from "./limits/lost-checkpoint-notices.ts";
import { monitoringApi } from "./limits/monitoring.ts";
import { memoryAccessApi } from "./memory/memory-access.ts";
import { memoryFilesApi } from "./memory/memory-files.ts";
import { memoryRefusalsApi } from "./memory/memory-refusals.ts";
import { packageSecurityApi } from "./package-security/package-security.ts";
import { personRoutinesApi } from "./routines/person-routines.ts";
import { achievementsApi } from "./sessions/achievements.ts";
import { closeApi } from "./sessions/close.ts";
import { consoleStreamApi } from "./sessions/console-stream.ts";
import { egressAccessesApi } from "./sessions/egress-accesses.ts";
import { egressDenialsApi } from "./sessions/egress-denials.ts";
import { egressLogApi } from "./sessions/egress-log.ts";
import { eventsApi } from "./sessions/events.ts";
import { executionRevocationsApi } from "./sessions/execution-revocations.ts";
import { filesApi } from "./sessions/files.ts";
import { installationSettingsApi } from "./sessions/installation-settings.ts";
import { interruptApi } from "./sessions/interrupt.ts";
import { launchRecordsApi } from "./sessions/launch-records.ts";
import { outputsApi } from "./sessions/outputs.ts";
import { overviewApi } from "./sessions/overview.ts";
import { pauseApi } from "./sessions/pause.ts";
import { pendingApi } from "./sessions/pending.ts";
import { receiptsApi } from "./sessions/receipts.ts";
import { restartApi } from "./sessions/restart.ts";
import { sessionCarryApi } from "./sessions/session-carry.ts";
import { sessionThreadsApi } from "./sessions/session-threads.ts";
import { sessionsApi } from "./sessions/sessions.ts";
import { timelineApi } from "./sessions/timeline.ts";
import { turnToolCallsApi } from "./sessions/turn-tool-calls.ts";
import { unusedSessionsApi } from "./sessions/unused-sessions.ts";
import { agentProactiveApi } from "./surface/agent-proactive.ts";
import { agentRoutineDigestApi } from "./surface/agent-routine-digest.ts";
import { conversationFollowUpsApi } from "./surface/conversation-follow-ups.ts";
import { conversationHidingApi } from "./surface/conversation-hiding.ts";
import { conversationTurnsApi } from "./surface/conversation-turns.ts";
import { directMessageWritesApi } from "./surface/direct-message-writes.ts";
import { directMessagesApi } from "./surface/direct-messages.ts";
import { ownAccountWorkApi } from "./surface/own-account-work.ts";
import { routineCardsApi } from "./surface/routine-cards.ts";
import { shadowDayResultsApi } from "./surface/shadow-day-results.ts";
import { slackAppApprovalsApi } from "./surface/slack-app-approvals.ts";
import { slackAppsApi } from "./surface/slack-apps.ts";
import { slackBindingsApi } from "./surface/slack-bindings.ts";
import { slackChannelsApi } from "./surface/slack-channels.ts";
import { slackConversationApi } from "./surface/slack-conversation.ts";
import { slackEventsApi } from "./surface/slack-events.ts";
import { slackInstallApi } from "./surface/slack-install.ts";
import { slackInstructionsHeadApi } from "./surface/slack-instructions-head.ts";
import { slackInteractionsApi } from "./surface/slack-interactions.ts";
import { slackJudgmentsApi } from "./surface/slack-judgments.ts";
import { slackOverduePurgesApi } from "./surface/slack-overdue-purges.ts";
import { slackSecretsApi } from "./surface/slack-secrets.ts";
import { slackSettingsApi } from "./surface/slack-settings.ts";
import { slackSystemAppApi } from "./surface/slack-system-app.ts";
import { spokeFirstApi } from "./surface/spoke-first.ts";
import { systemNoticesApi } from "./surface/system-notices.ts";
import { taskProposalStartApi } from "./surface/task-proposal-start.ts";
import { teamTalkApi } from "./surface/team-talk.ts";
import { watchesApi } from "./surface/watches.ts";
import { modelCallsApi } from "./usage/model-calls.ts";
import { usageApi } from "./usage/usage.ts";
import { egressAllowRequestsApi } from "./workers/egress-allow-requests.ts";
import { egressCaApi } from "./workers/egress-ca.ts";
import { egressDestinationsApi } from "./workers/egress-destinations.ts";
import { imagePackagesApi } from "./workers/image-packages.ts";

// The document lists the operations in this order.
export const API = {
  ...appApi,
  ...authApi,
  ...passwordResetApi,
  ...workspacesApi,
  ...outputRetentionApi,
  ...auditLogApi,
  ...workspaceEmergencyStopApi,
  ...slackSecretsApi,
  ...slackOverduePurgesApi,
  ...githubAppApi,
  ...githubRepositoriesApi,
  ...githubSettingsApi,
  ...slackAppApprovalsApi,
  ...slackAppsApi,
  ...slackSystemAppApi,
  ...loginProvidersApi,
  ...loginDirectoriesApi,
  ...loginSettingsApi,
  ...slackSettingsApi,
  ...githubWebhookSettingsApi,
  ...monitoringApi,
  ...installationConfigApi,
  ...lostCheckpointNoticesApi,
  ...installationStatusApi,
  ...conversationRuntimeTokensApi,
  ...reauthApi,
  ...loginSessionsApi,
  ...viewMarksApi,
  ...sessionsApi,
  ...overviewApi,
  ...timelineApi,
  ...sessionSharesApi,
  ...unusedSessionsApi,
  ...conversationHidingApi,
  ...pullRequestsApi,
  ...executionRevocationsApi,
  ...usageApi,
  ...outputsApi,
  ...filesApi,
  ...sessionHandoffsApi,
  ...sessionCarryApi,
  ...sessionThreadsApi,
  ...ownAccountWorkApi,
  ...turnToolCallsApi,
  ...eventsApi,
  ...consoleStreamApi,
  ...pendingApi,
  ...githubWorkApi,
  ...egressAccessesApi,
  ...launchRecordsApi,
  ...egressLogApi,
  ...egressDenialsApi,
  ...achievementsApi,
  ...interruptApi,
  ...pauseApi,
  ...closeApi,
  ...restartApi,
  ...watchesApi,
  ...invitesApi,
  ...membersApi,
  ...memberPhotoApi,
  ...apiKeysApi,
  ...linkedAccountsApi,
  ...agentsApi,
  ...agentHistoryApi,
  ...shadowDayResultsApi,
  ...assistantApi,
  ...personRoutinesApi,
  ...workspaceMcpServersApi,
  ...apiConnectionsApi,
  ...egressDestinationsApi,
  ...egressCaApi,
  ...imagePackagesApi,
  ...egressAllowRequestsApi,
  ...personalMcpConnectionsApi,
  ...skillsApi,
  ...skillRepositoriesApi,
  ...agentIdentitiesApi,
  ...slackBindingsApi,
  ...slackJudgmentsApi,
  ...spokeFirstApi,
  ...conversationTurnsApi,
  ...taskProposalStartApi,
  ...systemNoticesApi,
  ...conversationFollowUpsApi,
  ...directMessagesApi,
  ...directMessageWritesApi,
  ...teamTalkApi,
  ...memoryRefusalsApi,
  ...memoryFilesApi,
  ...memoryAccessApi,
  ...dmSettingsApi,
  ...builtinToolsApi,
  ...webSearchApi,
  ...channelSearchApi,
  ...publicWebReadApi,
  ...agentEmergencyStopApi,
  ...agentBudgetApi,
  ...agentBudgetAlertsApi,
  ...routinesApi,
  ...agentRoutineDigestApi,
  ...routineCardsApi,
  ...slackInstructionsHeadApi,
  ...slackChannelsApi,
  ...slackConversationApi,
  ...agentProactiveApi,
  ...agentGithubApi,
  ...agentMcpApi,
  ...slackInstallApi,
  ...slackEventsApi,
  ...slackInteractionsApi,
  ...githubWebhookApi,
  ...permissionsApi,
  ...teamsApi,
  ...agentUsageApi,
  ...agentCallerLimitsApi,
  ...repositoryDockerNoticesApi,
  ...installationSettingsApi,
  ...receiptsApi,
  ...modelCallsApi,
  ...packageSecurityApi,
  ...repositoryEnvironmentsApi,
  ...autoModeAllowRulesApi,
};
