/**
 * One conversation and the threads its work is in: a team's room, a person's
 * own talk with an agent, and the assistant say it in the same words.
 */
export const talkKo = {
  "talk.threads": "스레드",
  "talk.threads.none":
    "에이전트가 할 일을 맡으면 그 일의 스레드가 여기에 생깁니다.",
  "talk.threads.waiting": "내 답을 기다림 {count}개",
  "talk.group.waiting": "내 답을 기다림",
  "talk.group.working": "진행 중",
  "talk.group.resting": "쉬는 중",
  "talk.thread.open": "스레드 열기: {title}",
  "talk.back.threads": "스레드 목록으로",
  "talk.back.talk": "대화로",
  "talk.passed": "대화에서 전달됨",
  "talk.moved": "옮겨짐",
  "talk.seeInTalk": "{words}, 대화에서 보기",
  "talk.move": "다른 스레드로 옮기기",
  "talk.move.send": "스레드로 보내기",
  "talk.move.menu": "이 말을 보낼 스레드",
  "talk.move.new": "새 스레드",
  "talk.move.out": "스레드에서 빼기",
  "talk.move.close": "닫기",
} as const;

export const talkEn: Record<keyof typeof talkKo, string> = {
  "talk.threads": "Threads",
  "talk.threads.none":
    "When the agent takes on work, the thread for it shows up here.",
  "talk.threads.waiting": "{count} waiting for your answer",
  "talk.group.waiting": "Waiting for your answer",
  "talk.group.working": "In progress",
  "talk.group.resting": "Idle",
  "talk.thread.open": "Open thread: {title}",
  "talk.back.threads": "Back to threads",
  "talk.back.talk": "Back to the conversation",
  "talk.passed": "Passed on from the conversation",
  "talk.moved": "Moved",
  "talk.seeInTalk": "{words}, see it in the conversation",
  "talk.move": "Move to another thread",
  "talk.move.send": "Send to a thread",
  "talk.move.menu": "Thread for this message",
  "talk.move.new": "New thread",
  "talk.move.out": "Take out of the thread",
  "talk.move.close": "Close",
};

export const talkJa: Record<keyof typeof talkKo, string> = {
  "talk.threads": "スレッド",
  "talk.threads.none":
    "エージェントが作業を引き受けると、そのスレッドがここにできます。",
  "talk.threads.waiting": "自分の返事待ち {count}件",
  "talk.group.waiting": "自分の返事待ち",
  "talk.group.working": "進行中",
  "talk.group.resting": "休止中",
  "talk.thread.open": "スレッドを開く: {title}",
  "talk.back.threads": "スレッドの一覧へ",
  "talk.back.talk": "会話へ",
  "talk.passed": "会話から渡されました",
  "talk.moved": "移動済み",
  "talk.seeInTalk": "{words}、会話で見る",
  "talk.move": "別のスレッドへ移す",
  "talk.move.send": "スレッドへ送る",
  "talk.move.menu": "このメッセージを送るスレッド",
  "talk.move.new": "新しいスレッド",
  "talk.move.out": "スレッドから外す",
  "talk.move.close": "閉じる",
};
