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
};
