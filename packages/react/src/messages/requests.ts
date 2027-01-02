/** A request that waits for a person, wherever its line is drawn. */
export const requestsKo = {
  "request.title": "{target} {verb}",
  "request.waiting": "기다리는 요청 {count}개",
  "request.until": "{at}까지",
  "request.deny": "거절: {request}",
  "request.allow": "허용: {request}",
  "request.direct": "고르거나 직접 답을 쓰세요",
  "request.directOnly": "답을 쓰세요",
  "request.previous": "이전 요청",
  "request.next": "다음 요청",
  "request.arrived": "새 요청: {request}",
  "request.left": "{minutes}분 남음",
  "request.allowMore": "다른 허용 방법",
  "request.allowOnce": "이번만 허용",
  "request.allowSession": "이 세션 동안 모두 허용: {rules}",
  "request.rule.startingWith": "앞부분이 {start}인 명령",
  "request.rule.command": "{command} 명령",
  "request.rule.within": "{tool}({within})",
  "request.confirm.asks": "MCP 서버 {server}의 확인 요청",
  "request.confirm.account": "계정",
  "request.confirm.account.workspace": "워크스페이스 계정",
  "request.confirm.account.agent": "에이전트 계정",
  "request.confirm.account.user": "개인 계정",
  "request.confirm.reach.workspace":
    "늘 허용하면 이 계정을 쓰는 모든 에이전트에 적용됩니다.",
  "request.confirm.reach.agent":
    "늘 허용하면 이 에이전트의 모든 세션에 적용됩니다.",
  "request.confirm.reach.user":
    "늘 허용하면 이 계정을 쓰는 모든 세션에 적용됩니다.",
  "request.confirm.who.workspace":
    "늘 허용은 워크스페이스 오너만 할 수 있습니다.",
  "request.confirm.who.agent":
    "늘 허용은 에이전트 관리자와 워크스페이스 오너만 할 수 있습니다.",
  "request.confirm.who.user": "늘 허용은 이 계정의 본인만 할 수 있습니다.",
  "request.confirm.days":
    "{days}일 뒤에 끝나며, 이 기간은 Google의 규칙입니다.",
  "request.confirm.unknown":
    "이 서버의 선택지는 한 번만 허용하는지 알 수 없어 모두 늘 허용으로 봅니다.",
  "request.alreadyAllowed": "이미 허용된 요청입니다.",
  "request.alreadyAllowedSession": "이미 이 세션 동안 허용된 요청입니다.",
  "request.alreadyDenied": "이미 거절된 요청입니다.",
  "request.alreadyAnswered": "이미 답한 요청입니다.",
  "request.settled.allowed": "허용함",
  "request.settled.allowedSession": "이 세션 동안 허용함",
  "request.settled.notRun": "허용했지만 권한이 바뀌어 실행하지 않음",
  "request.settled.denied": "거절함",
  "request.settled.answered": "답함",
  "request.settled.cancelled": "취소됨",
  "request.settled.besideDenied": "함께 기다리던 요청이 거절됨",
  "request.settled.typed": "직접 입력",
} as const;
type RequestsKey = keyof typeof requestsKo;

export const requestsEn: Readonly<Record<RequestsKey, string>> = {
  "request.title": "{verb}: {target}",
  "request.waiting": "{count} requests waiting",
  "request.until": "Until {at}",
  "request.deny": "Deny: {request}",
  "request.allow": "Allow: {request}",
  "request.direct": "Pick one or type an answer",
  "request.directOnly": "Type an answer",
  "request.previous": "Previous request",
  "request.next": "Next request",
  "request.arrived": "New request: {request}",
  "request.left": "{minutes} min left",
  "request.allowMore": "Other ways to allow",
  "request.allowOnce": "Allow this once",
  "request.allowSession": "Always allow in this session: {rules}",
  "request.rule.startingWith": "commands that start with {start}",
  "request.rule.command": "the command {command}",
  "request.rule.within": "{tool} ({within})",
  "request.confirm.asks": "The MCP server {server} asks you to confirm",
  "request.confirm.account": "Account",
  "request.confirm.account.workspace": "Workspace account",
  "request.confirm.account.agent": "Agent account",
  "request.confirm.account.user": "Personal account",
  "request.confirm.reach.workspace":
    "Always allowing applies to every agent that uses this account.",
  "request.confirm.reach.agent":
    "Always allowing applies to every session of this agent.",
  "request.confirm.reach.user":
    "Always allowing applies to every session that uses this account.",
  "request.confirm.who.workspace": "Only a workspace owner can always allow.",
  "request.confirm.who.agent":
    "Only an agent manager or a workspace owner can always allow.",
  "request.confirm.who.user":
    "Only the person this account belongs to can always allow.",
  "request.confirm.days": "It lasts {days} days, which is Google's rule.",
  "request.confirm.unknown":
    "Werft cannot tell whether an option of this server is for one call only, so it treats each as always allowing.",
  "request.alreadyAllowed": "This request was already allowed.",
  "request.alreadyAllowedSession":
    "This request was already allowed for the session.",
  "request.alreadyDenied": "This request was already denied.",
  "request.alreadyAnswered": "This request was already answered.",
  "request.settled.allowed": "Allowed",
  "request.settled.allowedSession": "Allowed for this session",
  "request.settled.notRun": "Allowed, but not run: permissions changed",
  "request.settled.denied": "Denied",
  "request.settled.answered": "Answered",
  "request.settled.cancelled": "Cancelled",
  "request.settled.besideDenied": "a request waiting beside it was denied",
  "request.settled.typed": "typed answer",
};

export const requestsJa: Readonly<Record<RequestsKey, string>> = {
  "request.title": "{verb}: {target}",
  "request.waiting": "待っているリクエスト {count}件",
  "request.until": "{at}まで",
  "request.deny": "拒否: {request}",
  "request.allow": "許可: {request}",
  "request.direct": "選ぶか、直接回答を入力",
  "request.directOnly": "回答を入力",
  "request.previous": "前のリクエスト",
  "request.next": "次のリクエスト",
  "request.arrived": "新しいリクエスト: {request}",
  "request.left": "残り{minutes}分",
  "request.allowMore": "ほかの許可方法",
  "request.allowOnce": "今回だけ許可",
  "request.allowSession": "このセッション中はすべて許可: {rules}",
  "request.rule.startingWith": "{start} で始まるコマンド",
  "request.rule.command": "{command} コマンド",
  "request.rule.within": "{tool}({within})",
  "request.confirm.asks": "MCPサーバー {server} からの確認",
  "request.confirm.account": "アカウント",
  "request.confirm.account.workspace": "ワークスペースのアカウント",
  "request.confirm.account.agent": "エージェントのアカウント",
  "request.confirm.account.user": "個人アカウント",
  "request.confirm.reach.workspace":
    "常に許可すると、このアカウントを使うすべてのエージェントに適用されます。",
  "request.confirm.reach.agent":
    "常に許可すると、このエージェントのすべてのセッションに適用されます。",
  "request.confirm.reach.user":
    "常に許可すると、このアカウントを使うすべてのセッションに適用されます。",
  "request.confirm.who.workspace":
    "常に許可できるのはワークスペースオーナーだけです。",
  "request.confirm.who.agent":
    "常に許可できるのはエージェント管理者とワークスペースオーナーだけです。",
  "request.confirm.who.user":
    "常に許可できるのはこのアカウントの本人だけです。",
  "request.confirm.days": "{days}日後に終わり、この期間はGoogleの規則です。",
  "request.confirm.unknown":
    "このサーバーの選択肢は今回だけの許可かどうか分からないため、すべて常に許可として扱います。",
  "request.alreadyAllowed": "すでに許可されたリクエストです。",
  "request.alreadyAllowedSession":
    "すでにこのセッション中は許可されたリクエストです。",
  "request.alreadyDenied": "すでに拒否されたリクエストです。",
  "request.alreadyAnswered": "すでに回答されたリクエストです。",
  "request.settled.allowed": "許可しました",
  "request.settled.allowedSession": "このセッション中は許可しました",
  "request.settled.notRun":
    "許可しましたが、権限が変わったため実行していません",
  "request.settled.denied": "拒否しました",
  "request.settled.answered": "回答しました",
  "request.settled.cancelled": "キャンセル",
  "request.settled.besideDenied": "一緒に待っていたリクエストが拒否されました",
  "request.settled.typed": "直接入力",
};
