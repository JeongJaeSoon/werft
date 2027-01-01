/**
 * Who can use an agent, on its permissions tab. "Public" and "private" are
 * kept for Slack channels, so neither value is named with them.
 */
export const agentUsageKo = {
  "agentUsage.title": "에이전트 멤버",
  "agentUsage.workspace": "워크스페이스 모두",
  "agentUsage.chosen": "선택한 팀만",
  "agentUsage.teams": "선택한 팀",
  "agentUsage.teamsRequired": "팀을 하나 이상 고르세요.",
  "agentUsage.teamsNone": "고를 수 있는 팀이 없습니다.",
  "agentUsage.note":
    "담당 팀, 에이전트 관리자, 오너는 늘 쓸 수 있습니다. 비용은 이 에이전트의 월 예산에서 나갑니다.",
  "agentUsage.save": "저장",
  "agentUsage.confirmTitle": "에이전트 멤버를 바꿀까요?",
  "agentUsage.confirm":
    "이 사람들이 공개 채널, DM, Werft 웹, 비공개 채널(그 채널 멤버일 때)에서 이 에이전트를 부르고, 공개 채널 세션을 웹에서 봅니다. 비용은 이 에이전트의 월 예산에서 나갑니다.",
  "agentUsage.confirmNarrow":
    "선택한 팀 밖의 사람이 시킨 일은 돌던 중이라도 멈추고, 그 사람은 새로 부르거나 입력할 수 없습니다. 다른 사람이 시킨 일은 계속됩니다.",
  "agentUsage.confirmKeeps":
    "담당 팀, 에이전트 관리자, 오너는 계속 쓸 수 있습니다.",
  "agentUsage.channelsNarrowed":
    "채널에 있어도 고른 팀 밖의 사람은 이 에이전트를 쓰지 못합니다. 담당 팀, 에이전트 관리자, 오너는 늘 쓸 수 있습니다.",
  "agentUsage.saved": "에이전트 멤버를 저장했습니다.",
  "agentUsage.conflict":
    "다른 사람이 먼저 바꿨습니다. 새로 읽은 값을 확인하고 다시 저장하세요.",
  "agentUsage.notAllowed": "내가 속한 팀만 더할 수 있습니다",
  "agentUsage.teamGone":
    "고른 팀 가운데 없어진 팀이 있어 팀 목록을 다시 읽었습니다.",
} as const;

export const agentUsageEn: Record<keyof typeof agentUsageKo, string> = {
  "agentUsage.title": "Agent members",
  "agentUsage.workspace": "Everyone in the workspace",
  "agentUsage.chosen": "Selected teams only",
  "agentUsage.teams": "Selected teams",
  "agentUsage.teamsRequired": "Choose at least one team.",
  "agentUsage.teamsNone": "There are no teams you can choose.",
  "agentUsage.note":
    "The responsible team, agent managers and owners can always use it. Costs come from this agent's monthly budget.",
  "agentUsage.save": "Save",
  "agentUsage.confirmTitle": "Change this agent's members?",
  "agentUsage.confirm":
    "These people can call this agent in public channels, DMs, the Werft web app and private channels they are in, and can see its public-channel sessions on the web. Costs come from this agent's monthly budget.",
  "agentUsage.confirmNarrow":
    "Work asked for by people outside the selected teams stops, even while it is running, and they can no longer call this agent or send it input. Work asked for by anyone else goes on.",
  "agentUsage.confirmKeeps":
    "The responsible team, agent managers and owners can still use it.",
  "agentUsage.channelsNarrowed":
    "Being in a channel is not enough: people outside the selected teams cannot use this agent. The responsible team, agent managers and owners always can.",
  "agentUsage.saved": "Saved this agent's members.",
  "agentUsage.conflict":
    "Someone else changed this first. Check the values just read and save again.",
  "agentUsage.notAllowed": "You can add only teams you are in",
  "agentUsage.teamGone":
    "One of the chosen teams no longer exists, so the team list was read again.",
};

export const agentUsageJa: Record<keyof typeof agentUsageKo, string> = {
  "agentUsage.title": "エージェントメンバー",
  "agentUsage.workspace": "ワークスペースの全員",
  "agentUsage.chosen": "選択したチームのみ",
  "agentUsage.teams": "選択したチーム",
  "agentUsage.teamsRequired": "チームを1つ以上選んでください。",
  "agentUsage.teamsNone": "選べるチームがありません。",
  "agentUsage.note":
    "担当チーム、エージェント管理者、オーナーはいつでも使えます。費用はこのエージェントの月間予算から出ます。",
  "agentUsage.save": "保存",
  "agentUsage.confirmTitle": "エージェントメンバーを変更しますか？",
  "agentUsage.confirm":
    "この人たちは公開チャンネル、DM、Werft ウェブ、メンバーである非公開チャンネルでこのエージェントを呼び出し、公開チャンネルのセッションをウェブで見られます。費用はこのエージェントの月間予算から出ます。",
  "agentUsage.confirmNarrow":
    "選択したチーム以外の人が頼んだ作業は実行中でも停止し、その人は新しく呼び出したり入力したりできなくなります。ほかの人が頼んだ作業は続きます。",
  "agentUsage.confirmKeeps":
    "担当チーム、エージェント管理者、オーナーは引き続き使えます。",
  "agentUsage.channelsNarrowed":
    "チャンネルにいても、選択したチーム以外の人はこのエージェントを使えません。担当チーム、エージェント管理者、オーナーはいつでも使えます。",
  "agentUsage.saved": "エージェントメンバーを保存しました。",
  "agentUsage.conflict":
    "ほかの人が先に変更しました。読み直した値を確認して、もう一度保存してください。",
  "agentUsage.notAllowed": "自分が所属するチームのみ追加できます",
  "agentUsage.teamGone":
    "選んだチームの中に削除されたものがあるため、チーム一覧を読み直しました。",
};
