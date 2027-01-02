import { flowEn, formsEn, sessionsEn } from "@werft-ai/react";
import { accessLogEn } from "./access-log.ts";
import { achievementRulesEn } from "./achievement-rules.ts";
import { achievementsEn } from "./achievements.ts";
import { agentAccessEn } from "./agent-access.ts";
import { agentAdminsEn } from "./agent-admins.ts";
import { agentBudgetEn } from "./agent-budget.ts";
import { agentBudgetsEn } from "./agent-budgets.ts";
import { agentConversationsEn } from "./agent-conversations.ts";
import { agentDockerEn } from "./agent-docker.ts";
import { agentEmergencyStopEn } from "./agent-emergency-stop.ts";
import { agentFollowUpsEn } from "./agent-follow-ups.ts";
import { agentGitHubEn } from "./agent-github.ts";
import { agentInstructionsEn } from "./agent-instructions.ts";
import { agentIsolationEn } from "./agent-isolation.ts";
import { agentListEn } from "./agent-list.ts";
import { agentMemoryEn } from "./agent-memory.ts";
import { agentMenuEn } from "./agent-menu.ts";
import { agentNewEn } from "./agent-new.ts";
import { agentOverviewEn } from "./agent-overview.ts";
import { agentPackagesEn } from "./agent-packages.ts";
import { agentProposalsEn } from "./agent-proposals.ts";
import { agentRoutinesEn } from "./agent-routines.ts";
import { agentSettingsEn } from "./agent-settings.ts";
import { agentSettingsHistoryEn } from "./agent-settings-history.ts";
import { agentSkillsEn } from "./agent-skills.ts";
import { agentSlackEn } from "./agent-slack.ts";
import { agentSpokeFirstEn } from "./agent-spoke-first.ts";
import { agentUsageEn } from "./agent-usage.ts";
import { allowRulesEn } from "./allow-rules.ts";
import { apiKeysEn } from "./api-keys.ts";
import { assistantEn } from "./assistant.ts";
import { auditExportEn } from "./audit-export.ts";
import { auditLogEn } from "./audit-log.ts";
import { auditViewEn } from "./audit-view.ts";
import { authEn } from "./auth.ts";
import { budgetZeroEn } from "./budget-zero.ts";
import { characterEn } from "./character.ts";
import { commonEn } from "./common.ts";
import { conversationRuntimesEn } from "./conversation-runtimes.ts";
import { dmEn } from "./dm.ts";
import { dmTalkEn } from "./dm-talk.ts";
import { errorsEn } from "./errors.ts";
import { executionLimitsEn } from "./execution-limits.ts";
import { githubEn } from "./github.ts";
import { githubDeliveriesEn } from "./github-deliveries.ts";
import { githubReceiveEn } from "./github-receive.ts";
import { githubUserLinkEn } from "./github-user-link.ts";
import { googleDriveEn } from "./google-drive.ts";
import { hiddenConversationsEn } from "./hidden-conversations.ts";
import { homeEn } from "./home.ts";
import { inboxEn } from "./inbox.ts";
import type { MessageKey } from "./ko.ts";
import { linkedEn } from "./linked.ts";
import { loginDirectoryEn } from "./login-directory.ts";
import { loginMethodsEn } from "./login-methods.ts";
import { loginProvidersEn } from "./login-providers.ts";
import { loginSessionsEn } from "./login-sessions.ts";
import { managingTeamChangeEn } from "./managing-team-change.ts";
import { mcpToolChangesEn } from "./mcp-tool-changes.ts";
import { membersEn } from "./members.ts";
import { memoryAccessEn } from "./memory-access.ts";
import { menuEn } from "./menu.ts";
import { modelsEn } from "./models.ts";
import { monitoringEn } from "./monitoring.ts";
import { networkAccessEn } from "./network-access.ts";
import { outputsEn } from "./outputs.ts";
import { ownAccountEn } from "./own-account.ts";
import { packageSecurityEn } from "./package-security.ts";
import { partsEn } from "./parts.ts";
import { permissionsEn } from "./permissions.ts";
import { personalMcpEn } from "./personal-mcp.ts";
import { preferencesEn } from "./preferences.ts";
import { rosterEn } from "./roster.ts";
import { routineCardsEn } from "./routine-cards.ts";
import { runtimePackagesEn } from "./runtime-packages.ts";
import { secretsEn } from "./secrets.ts";
import { sessionCarryEn } from "./session-carry.ts";
import { sessionEmergencyStopEn } from "./session-emergency-stop.ts";
import { sessionListEn } from "./session-list.ts";
import { sessionTaskEn } from "./session-task.ts";
import { settingRowsEn } from "./setting-rows.ts";
import { settingsEn } from "./settings.ts";
import { settingsTransferEn } from "./settings-transfer.ts";
import { sharedChannelsEn } from "./shared-channels.ts";
import { shellEn } from "./shell.ts";
import { skillLibraryEn } from "./skill-library.ts";
import { skillRepositoriesEn } from "./skill-repositories.ts";
import { skillRepositoryEn } from "./skill-repository.ts";
import { skillRepositorySkillsEn } from "./skill-repository-skills.ts";
import { skillRepositoryWaitEn } from "./skill-repository-wait.ts";
import { skillReviewEn } from "./skill-review.ts";
import { slackApprovalsEn } from "./slack-approvals.ts";
import { stepsScreensEn } from "./steps-screens.ts";
import { teamsEn } from "./teams.ts";
import { toolPermissionsEn } from "./tool-permissions.ts";
import { usageEn } from "./usage.ts";
import { usingAgentsEn } from "./using-agents.ts";
import { watchedWaitsEn } from "./watched-waits.ts";
import { workspaceEn } from "./workspace.ts";
import { workspaceGeneralEn } from "./workspace-general.ts";
import { workspaceMcpEn } from "./workspace-mcp.ts";
import { workspaceSlackSystemEn } from "./workspace-slack-system.ts";

export const slackEn = {
  "slack.error.config":
    "Slack app creation needs workspace configuration. Ask an owner to configure it.",
  "slack.error.refused":
    "Slack refused the request (code: {code}). Give the code to an owner.",
  "slack.error.noAnswer":
    "Slack did not answer, so the install could not finish. Start the install again from the Slack page.",
  "slack.error.unknown":
    "The request could not be processed, and trying again may not help (code: {code}). Give the code to an owner.",
  "slack.error.consoleOrigin":
    "The console's public address (CONSOLE_ORIGIN) is not set, so no Slack app can be created. Ask an owner to configure it.",
  "slack.error.eventsUrl":
    "No https address is known for Slack to send events to. Ask an owner to set CONSOLE_ORIGIN, or, when events enter apart from the console, have an owner fill in “{setting.slack_events_address.name}” under {menu.workspaceSettings} > {menu.group.connections} > {menu.slack}.",
  "slack.error.creating":
    "The app is being created. Refresh in a moment to see how it went.",
  "slack.error.notInstalled":
    "Install the Slack app before connecting channels.",
  "slack.error.denied":
    "Slack installation was declined. You can install again from the Slack page.",
  "slack.error.expired":
    "The installation link expired or was already used. Install again from the Slack page.",
  "slack.error.gone":
    "Slack no longer has this app. Delete it under Danger zone, then install again to create a new one.",
  "slack.error.rejected":
    "The Slack app or workspace did not match. Start again from the Slack page.",
  "slack.error.cursor":
    "The channel list changed. Refresh to search again from the beginning.",
  "slack.error.botUnknown":
    "Not an active bot of this Slack workspace: a deleted or deactivated bot, or a person's account.",
  "slack.error.botOwn": "This agent's own bot cannot be chosen.",
  "slack.error.botWerftAgent":
    "This bot belongs to another agent of this Werft. Agents cannot call each other over Slack.",
  "slack.error.botOtherTeam":
    "A bot of another Slack workspace. Bots that come in through Slack Connect cannot be chosen.",
  "agents.flow.channels": "Connect channels",
  "slack.app": "Slack app",
  "slack.installLeft.eventsUrl":
    "The app is installed, but with no https address to receive events, Slack events were not registered. Save an events address in the workspace Slack settings, then press Recheck on the Slack page.",
  "slack.installLeft.finalize":
    "The app is installed, but event registration and channel joins did not finish. Recheck the events address on the Slack page and look at the channel states.",
  "slack.installLeft.configError":
    "The app is installed, but Slack refused the app's token or permissions, so the channels could not be checked. See why on the Slack page's channel list.",
  "slack.installLeft.joinFailed":
    "The app is installed, but the bot could not join a channel. See why on the Slack page's channel list.",
  "slack.joinHintAuto":
    "The bot automatically joins public channels when responses are enabled. Invite the bot to private channels with /invite.",
  "slack.appId": "App ID",
  "slack.state.none": "Not created",
  "slack.state.pending": "Awaiting installation",
  "slack.state.connected": "Connected",
  "slack.state.reinstall": "Reinstall required",
  "slack.channelsLocked.title":
    "Channels can't be picked until Slack checks the Request URL",
  "slack.channelsLocked.bodyRecheck":
    "First, open this app in Slack. Any event Slack sends confirms the URL right away, and this notice goes away on its own. Recheck only sends the current URL to Slack again, and Slack may not check an unchanged URL again. If nothing changes, someone who can open this app's settings in Slack has to press Verify (or Retry) under Event Subscriptions.",
  "slack.channelsLocked.body":
    "First, open this app in Slack. Any event Slack sends confirms the URL right away, and this notice goes away on its own. If nothing changes, someone who can open this app's settings in Slack has to press Verify (or Retry) under Event Subscriptions.",
  "slack.channelsLocked.open": "Open Event Subscriptions",
  "slack.eventsUrl.title": "Events Request URL",
  "slack.eventsUrl.hint":
    "Where Slack sends invites, mentions and DMs. Recheck sends the current URL to the app's settings again. When Slack sends its check, it is answered automatically.",
  "slack.eventsUrl.verified": "Checked by Slack",
  "slack.eventsUrl.pending": "Waiting for Slack",
  "slack.eventsUrl.failed": "Registration failed",
  "slack.eventsUrl.unsent": "Not sent yet",
  "slack.eventsUrl.recheck": "Recheck",
  "slack.eventsUrl.checking": "Checking with Slack again.",
  "slack.eventsUrl.done": "Slack has checked the Request URL.",
  "slack.eventsUrl.reinstall":
    "The manifest was sent to Slack again. It adds permissions to the app, which apply once the app is installed again.",
  "slack.eventsUrl.sent":
    "The Request URL was sent to Slack again. Slack may not check an unchanged URL again. If it keeps waiting, open this app in Slack.",
  "slack.manifestSync.needed": "Update needed",
  "slack.manifestSync.config_token_inactive":
    "The App Configuration Token is not active, so Werft could not check or update this app's Slack settings. It may not receive newly added events. Enter the token again, then press Recheck.",
  "slack.manifestSync.events_url_unset":
    "No events address is known, so this app's Slack settings could not be updated. Check the address in the Slack integration settings, then press Recheck.",
  "slack.manifestSync.slack_refused":
    "Slack refused to update this app's settings. It may not receive newly added events. Press Recheck; otherwise the server tries again when it next starts.",
  "slack.manifestSync.no_answer":
    "Slack did not answer the update of this app's settings. It may not receive newly added events. Press Recheck; otherwise the server tries again when it next starts.",
  "slack.repositoryRequired.title": "Sessions can't start from Slack",
  "slack.repositoryRequired.body":
    "Slack sessions can't start on the current settings ({settings}). Their repository left the catalog or is not allowed by the workspace ceiling, or the agent's GitHub settings can't be read. Slack mentions and DMs are refused and only a notice is left in the thread. You can still connect. Check the GitHub settings and save again under {menu.instructions}, and new settings are made.",
  "slack.issuerChanged.title": "Made by another Slack user",
  "slack.issuerChanged.body":
    "Slack user {previous} made this app, but the App Configuration Token now belongs to {user}. That token may not be able to install or change the app. If installing fails, register {previous}'s token again or add {user} as a collaborator on the app. If the app was already deleted in Slack, delete it under Danger zone and install again.",
  "slack.teamChanged.title": "Made in another Slack workspace",
  "slack.teamChanged.installed":
    "This app keeps working as it is. But it was made in Slack workspace {from}, and the App Configuration Token is now {to}'s, so the app can't be reinstalled or have its settings changed. If you need to, have a workspace owner register a token of {from} again. To move to {to}, delete the app and create it again. Once deleted, the agent can't answer in Slack until the new app is installed.",
  "slack.teamChanged.notInstalled":
    "This app was made in Slack workspace {from}, but the App Configuration Token is now {to}'s, so it can't be installed. Once a workspace owner registers a token of {from} again, you can install this app. To install in {to}, delete the app and create it again.",
  "slack.teamChanged.delete":
    "The current App Configuration Token may not be able to delete this app, which is in Slack workspace {from}. If so, it stays there: delete it yourself in Slack's app management page (api.slack.com/apps).",
  "slack.error.teamChanged":
    "The install was not started: the app was made in Slack workspace {from}, but the App Configuration Token is now {to}'s. An app already installed keeps working. Install after a workspace owner registers a token of {from} again, or, to install in {to}, delete the app and create it again.",
  "slack.settingsUnavailable.title": "Sessions can't start from Slack",
  "slack.settingsUnavailable.body":
    "The current settings' model connection ({settings}) was disabled, or its model left the connection's model list. Slack mentions and DMs are refused and only a notice is left in the thread. Under {menu.instructions}, choose a connection and model you can use and save, and new settings are made.",
  "slack.noActiveSettings.title": "No current settings",
  "slack.noActiveSettings.body":
    "Until the first settings are in use, Slack mentions and DMs are refused and only a notice is left in the thread. Under {menu.instructions}, choose a connection and model and save, and the first settings are made.",
  "slack.state.error": "Error",
  "slack.createInstall": "Create and install Slack app",
  "slack.configToken.unset":
    "No App Configuration Token is registered for the workspace, so no app can be made.",
  "slack.configToken.needs_reentry":
    "The workspace's stored token can no longer be used, so no app can be made.",
  "slack.configToken.settings":
    "Register the token in the workspace's {menu.slack} settings",
  "slack.configToken.askAdmin": "Ask an owner to register the token.",
  "slack.install": "Install Slack app",
  "slack.reinstall": "Reinstall",
  "slack.working": "Preparing…",
  "slack.refresh": "Refresh",
  "slack.delete": "Delete app",
  "slack.deleteTitle": "Delete the Slack app",
  "slack.deleteWarning":
    "Deletes the Slack app and its stored credentials. This cannot be undone.",
  "slack.deleted": "Slack app deleted.",
  "slack.deletedStillCleaning":
    "Slack app deleted. Slack hasn't answered yet, so Werft keeps trying to clean up there.",
  "slack.deletedCleanupFailed":
    "Slack app deleted in Werft, but Slack's side could not be cleaned up. Delete the app in Slack's app management page (api.slack.com/apps).",
  "slack.deletedTokenUnreadable":
    "Slack app deleted in Werft, but its bot token could not be opened on this server (the key differs, or the stored value is damaged), so it was not revoked in Slack. Revoke it yourself in the app's settings (api.slack.com/apps, OAuth & Permissions), and delete the app there if it is still listed.",
  "slack.revoke": "Disconnect",
  "slack.revokeTitle": "Disconnect Slack",
  "slack.revokeWarning":
    "All its channel connections are revoked too, and it takes no more messages from Slack. The app stays, but once it is installed again the channels have to be connected anew.",
  "slack.revoked": "Slack disconnected.",
  "slack.activateFirst": "Turn on the agent before creating its Slack app.",
  "slack.saved": "Channel use saved.",
  "slack.homeSaved": "Home channel set.",
  "slack.noHome": "No home channel",
  "slack.noHomeHint":
    "Notices and proposals for the home channel are no longer posted.",
  "slack.clearHome": "Remove home",
  "slack.homeCleared": "Home channel removed.",
  "slack.homeArchivedWhy":
    "This channel is archived in Slack, so nothing can be posted there. Choose a new home channel.",
  "slack.channelConnected": "Channel connected.",
  "slack.home": "Home channel",
  "slack.codeChannel": "Code channel",
  "slack.homeShort": "Home",
  "slack.setHome": "Set home",
  "slack.homeStep": "Set a home channel",
  "slack.pickHome": "Choose home channel",
  "slack.homeStepHint":
    "First choose the home channel where the agent posts its introduction and notices. The channel you choose is in use right away. For a private channel, invite the bot there with /invite.",
  "slack.channelHome": "Set home: {channel}",
  "slack.channelConnect": "Connect {channel}",
  "slack.channelsAudience":
    "People outside the responsible team read the replies in these channels too.",
  "slack.connectedChannels": "Connected channels",
  "slack.noConnectedChannels": "No connected channels",
  "slack.addChannelHint":
    "Choose Add channel to select where this agent responds.",
  "slack.addChannel": "Add channel",
  "slack.tokenManage": "Manage in the workspace's {menu.slack} settings",
  "slack.appsEmpty": "This agent has no Slack app yet.",
  "slack.appName": "{name} app",
  "slack.appMenu": "Slack app menu",
  "slack.proactive": "Propose first",
  "slack.proactive.hint":
    "It reads channel messages without being called and proposes work it finds. A person starts it. Reading costs model usage.",
  "slack.proactive.firstDay.waiting":
    "It answers when called from now on. It starts proposing first a day after its first channel invite.",
  "slack.proactive.firstDay.listening":
    "It answers when called from now on. It starts proposing first at {time}.",
  "slack.proactive.unavailable":
    "This install has no response server, so Propose first cannot be turned on. When called, it opens a session to answer.",
  "slack.proactive.changedSlackBy": "Changed in Slack by {name}",
  "slack.proactive.changedSlack": "Changed in Slack",
  "slack.proactive.changedWebBy": "Changed on the web by {name}",
  "slack.proactive.changedWeb": "Changed on the web",
  "slack.proactive.savedOn": "Propose first is on.",
  "slack.proactive.savedOff": "Propose first is off.",
  "slack.channelColumn": "Channel",
  "slack.reportColumn": "Reports",
  "slack.report.notify_only": "Notifications only",
  "slack.report.progress": "One progress message",
  "slack.report.per_step": "A new post per step",
  "slack.report.default": "Default",
  "slack.report.defaultNow": "Now: {mode}",
  "slack.reportSaved":
    "Reports saved. Work under way that has no setting of its own uses it at once.",
  "slack.reportFailed": "Could not save reports for {channel}. {reason}",
  "slack.agentAccount.column": "Agent account",
  "slack.agentAccount.of": "Use the agent's account in {channel}",
  "slack.agentAccount.saved": "Agent account setting saved.",
  "slack.agentAccount.failed":
    "Could not save the agent's account for {channel}. {reason}",
  "slack.agentAccount.external":
    "The agent's account can't be turned on in a channel shared with another organization.",
  "slack.agentAccount.sharingUnknown":
    "Slack didn't say whether another organization shares this channel, so it wasn't turned on. Try again shortly.",
  "slack.agentAccount.guest":
    "The agent's account can't be turned on in a channel with a guest or someone from another organization in it.",
  "slack.agentAccount.guestUnknown":
    "Slack didn't say whether a guest or someone from another organization is in this channel, so it wasn't turned on. Try again shortly.",
  "slack.agentAccount.pausedShort": "Paused",
  "slack.agentAccount.paused":
    "Paused: a guest or someone from another organization joined",
  "slack.agentAccount.pausedAt":
    "Paused since {at}. You can turn it back on once every guest and everyone from another organization has left",
  "slack.agentAccount.resume": "Turn back on",
  "slack.agentAccount.resumeOf":
    "Turn the agent's account back on in {channel}",
  "slack.judgments": "Recent activity",
  "slack.judgments.hint": "What it decided about answering channel messages.",
  "slack.judgments.visibleOnly":
    "A private channel's records are shown only to people in that channel, and the numbers count only the channels you can see.",
  "slack.judgments.hintQuiet":
    "It does not propose first for now. When called, it still answers.",
  "slack.judgments.hintOn":
    "A conversation turn answers posts judged worth an answer (it may still choose not to).",
  "slack.judgments.knobs":
    "If judgments come too often or too rarely, adjust Propose first or the agent instructions. The cost of judgments comes from this agent's monthly budget.",
  "slack.judgments.forbidden":
    "Only workspace owners and this agent's managers see its recent activity.",
  "slack.judgments.loading": "Loading recent activity",
  "slack.judgments.empty": "No activity to show",
  "slack.judgments.emptyHint":
    "They appear once Propose first is on and a channel listens to every message.",
  "slack.judgments.byChannel": "Judgments by channel",
  "slack.judgments.count": "Judgments",
  "slack.judgments.deferred": "Deferred",
  "slack.judgments.unlistenedDropped": "Dropped unlistened (all time)",
  "slack.judgments.unjudgedDropped": "Dropped unjudged (all time)",
  "slack.judgments.speakRate": "Answer rate",
  "slack.judgments.speakOf": "{percent}% ({speak})",
  "slack.judgments.reasons": "Reason codes",
  "slack.judgments.reasonCount": "{reason} {count}",
  "slack.judgments.proposals":
    "Task proposals in the last {days} days: {count}",
  "slack.judgments.proposalResultCount": "{result} {count}",
  "slack.judgments.recent": "Recent judgments",
  "slack.judgments.when": "Judged",
  "slack.judgments.reasonFilter": "Filter by reason",
  "slack.judgments.reasonAll": "All reasons",
  "slack.judgments.recentNone": "No recent judgment matches the chosen filters",
  "slack.judgments.answerFilter": "Filter by outcome",
  "slack.judgments.answerAll": "All outcomes",
  "slack.judgments.answer": "Outcome",
  "slack.judgments.answerNone": "None",
  "slack.judgments.answeredWithLater": "Answered with a later message",
  "slack.judgments.answer.replied": "Decided to reply",
  "slack.judgments.answer.no_reply": "Decided not to reply",
  "slack.judgments.answer.no_decision": "Ended with no decision",
  "slack.judgments.answer.budget_refused": "Budget refused",
  "slack.judgments.answer.source_deleted": "Source message deleted",
  "slack.judgments.answer.channel_stopped": "Channel stopped",
  "slack.judgments.answer.not_started": "Not started",
  "slack.judgments.message": "Slack message",
  "slack.judgments.speak": "Answer",
  "slack.judgments.quiet": "Listen only",
  "slack.judgments.open": "View in Slack",
  "slack.judgments.openOf": "View the message in {channel} in Slack",
  "slack.judgments.noSettings":
    "There are no current settings, so judgments have no agent instructions.",
  "slack.judgments.noSnapshot":
    "The current settings were made before instructions were kept, so judgments use the fixed criteria only. Saving a change to the settings picks up the repository's instructions.",
  "slack.judgments.noRepository":
    "Judgments use the agent instructions. If you connect a repository, its AGENTS.md is used as well.",
  "slack.judgments.instructions":
    "M1 instructions: settings {settings}, commit {commit}",
  "slack.judgments.instructionsAbsent":
    "M1 instructions: settings {settings}, commit {commit} has no instruction file, so judgments use the fixed criteria only.",
  "slack.judgments.instructionsNewer":
    "The repository has newer instructions. Saving a change to the settings picks them up.",
  "slack.judgments.headRefused":
    "GitHub refused the request to read the repository, so whether it has newer instructions is unknown. Trying again does not help. Check the GitHub App's permissions, the repository's state, GitHub's IP allow list and the like.",
  "slack.judgments.headApiBase":
    "GitHub did not find the repository, so whether it has newer instructions is unknown. Check this installation's GitHub API address and the GitHub App's access to the repository.",
  "slack.judgments.reason.not_for_agent": "Not for the agent",
  "slack.judgments.reason.addressed_to_other_agent": "Calls another agent",
  "slack.judgments.reason.human_conversation": "People talking",
  "slack.judgments.reason.already_handled": "Already handled",
  "slack.judgments.reason.out_of_scope": "Out of scope",
  "slack.judgments.reason.needs_agent": "Needs the agent",
  "slack.judgments.reason.unclear": "Unclear",
  "slack.judgments.reason.invalid_target": "No message to answer",
  "slack.judgments.reason.budget_refused": "Budget refused",
  "slack.judgments.reason.concurrency_limited": "Deferred to wait its turn",
  "slack.judgments.reason.rate_limited":
    "Over the hourly cap of an earlier version",
  "slack.judgments.reason.input_too_large": "Input too large",
  "slack.judgments.reason.no_active_settings": "No current settings",
  "slack.judgments.reason.model_unavailable": "Model unavailable",
  "slack.judgments.reason.timed_out": "Timed out",
  "slack.judgments.reason.unreachable": "Model unreachable",
  "slack.judgments.reason.provider_error": "Provider error",
  "slack.judgments.reason.malformed": "Unreadable answer",
  "slack.advanced": "Advanced",
  "slack.homeUnset": "Not set",
  "slack.channelId": "Channel ID: {id}",
  "slack.privateChannel": "Private channel",
  "slack.archivedChannel": "#{name} (archived)",
  "slack.archivedPrivateChannel": "Private channel (archived)",
  "slack.channelsLoading": "Loading channels",
  "slack.botId": "Bot ID",
  "slack.public": "Public",
  "slack.private": "Private",
  "slack.off": "Off",
  "slack.on": "On",
  "slack.inUseOf": "Use in {channel}",
  "slack.bots": "Allowed bots",
  "slack.botsHint": "Answers when a chosen bot @mentions this agent directly.",
  "slack.botsNone": "None",
  "slack.botsCount": "{count}",
  "slack.botsEdit": "Change",
  "slack.botsTitle": "Choose bots to allow",
  "slack.botsDialogHint":
    "Only bots in this Slack workspace can be chosen. Other agents' bots of this Werft cannot. Turns a bot starts wait for an execution slot behind turns people send. Conversations a bot opens use no personal connections.",
  "slack.botsEmpty": "No bots to choose from.",
  "slack.botsSave": "Save",
  "slack.botsSaved": "Allowed bots saved.",
  "slack.botGone": "Gone from Slack",
  "slack.botUnverified": "Not checked",
  "slack.botsUnverifiedHint":
    "The Slack workspace is too large to check bots marked “Not checked” now. They are saved and still work.",
  "slack.botsTruncated":
    "The workspace is too large to read Slack's whole list. Add a bot missing above by its Slack user ID; it is saved at once.",
  "slack.botAddById": "Add by Slack user ID",
  "slack.botAdd": "Add",
  "slack.botAdded": "Bot added.",
  "slack.botIdInvalid": "Enter a Slack user ID that starts with U or W.",
  "slack.search": "Find channels",
  "slack.privateInvite": "/invite required",
  "slack.joinFailed": "Join failed",
  "slack.joinFailedWhy":
    "The channel is archived, or a workspace policy kept the bot out.",
  "slack.joinFailedRetry":
    "Unarchive it or change the policy, then turn this channel's use off and on to join again.",
  "slack.configError": "Check channel settings",
  "slack.configErrorWhy":
    "Slack refused the app's token or permissions, so whether the bot is in the channel is unknown.",
  "slack.configErrorRetry": "Reinstall the Slack app to check and join again.",
  "slack.slackErrorCode": "(Slack error: {code})",
  "slack.pendingApproval": "Awaiting approval",
  "slack.pendingApprovalHint":
    "The bot does not answer in this channel until one of the agent's managers approves it.",
  "slack.approve": "Approve",
  "slack.approveChannel": "Approve channel: {channel}",
  "slack.approved": "Channel approved.",
  "slack.approveManagersOnly":
    "Only this agent's managers can approve or reject it. Ask an agent manager.",
  "slack.inactive": "Inactive",
  "slack.channelMenu": "{channel} menu",
  "slack.channelSettings": "Channel settings",
  "slack.channelSettingsOf": "{channel} · Channel settings",
  "slack.emergencyStop.action": "Emergency stop",
  "slack.emergencyStop.lift": "Lift the emergency stop",
  "slack.emergencyStop.badge": "Emergency-stopped",
  "slack.emergencyStop.by": "Stopped by {who} at {at}. Reason: {reason}",
  "slack.emergencyStop.byUnknown": "Stopped at {at}. Reason: {reason}",
  "slack.emergencyStop.title": "Emergency-stop this channel: {channel}",
  "slack.emergencyStop.description":
    "Stops what the agent is doing in this channel at once and turns the channel off. Work under way is cut off, and posts not sent yet are cancelled. The channel is told that an agent manager or an owner stopped the agent. A connection turned off on its own stays off when the stop is lifted.",
  "slack.emergencyStop.reason": "Reason",
  "slack.emergencyStop.reasonHint": "Kept in the audit log.",
  "slack.emergencyStop.reasonRequired": "Enter a reason.",
  "slack.emergencyStop.reasonTooLong":
    "Keep the reason to {max} characters or fewer.",
  "slack.emergencyStop.cancel": "Cancel",
  "slack.emergencyStop.submit": "Emergency stop",
  "slack.emergencyStop.submitting": "Stopping",
  "slack.emergencyStop.done":
    "{channel}: stopped {sessions} sessions and {turns} tasks, and cancelled {posts} unsent posts.",
  "slack.emergencyStop.resumeTitle":
    "Lift the emergency stop of this channel: {channel}",
  "slack.emergencyStop.resumeDescription":
    "Once the stop is lifted, the agent answers in this channel again. Stopped sessions do not go on by themselves: someone who can write to a session resumes it.",
  "slack.emergencyStop.resumeSubmit": "Lift stop",
  "slack.emergencyStop.resumeSubmitting": "Lifting",
  "slack.emergencyStop.resumed": "The emergency stop of {channel} is lifted.",
  "slack.gone": "Deleted",
  "slack.add": "Connect",
  "slack.noChannels":
    "No channels found. Invite the bot to private channels with /invite first.",
  "slack.partial":
    "Some channels may be missing or results may be out of date.",
  "slack.more": "Load more",
  "slack.reinstallTitle": "Reinstall the Slack app",
  "slack.reinstallHint": "Reinstall when permissions change.",
  "slack.installHint":
    "Opens Slack's consent screen to install the app in this workspace.",
  "slack.installed": "Installed the app in Slack.",
  "slack.copyInvite": "Copy /invite command",
  "slack.inviteCommand": "/invite command",
  "slack.copied": "Copied",
  "slack.copy": "Copy",
  "slack.inviteTitle": "Invite to a channel",
  "slack.inviteHint": "Paste this into a channel to invite the bot.",
  "slack.openInSlack": "Open in Slack",
  "slack.newTab": "(opens in a new tab)",
  "slack.copyFailed":
    "Couldn't copy to the clipboard. Copy the selected command yourself.",
  "slack.copyInviteFailed":
    "Couldn't copy to the clipboard. Select the command line and copy it yourself.",
} as const;

export const en: Record<MessageKey, string> = {
  ...slackEn,
  ...characterEn,
  ...commonEn,
  ...conversationRuntimesEn,
  ...shellEn,
  ...authEn,
  ...homeEn,
  ...stepsScreensEn,
  ...inboxEn,
  ...managingTeamChangeEn,
  ...membersEn,
  ...teamsEn,
  ...agentListEn,
  ...agentNewEn,
  ...agentSettingsEn,
  ...agentSettingsHistoryEn,
  ...agentDockerEn,
  ...agentIsolationEn,
  ...agentPackagesEn,
  ...settingsTransferEn,
  ...agentOverviewEn,
  ...agentSpokeFirstEn,
  ...agentAdminsEn,
  ...agentBudgetEn,
  ...agentBudgetsEn,
  ...permissionsEn,
  ...agentUsageEn,
  ...modelsEn,
  ...monitoringEn,
  ...settingsEn,
  ...secretsEn,
  ...sessionsEn,
  ...sessionCarryEn,
  ...sessionListEn,
  ...flowEn,
  ...linkedEn,
  ...personalMcpEn,
  ...mcpToolChangesEn,
  ...toolPermissionsEn,
  ...loginMethodsEn,
  ...loginDirectoryEn,
  ...loginProvidersEn,
  ...loginSessionsEn,
  ...dmEn,
  ...dmTalkEn,
  ...assistantEn,
  ...rosterEn,
  ...executionLimitsEn,
  ...settingRowsEn,
  ...budgetZeroEn,
  ...slackApprovalsEn,
  ...auditExportEn,
  ...auditLogEn,
  ...auditViewEn,
  ...packageSecurityEn,
  ...outputsEn,
  ...partsEn,
  ...ownAccountEn,
  ...sessionTaskEn,
  ...agentEmergencyStopEn,
  ...sessionEmergencyStopEn,
  ...hiddenConversationsEn,
  ...runtimePackagesEn,
  ...allowRulesEn,
  ...apiKeysEn,
  ...workspaceEn,
  ...workspaceGeneralEn,
  ...workspaceMcpEn,
  ...workspaceSlackSystemEn,
  ...networkAccessEn,
  ...skillLibraryEn,
  ...skillRepositoriesEn,
  ...skillRepositoryEn,
  ...skillRepositorySkillsEn,
  ...skillReviewEn,
  ...agentSkillsEn,
  ...agentSlackEn,
  ...sharedChannelsEn,
  ...skillRepositoryWaitEn,
  ...githubEn,
  ...githubDeliveriesEn,
  ...githubReceiveEn,
  ...githubUserLinkEn,
  ...googleDriveEn,
  ...agentGitHubEn,
  ...agentInstructionsEn,
  ...accessLogEn,
  ...agentAccessEn,
  ...agentMenuEn,
  ...agentConversationsEn,
  ...agentFollowUpsEn,
  ...watchedWaitsEn,
  ...agentProposalsEn,
  ...agentRoutinesEn,
  ...routineCardsEn,
  ...agentMemoryEn,
  ...memoryAccessEn,
  ...menuEn,
  ...usageEn,
  ...usingAgentsEn,
  ...achievementsEn,
  ...achievementRulesEn,
  ...preferencesEn,
  ...errorsEn,
  ...formsEn,
};
