import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // The owners let no agent answer in channels other organizations share.
  sharedChannelOff:
    "이 채널에서는 답하지 않도록 설정되어 있어요. 저와의 1:1 대화에서 말씀해 주세요.",
  // To whoever asked for an open task, once: its channel became shared.
  taskChannelShared:
    "이 작업은 이제 여기에 올리지 않고 웹에서 이어 가요. 작업을 시작한 뒤에 이 채널에 다른 조직이 들어왔거나 초대받았기 때문이에요. 여기서 새로 시작하려면 저를 다시 불러 주세요.",
  // What other agents wrote back, kept from a thread Slack never told of.
  returnsUnconfirmed:
    "다른 에이전트에게 맡긴 일의 결과를 여기에 올리지 못했어요. 이 채널을 다른 조직과 함께 쓰는지 Slack에서 확인하지 못했기 때문이에요. 새 스레드에서 이어 가 주세요.",
  returnsBudget:
    "다른 에이전트에게 맡긴 일의 답이 왔지만, 제 예산이 모자라 아직 전하지 못했어요. 예산이 풀리면 여기에 전할게요.",
};

/** What is said of a channel another organization shares or was invited to. */
export const SLACK_SHARED_CHANNEL_NOTICES = {
  ko,
  ja: {
    sharedChannelOff:
      "このチャンネルでは返信しないように設定されています。私との1対1の会話で話しかけてください。",
    taskChannelShared:
      "この作業はここにはもう投稿せず、Webで続けます。作業を始めたあとに、このチャンネルに他の組織が参加したか招待されたためです。ここで新しく始めるには、もう一度呼びかけてください。",
    returnsUnconfirmed:
      "ほかのエージェントに任せた作業の結果を、ここに投稿できませんでした。このチャンネルを他の組織と共有しているか、Slackで確認できなかったためです。新しいスレッドで続けてください。",
    returnsBudget:
      "ほかのエージェントに任せた作業の返事が届きましたが、私の予算が足りず、まだお伝えできていません。予算が使えるようになったら、ここでお伝えします。",
  },
  en: {
    sharedChannelOff:
      "I'm set not to answer in this channel. Please send me a direct message instead.",
    taskChannelShared:
      "This task now continues on the web and posts nothing more here, because another organization joined this channel or was invited to it after the task began. To start a new one here, mention me again.",
    returnsUnconfirmed:
      "I couldn't post here what came back from the other agent, because Slack didn't confirm whether this channel is shared with another organization. Please continue in a new thread.",
    returnsBudget:
      "The other agent I handed work to has answered, but my budget is too short to pass it on yet. I'll post it here once the budget has room.",
  },
} as const satisfies Record<UserLocale, Record<keyof typeof ko, string>>;
