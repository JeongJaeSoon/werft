/**
 * Settings > Workspace > Unused session cleanup: the sessions the cleanup
 * told, hid and put off, and bringing a hidden one back.
 */
export const sessionCleanupsKo = {
  "sessionCleanups.nav": "안 쓰는 세션 정리",
  "sessionCleanups.title": "안 쓰는 세션 정리",
  "sessionCleanups.description":
    "오래 쓰지 않아 곧 지울 세션, 지운 세션, 정리를 미룬 세션입니다. 지운 세션은 완전히 지우기 전까지 되살릴 수 있습니다.",
  "sessionCleanups.tabs": "정리 목록",
  "sessionCleanups.tab.notified": "곧 지울 세션",
  "sessionCleanups.tab.deleted": "지운 세션",
  "sessionCleanups.tab.deferred": "미룬 세션",
  "sessionCleanups.tabCount": "{count}개",
  "sessionCleanups.purged": "완전히 지운 세션은 {count}개입니다.",
  "sessionCleanups.empty.notified": "곧 지울 세션이 없습니다.",
  "sessionCleanups.emptyHint.notified":
    "쓰지 않은 기간이 정리 기간에 가까워진 세션은 Slack 스레드와 이 목록으로 알리고 여기에 보입니다.",
  "sessionCleanups.empty.deleted": "지운 세션이 없습니다.",
  "sessionCleanups.emptyHint.deleted":
    "알린 뒤 7일 동안 쓰지 않은 세션을 지우면 여기에 보입니다. 지운 뒤 7일 동안 되살릴 수 있습니다.",
  "sessionCleanups.empty.deferred": "미룬 세션이 없습니다.",
  "sessionCleanups.emptyHint.deferred":
    "지운 세션에 결정할 일이 남아 있으면 완전히 지우지 않고 지우기 전 상태로 되돌려 여기에 보입니다.",
  "sessionCleanups.untitled": "제목을 볼 수 없는 세션(비공개 채널이나 DM)",
  "sessionCleanups.lastUsed": "마지막 사용 {at}",
  "sessionCleanups.deleteAfter": "{at}에 지웁니다",
  "sessionCleanups.deleteAfterPending":
    "Slack 알림 결과를 확인한 뒤 지울 날을 정합니다",
  "sessionCleanups.notice.pending": "Slack 알림 보내는 중",
  "sessionCleanups.notice.sent": "Slack 알림 보냄",
  "sessionCleanups.notice.no_thread": "Slack 스레드 없음",
  "sessionCleanups.notice.failed": "Slack 알림 실패",
  "sessionCleanups.noticeDetail.no_thread":
    "Slack 스레드가 없어 이 목록으로만 알렸습니다.",
  "sessionCleanups.noticeDetail.failed":
    "Slack에 알리지 못해 이 목록으로만 알렸습니다.",
  "sessionCleanups.deletedAt": "{at}에 지움",
  "sessionCleanups.purgeAfter": "{at}에 완전히 지웁니다",
  "sessionCleanups.purging": "완전히 지우는 중",
  "sessionCleanups.restore": "되살리기",
  "sessionCleanups.restoreFor": "{title} 되살리기",
  "sessionCleanups.restoring": "되살리는 중…",
  "sessionCleanups.notRestorable.purging":
    "완전히 지우는 중이라 되살릴 수 없습니다.",
  "sessionCleanups.notRestorable.expired":
    "되살리기 기간이 지나 되살릴 수 없습니다.",
  "sessionCleanups.restored":
    "세션을 되살렸습니다. 지우기 전 상태로 다시 보입니다.",
  "sessionCleanups.restoreStale":
    "이 세션은 더는 되살릴 수 없습니다. 목록을 다시 읽었습니다.",
  "sessionCleanups.deferredAt": "{at}에 미룸",
  "sessionCleanups.deferredReason.push_request_undecided":
    "결정을 기다리는 push 요청이 있어 정리를 미뤘습니다.",
  "sessionCleanups.deferredReason.recovery_required":
    "복구 결정을 기다리고 있어 정리를 미뤘습니다.",
  "sessionCleanups.deferredReason.unknown":
    "이 세션은 정할 일이 남아 정리를 미뤘습니다.",
  "sessionCleanups.deferredBadge.push_request_undecided": "push 요청 결정 대기",
  "sessionCleanups.deferredBadge.recovery_required": "복구 결정 대기",
  "sessionCleanups.slackThread": "Slack 스레드",
  "sessionCleanups.newTab": "(새 탭에서 열림)",
  "sessionCleanups.more": "더 보기",
} as const;

export const sessionCleanupsEn: Record<keyof typeof sessionCleanupsKo, string> =
  {
    "sessionCleanups.nav": "Unused session cleanup",
    "sessionCleanups.title": "Unused session cleanup",
    "sessionCleanups.description":
      "Sessions unused for long that are about to be deleted, deleted sessions, and sessions whose cleanup was put off. A deleted session can be restored until it is purged.",
    "sessionCleanups.tabs": "Cleanup lists",
    "sessionCleanups.tab.notified": "To be deleted",
    "sessionCleanups.tab.deleted": "Deleted",
    "sessionCleanups.tab.deferred": "Put off",
    "sessionCleanups.tabCount": "{count}",
    "sessionCleanups.purged": "{count} sessions were purged.",
    "sessionCleanups.empty.notified": "No session is about to be deleted.",
    "sessionCleanups.emptyHint.notified":
      "A session unused for nearly the cleanup period is announced in its Slack thread and on this list, and shows here.",
    "sessionCleanups.empty.deleted": "No session was deleted.",
    "sessionCleanups.emptyHint.deleted":
      "A session still unused 7 days after the notice is deleted and shows here. It can be restored for 7 days after that.",
    "sessionCleanups.empty.deferred": "No cleanup was put off.",
    "sessionCleanups.emptyHint.deferred":
      "A deleted session with a decision still open is not purged: it is put back as it was before and shows here.",
    "sessionCleanups.untitled":
      "Session whose title is not shown (a private channel or a DM)",
    "sessionCleanups.lastUsed": "Last used {at}",
    "sessionCleanups.deleteAfter": "Deleted on {at}",
    "sessionCleanups.deleteAfterPending":
      "The deletion date is set once the Slack notice's outcome is known",
    "sessionCleanups.notice.pending": "Slack notice sending",
    "sessionCleanups.notice.sent": "Slack notice sent",
    "sessionCleanups.notice.no_thread": "No Slack thread",
    "sessionCleanups.notice.failed": "Slack notice failed",
    "sessionCleanups.noticeDetail.no_thread":
      "There is no Slack thread, so this list was the only notice.",
    "sessionCleanups.noticeDetail.failed":
      "The Slack notice could not be sent, so this list was the only notice.",
    "sessionCleanups.deletedAt": "Deleted {at}",
    "sessionCleanups.purgeAfter": "Purged on {at}",
    "sessionCleanups.purging": "Purging",
    "sessionCleanups.restore": "Restore",
    "sessionCleanups.restoreFor": "Restore {title}",
    "sessionCleanups.restoring": "Restoring…",
    "sessionCleanups.notRestorable.purging":
      "It is being purged and cannot be restored.",
    "sessionCleanups.notRestorable.expired":
      "Its restore period is over and it cannot be restored.",
    "sessionCleanups.restored":
      "Restored the session. It shows again as it was before.",
    "sessionCleanups.restoreStale":
      "This session can no longer be restored. The list was read again.",
    "sessionCleanups.deferredAt": "Put off {at}",
    "sessionCleanups.deferredReason.push_request_undecided":
      "A push request is waiting for a decision, so the cleanup was put off.",
    "sessionCleanups.deferredReason.recovery_required":
      "A recovery decision is pending, so the cleanup was put off.",
    "sessionCleanups.deferredReason.unknown":
      "This session still has something to decide, so its cleanup was put off.",
    "sessionCleanups.deferredBadge.push_request_undecided":
      "Push request undecided",
    "sessionCleanups.deferredBadge.recovery_required": "Recovery undecided",
    "sessionCleanups.slackThread": "Slack thread",
    "sessionCleanups.newTab": "(opens in a new tab)",
    "sessionCleanups.more": "Show more",
  };

export const sessionCleanupsJa: Record<keyof typeof sessionCleanupsKo, string> =
  {
    "sessionCleanups.nav": "使われていないセッションの整理",
    "sessionCleanups.title": "使われていないセッションの整理",
    "sessionCleanups.description":
      "長く使われず間もなく削除するセッション、削除したセッション、整理を延期したセッションです。削除したセッションは完全に削除されるまで復元できます。",
    "sessionCleanups.tabs": "整理の一覧",
    "sessionCleanups.tab.notified": "間もなく削除",
    "sessionCleanups.tab.deleted": "削除済み",
    "sessionCleanups.tab.deferred": "延期",
    "sessionCleanups.tabCount": "{count}件",
    "sessionCleanups.purged": "完全に削除したセッションは{count}件です。",
    "sessionCleanups.empty.notified":
      "間もなく削除するセッションはありません。",
    "sessionCleanups.emptyHint.notified":
      "使われていない期間が整理の期間に近づいたセッションは、Slack スレッドとこの一覧でお知らせし、ここに表示されます。",
    "sessionCleanups.empty.deleted": "削除したセッションはありません。",
    "sessionCleanups.emptyHint.deleted":
      "お知らせの後 7 日間使われなかったセッションを削除すると、ここに表示されます。削除後 7 日間は復元できます。",
    "sessionCleanups.empty.deferred": "整理を延期したセッションはありません。",
    "sessionCleanups.emptyHint.deferred":
      "削除したセッションに決めることが残っていると、完全には削除せず削除前の状態に戻し、ここに表示されます。",
    "sessionCleanups.untitled":
      "タイトルを表示できないセッション（プライベートチャンネルまたは DM）",
    "sessionCleanups.lastUsed": "最終利用 {at}",
    "sessionCleanups.deleteAfter": "{at}に削除",
    "sessionCleanups.deleteAfterPending":
      "Slack のお知らせの結果を確認してから削除日を決めます",
    "sessionCleanups.notice.pending": "Slack のお知らせを送信中",
    "sessionCleanups.notice.sent": "Slack でお知らせ済み",
    "sessionCleanups.notice.no_thread": "Slack スレッドなし",
    "sessionCleanups.notice.failed": "Slack のお知らせに失敗",
    "sessionCleanups.noticeDetail.no_thread":
      "Slack スレッドがないため、この一覧でのみお知らせしました。",
    "sessionCleanups.noticeDetail.failed":
      "Slack でお知らせできなかったため、この一覧でのみお知らせしました。",
    "sessionCleanups.deletedAt": "{at}に削除",
    "sessionCleanups.purgeAfter": "{at}に完全に削除",
    "sessionCleanups.purging": "完全に削除中",
    "sessionCleanups.restore": "復元",
    "sessionCleanups.restoreFor": "{title}を復元",
    "sessionCleanups.restoring": "復元しています…",
    "sessionCleanups.notRestorable.purging":
      "完全に削除している最中のため復元できません。",
    "sessionCleanups.notRestorable.expired":
      "復元できる期間が過ぎたため復元できません。",
    "sessionCleanups.restored":
      "セッションを復元しました。削除前の状態で再び表示されます。",
    "sessionCleanups.restoreStale":
      "このセッションはもう復元できません。一覧を読み直しました。",
    "sessionCleanups.deferredAt": "{at}に延期",
    "sessionCleanups.deferredReason.push_request_undecided":
      "決定を待つ push リクエストがあるため、整理を延期しました。",
    "sessionCleanups.deferredReason.recovery_required":
      "復旧の決定を待っているため、整理を延期しました。",
    "sessionCleanups.deferredReason.unknown":
      "このセッションには決めることが残っているため、整理を延期しました。",
    "sessionCleanups.deferredBadge.push_request_undecided":
      "push リクエストの決定待ち",
    "sessionCleanups.deferredBadge.recovery_required": "復旧の決定待ち",
    "sessionCleanups.slackThread": "Slack スレッド",
    "sessionCleanups.newTab": "（新しいタブで開きます）",
    "sessionCleanups.more": "さらに表示",
  };
