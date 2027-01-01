/** A person's own talk with an agent, and the threads of it. */
export const dmTalkKo = {
  "dm.talk.team": "팀 대화",
  "dm.talk.sides": "대화 고르기",
  "dm.talk.mine": "나만",
  "dm.talk.composer.team": "팀 대화에 쓰기",
  "dm.talk.composer.mine": "나만 보는 대화에 쓰기",
  "dm.talk.composer.ended": "새 스레드에서 이어 쓰기",
  "dm.talk.composer.goneOn": "다음 스레드에서 이어 쓰기",
  "dm.talk.ended.opens": "종료된 스레드입니다. 보내면 새 스레드가 열립니다.",
  "dm.talk.ended.goesOn":
    "종료된 스레드입니다. 보내면 다음 스레드로 이어집니다.",
  "dm.talk.ended.before": "이전 스레드",
  "dm.talk.ended.next": "다음 스레드",
  "dm.talk.ended.staysBehind":
    "새 스레드는 이 스레드를 볼 수 없는 사람도 봅니다. 그래서 앞의 말은 넘어가지 않습니다.",
  "dm.talk.ended.notCarried":
    "이 스레드는 이전 스레드를 볼 수 없는 사람도 봅니다. 그래서 앞의 말은 넘어오지 않았습니다.",
  "dm.talk.ended.noConversation":
    "이 대화에 쓸 수 없어 새 스레드로 이어 갈 수 없습니다.",
  "dm.talk.ended.preview": "미리보기 세션은 이어 갈 수 없습니다.",
  "dm.talk.ended.slack": "Slack 스레드에서 이어서 말할 수 있습니다.",
  "dm.talk.ended.channelStopped":
    "오너가 이 Slack 채널에서 에이전트를 긴급 정지해 보내지 못했습니다. 오너가 풀면 이어서 쓸 수 있습니다.",
  "dm.talk.panel": "세션과 기억",
  "dm.talk.panel.close": "세션과 기억 닫기",
  "dm.talk.session": "세션 자세히",
  "dm.talk.details": "자세히",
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
  "dm.talk.move.undoNotAsked":
    "글은 옮겼지만, 앞의 스레드가 말을 받지 않아 그 글로 한 일을 되돌려 달라고 전하지 못했습니다. 남은 일이 없는지 앞의 스레드에서 확인하십시오.",
  "dm.talk.ended.failed":
    "일을 끝내지 못했습니다. 자세한 것은 스레드에서 볼 수 있습니다.",
  "dm.talk.ended.interrupted":
    "일이 도중에 멈췄습니다. 자세한 것은 스레드에서 볼 수 있습니다.",
  "dm.talk.ended.denied":
    "도구 사용을 거절해 일이 멈췄습니다. 자세한 것은 스레드에서 볼 수 있습니다.",
  "dm.talk.ended.cancelled": "취소되어 끝내지 않은 일입니다.",
  "dm.talk.ended.outcome_unknown":
    "일이 어떻게 끝났는지 확인하지 못했습니다. 자세한 것은 스레드에서 볼 수 있습니다.",
  "dm.talk.slackLate": "하루가 지나 Slack에 올리지 않았습니다.",
} as const;

export const dmTalkEn: Record<keyof typeof dmTalkKo, string> = {
  "dm.talk.team": "Team",
  "dm.talk.sides": "Conversations",
  "dm.talk.mine": "Only me",
  "dm.talk.composer.team": "Write in the team conversation",
  "dm.talk.composer.mine": "Write where only you can see",
  "dm.talk.composer.ended": "Continue in a new thread",
  "dm.talk.composer.goneOn": "Continue in the next thread",
  "dm.talk.ended.opens": "This thread has ended. Sending opens a new thread.",
  "dm.talk.ended.goesOn":
    "This thread has ended. Your message goes to the next thread.",
  "dm.talk.ended.before": "Previous thread",
  "dm.talk.ended.next": "Next thread",
  "dm.talk.ended.staysBehind":
    "People who can't see this thread will see the new one, so what was said here is not carried over.",
  "dm.talk.ended.notCarried":
    "People who can't see the previous thread can see this one, so what was said there was not carried over.",
  "dm.talk.ended.noConversation":
    "You can't write in this conversation, so you can't continue in a new thread.",
  "dm.talk.ended.preview": "A preview session can't be continued.",
  "dm.talk.ended.slack": "You can continue in the Slack thread.",
  "dm.talk.ended.channelStopped":
    "Not sent: an owner emergency-stopped the agent in this Slack channel. You can write again once an owner lifts the stop.",
  "dm.talk.panel": "Sessions and memory",
  "dm.talk.panel.close": "Close sessions and memory",
  "dm.talk.session": "Session details",
  "dm.talk.details": "Details",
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
  "dm.talk.move.undoNotAsked":
    "The message was moved, but the thread it left takes no messages, so the agent was not asked to undo what it did because of it. Check that thread for anything left.",
  "dm.talk.ended.failed":
    "The work was not finished. See the thread for details.",
  "dm.talk.ended.interrupted":
    "The work stopped partway. See the thread for details.",
  "dm.talk.ended.denied":
    "The work stopped because a tool call was denied. See the thread for details.",
  "dm.talk.ended.cancelled": "The work was cancelled before it was finished.",
  "dm.talk.ended.outcome_unknown":
    "How the work ended could not be confirmed. See the thread for details.",
  "dm.talk.slackLate": "Not posted to Slack, as a day had passed.",
};

export const dmTalkJa: Record<keyof typeof dmTalkKo, string> = {
  "dm.talk.team": "チームの会話",
  "dm.talk.sides": "会話の切り替え",
  "dm.talk.mine": "自分だけ",
  "dm.talk.composer.team": "チームの会話に書く",
  "dm.talk.composer.mine": "自分だけの会話に書く",
  "dm.talk.composer.ended": "新しいスレッドで続ける",
  "dm.talk.composer.goneOn": "次のスレッドで続ける",
  "dm.talk.ended.opens":
    "終了したスレッドです。送信すると新しいスレッドが開きます。",
  "dm.talk.ended.goesOn":
    "終了したスレッドです。送信すると次のスレッドに続きます。",
  "dm.talk.ended.before": "前のスレッド",
  "dm.talk.ended.next": "次のスレッド",
  "dm.talk.ended.staysBehind":
    "新しいスレッドは、このスレッドを見られない人にも表示されます。そのため、ここでの会話は引き継がれません。",
  "dm.talk.ended.notCarried":
    "このスレッドは、前のスレッドを見られない人にも表示されます。そのため、前の会話は引き継がれていません。",
  "dm.talk.ended.noConversation":
    "この会話には書き込めないため、新しいスレッドで続けられません。",
  "dm.talk.ended.preview": "プレビューのセッションは続けられません。",
  "dm.talk.ended.slack": "Slackのスレッドで続けられます。",
  "dm.talk.ended.channelStopped":
    "オーナーがこのSlackチャンネルでエージェントを緊急停止しているため、送信できませんでした。オーナーが解除すると再び書けます。",
  "dm.talk.panel": "セッションとメモリー",
  "dm.talk.panel.close": "セッションとメモリーを閉じる",
  "dm.talk.session": "セッションの詳細",
  "dm.talk.details": "詳細",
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
  "dm.talk.move.undoNotAsked":
    "メッセージは移しましたが、元のスレッドがメッセージを受け付けないため、そのメッセージで行ったことを元に戻すよう伝えられませんでした。残っているものがないか、元のスレッドで確認してください。",
  "dm.talk.ended.failed":
    "作業を終えられませんでした。詳しくはスレッドで確認できます。",
  "dm.talk.ended.interrupted":
    "作業が途中で止まりました。詳しくはスレッドで確認できます。",
  "dm.talk.ended.denied":
    "ツールの使用が拒否されたため、作業が止まりました。詳しくはスレッドで確認できます。",
  "dm.talk.ended.cancelled": "取り消されたため、終えていない作業です。",
  "dm.talk.ended.outcome_unknown":
    "作業がどのように終わったか確認できませんでした。詳しくはスレッドで確認できます。",
  "dm.talk.slackLate": "1日が過ぎたため、Slackには投稿していません。",
};
