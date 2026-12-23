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
  "session.record.routineStarted": "시작함",
  "session.record.reminder": "리마인드",
  "session.record.sent": "보냄",
  "session.record.watch": "지켜보기",
  "session.record.watching": "지켜보는 중",
  "session.record.paused": "멈춤",
  "session.record.nextCheck": "다음 확인 {time}",
  "session.record.toolsSkipped.sharedChannel":
    "다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.requester":
    "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.unconfirmed":
    "Slack에서 채널의 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.earlierRequester":
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 연결된 도구를 잠시 쓸 수 없어요. 잠시 뒤 다시 부르거나 새 작업으로 시작하세요",
  "session.record.toolsSkipped.agentTurn":
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해, 에이전트가 스스로 이어 간 이번 일에서는 연결된 도구를 쓰지 않았어요. 구성원이 글을 쓰면 이어서 할 수 있어요",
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
  "session.record.routineStarted": "Started",
  "session.record.reminder": "Reminder",
  "session.record.sent": "Sent",
  "session.record.watch": "Watch",
  "session.record.watching": "Watching",
  "session.record.paused": "Paused",
  "session.record.nextCheck": "Next check {time}",
  "session.record.toolsSkipped.sharedChannel":
    "The channel is shared with another organization or has a pending invitation to one, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.requester":
    "A guest or someone from another organization took part in the request, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.unconfirmed":
    "Slack could not confirm whether the channel is shared or who made the request, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.earlierRequester":
    "A guest or someone who could not be confirmed took part in this work, so connected tools cannot be used for now. Ask again later, or start this as new work",
  "session.record.toolsSkipped.agentTurn":
    "A guest or someone who could not be confirmed took part in this work, so the agent did not use connected tools while carrying on by itself. It can go on once a member writes here",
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
  "session.record.routineStarted": "開始",
  "session.record.reminder": "リマインド",
  "session.record.sent": "送信済み",
  "session.record.watch": "見守り",
  "session.record.watching": "見守り中",
  "session.record.paused": "停止",
  "session.record.nextCheck": "次の確認 {time}",
  "session.record.toolsSkipped.sharedChannel":
    "他の組織と共有中、または招待中のチャンネルのため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.requester":
    "ゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.unconfirmed":
    "Slackでチャンネルの共有状況または依頼した人を確認できなかったため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.earlierRequester":
    "この作業にゲストまたは確認できない人が参加したため、接続されたツールを一時的に使えません。しばらくしてからもう一度呼び出すか、新しい作業として始めてください",
  "session.record.toolsSkipped.agentTurn":
    "この作業にゲストまたは確認できない人が参加したため、エージェントが自分で続けた今回の作業では、接続されたツールを使いませんでした。メンバーが書き込むと続けられます",
};
