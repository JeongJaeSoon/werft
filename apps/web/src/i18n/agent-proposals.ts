export const agentProposalsKo = {
  "agent.proposals.goal": "할 일",
  "agent.proposals.doneWhen": "끝났다고 볼 때",
  "agent.proposals.startNote": "시작하면 내가 요청자가 되고 세션이 열립니다.",
  "agent.conversations.proposal.start.withheld":
    "이 대화를 볼 수 있는 사람만 시작할 수 있습니다.",
};

export const agentProposalsEn: Record<keyof typeof agentProposalsKo, string> = {
  "agent.proposals.goal": "Task",
  "agent.proposals.doneWhen": "Done when",
  "agent.proposals.startNote":
    "Starting makes you the requester and opens a session.",
  "agent.conversations.proposal.start.withheld":
    "Only people who can see this conversation can start it.",
};

export const agentProposalsJa: Record<keyof typeof agentProposalsKo, string> = {
  "agent.proposals.goal": "やること",
  "agent.proposals.doneWhen": "完了とみなす条件",
  "agent.proposals.startNote":
    "開始するとあなたが依頼者になり、セッションが開きます。",
  "agent.conversations.proposal.start.withheld":
    "この会話を見られる人だけが開始できます。",
};
