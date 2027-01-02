import { flowKo, formsKo, sessionsKo } from "@werft-ai/react";
import { accessLogKo } from "./access-log.ts";
import { achievementRulesKo } from "./achievement-rules.ts";
import { achievementsKo } from "./achievements.ts";
import { agentAccessKo } from "./agent-access.ts";
import { agentAdminsKo } from "./agent-admins.ts";
import { agentBudgetKo } from "./agent-budget.ts";
import { agentBudgetsKo } from "./agent-budgets.ts";
import { agentConversationsKo } from "./agent-conversations.ts";
import { agentDockerKo } from "./agent-docker.ts";
import { agentEmergencyStopKo } from "./agent-emergency-stop.ts";
import { agentFollowUpsKo } from "./agent-follow-ups.ts";
import { agentGitHubKo } from "./agent-github.ts";
import { agentInstructionsKo } from "./agent-instructions.ts";
import { agentIsolationKo } from "./agent-isolation.ts";
import { agentListKo } from "./agent-list.ts";
import { agentMemoryKo } from "./agent-memory.ts";
import { agentMenuKo } from "./agent-menu.ts";
import { agentNewKo } from "./agent-new.ts";
import { agentOverviewKo } from "./agent-overview.ts";
import { agentPackagesKo } from "./agent-packages.ts";
import { agentProposalsKo } from "./agent-proposals.ts";
import { agentRoutinesKo } from "./agent-routines.ts";
import { agentSettingsKo } from "./agent-settings.ts";
import { agentSettingsHistoryKo } from "./agent-settings-history.ts";
import { agentSkillsKo } from "./agent-skills.ts";
import { agentSlackKo } from "./agent-slack.ts";
import { agentSpokeFirstKo } from "./agent-spoke-first.ts";
import { agentUsageKo } from "./agent-usage.ts";
import { allowRulesKo } from "./allow-rules.ts";
import { apiKeysKo } from "./api-keys.ts";
import { assistantKo } from "./assistant.ts";
import { auditExportKo } from "./audit-export.ts";
import { auditLogKo } from "./audit-log.ts";
import { auditViewKo } from "./audit-view.ts";
import { authKo } from "./auth.ts";
import { budgetZeroKo } from "./budget-zero.ts";
import { characterKo } from "./character.ts";
import { commonKo } from "./common.ts";
import { conversationRuntimesKo } from "./conversation-runtimes.ts";
import { dmKo } from "./dm.ts";
import { dmTalkKo } from "./dm-talk.ts";
import { errorsKo } from "./errors.ts";
import { executionLimitsKo } from "./execution-limits.ts";
import { githubKo } from "./github.ts";
import { githubDeliveriesKo } from "./github-deliveries.ts";
import { githubReceiveKo } from "./github-receive.ts";
import { githubUserLinkKo } from "./github-user-link.ts";
import { googleDriveKo } from "./google-drive.ts";
import { hiddenConversationsKo } from "./hidden-conversations.ts";
import { homeKo } from "./home.ts";
import { inboxKo } from "./inbox.ts";
import { linkedKo } from "./linked.ts";
import { loginDirectoryKo } from "./login-directory.ts";
import { loginMethodsKo } from "./login-methods.ts";
import { loginProvidersKo } from "./login-providers.ts";
import { loginSessionsKo } from "./login-sessions.ts";
import { managingTeamChangeKo } from "./managing-team-change.ts";
import { mcpToolChangesKo } from "./mcp-tool-changes.ts";
import { membersKo } from "./members.ts";
import { memoryAccessKo } from "./memory-access.ts";
import { menuKo } from "./menu.ts";
import { modelsKo } from "./models.ts";
import { monitoringKo } from "./monitoring.ts";
import { networkAccessKo } from "./network-access.ts";
import { outputsKo } from "./outputs.ts";
import { ownAccountKo } from "./own-account.ts";
import { packageSecurityKo } from "./package-security.ts";
import { partsKo } from "./parts.ts";
import { permissionsKo } from "./permissions.ts";
import { personalMcpKo } from "./personal-mcp.ts";
import { preferencesKo } from "./preferences.ts";
import { rosterKo } from "./roster.ts";
import { routineCardsKo } from "./routine-cards.ts";
import { runtimePackagesKo } from "./runtime-packages.ts";
import { secretsKo } from "./secrets.ts";
import { sessionCarryKo } from "./session-carry.ts";
import { sessionEmergencyStopKo } from "./session-emergency-stop.ts";
import { sessionListKo } from "./session-list.ts";
import { sessionTaskKo } from "./session-task.ts";
import { settingRowsKo } from "./setting-rows.ts";
import { settingsKo } from "./settings.ts";
import { settingsTransferKo } from "./settings-transfer.ts";
import { sharedChannelsKo } from "./shared-channels.ts";
import { shellKo } from "./shell.ts";
import { skillLibraryKo } from "./skill-library.ts";
import { skillRepositoriesKo } from "./skill-repositories.ts";
import { skillRepositoryKo } from "./skill-repository.ts";
import { skillRepositorySkillsKo } from "./skill-repository-skills.ts";
import { skillRepositoryWaitKo } from "./skill-repository-wait.ts";
import { skillReviewKo } from "./skill-review.ts";
import { slackApprovalsKo } from "./slack-approvals.ts";
import { stepsScreensKo } from "./steps-screens.ts";
import { teamsKo } from "./teams.ts";
import { toolPermissionsKo } from "./tool-permissions.ts";
import { usageKo } from "./usage.ts";
import { usingAgentsKo } from "./using-agents.ts";
import { watchedWaitsKo } from "./watched-waits.ts";
import { workspaceKo } from "./workspace.ts";
import { workspaceGeneralKo } from "./workspace-general.ts";
import { workspaceMcpKo } from "./workspace-mcp.ts";
import { workspaceSlackSystemKo } from "./workspace-slack-system.ts";

/**
 * The message catalog's source of truth, spread together from one file per
 * area; a new key goes in its area's file, never here. Keys are
 * `<screen>.<element>`; shared words live under `common.*`, status screens
 * under `status.<kind>.*` and error guidance under `error.<API error code>`.
 * `{name}` is a variable. Every other locale is typed against these keys, so
 * a key added to an area's Korean object and not translated fails the
 * typecheck.
 */
export const slackKo = {
  "slack.error.config":
    "워크스페이스의 Slack 앱 생성 설정이 필요합니다. 오너에게 설정을 요청하세요.",
  "slack.error.refused":
    "Slack이 요청을 거절했습니다(코드: {code}). 코드를 오너에게 알려 주세요.",
  "slack.error.noAnswer":
    "Slack이 응답하지 않아 설치를 끝내지 못했습니다. Slack 화면에서 설치를 처음부터 다시 시작하세요.",
  "slack.error.unknown":
    "요청을 처리하지 못했습니다. 다시 시도해도 같을 수 있습니다(코드: {code}). 코드를 오너에게 알려 주세요.",
  "slack.error.consoleOrigin":
    "콘솔의 공개 주소(CONSOLE_ORIGIN)가 설정되지 않아 Slack 앱을 만들 수 없습니다. 운영자에게 설정을 요청하세요.",
  "slack.error.eventsUrl":
    "Slack이 이벤트를 보낼 https 주소를 알 수 없습니다. 운영자에게 CONSOLE_ORIGIN 설정을 요청하거나, 이벤트를 콘솔과 따로 받으면 오너가 {menu.workspaceSettings} > {menu.group.connections} > {menu.slack}의 '{setting.slack_events_address.name}'를 적으세요.",
  "slack.error.creating":
    "앱을 만드는 중입니다. 잠시 뒤 새로고침하면 결과가 보입니다.",
  "slack.error.notInstalled": "Slack 앱을 설치한 뒤 채널을 연결하세요.",
  "slack.error.denied":
    "Slack에서 설치를 허용하지 않았습니다. Slack 화면에서 다시 설치할 수 있습니다.",
  "slack.error.expired":
    "설치 링크가 만료됐거나 이미 사용됐습니다. Slack 화면에서 다시 설치하세요.",
  "slack.error.gone":
    "Slack에 이 앱이 더 이상 없습니다. 위험 구역에서 앱을 삭제한 뒤 다시 설치하면 새 앱이 만들어집니다.",
  "slack.error.rejected":
    "Slack 앱이나 워크스페이스가 일치하지 않아 설치하지 못했습니다. Slack 화면에서 다시 시작하세요.",
  "slack.error.cursor":
    "채널 목록이 바뀌었습니다. 새로고침하여 처음부터 검색하세요.",
  "slack.error.botUnknown":
    "이 Slack 워크스페이스의 활성 봇이 아닙니다. 지워졌거나 비활성이 된 봇, 또는 사람 계정입니다.",
  "slack.error.botOwn": "이 에이전트 자신의 봇은 고를 수 없습니다.",
  "slack.error.botWerftAgent":
    "이 Werft에 있는 다른 에이전트의 봇입니다. 에이전트끼리는 Slack으로 부를 수 없습니다.",
  "slack.error.botOtherTeam":
    "다른 Slack 워크스페이스의 봇입니다. Slack Connect로 들어온 봇은 고를 수 없습니다.",
  "agents.flow.channels": "채널 연결",
  "slack.app": "Slack 앱",
  "slack.installLeft.eventsUrl":
    "앱은 설치했지만 이벤트를 받을 https 주소가 없어 Slack 이벤트를 등록하지 못했습니다. 워크스페이스 Slack 설정에 이벤트 주소를 저장한 뒤 Slack 화면에서 다시 확인을 누르세요.",
  "slack.installLeft.finalize":
    "앱은 설치했지만 이벤트 등록과 채널 참여를 마치지 못했습니다. Slack 화면에서 이벤트 주소를 다시 확인하고 채널 상태를 확인하세요.",
  "slack.installLeft.configError":
    "앱은 설치했지만 Slack이 앱의 토큰이나 권한을 거절해 채널을 확인하지 못했습니다. Slack 화면의 채널 목록에서 까닭을 확인하세요.",
  "slack.installLeft.joinFailed":
    "앱은 설치했지만 봇이 채널에 참여하지 못했습니다. Slack 화면의 채널 목록에서 까닭을 확인하세요.",
  "slack.joinHintAuto":
    "공개 채널은 반응을 켜면 봇이 자동으로 참여합니다. 비공개 채널은 /invite로 봇을 초대하세요.",
  "slack.appId": "앱 ID",
  "slack.state.none": "만들기 전",
  "slack.state.pending": "설치 대기",
  "slack.state.connected": "연결됨",
  "slack.state.reinstall": "재설치 필요",
  "slack.channelsLocked.title":
    "Request URL 확인 전에는 채널을 고를 수 없습니다",
  "slack.channelsLocked.bodyRecheck":
    "먼저 Slack에서 이 앱을 열어 보세요. Slack이 이벤트를 하나라도 보내면 바로 확인되고, 이 안내는 저절로 사라집니다. '다시 확인'은 지금 주소를 Slack에 다시 보낼 뿐이고, 주소가 그대로면 Slack은 다시 확인하지 않을 수 있습니다. 그래도 그대로면 이 앱의 Slack 설정을 열 수 있는 사람이 Event Subscriptions에서 Verify(또는 Retry)를 눌러야 합니다.",
  "slack.channelsLocked.body":
    "먼저 Slack에서 이 앱을 열어 보세요. Slack이 이벤트를 하나라도 보내면 바로 확인되고, 이 안내는 저절로 사라집니다. 그래도 그대로면 이 앱의 Slack 설정을 열 수 있는 사람이 Event Subscriptions에서 Verify(또는 Retry)를 눌러야 합니다.",
  "slack.channelsLocked.open": "Event Subscriptions 열기",
  "slack.eventsUrl.title": "이벤트 Request URL",
  "slack.eventsUrl.hint":
    "Slack이 초대·멘션·DM을 보낼 주소입니다. 다시 확인하면 앱 설정에 지금 주소를 다시 보냅니다. Slack이 확인 요청을 보내면 자동으로 답합니다.",
  "slack.eventsUrl.verified": "Slack 확인됨",
  "slack.eventsUrl.pending": "Slack 확인 대기",
  "slack.eventsUrl.failed": "등록 실패",
  "slack.eventsUrl.unsent": "아직 보내지 않음",
  "slack.eventsUrl.recheck": "다시 확인",
  "slack.eventsUrl.checking": "Slack에 다시 확인하는 중입니다.",
  "slack.eventsUrl.done": "Slack이 Request URL을 확인했습니다.",
  "slack.eventsUrl.reinstall":
    "manifest를 Slack에 다시 보냈습니다. 앱에 새 권한이 더해져, 앱을 다시 설치해야 적용됩니다.",
  "slack.eventsUrl.sent":
    "Request URL을 Slack에 다시 보냈습니다. 주소가 그대로면 Slack은 다시 확인하지 않을 수 있습니다. 확인 대기가 이어지면 Slack에서 이 앱을 열어 보세요.",
  "slack.manifestSync.needed": "갱신 필요",
  "slack.manifestSync.config_token_inactive":
    "App Configuration Token이 활성 상태가 아니어서 Werft가 이 앱의 Slack 설정을 확인하거나 갱신하지 못했습니다. 새로 더해진 이벤트를 받지 못할 수 있습니다. 토큰을 다시 넣은 뒤 다시 확인을 누르세요.",
  "slack.manifestSync.events_url_unset":
    "이벤트 주소를 알 수 없어 이 앱의 Slack 설정을 갱신하지 못했습니다. Slack 연동 설정에서 주소를 확인한 뒤 다시 확인을 누르세요.",
  "slack.manifestSync.slack_refused":
    "Slack이 이 앱의 설정 갱신을 거절했습니다. 새로 더해진 이벤트를 받지 못할 수 있습니다. 다시 확인을 누르세요. 누르지 않으면 서버가 다음에 시작할 때 다시 시도합니다.",
  "slack.manifestSync.no_answer":
    "Slack이 이 앱의 설정 갱신에 답하지 않았습니다. 새로 더해진 이벤트를 받지 못할 수 있습니다. 다시 확인을 누르세요. 누르지 않으면 서버가 다음에 시작할 때 다시 시도합니다.",
  "slack.repositoryRequired.title": "Slack에서는 세션을 시작할 수 없습니다",
  "slack.repositoryRequired.body":
    "지금 설정({settings})으로는 Slack 세션이 시작되지 못합니다. 그 설정의 저장소가 카탈로그에서 빠졌거나 워크스페이스 상한이 허용하지 않거나, 에이전트의 GitHub 설정을 읽을 수 없기 때문입니다. Slack 멘션과 DM은 거절되고 스레드에 안내만 남습니다. 연결은 할 수 있습니다. GitHub 설정을 확인하고 {menu.instructions}에서 다시 저장하면 새 설정이 만들어집니다.",
  "slack.issuerChanged.title": "다른 Slack 사용자가 만든 앱입니다",
  "slack.issuerChanged.body":
    "앱을 만든 Slack 사용자({previous})와 지금 App Configuration Token의 사용자({user})가 다릅니다. 이 토큰으로는 앱을 설치하거나 고치지 못할 수 있습니다. 설치가 실패하면 {previous}의 토큰을 다시 등록하거나 {user} 님을 앱 공동 작업자로 추가하세요. 앱을 Slack에서 이미 지웠다면 위험 구역에서 앱을 삭제하고 다시 설치하세요.",
  "slack.teamChanged.title": "다른 Slack 워크스페이스에서 만든 앱입니다",
  "slack.teamChanged.installed":
    "이 앱은 지금 그대로 일합니다. 다만 앱은 Slack 워크스페이스 {from}에서 만들었고 지금 App Configuration Token은 {to}의 것이라, 앱을 다시 설치하거나 앱 설정을 바꿀 수 없습니다. 바꿔야 하면 워크스페이스 오너가 {from}의 토큰을 다시 등록하세요. {to} 워크스페이스로 옮기려면 앱을 삭제하고 다시 만드세요. 삭제하면 새 앱을 설치할 때까지 에이전트가 Slack에서 답하지 못합니다.",
  "slack.teamChanged.notInstalled":
    "앱은 Slack 워크스페이스 {from}에서 만들었는데 지금 App Configuration Token은 {to}의 것이라 설치할 수 없습니다. 워크스페이스 오너가 {from}의 토큰을 다시 등록하면 이 앱을 설치할 수 있습니다. {to}에 설치하려면 앱을 삭제하고 다시 만드세요.",
  "slack.teamChanged.delete":
    "지금 App Configuration Token으로는 Slack 워크스페이스 {from}에 있는 이 앱을 삭제하지 못할 수 있습니다. 그러면 앱이 그 워크스페이스에 남으니 Slack 앱 관리 화면(api.slack.com/apps)에서 직접 삭제하세요.",
  "slack.error.teamChanged":
    "앱은 Slack 워크스페이스 {from}에서 만들었는데 지금 App Configuration Token은 {to}의 것이라 설치를 시작하지 않았습니다. 이미 설치한 앱은 그대로 일합니다. 워크스페이스 오너가 {from}의 토큰을 다시 등록한 뒤 설치하거나, {to}에 설치하려면 앱을 삭제하고 다시 만드세요.",
  "slack.settingsUnavailable.title": "Slack에서는 세션을 시작할 수 없습니다",
  "slack.settingsUnavailable.body":
    "지금 설정({settings})의 모델 연결이 꺼졌거나, 그 모델이 연결의 모델 목록에서 빠졌습니다. Slack 멘션과 DM은 거절되고 스레드에 안내만 남습니다. {menu.instructions}에서 쓸 수 있는 연결과 모델을 골라 저장하면 새 설정이 만들어집니다.",
  "slack.noActiveSettings.title": "지금 설정이 없습니다",
  "slack.noActiveSettings.body":
    "첫 설정을 쓰기 전에는 Slack 멘션과 DM이 거절되고 스레드에 안내만 남습니다. {menu.instructions}에서 연결과 모델을 골라 저장하면 첫 설정이 만들어집니다.",
  "slack.state.error": "오류",
  "slack.createInstall": "Slack 앱 만들고 설치",
  "slack.configToken.unset":
    "워크스페이스에 App Configuration Token이 등록되지 않아 앱을 만들 수 없습니다.",
  "slack.configToken.needs_reentry":
    "워크스페이스에 저장된 토큰을 사용할 수 없어 앱을 만들 수 없습니다.",
  "slack.configToken.settings":
    "워크스페이스의 {menu.slack} 설정에서 토큰 등록",
  "slack.configToken.askAdmin": "오너에게 토큰 등록을 요청하세요.",
  "slack.install": "Slack 앱 설치",
  "slack.reinstall": "다시 설치",
  "slack.working": "준비 중…",
  "slack.refresh": "새로고침",
  "slack.delete": "앱 삭제",
  "slack.deleteTitle": "Slack 앱 삭제",
  "slack.deleteWarning":
    "Slack 앱과 저장한 인증 정보를 삭제합니다. 되돌릴 수 없습니다.",
  "slack.deleted": "Slack 앱을 삭제했습니다.",
  "slack.deletedStillCleaning":
    "Slack 앱을 삭제했습니다. Slack이 아직 답하지 않아, Slack 쪽 정리는 Werft가 이어서 다시 시도합니다.",
  "slack.deletedCleanupFailed":
    "Werft에서는 Slack 앱을 삭제했지만 Slack 쪽 정리에 실패했습니다. Slack 앱 관리 화면(api.slack.com/apps)에서 앱을 지워 주세요.",
  "slack.deletedTokenUnreadable":
    "Werft에서는 Slack 앱을 삭제했지만 봇 토큰을 이 서버에서 열지 못해(키가 다르거나 저장된 값이 망가짐) Slack에서 철회하지 못했습니다. 앱 설정 화면(api.slack.com/apps의 OAuth & Permissions)에서 직접 철회하고, 앱이 아직 남아 있으면 지워 주세요.",
  "slack.revoke": "연결 해제",
  "slack.revokeTitle": "Slack 연결 해제",
  "slack.revokeWarning":
    "채널 연결도 모두 해지되고, Slack의 글을 더 받지 않습니다. 앱은 남지만, 다시 설치하면 채널을 새로 연결해야 합니다.",
  "slack.revoked": "Slack 연결을 해제했습니다.",
  "slack.activateFirst": "에이전트를 먼저 켠 뒤 Slack 앱을 만들 수 있습니다.",
  "slack.saved": "채널 사용 설정을 저장했습니다.",
  "slack.homeSaved": "홈 채널을 지정했습니다.",
  "slack.noHome": "홈 채널 없음",
  "slack.noHomeHint": "홈 채널에 올리던 알림과 제안이 올라가지 않습니다.",
  "slack.clearHome": "홈 해제",
  "slack.homeCleared": "홈 채널을 해제했습니다.",
  "slack.homeArchivedWhy":
    "Slack에서 보관된 채널이라 글을 올리지 못합니다. 홈 채널을 새로 고르세요.",
  "slack.channelConnected": "채널을 연결했습니다.",
  "slack.home": "홈 채널",
  "slack.codeChannel": "코드 채널",
  "slack.homeShort": "홈",
  "slack.setHome": "홈 지정",
  "slack.homeStep": "홈 채널 지정",
  "slack.pickHome": "홈 채널 고르기",
  "slack.homeStepHint":
    "에이전트가 소개와 알림을 올릴 홈 채널을 먼저 고르세요. 고른 채널은 바로 사용으로 켜집니다. 비공개 채널은 채널에서 /invite로 봇을 초대해야 합니다.",
  "slack.channelHome": "{channel} 홈 지정",
  "slack.channelConnect": "{channel} 연결",
  "slack.channelsAudience": "담당 팀 밖 사람도 이 채널의 답을 읽습니다.",
  "slack.connectedChannels": "연결된 채널",
  "slack.noConnectedChannels": "연결된 채널이 없습니다",
  "slack.addChannelHint": "채널 추가에서 이 에이전트가 반응할 채널을 고르세요.",
  "slack.addChannel": "채널 추가",
  "slack.tokenManage": "워크스페이스의 {menu.slack} 설정에서 관리",
  "slack.appsEmpty": "이 에이전트의 Slack 앱이 아직 없습니다.",
  "slack.appName": "{name} 앱",
  "slack.appMenu": "Slack 앱 메뉴",
  "slack.proactive": "먼저 제안하기",
  "slack.proactive.hint":
    "부르지 않아도 채널의 글을 듣고 할 일을 찾아 제안합니다. 시작은 사람이 누릅니다. 듣는 데 모델 비용이 듭니다.",
  "slack.proactive.firstDay.waiting":
    "부르면 지금부터 답합니다. 먼저 제안하는 것은 채널에 처음 초대하고 하루 뒤부터입니다.",
  "slack.proactive.firstDay.listening":
    "부르면 지금부터 답합니다. 먼저 제안하는 것은 {time}부터입니다.",
  "slack.proactive.unavailable":
    "이 설치에는 응답 서버가 없어 먼저 제안하기를 켤 수 없습니다. 부르면 세션을 열어 답합니다.",
  "slack.proactive.changedSlackBy": "{name} 님이 Slack에서 바꿈",
  "slack.proactive.changedSlack": "Slack에서 바꿈",
  "slack.proactive.changedWebBy": "{name} 님이 웹에서 바꿈",
  "slack.proactive.changedWeb": "웹에서 바꿈",
  "slack.proactive.savedOn": "먼저 제안하기를 켰습니다.",
  "slack.proactive.savedOff": "먼저 제안하기를 껐습니다.",
  "slack.channelColumn": "채널",
  "slack.reportColumn": "보고 방식",
  "slack.report.notify_only": "알림만",
  "slack.report.progress": "진행 메시지 하나",
  "slack.report.per_step": "단계마다 새 글",
  "slack.report.default": "기본",
  "slack.report.defaultNow": "지금: {mode}",
  "slack.reportSaved":
    "보고 방식을 저장했습니다. 따로 고르지 않은 진행 중인 작업에도 바로 쓰입니다.",
  "slack.reportFailed": "{channel}의 보고 방식을 저장하지 못했습니다. {reason}",
  "slack.agentAccount.column": "에이전트 계정",
  "slack.agentAccount.of": "{channel}에서 에이전트 계정 사용",
  "slack.agentAccount.saved": "에이전트 계정 설정을 저장했습니다.",
  "slack.agentAccount.failed":
    "{channel}의 에이전트 계정 설정을 저장하지 못했습니다. {reason}",
  "slack.agentAccount.external":
    "외부 조직과 공유한 채널에서는 에이전트 계정을 켤 수 없습니다.",
  "slack.agentAccount.sharingUnknown":
    "Slack이 이 채널의 외부 공유 여부를 알려주지 않아 켜지 않았습니다. 잠시 뒤 다시 시도하세요.",
  "slack.agentAccount.guest":
    "게스트나 다른 조직 사람이 있는 채널에서는 에이전트 계정을 켤 수 없습니다.",
  "slack.agentAccount.guestUnknown":
    "Slack에서 이 채널에 게스트나 다른 조직 사람이 있는지 확인하지 못해 켜지 않았습니다. 잠시 뒤 다시 시도하세요.",
  "slack.agentAccount.pausedShort": "멈춤",
  "slack.agentAccount.paused": "멈춤: 게스트나 다른 조직 사람이 들어왔습니다",
  "slack.agentAccount.pausedAt":
    "{at}부터 멈춤. 게스트와 다른 조직 사람이 모두 나가면 다시 켤 수 있습니다",
  "slack.agentAccount.resume": "다시 켜기",
  "slack.agentAccount.resumeOf": "{channel}에서 에이전트 계정 다시 켜기",
  "slack.judgments": "최근 기록",
  "slack.judgments.hint": "채널 글에 답할지 판단한 기록입니다.",
  "slack.judgments.visibleOnly":
    "비공개 채널의 기록은 그 채널에 있는 사람에게만 보이고, 숫자는 내가 볼 수 있는 채널만 센 것입니다.",
  "slack.judgments.hintQuiet":
    "지금은 먼저 제안하지 않습니다. 부르면 그대로 답합니다.",
  "slack.judgments.hintOn":
    "답하기로 판단한 글에는 대화 턴이 답합니다(턴이 답하지 않기로 할 수도 있습니다).",
  "slack.judgments.knobs":
    "판단이 너무 잦거나 드물면 먼저 제안하기 설정이나 에이전트 지침으로 맞춥니다. 판단 비용은 이 에이전트의 월 예산에서 나갑니다.",
  "slack.judgments.forbidden":
    "최근 기록은 워크스페이스 오너와 이 에이전트의 관리자만 봅니다.",
  "slack.judgments.loading": "최근 기록을 불러오는 중입니다",
  "slack.judgments.empty": "볼 수 있는 기록이 없습니다",
  "slack.judgments.emptyHint":
    "먼저 제안하기를 켜고 듣기를 ‘모든 글’로 두면 생깁니다.",
  "slack.judgments.byChannel": "채널별 판단",
  "slack.judgments.count": "판단 수",
  "slack.judgments.deferred": "미룸",
  "slack.judgments.unlistenedDropped": "듣기 끔으로 지움(누적)",
  "slack.judgments.unjudgedDropped": "판단 없이 지움(누적)",
  "slack.judgments.speakRate": "답하기 비율",
  "slack.judgments.speakOf": "{percent}% ({speak}건)",
  "slack.judgments.reasons": "이유 코드",
  "slack.judgments.reasonCount": "{reason} {count}",
  "slack.judgments.proposals": "최근 {days}일 작업 제안 {count}건",
  "slack.judgments.proposalResultCount": "{result} {count}건",
  "slack.judgments.recent": "최근 판단",
  "slack.judgments.when": "판단 시각",
  "slack.judgments.reasonFilter": "이유로 거르기",
  "slack.judgments.reasonAll": "모든 이유",
  "slack.judgments.recentNone": "고른 조건의 판단이 최근 목록에 없습니다",
  "slack.judgments.answerFilter": "결과로 거르기",
  "slack.judgments.answerAll": "모든 결과",
  "slack.judgments.answer": "결과",
  "slack.judgments.answerNone": "없음",
  "slack.judgments.answeredWithLater": "뒤의 글에서 함께 답함",
  "slack.judgments.answer.replied": "답하기로 정함",
  "slack.judgments.answer.no_reply": "답하지 않기로 정함",
  "slack.judgments.answer.no_decision": "정하지 못하고 끝남",
  "slack.judgments.answer.budget_refused": "예산 거절",
  "slack.judgments.answer.source_deleted": "원문이 지워짐",
  "slack.judgments.answer.channel_stopped": "채널이 멈춤",
  "slack.judgments.answer.not_started": "시작하지 못함",
  "slack.judgments.message": "Slack 글",
  "slack.judgments.speak": "답하기",
  "slack.judgments.quiet": "듣기만",
  "slack.judgments.open": "Slack에서 보기",
  "slack.judgments.openOf": "{channel}의 글을 Slack에서 보기",
  "slack.judgments.noSettings":
    "지금 설정이 없어 판단에 쓰는 에이전트 지침이 없습니다.",
  "slack.judgments.noSnapshot":
    "지금 설정은 지침을 남기기 전에 만들어 판단은 고정 기준만 씁니다. 설정을 바꿔 저장하면 저장소의 지침이 반영됩니다.",
  "slack.judgments.noRepository":
    "판단에는 에이전트 지침을 씁니다. 저장소를 연결하면 저장소의 AGENTS.md도 함께 씁니다.",
  "slack.judgments.instructions": "M1 지침: 설정 {settings}, commit {commit}",
  "slack.judgments.instructionsAbsent":
    "M1 지침: 설정 {settings}, commit {commit}에 지침 파일이 없어 고정 기준만 씁니다.",
  "slack.judgments.instructionsNewer":
    "저장소에 더 새 지침이 있습니다. 설정을 바꿔 저장하면 반영됩니다.",
  "slack.judgments.headRefused":
    "GitHub가 저장소 읽기 요청을 거절해 더 새 지침이 있는지 모릅니다. 다시 해도 낫지 않습니다. GitHub App의 권한, 저장소 상태, GitHub의 IP allow list 등을 확인하세요.",
  "slack.judgments.headApiBase":
    "GitHub가 저장소를 찾지 못해 더 새 지침이 있는지 모릅니다. 설치의 GitHub API 주소와 GitHub App의 저장소 접근 권한을 확인하세요.",
  "slack.judgments.reason.not_for_agent": "에이전트에게 한 말이 아님",
  "slack.judgments.reason.addressed_to_other_agent": "다른 에이전트를 부른 글",
  "slack.judgments.reason.human_conversation": "사람끼리의 대화",
  "slack.judgments.reason.already_handled": "이미 처리됨",
  "slack.judgments.reason.out_of_scope": "맡은 일 밖",
  "slack.judgments.reason.needs_agent": "에이전트가 필요함",
  "slack.judgments.reason.unclear": "분명하지 않음",
  "slack.judgments.reason.invalid_target": "답할 글을 고르지 못함",
  "slack.judgments.reason.budget_refused": "예산 거절",
  "slack.judgments.reason.concurrency_limited": "순서를 기다려 미룸",
  "slack.judgments.reason.rate_limited": "이전 판의 시간당 상한 넘김",
  "slack.judgments.reason.input_too_large": "입력이 너무 큼",
  "slack.judgments.reason.no_active_settings": "지금 설정 없음",
  "slack.judgments.reason.model_unavailable": "모델을 쓸 수 없음",
  "slack.judgments.reason.timed_out": "시간 초과",
  "slack.judgments.reason.unreachable": "모델에 닿지 못함",
  "slack.judgments.reason.provider_error": "모델 제공자 오류",
  "slack.judgments.reason.malformed": "답을 읽지 못함",
  "slack.advanced": "고급",
  "slack.homeUnset": "지정 안 함",
  "slack.channelId": "채널 ID: {id}",
  "slack.privateChannel": "비공개 채널",
  "slack.archivedChannel": "#{name} (보관됨)",
  "slack.archivedPrivateChannel": "비공개 채널 (보관됨)",
  "slack.channelsLoading": "채널을 불러오는 중입니다",
  "slack.botId": "봇 ID",
  "slack.public": "공개",
  "slack.private": "비공개",
  "slack.off": "끔",
  "slack.on": "켬",
  "slack.inUseOf": "{channel}에서 사용",
  "slack.bots": "허용한 봇",
  "slack.botsHint": "선택한 봇이 이 에이전트를 직접 @멘션하면 답합니다.",
  "slack.botsNone": "없음",
  "slack.botsCount": "{count}개",
  "slack.botsEdit": "변경",
  "slack.botsTitle": "허용할 봇 선택",
  "slack.botsDialogHint":
    "이 Slack 워크스페이스에 있는 봇만 고를 수 있습니다. 이 Werft의 다른 에이전트 봇은 고를 수 없습니다. 봇이 시작한 턴은 사람이 보낸 턴보다 뒤에 실행 자리를 받습니다. 봇이 연 대화는 개인 연결을 쓰지 않습니다.",
  "slack.botsEmpty": "고를 수 있는 봇이 없습니다.",
  "slack.botsSave": "저장",
  "slack.botsSaved": "허용한 봇을 저장했습니다.",
  "slack.botGone": "Slack에서 사라짐",
  "slack.botUnverified": "확인 안 됨",
  "slack.botsUnverifiedHint":
    "Slack 워크스페이스가 커서 '확인 안 됨' 봇은 지금 확인하지 못했습니다. 저장되어 있고 그대로 동작합니다.",
  "slack.botsTruncated":
    "워크스페이스가 커서 Slack 목록을 끝까지 읽지 못했습니다. 위에 없는 봇은 Slack 사용자 ID로 추가하세요. 추가하면 바로 저장됩니다.",
  "slack.botAddById": "Slack 사용자 ID로 추가",
  "slack.botAdd": "추가",
  "slack.botAdded": "봇을 추가했습니다.",
  "slack.botIdInvalid": "U 또는 W로 시작하는 Slack 사용자 ID를 넣으세요.",
  "slack.search": "채널 찾기",
  "slack.privateInvite": "/invite 필요",
  "slack.joinFailed": "참여 실패",
  "slack.joinFailedWhy":
    "보관된 채널이거나 워크스페이스 정책이 봇의 참여를 막았습니다.",
  "slack.joinFailedRetry":
    "보관을 풀거나 정책을 바꾼 뒤 이 채널의 사용을 껐다 켜면 다시 참여합니다.",
  "slack.configError": "채널 설정 확인 필요",
  "slack.configErrorWhy":
    "Slack이 앱의 토큰이나 권한을 거절해 봇이 채널에 있는지 알 수 없습니다.",
  "slack.configErrorRetry":
    "Slack 앱을 다시 설치하면 다시 확인하고 참여합니다.",
  "slack.slackErrorCode": "(Slack 오류: {code})",
  "slack.pendingApproval": "승인 대기",
  "slack.pendingApprovalHint":
    "에이전트 관리자가 승인하기 전에는 이 채널의 메시지에 답하지 않습니다.",
  "slack.approve": "승인",
  "slack.approveChannel": "채널 승인: {channel}",
  "slack.approved": "채널을 승인했습니다.",
  "slack.approveManagersOnly":
    "이 에이전트의 관리자만 승인하거나 거절할 수 있습니다. 에이전트 관리자에게 요청하세요.",
  "slack.inactive": "비활성",
  "slack.channelMenu": "{channel} 메뉴",
  "slack.channelSettings": "채널 설정",
  "slack.channelSettingsOf": "{channel} · 채널 설정",
  "slack.emergencyStop.action": "긴급 정지",
  "slack.emergencyStop.lift": "긴급 정지 풀기",
  "slack.emergencyStop.badge": "긴급 정지됨",
  "slack.emergencyStop.by": "{who}님이 {at}에 멈췄습니다. 이유: {reason}",
  "slack.emergencyStop.byUnknown": "{at}에 멈췄습니다. 이유: {reason}",
  "slack.emergencyStop.title": "이 채널 긴급 정지: {channel}",
  "slack.emergencyStop.description":
    "이 채널에서 에이전트가 하던 일을 바로 멈추고 채널 사용을 끕니다. 진행 중인 작업은 끊기고, 아직 보내지 않은 글은 취소됩니다. 채널에는 에이전트 관리자나 오너가 에이전트를 멈췄다고 알립니다. 따로 꺼 둔 연결은 정지를 풀어도 꺼진 채로 남습니다.",
  "slack.emergencyStop.reason": "이유",
  "slack.emergencyStop.reasonHint": "감사 기록에 남습니다.",
  "slack.emergencyStop.reasonRequired": "이유를 입력하세요.",
  "slack.emergencyStop.reasonTooLong": "이유는 {max}자 이하로 입력하세요.",
  "slack.emergencyStop.cancel": "취소",
  "slack.emergencyStop.submit": "긴급 정지",
  "slack.emergencyStop.submitting": "멈추는 중",
  "slack.emergencyStop.done":
    "{channel}: 세션 {sessions}개와 작업 {turns}개를 멈추고, 보내지 않은 글 {posts}개를 취소했습니다.",
  "slack.emergencyStop.resumeTitle": "이 채널 긴급 정지 풀기: {channel}",
  "slack.emergencyStop.resumeDescription":
    "풀면 이 채널에서 에이전트가 다시 답합니다. 멈춘 세션은 저절로 이어지지 않습니다. 세션에 쓸 수 있는 사람이 재개해야 합니다.",
  "slack.emergencyStop.resumeSubmit": "풀기",
  "slack.emergencyStop.resumeSubmitting": "푸는 중",
  "slack.emergencyStop.resumed": "{channel}의 긴급 정지를 풀었습니다.",
  "slack.gone": "삭제됨",
  "slack.add": "연결",
  "slack.noChannels":
    "찾은 채널이 없습니다. 비공개 채널은 먼저 /invite로 초대하세요.",
  "slack.partial": "일부 채널이 없거나 이전 검색 결과일 수 있습니다.",
  "slack.more": "더 보기",
  "slack.reinstallTitle": "Slack 앱 다시 설치",
  "slack.reinstallHint": "권한이 바뀌었을 때 다시 설치합니다.",
  "slack.installHint":
    "Slack 동의 화면으로 이동해 이 워크스페이스에 앱을 설치합니다.",
  "slack.installed": "Slack에 앱을 설치했습니다.",
  "slack.copyInvite": "/invite 명령 복사",
  "slack.inviteCommand": "/invite 명령",
  "slack.copied": "복사됨",
  "slack.copy": "복사",
  "slack.inviteTitle": "채널에 초대",
  "slack.inviteHint": "채널에 붙여 넣으면 초대됩니다.",
  "slack.openInSlack": "Slack에서 열기",
  "slack.newTab": "(새 탭에서 열림)",
  "slack.copyFailed":
    "클립보드에 복사하지 못했습니다. 선택된 명령을 직접 복사하세요.",
  "slack.copyInviteFailed":
    "클립보드에 복사하지 못했습니다. 명령 줄을 직접 선택해 복사하세요.",
} as const;

export const ko = {
  ...slackKo,
  ...characterKo,
  ...commonKo,
  ...conversationRuntimesKo,
  ...shellKo,
  ...authKo,
  ...homeKo,
  ...stepsScreensKo,
  ...inboxKo,
  ...managingTeamChangeKo,
  ...membersKo,
  ...teamsKo,
  ...agentListKo,
  ...agentNewKo,
  ...agentSettingsKo,
  ...agentSettingsHistoryKo,
  ...agentDockerKo,
  ...agentIsolationKo,
  ...agentPackagesKo,
  ...settingsTransferKo,
  ...agentOverviewKo,
  ...agentSpokeFirstKo,
  ...agentAdminsKo,
  ...agentBudgetKo,
  ...agentBudgetsKo,
  ...permissionsKo,
  ...agentUsageKo,
  ...modelsKo,
  ...monitoringKo,
  ...settingsKo,
  ...secretsKo,
  ...sessionsKo,
  ...sessionCarryKo,
  ...sessionListKo,
  ...flowKo,
  ...linkedKo,
  ...personalMcpKo,
  ...mcpToolChangesKo,
  ...toolPermissionsKo,
  ...loginSessionsKo,
  ...dmKo,
  ...dmTalkKo,
  ...assistantKo,
  ...rosterKo,
  ...loginMethodsKo,
  ...loginDirectoryKo,
  ...loginProvidersKo,
  ...executionLimitsKo,
  ...settingRowsKo,
  ...budgetZeroKo,
  ...slackApprovalsKo,
  ...auditExportKo,
  ...auditLogKo,
  ...auditViewKo,
  ...packageSecurityKo,
  ...outputsKo,
  ...partsKo,
  ...ownAccountKo,
  ...sessionTaskKo,
  ...agentEmergencyStopKo,
  ...sessionEmergencyStopKo,
  ...hiddenConversationsKo,
  ...runtimePackagesKo,
  ...allowRulesKo,
  ...apiKeysKo,
  ...workspaceKo,
  ...workspaceGeneralKo,
  ...workspaceMcpKo,
  ...workspaceSlackSystemKo,
  ...networkAccessKo,
  ...skillLibraryKo,
  ...skillRepositoriesKo,
  ...skillRepositoryKo,
  ...skillRepositorySkillsKo,
  ...skillReviewKo,
  ...agentSkillsKo,
  ...agentSlackKo,
  ...sharedChannelsKo,
  ...skillRepositoryWaitKo,
  ...githubKo,
  ...githubDeliveriesKo,
  ...githubReceiveKo,
  ...githubUserLinkKo,
  ...googleDriveKo,
  ...agentGitHubKo,
  ...agentInstructionsKo,
  ...accessLogKo,
  ...agentAccessKo,
  ...agentMenuKo,
  ...agentConversationsKo,
  ...agentFollowUpsKo,
  ...watchedWaitsKo,
  ...agentProposalsKo,
  ...agentRoutinesKo,
  ...routineCardsKo,
  ...agentMemoryKo,
  ...memoryAccessKo,
  ...menuKo,
  ...usageKo,
  ...usingAgentsKo,
  ...achievementsKo,
  ...achievementRulesKo,
  ...preferencesKo,
  ...errorsKo,
  ...formsKo,
} as const;

export type MessageKey = keyof typeof ko;
