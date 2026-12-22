/**
 * Settings > Workspace > Conversation runtimes: the seats that hold a token
 * to take conversation turns with, disconnecting one and removing a
 * disconnected one.
 */
export const conversationRuntimesKo = {
  "conversationRuntimes.nav": "대화 런타임",
  "conversationRuntimes.title": "대화 런타임",
  "conversationRuntimes.description":
    "대화 턴을 받아 가는 런타임 자리와 그 토큰입니다. 런타임은 뜰 때 스스로 등록해 토큰을 받고, 다시 뜨거나 내려가면 앞 토큰은 끊깁니다. 토큰 값은 어디에도 보이지 않습니다.",
  "conversationRuntimes.listTitle": "런타임 자리 목록",
  "conversationRuntimes.empty": "등록된 런타임 자리가 없습니다.",
  "conversationRuntimes.emptyHint":
    "대화 런타임이 뜨면 스스로 등록해 여기에 보입니다.",
  "conversationRuntimes.envNotice":
    "API의 env 값에서 온 토큰이 있습니다. 런타임이 등록하기 전부터 쓰던 방식입니다. 런타임을 등록하는 판으로 올리면 이 토큰은 더 쓰이지 않습니다.",
  "conversationRuntimes.state.live": "쓰는 중",
  "conversationRuntimes.state.revoked": "연결 끊김",
  "conversationRuntimes.via.kubernetes": "등록 방식: Kubernetes",
  "conversationRuntimes.via.socket": "등록 방식: 소켓(Compose)",
  "conversationRuntimes.via.env": "등록 방식: API의 env 값",
  "conversationRuntimes.createdAt": "등록한 때: {at}",
  "conversationRuntimes.lastUsedAt": "마지막으로 쓰인 때: {at}",
  "conversationRuntimes.neverUsed": "마지막으로 쓰인 때: 아직 쓰이지 않음",
  "conversationRuntimes.turnsAtOnce": "동시 턴 수: {count}",
  "conversationRuntimes.turnsAtOnceUnknown": "동시 턴 수: 아직 알리지 않음",
  "conversationRuntimes.heldTurns": "처리 중인 턴: {count}",
  "conversationRuntimes.revokedAt": "끊은 때: {at}",
  "conversationRuntimes.reason.reenrolled":
    "끊은 까닭: 같은 자리가 다시 등록함",
  "conversationRuntimes.reason.left": "끊은 까닭: 런타임이 내려가며 놓음",
  "conversationRuntimes.reason.operator": "끊은 까닭: 운영자가 끊음",
  "conversationRuntimes.reason.misuse": "끊은 까닭: 다른 프로세스가 써서 끊음",
  "conversationRuntimes.reason.envDropped": "끊은 까닭: API의 env 값에서 빠짐",
  "conversationRuntimes.reason.unknown": "끊은 까닭: 이 화면이 모르는 까닭",
  "conversationRuntimes.revoke": "연결 끊기",
  "conversationRuntimes.revokeFor": "{seat} 자리 연결 끊기",
  "conversationRuntimes.revokeTitle": "이 자리의 연결을 끊을까요?",
  "conversationRuntimes.revokeConsequence":
    "이 토큰으로는 더 턴을 받지 못하고, 처리 중인 턴 {count}개는 바로 중단됩니다. 아직 답하거나 작업을 만들지 않은 멘션과 개인 대화는 다시 시도합니다. 런타임은 곧 내려갑니다. 같은 Pod·컨테이너는 다시 떠도 등록되지 않고, 새로 만든 Pod·컨테이너는 새로 등록합니다.",
  "conversationRuntimes.revokeEnvConsequence":
    "이 토큰으로는 더 턴을 받지 못하고, 처리 중인 턴 {count}개는 바로 중단됩니다. 아직 답하거나 작업을 만들지 않은 멘션과 개인 대화는 다시 시도합니다. API를 다시 띄워도 같은 env 값은 살아나지 않아, 이 값을 쓰는 런타임은 턴을 받지 못합니다.",
  "conversationRuntimes.revoked":
    "{seat} 자리의 연결을 끊었습니다. 중단한 턴은 {count}개입니다.",
  "conversationRuntimes.remove": "지우기",
  "conversationRuntimes.removeFor": "{seat} 자리 지우기",
  "conversationRuntimes.removeTitle": "이 자리를 목록에서 지울까요?",
  "conversationRuntimes.removeConsequence":
    "연결을 끊은 토큰의 줄을 목록에서 지웁니다. 끊은 일과 지운 일은 감사 기록에 남습니다.",
  "conversationRuntimes.removeHeld": "처리 중인 턴이 끝나면 지울 수 있습니다.",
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
    "The runtime seats that take conversation turns, and their tokens. A runtime enrolls itself when it starts and gets a token; when it starts again or goes down, its earlier token is disconnected. A token's value is never shown.",
  "conversationRuntimes.listTitle": "Runtime seats",
  "conversationRuntimes.empty": "No runtime seat is enrolled.",
  "conversationRuntimes.emptyHint":
    "A conversation runtime enrolls itself when it starts and shows here.",
  "conversationRuntimes.envNotice":
    "A token here comes from the API's env values: the way runtimes took turns before they enrolled. Once the runtime runs a version that enrolls, this token is no longer used.",
  "conversationRuntimes.state.live": "In use",
  "conversationRuntimes.state.revoked": "Disconnected",
  "conversationRuntimes.via.kubernetes": "Enrollment method: Kubernetes",
  "conversationRuntimes.via.socket": "Enrollment method: socket (Compose)",
  "conversationRuntimes.via.env": "Enrollment method: the API's env values",
  "conversationRuntimes.createdAt": "Enrolled: {at}",
  "conversationRuntimes.lastUsedAt": "Last used: {at}",
  "conversationRuntimes.neverUsed": "Last used: not yet",
  "conversationRuntimes.turnsAtOnce": "Turns at once: {count}",
  "conversationRuntimes.turnsAtOnceUnknown": "Turns at once: not said yet",
  "conversationRuntimes.heldTurns": "Turns in progress: {count}",
  "conversationRuntimes.revokedAt": "Disconnected: {at}",
  "conversationRuntimes.reason.reenrolled": "Why: the same seat enrolled again",
  "conversationRuntimes.reason.left":
    "Why: the runtime let it go on its way down",
  "conversationRuntimes.reason.operator": "Why: an operator disconnected it",
  "conversationRuntimes.reason.misuse":
    "Why: another process used it, so it was disconnected",
  "conversationRuntimes.reason.envDropped":
    "Why: the API's env values no longer name it",
  "conversationRuntimes.reason.unknown":
    "Why: a reason this page does not know",
  "conversationRuntimes.revoke": "Disconnect",
  "conversationRuntimes.revokeFor": "Disconnect seat {seat}",
  "conversationRuntimes.revokeTitle": "Disconnect this seat?",
  "conversationRuntimes.revokeConsequence":
    "No turn is taken with this token again, and the {count} turns in progress stop at once. A mention or direct message not yet answered or made into a task is tried again. The runtime goes down shortly. The same Pod or container cannot enroll again even after a restart; a newly created one enrolls anew.",
  "conversationRuntimes.revokeEnvConsequence":
    "No turn is taken with this token again, and the {count} turns in progress stop at once. A mention or direct message not yet answered or made into a task is tried again. Restarting the API does not bring the same env value back, so a runtime using it takes no turns.",
  "conversationRuntimes.revoked":
    "Disconnected seat {seat}. Turns stopped: {count}.",
  "conversationRuntimes.remove": "Remove",
  "conversationRuntimes.removeFor": "Remove seat {seat}",
  "conversationRuntimes.removeTitle": "Remove this seat from the list?",
  "conversationRuntimes.removeConsequence":
    "The disconnected token's row leaves the list. The disconnection and the removal stay in the audit log.",
  "conversationRuntimes.removeHeld":
    "It can be removed once its turns in progress end.",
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
    "会話のターンを受け取るランタイムの席と、そのトークンです。ランタイムは起動時に自分で登録してトークンを受け取り、起動し直すか停止すると前のトークンの接続は切れます。トークンの値はどこにも表示しません。",
  "conversationRuntimes.listTitle": "ランタイムの席の一覧",
  "conversationRuntimes.empty": "登録されたランタイムの席はありません。",
  "conversationRuntimes.emptyHint":
    "会話ランタイムが起動すると自分で登録し、ここに表示されます。",
  "conversationRuntimes.envNotice":
    "API の env の値から来たトークンがあります。ランタイムが登録する前から使っていた方式です。ランタイムを登録する版に上げると、このトークンは使われなくなります。",
  "conversationRuntimes.state.live": "使用中",
  "conversationRuntimes.state.revoked": "切断済み",
  "conversationRuntimes.via.kubernetes": "登録方式: Kubernetes",
  "conversationRuntimes.via.socket": "登録方式: ソケット(Compose)",
  "conversationRuntimes.via.env": "登録方式: API の env の値",
  "conversationRuntimes.createdAt": "登録日時: {at}",
  "conversationRuntimes.lastUsedAt": "最後に使われた日時: {at}",
  "conversationRuntimes.neverUsed": "最後に使われた日時: まだ使われていません",
  "conversationRuntimes.turnsAtOnce": "同時に動かすターン数: {count}",
  "conversationRuntimes.turnsAtOnceUnknown":
    "同時に動かすターン数: まだ伝えられていません",
  "conversationRuntimes.heldTurns": "処理中のターン: {count}",
  "conversationRuntimes.revokedAt": "切断した日時: {at}",
  "conversationRuntimes.reason.reenrolled":
    "切断した理由: 同じ席がもう一度登録した",
  "conversationRuntimes.reason.left":
    "切断した理由: ランタイムが停止するときに手放した",
  "conversationRuntimes.reason.operator": "切断した理由: 運用者が切断した",
  "conversationRuntimes.reason.misuse":
    "切断した理由: 別のプロセスが使ったため切断した",
  "conversationRuntimes.reason.envDropped":
    "切断した理由: API の env の値からなくなった",
  "conversationRuntimes.reason.unknown": "切断した理由: この画面が知らない理由",
  "conversationRuntimes.revoke": "接続を切る",
  "conversationRuntimes.revokeFor": "席 {seat} の接続を切る",
  "conversationRuntimes.revokeTitle": "この席の接続を切りますか?",
  "conversationRuntimes.revokeConsequence":
    "このトークンではもうターンを受け取れず、処理中のターン {count} 件はすぐに中断します。まだ返信もタスク作成もしていないメンションと個人の会話は、もう一度試します。ランタイムはまもなく停止します。同じ Pod・コンテナは起動し直しても登録できず、新しく作った Pod・コンテナは新しく登録します。",
  "conversationRuntimes.revokeEnvConsequence":
    "このトークンではもうターンを受け取れず、処理中のターン {count} 件はすぐに中断します。まだ返信もタスク作成もしていないメンションと個人の会話は、もう一度試します。API を起動し直しても同じ env の値は戻らないため、この値を使うランタイムはターンを受け取れません。",
  "conversationRuntimes.revoked":
    "席 {seat} の接続を切りました。中断したターンは {count} 件です。",
  "conversationRuntimes.remove": "削除",
  "conversationRuntimes.removeFor": "席 {seat} を削除",
  "conversationRuntimes.removeTitle": "この席を一覧から削除しますか?",
  "conversationRuntimes.removeConsequence":
    "接続を切ったトークンの行を一覧から削除します。切断と削除は監査記録に残ります。",
  "conversationRuntimes.removeHeld": "処理中のターンが終わると削除できます。",
  "conversationRuntimes.removed": "席 {seat} を一覧から削除しました。",
  "conversationRuntimes.limitsLink": "会話ランタイムの席を見る",
};
