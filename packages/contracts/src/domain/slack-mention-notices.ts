import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // A mention's turn that ended with no decision: said once as it
  // is tried again, and once when its last try ends with none either.
  mentionRetrying: "지금 답하지 못했어요. 다시 해 볼게요",
  mentionFailed: "시도했지만 답하지 못했어요. 잠시 뒤 다시 불러 주세요",
  // Its call was larger than all its provider gives: no try again follows.
  mentionTooLarge: "요청이 이 모델의 한도보다 커서 처리할 수 없어요",
  // Its provider's content filter stopped the answer: no try again follows.
  mentionOutputBlocked:
    "모델 제공자의 내용 필터가 이 요청의 답을 막았습니다. 요청을 바꿔 다시 불러 주세요.",
  // Its provider refused the connection's key, or its model to it. Neither
  // that nor the connection is named: those are for the owners to read.
  // Where not only members are known to read it, the short line below.
  mentionProviderRefused:
    "모델 연결에 문제가 있어 답할 수 없어요. 워크스페이스 오너에게 알려 주세요",
  // A mention's try no runtime took for its whole wait: said once,
  // with no try after it. The short one is for a guest, and for a
  // channel not known to be free of another organization.
  mentionExpired:
    "지금은 답할 수 없습니다. 잠시 뒤 다시 불러 주세요. 계속되면 워크스페이스 오너에게 알려 주세요.",
  mentionExpiredShort: "지금은 답할 수 없습니다. 잠시 뒤 다시 불러 주세요.",
  // Once for a mention whose turn has waited a while for its slot.
  mentionWaiting: "앞선 요청을 처리하고 있어요. 곧 답할게요",
  // Once for a mention still waiting a while after that: no button, it
  // waits on; and once when it is taken after it.
  mentionLate: "답이 늦어지고 있어요. 차례가 오면 이 스레드에 이어서 답할게요",
  // A mention's turn its writer never queued: ended, with nothing to try
  // again from.
  mentionUnfinished: "답을 마치지 못했어요. 다시 보내 주세요",
  // Once in each thread whose turns not started yet were cancelled as the
  // agent's conversation switch left on.
  rolloutLowered: "이 에이전트가 지금 꺼져 있어 요청을 처리하지 못했어요.",
} as const;

export const SLACK_MENTION_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    mentionRetrying: "今はお答えできませんでした。もう一度やってみます",
    mentionFailed:
      "試しましたが、お答えできませんでした。しばらくしてからもう一度呼んでください",
    mentionTooLarge:
      "リクエストがこのモデルの上限より大きいため、処理できません",
    mentionOutputBlocked:
      "モデル提供元のコンテンツフィルターが、この依頼への回答を止めました。内容を変えてもう一度呼んでください。",
    mentionProviderRefused:
      "モデル接続に問題があるため、お答えできません。ワークスペースオーナーに知らせてください",
    mentionExpired:
      "今はお答えできません。しばらくしてからもう一度呼んでください。続く場合はワークスペースオーナーに知らせてください。",
    mentionExpiredShort:
      "今はお答えできません。しばらくしてからもう一度呼んでください。",
    mentionWaiting: "先の依頼を処理しています。まもなくお答えします",
    mentionLate:
      "お答えが遅れています。順番が来たらこのスレッドで続けてお答えします",
    mentionUnfinished: "回答を終えられませんでした。もう一度送ってください",
    rolloutLowered:
      "このエージェントは現在オフになっているため、リクエストを処理できませんでした。",
  },
  en: {
    mentionRetrying: "I couldn't answer just now. I'll try again.",
    mentionFailed:
      "I tried but couldn't answer. Please mention me again in a moment.",
    mentionTooLarge:
      "This request is larger than this model's limit, so it can't be processed.",
    mentionOutputBlocked:
      "The model provider's content filter stopped the answer to this request. Please change the request and call me again.",
    mentionProviderRefused:
      "There's a problem with the model connection, so I can't answer. Please let a workspace owner know.",
    mentionExpired:
      "I can't answer right now. Please call me again in a moment. If this keeps happening, tell your workspace owner.",
    mentionExpiredShort:
      "I can't answer right now. Please call me again in a moment.",
    mentionWaiting: "I'm working on an earlier request. I'll answer soon.",
    mentionLate:
      "My answer is running late. I'll reply in this thread when it's my turn.",
    mentionUnfinished: "I couldn't finish my answer. Please send it again.",
    rolloutLowered:
      "This agent is turned off right now, so your request could not be handled.",
  },
};
