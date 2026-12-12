export const agentAccessKo = {
  "agent.tabs.access": "접근",
  "agentAccess.activity.mcp": "MCP 설정 저장",
  "agentAccess.activity.summary":
    "서버 {server} · 도구 {tools} · 자격 증명 {refs}",
  "agentAccess.activity.before": "이전",
  "agentAccess.activity.after": "이후",
  "agentAccess.activity.none": "없음",
  "agentAccess.activity.first": "처음 저장",
  "agentEgress.allowed.title": "허용 주소",
  "agentEgress.allowed.description":
    "이 에이전트가 자격 증명 없이 닿을 수 있는 주소입니다. 워크스페이스 관리자가 설정의 허용 주소에서 바꿉니다.",
  "agentEgress.allowed.empty": "이 에이전트에 허용된 주소가 없습니다.",
  "agentEgress.scope.workspace": "워크스페이스 전체",
  "agentEgress.scope.agent": "이 에이전트만",
  "agentEgress.private": "사설 주소",
  "agentEgress.denied.title": "막힌 주소",
  "agentEgress.denied.description":
    "허용 주소에 없어 이 에이전트의 세션에서 막힌 주소입니다. turn 수는 기록된 막힌 turn 수입니다. 같은 실행 시도에서 같은 주소가 5초 안에 다시 막히면 한 번만 기록됩니다. 주소와 포트만 남고, 감사 기록 보존 기간이 지나면 지워집니다.",
  "agentEgress.denied.empty": "막힌 주소가 없습니다.",
  "agentEgress.denied.summary":
    "turn {count}개에서 막힘 · 처음 {first} · 마지막 {last}",
} as const;

export const agentAccessEn: Record<keyof typeof agentAccessKo, string> = {
  "agent.tabs.access": "Access",
  "agentAccess.activity.mcp": "MCP settings saved",
  "agentAccess.activity.summary":
    "Server {server} · tools {tools} · credentials {refs}",
  "agentAccess.activity.before": "Before",
  "agentAccess.activity.after": "After",
  "agentAccess.activity.none": "none",
  "agentAccess.activity.first": "First save",
  "agentEgress.allowed.title": "Allowed addresses",
  "agentEgress.allowed.description":
    "The addresses this agent may reach without a credential. Workspace admins change them under Allowed addresses in settings.",
  "agentEgress.allowed.empty": "No address is allowed for this agent.",
  "agentEgress.scope.workspace": "Whole workspace",
  "agentEgress.scope.agent": "This agent only",
  "agentEgress.private": "Private address",
  "agentEgress.denied.title": "Refused addresses",
  "agentEgress.denied.description":
    "Addresses this agent's sessions were refused because they are not allowed. The turn count is the number of recorded turns. When the same attempt is refused the same address again within 5 seconds, it is recorded once. Only the host and port are kept, and they go when the audit retention period ends.",
  "agentEgress.denied.empty": "No address was refused.",
  "agentEgress.denied.summary":
    "Refused in {count} turns · first {first} · last {last}",
};

export const agentAccessJa: Record<keyof typeof agentAccessKo, string> = {
  "agent.tabs.access": "アクセス",
  "agentAccess.activity.mcp": "MCP設定を保存",
  "agentAccess.activity.summary":
    "サーバー {server} · ツール {tools} · 認証情報 {refs}",
  "agentAccess.activity.before": "変更前",
  "agentAccess.activity.after": "変更後",
  "agentAccess.activity.none": "なし",
  "agentAccess.activity.first": "初回の保存",
  "agentEgress.allowed.title": "許可するアドレス",
  "agentEgress.allowed.description":
    "このエージェントが認証情報なしで接続できるアドレスです。ワークスペースの管理者が設定の「許可するアドレス」で変更します。",
  "agentEgress.allowed.empty":
    "このエージェントに許可したアドレスはありません。",
  "agentEgress.scope.workspace": "ワークスペース全体",
  "agentEgress.scope.agent": "このエージェントのみ",
  "agentEgress.private": "プライベートアドレス",
  "agentEgress.denied.title": "拒否されたアドレス",
  "agentEgress.denied.description":
    "許可されていないため、このエージェントのセッションで拒否されたアドレスです。ターン数は記録されたターンの数です。同じ実行の試行で同じアドレスが 5 秒以内にもう一度拒否された場合、記録は 1 回だけです。ホストとポートだけが残り、監査記録の保存期間が過ぎると削除されます。",
  "agentEgress.denied.empty": "拒否されたアドレスはありません。",
  "agentEgress.denied.summary":
    "{count} 回のターンで拒否 · 最初 {first} · 最後 {last}",
};
