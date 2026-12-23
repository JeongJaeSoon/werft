export const usingAgentsKo = {
  "usingAgents.title": "쓰는 에이전트",
  "usingAgents.all": "모든 에이전트",
  "usingAgents.none": "없음",
  "usingAgents.more": "외 {count}개",
  "usingAgents.losing": "쓸 수 없게 되는 에이전트: {names}",
  "usingAgents.losingMore": "쓸 수 없게 되는 에이전트: {names} 외 {count}개",
  "usingAgents.losingNone": "쓸 수 없게 되는 에이전트가 없습니다.",
} as const;

export const usingAgentsEn = {
  "usingAgents.title": "Used by",
  "usingAgents.all": "Every agent",
  "usingAgents.none": "None",
  "usingAgents.more": "+{count}",
  "usingAgents.losing": "Agents that lose it: {names}",
  "usingAgents.losingMore": "Agents that lose it: {names} and {count} more",
  "usingAgents.losingNone": "No agent loses it.",
} as const satisfies Record<keyof typeof usingAgentsKo, string>;

export const usingAgentsJa = {
  "usingAgents.title": "使用しているエージェント",
  "usingAgents.all": "すべてのエージェント",
  "usingAgents.none": "なし",
  "usingAgents.more": "ほか{count}",
  "usingAgents.losing": "使えなくなるエージェント: {names}",
  "usingAgents.losingMore": "使えなくなるエージェント: {names} ほか{count}",
  "usingAgents.losingNone": "使えなくなるエージェントはありません。",
} as const satisfies Record<keyof typeof usingAgentsKo, string>;
