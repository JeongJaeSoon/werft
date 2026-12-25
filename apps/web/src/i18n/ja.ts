import { flowJa, formsJa, sessionsJa } from "@werft-ai/react";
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
import { agentListJa } from "./agent-list.ts";
import { agentMemoryJa } from "./agent-memory.ts";
import { agentNewJa } from "./agent-new.ts";
import { agentOverviewJa } from "./agent-overview.ts";
import { agentPackagesJa } from "./agent-packages.ts";
import { agentProposalsJa } from "./agent-proposals.ts";
import { agentReleasesJa } from "./agent-releases.ts";
import { agentRoutinesJa } from "./agent-routines.ts";
import { agentSettingsJa } from "./agent-settings.ts";
import { agentSkillsJa } from "./agent-skills.ts";
import { agentUsageJa } from "./agent-usage.ts";
import { apiKeysJa } from "./api-keys.ts";
import { auditLogJa } from "./audit-log.ts";
import { auditViewJa } from "./audit-view.ts";
import { authJa } from "./auth.ts";
import { budgetZeroJa } from "./budget-zero.ts";
import { commonJa } from "./common.ts";
import { conversationRuntimesJa } from "./conversation-runtimes.ts";
import { dmJa } from "./dm.ts";
import { errorsJa } from "./errors.ts";
import { executionLimitsJa } from "./execution-limits.ts";
import { githubJa } from "./github.ts";
import { githubDeliveriesJa } from "./github-deliveries.ts";
import { githubUserLinkJa } from "./github-user-link.ts";
import { homeJa } from "./home.ts";
import { homeTimelineJa } from "./home-timeline.ts";
import { inboxJa } from "./inbox.ts";
import type { MessageKey } from "./ko.ts";
import { linkedJa } from "./linked.ts";
import { loginMethodsJa } from "./login-methods.ts";
import { loginProvidersJa } from "./login-providers.ts";
import { loginSessionsJa } from "./login-sessions.ts";
import { membersJa } from "./members.ts";
import { memoryAccessJa } from "./memory-access.ts";
import { modelsJa } from "./models.ts";
import { networkAccessJa } from "./network-access.ts";
import { outputsJa } from "./outputs.ts";
import { permissionsJa } from "./permissions.ts";
import { preferencesJa } from "./preferences.ts";
import { rosterJa } from "./roster.ts";
import { runtimePackagesJa } from "./runtime-packages.ts";
import { sessionCleanupsJa } from "./session-cleanups.ts";
import { sessionListJa } from "./session-list.ts";
import { sessionTaskJa } from "./session-task.ts";
import { settingsJa } from "./settings.ts";
import { shellJa } from "./shell.ts";
import { skillLibraryJa } from "./skill-library.ts";
import { skillRepositoriesJa } from "./skill-repositories.ts";
import { skillRepositoryJa } from "./skill-repository.ts";
import { skillRepositorySkillsJa } from "./skill-repository-skills.ts";
import { skillRepositoryWaitJa } from "./skill-repository-wait.ts";
import { skillReviewJa } from "./skill-review.ts";
import { teamsJa } from "./teams.ts";
import { usageJa } from "./usage.ts";
import { usingAgentsJa } from "./using-agents.ts";
import { watchedWaitsJa } from "./watched-waits.ts";
import { workspaceJa } from "./workspace.ts";
import { workspaceGeneralJa } from "./workspace-general.ts";
import { workspaceMcpJa } from "./workspace-mcp.ts";

export const slackJa = {
  "slack.error.config":
    "ワークスペースの Slack アプリ作成設定が必要です。管理者に設定を依頼してください。",
  "slack.error.refused":
    "Slack がリクエストを拒否しました(コード: {code})。コードを管理者に伝えてください。",
  "slack.error.noAnswer":
    "Slack から応答がなく、インストールを完了できませんでした。Slack タブからインストールをやり直してください。",
  "slack.error.unknown":
    "リクエストを処理できませんでした。再試行しても変わらない可能性があります(コード: {code})。コードを管理者に伝えてください。",
  "slack.error.consoleOrigin":
    "コンソールの公開アドレス(CONSOLE_ORIGIN)が未設定のため、Slack アプリを作成できません。管理者に設定を依頼してください。",
  "slack.error.eventsUrl":
    "Slack がイベントを送る https アドレスが分かりません。運用者に CONSOLE_ORIGIN の設定を依頼するか、イベントをコンソールと別に受ける場合はワークスペースの管理者が 設定 > 連携・ツール > アプリ連携 > Slack のイベントの入口アドレスを入力してください。",
  "slack.error.creating":
    "アプリの作成結果を確認中です。管理者に Slack 上のアプリを確認してもらい、更新してください。",
  "slack.error.notInstalled":
    "チャンネルの接続前に Slack アプリをインストールしてください。",
  "slack.error.denied":
    "Slack のインストールが拒否されました。Slack タブから再インストールできます。",
  "slack.error.expired":
    "インストールリンクは期限切れか使用済みです。Slack タブから再インストールしてください。",
  "slack.error.gone":
    "Slack にこのアプリはもうありません。危険な操作でアプリを削除してからもう一度インストールすると、新しいアプリが作成されます。",
  "slack.error.rejected":
    "Slack アプリまたはワークスペースが一致しません。Slack タブからやり直してください。",
  "slack.error.cursor":
    "チャンネル一覧が更新されました。更新して最初から検索してください。",
  "slack.error.botUnknown":
    "この Slack ワークスペースの有効なボットではありません。削除・無効化されたボットか、人のアカウントです。",
  "slack.error.botOwn": "このエージェント自身のボットは選べません。",
  "slack.error.botWerftAgent":
    "この Werft にあるほかのエージェントのボットです。エージェント同士は Slack で呼び出せません。",
  "slack.error.botOtherTeam":
    "ほかの Slack ワークスペースのボットです。Slack Connect で入ってきたボットは選べません。",
  "agent.tabs.slack": "Slack",
  "agents.flow.channels": "チャンネル接続",
  "slack.app": "Slack アプリ",
  "slack.installLeft.eventsUrl":
    "アプリはインストール済みですが、イベントを受け取る https アドレスがないため Slack イベントを登録できませんでした。ワークスペースの Slack 設定にイベントアドレスを保存してから、Slack タブで再確認を押してください。",
  "slack.installLeft.finalize":
    "アプリはインストール済みですが、イベント登録とチャンネル参加を終えられませんでした。Slack タブでイベントアドレスを再確認し、チャンネルの状態を確認してください。",
  "slack.installLeft.configError":
    "アプリはインストール済みですが、Slack がアプリのトークンまたは権限を拒否したため、チャンネルを確認できませんでした。Slack タブのチャンネル一覧で理由を確認してください。",
  "slack.installLeft.joinFailed":
    "アプリはインストール済みですが、ボットがチャンネルに参加できませんでした。Slack タブのチャンネル一覧で理由を確認してください。",
  "slack.joinHintAuto":
    "公開チャンネルは応答をオンにするとボットが自動で参加します。非公開チャンネルには /invite でボットを招待してください。",
  "slack.appId": "アプリ ID",
  "slack.state.none": "作成前",
  "slack.state.pending": "インストール待ち",
  "slack.state.connected": "接続済み",
  "slack.state.reinstall": "再インストールが必要",
  "slack.channelsLocked.title": "Request URL の確認前はチャンネルを選べません",
  "slack.channelsLocked.bodyRecheck":
    "Slack がこのアプリの Request URL を確認するまで、招待・メンション・DM・チャンネルのイベントは届きません。「再確認」は今の URL を Slack にもう一度送るだけで、URL が変わらなければ Slack は再び確認しないことがあります。確認待ちが続く場合は、アプリ設定の Event Subscriptions で Verify(または Retry)を押してください。確認されるとこの案内は自動で消えます。",
  "slack.channelsLocked.body":
    "Slack がこのアプリの Request URL を確認するまで、招待・メンション・DM・チャンネルのイベントは届きません。アプリ設定の Event Subscriptions で Verify(または Retry)を押してください。確認されるとこの案内は自動で消えます。",
  "slack.channelsLocked.open": "Event Subscriptions を開く",
  "slack.eventsUrl.title": "イベントの Request URL",
  "slack.eventsUrl.hint":
    "Slack が招待・メンション・DM を送る先です。再確認するとアプリ設定に今の URL をもう一度送ります。Slack が確認要求を送ると自動で応答します。",
  "slack.eventsUrl.verified": "Slack が確認済み",
  "slack.eventsUrl.pending": "Slack の確認待ち",
  "slack.eventsUrl.failed": "登録に失敗",
  "slack.eventsUrl.unsent": "まだ送っていません",
  "slack.eventsUrl.recheck": "再確認",
  "slack.eventsUrl.done": "Slack が Request URL を確認しました。",
  "slack.eventsUrl.reinstall":
    "manifest を Slack にもう一度送りました。アプリに新しい権限が加わり、アプリを再インストールすると適用されます。",
  "slack.eventsUrl.sent":
    "Request URL を Slack にもう一度送りました。URL が変わらなければ Slack は再び確認しないことがあります。確認待ちが続く場合は、アプリ設定の Event Subscriptions で Retry を押してください。",
  "slack.reauthorize.needed": "Slack の再承認が必要",
  "slack.reauthorize.body":
    "このアプリに新しい権限（{scopes}）が加わりましたが、今のインストールはまだ承認していません。再承認するまでは、この権限が必要な機能だけが止まり、ほかはそのまま動きます。再承認を押すと、アプリの設定を Slack に送ってから Slack の承認画面に移ります。",
  "slack.reauthorize.action": "再承認",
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
    "現在の設定（{release}）では Slack のセッションを開始できません。その設定のリポジトリがカタログから外れているかワークスペースの上限が許可していない、またはエージェントの GitHub 設定を読み取れないためです。Slack のメンションと DM は拒否され、スレッドに案内だけが残ります。接続はできます。GitHub 設定を確認し、「詳細設定」で保存し直すと、新しい設定が作成されます。",
  "slack.issuerChanged.title": "別の Slack ユーザーが作成したアプリです",
  "slack.issuerChanged.body":
    "アプリを作成した Slack ユーザー（{previous}）と、現在の App Configuration Token のユーザー（{user}）が異なります。このトークンではアプリのインストールや変更ができない場合があります。インストールに失敗したら、{previous} のトークンを登録し直すか、{user} をアプリのコラボレーターに追加してください。Slack でアプリを削除済みの場合は、危険な操作でアプリを削除して、もう一度インストールしてください。",
  "slack.releaseUnavailable.title": "Slack からはセッションを開始できません",
  "slack.releaseUnavailable.body":
    "現在の設定（{release}）のモデル接続が無効になったか、そのモデルが接続のモデル一覧から外れました。Slack のメンションと DM は拒否され、スレッドに案内だけが残ります。「詳細設定」で使える接続とモデルを選んで保存すると、新しい設定が作成されます。",
  "slack.noActiveRelease.title": "現在の設定がありません",
  "slack.noActiveRelease.body":
    "最初の設定を使い始めるまで、Slack のメンションと DM は拒否され、スレッドに案内だけが残ります。「詳細設定」で接続とモデルを選んで保存すると、最初の設定が作成されます。",
  "slack.state.error": "エラー",
  "slack.createInstall": "Slack アプリを作成してインストール",
  "slack.configToken.unset":
    "ワークスペースに App Configuration Token が登録されていないため、アプリを作成できません。",
  "slack.configToken.needs_reentry":
    "ワークスペースに保存されたトークンを使用できないため、アプリを作成できません。",
  "slack.configToken.settings": "アプリ連携 > Slack でトークンを登録",
  "slack.configToken.askAdmin": "管理者にトークンの登録を依頼してください。",
  "slack.install": "Slack アプリをインストール",
  "slack.reinstall": "再インストール",
  "slack.working": "準備中…",
  "slack.refresh": "更新",
  "slack.delete": "アプリを削除",
  "slack.deleteTitle": "Slack アプリを削除",
  "slack.deleteWarning":
    "Slack からアプリを削除し、保存した認証情報も削除します。元に戻せません。もう一度接続すると新しいアプリが作られます。",
  "slack.deleted": "Slack アプリを削除しました。",
  "slack.deletedStillCleaning":
    "Slack アプリを削除しました。Slack がまだ応答しないため、Slack に残ったアプリは Werft が引き続き削除します。",
  "slack.deletedCleanupFailed":
    "Werft では Slack アプリを削除しましたが、Slack 側の後片付けに失敗しました。Slack のアプリ管理画面（api.slack.com/apps）でアプリを削除してください。",
  "slack.deletedTokenUnreadable":
    "Werft では Slack アプリを削除しましたが、ボットトークンをこのサーバーで開けなかった（キーが異なるか、保存された値が壊れている）ため、Slack で失効させていません。アプリの設定画面（api.slack.com/apps の OAuth & Permissions）でご自身で失効させ、アプリがまだ残っていれば削除してください。",
  "slack.revoke": "接続を解除",
  "slack.revokeTitle": "Slack の接続を解除",
  "slack.revokeWarning":
    "このエージェントの Slack ID とチャンネル接続を解除します。以後のイベントは受信しません。Slack アプリは残り、再インストールできます。",
  "slack.revoked": "Slack の接続を解除しました。",
  "slack.activateFirst":
    "Slack アプリの作成前にエージェントを有効にしてください。",
  "slack.channels": "チャンネル",
  "slack.sectionNav": "Slack セクション",
  "slack.manage": "管理",
  "slack.saved": "チャンネルの使用設定を保存しました。",
  "slack.homeSaved": "ホームチャンネルを設定しました。",
  "slack.channelConnected": "チャンネルを接続しました。",
  "slack.home": "ホームチャンネル",
  "slack.setHome": "ホームに設定",
  "slack.homeStep": "ホームチャンネルの設定",
  "slack.pickHome": "ホームチャンネルを選ぶ",
  "slack.homeStepHint":
    "まず、エージェントが紹介やお知らせを投稿するホームチャンネルを選んでください。選んだチャンネルはすぐに使用中になります。非公開チャンネルはチャンネルで /invite を使ってボットを招待してください。",
  "slack.channelHome": "{channel} をホームに設定",
  "slack.channelConnect": "{channel} に接続",
  "slack.connectedChannels": "接続済みチャンネル",
  "slack.channelsAudience":
    "このチャンネルの全員が返信を読めます。担当チーム外の人も含まれます。",
  "slack.noConnectedChannels": "接続済みチャンネルはありません",
  "slack.addChannelHint":
    "「チャンネルを追加」から、このエージェントが応答するチャンネルを選んでください。",
  "slack.addChannel": "チャンネルを追加",
  "slack.cardHint":
    "このエージェントが Slack で使うアプリ、アドレス、チャンネルです。",
  "slack.tokenHint":
    "このエージェントの Slack アプリを作るときに使うワークスペースの {token} です。登録と差し替えはアプリ連携 > Slack で行います。",
  "slack.tokenManage": "アプリ連携 > Slack で管理",
  "slack.addressesHint":
    "このエージェントのアプリが使うイベントリクエスト URL です。コンソールがアプリを作るときに自動で設定し、Slack がこのアドレスを確認するとチャンネルの投稿を受け取れます。",
  "slack.appsHint":
    "このコンソールがこのエージェントのために作った Slack アプリです。インストールと再インストールはここで、接続解除と削除は危険な操作で行います。",
  "slack.appsEmpty": "このエージェントの Slack アプリはまだありません。",
  "slack.appName": "{name} アプリ",
  "slack.appMenu": "Slack アプリのメニュー",
  "slack.basicHint": "このエージェントが Slack で応答するボットを決めます。",
  "slack.proactive": "先に提案する",
  "slack.proactive.sentence.mixed":
    "このエージェントは {proposing} では先に提案し、{calling} では呼ばれたときだけ答えます。",
  "slack.proactive.sentence.allProposing":
    "このエージェントは、つないだすべてのチャンネルで先に提案します。",
  "slack.proactive.sentence.allCalling":
    "今は、すべてのチャンネルで呼ばれたときだけ答えます。",
  "slack.proactive.sentence.noChannels":
    "チャンネルをつなぐと、そのチャンネルで先に提案します。",
  "slack.proactive.sentence.waiting":
    "最初のチャンネルに入ると 1 日だけ聞いていて、そのあと自動で先に提案します。",
  "slack.proactive.sentence.listening":
    "今は聞いているだけです。{time} から自動で先に提案します。",
  "slack.proactive.sentence.off":
    "このエージェントは、どのチャンネルでも先に提案しません。呼ばれればそのまま答えます。",
  "slack.proactive.unavailable":
    "この環境には会話の実行環境がないため、「先に提案する」はオンにできません。",
  "slack.proactive.more": "{names} ほか {count} 件",
  "slack.proactive.offNote":
    "オフにすると、すべてのチャンネルが「呼ばれたときだけ答える」と同じになります。すでに始めた作業と待っている返事はそのまま続きます。",
  "slack.proactive.listCap": "呼ばれたときだけ答えるチャンネル {count}",
  "slack.proactive.addNote":
    "チャンネルは Slack の提案の投稿にあるボタンで追加します。",
  "slack.proactive.threadNote":
    "すでに会話しているスレッドでは、呼ばなくても続けて答えます。",
  "slack.proactive.revert": "元に戻す",
  "slack.proactive.revertOf": "{channel} を元に戻す",
  "slack.proactive.reverted": "そのチャンネルでまた先に提案します。",
  "slack.proactive.revertFailed": "元に戻せませんでした: {channel}。{reason}",
  "slack.proactive.shared": "他の組織と共有中、または招待中のチャンネル",
  "slack.proactive.changedSlackBy": "{name} さんが Slack で変更",
  "slack.proactive.changedSlack": "Slack で変更",
  "slack.proactive.changedWebBy": "{name} さんがウェブで変更",
  "slack.proactive.changedWeb": "ウェブで変更",
  "slack.proactive.savedOn": "「先に提案する」をオンにしました。",
  "slack.proactive.savedOff": "「先に提案する」をオフにしました。",
  "slack.proactive.confirmTitle": "「先に提案する」をオンにしますか？",
  "slack.proactive.confirmBody":
    "メンションに答える経路も新しいものに変わり、あとでオフにしても元には戻りません。",
  "slack.proactive.confirm": "オンにする",
  "slack.channelColumn": "チャンネル",
  "slack.useColumn": "使用",
  "slack.listenRefused": "保存されていません",
  "slack.reportColumn": "報告方式",
  "slack.report.notify_only": "通知のみ",
  "slack.report.progress": "進行メッセージ1件",
  "slack.report.per_step": "ステップごとに新しい投稿",
  "slack.report.default": "既定 (現在: {mode})",
  "slack.report.defaultPlain": "既定",
  "slack.reportOf": "{channel} の報告方式",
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
  "slack.agentAccount.paused": "停止中: ゲストか他の組織の人が参加しました",
  "slack.agentAccount.pausedAt":
    "{at} から停止中。ゲストと他の組織の人が全員いなくなると再びオンにできます",
  "slack.agentAccount.resume": "再びオンにする",
  "slack.agentAccount.resumeOf":
    "{channel} でエージェントのアカウントを再びオンにする",
  "slack.judgments": "判断の記録",
  "slack.judgments.hint":
    "直近{days}日間に、このエージェントがチャンネルの会話に加わるかを判断した記録です。メッセージの本文はリンクからSlackで読みます。",
  "slack.judgments.visibleOnly":
    "非公開チャンネルの記録はそのチャンネルにいる人だけに表示され、数は自分が見られるチャンネルだけを数えたものです。",
  "slack.judgments.hintQuiet": "今はSlackに投稿しません。",
  "slack.judgments.hintOn":
    "「呼ばれたら答える」がオンなので、加わると判断したメッセージには会話ターンが答えます(ターンが答えないと決めることもあります)。",
  "slack.judgments.knobs":
    "判断が多すぎる・少なすぎるときは、「先に提案する」の設定、リポジトリのエージェント指示(AGENTS.md)で調整します。判断のコストはこのエージェントの月間予算から出ます。",
  "slack.judgments.forbidden":
    "判断の記録は、ワークスペースの管理者とこのエージェントの管理者だけが見られます。",
  "slack.judgments.loading": "判断の記録を読み込んでいます",
  "slack.judgments.empty": "表示できる判断の記録はありません",
  "slack.judgments.emptyHint":
    "静かに聞くをオンにし、聞き取りが「すべてのメッセージ」のチャンネルにメッセージが届くと記録ができます。",
  "slack.judgments.byChannel": "チャンネル別の判断",
  "slack.judgments.count": "判断数",
  "slack.judgments.deferred": "見送り",
  "slack.judgments.unlistenedDropped": "聞き取り停止で破棄（累計）",
  "slack.judgments.unjudgedDropped": "判断なしで破棄（累計）",
  "slack.judgments.speakRate": "発言の割合",
  "slack.judgments.speakOf": "{percent}%({speak}件)",
  "slack.judgments.reasons": "理由コード",
  "slack.judgments.reasonCount": "{reason} {count}",
  "slack.judgments.proposals": "直近{days}日間の作業の提案 {count}件",
  "slack.judgments.proposalResultCount": "{result} {count}件",
  "slack.judgments.shadowSpeak": "1日経ったshadow判断: 発言したはず {count}件",
  "slack.judgments.shadowSpeakCalled":
    "うち後でそのスレッドで呼ばれた {count}件",
  "slack.judgments.shadowQuietCalled": "黙った投稿で後で呼ばれた {count}件",
  "slack.judgments.shadowSpeechHint": "返信スレッドは少なめに数えます",
  "slack.judgments.recent": "最近の判断",
  "slack.judgments.when": "判断日時",
  "slack.judgments.decision": "判断",
  "slack.judgments.reason": "理由",
  "slack.judgments.reasonFilter": "理由で絞り込む",
  "slack.judgments.reasonAll": "すべての理由",
  "slack.judgments.recentNone": "選んだ条件の判断は最近の一覧にありません",
  "slack.judgments.answerFilter": "結果で絞り込む",
  "slack.judgments.answerAll": "すべての結果",
  "slack.judgments.answer": "結果",
  "slack.judgments.answerNone": "なし",
  "slack.judgments.answer.replied": "返信すると決定",
  "slack.judgments.answer.no_reply": "返信しないと決定",
  "slack.judgments.answer.no_decision": "決まらず終了",
  "slack.judgments.answer.budget_refused": "予算で拒否",
  "slack.judgments.answer.source_deleted": "元の投稿が削除された",
  "slack.judgments.answer.channel_stopped": "チャンネル停止",
  "slack.judgments.answer.not_started": "開始できず",
  "slack.judgments.message": "Slackのメッセージ",
  "slack.judgments.speak": "発言する",
  "slack.judgments.quiet": "黙る",
  "slack.judgments.open": "Slackで表示",
  "slack.judgments.openOf": "{channel}のメッセージをSlackで表示",
  "slack.judgments.noRelease":
    "現在の設定がないため、判断に使うエージェント指示はありません。",
  "slack.judgments.noSnapshot":
    "現在の設定は指示を残す前に作られたため、判断は固定の基準だけを使います。設定を変更して保存するとリポジトリの指示が反映されます。",
  "slack.judgments.noRepository":
    "判断の指示はリポジトリのAGENTS.mdで決めます。リポジトリを接続すると使えます。",
  "slack.judgments.instructions": "M1の指示: 設定 {release}、commit {commit}",
  "slack.judgments.instructionsAbsent":
    "M1の指示: 設定 {release}、commit {commit}には指示ファイルがないため、固定の基準だけを使います。",
  "slack.judgments.instructionsNewer":
    "リポジトリにより新しい指示があります。設定を変更して保存すると反映されます。",
  "slack.judgments.headRefused":
    "GitHub がリポジトリの読み取り要求を拒否したため、より新しい指示があるか分かりません。再試行しても解決しません。GitHub App の権限、リポジトリの状態、GitHub の IP allow list などを確認してください。",
  "slack.judgments.headApiBase":
    "GitHub がリポジトリを見つけられなかったため、より新しい指示があるか分かりません。このインストールの GitHub API アドレスと、GitHub App のリポジトリへのアクセス権限を確認してください。",
  "slack.judgments.reason.not_for_agent": "エージェント宛てではない",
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
  "slack.judgments.reason.no_active_release": "現在の設定なし",
  "slack.judgments.reason.model_unavailable": "モデルを使えない",
  "slack.judgments.reason.timed_out": "時間切れ",
  "slack.judgments.reason.unreachable": "モデルに届かない",
  "slack.judgments.reason.provider_error": "モデル提供元のエラー",
  "slack.judgments.reason.malformed": "回答を読めない",
  "slack.basic": "基本",
  "slack.advanced": "詳細",
  "slack.homeChannel": "ホームチャンネル",
  "slack.homeUnset": "未選択",
  "slack.channelId": "チャンネル ID: {id}",
  "slack.archivedChannel": "#{name}(アーカイブ済み)",
  "slack.channelsLoading": "チャンネルを読み込み中",
  "slack.botId": "ボット ID",
  "slack.dm": "ダイレクトメッセージ",
  "slack.public": "公開",
  "slack.private": "非公開",
  "slack.off": "オフ",
  "slack.on": "オン",
  "slack.inUseOf": "{channel} で使用",
  "slack.bots": "応答するボット",
  "slack.botsHint":
    "選んだボットがこのエージェントを直接 @メンションすると応答します。ボットが始めたターンは、人が送ったターンの後に実行枠を受け取ります。ボットが始めた会話では個人の接続を使いません。",
  "slack.botsNone": "なし",
  "slack.botsCount": "{count} 件",
  "slack.botsEdit": "変更",
  "slack.botsTitle": "応答するボットを選ぶ",
  "slack.botsDialogHint":
    "この Slack ワークスペースのボットだけを選べます。この Werft のほかのエージェントのボットは選べません。",
  "slack.botsEmpty": "選べるボットがありません。",
  "slack.botsSave": "保存",
  "slack.botsSaved": "応答するボットを保存しました。",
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
  "slack.left": "退出",
  "slack.inactive": "無効",
  "slack.emergencyStop.action": "緊急停止",
  "slack.emergencyStop.actionOf": "{channel} で緊急停止",
  "slack.emergencyStop.badge": "緊急停止中",
  "slack.emergencyStop.by": "{who} が {at} に停止しました。理由: {reason}",
  "slack.emergencyStop.byUnknown": "{at} に停止しました。理由: {reason}",
  "slack.emergencyStop.title": "{channel} で緊急停止",
  "slack.emergencyStop.description":
    "このチャンネルでエージェントが行っている作業をすぐに止め、チャンネルでの使用をオフにします。進行中の作業は中断され、まだ送っていない投稿は取り消されます。チャンネルには管理者がエージェントを止めたことを知らせます。管理者がオフにしていた接続は、停止を解除してもオフのままです。",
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
  "slack.emergencyStop.resumeTitle": "{channel} を再びオンにする",
  "slack.emergencyStop.resumeDescription":
    "オンにすると、このチャンネルでエージェントが再び応答します。止めたセッションは自動では続きません。セッションに書き込める人が再開します。",
  "slack.emergencyStop.resumeSubmit": "オンにする",
  "slack.emergencyStop.resumeSubmitting": "オンにしています",
  "slack.emergencyStop.resumed": "{channel} を再びオンにしました。",
  "slack.gone": "削除済み",
  "slack.goneHint":
    "Slack でチャンネルが削除されたため、メッセージを受け取りも送りもしません。",
  "slack.leftHint":
    "ボットがチャンネルから退出したため、メッセージの受信も送信もしません。チャンネルに再度招待すると承認待ちに戻ります。",
  "slack.add": "接続",
  "slack.noChannels":
    "一致するチャンネルがありません。非公開チャンネルには、先に /invite でボットを招待してください。",
  "slack.partial":
    "一部のチャンネルが表示されないか、古い結果の可能性があります。",
  "slack.more": "もっと見る",
  "slack.reinstallTitle": "Slack アプリを再インストール",
  "slack.reinstallHint":
    "権限やイベント設定が変わったときに再インストールします。Slack の同意画面に移動します。",
  "slack.installHint":
    "Slack の同意画面に移動して、このワークスペースにアプリをインストールします。",
  "slack.installed": "Slack にアプリをインストールしました。",
  "slack.copyInvite": "/invite コマンドをコピー",
  "slack.inviteCommand": "/invite コマンド",
  "slack.copied": "コピーしました",
  "slack.copy": "コピー",
  "slack.inviteTitle": "チャンネルに招待",
  "slack.inviteHint":
    "Slack のチャンネルのメッセージ欄に貼り付けて送信すると、ボットがそのチャンネルに招待されます。",
  "slack.openInSlack": "Slack で開く",
  "slack.newTab": "(新しいタブで開きます)",
  "slack.copyFailed":
    "クリップボードにコピーできませんでした。選択されたコマンドを手動でコピーしてください。",
  "slack.copyInviteFailed":
    "クリップボードにコピーできませんでした。コマンドの行を選択して手動でコピーしてください。",
} as const;

export const ja: Record<MessageKey, string> = {
  ...slackJa,
  ...commonJa,
  ...conversationRuntimesJa,
  ...shellJa,
  ...authJa,
  ...homeJa,
  ...homeTimelineJa,
  ...inboxJa,
  ...membersJa,
  ...teamsJa,
  ...agentListJa,
  ...agentNewJa,
  ...agentSettingsJa,
  ...agentReleasesJa,
  ...agentDockerJa,
  ...agentPackagesJa,
  ...agentOverviewJa,
  ...agentAdminsJa,
  ...agentBudgetJa,
  ...agentBudgetsJa,
  ...permissionsJa,
  ...agentUsageJa,
  ...modelsJa,
  ...settingsJa,
  ...sessionsJa,
  ...sessionListJa,
  ...flowJa,
  ...linkedJa,
  ...loginMethodsJa,
  ...loginProvidersJa,
  ...loginSessionsJa,
  ...dmJa,
  ...rosterJa,
  ...executionLimitsJa,
  ...budgetZeroJa,
  ...auditLogJa,
  ...auditViewJa,
  ...outputsJa,
  ...sessionTaskJa,
  ...agentEmergencyStopJa,
  ...sessionCleanupsJa,
  ...runtimePackagesJa,
  ...apiKeysJa,
  ...workspaceJa,
  ...workspaceGeneralJa,
  ...workspaceMcpJa,
  ...networkAccessJa,
  ...skillLibraryJa,
  ...skillRepositoriesJa,
  ...skillRepositoryJa,
  ...skillRepositorySkillsJa,
  ...skillReviewJa,
  ...agentSkillsJa,
  ...skillRepositoryWaitJa,
  ...githubJa,
  ...githubDeliveriesJa,
  ...githubUserLinkJa,
  ...agentGitHubJa,
  ...agentInstructionsJa,
  ...agentAccessJa,
  ...agentConversationsJa,
  ...agentFollowUpsJa,
  ...watchedWaitsJa,
  ...agentProposalsJa,
  ...agentRoutinesJa,
  ...agentMemoryJa,
  ...memoryAccessJa,
  ...usageJa,
  ...usingAgentsJa,
  ...achievementsJa,
  ...achievementRulesJa,
  ...preferencesJa,
  ...errorsJa,
  ...formsJa,
};
