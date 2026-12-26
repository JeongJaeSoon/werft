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
  "session.record.approval": "승인",
  "session.record.question": "질문",
  "session.record.waiting": "기다리는 중",
  "session.record.waitedFor": "{minutes}분째",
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
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해, 에이전트가 스스로 이어 간 턴에서는 워크스페이스에 연결된 도구를 쓰지 않았습니다. 구성원이 글을 쓰면 이어서 할 수 있습니다",
  "session.record.ownAccount.signInAgent":
    "{server}: 개인 계정에 다시 로그인해야 해서 에이전트 계정으로 했습니다",
  "session.record.ownAccount.signInWorkspace":
    "{server}: 개인 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했습니다",
  "session.record.ownAccount.none": "{server}: 에이전트 계정으로 했습니다",
  "session.record.ownAccount.workspace":
    "{server}: 워크스페이스 계정으로 했습니다",
  "session.record.ownAccount.signIn": "{server}에 다시 로그인해야 합니다",
  "session.record.ownAccount.open": "내 계정 열기",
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
  "session.record.approval": "Approval",
  "session.record.question": "Question",
  "session.record.waiting": "Waiting",
  "session.record.waitedFor": "{minutes} min so far",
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
  "session.record.approval": "承認",
  "session.record.question": "質問",
  "session.record.waiting": "待機中",
  "session.record.waitedFor": "{minutes}分経過",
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
};
