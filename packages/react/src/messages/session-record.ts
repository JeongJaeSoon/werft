/** The activity tab's record: what happened, newest day first. */
export const sessionRecordKo = {
  "session.record.title": "기록",
  "session.record.empty": "아직 기록이 없습니다.",
  "session.record.today": "오늘",
  "session.record.week": "이번 주",
  "session.record.started": "세션 시작",
  "session.record.message": "메시지",
  "session.record.replied": "답함",
  "session.record.failed": "실패",
  "session.record.session": "세션",
  "session.record.ended": "끝남",
  "session.record.routine": "루틴",
  "session.record.routineName": "“{name}”",
  "session.record.routineStarted": "시작함",
  "session.record.continued": "이어서 함",
  "session.record.watch": "지켜보는 중",
  "session.record.lateForSlack": "하루가 지나 Slack에 올리지 않았습니다.",
  "session.record.toolsSkipped.sharedChannel":
    "다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.requester":
    "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.unconfirmed":
    "Slack에서 채널의 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.earlierRequester":
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.agentTurn":
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해, 에이전트가 스스로 이어 간 턴에서는 워크스페이스에 연결된 도구를 쓰지 않았습니다. 멤버가 글을 쓰면 이어서 할 수 있습니다",
  "session.record.ownAccount.signInAgent":
    "{server}: 개인 계정에 다시 로그인해야 해서 에이전트 계정으로 했습니다",
  "session.record.ownAccount.signInWorkspace":
    "{server}: 개인 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했습니다",
  "session.record.ownAccount.none": "{server}: 에이전트 계정으로 했습니다",
  "session.record.ownAccount.workspace":
    "{server}: 워크스페이스 계정으로 했습니다",
  "session.record.ownAccount.signIn": "{server}에 다시 로그인해야 합니다",
  "session.record.ownAccount.open": "내 계정 열기",
  "session.record.mcpRefusal.reconnect.own":
    "{server} 연결이 풀려서 쓰지 못했습니다. 다시 연결한 뒤 한 번 더 부탁해 주세요",
  "session.record.mcpRefusal.reconnect.agent":
    "{server} 연결이 풀려서 쓰지 못했습니다. 에이전트 관리자에게 다시 연결해 달라고 해 주세요",
  "session.record.mcpRefusal.reconnect.workspace":
    "{server} 연결이 풀려서 쓰지 못했습니다. 워크스페이스 오너에게 다시 연결해 달라고 해 주세요",
  "session.record.mcpRefusal.forbidden.own":
    "{server}에서 이 계정으로는 할 수 없다고 했습니다. {server}에서 계정의 권한을 확인해 주세요",
  "session.record.mcpRefusal.forbidden.agent":
    "{server}에서 이 계정으로는 할 수 없다고 했습니다. 에이전트 관리자에게 계정의 권한을 확인해 달라고 해 주세요",
  "session.record.mcpRefusal.forbidden.workspace":
    "{server}에서 이 계정으로는 할 수 없다고 했습니다. 워크스페이스 오너에게 계정의 권한을 확인해 달라고 해 주세요",
  "session.record.mcpRefusal.not_connected":
    "{server} 계정이 연결되어 있지 않아 쓰지 못했습니다. 연결한 뒤 다시 부탁해 주세요",
  "session.record.mcpRefusal.no_account":
    "{server}에 연결된 계정이 없어 쓰지 못했습니다. 에이전트 관리자에게 연결해 달라고 해 주세요",
  "session.record.mcpRefusal.new_session":
    "{server}: 이 세션에서는 에이전트 계정을 쓸 수 없습니다. 새 세션을 직접 시작해 다시 부탁해 주세요",
  "session.record.mcpRefusal.new_key":
    "{server}: 이 API 키로는 에이전트 계정을 쓸 수 없습니다. 에이전트의 팀 사람이나 에이전트 관리자가 새 키를 만들고, 그 키로 새 세션을 시작해 주세요",
  "session.record.mcpRefusal.blocked":
    "{server}의 이 도구는 쓰지 못하게 설정되어 있습니다. 필요하면 에이전트 관리자에게 물어봐 주세요",
  "session.record.mcpRefusal.unavailable":
    "지금은 {server} 서버를 쓸 수 없습니다. 워크스페이스 오너에게 확인해 달라고 해 주세요",
  "session.record.mcpRefusal.unnamed":
    "이 일에는 연결이 필요합니다. 에이전트 관리자에게 물어봐 주세요",
} as const;

export const sessionRecordEn: Record<keyof typeof sessionRecordKo, string> = {
  "session.record.title": "Log",
  "session.record.empty": "Nothing logged yet.",
  "session.record.today": "Today",
  "session.record.week": "This week",
  "session.record.started": "Session started",
  "session.record.message": "Message",
  "session.record.replied": "Replied",
  "session.record.failed": "Failed",
  "session.record.session": "Session",
  "session.record.ended": "Ended",
  "session.record.routine": "Routine",
  "session.record.routineName": "“{name}”",
  "session.record.routineStarted": "Started",
  "session.record.continued": "Went on",
  "session.record.watch": "Watching",
  "session.record.lateForSlack": "Not posted to Slack, as a day had passed.",
  "session.record.toolsSkipped.sharedChannel":
    "The channel is shared with another organization or has a pending invitation to one, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.requester":
    "A guest or someone from another organization took part in the request, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.unconfirmed":
    "Slack could not confirm whether the channel is shared or who made the request, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.earlierRequester":
    "A guest or someone who could not be confirmed took part in this work, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.agentTurn":
    "A guest or someone who could not be confirmed took part in this work, so tools connected to the workspace were not used in the turn the agent carried on by itself. It can go on once a member writes",
  "session.record.ownAccount.signInAgent":
    "{server}: your own account needs signing in to again, so this was done on the agent's account",
  "session.record.ownAccount.signInWorkspace":
    "{server}: your own account needs signing in to again, so this was done on the workspace's account",
  "session.record.ownAccount.none": "{server}: done on the agent's account",
  "session.record.ownAccount.workspace":
    "{server}: done on the workspace's account",
  "session.record.ownAccount.signIn": "You need to sign in again to {server}",
  "session.record.ownAccount.open": "Open my account",
  "session.record.mcpRefusal.reconnect.own":
    "{server} couldn't be used because its connection has ended. Connect it again, then ask again",
  "session.record.mcpRefusal.reconnect.agent":
    "{server} couldn't be used because its connection has ended. Ask an agent manager to connect it again",
  "session.record.mcpRefusal.reconnect.workspace":
    "{server} couldn't be used because its connection has ended. Ask a workspace owner to connect it again",
  "session.record.mcpRefusal.forbidden.own":
    "{server} said this account can't do that. Check the account's permissions in {server}",
  "session.record.mcpRefusal.forbidden.agent":
    "{server} said this account can't do that. Ask an agent manager to check the account's permissions",
  "session.record.mcpRefusal.forbidden.workspace":
    "{server} said this account can't do that. Ask a workspace owner to check the account's permissions",
  "session.record.mcpRefusal.not_connected":
    "{server} couldn't be used because your account isn't connected. Connect it, then ask again",
  "session.record.mcpRefusal.no_account":
    "{server} couldn't be used because no account is connected to it. Ask an agent manager to connect one",
  "session.record.mcpRefusal.new_session":
    "{server}: The agent's account can't be used in this session. Start a new session yourself and ask again there",
  "session.record.mcpRefusal.new_key":
    "{server}: The agent's account can't be used with this API key. Have someone on the agent's team or an agent manager make a new key, and start a new session with it",
  "session.record.mcpRefusal.blocked":
    "This {server} tool is set not to be used. If you need it, ask an agent manager",
  "session.record.mcpRefusal.unavailable":
    "{server} can't be used right now. Ask a workspace owner to check it",
  "session.record.mcpRefusal.unnamed":
    "This needs a connection. Ask an agent manager about it",
};

export const sessionRecordJa: Record<keyof typeof sessionRecordKo, string> = {
  "session.record.title": "記録",
  "session.record.empty": "まだ記録はありません。",
  "session.record.today": "今日",
  "session.record.week": "今週",
  "session.record.started": "セッション開始",
  "session.record.message": "メッセージ",
  "session.record.replied": "返信",
  "session.record.failed": "失敗",
  "session.record.session": "セッション",
  "session.record.ended": "終了",
  "session.record.routine": "ルーティン",
  "session.record.routineName": "「{name}」",
  "session.record.routineStarted": "開始",
  "session.record.continued": "続けて作業",
  "session.record.watch": "見守り中",
  "session.record.lateForSlack":
    "1日が過ぎたため、Slack には投稿していません。",
  "session.record.toolsSkipped.sharedChannel":
    "他の組織と共有中、または招待中のチャンネルのため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.requester":
    "ゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.unconfirmed":
    "Slackでチャンネルの共有状況または依頼した人を確認できなかったため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.earlierRequester":
    "この作業にゲストまたは確認できない人が加わったため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.agentTurn":
    "この作業にゲストまたは確認できない人が加わったため、エージェントが自分で続けたターンでは、ワークスペースに接続されたツールは使いませんでした。メンバーが書き込むと続けられます",
  "session.record.ownAccount.signInAgent":
    "{server}: 個人のアカウントに再ログインが必要なため、エージェントのアカウントで行いました",
  "session.record.ownAccount.signInWorkspace":
    "{server}: 個人のアカウントに再ログインが必要なため、ワークスペースのアカウントで行いました",
  "session.record.ownAccount.none":
    "{server}: エージェントのアカウントで行いました",
  "session.record.ownAccount.workspace":
    "{server}: ワークスペースのアカウントで行いました",
  "session.record.ownAccount.signIn": "{server}に再ログインが必要です",
  "session.record.ownAccount.open": "アカウントを開く",
  "session.record.mcpRefusal.reconnect.own":
    "{server}の連携が切れているため、使えませんでした。連携し直してから、もう一度依頼してください",
  "session.record.mcpRefusal.reconnect.agent":
    "{server}の接続が切れているため、使えませんでした。エージェント管理者に再接続を依頼してください",
  "session.record.mcpRefusal.reconnect.workspace":
    "{server}の接続が切れているため、使えませんでした。ワークスペースオーナーに再接続を依頼してください",
  "session.record.mcpRefusal.forbidden.own":
    "{server}から、このアカウントではできないと返答がありました。{server}でアカウントの権限を確認してください",
  "session.record.mcpRefusal.forbidden.agent":
    "{server}から、このアカウントではできないと返答がありました。エージェント管理者に、アカウントの権限を確認するよう依頼してください",
  "session.record.mcpRefusal.forbidden.workspace":
    "{server}から、このアカウントではできないと返答がありました。ワークスペースオーナーに、アカウントの権限を確認するよう依頼してください",
  "session.record.mcpRefusal.not_connected":
    "{server}のアカウントが連携されていないため、使えませんでした。連携してから、もう一度依頼してください",
  "session.record.mcpRefusal.no_account":
    "{server}に接続されたアカウントがないため、使えませんでした。エージェント管理者に接続を依頼してください",
  "session.record.mcpRefusal.new_session":
    "{server}: このセッションではエージェントのアカウントを使えません。ご自身で新しいセッションを開始して、もう一度依頼してください",
  "session.record.mcpRefusal.new_key":
    "{server}: このAPIキーではエージェントのアカウントを使えません。エージェントのチームの人かエージェント管理者が新しいキーを作り、そのキーで新しいセッションを開始してください",
  "session.record.mcpRefusal.blocked":
    "{server}のこのツールは、使わないように設定されています。必要な場合は、エージェント管理者に相談してください",
  "session.record.mcpRefusal.unavailable":
    "今は{server}を使えません。ワークスペースオーナーに確認を依頼してください",
  "session.record.mcpRefusal.unnamed":
    "この作業には接続が必要です。エージェント管理者に相談してください",
};
