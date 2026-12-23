/** The activity tab's record: one line per thing that happened, by day. */
export const sessionRecordKo = {
  "session.record.title": "기록",
  "session.record.empty": "아직 기록이 없습니다.",
  "session.record.today": "오늘",
  "session.record.started": "세션 시작",
  "session.record.message": "메시지",
  "session.record.replied": "답함",
  "session.record.failed": "턴 실패",
  "session.record.session": "세션",
  "session.record.ended": "끝남",
  "session.record.approval": "승인",
  "session.record.question": "질문",
  "session.record.waiting": "기다리는 중",
  "session.record.waitedFor": "{minutes}분째",
  "session.record.toolsSkipped.sharedChannel":
    "다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.requester":
    "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.unconfirmed":
    "Slack에서 채널의 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스에 연결된 도구를 쓰지 않았습니다",
  "session.record.toolsSkipped.earlierRequester":
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 연결된 도구를 잠시 쓸 수 없어요. 잠시 뒤 다시 부르거나 새 작업으로 시작하세요",
} as const;

export const sessionRecordEn: Record<keyof typeof sessionRecordKo, string> = {
  "session.record.title": "Log",
  "session.record.empty": "Nothing logged yet.",
  "session.record.today": "Today",
  "session.record.started": "Session started",
  "session.record.message": "Message",
  "session.record.replied": "Replied",
  "session.record.failed": "Turn failed",
  "session.record.session": "Session",
  "session.record.ended": "Ended",
  "session.record.approval": "Approval",
  "session.record.question": "Question",
  "session.record.waiting": "Waiting",
  "session.record.waitedFor": "{minutes} min so far",
  "session.record.toolsSkipped.sharedChannel":
    "The channel is shared with another organization or has a pending invitation to one, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.requester":
    "A guest or someone from another organization took part in the request, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.unconfirmed":
    "Slack could not confirm whether the channel is shared or who made the request, so tools connected to the workspace were not used",
  "session.record.toolsSkipped.earlierRequester":
    "A guest or someone who could not be confirmed took part in this work, so connected tools cannot be used for now. Ask again later, or start this as new work",
};

export const sessionRecordJa: Record<keyof typeof sessionRecordKo, string> = {
  "session.record.title": "記録",
  "session.record.empty": "まだ記録はありません。",
  "session.record.today": "今日",
  "session.record.started": "セッション開始",
  "session.record.message": "メッセージ",
  "session.record.replied": "返信",
  "session.record.failed": "ターン失敗",
  "session.record.session": "セッション",
  "session.record.ended": "終了",
  "session.record.approval": "承認",
  "session.record.question": "質問",
  "session.record.waiting": "待機中",
  "session.record.waitedFor": "{minutes}分経過",
  "session.record.toolsSkipped.sharedChannel":
    "他の組織と共有中、または招待中のチャンネルのため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.requester":
    "ゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.unconfirmed":
    "Slackでチャンネルの共有状況または依頼した人を確認できなかったため、ワークスペースに接続されたツールは使いませんでした",
  "session.record.toolsSkipped.earlierRequester":
    "この作業にゲストまたは確認できない人が参加したため、接続されたツールを一時的に使えません。しばらくしてからもう一度呼び出すか、新しい作業として始めてください",
};
