export const agentOverviewKo = {
  "agent.tabs.label": "에이전트 상세",
  "agent.tabs.overview": "개요",
  "agent.tabs.card": "상세 설정",
  "agent.tabs.release": "변경 이력",
  "agent.tabs.admins": "관리자",
  "agent.tabs.toRelease": "변경 이력 탭으로",
  "agent.back": "에이전트 목록",
  "agent.delete": "에이전트 삭제",
  "agent.deleteHint":
    "새 세션을 더 받지 않고, Slack 연결과 에이전트 API 키도 함께 끊깁니다. 지난 세션은 그대로 볼 수 있습니다.",
  "agent.deleteTitle": "다음 에이전트를 삭제할까요? {name}",
  "agent.deleteConsequence":
    "되돌릴 수 없습니다. 같은 식별자는 새 에이전트에 다시 쓸 수 있습니다.",
  "agent.panel.none": "없음",
  "agent.overview.notActive":
    "아직 게시하지 않았습니다. 저장한 설정을 시험해 본 뒤 게시하면 담당 팀의 새 세션이 이 에이전트를 씁니다.",
  "agent.overview.newerVersion":
    "지금 설정: 버전 {active}. 더 새로 저장한 버전 {latest}은(는) 쓰지 않는 중입니다.",
  "agent.overview.upToDate": "지금 설정: 버전 {active}",
  "agent.newSession": "이 에이전트로 새 세션",
  "agent.newSession.title": "새 세션 시작",
  "agent.newSession.description":
    "지금 설정으로 세션을 시작하고 세션 화면으로 이동합니다.",
  "agent.newSession.continue": "팀 세션으로 이어가기",
  "agent.newSession.continueNote":
    "새 세션을 지금 설정으로 엽니다. 지난 대화는 넘어가지 않으니 필요한 내용은 첫 메시지에 적습니다. 원래 세션은 나만 보기로 남습니다.",
  "agent.newSession.message": "첫 메시지",
  "agent.newSession.messageRequired": "메시지를 입력하세요.",
  "agent.newSession.messageTooLong":
    "메시지가 너무 깁니다. {max}KB(UTF-8) 이하로 줄이세요. 한글은 한 글자가 3바이트입니다.",
  "agent.newSession.share": "누가 보나",
  "agent.newSession.share.private": "나만 보기",
  "agent.newSession.share.workspace": "팀이 보기",
  "agent.newSession.share.privateHint":
    "나만 봅니다. 내 연결이 있으면 내 계정으로 읽습니다. 나중에 팀과 이어가려면 새 팀 세션을 엽니다. 다음 새 세션도 이렇게 시작합니다.",
  "agent.newSession.share.teamHint":
    "이 에이전트의 팀 사람이 봅니다. 에이전트 계정으로 합니다. 다음 새 세션도 이렇게 시작합니다.",
  "agent.newSession.share.workspaceHint":
    "워크스페이스 모두가 봅니다. 에이전트 계정으로 합니다. 다음 새 세션도 이렇게 시작합니다.",
  "agent.newSession.cancel": "취소",
  "agent.newSession.submit": "세션 시작",
  "agent.newSession.submitting": "시작하는 중…",
  "agent.newSession.blocked.archived":
    "보관된 에이전트라 세션을 시작할 수 없습니다.",
  "agent.newSession.blocked.paused":
    "일시 정지된 에이전트라 세션을 시작할 수 없습니다.",
  "agent.newSession.blocked.noRelease":
    "게시하기 전에는 세션을 시작할 수 없습니다. 시험해 본 뒤 게시하면 시작할 수 있습니다.",
  "agent.glance.label": "에이전트 현황",
  "agent.glance.cost": "최근 7일 비용",
  "agent.glance.waiting": "답변 대기",
  "agent.glance.waitingNote": "담당자가 답할 요청",
  "agent.glance.running": "작업 중",
  "agent.glance.runningNote": "지금 실행 중인 세션",
  "agent.glance.countsWithheld": "어드민만 볼 수 있음",
  "agent.glance.costWithheld": "어드민과 에이전트 관리자만 볼 수 있음",
  "agent.glance.costPartial": "일부 미집계",
  "agent.ready.title": "켜기까지",
  "agent.ready.on": "켜짐",
  "agent.ready.todo": "할 일 있음",
  "agent.ready.stepDone": "(완료)",
  "agent.ready.stepTodo": "(할 일)",
  "agent.ready.credentials": "자격 증명 연결",
  "agent.ready.credentialsNone": "이 카드는 자격 증명이 필요 없습니다.",
  "agent.ready.credentialsBound": "필요한 {count}개를 모두 연결했습니다.",
  "agent.ready.credentialsMissing": "연결이 필요합니다: {names}",
  "agent.ready.credentialsUnknown": "연결 상태를 불러오지 못했습니다.",
  "agent.ready.release": "저장한 설정",
  "agent.ready.releaseDone": "저장한 설정이 {count}개 있습니다.",
  "agent.ready.releaseTodo":
    "상세 설정 탭에서 모델 연결과 모델을 골라 저장하면 첫 설정이 만들어집니다.",
  "agent.ready.activate": "설정 쓰기",
  "agent.ready.notRunnable":
    "에이전트가 {status} 상태라 새 세션이 이 에이전트를 쓰지 않습니다.",
  "agent.sessions.title": "최근 세션",
  "agent.sessions.empty":
    "이 에이전트로 만든 세션 중 볼 수 있는 세션이 없습니다.",
  "agent.sessions.release": "설정",
  "agent.sessions.open": "세션 열기: {name}",
  "agent.sessions.all": "모든 세션",
  "agent.newSession.blocked.connection":
    "지금 설정의 모델 연결이 꺼졌거나 그 모델이 연결에서 빠져 세션을 시작할 수 없습니다. 쓸 수 있는 연결과 모델로 바꿔 저장하세요.",
};

export const agentOverviewEn: Record<keyof typeof agentOverviewKo, string> = {
  "agent.tabs.label": "Agent details",
  "agent.tabs.overview": "Overview",
  "agent.tabs.card": "Settings",
  "agent.tabs.release": "Change history",
  "agent.tabs.admins": "Admins",
  "agent.tabs.toRelease": "Go to the Change history tab",
  "agent.back": "Agents",
  "agent.delete": "Delete agent",
  "agent.deleteHint":
    "It takes no new sessions, and its Slack connection and agent API keys are cut too. Past sessions stay readable.",
  "agent.deleteTitle": "Delete agent {name}?",
  "agent.deleteConsequence":
    "This cannot be undone. A new agent can use the same identifier.",
  "agent.panel.none": "None",
  "agent.overview.notActive":
    "Not published yet. Test your saved settings, then publish them, and the responsible team's new sessions will use this agent.",
  "agent.overview.newerVersion":
    "Current settings: version {active}. Version {latest}, saved later, is not in use.",
  "agent.overview.upToDate": "Current settings: version {active}",
  "agent.newSession": "New session with this agent",
  "agent.newSession.title": "Start a new session",
  "agent.newSession.description":
    "Starts a session on the current settings and opens it.",
  "agent.newSession.continue": "Continue in a team session",
  "agent.newSession.continueNote":
    "Opens a new session on the current settings. The conversation so far does not carry over, so put what is needed in the first message. The original session stays only yours.",
  "agent.newSession.message": "First message",
  "agent.newSession.messageRequired": "Enter a message.",
  "agent.newSession.messageTooLong":
    "The message is too long. Keep it within {max} KB of UTF-8; letters outside ASCII take 2 to 4 bytes each.",
  "agent.newSession.share": "Who can see it",
  "agent.newSession.share.private": "Only me",
  "agent.newSession.share.workspace": "Team",
  "agent.newSession.share.privateHint":
    "Only you can see it. Your own connections are used when you have them. To carry on with your team later, open a new team session. New sessions start this way next time.",
  "agent.newSession.share.teamHint":
    "People on this agent's team can see it. The agent's account is used. New sessions start this way next time.",
  "agent.newSession.share.workspaceHint":
    "Everyone in the workspace can see it. The agent's account is used. New sessions start this way next time.",
  "agent.newSession.cancel": "Cancel",
  "agent.newSession.submit": "Start session",
  "agent.newSession.submitting": "Starting…",
  "agent.newSession.blocked.archived":
    "This agent is archived, so no session can start.",
  "agent.newSession.blocked.paused":
    "This agent is paused, so no session can start.",
  "agent.newSession.blocked.noRelease":
    "No session can start before the agent is published. Test it, then publish it to start one.",
  "agent.glance.label": "Agent at a glance",
  "agent.glance.cost": "Cost, last 7 days",
  "agent.glance.waiting": "Waiting for an answer",
  "agent.glance.waitingNote": "Requests for managers to answer",
  "agent.glance.running": "Working",
  "agent.glance.runningNote": "Sessions running now",
  "agent.glance.countsWithheld": "Only admins can see this",
  "agent.glance.costWithheld":
    "Only admins and the agent's admins can see this",
  "agent.glance.costPartial": "Partial",
  "agent.ready.title": "Before it runs",
  "agent.ready.on": "On",
  "agent.ready.todo": "Steps left",
  "agent.ready.stepDone": "(done)",
  "agent.ready.stepTodo": "(to do)",
  "agent.ready.credentials": "Connect credentials",
  "agent.ready.credentialsNone": "This card needs no credentials.",
  "agent.ready.credentialsBound": "All {count} it needs are connected.",
  "agent.ready.credentialsMissing": "Still to connect: {names}",
  "agent.ready.credentialsUnknown": "Could not load the connections.",
  "agent.ready.release": "Saved settings",
  "agent.ready.releaseDone": "Saved settings: {count}.",
  "agent.ready.releaseTodo":
    "On the Settings tab, pick a model connection and model and save to make the first settings.",
  "agent.ready.activate": "Use the settings",
  "agent.ready.notRunnable":
    "The agent is {status}, so new sessions do not use it.",
  "agent.sessions.title": "Recent sessions",
  "agent.sessions.empty": "No sessions from this agent are available to you.",
  "agent.sessions.release": "Settings",
  "agent.sessions.open": "Open session: {name}",
  "agent.sessions.all": "All sessions",
  "agent.newSession.blocked.connection":
    "The current settings' model connection was disabled or its model left the connection, so no session can start. Save a usable connection and model.",
};

export const agentOverviewJa: Record<keyof typeof agentOverviewKo, string> = {
  "agent.tabs.label": "エージェント詳細",
  "agent.tabs.overview": "概要",
  "agent.tabs.card": "詳細設定",
  "agent.tabs.release": "変更履歴",
  "agent.tabs.admins": "管理者",
  "agent.tabs.toRelease": "「変更履歴」タブへ移動",
  "agent.overview.notActive":
    "まだ公開していません。保存した設定をテストしてから公開すると、担当チームの新しいセッションでこのエージェントが使われます。",
  "agent.overview.newerVersion":
    "現在の設定: バージョン {active}。後から保存したバージョン {latest} は使われていません。",
  "agent.overview.upToDate": "現在の設定: バージョン {active}",
  "agent.newSession": "このエージェントで新しいセッション",
  "agent.newSession.title": "新しいセッションを開始",
  "agent.newSession.description":
    "現在の設定でセッションを開始し、セッション画面に移動します。",
  "agent.newSession.continue": "チームのセッションで続ける",
  "agent.newSession.continueNote":
    "現在の設定で新しいセッションを開きます。これまでの会話は引き継がれないため、必要な内容は最初のメッセージに書きます。元のセッションは自分だけのまま残ります。",
  "agent.newSession.message": "最初のメッセージ",
  "agent.newSession.messageRequired": "メッセージを入力してください。",
  "agent.newSession.messageTooLong":
    "メッセージが長すぎます。UTF-8 で {max}KB 以内にしてください。日本語は 1 文字 3 バイトです。",
  "agent.newSession.share": "表示できる人",
  "agent.newSession.share.private": "自分だけ",
  "agent.newSession.share.workspace": "チーム",
  "agent.newSession.share.privateHint":
    "自分だけが見られます。自分の接続があれば自分のアカウントを使います。後でチームと続けるには、新しいチームのセッションを開きます。次の新しいセッションもこの設定で始まります。",
  "agent.newSession.share.teamHint":
    "このエージェントのチームの人が見られます。エージェントのアカウントを使います。次の新しいセッションもこの設定で始まります。",
  "agent.newSession.share.workspaceHint":
    "ワークスペースの全員が見られます。エージェントのアカウントを使います。次の新しいセッションもこの設定で始まります。",
  "agent.newSession.cancel": "キャンセル",
  "agent.newSession.submit": "セッションを開始",
  "agent.newSession.submitting": "開始しています…",
  "agent.newSession.blocked.archived":
    "アーカイブ済みのエージェントのため、セッションを開始できません。",
  "agent.newSession.blocked.paused":
    "一時停止中のエージェントのため、セッションを開始できません。",
  "agent.newSession.blocked.noRelease":
    "公開する前はセッションを開始できません。テストしてから公開すると開始できます。",
  "agent.glance.label": "エージェントの状況",
  "agent.glance.cost": "直近7日のコスト",
  "agent.glance.waiting": "回答待ち",
  "agent.glance.waitingNote": "担当者が回答するリクエスト",
  "agent.glance.running": "作業中",
  "agent.glance.runningNote": "いま実行中のセッション",
  "agent.glance.countsWithheld": "アドミンのみ表示できます",
  "agent.glance.costWithheld": "アドミンとエージェント管理者のみ表示できます",
  "agent.glance.costPartial": "一部未集計",
  "agent.ready.title": "有効にするまで",
  "agent.ready.on": "有効",
  "agent.ready.todo": "残りの手順あり",
  "agent.ready.stepDone": "(完了)",
  "agent.ready.stepTodo": "(未完了)",
  "agent.ready.credentials": "認証情報の接続",
  "agent.ready.credentialsNone": "このカードに認証情報は必要ありません。",
  "agent.ready.credentialsBound": "必要な{count}件をすべて接続しました。",
  "agent.ready.credentialsMissing": "接続が必要です: {names}",
  "agent.ready.credentialsUnknown": "接続状態を読み込めませんでした。",
  "agent.ready.release": "保存した設定",
  "agent.ready.releaseDone": "保存した設定が{count}件あります。",
  "agent.ready.releaseTodo":
    "「詳細設定」タブでモデル接続とモデルを選んで保存すると、最初の設定が作成されます。",
  "agent.ready.activate": "設定を使う",
  "agent.ready.notRunnable":
    "エージェントが「{status}」のため、新しいセッションはこのエージェントを使いません。",
  "agent.sessions.title": "最近のセッション",
  "agent.sessions.empty":
    "このエージェントで作られたセッションのうち、表示できるものはありません。",
  "agent.sessions.release": "設定",
  "agent.sessions.open": "セッションを開く: {name}",
  "agent.sessions.all": "すべてのセッション",
  "agent.back": "エージェント一覧",
  "agent.delete": "エージェントを削除",
  "agent.deleteHint":
    "新しいセッションを受け付けなくなり、Slack の接続とエージェントの API キーも切れます。過去のセッションはそのまま見られます。",
  "agent.deleteTitle": "エージェント「{name}」を削除しますか？",
  "agent.deleteConsequence":
    "元に戻せません。同じ識別子は新しいエージェントで使えます。",
  "agent.panel.none": "なし",
  "agent.newSession.blocked.connection":
    "現在の設定のモデル接続が無効になったか、そのモデルが接続から外れたため、セッションを開始できません。使える接続とモデルに変えて保存してください。",
};
