export const agentOverviewKo = {
  "agent.tabs.label": "에이전트 상세",
  "agent.tabs.overview": "개요",
  "agent.tabs.settings": "설정",
  "agent.tabs.permissions": "권한",
  "agent.tabs.connect": "연결",
  "agent.tabs.toHistory": "변경 이력으로",
  "agent.delete": "에이전트 삭제",
  "agent.deleteHint":
    "새 세션을 더 받지 않고, Slack 연결과 에이전트 API 키도 함께 끊깁니다. 지난 세션은 그대로 볼 수 있습니다.",
  "agent.deleteTitle": "다음 에이전트를 삭제할까요? {name}",
  "agent.deleteConsequence":
    "도는 작업이 멈추고 기존 세션에는 새로 일을 시킬 수 없습니다. 제목과 공유는 바꿀 수 있습니다. 되돌릴 수 없습니다. 같은 식별자는 새 에이전트에 다시 쓸 수 있습니다.",
  "agent.deleteMemory":
    "이 에이전트의 기억도 바로 완전히 삭제됩니다. 볼 수 없는 기억이 있으면 그것도 삭제됩니다.",
  "agent.deleteMemoryCount":
    "삭제되는 기억 가운데 볼 수 있는 것: 파일 {count}개",
  "agent.deleteOrStop": "다시 쓸 수도 있으면 삭제하지 말고 멈춰 두세요.",
  "agent.deleteSlackApp": "Slack 앱도 삭제",
  "agent.deleteSlackAppHint":
    "Slack에서 이 에이전트의 앱이 삭제되고, Slack에서 온 세션의 기록도 14영업일 안에 삭제됩니다. 되돌릴 수 없습니다. 콘솔에서 시작한 지난 세션은 남습니다.",
  "agent.deleteOnlyAppDeleted":
    "Slack 앱은 삭제했지만 에이전트는 삭제하지 못했습니다. {reason}",
  "session.agentDeleted": "삭제된 에이전트라 이어 갈 수 없습니다.",
  "agent.panel.none": "없음",
  "agent.overview.notActive":
    "아직 게시하지 않았습니다. 저장한 설정을 시험해 본 뒤 게시하면 담당 팀의 새 세션이 이 에이전트를 씁니다.",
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
  "agent.newSession.share.workspace": "담당 팀이 보기",
  "agent.newSession.share.privateHint":
    "나만 봅니다. 내가 연결한 MCP 서버는 내 계정으로 부릅니다. 나중에 팀과 이어가려면 새 팀 세션을 엽니다.",
  "agent.newSession.share.teamHint":
    "이 에이전트의 담당 팀과 관리자가 봅니다. 말을 보탠 사람이 모두 담당 팀이나 관리자이면 MCP 서버를 에이전트 계정으로 부릅니다.",
  "agent.newSession.share.workspaceHint":
    "워크스페이스 모두가 봅니다. MCP 서버는 워크스페이스 연결로 부릅니다.",
  "agent.newSession.share.kept": "다음 새 세션도 이렇게 시작합니다.",
  "agent.newSession.cancel": "취소",
  "agent.newSession.submit": "세션 시작",
  "agent.newSession.submitting": "시작하는 중…",
  "agent.newSession.blocked.archived":
    "보관된 에이전트라 세션을 시작할 수 없습니다.",
  "agent.newSession.blocked.paused":
    "일시 정지된 에이전트라 세션을 시작할 수 없습니다.",
  "agent.newSession.blocked.noSettings":
    "게시하기 전에는 세션을 시작할 수 없습니다. 시험해 본 뒤 게시하면 시작할 수 있습니다.",
  "agent.glance.label": "에이전트 현황",
  "agent.lastChanged": "마지막 변경 {at}",
  "agent.glance.cost": "30일 비용",
  "agent.glance.costNote": "세션 {count}개와 대화",
  "agent.glance.costOf": "세션과 대화",
  "agent.glance.waiting": "답변 대기",
  "agent.glance.running": "진행 중",
  "agent.glance.costWithheld":
    "워크스페이스 어드민과 에이전트 관리자만 볼 수 있음",
  "agent.glance.costPartial": "일부 미집계",
  "agent.people.title": "사람",
  "agent.people.team": "{team} ({count}명)",
  "agent.people.more": "외 {count}명",
  "agent.connections.title": "연결",
  "agent.connections.none": "연결 안 됨",
  "agent.connections.inUse": "사용 중",
  "agent.connections.off": "꺼짐",
  "agent.connections.channels": "채널 {count}",
  "agent.connections.repositories": "저장소 {count}",
  "agent.ready.title": "켜기까지",
  "agent.ready.todo": "할 일 있음",
  "agent.ready.stepDone": "(완료)",
  "agent.ready.stepTodo": "(할 일)",
  "agent.ready.settings": "저장한 설정",
  "agent.ready.settingsDone": "저장한 설정이 {count}개 있습니다.",
  "agent.ready.settingsTodo":
    "설정 탭에서 모델 연결과 모델을 골라 저장하면 첫 설정이 만들어집니다.",
  "agent.ready.activate": "설정 쓰기",
  "agent.ready.notRunnable":
    "에이전트가 {status} 상태라 새 세션이 이 에이전트를 쓰지 않습니다.",
  "agent.sessions.title": "최근 세션",
  "agent.sessions.empty":
    "이 에이전트로 만든 세션 중 볼 수 있는 세션이 없습니다.",
  "agent.sessions.when": "시각",
  "agent.sessions.all": "이 에이전트의 세션 모두",
  "agent.newSession.blocked.connection":
    "지금 설정의 모델 연결이 꺼졌거나 그 모델이 연결에서 빠져 세션을 시작할 수 없습니다. 쓸 수 있는 연결과 모델로 바꿔 저장하세요.",
};

export const agentOverviewEn: Record<keyof typeof agentOverviewKo, string> = {
  "agent.tabs.label": "Agent details",
  "agent.tabs.overview": "Overview",
  "agent.tabs.settings": "Settings",
  "agent.tabs.permissions": "Access",
  "agent.tabs.connect": "Connections",
  "agent.tabs.toHistory": "Go to Change history",
  "agent.delete": "Delete agent",
  "agent.deleteHint":
    "It takes no new sessions, and its Slack connection and agent API keys are cut too. Past sessions stay readable.",
  "agent.deleteTitle": "Delete agent {name}?",
  "agent.deleteConsequence":
    "Running work stops and existing sessions take no new work. Their title and sharing can still be changed. This cannot be undone. A new agent can use the same identifier.",
  "agent.deleteMemory":
    "Its memory is deleted completely and at once too, with any memory you cannot see.",
  "agent.deleteMemoryCount": "Files of it you can see: {count}",
  "agent.deleteOrStop":
    "If you may use it again, stop it instead of deleting it.",
  "agent.deleteSlackApp": "Delete its Slack app too",
  "agent.deleteSlackAppHint":
    "The agent's app is deleted in Slack, and the records of sessions that came from Slack are deleted within 14 business days. This cannot be undone. Past sessions started in the console stay.",
  "agent.deleteOnlyAppDeleted":
    "The Slack app was deleted, but the agent was not. {reason}",
  "session.agentDeleted":
    "The agent was deleted, so this session cannot go on.",
  "agent.panel.none": "None",
  "agent.overview.notActive":
    "Not published yet. Test your saved settings, then publish them, and the responsible team's new sessions will use this agent.",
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
  "agent.newSession.share.workspace": "Responsible team",
  "agent.newSession.share.privateHint":
    "Only you can see it. MCP servers you connected are called with your own account. To carry on with your team later, open a new team session.",
  "agent.newSession.share.teamHint":
    "This agent's responsible team and admins can see it. MCP servers are called with the agent's account while everyone who had a say is on that team or an admin.",
  "agent.newSession.share.workspaceHint":
    "Everyone in the workspace can see it. MCP servers are called with the workspace connection.",
  "agent.newSession.share.kept": "New sessions start this way next time.",
  "agent.newSession.cancel": "Cancel",
  "agent.newSession.submit": "Start session",
  "agent.newSession.submitting": "Starting…",
  "agent.newSession.blocked.archived":
    "This agent is archived, so no session can start.",
  "agent.newSession.blocked.paused":
    "This agent is paused, so no session can start.",
  "agent.newSession.blocked.noSettings":
    "No session can start before the agent is published. Test it, then publish it to start one.",
  "agent.glance.label": "Agent at a glance",
  "agent.lastChanged": "Last changed {at}",
  "agent.glance.cost": "30-day cost",
  "agent.glance.costNote": "Conversations and sessions ({count})",
  "agent.glance.costOf": "Conversations and sessions",
  "agent.glance.waiting": "Waiting for an answer",
  "agent.glance.running": "In progress",
  "agent.glance.costWithheld":
    "Only workspace admins and the agent's admins can see this",
  "agent.glance.costPartial": "Partial",
  "agent.people.title": "People",
  "agent.people.team": "{team} ({count} people)",
  "agent.people.more": "+{count}",
  "agent.connections.title": "Connections",
  "agent.connections.none": "Not connected",
  "agent.connections.inUse": "In use",
  "agent.connections.off": "Off",
  "agent.connections.channels": "Channels: {count}",
  "agent.connections.repositories": "Repositories: {count}",
  "agent.ready.title": "Before it runs",
  "agent.ready.todo": "Steps left",
  "agent.ready.stepDone": "(done)",
  "agent.ready.stepTodo": "(to do)",
  "agent.ready.settings": "Saved settings",
  "agent.ready.settingsDone": "Saved settings: {count}.",
  "agent.ready.settingsTodo":
    "On the Settings tab, pick a model connection and model and save to make the first settings.",
  "agent.ready.activate": "Use the settings",
  "agent.ready.notRunnable":
    "The agent is {status}, so new sessions do not use it.",
  "agent.sessions.title": "Recent sessions",
  "agent.sessions.empty": "No sessions from this agent are available to you.",
  "agent.sessions.when": "When",
  "agent.sessions.all": "All sessions of this agent",
  "agent.newSession.blocked.connection":
    "The current settings' model connection was disabled or its model left the connection, so no session can start. Save a usable connection and model.",
};

export const agentOverviewJa: Record<keyof typeof agentOverviewKo, string> = {
  "agent.tabs.label": "エージェント詳細",
  "agent.tabs.overview": "概要",
  "agent.tabs.settings": "設定",
  "agent.tabs.permissions": "権限",
  "agent.tabs.connect": "接続",
  "agent.tabs.toHistory": "「変更履歴」へ移動",
  "agent.overview.notActive":
    "まだ公開していません。保存した設定をテストしてから公開すると、担当チームの新しいセッションでこのエージェントが使われます。",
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
  "agent.newSession.share.workspace": "担当チーム",
  "agent.newSession.share.privateHint":
    "自分だけが見られます。自分で接続した MCP サーバーは自分のアカウントで呼び出します。後でチームと続けるには、新しいチームのセッションを開きます。",
  "agent.newSession.share.teamHint":
    "このエージェントの担当チームと管理者が見られます。発言した人が全員担当チームの人か管理者なら、MCP サーバーをエージェントのアカウントで呼び出します。",
  "agent.newSession.share.workspaceHint":
    "ワークスペースの全員が見られます。MCP サーバーはワークスペースの接続で呼び出します。",
  "agent.newSession.share.kept": "次の新しいセッションもこの設定で始まります。",
  "agent.newSession.cancel": "キャンセル",
  "agent.newSession.submit": "セッションを開始",
  "agent.newSession.submitting": "開始しています…",
  "agent.newSession.blocked.archived":
    "アーカイブ済みのエージェントのため、セッションを開始できません。",
  "agent.newSession.blocked.paused":
    "一時停止中のエージェントのため、セッションを開始できません。",
  "agent.newSession.blocked.noSettings":
    "公開する前はセッションを開始できません。テストしてから公開すると開始できます。",
  "agent.glance.label": "エージェントの状況",
  "agent.lastChanged": "最終変更 {at}",
  "agent.glance.cost": "30日間の費用",
  "agent.glance.costNote": "セッション {count}件と会話",
  "agent.glance.costOf": "セッションと会話",
  "agent.glance.waiting": "回答待ち",
  "agent.glance.running": "進行中",
  "agent.glance.costWithheld":
    "ワークスペース管理者とエージェント管理者のみ表示できます",
  "agent.glance.costPartial": "一部未集計",
  "agent.people.title": "人",
  "agent.people.team": "{team} ({count}人)",
  "agent.people.more": "ほか{count}人",
  "agent.connections.title": "接続",
  "agent.connections.none": "未接続",
  "agent.connections.inUse": "使用中",
  "agent.connections.off": "オフ",
  "agent.connections.channels": "チャンネル {count}",
  "agent.connections.repositories": "リポジトリ {count}",
  "agent.ready.title": "有効にするまで",
  "agent.ready.todo": "残りの手順あり",
  "agent.ready.stepDone": "(完了)",
  "agent.ready.stepTodo": "(未完了)",
  "agent.ready.settings": "保存した設定",
  "agent.ready.settingsDone": "保存した設定が{count}件あります。",
  "agent.ready.settingsTodo":
    "「設定」タブでモデル接続とモデルを選んで保存すると、最初の設定が作成されます。",
  "agent.ready.activate": "設定を使う",
  "agent.ready.notRunnable":
    "エージェントが「{status}」のため、新しいセッションはこのエージェントを使いません。",
  "agent.sessions.title": "最近のセッション",
  "agent.sessions.empty":
    "このエージェントで作られたセッションのうち、表示できるものはありません。",
  "agent.sessions.when": "日時",
  "agent.sessions.all": "このエージェントのセッションすべて",
  "agent.delete": "エージェントを削除",
  "agent.deleteHint":
    "新しいセッションを受け付けなくなり、Slack の接続とエージェントの API キーも切れます。過去のセッションはそのまま見られます。",
  "agent.deleteTitle": "エージェント「{name}」を削除しますか？",
  "agent.deleteConsequence":
    "実行中の作業は停止し、既存のセッションには新しい作業を依頼できません。タイトルと共有は変更できます。元に戻せません。同じ識別子は新しいエージェントで使えます。",
  "agent.deleteMemory":
    "このエージェントのメモリもすぐに完全に削除されます。自分に見えないメモリがあれば、それも削除されます。",
  "agent.deleteMemoryCount":
    "削除されるメモリのうち自分に見えるもの：ファイル {count} 件",
  "agent.deleteOrStop":
    "また使うかもしれない場合は、削除せずに停止しておいてください。",
  "agent.deleteSlackApp": "Slack アプリも削除",
  "agent.deleteSlackAppHint":
    "このエージェントのアプリが Slack から削除され、Slack から来たセッションの記録も 14 営業日以内に削除されます。元に戻せません。コンソールで始めた過去のセッションは残ります。",
  "agent.deleteOnlyAppDeleted":
    "Slack アプリは削除しましたが、エージェントは削除できませんでした。{reason}",
  "session.agentDeleted":
    "エージェントが削除されたため、このセッションは続けられません。",
  "agent.panel.none": "なし",
  "agent.newSession.blocked.connection":
    "現在の設定のモデル接続が無効になったか、そのモデルが接続から外れたため、セッションを開始できません。使える接続とモデルに変えて保存してください。",
};
