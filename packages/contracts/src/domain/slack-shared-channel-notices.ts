import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // The admins let no agent answer in channels other organizations share.
  sharedChannelOff:
    "이 채널에서는 답하지 않도록 설정되어 있어요. 저와의 1:1 대화에서 말씀해 주세요.",
  // To whoever asked for an open task, once: its channel became shared.
  taskChannelShared:
    "이 작업은 이제 여기에 올리지 않고 웹에서 이어 가요. 작업을 시작한 뒤에 이 채널에 다른 조직이 들어왔거나 초대받았기 때문이에요. 여기서 새로 시작하려면 저를 다시 불러 주세요.",
  // What other agents wrote back, kept from a thread Slack never told of.
  returnsUnconfirmed:
    "다른 에이전트에게 맡긴 일의 결과를 여기에 올리지 못했어요. 이 채널을 다른 조직과 함께 쓰는지 Slack에서 확인하지 못했기 때문이에요. 새 스레드에서 이어 가 주세요.",
  // To the presser of a routine draft's [Start] alone.
  routineProposalSharingUnconfirmed:
    "채널이 다른 조직과 공유됐는지 확인하지 못했어요. 잠시 뒤 다시 해 주세요",
  // To each admin of the agent, as the same share stopped what it did there.
  channelSharedAdmin:
    "다른 조직이 새로 들어왔거나 초대받은 채널이 있어요. 그 채널로 보내는 루틴은 멈춰 있고, 연결한 도구 쓰기와 파일 올리기는 꺼져 있어요. 그 조직 사람이 봐도 되는지 확인한 뒤 이 에이전트의 루틴과 채널 설정에서 다시 켤 수 있어요",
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
    routineProposalSharingUnconfirmed:
      "チャンネルが他の組織と共有されているか確認できませんでした。しばらくしてからもう一度お試しください",
    channelSharedAdmin:
      "このエージェントのチャンネルの1つに、他の組織が参加したか招待されました。そのチャンネルに投稿するルーティンは停止中で、接続したツールの使用とファイルのアップロードはオフになっています。その組織の人が見てもよいか確認したうえで、このエージェントのルーティンとチャンネル設定からもう一度オンにできます",
  },
  en: {
    sharedChannelOff:
      "I'm set not to answer in this channel. Please send me a direct message instead.",
    taskChannelShared:
      "This task now continues on the web and posts nothing more here, because another organization joined this channel or was invited to it after the task began. To start a new one here, mention me again.",
    returnsUnconfirmed:
      "I couldn't post here what came back from the other agent, because Slack didn't confirm whether this channel is shared with another organization. Please continue in a new thread.",
    routineProposalSharingUnconfirmed:
      "Couldn't check whether another organization shares this channel. Try again in a moment",
    channelSharedAdmin:
      "Another organization joined one of this agent's channels or was invited to it. Routines that post there are paused, and connected tools and file uploads are off there. Once you've checked that its people may see what the agent posts, you can turn them on again in this agent's routines and channel settings",
  },
} as const satisfies Record<UserLocale, Record<keyof typeof ko, string>>;
