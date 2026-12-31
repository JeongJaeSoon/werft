/**
 * Sessions > Hidden conversations: the sessions hidden because nobody used
 * them for long, and the ones that are next.
 */
export const unusedSessionsKo = {
  "unusedSessions.cause.unused": "오래 쓰지 않음",
  "unusedSessions.cause.person_deleted": "사람이 삭제함",
  "unusedSessions.cause.slack_removed": "Slack 앱이 삭제됨",
  "unusedSessions.cause.recorded": "복원 뒤 다시 삭제함",
  "unusedSessions.cause.unknown": "저절로 정리됨",
  "unusedSessions.auto": "자동 정리",
  "unusedSessions.until": "되살릴 수 있는 기한",
  "unusedSessions.untilDay": "{at}까지",
  "unusedSessions.thenDeleted": "그 뒤 삭제",
  "unusedSessions.anytime": "기한 없음",
  "unusedSessions.anytimeLine": "언제든 되살릴 수 있음",
  "unusedSessions.over": "기한이 지남",
  "unusedSessions.purging": "삭제하는 중",
  "unusedSessions.untitled": "제목을 볼 수 없는 세션",
  "unusedSessions.restoreTitle": "세션을 되살릴까요?",
  "unusedSessions.restoreWhat":
    "숨기기 전 상태로 돌아가고, 쓰지 않은 기간은 오늘부터 다시 셉니다.",
  "unusedSessions.restored": "세션을 되살렸습니다.",
  "unusedSessions.restoreStale":
    "이 세션은 이제 되살릴 수 없습니다. 목록을 다시 읽었습니다.",
  "unusedSessions.soon": "곧 숨겨질 세션",
  "unusedSessions.soonHint":
    "오래 쓰지 않은 세션입니다. 그 전에 다시 말하면 숨기지 않습니다. 숨긴 뒤 7일 동안 되살릴 수 있고, 그 뒤 삭제합니다.",
  "unusedSessions.session": "세션",
  "unusedSessions.lastUsed": "마지막 사용",
  "unusedSessions.hideDay": "숨기는 날",
  "unusedSessions.hideDayPending": "Slack 알림을 확인한 뒤 정함",
  "unusedSessions.told": "Slack 알림",
  "unusedSessions.told.pending": "보내는 중",
  "unusedSessions.told.sent": "보냄",
  "unusedSessions.told.no_thread": "스레드 없음",
  "unusedSessions.told.failed": "보내지 못함",
} as const;

export const unusedSessionsEn: Record<keyof typeof unusedSessionsKo, string> = {
  "unusedSessions.cause.unused": "Unused for long",
  "unusedSessions.cause.person_deleted": "Deleted by a person",
  "unusedSessions.cause.slack_removed": "Slack app removed",
  "unusedSessions.cause.recorded": "Deleted again after a restore",
  "unusedSessions.cause.unknown": "Cleaned up",
  "unusedSessions.auto": "Cleanup",
  "unusedSessions.until": "Restorable until",
  "unusedSessions.untilDay": "{at}",
  "unusedSessions.thenDeleted": "then deleted",
  "unusedSessions.anytime": "No limit",
  "unusedSessions.anytimeLine": "Restorable at any time",
  "unusedSessions.over": "Its time is over",
  "unusedSessions.purging": "Deleting",
  "unusedSessions.untitled": "Session whose title you can't see",
  "unusedSessions.restoreTitle": "Restore this session?",
  "unusedSessions.restoreWhat":
    "It goes back to how it was, and its unused time starts over.",
  "unusedSessions.restored": "Session restored.",
  "unusedSessions.restoreStale":
    "This session can no longer be restored. The list was read again.",
  "unusedSessions.soon": "Hidden soon",
  "unusedSessions.soonHint":
    "Unused for long. Write in one before its day and it stays. Once hidden, it can be restored for 7 days, then it is deleted.",
  "unusedSessions.session": "Session",
  "unusedSessions.lastUsed": "Last used",
  "unusedSessions.hideDay": "Hidden on",
  "unusedSessions.hideDayPending": "Set once the Slack notice is confirmed",
  "unusedSessions.told": "Slack notice",
  "unusedSessions.told.pending": "Sending",
  "unusedSessions.told.sent": "Sent",
  "unusedSessions.told.no_thread": "No thread",
  "unusedSessions.told.failed": "Not sent",
};

export const unusedSessionsJa: Record<keyof typeof unusedSessionsKo, string> = {
  "unusedSessions.cause.unused": "長期間未使用",
  "unusedSessions.cause.person_deleted": "人が削除",
  "unusedSessions.cause.slack_removed": "Slack アプリの削除",
  "unusedSessions.cause.recorded": "復元後に再び削除",
  "unusedSessions.cause.unknown": "自動で整理",
  "unusedSessions.auto": "自動整理",
  "unusedSessions.until": "復元できる期限",
  "unusedSessions.untilDay": "{at} まで",
  "unusedSessions.thenDeleted": "その後削除",
  "unusedSessions.anytime": "期限なし",
  "unusedSessions.anytimeLine": "いつでも復元可能",
  "unusedSessions.over": "期限切れ",
  "unusedSessions.purging": "削除中",
  "unusedSessions.untitled": "タイトルを見られないセッション",
  "unusedSessions.restoreTitle": "このセッションを復元しますか？",
  "unusedSessions.restoreWhat":
    "非表示にする前の状態に戻り、未使用の期間を最初から数え直します。",
  "unusedSessions.restored": "セッションを復元しました。",
  "unusedSessions.restoreStale":
    "このセッションはもう復元できません。一覧を読み直しました。",
  "unusedSessions.soon": "まもなく非表示になるセッション",
  "unusedSessions.soonHint":
    "長く使われていないセッションです。それまでに話しかければ非表示になりません。非表示にしてから 7 日間は復元でき、その後削除します。",
  "unusedSessions.session": "セッション",
  "unusedSessions.lastUsed": "最後の使用",
  "unusedSessions.hideDay": "非表示にする日",
  "unusedSessions.hideDayPending": "Slack 通知を確認してから決定",
  "unusedSessions.told": "Slack 通知",
  "unusedSessions.told.pending": "送信中",
  "unusedSessions.told.sent": "送信済み",
  "unusedSessions.told.no_thread": "スレッドなし",
  "unusedSessions.told.failed": "送信できず",
};
