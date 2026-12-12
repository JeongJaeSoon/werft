export const networkAccessKo = {
  "networkAccess.nav": "허용 주소",
  "networkAccess.title": "허용 주소",
  "networkAccess.description":
    "에이전트가 자격 증명 없이 닿아도 되는 주소입니다. 주소마다 워크스페이스 전체나 에이전트 하나에 허용합니다.",
  "networkAccess.add": "주소 더하기",
  "networkAccess.empty": "허용한 주소가 없습니다.",
  "networkAccess.filter": "주소로 찾기",
  "networkAccess.noMatch": "찾는 주소가 없습니다.",
  "networkAccess.scope.workspace": "워크스페이스 전체",
  "networkAccess.scope.agent": "에이전트: {name}",
  "networkAccess.private": "사설 주소",
  "networkAccess.createdBy": "더한 사람 {name} · {at}",
  "networkAccess.createdByUnknown": "알 수 없음",
  "networkAccess.added":
    "{address}을(를) 허용했습니다. 길게는 5초 뒤 새 연결부터 열립니다.",
  "networkAccess.remove": "빼기",
  "networkAccess.removeFor": "{address} 빼기",
  "networkAccess.removeTitle": "이 주소를 뺄까요?",
  "networkAccess.removeConsequence":
    "다음 새 연결부터 막히고, 이미 열린 연결은 30초 안에 끊깁니다.",
  "networkAccess.removed":
    "{address}을(를) 뺐습니다. 다음 새 연결부터 막히고, 열린 연결은 30초 안에 끊깁니다.",
  "networkAccess.form.title": "주소 더하기",
  "networkAccess.form.body":
    "정확한 이름이나 IP 주소 하나와 포트를 적습니다. 와일드카드, scheme, 경로는 받지 않습니다.",
  "networkAccess.form.host": "주소",
  "networkAccess.form.hostHint": "예: api.example.com",
  "networkAccess.form.port": "포트",
  "networkAccess.form.portHint": "비우면 443입니다.",
  "networkAccess.form.scope": "적용 범위",
  "networkAccess.form.submit": "더하기",
  "networkAccess.form.pending": "더하는 중…",
  "networkAccess.plaintext":
    "이 포트는 암호화되지 않은 연결에 자주 쓰입니다. 주고받는 내용이 보호되지 않을 수 있습니다.",
  "networkAccess.private.title": "사설 주소를 허용할까요?",
  "networkAccess.private.body":
    "이 주소는 사설 네트워크 주소입니다. 허용하면 이 에이전트가 내부 망에 있는 이 주소에 접속할 수 있습니다.",
  "networkAccess.private.confirm": "사설 주소 허용",
  "networkAccess.error.host_invalid":
    "주소는 정확한 이름이나 IP 주소 하나입니다. 와일드카드, scheme, 경로, 포트는 넣지 않습니다(포트는 따로 적습니다).",
  "networkAccess.error.credential_route_host":
    "이 주소와 포트로는 자격 증명이 실려 갑니다(모델 연결, MCP 서버, 패키지 레지스트리, 운영자의 자격 증명 목록). 에이전트는 그 길로만 닿으므로 허용 주소에 넣을 수 없습니다.",
  "networkAccess.error.address_not_allowed":
    "이 주소는 metadata, loopback, link-local 같은 열 수 없는 주소나 이 설치 자신의 주소로 풀립니다. 허용할 수 없습니다.",
  "networkAccess.error.unreachable":
    "이름이 풀리지 않았습니다. 아무것도 저장하지 않았습니다.",
  "networkAccess.error.installation_hosts_pending":
    "이 설치 자신의 주소를 아직 확인하는 중입니다. 잠시 뒤 다시 시도하세요. 아무것도 저장하지 않았습니다.",
  "networkAccess.error.installation_hosts_unavailable":
    "이 설치 자신의 주소를 읽지 못해 판정할 수 없습니다. 아무것도 저장하지 않았습니다.",
  "networkAccess.error.agent_not_found":
    "이 워크스페이스에 그 에이전트가 없습니다.",
  "networkAccess.error.web_session_required":
    "허용 주소는 콘솔에 로그인한 세션에서만 바꿀 수 있습니다.",
  "networkAccess.tab.allowed": "허용 주소",
  "networkAccess.tab.denied": "막힌 주소",
  "networkAccess.denied.description":
    "허용 주소에 없어 에이전트의 세션에서 막힌 주소입니다. 에이전트와 주소마다 한 줄이고, 최근에 막힌 것이 위에 옵니다. turn 수는 기록된 막힌 turn 수입니다. 같은 실행 시도에서 같은 주소가 5초 안에 다시 막히면 한 번만 기록됩니다. 주소와 포트만 남고, 감사 기록 보존 기간이 지나면 지워집니다.",
  "networkAccess.denied.empty": "막힌 주소가 없습니다.",
  "networkAccess.denied.noAgent": "에이전트 없는 세션",
  "networkAccess.denied.summary":
    "turn {count}개에서 막힘 · 처음 {first} · 마지막 {last}",
} as const;

export const networkAccessEn: Record<keyof typeof networkAccessKo, string> = {
  "networkAccess.nav": "Allowed addresses",
  "networkAccess.title": "Allowed addresses",
  "networkAccess.description":
    "Addresses agents may reach without a credential. Each one is allowed for the whole workspace or for one agent.",
  "networkAccess.add": "Add address",
  "networkAccess.empty": "No addresses are allowed.",
  "networkAccess.filter": "Find an address",
  "networkAccess.noMatch": "No address matches.",
  "networkAccess.scope.workspace": "Whole workspace",
  "networkAccess.scope.agent": "Agent: {name}",
  "networkAccess.private": "Private address",
  "networkAccess.createdBy": "Added by {name} · {at}",
  "networkAccess.createdByUnknown": "Unknown",
  "networkAccess.added":
    "Allowed {address}. New connections open within 5 seconds.",
  "networkAccess.remove": "Remove",
  "networkAccess.removeFor": "Remove {address}",
  "networkAccess.removeTitle": "Remove this address?",
  "networkAccess.removeConsequence":
    "New connections are blocked from the next one, and open connections close within 30 seconds.",
  "networkAccess.removed":
    "Removed {address}. New connections are blocked from the next one, and open connections close within 30 seconds.",
  "networkAccess.form.title": "Add address",
  "networkAccess.form.body":
    "Enter one exact name or IP address and a port. Wildcards, schemes and paths are not accepted.",
  "networkAccess.form.host": "Address",
  "networkAccess.form.hostHint": "For example: api.example.com",
  "networkAccess.form.port": "Port",
  "networkAccess.form.portHint": "Left empty, it is 443.",
  "networkAccess.form.scope": "Applies to",
  "networkAccess.form.submit": "Add",
  "networkAccess.form.pending": "Adding…",
  "networkAccess.plaintext":
    "This port is often used for unencrypted connections. Data sent over it may not be protected.",
  "networkAccess.private.title": "Allow a private address?",
  "networkAccess.private.body":
    "This is a private network address. If you allow it, this agent can connect to this address on your internal network.",
  "networkAccess.private.confirm": "Allow private address",
  "networkAccess.error.host_invalid":
    "An address is one exact name or IP address, with no wildcard, scheme, path or port (the port has its own field).",
  "networkAccess.error.credential_route_host":
    "A credential is carried to this address and port (a model connection, an MCP server, a package registry or the operator's credential list). Agents reach it only that way, so it cannot be an allowed address.",
  "networkAccess.error.address_not_allowed":
    "This address resolves to one that cannot be opened, such as a metadata, loopback or link-local address, or to this installation's own. It cannot be allowed.",
  "networkAccess.error.unreachable":
    "The name did not resolve. Nothing was saved.",
  "networkAccess.error.installation_hosts_pending":
    "This installation's own addresses are still being checked. Try again shortly. Nothing was saved.",
  "networkAccess.error.installation_hosts_unavailable":
    "This installation's own addresses could not be read, so the address cannot be judged. Nothing was saved.",
  "networkAccess.error.agent_not_found": "This workspace has no such agent.",
  "networkAccess.error.web_session_required":
    "Allowed addresses can be changed only from a signed-in console session.",
  "networkAccess.tab.allowed": "Allowed addresses",
  "networkAccess.tab.denied": "Refused addresses",
  "networkAccess.denied.description":
    "Addresses the agents' sessions were refused because they are not allowed, one line per agent and address, the latest refused first. The turn count is the number of recorded turns. When the same attempt is refused the same address again within 5 seconds, it is recorded once. Only the host and port are kept, and they go when the audit retention period ends.",
  "networkAccess.denied.empty": "No address was refused.",
  "networkAccess.denied.noAgent": "Session without an agent",
  "networkAccess.denied.summary":
    "Refused in {count} turns · first {first} · last {last}",
};

export const networkAccessJa: Record<keyof typeof networkAccessKo, string> = {
  "networkAccess.nav": "許可するアドレス",
  "networkAccess.title": "許可するアドレス",
  "networkAccess.description":
    "エージェントが認証情報なしで届いてよいアドレスです。アドレスごとに、ワークスペース全体かエージェント1つに許可します。",
  "networkAccess.add": "アドレスを追加",
  "networkAccess.empty": "許可したアドレスはありません。",
  "networkAccess.filter": "アドレスで探す",
  "networkAccess.noMatch": "該当するアドレスはありません。",
  "networkAccess.scope.workspace": "ワークスペース全体",
  "networkAccess.scope.agent": "エージェント: {name}",
  "networkAccess.private": "プライベートアドレス",
  "networkAccess.createdBy": "追加した人 {name} · {at}",
  "networkAccess.createdByUnknown": "不明",
  "networkAccess.added":
    "{address} を許可しました。長くても5秒後の新しい接続から開きます。",
  "networkAccess.remove": "外す",
  "networkAccess.removeFor": "{address} を外す",
  "networkAccess.removeTitle": "このアドレスを外しますか?",
  "networkAccess.removeConsequence":
    "次の新しい接続から遮断され、すでに開いている接続は30秒以内に切れます。",
  "networkAccess.removed":
    "{address} を外しました。次の新しい接続から遮断され、開いている接続は30秒以内に切れます。",
  "networkAccess.form.title": "アドレスを追加",
  "networkAccess.form.body":
    "正確な名前か IP アドレス1つとポートを入力します。ワイルドカード、scheme、パスは受け付けません。",
  "networkAccess.form.host": "アドレス",
  "networkAccess.form.hostHint": "例: api.example.com",
  "networkAccess.form.port": "ポート",
  "networkAccess.form.portHint": "空欄なら443です。",
  "networkAccess.form.scope": "適用範囲",
  "networkAccess.form.submit": "追加",
  "networkAccess.form.pending": "追加しています…",
  "networkAccess.plaintext":
    "このポートは暗号化されていない接続によく使われます。やり取りする内容が保護されない場合があります。",
  "networkAccess.private.title": "プライベートアドレスを許可しますか？",
  "networkAccess.private.body":
    "このアドレスはプライベートネットワークのアドレスです。許可すると、このエージェントは内部ネットワーク上のこのアドレスに接続できます。",
  "networkAccess.private.confirm": "プライベートアドレスを許可",
  "networkAccess.error.host_invalid":
    "アドレスは正確な名前か IP アドレス1つです。ワイルドカード、scheme、パス、ポートは入れません(ポートは別の欄に入力します)。",
  "networkAccess.error.credential_route_host":
    "このアドレスとポートには認証情報が付いて送られます(モデル接続、MCP サーバー、パッケージレジストリ、運用者の認証情報リスト)。エージェントはその経路でだけ届くため、許可するアドレスにはできません。",
  "networkAccess.error.address_not_allowed":
    "このアドレスは metadata、loopback、link-local など開けないアドレスか、このインストール自身のアドレスに解決されます。許可できません。",
  "networkAccess.error.unreachable":
    "名前が解決できませんでした。何も保存していません。",
  "networkAccess.error.installation_hosts_pending":
    "このインストール自身のアドレスをまだ確認しています。しばらくしてからもう一度試してください。何も保存していません。",
  "networkAccess.error.installation_hosts_unavailable":
    "このインストール自身のアドレスを読めないため、判定できません。何も保存していません。",
  "networkAccess.error.agent_not_found":
    "このワークスペースにそのエージェントはありません。",
  "networkAccess.error.web_session_required":
    "許可するアドレスは、コンソールにログインしたセッションからだけ変更できます。",
  "networkAccess.tab.allowed": "許可するアドレス",
  "networkAccess.tab.denied": "拒否されたアドレス",
  "networkAccess.denied.description":
    "許可されていないため、エージェントのセッションで拒否されたアドレスです。エージェントとアドレスごとに 1 行で、最近拒否されたものが上に来ます。ターン数は記録されたターンの数です。同じ実行の試行で同じアドレスが 5 秒以内にもう一度拒否された場合、記録は 1 回だけです。ホストとポートだけが残り、監査記録の保存期間が過ぎると削除されます。",
  "networkAccess.denied.empty": "拒否されたアドレスはありません。",
  "networkAccess.denied.noAgent": "エージェントのないセッション",
  "networkAccess.denied.summary":
    "{count} 回のターンで拒否 · 最初 {first} · 最後 {last}",
};
