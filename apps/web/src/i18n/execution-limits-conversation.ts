/** The execution settings row for conversation turns. */
export const ko = {
  "limits.conversationTurns.title": "대화 턴",
  "limits.conversationTurns.hint":
    "대화 런타임이 한꺼번에 돌리는 대화 턴 수입니다. 런타임이 제 메모리에 맞춰 정하고, 여기서는 바꾸지 않습니다. 판단은 이 수를 쓰지 않습니다.",
  "limits.conversationTurns.value":
    "대화 런타임은 메모리에 맞춰 대화 턴을 {turns}개 함께 돌립니다. 턴을 더 돌리려면 런타임의 메모리를 늘리세요.",
  "limits.conversationTurns.valueOfRuntimes":
    "대화 런타임 {runtimes}개가 저마다 메모리에 맞춰 대화 턴을 모두 {turns}개 함께 돌립니다. 턴을 더 돌리려면 런타임의 메모리를 늘리세요.",
  "limits.conversationTurns.unknown":
    "대화 런타임이 대화 턴을 몇 개 함께 돌리는지 아직 모릅니다. 런타임이 턴을 받아 가기 시작하면 보입니다.",
  "limits.conversationTurns.reportedAt":
    "런타임이 {at}에 턴을 받으러 오며 마지막으로 알린 값입니다.",
};

export const en: Record<keyof typeof ko, string> = {
  "limits.conversationTurns.title": "Conversation turns",
  "limits.conversationTurns.hint":
    "How many conversation turns the conversation runtime runs at once. The runtime sets it by its memory; it is not changed here. Judgments do not use it.",
  "limits.conversationTurns.value":
    "The conversation runtime runs {turns} conversation turns at once, as its memory allows. To run more turns, give the runtime more memory.",
  "limits.conversationTurns.valueOfRuntimes":
    "{runtimes} conversation runtimes run {turns} conversation turns at once in all, each as its memory allows. To run more turns, give the runtimes more memory.",
  "limits.conversationTurns.unknown":
    "How many conversation turns the conversation runtime runs at once is not known yet. It shows once the runtime starts taking turns.",
  "limits.conversationTurns.reportedAt":
    "As the runtime last said when it came for a turn at {at}.",
};

export const ja: Record<keyof typeof ko, string> = {
  "limits.conversationTurns.title": "会話のターン",
  "limits.conversationTurns.hint":
    "会話ランタイムが同時に動かす会話のターンの数です。ランタイムが自分のメモリに合わせて決め、ここでは変えません。判断はこの数を使いません。",
  "limits.conversationTurns.value":
    "会話ランタイムはメモリに合わせて、会話のターンを {turns} 件同時に動かします。ターンをもっと動かすには、ランタイムのメモリを増やしてください。",
  "limits.conversationTurns.valueOfRuntimes":
    "{runtimes} 個の会話ランタイムがそれぞれのメモリに合わせて、会話のターンを合わせて {turns} 件同時に動かします。ターンをもっと動かすには、ランタイムのメモリを増やしてください。",
  "limits.conversationTurns.unknown":
    "会話ランタイムが会話のターンを同時に何件動かすかは、まだわかりません。ランタイムがターンを受け取り始めると表示されます。",
  "limits.conversationTurns.reportedAt":
    "ランタイムが {at} にターンを受け取りに来たときに最後に伝えた値です。",
};
