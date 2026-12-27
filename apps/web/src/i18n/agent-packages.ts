export const agentPackagesKo = {
  "agent.packages.title": "패키지 레지스트리",
  "agent.packages.description":
    "켜면 이 에이전트의 세션이 공개 npm·RubyGems·Go·PyPI·crates.io·Maven Central 레지스트리에서 패키지를 받습니다. 끄면 다음 요청부터 거절합니다.",
  "agent.packages.switch": "공개 레지스트리에서 받기",
  "agent.packages.newDefault.on": "새 에이전트 기본: 켜짐",
  "agent.packages.newDefault.off": "새 에이전트 기본: 꺼짐",
  "agent.packages.on": "켜짐",
  "agent.packages.off": "꺼짐",
};

export const agentPackagesEn: Record<keyof typeof agentPackagesKo, string> = {
  "agent.packages.title": "Package registries",
  "agent.packages.description":
    "On, this agent's sessions fetch packages from the public npm, RubyGems, Go, PyPI, crates.io and Maven Central registries. Off, the next request is refused.",
  "agent.packages.switch": "Fetch from public registries",
  "agent.packages.newDefault.on": "Default for new agents: on",
  "agent.packages.newDefault.off": "Default for new agents: off",
  "agent.packages.on": "On",
  "agent.packages.off": "Off",
};

export const agentPackagesJa: Record<keyof typeof agentPackagesKo, string> = {
  "agent.packages.title": "パッケージレジストリ",
  "agent.packages.description":
    "オンにすると、このエージェントのセッションが公開の npm・RubyGems・Go・PyPI・crates.io・Maven Central レジストリからパッケージを取得します。オフにすると次のリクエストから拒否します。",
  "agent.packages.switch": "公開レジストリから取得",
  "agent.packages.newDefault.on": "新しいエージェントの既定: オン",
  "agent.packages.newDefault.off": "新しいエージェントの既定: オフ",
  "agent.packages.on": "オン",
  "agent.packages.off": "オフ",
};
