import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // A follow-up the agent set in the thread, whose time the server let pass.
  followUpServerDown:
    "서버가 쉬는 동안 이 스레드를 다시 확인하기로 한 때가 지나가 건너뛰었어요. 아직 필요하면 다시 요청해 주세요.",
  // The agent tried to wait for a pull request in a DM.
  waitNotInDm:
    "DM에서는 PR 소식을 기다렸다가 이어서 할 수 없어요. 작업으로 맡겨 달라고 하면 그 작업이 기다렸다가 이어서 해요.",
  followUpCancelled: "이 스레드의 리마인드를 껐어요.",
  // A reminder held for a person: it stays in the console's list.
  followUpHeldQuiet:
    "7일 동안 이 스레드에 새 글이 없어 리마인드를 멈췄어요. 목록에는 '멈춤'으로 남아 있어요. 이어서 보려면 저를 불러 주세요.",
  followUpHeldSame:
    "같은 답이 세 번 이어져 리마인드를 멈췄어요. 목록에는 '멈춤'으로 남아 있어요. 이어서 보려면 저를 불러 주세요.",
  // What the presser of [Turn off] on a reminder alone is told.
  followUpStopped: "리마인드를 껐어요",
  followUpStopRefused: "권한이 없거나 이미 끝난 리마인드라 끄지 못했어요",
  followUpStopUnlinked: "Slack 계정을 연결한 사람만 끌 수 있어요",
  followUpStopUnavailable: "지금은 끄지 못했어요. 잠시 뒤 다시 눌러 주세요",
} as const;

export const SLACK_FOLLOW_UP_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    followUpServerDown:
      "サーバーが止まっていた間に、このスレッドをあとで確認する予定の時刻が過ぎたためスキップしました。まだ必要な場合は、もう一度依頼してください。",
    waitNotInDm:
      "DMでは、PRの動きを待ってから続けることができません。タスクとして任せると伝えれば、そのタスクが待ってから続けます。",
    followUpCancelled: "このスレッドのリマインドをオフにしました。",
    followUpHeldQuiet:
      "7 日間このスレッドに新しい投稿がないため、リマインドを止めました。一覧には「停止中」として残っています。続けて確認するには、私を呼んでください。",
    followUpHeldSame:
      "同じ返答が 3 回続いたため、リマインドを止めました。一覧には「停止中」として残っています。続けて確認するには、私を呼んでください。",
    followUpStopped: "リマインドをオフにしました",
    followUpStopRefused:
      "権限がないか、すでに終了しているため、オフにできませんでした",
    followUpStopUnlinked: "Slackアカウントを連携した人だけがオフにできます",
    followUpStopUnavailable:
      "今はオフにできませんでした。しばらくしてからもう一度押してください",
  },
  en: {
    followUpServerDown:
      "The time set to check this thread again passed while the server was down, so it was skipped. Ask again if it is still needed.",
    waitNotInDm:
      "I can't wait for a pull request and carry on in a DM. Ask me to run it as a task, and the task will wait and carry on.",
    followUpCancelled: "The reminder in this thread was turned off.",
    followUpHeldQuiet:
      'I paused the reminder because this thread had no new post for 7 days. It stays in the list as "Paused". To pick it up again, mention me.',
    followUpHeldSame:
      'I paused the reminder because the same answer came three times in a row. It stays in the list as "Paused". To pick it up again, mention me.',
    followUpStopped: "The reminder is turned off",
    followUpStopRefused:
      "It wasn't turned off: it is over, or you don't have permission",
    followUpStopUnlinked:
      "Only someone who linked their Slack account can turn it off",
    followUpStopUnavailable:
      "It couldn't be turned off right now. Press again in a moment",
  },
};
