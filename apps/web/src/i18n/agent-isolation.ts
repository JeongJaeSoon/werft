export const agentIsolationKo = {
  "agent.isolation.title": "실행 격리 수준",
  "agent.isolation.description":
    "에이전트가 할 수 있는 일은 바꾸지 않습니다. 실행 칸을 서버와 얼마나 단단히 떼어 놓을지만 정합니다.",
  "agent.isolation.reduced": "가벼움 · 컨테이너",
  "agent.isolation.reduced.hint":
    "서버의 커널을 함께 씁니다. 표준보다 덜 단단히 가둡니다.",
  "agent.isolation.standard": "표준 · gVisor",
  "agent.isolation.standard.hint":
    "gVisor가 시스템 호출을 중간에서 처리합니다.",
  "agent.isolation.highest": "전용 VM · Kata",
  "agent.isolation.highest.hint":
    "별도 커널을 쓰는 가상 머신에서 실행합니다. 별도 서버와 추가 메모리를 사용합니다.",
  "agent.isolation.belowLowest":
    "이 설치가 허용하는 가장 낮은 수준보다 낮습니다.",
  "agent.isolation.unavailable":
    "이 설치에는 전용 VM이 준비되어 있지 않습니다.",
  "agent.isolation.lower": "낮추기",
  "agent.isolation.lowerTitle": "실행 격리 수준을 ‘{level}’로 낮출까요?",
  "agent.isolation.lowerToReduced":
    "실행 칸이 서버의 커널을 함께 쓰게 되어 지금보다 덜 단단히 갇힙니다. 이미 실행 중인 작업은 끝날 때까지 그대로입니다.",
  "agent.isolation.lowerToStandard":
    "별도 커널을 쓰는 가상 머신을 더는 쓰지 않아 지금보다 덜 단단히 갇힙니다. 이미 실행 중인 작업은 끝날 때까지 그대로입니다.",
};
export const agentIsolationEn: Record<keyof typeof agentIsolationKo, string> = {
  "agent.isolation.title": "Execution isolation level",
  "agent.isolation.description":
    "This does not change what the agent can do. It only controls how closely its runtime is isolated from the server.",
  "agent.isolation.reduced": "Light · Container",
  "agent.isolation.reduced.hint":
    "Shares the server kernel. Isolates less tightly than Standard.",
  "agent.isolation.standard": "Standard · gVisor",
  "agent.isolation.standard.hint": "gVisor mediates system calls.",
  "agent.isolation.highest": "Dedicated VM · Kata",
  "agent.isolation.highest.hint":
    "Runs in a virtual machine with its own kernel. Uses separate nodes and extra memory.",
  "agent.isolation.belowLowest":
    "This is below the lowest level this installation allows.",
  "agent.isolation.unavailable":
    "This installation has no dedicated VM set up.",
  "agent.isolation.lower": "Lower",
  "agent.isolation.lowerTitle":
    "Lower the execution isolation level to {level}?",
  "agent.isolation.lowerToReduced":
    "The runtime will share the server kernel, so it is isolated less tightly than now. Work already running stays as it is until it ends.",
  "agent.isolation.lowerToStandard":
    "The runtime will no longer be a virtual machine with its own kernel, so it is isolated less tightly than now. Work already running stays as it is until it ends.",
};
export const agentIsolationJa: Record<keyof typeof agentIsolationKo, string> = {
  "agent.isolation.title": "実行の分離レベル",
  "agent.isolation.description":
    "エージェントができることは変わりません。実行環境をサーバーからどの程度分離するかだけを決めます。",
  "agent.isolation.reduced": "軽量 · コンテナ",
  "agent.isolation.reduced.hint":
    "サーバーのカーネルを共有します。標準より弱く隔離します。",
  "agent.isolation.standard": "標準 · gVisor",
  "agent.isolation.standard.hint": "gVisor がシステムコールを仲介します。",
  "agent.isolation.highest": "専用VM · Kata",
  "agent.isolation.highest.hint":
    "独自のカーネルを持つ仮想マシンで実行します。専用ノードと追加メモリを使用します。",
  "agent.isolation.belowLowest":
    "このインストールが許可する最低レベルを下回っています。",
  "agent.isolation.unavailable":
    "このインストールには専用VMが用意されていません。",
  "agent.isolation.lower": "下げる",
  "agent.isolation.lowerTitle": "実行の分離レベルを「{level}」に下げますか？",
  "agent.isolation.lowerToReduced":
    "実行環境がサーバーのカーネルを共有するため、今より弱い隔離になります。実行中の作業は終わるまでそのままです。",
  "agent.isolation.lowerToStandard":
    "独自のカーネルを持つ仮想マシンを使わなくなるため、今より弱い隔離になります。実行中の作業は終わるまでそのままです。",
};
