import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // Once in the thread of a session long unused, as its deletion is booked:
  // {days} the days unused, {time} the last moment a post there calls it off
  // (cleanupNoticeSaid). `Own`: a 1:1, whose person may hide it themselves.
  cleanupNoticeOwn:
    "{days}일 동안 쓰지 않아 이 세션의 기록과 파일이 지워질 예정입니다. {time} 전에 이 스레드에 글을 쓰면 취소됩니다. 계속 남겨 두려면 콘솔에서 이 대화를 숨기세요. 지금까지 나눈 글은 그대로 남습니다.",
  cleanupNoticeSession:
    "{days}일 동안 쓰지 않아 이 세션의 기록과 파일이 지워질 예정입니다. {time} 전에 이 스레드에 글을 쓰면 취소됩니다. 계속 남겨 두려면 오너가 콘솔에서 이 대화를 숨기면 됩니다. 지금까지 나눈 글은 그대로 남습니다.",
} as const;

export const SLACK_CLEANUP_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    cleanupNoticeOwn:
      "{days}日間使われていないため、このセッションの記録とファイルが削除される予定です。{time}までにこのスレッドに書き込むと取り消されます。残しておくには、コンソールでこの会話を非表示にしてください。これまでのやり取りはそのまま残ります。",
    cleanupNoticeSession:
      "{days}日間使われていないため、このセッションの記録とファイルが削除される予定です。{time}までにこのスレッドに書き込むと取り消されます。残しておくには、オーナーがコンソールでこの会話を非表示にしてください。これまでのやり取りはそのまま残ります。",
  },
  en: {
    cleanupNoticeOwn:
      "This session hasn't been used for {days} days, so its record and files are set to be deleted. Write in this thread before {time} to cancel that. To keep it for good, hide this conversation in the console. What was said here stays.",
    cleanupNoticeSession:
      "This session hasn't been used for {days} days, so its record and files are set to be deleted. Write in this thread before {time} to cancel that. To keep it for good, an owner can hide this conversation in the console. What was said here stays.",
  },
};
