/**
 * The response servers screen: the conversation runtimes that
 * connected to answer turns, disconnecting one and removing a disconnected
 * one. People read "response server"; the key prefix keeps the code's name.
 */
export const conversationRuntimesKo = {
  "conversationRuntimes.title": "응답 서버",
  "conversationRuntimes.unanswered.title":
    "응답 서버가 없어 답하지 못하는 에이전트",
  "conversationRuntimes.unanswered.since":
    "{minutes}분째 응답 서버가 없습니다.",
  "conversationRuntimes.unanswered.never": "응답 서버가 없습니다.",
  "conversationRuntimes.unanswered.agents": "답하지 못하는 에이전트",
  "conversationRuntimes.unanswered.unreadable":
    "응답 서버 상태를 읽지 못했습니다. 에이전트가 답하는지 알 수 없습니다.",
  "conversationRuntimes.description":
    "응답 서버는 Slack 채널과 1:1 대화에서 에이전트의 답을 만드는 프로그램입니다. 모르는 응답 서버가 보이거나 서버가 뚫렸다고 의심될 때 여기서 연결을 끊습니다.",
  "conversationRuntimes.listTitle": "응답 서버 목록",
  "conversationRuntimes.empty": "등록된 응답 서버가 없습니다.",
  "conversationRuntimes.emptyHint":
    "응답 서버가 뜨면 스스로 등록해 여기에 보입니다.",
  "conversationRuntimes.envNotice":
    "API의 env 값으로 연결한 응답 서버가 있습니다. 응답 서버가 스스로 등록하기 전부터 쓰던 방식입니다. 스스로 등록하는 판으로 올리면 이 연결은 더 쓰이지 않습니다.",
  "conversationRuntimes.state.live": "연결됨",
  "conversationRuntimes.state.silent": "응답 없음",
  "conversationRuntimes.state.revoked": "연결 끊김",
  "conversationRuntimes.via.kubernetes": "등록 방식: Kubernetes",
  "conversationRuntimes.via.socket": "등록 방식: 소켓(Compose)",
  "conversationRuntimes.via.env": "등록 방식: API의 env 값",
  "conversationRuntimes.createdAt": "등록한 때: {at}",
  "conversationRuntimes.lastUsedAt": "마지막으로 요청한 때: {at}",
  "conversationRuntimes.neverUsed": "마지막으로 요청한 때: 아직 없음",
  "conversationRuntimes.turnsAtOnce": "동시 턴 수: {count}",
  "conversationRuntimes.turnsAtOnceUnknown": "동시 턴 수: 아직 알리지 않음",
  "conversationRuntimes.heldTurns": "처리 중인 턴: {count}",
  "conversationRuntimes.revokedAt": "끊은 때: {at}",
  "conversationRuntimes.reason.reenrolled":
    "끊은 까닭: 같은 이름의 서버가 다시 등록함",
  "conversationRuntimes.reason.left": "끊은 까닭: 서버가 내려가며 끊음",
  "conversationRuntimes.reason.operator": "끊은 까닭: 운영자가 끊음",
  "conversationRuntimes.reason.misuse": "끊은 까닭: 다른 프로세스가 연결을 씀",
  "conversationRuntimes.reason.envDropped": "끊은 까닭: API의 env 값에서 빠짐",
  "conversationRuntimes.reason.unknown": "끊은 까닭: 이 화면이 모르는 까닭",
  "conversationRuntimes.revoke": "연결 끊기",
  "conversationRuntimes.revokeFor": "{seat} 연결 끊기",
  "conversationRuntimes.revokeTitle": "이 응답 서버의 연결을 끊을까요?",
  "conversationRuntimes.revokeConsequence":
    "이 서버는 더 턴을 받지 못하고, 처리 중인 턴 {count}개는 끝납니다. 서버는 곧 내려가고 같은 Pod·컨테이너로는 다시 등록되지 않습니다. 다시 돌리려면 그 Pod·컨테이너를 새로 띄우세요.",
  "conversationRuntimes.revokeEnvConsequence":
    "이 서버는 더 턴을 받지 못하고, 처리 중인 턴 {count}개는 끝납니다. API를 다시 띄워도 같은 env 값은 살아나지 않아, 이 값을 쓰는 서버는 턴을 받지 못합니다.",
  "conversationRuntimes.revoked":
    "{seat}의 연결을 끊었습니다. 끝낸 턴은 {count}개입니다.",
  "conversationRuntimes.remove": "지우기",
  "conversationRuntimes.removeFor": "{seat} 지우기",
  "conversationRuntimes.removeTitle": "이 응답 서버를 목록에서 지울까요?",
  "conversationRuntimes.removeConsequence":
    "연결이 끊긴 서버를 목록에서 지웁니다. 끊은 일과 지운 일은 감사 기록에 남습니다.",
  "conversationRuntimes.removeHeld": "처리 중인 턴이 끝나면 지울 수 있습니다.",
  "conversationRuntimes.removed": "{seat}을(를) 목록에서 지웠습니다.",
} as const;

export const conversationRuntimesEn: Record<
  keyof typeof conversationRuntimesKo,
  string
> = {
  "conversationRuntimes.title": "Response servers",
  "conversationRuntimes.unanswered.title":
    "Agents that cannot answer: no response server",
  "conversationRuntimes.unanswered.since":
    "Minutes without a response server: {minutes}",
  "conversationRuntimes.unanswered.never": "There is no response server.",
  "conversationRuntimes.unanswered.agents": "Agents that cannot answer",
  "conversationRuntimes.unanswered.unreadable":
    "The response servers' state could not be read. Whether agents are answering is unknown.",
  "conversationRuntimes.description":
    "A response server is the program that writes an agent's answers in Slack channels and one-to-one chats. Disconnect one here if you see a server you do not know, or suspect a server was broken into.",
  "conversationRuntimes.listTitle": "Response server list",
  "conversationRuntimes.empty": "No response server is enrolled.",
  "conversationRuntimes.emptyHint":
    "A response server enrolls itself when it starts and shows here.",
  "conversationRuntimes.envNotice":
    "A response server here is connected with the API's env values, the way they connected before they enrolled themselves. Once it runs a version that enrolls, this connection is no longer used.",
  "conversationRuntimes.state.live": "Connected",
  "conversationRuntimes.state.silent": "Not responding",
  "conversationRuntimes.state.revoked": "Disconnected",
  "conversationRuntimes.via.kubernetes": "Enrolled through: Kubernetes",
  "conversationRuntimes.via.socket": "Enrolled through: socket (Compose)",
  "conversationRuntimes.via.env": "Enrolled through: the API's env values",
  "conversationRuntimes.createdAt": "Enrolled: {at}",
  "conversationRuntimes.lastUsedAt": "Last asked: {at}",
  "conversationRuntimes.neverUsed": "Last asked: not yet",
  "conversationRuntimes.turnsAtOnce": "Turns at once: {count}",
  "conversationRuntimes.turnsAtOnceUnknown": "Turns at once: not said yet",
  "conversationRuntimes.heldTurns": "Turns in progress: {count}",
  "conversationRuntimes.revokedAt": "Disconnected: {at}",
  "conversationRuntimes.reason.reenrolled":
    "Why: a server of the same name enrolled again",
  "conversationRuntimes.reason.left":
    "Why: the server disconnected on its way down",
  "conversationRuntimes.reason.operator": "Why: an operator disconnected it",
  "conversationRuntimes.reason.misuse":
    "Why: another process used its connection",
  "conversationRuntimes.reason.envDropped":
    "Why: the API's env values no longer name it",
  "conversationRuntimes.reason.unknown":
    "Why: a reason this page does not know",
  "conversationRuntimes.revoke": "Disconnect",
  "conversationRuntimes.revokeFor": "Disconnect {seat}",
  "conversationRuntimes.revokeTitle": "Disconnect this response server?",
  "conversationRuntimes.revokeConsequence":
    "This server takes no more turns, and the {count} turns in progress end. It goes down shortly and cannot enroll again from the same Pod or container. To run it again, start a new Pod or container.",
  "conversationRuntimes.revokeEnvConsequence":
    "This server takes no more turns, and the {count} turns in progress end. Restarting the API does not bring the same env value back, so a server using it takes no turns.",
  "conversationRuntimes.revoked": "Disconnected {seat}. Turns ended: {count}.",
  "conversationRuntimes.remove": "Remove",
  "conversationRuntimes.removeFor": "Remove {seat}",
  "conversationRuntimes.removeTitle":
    "Remove this response server from the list?",
  "conversationRuntimes.removeConsequence":
    "The disconnected server leaves the list. The disconnect and the removal stay in the audit log.",
  "conversationRuntimes.removeHeld":
    "It can be removed once its turns in progress end.",
  "conversationRuntimes.removed": "Removed {seat} from the list.",
};

export const conversationRuntimesJa: Record<
  keyof typeof conversationRuntimesKo,
  string
> = {
  "conversationRuntimes.title": "応答サーバー",
  "conversationRuntimes.unanswered.title":
    "応答サーバーがないため返答できないエージェント",
  "conversationRuntimes.unanswered.since":
    "応答サーバーがない状態が {minutes} 分続いています。",
  "conversationRuntimes.unanswered.never": "応答サーバーがありません。",
  "conversationRuntimes.unanswered.agents": "返答できないエージェント",
  "conversationRuntimes.unanswered.unreadable":
    "応答サーバーの状態を読み取れませんでした。エージェントが返答できるかは分かりません。",
  "conversationRuntimes.description":
    "応答サーバーは、Slack のチャンネルと 1 対 1 の会話でエージェントの返答を作るプログラムです。知らない応答サーバーがあるときや、サーバーが侵害された疑いがあるときは、ここで接続を切ります。",
  "conversationRuntimes.listTitle": "応答サーバーの一覧",
  "conversationRuntimes.empty": "登録された応答サーバーはありません。",
  "conversationRuntimes.emptyHint":
    "応答サーバーが起動すると自分で登録し、ここに表示されます。",
  "conversationRuntimes.envNotice":
    "API の env の値で接続している応答サーバーがあります。自分で登録するようになる前の方式です。登録する版に上げると、この接続は使われなくなります。",
  "conversationRuntimes.state.live": "接続中",
  "conversationRuntimes.state.silent": "応答なし",
  "conversationRuntimes.state.revoked": "切断済み",
  "conversationRuntimes.via.kubernetes": "登録方式: Kubernetes",
  "conversationRuntimes.via.socket": "登録方式: ソケット(Compose)",
  "conversationRuntimes.via.env": "登録方式: API の env の値",
  "conversationRuntimes.createdAt": "登録日時: {at}",
  "conversationRuntimes.lastUsedAt": "最後に要求した日時: {at}",
  "conversationRuntimes.neverUsed": "最後に要求した日時: まだありません",
  "conversationRuntimes.turnsAtOnce": "同時に動かすターン数: {count}",
  "conversationRuntimes.turnsAtOnceUnknown":
    "同時に動かすターン数: まだ伝えられていません",
  "conversationRuntimes.heldTurns": "処理中のターン: {count}",
  "conversationRuntimes.revokedAt": "切断日時: {at}",
  "conversationRuntimes.reason.reenrolled":
    "切断の理由: 同じ名前のサーバーがもう一度登録した",
  "conversationRuntimes.reason.left": "切断の理由: サーバーが停止時に切断した",
  "conversationRuntimes.reason.operator": "切断の理由: 運用者が切断した",
  "conversationRuntimes.reason.misuse":
    "切断の理由: 別のプロセスが接続を使った",
  "conversationRuntimes.reason.envDropped":
    "切断の理由: API の env の値からなくなった",
  "conversationRuntimes.reason.unknown": "切断の理由: この画面が知らない理由",
  "conversationRuntimes.revoke": "接続を切る",
  "conversationRuntimes.revokeFor": "{seat} の接続を切る",
  "conversationRuntimes.revokeTitle": "この応答サーバーの接続を切りますか?",
  "conversationRuntimes.revokeConsequence":
    "このサーバーはもうターンを受け取れず、処理中のターン {count} 件は終わります。サーバーはまもなく停止し、同じ Pod・コンテナからはもう一度登録できません。もう一度動かすには、Pod・コンテナを新しく起動してください。",
  "conversationRuntimes.revokeEnvConsequence":
    "このサーバーはもうターンを受け取れず、処理中のターン {count} 件は終わります。API を起動し直しても同じ env の値は戻らないため、この値を使うサーバーはターンを受け取れません。",
  "conversationRuntimes.revoked":
    "{seat} の接続を切りました。終えたターンは {count} 件です。",
  "conversationRuntimes.remove": "削除",
  "conversationRuntimes.removeFor": "{seat} を削除",
  "conversationRuntimes.removeTitle": "この応答サーバーを一覧から削除しますか?",
  "conversationRuntimes.removeConsequence":
    "切断したサーバーを一覧から削除します。切断と削除は監査記録に残ります。",
  "conversationRuntimes.removeHeld": "処理中のターンが終わると削除できます。",
  "conversationRuntimes.removed": "{seat} を一覧から削除しました。",
};
