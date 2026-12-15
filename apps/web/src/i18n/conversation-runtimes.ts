/**
 * Settings > Workspace > Conversation runtimes: the seats that hold a token
 * to take conversation turns with, revoking one and removing a revoked one.
 */
export const conversationRuntimesKo = {
  "conversationRuntimes.nav": "대화 런타임",
  "conversationRuntimes.title": "대화 런타임",
  "conversationRuntimes.description":
    "대화 턴을 받아 가는 런타임 자리와 그 토큰입니다. 런타임은 뜰 때 스스로 등록해 토큰을 받고, 다시 뜨거나 내려가면 앞 토큰을 거둡니다. 토큰 값은 어디에도 보이지 않습니다.",
  "conversationRuntimes.listTitle": "런타임 자리 목록",
  "conversationRuntimes.empty": "등록된 런타임 자리가 없습니다.",
  "conversationRuntimes.emptyHint":
    "대화 런타임이 뜨면 스스로 등록해 여기에 보입니다.",
  "conversationRuntimes.envNotice":
    "API의 env 값에서 온 토큰이 있습니다. 런타임이 등록하기 전부터 쓰던 길입니다. 런타임을 등록하는 판으로 올리면 이 토큰은 더 쓰이지 않습니다.",
  "conversationRuntimes.state.live": "쓰는 중",
  "conversationRuntimes.state.revoked": "거둠",
  "conversationRuntimes.via.kubernetes": "등록 길: Kubernetes",
  "conversationRuntimes.via.socket": "등록 길: 소켓(Compose)",
  "conversationRuntimes.via.env": "등록 길: API의 env 값",
  "conversationRuntimes.createdAt": "등록한 때: {at}",
  "conversationRuntimes.lastUsedAt": "마지막으로 쓰인 때: {at}",
  "conversationRuntimes.neverUsed": "마지막으로 쓰인 때: 아직 쓰이지 않음",
  "conversationRuntimes.turnsAtOnce": "동시 턴 수: {count}",
  "conversationRuntimes.turnsAtOnceUnknown": "동시 턴 수: 아직 알리지 않음",
  "conversationRuntimes.heldTurns": "쥔 턴 수: {count}",
  "conversationRuntimes.revokedAt": "거둔 때: {at}",
  "conversationRuntimes.reason.reenrolled":
    "거둔 까닭: 같은 자리가 다시 등록함",
  "conversationRuntimes.reason.left": "거둔 까닭: 런타임이 내려가며 놓음",
  "conversationRuntimes.reason.operator": "거둔 까닭: 운영자가 거둠",
  "conversationRuntimes.reason.misuse": "거둔 까닭: 다른 프로세스가 써서 거둠",
  "conversationRuntimes.reason.envDropped": "거둔 까닭: API의 env 값에서 빠짐",
  "conversationRuntimes.reason.unknown": "거둔 까닭: 이 화면이 모르는 까닭",
  "conversationRuntimes.revoke": "거두기",
  "conversationRuntimes.revokeFor": "{seat} 자리 거두기",
  "conversationRuntimes.revokeTitle": "이 자리의 토큰을 거둘까요?",
  "conversationRuntimes.revokeConsequence":
    "이 토큰으로는 더 턴을 받지 못하고, 쥔 턴 {count}개는 끝납니다. 런타임은 곧 내려가고 같은 Pod·컨테이너로는 다시 등록되지 않습니다. 다시 돌리려면 그 Pod·컨테이너를 새로 띄우세요.",
  "conversationRuntimes.revokeEnvConsequence":
    "이 토큰으로는 더 턴을 받지 못하고, 쥔 턴 {count}개는 끝납니다. API를 다시 띄워도 같은 env 값은 살아나지 않아, 이 값을 쓰는 런타임은 턴을 받지 못합니다.",
  "conversationRuntimes.revoked":
    "{seat} 자리의 토큰을 거뒀습니다. 끝낸 턴은 {count}개입니다.",
  "conversationRuntimes.remove": "지우기",
  "conversationRuntimes.removeFor": "{seat} 자리 지우기",
  "conversationRuntimes.removeTitle": "이 자리를 목록에서 지울까요?",
  "conversationRuntimes.removeConsequence":
    "거둔 토큰의 줄을 목록에서 지웁니다. 거둔 일과 지운 일은 감사 기록에 남습니다.",
  "conversationRuntimes.removeHeld": "쥔 턴이 끝나면 지울 수 있습니다.",
  "conversationRuntimes.removed": "{seat} 자리를 목록에서 지웠습니다.",
  "conversationRuntimes.limitsLink": "대화 런타임 자리 보기",
} as const;

export const conversationRuntimesEn: Record<
  keyof typeof conversationRuntimesKo,
  string
> = {
  "conversationRuntimes.nav": "Conversation runtimes",
  "conversationRuntimes.title": "Conversation runtimes",
  "conversationRuntimes.description":
    "The runtime seats that take conversation turns, and their tokens. A runtime enrolls itself when it starts and gets a token; when it starts again or goes down, its earlier token is revoked. A token's value is never shown.",
  "conversationRuntimes.listTitle": "Runtime seats",
  "conversationRuntimes.empty": "No runtime seat is enrolled.",
  "conversationRuntimes.emptyHint":
    "A conversation runtime enrolls itself when it starts and shows here.",
  "conversationRuntimes.envNotice":
    "A token here comes from the API's env values: the way runtimes took turns before they enrolled. Once the runtime runs a version that enrolls, this token is no longer used.",
  "conversationRuntimes.state.live": "In use",
  "conversationRuntimes.state.revoked": "Revoked",
  "conversationRuntimes.via.kubernetes": "Enrolled through: Kubernetes",
  "conversationRuntimes.via.socket": "Enrolled through: socket (Compose)",
  "conversationRuntimes.via.env": "Enrolled through: the API's env values",
  "conversationRuntimes.createdAt": "Enrolled: {at}",
  "conversationRuntimes.lastUsedAt": "Last used: {at}",
  "conversationRuntimes.neverUsed": "Last used: not yet",
  "conversationRuntimes.turnsAtOnce": "Turns at once: {count}",
  "conversationRuntimes.turnsAtOnceUnknown": "Turns at once: not said yet",
  "conversationRuntimes.heldTurns": "Turns held: {count}",
  "conversationRuntimes.revokedAt": "Revoked: {at}",
  "conversationRuntimes.reason.reenrolled": "Why: the same seat enrolled again",
  "conversationRuntimes.reason.left":
    "Why: the runtime let it go on its way down",
  "conversationRuntimes.reason.operator": "Why: an operator revoked it",
  "conversationRuntimes.reason.misuse":
    "Why: another process used it, so it was revoked",
  "conversationRuntimes.reason.envDropped":
    "Why: the API's env values no longer name it",
  "conversationRuntimes.reason.unknown":
    "Why: a reason this page does not know",
  "conversationRuntimes.revoke": "Revoke",
  "conversationRuntimes.revokeFor": "Revoke seat {seat}",
  "conversationRuntimes.revokeTitle": "Revoke this seat's token?",
  "conversationRuntimes.revokeConsequence":
    "No turn is taken with this token again, and the {count} turns it holds end. The runtime goes down shortly and cannot enroll again from the same Pod or container. To run it again, start that Pod or container anew.",
  "conversationRuntimes.revokeEnvConsequence":
    "No turn is taken with this token again, and the {count} turns it holds end. Restarting the API does not bring the same env value back, so a runtime using it takes no turns.",
  "conversationRuntimes.revoked":
    "Revoked the token of seat {seat}. Turns ended: {count}.",
  "conversationRuntimes.remove": "Remove",
  "conversationRuntimes.removeFor": "Remove seat {seat}",
  "conversationRuntimes.removeTitle": "Remove this seat from the list?",
  "conversationRuntimes.removeConsequence":
    "The revoked token's row leaves the list. The revoke and the removal stay in the audit log.",
  "conversationRuntimes.removeHeld":
    "It can be removed once the turns it holds end.",
  "conversationRuntimes.removed": "Removed seat {seat} from the list.",
  "conversationRuntimes.limitsLink": "See the conversation runtime seats",
};

export const conversationRuntimesJa: Record<
  keyof typeof conversationRuntimesKo,
  string
> = {
  "conversationRuntimes.nav": "会話ランタイム",
  "conversationRuntimes.title": "会話ランタイム",
  "conversationRuntimes.description":
    "会話のターンを受け取るランタイムの席と、そのトークンです。ランタイムは起動時に自分で登録してトークンを受け取り、起動し直すか停止すると前のトークンを取り消します。トークンの値はどこにも表示しません。",
  "conversationRuntimes.listTitle": "ランタイムの席の一覧",
  "conversationRuntimes.empty": "登録されたランタイムの席はありません。",
  "conversationRuntimes.emptyHint":
    "会話ランタイムが起動すると自分で登録し、ここに表示されます。",
  "conversationRuntimes.envNotice":
    "API の env の値から来たトークンがあります。ランタイムが登録する前から使っていた経路です。ランタイムを登録する版に上げると、このトークンは使われなくなります。",
  "conversationRuntimes.state.live": "使用中",
  "conversationRuntimes.state.revoked": "取り消し済み",
  "conversationRuntimes.via.kubernetes": "登録の経路: Kubernetes",
  "conversationRuntimes.via.socket": "登録の経路: ソケット(Compose)",
  "conversationRuntimes.via.env": "登録の経路: API の env の値",
  "conversationRuntimes.createdAt": "登録日時: {at}",
  "conversationRuntimes.lastUsedAt": "最後に使われた日時: {at}",
  "conversationRuntimes.neverUsed": "最後に使われた日時: まだ使われていません",
  "conversationRuntimes.turnsAtOnce": "同時に動かすターン数: {count}",
  "conversationRuntimes.turnsAtOnceUnknown":
    "同時に動かすターン数: まだ伝えられていません",
  "conversationRuntimes.heldTurns": "持っているターン数: {count}",
  "conversationRuntimes.revokedAt": "取り消した日時: {at}",
  "conversationRuntimes.reason.reenrolled":
    "取り消した理由: 同じ席がもう一度登録した",
  "conversationRuntimes.reason.left":
    "取り消した理由: ランタイムが停止するときに手放した",
  "conversationRuntimes.reason.operator": "取り消した理由: 運用者が取り消した",
  "conversationRuntimes.reason.misuse":
    "取り消した理由: 別のプロセスが使ったため取り消した",
  "conversationRuntimes.reason.envDropped":
    "取り消した理由: API の env の値からなくなった",
  "conversationRuntimes.reason.unknown":
    "取り消した理由: この画面が知らない理由",
  "conversationRuntimes.revoke": "取り消す",
  "conversationRuntimes.revokeFor": "席 {seat} を取り消す",
  "conversationRuntimes.revokeTitle": "この席のトークンを取り消しますか?",
  "conversationRuntimes.revokeConsequence":
    "このトークンではもうターンを受け取れず、持っているターン {count} 件は終わります。ランタイムはまもなく停止し、同じ Pod・コンテナからはもう一度登録できません。もう一度動かすには、その Pod・コンテナを新しく起動してください。",
  "conversationRuntimes.revokeEnvConsequence":
    "このトークンではもうターンを受け取れず、持っているターン {count} 件は終わります。API を起動し直しても同じ env の値は戻らないため、この値を使うランタイムはターンを受け取れません。",
  "conversationRuntimes.revoked":
    "席 {seat} のトークンを取り消しました。終えたターンは {count} 件です。",
  "conversationRuntimes.remove": "削除",
  "conversationRuntimes.removeFor": "席 {seat} を削除",
  "conversationRuntimes.removeTitle": "この席を一覧から削除しますか?",
  "conversationRuntimes.removeConsequence":
    "取り消したトークンの行を一覧から削除します。取り消しと削除は監査記録に残ります。",
  "conversationRuntimes.removeHeld": "持っているターンが終わると削除できます。",
  "conversationRuntimes.removed": "席 {seat} を一覧から削除しました。",
  "conversationRuntimes.limitsLink": "会話ランタイムの席を見る",
};
