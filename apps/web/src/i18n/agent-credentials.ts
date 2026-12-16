export const agentCredentialsKo = {
  "agent.credentials.title": "자격 증명 연결",
  "agent.credentials.intro":
    "위 에이전트 설정이 필요하다고 적은 자격 증명의 이름을 이 에이전트에 연결합니다. 연결되지 않은 이름이 있으면 그 설정을 쓸 수 없고 새 세션도 시작하지 않습니다. 여기서는 이름만 다루고 값은 다루지 않습니다.",
  "agent.credentials.unboundList": "연결되지 않은 자격",
  "agent.credentials.boundList": "연결된 자격",
  "agent.credentials.neededToActivate": "설정을 쓰려면 필요 · 연결 안 됨",
  "agent.credentials.namedByCard": "에이전트 설정이 씀 · 연결 안 됨",
  "agent.credentials.empty": "아직 연결된 자격이 없습니다.",
  "agent.credentials.noneNamed":
    "에이전트 설정이 쓰는 자격이 없어 연결할 것이 없습니다.",
  "agent.credentials.running": "실행 중인 세션 {count}개",
  "agent.credentials.bind": "연결",
  "agent.credentials.bindFor": "{name} 연결",
  "agent.credentials.bound": "{name}을(를) 연결했습니다.",
  "agent.credentials.alreadyBound": "{name}은(는) 이미 연결되어 있습니다.",
  "agent.credentials.inUse":
    "이 자격 이름은 이미 다른 곳(에이전트 또는 Slack 앱 연결)에 묶여 있어 쓸 수 없습니다. 다른 이름을 고르세요.",
  "agent.credentials.revoke": "연결 해제",
  "agent.credentials.revokeFor": "{name} 연결 해제",
  "agent.credentials.revokeTitle": "{name}의 연결을 해제할까요?",
  "agent.credentials.revokeConsequence":
    "이 이름을 쓰는 릴리스는 다음 세션부터 시작하지 못하고, 실행 중인 세션도 다음 메시지부터 막힙니다. 원격 MCP 호출은 30초 안에 끊기지만 이미 보낸 호출은 끝까지 실행되니, 값 자체는 외부 서비스에서 폐기하세요.",
  "agent.credentials.revokeRunning":
    "지금 실행 중인 세션이 {count}개 있습니다.",
  "agent.credentials.revoked": "{name}의 연결을 해제했습니다.",
  "agent.unbound.title": "연결되지 않은 자격이 있어 이 설정을 쓰지 못했습니다",
  "agent.unbound.body":
    "이 릴리스가 쓰는 자격 증명 {names}이(가) 에이전트에 연결되어 있지 않습니다. 자격 증명 연결에서 연결한 뒤 다시 시도하세요.",
  "agent.unbound.bodyUnnamed":
    "이 릴리스가 쓰는 자격 증명 중 연결되지 않은 것이 있습니다. 자격 증명 연결에서 연결한 뒤 다시 시도하세요.",
  "agent.unbound.go": "자격 증명 연결로 가기",
  "agent.packages.title": "패키지 레지스트리",
  "agent.packages.description":
    "켜면 이 에이전트의 세션이 공개 npm·RubyGems·Go·PyPI 레지스트리에서 패키지를 받습니다. 끄면 다음 요청부터 거절합니다.",
  "agent.packages.switch": "공개 레지스트리에서 받기",
  "agent.packages.newDefault": "새 에이전트 기본: 꺼짐",
  "agent.packages.on": "켜짐",
  "agent.packages.off": "꺼짐",
};

export const agentCredentialsEn: Record<
  keyof typeof agentCredentialsKo,
  string
> = {
  "agent.credentials.title": "Credentials",
  "agent.credentials.intro":
    "Connect the credential names the agent settings above list to this agent. While a listed name is unconnected, those settings cannot be used and no new session starts. Only names are handled here, never values.",
  "agent.credentials.unboundList": "Not connected",
  "agent.credentials.boundList": "Connected",
  "agent.credentials.neededToActivate":
    "Needed to use the settings · not connected",
  "agent.credentials.namedByCard":
    "Named by the agent settings · not connected",
  "agent.credentials.empty": "No credentials connected yet.",
  "agent.credentials.noneNamed":
    "The agent settings name no credentials, so there is nothing to connect.",
  "agent.credentials.running": "{count} running sessions",
  "agent.credentials.bind": "Connect",
  "agent.credentials.bindFor": "Connect {name}",
  "agent.credentials.bound": "Connected {name}.",
  "agent.credentials.alreadyBound": "{name} was already connected.",
  "agent.credentials.inUse":
    "This credential name is already tied to something else (an agent or a Slack app connection). Pick another name.",
  "agent.credentials.revoke": "Disconnect",
  "agent.credentials.revokeFor": "Disconnect {name}",
  "agent.credentials.revokeTitle": "Disconnect {name}?",
  "agent.credentials.revokeConsequence":
    "Releases that name it will not start their next session, and running sessions take no further message. Remote MCP calls are cut within 30 seconds, but a call already sent still finishes; revoke the value itself at the external service.",
  "agent.credentials.revokeRunning": "{count} sessions are running now.",
  "agent.credentials.revoked": "Disconnected {name}.",
  "agent.unbound.title":
    "Could not use these settings: a credential is not connected",
  "agent.unbound.body":
    "This release uses {names}, which is not connected to the agent. Connect it under Credentials, then try again.",
  "agent.unbound.bodyUnnamed":
    "This release uses a credential that is not connected to the agent. Connect it under Credentials, then try again.",
  "agent.unbound.go": "Go to Credentials",
  "agent.packages.title": "Package registries",
  "agent.packages.description":
    "On, this agent's sessions fetch packages from the public npm, RubyGems, Go and PyPI registries. Off, the next request is refused.",
  "agent.packages.switch": "Fetch from public registries",
  "agent.packages.newDefault": "Default for new agents: off",
  "agent.packages.on": "On",
  "agent.packages.off": "Off",
};

export const agentCredentialsJa: Record<
  keyof typeof agentCredentialsKo,
  string
> = {
  "agent.credentials.title": "認証情報",
  "agent.credentials.intro":
    "上のエージェント設定が必要とする認証情報の名前を、このエージェントに接続します。未接続の名前がある間は、その設定を使えず、新しいセッションも開始しません。ここでは名前のみを扱い、値は扱いません。",
  "agent.credentials.unboundList": "未接続",
  "agent.credentials.boundList": "接続済み",
  "agent.credentials.neededToActivate": "設定を使うのに必要 · 未接続",
  "agent.credentials.namedByCard": "エージェント設定で指定 · 未接続",
  "agent.credentials.empty": "接続済みの認証情報はまだありません。",
  "agent.credentials.noneNamed":
    "エージェント設定で指定された認証情報がないため、接続するものはありません。",
  "agent.credentials.running": "実行中のセッション {count}件",
  "agent.credentials.bind": "接続",
  "agent.credentials.bindFor": "{name}を接続",
  "agent.credentials.bound": "{name}を接続しました。",
  "agent.credentials.alreadyBound": "{name}はすでに接続されています。",
  "agent.credentials.inUse":
    "この認証情報の名前は、すでにほかのもの（エージェントまたは Slack アプリ連携）に紐付いています。別の名前を選んでください。",
  "agent.credentials.revoke": "接続解除",
  "agent.credentials.revokeFor": "{name}の接続を解除",
  "agent.credentials.revokeTitle": "{name}の接続を解除しますか？",
  "agent.credentials.revokeConsequence":
    "この認証情報を使うリリースでは新しいセッションを開始できなくなり、実行中のセッションも次のメッセージから受け付けなくなります。リモート MCP 呼び出しは30秒以内に遮断されますが、送信済みの呼び出しは最後まで実行されます。認証情報そのものは外部サービスで失効させてください。",
  "agent.credentials.revokeRunning": "現在 {count}件のセッションが実行中です。",
  "agent.credentials.revoked": "{name}の接続を解除しました。",
  "agent.unbound.title":
    "この設定を使えませんでした: 認証情報が接続されていません",
  "agent.unbound.body":
    "このリリースは {names} を使いますが、エージェントに接続されていません。「認証情報」で接続してから、もう一度お試しください。",
  "agent.unbound.bodyUnnamed":
    "このリリースは、エージェントに接続されていない認証情報を使います。「認証情報」で接続してから、もう一度お試しください。",
  "agent.unbound.go": "認証情報へ移動",
  "agent.packages.title": "パッケージレジストリ",
  "agent.packages.description":
    "オンにすると、このエージェントのセッションが公開の npm・RubyGems・Go・PyPI レジストリからパッケージを取得します。オフにすると次のリクエストから拒否します。",
  "agent.packages.switch": "公開レジストリから取得",
  "agent.packages.newDefault": "新しいエージェントの既定: オフ",
  "agent.packages.on": "オン",
  "agent.packages.off": "オフ",
};
