import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // A mention the agent does not hear (handling table rows 1 and 7, and
  // section 10's agent stops), once a day per person in the channel.
  channelOff: "이 채널에서는 꺼져 있어요",
  // A person's DM to an agent with one-to-one conversations off, once a day
  // per person; also a DM turn's thread that the turning off ended unanswered.
  dmOff: "이 에이전트는 지금 개인 대화를 받지 않아요",
  // Also a DM's, once a day per person and pause.
  agentInactive:
    "이 에이전트는 지금 멈춰 있어요. 에이전트 관리자에게 문의하고, 긴급 정지가 풀린 뒤에 다시 말해 주세요",
  agentDeleted: "이 에이전트는 삭제됐어요. 이 작업은 시작할 수 없어요.",
  // A mention while the agent's whole workspace is emergency-stopped.
  workspaceStopped:
    "워크스페이스 오너가 이 워크스페이스를 긴급 정지했어요. 풀 때까지 새 요청을 받지 않아요. 워크스페이스 오너에게 문의하세요",
  // A mention in a channel the agent has no binding for, once a day per
  // person in the channel; only that person sees it.
  channelUnbound:
    "이 채널은 아직 이 에이전트에 연결되지 않았어요. 에이전트 관리자나 워크스페이스 오너에게 에이전트의 Slack 화면에서 이 채널을 연결해 달라고 요청하세요",
  // The channel's one line when an owner emergency-stops the agent there.
  emergencyStop: "에이전트 관리자나 오너가 이 에이전트를 멈췄어요",
  // A channel that turned public, its `{count}` sessions now seen more widely.
  channelNowPublic:
    "이 채널이 공개로 바뀌어, 이 채널의 세션 {count}개를 이제 이 에이전트를 쓸 수 있는 사람이 웹 콘솔에서 볼 수 있습니다.",
  // A guest paused the channel's agent account: the channel's line, then
  // each owner's direct messages, which link the agent's Slack settings (a
  // row with no session may not name another channel). Guests leaving do not
  // end the pause; an owner turning it on does.
  agentAccountGuestPaused:
    "이 채널에 게스트나 다른 조직 사람이 있어 에이전트 계정으로 도구를 쓰는 것을 멈췄어요. 에이전트 관리자나 오너가 다시 켤 때까지 멈춰 있어요",
  agentAccountGuestPausedAdmin:
    "채널에 게스트나 다른 조직 사람이 들어와 그 채널의 에이전트 계정 쓰기를 멈췄어요. 모두 나가도 저절로 다시 켜지지 않아요. 다시 켜려면 이 에이전트의 채널 설정에서 에이전트 계정을 켜세요",
  agentAccountGuestsLeftAdmin:
    "에이전트 계정 쓰기를 멈췄던 채널에서 게스트와 다른 조직 사람이 모두 나갔어요. 다시 켜려면 이 에이전트의 채널 설정에서 에이전트 계정을 켜세요",
} as const;

export const SLACK_CHANNEL_STATE_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    channelOff: "このチャンネルではオフになっています",
    dmOff: "このエージェントは現在、1対1の会話を受け付けていません",
    agentInactive:
      "このエージェントは現在停止しています。エージェントの管理者に問い合わせ、緊急停止が解除された後にもう一度話しかけてください",
    agentDeleted:
      "このエージェントは削除されたため、この作業は開始できません。",
    workspaceStopped:
      "ワークスペースオーナーがこのワークスペースを緊急停止しました。解除されるまで新しい依頼は受け付けません。ワークスペースオーナーにお問い合わせください",
    channelUnbound:
      "このチャンネルはまだこのエージェントに接続されていません。エージェントの管理者かワークスペースオーナーに、エージェントのSlack画面でこのチャンネルを接続してもらってください",
    emergencyStop:
      "エージェント管理者かオーナーがこのエージェントを停止しました",
    channelNowPublic:
      "このチャンネルが公開になったため、このチャンネルのセッション{count}件をこのエージェントを使える人が Web コンソールで見られるようになりました。",
    agentAccountGuestPaused:
      "このチャンネルにゲストか他の組織の人がいるため、エージェントのアカウントでツールを使うのを停止しました。エージェント管理者かオーナーが再びオンにするまで停止したままです",
    agentAccountGuestPausedAdmin:
      "チャンネルにゲストか他の組織の人が参加したため、そのチャンネルでのエージェントのアカウント利用を停止しました。全員が退出しても自動ではオンに戻りません。再開するには、このエージェントのチャンネル設定でエージェントのアカウントをオンにしてください",
    agentAccountGuestsLeftAdmin:
      "エージェントのアカウント利用を停止していたチャンネルから、ゲストと他の組織の人が全員退出しました。再開するには、このエージェントのチャンネル設定でエージェントのアカウントをオンにしてください",
  },
  en: {
    channelOff: "This agent is turned off in this channel",
    dmOff: "This agent is not taking one-to-one conversations right now",
    agentInactive:
      "This agent is stopped right now. Contact the agent's manager, and write again once the emergency stop is lifted",
    agentDeleted: "This agent was deleted, so this task can't be started.",
    workspaceStopped:
      "A workspace owner emergency-stopped this workspace. It takes no new requests until the stop is lifted. Contact a workspace owner",
    channelUnbound:
      "This channel isn't connected to this agent yet. Ask an agent manager or a workspace owner to connect it on the agent's Slack page",
    emergencyStop: "An agent manager or an owner stopped this agent",
    channelNowPublic:
      "This channel is now public, so everyone who can use this agent can now see its {count} sessions from this channel in the web console.",
    agentAccountGuestPaused:
      "A guest or someone from another organization is in this channel, so tools here no longer use the agent's account. It stays paused until an agent manager or an owner turns it back on",
    agentAccountGuestPausedAdmin:
      "A guest or someone from another organization joined a channel, so the agent's account is paused there. It doesn't turn back on when they leave. To turn it back on, switch on the agent's account in this agent's channel settings",
    agentAccountGuestsLeftAdmin:
      "Every guest and everyone from another organization has left a channel where the agent's account was paused. To turn it back on, switch on the agent's account in this agent's channel settings",
  },
};
