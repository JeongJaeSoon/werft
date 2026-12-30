export const agentSpokeFirstKo = {
  "agent.spokeFirst":
    "지난 {days}일: 먼저 말함 {first}번, 사람이 답함 {answered}번, 조용히 시킴 {quieted}번",
};

export const agentSpokeFirstEn: Record<keyof typeof agentSpokeFirstKo, string> =
  {
    "agent.spokeFirst":
      "Last {days} days: spoke first {first}, answered by people {answered}, quieted {quieted}",
  };

export const agentSpokeFirstJa: Record<keyof typeof agentSpokeFirstKo, string> =
  {
    "agent.spokeFirst":
      "過去{days}日間: 自分から発言 {first}回、人が返信 {answered}回、静かにさせた {quieted}回",
  };
