/** A person's own talk with an agent, and the threads of it. */
export const dmTalkKo = {
  "dm.talk.mine": "나만",
  "dm.talk.panel": "세션과 기억",
  "dm.talk.panel.close": "세션과 기억 닫기",
  "dm.talk.session": "세션 자세히",
  "dm.talk.notFound.title": "이 스레드를 찾을 수 없습니다",
  "dm.talk.notFound.body":
    "내 대화에 없는 스레드입니다. 스레드 목록에서 다시 고르십시오.",
  "dm.talk.thread.noMessage": "글이 없는 스레드",
  "dm.talk.thread.fromSlack": "Slack에서 시작한 스레드",
  "dm.talk.thread.notKept": "남아 있지 않은 글",
  "dm.talk.thread.messages": "스레드의 글",
  "dm.talk.composer.thread": "스레드에서 답하기",
  "dm.talk.threads": "스레드",
  "dm.talk.threads.more": "스레드 더 보기",
  "dm.talk.threads.stale":
    "아래는 앞서 받은 스레드 목록입니다. 지금과 다를 수 있습니다.",
  "dm.talk.move.moved": "이 글은 이미 다른 곳으로 옮겨졌습니다.",
  "dm.talk.move.notSettled":
    "에이전트가 아직 이 글을 보고 있습니다. 다 본 뒤에 옮길 수 있습니다.",
  "dm.talk.move.unreadable": "이 글의 내용을 읽지 못해 옮기지 못했습니다.",
  "dm.talk.move.off":
    "이 에이전트가 지금 개인 대화를 받지 않아 옮기지 못했습니다.",
  "dm.talk.move.budgetZero": "이 에이전트의 월 예산이 0이라 옮기지 못했습니다.",
  "dm.talk.move.noSettings":
    "이 에이전트에 적용된 설정이 없어 옮기지 못했습니다.",
} as const;

export const dmTalkEn: Record<keyof typeof dmTalkKo, string> = {
  "dm.talk.mine": "Only me",
  "dm.talk.panel": "Sessions and memory",
  "dm.talk.panel.close": "Close sessions and memory",
  "dm.talk.session": "Session details",
  "dm.talk.notFound.title": "This thread cannot be found",
  "dm.talk.notFound.body":
    "It is not in your conversation. Pick one from the thread list.",
  "dm.talk.thread.noMessage": "Thread with no messages",
  "dm.talk.thread.fromSlack": "Thread started in Slack",
  "dm.talk.thread.notKept": "Message no longer kept",
  "dm.talk.thread.messages": "Messages in the thread",
  "dm.talk.composer.thread": "Reply in the thread",
  "dm.talk.threads": "Threads",
  "dm.talk.threads.more": "Show more threads",
  "dm.talk.threads.stale":
    "This is the thread list received earlier. It may have changed.",
  "dm.talk.move.moved": "This message has already been moved elsewhere.",
  "dm.talk.move.notSettled":
    "The agent is still looking at this message. You can move it once it is done.",
  "dm.talk.move.unreadable":
    "This message was not moved because its text could not be read.",
  "dm.talk.move.off":
    "This message was not moved because the agent does not take one-to-one conversations right now.",
  "dm.talk.move.budgetZero":
    "This message was not moved because the agent's monthly budget is 0.",
  "dm.talk.move.noSettings":
    "This message was not moved because the agent has no settings in use.",
};

export const dmTalkJa: Record<keyof typeof dmTalkKo, string> = {
  "dm.talk.mine": "自分だけ",
  "dm.talk.panel": "セッションとメモリー",
  "dm.talk.panel.close": "セッションとメモリーを閉じる",
  "dm.talk.session": "セッションの詳細",
  "dm.talk.notFound.title": "このスレッドが見つかりません",
  "dm.talk.notFound.body":
    "自分の会話にないスレッドです。スレッドの一覧から選び直してください。",
  "dm.talk.thread.noMessage": "メッセージのないスレッド",
  "dm.talk.thread.fromSlack": "Slackで始まったスレッド",
  "dm.talk.thread.notKept": "残っていないメッセージ",
  "dm.talk.thread.messages": "スレッドのメッセージ",
  "dm.talk.composer.thread": "スレッドで返信",
  "dm.talk.threads": "スレッド",
  "dm.talk.threads.more": "スレッドをさらに表示",
  "dm.talk.threads.stale":
    "以下は先に受け取ったスレッド一覧です。現在とは異なる場合があります。",
  "dm.talk.move.moved": "このメッセージはすでに別の場所へ移されています。",
  "dm.talk.move.notSettled":
    "エージェントがまだこのメッセージを見ています。見終わってから移せます。",
  "dm.talk.move.unreadable":
    "このメッセージの内容を読み取れなかったため、移せませんでした。",
  "dm.talk.move.off":
    "このエージェントは現在個人の会話を受け付けていないため、移せませんでした。",
  "dm.talk.move.budgetZero":
    "このエージェントの月予算が0のため、移せませんでした。",
  "dm.talk.move.noSettings":
    "このエージェントに適用中の設定がないため、移せませんでした。",
};
