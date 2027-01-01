import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // Once per notice in the thread of a session long unused, its {days} the
  // days unused it was told at, {time} the earliest it goes (cleanupNoticeText).
  // It is gone from then on, not on the dot, and a person's post keeps it.
  cleanupNoticeTask:
    "이 작업 세션은 {days}일 동안 쓰지 않았어요. {time} 이후에 숨기고, 그 뒤 7일 안에 오너가 다시 보이게 하지 않으면 작업 공간의 파일과 함께 삭제해요. 계속 두려면 이 스레드에 말을 걸어 주세요.",
  cleanupNoticeSession:
    "이 세션은 {days}일 동안 쓰지 않았어요. {time} 이후에 숨기고, 그 뒤 7일 안에 오너가 다시 보이게 하지 않으면 작업 공간의 파일과 함께 삭제해요. 계속 두려면 이 스레드에 말을 걸어 주세요.",
  // Once per deletion in the thread of a session the cleanup hides, for the
  // first post there since: {time} the last moment it may be restored. It
  // names nothing of the session, as anyone's post may bring it.
  cleanupHiddenTask:
    "이 작업 세션은 오래 쓰지 않아 숨겼어요. {time}까지는 오너가 다시 보이게 할 수 있어요.",
  cleanupHiddenSession:
    "이 세션은 오래 쓰지 않아 숨겼어요. {time}까지는 오너가 다시 보이게 할 수 있어요.",
  // Once per deletion in the thread of a deleted session put back as its
  // restore days ran out, a push request or recovery decision still open.
  cleanupDeferredTask: "이 작업 세션은 정할 일이 남아 정리를 미뤘어요.",
  cleanupDeferredSession: "이 세션은 정할 일이 남아 정리를 미뤘어요.",
} as const;

export const SLACK_CLEANUP_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    cleanupNoticeTask:
      "この作業セッションは{days}日間使われていません。{time}以降に非表示になり、その後7日以内にオーナーが再表示しなければ、作業スペースのファイルとともに削除されます。残すには、このスレッドで話しかけてください。",
    cleanupNoticeSession:
      "このセッションは{days}日間使われていません。{time}以降に非表示になり、その後7日以内にオーナーが再表示しなければ、作業スペースのファイルとともに削除されます。残すには、このスレッドで話しかけてください。",
    cleanupHiddenTask:
      "この作業セッションは長く使われなかったため非表示になりました。{time}までオーナーが再表示できます。",
    cleanupHiddenSession:
      "このセッションは長く使われなかったため非表示になりました。{time}までオーナーが再表示できます。",
    cleanupDeferredTask:
      "この作業セッションには決めることが残っているため、整理を延期しました。",
    cleanupDeferredSession:
      "このセッションには決めることが残っているため、整理を延期しました。",
  },
  en: {
    cleanupNoticeTask:
      "This task session hasn't been used for {days} days. It will be hidden after {time}, and deleted along with the files in its workspace unless an owner shows it again within 7 days. To keep it, write in this thread.",
    cleanupNoticeSession:
      "This session hasn't been used for {days} days. It will be hidden after {time}, and deleted along with the files in its workspace unless an owner shows it again within 7 days. To keep it, write in this thread.",
    cleanupHiddenTask:
      "This task session was hidden after going unused. An owner can show it again until {time}.",
    cleanupHiddenSession:
      "This session was hidden after going unused. An owner can show it again until {time}.",
    cleanupDeferredTask:
      "This task session still has something to decide, so its cleanup was put off.",
    cleanupDeferredSession:
      "This session still has something to decide, so its cleanup was put off.",
  },
};
