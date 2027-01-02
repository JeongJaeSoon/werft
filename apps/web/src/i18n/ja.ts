import { flowJa, formsJa, sessionsJa } from "@werft-ai/react";
import { accessLogJa } from "./access-log.ts";
import { achievementRulesJa } from "./achievement-rules.ts";
import { achievementsJa } from "./achievements.ts";
import { agentAccessJa } from "./agent-access.ts";
import { agentAdminsJa } from "./agent-admins.ts";
import { agentBudgetJa } from "./agent-budget.ts";
import { agentBudgetsJa } from "./agent-budgets.ts";
import { agentConversationsJa } from "./agent-conversations.ts";
import { agentDockerJa } from "./agent-docker.ts";
import { agentEmergencyStopJa } from "./agent-emergency-stop.ts";
import { agentFollowUpsJa } from "./agent-follow-ups.ts";
import { agentGitHubJa } from "./agent-github.ts";
import { agentInstructionsJa } from "./agent-instructions.ts";
import { agentIsolationJa } from "./agent-isolation.ts";
import { agentListJa } from "./agent-list.ts";
import { agentMemoryJa } from "./agent-memory.ts";
import { agentMenuJa } from "./agent-menu.ts";
import { agentNewJa } from "./agent-new.ts";
import { agentOverviewJa } from "./agent-overview.ts";
import { agentPackagesJa } from "./agent-packages.ts";
import { agentProposalsJa } from "./agent-proposals.ts";
import { agentRoutinesJa } from "./agent-routines.ts";
import { agentSettingsJa } from "./agent-settings.ts";
import { agentSettingsHistoryJa } from "./agent-settings-history.ts";
import { agentSkillsJa } from "./agent-skills.ts";
import { agentSlackJa } from "./agent-slack.ts";
import { agentSpokeFirstJa } from "./agent-spoke-first.ts";
import { agentUsageJa } from "./agent-usage.ts";
import { allowRulesJa } from "./allow-rules.ts";
import { apiKeysJa } from "./api-keys.ts";
import { assistantJa } from "./assistant.ts";
import { auditExportJa } from "./audit-export.ts";
import { auditLogJa } from "./audit-log.ts";
import { auditViewJa } from "./audit-view.ts";
import { authJa } from "./auth.ts";
import { budgetZeroJa } from "./budget-zero.ts";
import { characterJa } from "./character.ts";
import { commonJa } from "./common.ts";
import { conversationRuntimesJa } from "./conversation-runtimes.ts";
import { dmJa } from "./dm.ts";
import { dmTalkJa } from "./dm-talk.ts";
import { errorsJa } from "./errors.ts";
import { executionLimitsJa } from "./execution-limits.ts";
import { githubJa } from "./github.ts";
import { githubDeliveriesJa } from "./github-deliveries.ts";
import { githubReceiveJa } from "./github-receive.ts";
import { githubUserLinkJa } from "./github-user-link.ts";
import { googleDriveJa } from "./google-drive.ts";
import { hiddenConversationsJa } from "./hidden-conversations.ts";
import { homeJa } from "./home.ts";
import { inboxJa } from "./inbox.ts";
import type { MessageKey } from "./ko.ts";
import { linkedJa } from "./linked.ts";
import { loginDirectoryJa } from "./login-directory.ts";
import { loginMethodsJa } from "./login-methods.ts";
import { loginProvidersJa } from "./login-providers.ts";
import { loginSessionsJa } from "./login-sessions.ts";
import { managingTeamChangeJa } from "./managing-team-change.ts";
import { mcpToolChangesJa } from "./mcp-tool-changes.ts";
import { membersJa } from "./members.ts";
import { memoryAccessJa } from "./memory-access.ts";
import { menuJa } from "./menu.ts";
import { modelsJa } from "./models.ts";
import { monitoringJa } from "./monitoring.ts";
import { networkAccessJa } from "./network-access.ts";
import { outputsJa } from "./outputs.ts";
import { ownAccountJa } from "./own-account.ts";
import { packageSecurityJa } from "./package-security.ts";
import { partsJa } from "./parts.ts";
import { permissionsJa } from "./permissions.ts";
import { personalMcpJa } from "./personal-mcp.ts";
import { preferencesJa } from "./preferences.ts";
import { rosterJa } from "./roster.ts";
import { routineCardsJa } from "./routine-cards.ts";
import { runtimePackagesJa } from "./runtime-packages.ts";
import { secretsJa } from "./secrets.ts";
import { sessionCarryJa } from "./session-carry.ts";
import { sessionEmergencyStopJa } from "./session-emergency-stop.ts";
import { sessionListJa } from "./session-list.ts";
import { sessionTaskJa } from "./session-task.ts";
import { settingRowsJa } from "./setting-rows.ts";
import { settingsJa } from "./settings.ts";
import { settingsTransferJa } from "./settings-transfer.ts";
import { sharedChannelsJa } from "./shared-channels.ts";
import { shellJa } from "./shell.ts";
import { skillLibraryJa } from "./skill-library.ts";
import { skillRepositoriesJa } from "./skill-repositories.ts";
import { skillRepositoryJa } from "./skill-repository.ts";
import { skillRepositorySkillsJa } from "./skill-repository-skills.ts";
import { skillRepositoryWaitJa } from "./skill-repository-wait.ts";
import { skillReviewJa } from "./skill-review.ts";
import { slackApprovalsJa } from "./slack-approvals.ts";
import { stepsScreensJa } from "./steps-screens.ts";
import { teamsJa } from "./teams.ts";
import { toolPermissionsJa } from "./tool-permissions.ts";
import { usageJa } from "./usage.ts";
import { usingAgentsJa } from "./using-agents.ts";
import { watchedWaitsJa } from "./watched-waits.ts";
import { workspaceJa } from "./workspace.ts";
import { workspaceGeneralJa } from "./workspace-general.ts";
import { workspaceMcpJa } from "./workspace-mcp.ts";
import { workspaceSlackSystemJa } from "./workspace-slack-system.ts";

export const slackJa = {
  "slack.error.config":
    "ワークスペースの Slack アプリ作成設定が必要です。オーナーに設定を依頼してください。",
  "slack.error.refused":
    "Slack がリクエストを拒否しました(コード: {code})。コードをオーナーに伝えてください。",
  "slack.error.noAnswer":
    "Slack から応答がなく、インストールを完了できませんでした。Slack 画面からインストールをやり直してください。",
  "slack.error.unknown":
    "リクエストを処理できませんでした。再試行しても変わらない可能性があります(コード: {code})。コードをオーナーに伝えてください。",
  "slack.error.consoleOrigin":
    "コンソールの公開アドレス(CONSOLE_ORIGIN)が未設定のため、Slack アプリを作成できません。オーナーに設定を依頼してください。",
  "slack.error.eventsUrl":
    "Slack がイベントを送る https アドレスが分かりません。運用者に CONSOLE_ORIGIN の設定を依頼するか、イベントをコンソールと別に受ける場合はワークスペースオーナーが {menu.workspaceSettings} > {menu.group.connections} > {menu.slack} の「{setting.slack_events_address.name}」を入力してください。",
  "slack.error.creating":
    "アプリを作成中です。しばらくしてから更新すると結果が表示されます。",
  "slack.error.notInstalled":
    "チャンネルの接続前に Slack アプリをインストールしてください。",
  "slack.error.denied":
    "Slack のインストールが拒否されました。Slack 画面から再インストールできます。",
  "slack.error.expired":
    "インストールリンクは期限切れか使用済みです。Slack 画面から再インストールしてください。",
  "slack.error.gone":
    "Slack にこのアプリはもうありません。危険な操作でアプリを削除してからもう一度インストールすると、新しいアプリが作成されます。",
  "slack.error.rejected":
    "Slack アプリまたはワークスペースが一致しません。Slack 画面からやり直してください。",
  "slack.error.cursor":
    "チャンネル一覧が更新されました。更新して最初から検索してください。",
  "slack.error.botUnknown":
    "この Slack ワークスペースの有効なボットではありません。削除・無効化されたボットか、人のアカウントです。",
  "slack.error.botOwn": "このエージェント自身のボットは選べません。",
  "slack.error.botWerftAgent":
    "この Werft にあるほかのエージェントのボットです。エージェント同士は Slack で呼び出せません。",
  "slack.error.botOtherTeam":
    "ほかの Slack ワークスペースのボットです。Slack Connect で入ってきたボットは選べません。",
  "agents.flow.channels": "チャンネル接続",
  "slack.app": "Slack アプリ",
  "slack.installLeft.eventsUrl":
    "アプリはインストール済みですが、イベントを受け取る https アドレスがないため Slack イベントを登録できませんでした。ワークスペースの Slack 設定にイベントアドレスを保存してから、Slack 画面で再確認を押してください。",
  "slack.installLeft.finalize":
    "アプリはインストール済みですが、イベント登録とチャンネル参加を終えられませんでした。Slack 画面でイベントアドレスを再確認し、チャンネルの状態を確認してください。",
  "slack.installLeft.configError":
    "アプリはインストール済みですが、Slack がアプリのトークンまたは権限を拒否したため、チャンネルを確認できませんでした。Slack 画面のチャンネル一覧で理由を確認してください。",
  "slack.installLeft.joinFailed":
    "アプリはインストール済みですが、ボットがチャンネルに参加できませんでした。Slack 画面のチャンネル一覧で理由を確認してください。",
  "slack.joinHintAuto":
    "公開チャンネルは応答をオンにするとボットが自動で参加します。非公開チャンネルには /invite でボットを招待してください。",
  "slack.appId": "アプリ ID",
  "slack.state.none": "作成前",
  "slack.state.pending": "インストール待ち",
  "slack.state.connected": "接続済み",
  "slack.state.reinstall": "再インストールが必要",
  "slack.channelsLocked.title": "Request URL の確認前はチャンネルを選べません",
  "slack.channelsLocked.bodyRecheck":
    "まず Slack でこのアプリを開いてみてください。Slack からイベントが一つでも届けばすぐに確認済みになり、この案内は自動で消えます。「再確認」は今の URL を Slack にもう一度送るだけで、URL が変わらなければ Slack は再び確認しないことがあります。それでも変わらない場合は、このアプリの Slack 設定を開ける人が Event Subscriptions で Verify(または Retry)を押す必要があります。",
  "slack.channelsLocked.body":
    "まず Slack でこのアプリを開いてみてください。Slack からイベントが一つでも届けばすぐに確認済みになり、この案内は自動で消えます。それでも変わらない場合は、このアプリの Slack 設定を開ける人が Event Subscriptions で Verify(または Retry)を押す必要があります。",
  "slack.channelsLocked.open": "Event Subscriptions を開く",
  "slack.eventsUrl.title": "イベントの Request URL",
  "slack.eventsUrl.hint":
    "Slack が招待・メンション・DM を送る先です。再確認するとアプリ設定に今の URL をもう一度送ります。Slack が確認要求を送ると自動で応答します。",
  "slack.eventsUrl.verified": "Slack が確認済み",
  "slack.eventsUrl.pending": "Slack の確認待ち",
  "slack.eventsUrl.failed": "登録に失敗",
  "slack.eventsUrl.unsent": "まだ送っていません",
  "slack.eventsUrl.recheck": "再確認",
  "slack.eventsUrl.checking": "Slack にもう一度確認しています。",
  "slack.eventsUrl.done": "Slack が Request URL を確認しました。",
  "slack.eventsUrl.reinstall":
    "manifest を Slack にもう一度送りました。アプリに新しい権限が加わり、アプリを再インストールすると適用されます。",
  "slack.eventsUrl.sent":
    "Request URL を Slack にもう一度送りました。URL が変わらなければ Slack は再び確認しないことがあります。確認待ちが続く場合は、Slack でこのアプリを開いてみてください。",
  "slack.manifestSync.needed": "更新が必要",
  "slack.manifestSync.config_token_inactive":
    "App Configuration Token が有効でないため、Werft はこのアプリの Slack 設定を確認・更新できませんでした。新しく加わったイベントを受け取れないことがあります。トークンを入れ直してから「再確認」を押してください。",
  "slack.manifestSync.events_url_unset":
    "イベントの送信先が分からないため、このアプリの Slack 設定を更新できませんでした。Slack 連携の設定で送信先を確認してから「再確認」を押してください。",
  "slack.manifestSync.slack_refused":
    "Slack がこのアプリの設定の更新を拒否しました。新しく加わったイベントを受け取れないことがあります。「再確認」を押してください。押さない場合は、サーバーの次の起動時にもう一度試します。",
  "slack.manifestSync.no_answer":
    "Slack がこのアプリの設定の更新に応答しませんでした。新しく加わったイベントを受け取れないことがあります。「再確認」を押してください。押さない場合は、サーバーの次の起動時にもう一度試します。",
  "slack.repositoryRequired.title": "Slack からはセッションを開始できません",
  "slack.repositoryRequired.body":
    "現在の設定（{settings}）では Slack のセッションを開始できません。その設定のリポジトリがカタログから外れているかワークスペースの上限が許可していない、またはエージェントの GitHub 設定を読み取れないためです。Slack のメンションと DM は拒否され、スレッドに案内だけが残ります。接続はできます。GitHub 設定を確認し、「{menu.instructions}」で保存し直すと、新しい設定が作成されます。",
  "slack.issuerChanged.title": "別の Slack ユーザーが作成したアプリです",
  "slack.issuerChanged.body":
    "アプリを作成した Slack ユーザー（{previous}）と、現在の App Configuration Token のユーザー（{user}）が異なります。このトークンではアプリのインストールや変更ができない場合があります。インストールに失敗したら、{previous} のトークンを登録し直すか、{user} をアプリのコラボレーターに追加してください。Slack でアプリを削除済みの場合は、危険な操作でアプリを削除して、もう一度インストールしてください。",
  "slack.teamChanged.title": "別の Slack ワークスペースで作成したアプリです",
  "slack.teamChanged.installed":
    "このアプリは今のまま動作します。ただし、アプリは Slack ワークスペース {from} で作成され、現在の App Configuration Token は {to} のものなので、アプリの再インストールや設定の変更はできません。変更が必要な場合は、ワークスペースのオーナーが {from} のトークンを登録し直してください。{to} に移すには、アプリを削除して作成し直してください。削除すると、新しいアプリをインストールするまでエージェントは Slack で応答できません。",
  "slack.teamChanged.notInstalled":
    "アプリは Slack ワークスペース {from} で作成されましたが、現在の App Configuration Token は {to} のものなので、インストールできません。ワークスペースのオーナーが {from} のトークンを登録し直すと、このアプリをインストールできます。{to} にインストールするには、アプリを削除して作成し直してください。",
  "slack.teamChanged.delete":
    "現在の App Configuration Token では、Slack ワークスペース {from} にあるこのアプリを削除できない場合があります。その場合、アプリはそのワークスペースに残るので、Slack のアプリ管理画面（api.slack.com/apps）で直接削除してください。",
  "slack.error.teamChanged":
    "アプリは Slack ワークスペース {from} で作成されましたが、現在の App Configuration Token は {to} のものなので、インストールを開始しませんでした。インストール済みのアプリはそのまま動作します。ワークスペースのオーナーが {from} のトークンを登録し直してからインストールするか、{to} にインストールする場合はアプリを削除して作成し直してください。",
  "slack.settingsUnavailable.title": "Slack からはセッションを開始できません",
  "slack.settingsUnavailable.body":
    "現在の設定（{settings}）のモデル接続が無効になったか、そのモデルが接続のモデル一覧から外れました。Slack のメンションと DM は拒否され、スレッドに案内だけが残ります。「{menu.instructions}」で使える接続とモデルを選んで保存すると、新しい設定が作成されます。",
  "slack.noActiveSettings.title": "現在の設定がありません",
  "slack.noActiveSettings.body":
    "最初の設定を使い始めるまで、Slack のメンションと DM は拒否され、スレッドに案内だけが残ります。「{menu.instructions}」で接続とモデルを選んで保存すると、最初の設定が作成されます。",
  "slack.state.error": "エラー",
  "slack.createInstall": "Slack アプリを作成してインストール",
  "slack.configToken.unset":
    "ワークスペースに App Configuration Token が登録されていないため、アプリを作成できません。",
  "slack.configToken.needs_reentry":
    "ワークスペースに保存されたトークンを使用できないため、アプリを作成できません。",
  "slack.configToken.settings":
    "ワークスペースの {menu.slack} 設定でトークンを登録",
  "slack.configToken.askAdmin": "オーナーにトークンの登録を依頼してください。",
  "slack.install": "Slack アプリをインストール",
  "slack.reinstall": "再インストール",
  "slack.working": "準備中…",
  "slack.refresh": "更新",
  "slack.delete": "アプリを削除",
  "slack.deleteTitle": "Slack アプリを削除",
  "slack.deleteWarning":
    "Slack アプリと保存した認証情報を削除します。元に戻せません。",
  "slack.deleted": "Slack アプリを削除しました。",
  "slack.deletedStillCleaning":
    "Slack アプリを削除しました。Slack がまだ応答しないため、Slack 側の後片付けは Werft が続けて再試行します。",
  "slack.deletedCleanupFailed":
    "Werft では Slack アプリを削除しましたが、Slack 側の後片付けに失敗しました。Slack のアプリ管理画面（api.slack.com/apps）でアプリを削除してください。",
  "slack.deletedTokenUnreadable":
    "Werft では Slack アプリを削除しましたが、ボットトークンをこのサーバーで開けなかった（キーが異なるか、保存された値が壊れている）ため、Slack で失効させていません。アプリの設定画面（api.slack.com/apps の OAuth & Permissions）でご自身で失効させ、アプリがまだ残っていれば削除してください。",
  "slack.revoke": "接続を解除",
  "slack.revokeTitle": "Slack の接続を解除",
  "slack.revokeWarning":
    "チャンネルの接続もすべて解除され、Slack の投稿を受け取らなくなります。アプリは残りますが、再インストールしたらチャンネルを接続し直す必要があります。",
  "slack.revoked": "Slack の接続を解除しました。",
  "slack.activateFirst":
    "Slack アプリの作成前にエージェントを有効にしてください。",
  "slack.saved": "チャンネルの使用設定を保存しました。",
  "slack.homeSaved": "ホームチャンネルを設定しました。",
  "slack.noHome": "ホームチャンネルなし",
  "slack.noHomeHint":
    "ホームチャンネル向けのお知らせと提案は投稿されなくなります。",
  "slack.clearHome": "ホームを解除",
  "slack.homeCleared": "ホームチャンネルを解除しました。",
  "slack.homeArchivedWhy":
    "Slack でアーカイブされたチャンネルのため、投稿できません。ホームチャンネルを選び直してください。",
  "slack.channelConnected": "チャンネルを接続しました。",
  "slack.home": "ホームチャンネル",
  "slack.codeChannel": "コードチャンネル",
  "slack.homeShort": "ホーム",
  "slack.setHome": "ホームに設定",
  "slack.homeStep": "ホームチャンネルの設定",
  "slack.pickHome": "ホームチャンネルを選ぶ",
  "slack.homeStepHint":
    "まず、エージェントが紹介やお知らせを投稿するホームチャンネルを選んでください。選んだチャンネルはすぐに使用中になります。非公開チャンネルはチャンネルで /invite を使ってボットを招待してください。",
  "slack.channelHome": "{channel} をホームに設定",
  "slack.channelConnect": "{channel} に接続",
  "slack.channelsAudience":
    "担当チーム外の人も、このチャンネルの返信を読めます。",
  "slack.connectedChannels": "接続済みチャンネル",
  "slack.noConnectedChannels": "接続済みチャンネルはありません",
  "slack.addChannelHint":
    "「チャンネルを追加」から、このエージェントが応答するチャンネルを選んでください。",
  "slack.addChannel": "チャンネルを追加",
  "slack.tokenManage": "ワークスペースの {menu.slack} 設定で管理",
  "slack.appsEmpty": "このエージェントの Slack アプリはまだありません。",
  "slack.appName": "{name} アプリ",
  "slack.appMenu": "Slack アプリのメニュー",
  "slack.proactive": "先に提案する",
  "slack.proactive.hint":
    "呼ばれなくても投稿を聞いて作業を提案します。開始は人が押します。聞くのにもモデルの費用がかかります。",
  "slack.proactive.firstDay.waiting":
    "呼ばれれば今すぐ答えます。先に提案するのは、チャンネルに初めて招待されてから1日後です。",
  "slack.proactive.firstDay.listening":
    "呼ばれれば今すぐ答えます。先に提案するのは {time} からです。",
  "slack.proactive.unavailable":
    "この環境には応答サーバーがないため、「先に提案する」はオンにできません。呼ばれるとセッションを開いて答えます。",
  "slack.proactive.changedSlackBy": "{name} さんが Slack で変更",
  "slack.proactive.changedSlack": "Slack で変更",
  "slack.proactive.changedWebBy": "{name} さんがウェブで変更",
  "slack.proactive.changedWeb": "ウェブで変更",
  "slack.proactive.savedOn": "「先に提案する」をオンにしました。",
  "slack.proactive.savedOff": "「先に提案する」をオフにしました。",
  "slack.channelColumn": "チャンネル",
  "slack.reportColumn": "報告方式",
  "slack.report.notify_only": "通知のみ",
  "slack.report.progress": "進行メッセージ1件",
  "slack.report.per_step": "ステップごとに投稿",
  "slack.report.default": "既定",
  "slack.report.defaultNow": "現在: {mode}",
  "slack.reportSaved":
    "報告方式を保存しました。個別に設定していない進行中の作業にもすぐ反映されます。",
  "slack.reportFailed": "{channel} の報告方式を保存できませんでした。{reason}",
  "slack.agentAccount.column": "エージェントのアカウント",
  "slack.agentAccount.of": "{channel} でエージェントのアカウントを使用",
  "slack.agentAccount.saved": "エージェントのアカウントの設定を保存しました。",
  "slack.agentAccount.failed":
    "{channel} のエージェントのアカウントの設定を保存できませんでした。{reason}",
  "slack.agentAccount.external":
    "外部の組織と共有しているチャンネルでは、エージェントのアカウントをオンにできません。",
  "slack.agentAccount.sharingUnknown":
    "Slack がこのチャンネルの外部共有の有無を返さなかったため、オンにしませんでした。しばらくしてからもう一度お試しください。",
  "slack.agentAccount.guest":
    "ゲストや他の組織の人がいるチャンネルでは、エージェントのアカウントをオンにできません。",
  "slack.agentAccount.guestUnknown":
    "Slack でこのチャンネルにゲストや他の組織の人がいるか確認できなかったため、オンにしませんでした。しばらくしてからもう一度お試しください。",
  "slack.agentAccount.pausedShort": "停止中",
  "slack.agentAccount.paused": "停止中: ゲストか他の組織の人が参加しました",
  "slack.agentAccount.pausedAt":
    "{at} から停止中。ゲストと他の組織の人が全員いなくなると再びオンにできます",
  "slack.agentAccount.resume": "再びオンにする",
  "slack.agentAccount.resumeOf":
    "{channel} でエージェントのアカウントを再びオンにする",
  "slack.judgments": "最近の記録",
  "slack.judgments.hint":
    "チャンネルの投稿に答えるかどうかを判断した記録です。",
  "slack.judgments.visibleOnly":
    "非公開チャンネルの記録はそのチャンネルにいる人だけに表示され、数は自分が見られるチャンネルだけを数えたものです。",
  "slack.judgments.hintQuiet":
    "今は先に提案しません。呼ばれればそのまま答えます。",
  "slack.judgments.hintOn":
    "返信すると判断した投稿には会話ターンが返信します（ターンが返信しないと決めることもあります）。",
  "slack.judgments.knobs":
    "判断が多すぎる・少なすぎるときは、「先に提案する」の設定かエージェントへの指示で調整します。判断のコストはこのエージェントの月間予算から出ます。",
  "slack.judgments.forbidden":
    "最近の記録を見られるのは、ワークスペースオーナーとこのエージェントの管理者だけです。",
  "slack.judgments.loading": "最近の記録を読み込んでいます",
  "slack.judgments.empty": "表示できる記録はありません",
  "slack.judgments.emptyHint":
    "「先に提案する」をオンにし、聞く範囲を「すべての投稿」にすると記録ができます。",
  "slack.judgments.byChannel": "チャンネル別の判断",
  "slack.judgments.count": "判断数",
  "slack.judgments.deferred": "見送り",
  "slack.judgments.unlistenedDropped": "聞き取り停止で破棄（累計）",
  "slack.judgments.unjudgedDropped": "判断なしで破棄（累計）",
  "slack.judgments.speakRate": "返信の割合",
  "slack.judgments.speakOf": "{percent}%({speak}件)",
  "slack.judgments.reasons": "理由コード",
  "slack.judgments.reasonCount": "{reason} {count}",
  "slack.judgments.proposals": "直近{days}日間の作業の提案 {count}件",
  "slack.judgments.proposalResultCount": "{result} {count}件",
  "slack.judgments.recent": "最近の判断",
  "slack.judgments.when": "判断日時",
  "slack.judgments.reasonFilter": "理由で絞り込む",
  "slack.judgments.reasonAll": "すべての理由",
  "slack.judgments.recentNone": "選んだ条件の判断は最近の一覧にありません",
  "slack.judgments.answerFilter": "結果で絞り込む",
  "slack.judgments.answerAll": "すべての結果",
  "slack.judgments.answer": "結果",
  "slack.judgments.answerNone": "なし",
  "slack.judgments.answeredWithLater": "後のメッセージでまとめて返信",
  "slack.judgments.answer.replied": "返信すると決定",
  "slack.judgments.answer.no_reply": "返信しないと決定",
  "slack.judgments.answer.no_decision": "決まらず終了",
  "slack.judgments.answer.budget_refused": "予算で拒否",
  "slack.judgments.answer.source_deleted": "元の投稿が削除された",
  "slack.judgments.answer.channel_stopped": "チャンネル停止",
  "slack.judgments.answer.not_started": "開始できず",
  "slack.judgments.message": "Slackのメッセージ",
  "slack.judgments.speak": "返信する",
  "slack.judgments.quiet": "聞くだけ",
  "slack.judgments.open": "Slackで表示",
  "slack.judgments.openOf": "{channel}のメッセージをSlackで表示",
  "slack.judgments.noSettings":
    "現在の設定がないため、判断に使うエージェント指示はありません。",
  "slack.judgments.noSnapshot":
    "現在の設定は指示を残す前に作られたため、判断は固定の基準だけを使います。設定を変更して保存するとリポジトリの指示が反映されます。",
  "slack.judgments.noRepository":
    "判断にはエージェントへの指示を使います。リポジトリを接続すると、リポジトリの AGENTS.md も併せて使います。",
  "slack.judgments.instructions": "M1の指示: 設定 {settings}、commit {commit}",
  "slack.judgments.instructionsAbsent":
    "M1の指示: 設定 {settings}、commit {commit}には指示ファイルがないため、固定の基準だけを使います。",
  "slack.judgments.instructionsNewer":
    "リポジトリにより新しい指示があります。設定を変更して保存すると反映されます。",
  "slack.judgments.headRefused":
    "GitHub がリポジトリの読み取り要求を拒否したため、より新しい指示があるか分かりません。再試行しても解決しません。GitHub App の権限、リポジトリの状態、GitHub の IP allow list などを確認してください。",
  "slack.judgments.headApiBase":
    "GitHub がリポジトリを見つけられなかったため、より新しい指示があるか分かりません。このインストールの GitHub API アドレスと、GitHub App のリポジトリへのアクセス権限を確認してください。",
  "slack.judgments.reason.not_for_agent": "エージェント宛てではない",
  "slack.judgments.reason.addressed_to_other_agent":
    "ほかのエージェントを呼んだ投稿",
  "slack.judgments.reason.human_conversation": "人どうしの会話",
  "slack.judgments.reason.already_handled": "対応済み",
  "slack.judgments.reason.out_of_scope": "担当外",
  "slack.judgments.reason.needs_agent": "エージェントが必要",
  "slack.judgments.reason.unclear": "はっきりしない",
  "slack.judgments.reason.invalid_target": "答える投稿がない",
  "slack.judgments.reason.budget_refused": "予算で拒否",
  "slack.judgments.reason.concurrency_limited": "順番待ちのため見送り",
  "slack.judgments.reason.rate_limited": "以前の版の1時間の上限超え",
  "slack.judgments.reason.input_too_large": "入力が大きすぎる",
  "slack.judgments.reason.no_active_settings": "現在の設定なし",
  "slack.judgments.reason.model_unavailable": "モデルを使えない",
  "slack.judgments.reason.timed_out": "時間切れ",
  "slack.judgments.reason.unreachable": "モデルに届かない",
  "slack.judgments.reason.provider_error": "モデル提供元のエラー",
  "slack.judgments.reason.malformed": "回答を読めない",
  "slack.advanced": "詳細",
  "slack.homeUnset": "未設定",
  "slack.channelId": "チャンネル ID: {id}",
  "slack.privateChannel": "非公開チャンネル",
  "slack.archivedChannel": "#{name}(アーカイブ済み)",
  "slack.archivedPrivateChannel": "非公開チャンネル(アーカイブ済み)",
  "slack.channelsLoading": "チャンネルを読み込み中",
  "slack.botId": "ボット ID",
  "slack.public": "公開",
  "slack.private": "非公開",
  "slack.off": "オフ",
  "slack.on": "オン",
  "slack.inUseOf": "{channel} で使用",
  "slack.bots": "許可したボット",
  "slack.botsHint":
    "選んだボットがこのエージェントを直接 @メンションすると答えます。",
  "slack.botsNone": "なし",
  "slack.botsCount": "{count} 件",
  "slack.botsEdit": "変更",
  "slack.botsTitle": "許可するボットを選択",
  "slack.botsDialogHint":
    "この Slack ワークスペースのボットだけを選べます。この Werft のほかのエージェントのボットは選べません。ボットが始めたターンは、人が送ったターンの後に実行枠を受け取ります。ボットが始めた会話では個人の接続を使いません。",
  "slack.botsEmpty": "選べるボットがありません。",
  "slack.botsSave": "保存",
  "slack.botsSaved": "許可したボットを保存しました。",
  "slack.botGone": "Slack から削除済み",
  "slack.botUnverified": "未確認",
  "slack.botsUnverifiedHint":
    "Slack ワークスペースが大きいため、「未確認」のボットは今は確認できませんでした。保存されており、そのまま動作します。",
  "slack.botsTruncated":
    "ワークスペースが大きく、Slack の一覧を最後まで読めませんでした。上にないボットは Slack ユーザー ID で追加してください。追加するとすぐに保存されます。",
  "slack.botAddById": "Slack ユーザー ID で追加",
  "slack.botAdd": "追加",
  "slack.botAdded": "ボットを追加しました。",
  "slack.botIdInvalid":
    "U または W で始まる Slack ユーザー ID を入力してください。",
  "slack.search": "チャンネルを検索",
  "slack.privateInvite": "/invite が必要",
  "slack.joinFailed": "参加失敗",
  "slack.joinFailedWhy":
    "アーカイブされたチャンネルか、ワークスペースのポリシーがボットの参加を止めました。",
  "slack.joinFailedRetry":
    "アーカイブを解除するかポリシーを変えてから、このチャンネルの使用をオフにしてオンに戻すと、もう一度参加します。",
  "slack.configError": "チャンネル設定の確認が必要",
  "slack.configErrorWhy":
    "Slack がアプリのトークンまたは権限を拒否したため、ボットがチャンネルにいるか分かりません。",
  "slack.configErrorRetry":
    "Slack アプリを再インストールすると、もう一度確認して参加します。",
  "slack.slackErrorCode": "(Slack エラー: {code})",
  "slack.pendingApproval": "承認待ち",
  "slack.pendingApprovalHint":
    "エージェントの管理者が承認するまで、このチャンネルのメッセージには返信しません。",
  "slack.approve": "承認",
  "slack.approveChannel": "チャンネルを承認: {channel}",
  "slack.approved": "チャンネルを承認しました。",
  "slack.approveManagersOnly":
    "承認や却下はこのエージェントの管理者だけができます。エージェント管理者に依頼してください。",
  "slack.inactive": "無効",
  "slack.channelMenu": "{channel} のメニュー",
  "slack.channelSettings": "チャンネルの設定",
  "slack.channelSettingsOf": "{channel} · チャンネルの設定",
  "slack.emergencyStop.action": "緊急停止",
  "slack.emergencyStop.lift": "緊急停止を解除",
  "slack.emergencyStop.badge": "緊急停止中",
  "slack.emergencyStop.by": "{who} が {at} に停止しました。理由: {reason}",
  "slack.emergencyStop.byUnknown": "{at} に停止しました。理由: {reason}",
  "slack.emergencyStop.title": "このチャンネルを緊急停止: {channel}",
  "slack.emergencyStop.description":
    "このチャンネルでエージェントが行っている作業をすぐに止め、チャンネルでの使用をオフにします。進行中の作業は中断され、まだ送っていない投稿は取り消されます。チャンネルにはエージェント管理者かオーナーがエージェントを止めたことを知らせます。個別にオフにしていた接続は、停止を解除してもオフのままです。",
  "slack.emergencyStop.reason": "理由",
  "slack.emergencyStop.reasonHint": "監査ログに残ります。",
  "slack.emergencyStop.reasonRequired": "理由を入力してください。",
  "slack.emergencyStop.reasonTooLong":
    "理由は {max} 文字以内で入力してください。",
  "slack.emergencyStop.cancel": "キャンセル",
  "slack.emergencyStop.submit": "緊急停止",
  "slack.emergencyStop.submitting": "停止中",
  "slack.emergencyStop.done":
    "{channel}: セッション {sessions} 件と作業 {turns} 件を止め、未送信の投稿 {posts} 件を取り消しました。",
  "slack.emergencyStop.resumeTitle":
    "このチャンネルの緊急停止を解除: {channel}",
  "slack.emergencyStop.resumeDescription":
    "解除すると、このチャンネルでエージェントが再び応答します。止めたセッションは自動では続きません。セッションに書き込める人が再開します。",
  "slack.emergencyStop.resumeSubmit": "解除",
  "slack.emergencyStop.resumeSubmitting": "解除中",
  "slack.emergencyStop.resumed": "{channel} の緊急停止を解除しました。",
  "slack.gone": "削除済み",
  "slack.add": "接続",
  "slack.noChannels":
    "一致するチャンネルがありません。非公開チャンネルには、先に /invite でボットを招待してください。",
  "slack.partial":
    "一部のチャンネルが表示されないか、古い結果の可能性があります。",
  "slack.more": "もっと見る",
  "slack.reinstallTitle": "Slack アプリを再インストール",
  "slack.reinstallHint": "権限が変わったときに再インストールします。",
  "slack.installHint":
    "Slack の同意画面に移動して、このワークスペースにアプリをインストールします。",
  "slack.installed": "Slack にアプリをインストールしました。",
  "slack.copyInvite": "/invite コマンドをコピー",
  "slack.inviteCommand": "/invite コマンド",
  "slack.copied": "コピーしました",
  "slack.copy": "コピー",
  "slack.inviteTitle": "チャンネルに招待",
  "slack.inviteHint": "チャンネルに貼り付けると招待されます。",
  "slack.openInSlack": "Slack で開く",
  "slack.newTab": "(新しいタブで開きます)",
  "slack.copyFailed":
    "クリップボードにコピーできませんでした。選択されたコマンドを手動でコピーしてください。",
  "slack.copyInviteFailed":
    "クリップボードにコピーできませんでした。コマンドの行を選択して手動でコピーしてください。",
} as const;

export const ja: Record<MessageKey, string> = {
  ...slackJa,
  ...characterJa,
  ...commonJa,
  ...conversationRuntimesJa,
  ...shellJa,
  ...authJa,
  ...homeJa,
  ...stepsScreensJa,
  ...inboxJa,
  ...managingTeamChangeJa,
  ...membersJa,
  ...teamsJa,
  ...agentListJa,
  ...agentNewJa,
  ...agentSettingsJa,
  ...agentSettingsHistoryJa,
  ...agentDockerJa,
  ...agentIsolationJa,
  ...agentPackagesJa,
  ...settingsTransferJa,
  ...agentOverviewJa,
  ...agentSpokeFirstJa,
  ...agentAdminsJa,
  ...agentBudgetJa,
  ...agentBudgetsJa,
  ...permissionsJa,
  ...agentUsageJa,
  ...modelsJa,
  ...monitoringJa,
  ...settingsJa,
  ...secretsJa,
  ...sessionsJa,
  ...sessionCarryJa,
  ...sessionListJa,
  ...flowJa,
  ...linkedJa,
  ...personalMcpJa,
  ...mcpToolChangesJa,
  ...toolPermissionsJa,
  ...loginMethodsJa,
  ...loginDirectoryJa,
  ...loginProvidersJa,
  ...loginSessionsJa,
  ...dmJa,
  ...dmTalkJa,
  ...assistantJa,
  ...rosterJa,
  ...executionLimitsJa,
  ...settingRowsJa,
  ...budgetZeroJa,
  ...slackApprovalsJa,
  ...auditExportJa,
  ...auditLogJa,
  ...auditViewJa,
  ...packageSecurityJa,
  ...outputsJa,
  ...partsJa,
  ...ownAccountJa,
  ...sessionTaskJa,
  ...agentEmergencyStopJa,
  ...sessionEmergencyStopJa,
  ...hiddenConversationsJa,
  ...runtimePackagesJa,
  ...allowRulesJa,
  ...apiKeysJa,
  ...workspaceJa,
  ...workspaceGeneralJa,
  ...workspaceMcpJa,
  ...workspaceSlackSystemJa,
  ...networkAccessJa,
  ...skillLibraryJa,
  ...skillRepositoriesJa,
  ...skillRepositoryJa,
  ...skillRepositorySkillsJa,
  ...skillReviewJa,
  ...agentSkillsJa,
  ...agentSlackJa,
  ...sharedChannelsJa,
  ...skillRepositoryWaitJa,
  ...githubJa,
  ...githubDeliveriesJa,
  ...githubReceiveJa,
  ...githubUserLinkJa,
  ...googleDriveJa,
  ...agentGitHubJa,
  ...agentInstructionsJa,
  ...accessLogJa,
  ...agentAccessJa,
  ...agentMenuJa,
  ...agentConversationsJa,
  ...agentFollowUpsJa,
  ...watchedWaitsJa,
  ...agentProposalsJa,
  ...agentRoutinesJa,
  ...routineCardsJa,
  ...agentMemoryJa,
  ...memoryAccessJa,
  ...menuJa,
  ...usageJa,
  ...usingAgentsJa,
  ...achievementsJa,
  ...achievementRulesJa,
  ...preferencesJa,
  ...errorsJa,
  ...formsJa,
};
