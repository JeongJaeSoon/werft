import { flowEn, formsEn, sessionsEn } from "@werft-ai/react";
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
import { agentListEn } from "./agent-list.ts";
import { agentMemoryEn } from "./agent-memory.ts";
import { agentNewEn } from "./agent-new.ts";
import { agentOverviewEn } from "./agent-overview.ts";
import { agentPackagesEn } from "./agent-packages.ts";
import { agentProposalsEn } from "./agent-proposals.ts";
import { agentReleasesEn } from "./agent-releases.ts";
import { agentRoutinesEn } from "./agent-routines.ts";
import { agentSettingsEn } from "./agent-settings.ts";
import { agentSkillsEn } from "./agent-skills.ts";
import { agentUsageEn } from "./agent-usage.ts";
import { apiKeysEn } from "./api-keys.ts";
import { auditLogEn } from "./audit-log.ts";
import { auditViewEn } from "./audit-view.ts";
import { authEn } from "./auth.ts";
import { budgetZeroEn } from "./budget-zero.ts";
import { commonEn } from "./common.ts";
import { conversationRuntimesEn } from "./conversation-runtimes.ts";
import { dmEn } from "./dm.ts";
import { errorsEn } from "./errors.ts";
import { executionLimitsEn } from "./execution-limits.ts";
import { githubEn } from "./github.ts";
import { githubDeliveriesEn } from "./github-deliveries.ts";
import { githubUserLinkEn } from "./github-user-link.ts";
import { homeEn } from "./home.ts";
import { homeTimelineEn } from "./home-timeline.ts";
import { inboxEn } from "./inbox.ts";
import type { MessageKey } from "./ko.ts";
import { linkedEn } from "./linked.ts";
import { loginMethodsEn } from "./login-methods.ts";
import { loginProvidersEn } from "./login-providers.ts";
import { loginSessionsEn } from "./login-sessions.ts";
import { membersEn } from "./members.ts";
import { memoryAccessEn } from "./memory-access.ts";
import { modelsEn } from "./models.ts";
import { networkAccessEn } from "./network-access.ts";
import { outputsEn } from "./outputs.ts";
import { permissionsEn } from "./permissions.ts";
import { preferencesEn } from "./preferences.ts";
import { rosterEn } from "./roster.ts";
import { runtimePackagesEn } from "./runtime-packages.ts";
import { sessionCleanupsEn } from "./session-cleanups.ts";
import { sessionListEn } from "./session-list.ts";
import { sessionTaskEn } from "./session-task.ts";
import { settingsEn } from "./settings.ts";
import { shellEn } from "./shell.ts";
import { skillLibraryEn } from "./skill-library.ts";
import { skillRepositoriesEn } from "./skill-repositories.ts";
import { skillRepositoryEn } from "./skill-repository.ts";
import { skillRepositorySkillsEn } from "./skill-repository-skills.ts";
import { skillRepositoryWaitEn } from "./skill-repository-wait.ts";
import { skillReviewEn } from "./skill-review.ts";
import { teamsEn } from "./teams.ts";
import { usageEn } from "./usage.ts";
import { usingAgentsEn } from "./using-agents.ts";
import { watchedWaitsEn } from "./watched-waits.ts";
import { workspaceEn } from "./workspace.ts";
import { workspaceGeneralEn } from "./workspace-general.ts";
import { workspaceMcpEn } from "./workspace-mcp.ts";

export const slackEn = {
  "slack.error.config":
    "Slack app creation needs workspace configuration. Ask an admin to configure it.",
  "slack.error.refused":
    "Slack refused the request (code: {code}). Give the code to an administrator.",
  "slack.error.noAnswer":
    "Slack did not answer, so the install could not finish. Start the install again from the Slack tab.",
  "slack.error.unknown":
    "The request could not be processed, and trying again may not help (code: {code}). Give the code to an administrator.",
  "slack.error.consoleOrigin":
    "The console's public address (CONSOLE_ORIGIN) is not set, so no Slack app can be created. Ask an administrator to configure it.",
  "slack.error.eventsUrl":
    "No https address is known for Slack to send events to. Ask an administrator to set CONSOLE_ORIGIN, or, when events enter apart from the console, have an admin fill in the events entrance under Settings > Connections & tools > App integrations > Slack.",
  "slack.error.creating":
    "App creation is still being checked. Ask an administrator to check Slack for the app, then refresh.",
  "slack.error.notInstalled":
    "Install the Slack app before connecting channels.",
  "slack.error.denied":
    "Slack installation was declined. You can install again from the Slack tab.",
  "slack.error.expired":
    "The installation link expired or was already used. Install again from the Slack tab.",
  "slack.error.gone":
    "Slack no longer has this app. Delete it under Danger zone, then install again to create a new one.",
  "slack.error.rejected":
    "The Slack app or workspace did not match. Start again from the Slack tab.",
  "slack.error.cursor":
    "The channel list changed. Refresh to search again from the beginning.",
  "slack.error.botUnknown":
    "Not an active bot of this Slack workspace: a deleted or deactivated bot, or a person's account.",
  "slack.error.botOwn": "This agent's own bot cannot be chosen.",
  "slack.error.botWerftAgent":
    "This bot belongs to another agent of this Werft. Agents cannot call each other over Slack.",
  "slack.error.botOtherTeam":
    "A bot of another Slack workspace. Bots that come in through Slack Connect cannot be chosen.",
  "agent.tabs.slack": "Slack",
  "agents.flow.channels": "Connect channels",
  "slack.app": "Slack app",
  "slack.installLeft.eventsUrl":
    "The app is installed, but with no https address to receive events, Slack events were not registered. Save an events address in the workspace Slack settings, then press Recheck on the Slack tab.",
  "slack.installLeft.finalize":
    "The app is installed, but event registration and channel joins did not finish. Recheck the events address on the Slack tab and look at the channel states.",
  "slack.installLeft.configError":
    "The app is installed, but Slack refused the app's token or permissions, so the channels could not be checked. See why in the Slack tab's channel list.",
  "slack.installLeft.joinFailed":
    "The app is installed, but the bot could not join a channel. See why in the Slack tab's channel list.",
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
    "No invite, mention, DM or channel events arrive until Slack has checked this app's Request URL. Recheck only sends the current URL to Slack again, and Slack may not check an unchanged URL again. If it stays unchecked, press Verify (or Retry) on the app's Event Subscriptions page. This notice goes away on its own once Slack checks.",
  "slack.channelsLocked.body":
    "No invite, mention, DM or channel events arrive until Slack has checked this app's Request URL. Press Verify (or Retry) on the app's Event Subscriptions page. This notice goes away on its own once Slack checks.",
  "slack.channelsLocked.open": "Open Event Subscriptions",
  "slack.eventsUrl.title": "Events Request URL",
  "slack.eventsUrl.hint":
    "Where Slack sends invites, mentions and DMs. Recheck sends the current URL to the app's settings again. When Slack sends its check, it is answered automatically.",
  "slack.eventsUrl.verified": "Checked by Slack",
  "slack.eventsUrl.pending": "Waiting for Slack",
  "slack.eventsUrl.failed": "Registration failed",
  "slack.eventsUrl.unsent": "Not sent yet",
  "slack.eventsUrl.recheck": "Recheck",
  "slack.eventsUrl.done": "Slack has checked the Request URL.",
  "slack.eventsUrl.reinstall":
    "The manifest was sent to Slack again. It adds permissions to the app, which apply once the app is installed again.",
  "slack.eventsUrl.sent":
    "The Request URL was sent to Slack again. Slack may not check an unchanged URL again. If it keeps waiting, press Retry on the app's Event Subscriptions page.",
  "slack.reauthorize.needed": "Slack reapproval needed",
  "slack.reauthorize.body":
    "This app now asks for new permissions ({scopes}) that its install has not approved yet. Until it is approved again, only what needs them is off; everything else keeps working. Reapprove sends the app's settings to Slack, then opens Slack's approval screen.",
  "slack.reauthorize.action": "Reapprove",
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
    "Slack sessions can't start on the current settings ({release}). Their repository left the catalog or is not allowed by the workspace ceiling, or the agent's GitHub settings can't be read. Slack mentions and DMs are refused and only a notice is left in the thread. You can still connect. Check the GitHub settings and save again in Settings, and new settings are made.",
  "slack.issuerChanged.title": "Made by another Slack user",
  "slack.issuerChanged.body":
    "Slack user {previous} made this app, but the App Configuration Token now belongs to {user}. That token may not be able to install or change the app. If installing fails, register {previous}'s token again or add {user} as a collaborator on the app. If the app was already deleted in Slack, delete it under Danger zone and install again.",
  "slack.releaseUnavailable.title": "Sessions can't start from Slack",
  "slack.releaseUnavailable.body":
    "The current settings' model connection ({release}) was disabled, or its model left the connection's model list. Slack mentions and DMs are refused and only a notice is left in the thread. In Settings, choose a connection and model you can use and save, and new settings are made.",
  "slack.noActiveRelease.title": "No current settings",
  "slack.noActiveRelease.body":
    "Until the first settings are in use, Slack mentions and DMs are refused and only a notice is left in the thread. In Settings, choose a connection and model and save, and the first settings are made.",
  "slack.state.error": "Error",
  "slack.createInstall": "Create and install Slack app",
  "slack.configToken.unset":
    "No App Configuration Token is registered for the workspace, so no app can be made.",
  "slack.configToken.needs_reentry":
    "The workspace's stored token can no longer be used, so no app can be made.",
  "slack.configToken.settings":
    "Register the token in App integrations > Slack",
  "slack.configToken.askAdmin": "Ask an admin to register the token.",
  "slack.install": "Install Slack app",
  "slack.reinstall": "Reinstall",
  "slack.working": "Preparing…",
  "slack.refresh": "Refresh",
  "slack.delete": "Delete app",
  "slack.deleteTitle": "Delete the Slack app",
  "slack.deleteWarning":
    "Deletes the app in Slack along with its stored credentials. This can't be undone; connecting again makes a new app.",
  "slack.deleted": "Slack app deleted.",
  "slack.deletedStillCleaning":
    "Slack app deleted. Slack hasn't answered yet, so Werft keeps trying to delete the app there.",
  "slack.deletedCleanupFailed":
    "Slack app deleted in Werft, but Slack's side could not be cleaned up. Delete the app in Slack's app management page (api.slack.com/apps).",
  "slack.deletedTokenUnreadable":
    "Slack app deleted in Werft, but its bot token could not be opened on this server (the key differs, or the stored value is damaged), so it was not revoked in Slack. Revoke it yourself in the app's settings (api.slack.com/apps, OAuth & Permissions), and delete the app there if it is still listed.",
  "slack.revoke": "Disconnect",
  "slack.revokeTitle": "Disconnect Slack",
  "slack.revokeWarning":
    "Revoke this agent's Slack identity and channel bindings. Subsequent events will not be received; the Slack app stays and can be installed again.",
  "slack.revoked": "Slack disconnected.",
  "slack.activateFirst": "Turn on the agent before creating its Slack app.",
  "slack.channels": "Channels",
  "slack.sectionNav": "Slack sections",
  "slack.manage": "Manage",
  "slack.saved": "Channel use saved.",
  "slack.homeSaved": "Home channel set.",
  "slack.channelConnected": "Channel connected.",
  "slack.home": "Home channel",
  "slack.setHome": "Set home",
  "slack.homeStep": "Set a home channel",
  "slack.pickHome": "Choose home channel",
  "slack.homeStepHint":
    "First choose the home channel where the agent posts its introduction and notices. The channel you choose is in use right away. For a private channel, invite the bot there with /invite.",
  "slack.channelHome": "Set home: {channel}",
  "slack.channelConnect": "Connect {channel}",
  "slack.connectedChannels": "Connected channels",
  "slack.channelsAudience":
    "Everyone in a connected channel reads the replies, including people outside the responsible team.",
  "slack.noConnectedChannels": "No connected channels",
  "slack.addChannelHint":
    "Choose Add channel to select where this agent responds.",
  "slack.addChannel": "Add channel",
  "slack.cardHint": "The app, address and channels this agent uses in Slack.",
  "slack.tokenHint":
    "The workspace's {token} this agent's Slack app is made with. Register or replace it in App integrations > Slack.",
  "slack.tokenManage": "Manage in App integrations > Slack",
  "slack.addressesHint":
    "The Events Request URL this agent's app uses. The console puts it in the app it makes; Slack must check it before channel messages reach the agent.",
  "slack.appsHint":
    "The Slack app this console made for this agent. Install and reinstall it here; disconnect and delete it in the danger zone.",
  "slack.appsEmpty": "This agent has no Slack app yet.",
  "slack.appName": "{name} app",
  "slack.appMenu": "Slack app menu",
  "slack.basicHint": "Which bots this agent answers in Slack.",
  "slack.proactive": "Propose first",
  "slack.proactive.sentence.mixed":
    "This agent proposes first in {proposing}, and answers only when called in {calling}.",
  "slack.proactive.sentence.allProposing":
    "This agent proposes first in every connected channel.",
  "slack.proactive.sentence.allCalling":
    "For now it answers only when called, in every channel.",
  "slack.proactive.sentence.noChannels":
    "Once you connect a channel, it proposes first there.",
  "slack.proactive.sentence.waiting":
    "When it joins its first channel it only listens for a day, then starts proposing first on its own.",
  "slack.proactive.sentence.listening":
    "For now it only listens. It starts proposing first on its own from {time}.",
  "slack.proactive.sentence.off":
    "This agent proposes first in no channel. When called, it still answers.",
  "slack.proactive.unavailable":
    "This install has no conversation runtime, so Propose first cannot be turned on.",
  "slack.proactive.more": "{names} and {count} more",
  "slack.proactive.offNote":
    "Off makes every channel the same as 'answer only when called'. Work already started and answers being waited for carry on.",
  "slack.proactive.listCap": "Channels that answer only when called: {count}",
  "slack.proactive.addNote":
    "Add a channel with the button on a Slack proposal.",
  "slack.proactive.threadNote":
    "In a thread it is already talking in, it keeps answering without being called.",
  "slack.proactive.revert": "Undo",
  "slack.proactive.revertOf": "Undo for {channel}",
  "slack.proactive.reverted": "It proposes first in that channel again.",
  "slack.proactive.revertFailed": "Could not undo: {channel}. {reason}",
  "slack.proactive.shared":
    "Shared with another organization, or an invitation is pending",
  "slack.proactive.changedSlackBy": "Changed in Slack by {name}",
  "slack.proactive.changedSlack": "Changed in Slack",
  "slack.proactive.changedWebBy": "Changed on the web by {name}",
  "slack.proactive.changedWeb": "Changed on the web",
  "slack.proactive.savedOn": "Propose first is on.",
  "slack.proactive.savedOff": "Propose first is off.",
  "slack.proactive.confirmTitle": "Turn on Propose first?",
  "slack.proactive.confirmBody":
    "The way it answers mentions changes to the new one too, and turning this off later does not change it back.",
  "slack.proactive.confirm": "Turn on",
  "slack.channelColumn": "Channel",
  "slack.useColumn": "In use",
  "slack.listenRefused": "Not saved",
  "slack.reportColumn": "Reports",
  "slack.report.notify_only": "Notifications only",
  "slack.report.progress": "One progress message",
  "slack.report.per_step": "A new post per step",
  "slack.report.default": "Default (now: {mode})",
  "slack.report.defaultPlain": "Default",
  "slack.reportOf": "Reports in {channel}",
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
  "slack.agentAccount.paused":
    "Paused: a guest or someone from another organization joined",
  "slack.agentAccount.pausedAt":
    "Paused since {at}. You can turn it back on once every guest and everyone from another organization has left",
  "slack.agentAccount.resume": "Turn back on",
  "slack.agentAccount.resumeOf":
    "Turn the agent's account back on in {channel}",
  "slack.judgments": "Judgments",
  "slack.judgments.hint":
    "What this agent decided about joining channel conversations in the last {days} days. Open a link to read the message in Slack.",
  "slack.judgments.visibleOnly":
    "A private channel's records are shown only to people in that channel, and the numbers count only the channels you can see.",
  "slack.judgments.hintQuiet": "Nothing is posted to Slack for now.",
  "slack.judgments.hintOn":
    "Answer when called is on, so a conversation turn answers a message judged worth joining (a turn may decide not to answer).",
  "slack.judgments.knobs":
    "If judgments come too often or too rarely, adjust Propose first or the agent instructions in the repository (AGENTS.md). The cost of judgments comes from this agent's monthly budget.",
  "slack.judgments.forbidden":
    "Only workspace admins and this agent's admins see its judgments.",
  "slack.judgments.loading": "Loading judgments",
  "slack.judgments.empty": "No judgments to show",
  "slack.judgments.emptyHint":
    "Turn on quiet listening; judgments appear once messages arrive in channels that listen to all messages.",
  "slack.judgments.byChannel": "Judgments by channel",
  "slack.judgments.count": "Judgments",
  "slack.judgments.deferred": "Deferred",
  "slack.judgments.unlistenedDropped": "Dropped unlistened (all time)",
  "slack.judgments.unjudgedDropped": "Dropped unjudged (all time)",
  "slack.judgments.speakRate": "Speak rate",
  "slack.judgments.speakOf": "{percent}% ({speak})",
  "slack.judgments.reasons": "Reason codes",
  "slack.judgments.reasonCount": "{reason} {count}",
  "slack.judgments.proposals":
    "Task proposals in the last {days} days: {count}",
  "slack.judgments.proposalResultCount": "{result} {count}",
  "slack.judgments.shadowSpeak":
    "Shadow judgments over a day old: would have spoken {count}",
  "slack.judgments.shadowSpeakCalled": "called in that thread later {count}",
  "slack.judgments.shadowQuietCalled": "called after staying quiet {count}",
  "slack.judgments.shadowSpeechHint": "reply threads are undercounted",
  "slack.judgments.recent": "Recent judgments",
  "slack.judgments.when": "Judged",
  "slack.judgments.decision": "Decision",
  "slack.judgments.reason": "Reason",
  "slack.judgments.reasonFilter": "Filter by reason",
  "slack.judgments.reasonAll": "All reasons",
  "slack.judgments.recentNone": "No recent judgment matches the chosen filters",
  "slack.judgments.answerFilter": "Filter by outcome",
  "slack.judgments.answerAll": "All outcomes",
  "slack.judgments.answer": "Outcome",
  "slack.judgments.answerNone": "None",
  "slack.judgments.answer.replied": "Decided to reply",
  "slack.judgments.answer.no_reply": "Decided not to reply",
  "slack.judgments.answer.no_decision": "Ended with no decision",
  "slack.judgments.answer.budget_refused": "Budget refused",
  "slack.judgments.answer.source_deleted": "Source message deleted",
  "slack.judgments.answer.channel_stopped": "Channel stopped",
  "slack.judgments.answer.not_started": "Not started",
  "slack.judgments.message": "Slack message",
  "slack.judgments.speak": "Speak",
  "slack.judgments.quiet": "Stay quiet",
  "slack.judgments.open": "View in Slack",
  "slack.judgments.openOf": "View the message in {channel} in Slack",
  "slack.judgments.noRelease":
    "There are no current settings, so judgments have no agent instructions.",
  "slack.judgments.noSnapshot":
    "The current settings were made before instructions were kept, so judgments use the fixed criteria only. Saving a change to the settings picks up the repository's instructions.",
  "slack.judgments.noRepository":
    "Judgment instructions come from the repository's AGENTS.md. Connect a repository to use them.",
  "slack.judgments.instructions":
    "M1 instructions: settings {release}, commit {commit}",
  "slack.judgments.instructionsAbsent":
    "M1 instructions: settings {release}, commit {commit} has no instruction file, so judgments use the fixed criteria only.",
  "slack.judgments.instructionsNewer":
    "The repository has newer instructions. Saving a change to the settings picks them up.",
  "slack.judgments.headRefused":
    "GitHub refused the request to read the repository, so whether it has newer instructions is unknown. Trying again does not help. Check the GitHub App's permissions, the repository's state, GitHub's IP allow list and the like.",
  "slack.judgments.headApiBase":
    "GitHub did not find the repository, so whether it has newer instructions is unknown. Check this installation's GitHub API address and the GitHub App's access to the repository.",
  "slack.judgments.reason.not_for_agent": "Not for the agent",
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
  "slack.judgments.reason.no_active_release": "No current settings",
  "slack.judgments.reason.model_unavailable": "Model unavailable",
  "slack.judgments.reason.timed_out": "Timed out",
  "slack.judgments.reason.unreachable": "Model unreachable",
  "slack.judgments.reason.provider_error": "Provider error",
  "slack.judgments.reason.malformed": "Unreadable answer",
  "slack.basic": "Basic",
  "slack.advanced": "Advanced",
  "slack.homeChannel": "Home channel",
  "slack.homeUnset": "Not selected",
  "slack.channelId": "Channel ID: {id}",
  "slack.archivedChannel": "#{name} (archived)",
  "slack.channelsLoading": "Loading channels",
  "slack.botId": "Bot ID",
  "slack.dm": "Direct messages",
  "slack.public": "Public",
  "slack.private": "Private",
  "slack.off": "Off",
  "slack.on": "On",
  "slack.inUseOf": "Use in {channel}",
  "slack.bots": "Bots to answer",
  "slack.botsHint":
    "Answers when a chosen bot @mentions this agent directly. Turns a bot starts wait for an execution slot behind turns people send. Conversations a bot opens use no personal connections.",
  "slack.botsNone": "None",
  "slack.botsCount": "{count}",
  "slack.botsEdit": "Change",
  "slack.botsTitle": "Choose bots to answer",
  "slack.botsDialogHint":
    "Only bots in this Slack workspace can be chosen. Other agents' bots of this Werft cannot.",
  "slack.botsEmpty": "No bots to choose from.",
  "slack.botsSave": "Save",
  "slack.botsSaved": "Bots to answer saved.",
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
    "The bot does not answer in this channel until one of the agent's admins approves it.",
  "slack.approve": "Approve",
  "slack.approveChannel": "Approve channel: {channel}",
  "slack.approved": "Channel approved.",
  "slack.left": "Left",
  "slack.inactive": "Inactive",
  "slack.emergencyStop.action": "Emergency stop",
  "slack.emergencyStop.actionOf": "Emergency stop in {channel}",
  "slack.emergencyStop.badge": "Emergency-stopped",
  "slack.emergencyStop.by": "Stopped by {who} at {at}. Reason: {reason}",
  "slack.emergencyStop.byUnknown": "Stopped at {at}. Reason: {reason}",
  "slack.emergencyStop.title": "Emergency stop in {channel}",
  "slack.emergencyStop.description":
    "Stops what the agent is doing in this channel at once and turns the channel off. Work under way is cut off, and posts not sent yet are cancelled. The channel is told that an admin stopped the agent. A connection an admin had turned off stays off when the stop is lifted.",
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
  "slack.emergencyStop.resumeTitle": "Turn {channel} on again",
  "slack.emergencyStop.resumeDescription":
    "Once it is on, the agent answers in this channel again. Stopped sessions do not go on by themselves: someone who can write to a session resumes it.",
  "slack.emergencyStop.resumeSubmit": "Turn on",
  "slack.emergencyStop.resumeSubmitting": "Turning on",
  "slack.emergencyStop.resumed": "{channel} is on again.",
  "slack.gone": "Deleted",
  "slack.goneHint":
    "The channel was deleted in Slack, so the agent neither receives nor sends messages there.",
  "slack.leftHint":
    "The bot left the channel, so it neither receives nor sends messages there. Invite it again and the channel returns to awaiting approval.",
  "slack.add": "Connect",
  "slack.noChannels":
    "No channels found. Invite the bot to private channels with /invite first.",
  "slack.partial":
    "Some channels may be missing or results may be out of date.",
  "slack.more": "Load more",
  "slack.reinstallTitle": "Reinstall the Slack app",
  "slack.reinstallHint":
    "Reinstall when permissions or event settings change. Opens Slack's consent screen.",
  "slack.installHint":
    "Opens Slack's consent screen to install the app in this workspace.",
  "slack.installed": "Installed the app in Slack.",
  "slack.copyInvite": "Copy /invite command",
  "slack.inviteCommand": "/invite command",
  "slack.copied": "Copied",
  "slack.copy": "Copy",
  "slack.inviteTitle": "Invite to a channel",
  "slack.inviteHint":
    "Paste this into a Slack channel's message box and send it to invite the bot to that channel.",
  "slack.openInSlack": "Open in Slack",
  "slack.newTab": "(opens in a new tab)",
  "slack.copyFailed":
    "Couldn't copy to the clipboard. Copy the selected command yourself.",
  "slack.copyInviteFailed":
    "Couldn't copy to the clipboard. Select the command line and copy it yourself.",
} as const;

export const en: Record<MessageKey, string> = {
  ...slackEn,
  ...commonEn,
  ...conversationRuntimesEn,
  ...shellEn,
  ...authEn,
  ...homeEn,
  ...homeTimelineEn,
  ...inboxEn,
  ...membersEn,
  ...teamsEn,
  ...agentListEn,
  ...agentNewEn,
  ...agentSettingsEn,
  ...agentReleasesEn,
  ...agentDockerEn,
  ...agentPackagesEn,
  ...agentOverviewEn,
  ...agentAdminsEn,
  ...agentBudgetEn,
  ...agentBudgetsEn,
  ...permissionsEn,
  ...agentUsageEn,
  ...modelsEn,
  ...settingsEn,
  ...sessionsEn,
  ...sessionListEn,
  ...flowEn,
  ...linkedEn,
  ...loginMethodsEn,
  ...loginProvidersEn,
  ...loginSessionsEn,
  ...dmEn,
  ...rosterEn,
  ...executionLimitsEn,
  ...budgetZeroEn,
  ...auditLogEn,
  ...auditViewEn,
  ...outputsEn,
  ...sessionTaskEn,
  ...agentEmergencyStopEn,
  ...sessionCleanupsEn,
  ...runtimePackagesEn,
  ...apiKeysEn,
  ...workspaceEn,
  ...workspaceGeneralEn,
  ...workspaceMcpEn,
  ...networkAccessEn,
  ...skillLibraryEn,
  ...skillRepositoriesEn,
  ...skillRepositoryEn,
  ...skillRepositorySkillsEn,
  ...skillReviewEn,
  ...agentSkillsEn,
  ...skillRepositoryWaitEn,
  ...githubEn,
  ...githubDeliveriesEn,
  ...githubUserLinkEn,
  ...agentGitHubEn,
  ...agentInstructionsEn,
  ...agentAccessEn,
  ...agentConversationsEn,
  ...agentFollowUpsEn,
  ...watchedWaitsEn,
  ...agentProposalsEn,
  ...agentRoutinesEn,
  ...agentMemoryEn,
  ...memoryAccessEn,
  ...usageEn,
  ...usingAgentsEn,
  ...achievementsEn,
  ...achievementRulesEn,
  ...preferencesEn,
  ...errorsEn,
  ...formsEn,
};
