/**
 * The card's model picker and the settings form's model check, kept apart
 * from ko.ts and en.ts like sessions.ts; both catalogs spread these in.
 */
export const modelsKo = {
  "settings.keyService.noAnswer":
    "저장한 비밀 값을 여는 키 서비스(AWS KMS)가 {when}부터 답하지 않습니다.",
  "settings.keyService.noCredentials":
    "{when}부터 서버가 키 서비스(AWS KMS)에 로그인하지 못해 저장한 비밀 값을 열 수 없습니다.",
  "settings.keyService.keyDisabled":
    "저장한 비밀 값을 여는 AWS KMS 키가 꺼져 있거나 삭제될 예정이라 {when}부터 쓸 수 없습니다.",
  "settings.keyService.keyMissing":
    "저장한 비밀 값을 여는 AWS KMS 키를 {when}부터 찾을 수 없습니다.",
  "settings.keyService.noPermission":
    "저장한 비밀 값을 여는 AWS KMS 키를 쓸 권한이 {when}부터 서버에 없습니다.",
  "settings.keyService.refused":
    "키 서비스(AWS KMS)가 {when}부터 비밀 값을 여는 요청을 거절합니다.",
  "settings.keyService.kept":
    "쓰던 연결은 길어도 한 시간만 더 이어지고, 그 뒤에는 모델, Slack, GitHub, MCP 서버 연결과 새 세션이 멈춥니다. 처음 쓰는 값과 새로 저장하는 값은 지금 바로 오류가 납니다. 다시 연결되면 저절로 이어집니다. 계속되면 서버 운영자에게 서버와 AWS의 연결을 확인해 달라고 하세요.",
  "settings.keyService.stopped":
    "모델, Slack, GitHub, MCP 서버 연결과 새 세션이 멈추거나, 새 비밀 값을 저장하지 못합니다. 서버 운영자가 키를 다시 쓸 수 있게 하면 저절로 이어집니다.",
  "settings.connections.sections": "AI 모델 설정의 구역",
  "settings.connections.section": "연결",
  "settings.connections.provider": "제공 회사",
  "settings.connections.address": "주소",
  "settings.connections.keyColumn": "키",
  "settings.connections.modelCount": "모델 수",
  "settings.connections.cost": "비용",
  "settings.connections.billed": "청구됨",
  "settings.connections.notBilled": "청구 없음",
  "settings.connections.manage": "관리",
  "settings.connections.manageFor": "{id} 관리",
  "settings.connections.closeManage": "연결 관리 닫기",
  "settings.connections.disabledNote":
    "이 연결의 모델은 새 설정에서 고를 수 없습니다.",
  "settings.connections.costRule": "비용 계산",
  "settings.connections.cost.list": "정가",
  "settings.connections.cost.zeroed": "정가 대신 $0",
  "settings.connections.cost.converted": "단가로 환산",
  "settings.connections.cost.unpriced": "단가 없음",
  "settings.unpriced.title": "단가 없는 모델",
  "settings.unpriced.description":
    "단가가 없는 모델은 $0으로 세어 에이전트의 월 예산에서 빠지지 않습니다. 단가를 적으면 그때부터 예산에서 빠집니다.",
  "settings.unpriced.setFor": "{model} 단가 적기",
  "settings.unpriced.dialog":
    "저장한 때부터 쓴 것을 이 단가로 계산해 예산에서 뺍니다. 앞서 쓴 것은 그대로입니다. 청구되지 않는 연결이면 청구된 비용으로 세지 않습니다.",
  "settings.unpriced.unit":
    "토큰 100만 개당 달러입니다. 입력과 출력은 꼭 적습니다.",
  "settings.unpriced.cacheFill":
    "캐시 세 칸은 비워 두면 입력 단가를 바탕으로 계산합니다.",
  "settings.unpriced.saved": "{model}의 단가를 저장했습니다.",
  "agentCard.modelPick": "모델을 고르세요",
  "agentCard.modelUncataloged": "{model} · 카탈로그에 없음",
  "agentCard.modelUncatalogedWarning":
    "이 모델은 카탈로그에 없어 이 카드로는 설정을 쓸 수 없습니다. 바꾸지 않으면 그대로 저장됩니다.",
  "agentCard.modelsLoading":
    "모델 목록을 불러오는 중… 다 불러온 뒤에 저장할 수 있습니다.",
  "agentCard.modelsFailed":
    "모델 목록을 불러오지 못해 저장할 수 없습니다: {reason}",

  "agent.settingsHistory.modelRefused":
    "카드 모델 {card}을(를) 연결 {connection}이(가) 제공하지 않아 이 설정을 쓸 수 없습니다. 이 모델을 제공하는 연결을 고르거나 모델을 바꾸세요.",

  "agent.modelRemoved.title":
    "모델 {model}이(가) 연결 {connection}의 사용할 모델에서 빠졌습니다",
  "agent.modelRemoved.text":
    "이 에이전트로는 새 세션이 시작되지 않습니다. 이 모델로 실행 중인 턴은 끝까지 실행되고, 그 세션의 다음 메시지부터는 멈춘 채 기다립니다. 어드민이 설정 > 시스템 설정 > AI 모델에서 이 모델을 다시 켠 뒤, 멈춘 세션에 메시지를 한 번 더 보내야 기다리던 메시지부터 이어서 실행됩니다. 설정 탭에서 모델을 연결이 제공하는 모델로 바꿔 저장하면 새 세션은 그 모델로 시작하고, 멈춘 세션도 메시지를 한 번 더 보내면 그 모델로 이어서 실행됩니다.",

  "agentCard.judgmentModel": "판단 모델",
  "agentCard.judgmentModelCard": "카드 모델 사용 ({model})",
  "agentCard.judgmentModelCardUnset": "카드 모델 사용",
  "agentCard.judgmentModelHint":
    "채널 글에 끼어들지 판단하고 채널 요약을 접을 때 쓰는 모델입니다. 고른 연결이 제공하는 모델 중에서 고르고, 비워 두면 카드 모델을 씁니다. 성과 판정의 판정 모델과는 따로입니다.",
  "agentCard.judgmentModelUncatalogedWarning":
    "이 판단 모델은 연결의 모델 목록에 없어 판단을 돌리지 않습니다. 이 카드로는 설정을 쓸 수 없으니 연결이 제공하는 모델이나 카드 모델 사용으로 바꾸세요.",
  "agent.settingsHistory.judgmentModelRefused":
    "판단 모델 {model}을(를) 연결 {connection}이(가) 제공하지 않아 이 설정을 쓸 수 없습니다. 이 연결의 모델을 고르거나 카드 모델 사용으로 바꾸세요.",
  "agent.settingsHistory.field.judgmentModel": "판단 모델",
  "agent.save.reason.judgment_model_not_in_connection":
    "연결이 제공하지 않는 판단 모델입니다",
};

export const modelsEn: Record<keyof typeof modelsKo, string> = {
  "settings.keyService.noAnswer":
    "The key service (AWS KMS) that opens stored credentials has not answered since {when}.",
  "settings.keyService.noCredentials":
    "Since {when} the server cannot sign in to the key service (AWS KMS), so stored credentials do not open.",
  "settings.keyService.keyDisabled":
    "The AWS KMS key that opens stored credentials has been unusable since {when}, because it is disabled or scheduled for deletion.",
  "settings.keyService.keyMissing":
    "The AWS KMS key that opens stored credentials has not been found since {when}.",
  "settings.keyService.noPermission":
    "Since {when} the server has had no permission to use the AWS KMS key that opens stored credentials.",
  "settings.keyService.refused":
    "The key service (AWS KMS) has refused to open stored credentials since {when}.",
  "settings.keyService.kept":
    "Connections in use go on for an hour at most. After that, model, Slack, GitHub and MCP server connections and new sessions stop. Credentials used for the first time or saved now fail right away. Everything resumes on its own once the server reaches the key service again. If this goes on, ask the server operator to check the server's connection to AWS.",
  "settings.keyService.stopped":
    "Model, Slack, GitHub and MCP server connections and new sessions stop, or new credentials cannot be saved. This clears on its own once the server operator makes the key usable again.",
  "settings.connections.sections": "Sections of AI models",
  "settings.connections.section": "Connections",
  "settings.connections.provider": "Provider",
  "settings.connections.address": "Address",
  "settings.connections.keyColumn": "Key",
  "settings.connections.modelCount": "Models",
  "settings.connections.cost": "Cost",
  "settings.connections.billed": "Billed",
  "settings.connections.notBilled": "Not billed",
  "settings.connections.manage": "Manage",
  "settings.connections.manageFor": "Manage {id}",
  "settings.connections.closeManage": "Close connection",
  "settings.connections.disabledNote":
    "Its models cannot be chosen in new settings.",
  "settings.connections.costRule": "Counted as",
  "settings.connections.cost.list": "List price",
  "settings.connections.cost.zeroed": "$0 instead of list price",
  "settings.connections.cost.converted": "Converted at its price",
  "settings.connections.cost.unpriced": "No price",
  "settings.unpriced.title": "Models without a price",
  "settings.unpriced.description":
    "A model without a price counts as $0 and does not come out of an agent's monthly budget. Once you enter a price, its use comes out of the budget from then on.",
  "settings.unpriced.setFor": "Enter a price for {model}",
  "settings.unpriced.dialog":
    "What is used after you save is counted at this price and comes out of the budget. Earlier use stays as it was. On a connection nobody is billed for, it does not count as billed.",
  "settings.unpriced.unit":
    "US dollars per million tokens. Input and output are required.",
  "settings.unpriced.cacheFill":
    "Leave the three cache fields empty to work them out from the input price.",
  "settings.unpriced.saved": "Saved the price of {model}.",
  "agentCard.modelPick": "Choose a model",
  "agentCard.modelUncataloged": "{model} · not in the catalog",
  "agentCard.modelUncatalogedWarning":
    "This model is not in the catalog, so settings with this card cannot be used. If you leave it, it is saved as it is.",
  "agentCard.modelsLoading":
    "Loading the models… You can save once they are loaded.",
  "agentCard.modelsFailed":
    "Could not load the models, so you cannot save: {reason}",

  "agent.settingsHistory.modelRefused":
    "Connection {connection} does not offer the card's model {card}, so these settings cannot be used. Choose a connection that offers it, or change the model.",

  "agent.modelRemoved.title":
    "Model {model} was taken off the models in use of connection {connection}",
  "agent.modelRemoved.text":
    "This agent starts no new session. A turn already running on this model runs to its end, and from its session's next message on the session stays stopped and the messages wait. After an admin turns the model back on under Settings > System > AI models, a stopped session runs again, starting with the messages that waited, only once one more message is sent to it. Changing the model to one the connection offers in the Settings tab and saving starts new sessions on that model, and a stopped session runs on it too once one more message is sent to it.",

  "agentCard.judgmentModel": "Judgment model",
  "agentCard.judgmentModelCard": "Use the card's model ({model})",
  "agentCard.judgmentModelCardUnset": "Use the card's model",
  "agentCard.judgmentModelHint":
    "The model that judges whether to step into channel messages and folds channel summaries. Choose among the models the chosen connection offers; left empty, the card's model is used. It is separate from the decision model of achievement judging.",
  "agentCard.judgmentModelUncatalogedWarning":
    "This judgment model is not on the connection's model list, so no judgment runs. Settings with this card cannot be used: choose a model the connection offers, or use the card's model.",
  "agent.settingsHistory.judgmentModelRefused":
    "Connection {connection} does not offer the judgment model {model}, so these settings cannot be used. Choose one of its models, or use the card's model.",
  "agent.settingsHistory.field.judgmentModel": "Judgment model",
  "agent.save.reason.judgment_model_not_in_connection":
    "The connection does not offer this judgment model",
};

export const modelsJa: Record<keyof typeof modelsKo, string> = {
  "settings.keyService.noAnswer":
    "保存した認証情報を開くキーサービス (AWS KMS) が {when} から応答していません。",
  "settings.keyService.noCredentials":
    "{when} からサーバーがキーサービス (AWS KMS) にログインできず、保存した認証情報を開けません。",
  "settings.keyService.keyDisabled":
    "保存した認証情報を開く AWS KMS のキーが無効か削除予定のため、{when} から使えません。",
  "settings.keyService.keyMissing":
    "保存した認証情報を開く AWS KMS のキーが {when} から見つかりません。",
  "settings.keyService.noPermission":
    "保存した認証情報を開く AWS KMS のキーを使う権限が、{when} からサーバーにありません。",
  "settings.keyService.refused":
    "キーサービス (AWS KMS) が {when} から保存した認証情報を開く要求を拒否しています。",
  "settings.keyService.kept":
    "使用中の接続が続くのは長くても 1 時間で、その後はモデル、Slack、GitHub、MCP サーバーの接続と新しいセッションが止まります。初めて使う認証情報と新しく保存する認証情報は、すぐにエラーになります。つながると自動で再開します。続く場合は、サーバー運用者にサーバーと AWS の接続を確認してもらってください。",
  "settings.keyService.stopped":
    "モデル、Slack、GitHub、MCP サーバーの接続と新しいセッションが止まるか、新しい認証情報を保存できません。サーバー運用者がキーを使えるように戻すと、自動で再開します。",
  "settings.connections.sections": "AI モデル設定のセクション",
  "settings.connections.section": "接続",
  "settings.connections.provider": "提供元",
  "settings.connections.address": "アドレス",
  "settings.connections.keyColumn": "キー",
  "settings.connections.modelCount": "モデル数",
  "settings.connections.cost": "費用",
  "settings.connections.billed": "請求あり",
  "settings.connections.notBilled": "請求なし",
  "settings.connections.manage": "管理",
  "settings.connections.manageFor": "{id} を管理",
  "settings.connections.closeManage": "接続の管理を閉じる",
  "settings.connections.disabledNote":
    "この接続のモデルは新しい設定で選べません。",
  "settings.connections.costRule": "費用の計算",
  "settings.connections.cost.list": "定価",
  "settings.connections.cost.zeroed": "定価の代わりに$0",
  "settings.connections.cost.converted": "単価で換算",
  "settings.connections.cost.unpriced": "単価なし",
  "settings.unpriced.title": "単価のないモデル",
  "settings.unpriced.description":
    "単価のないモデルは$0として数え、エージェントの月間予算から差し引かれません。単価を入力すると、その時点から予算から差し引かれます。",
  "settings.unpriced.setFor": "{model} の単価を入力",
  "settings.unpriced.dialog":
    "保存した時点以降の利用をこの単価で計算し、予算から差し引きます。それより前の利用は変わりません。請求のない接続では、請求された費用には数えません。",
  "settings.unpriced.unit":
    "100万トークンあたりのドルです。入力と出力は必須です。",
  "settings.unpriced.cacheFill":
    "キャッシュの3つの欄は、空のままなら入力の単価をもとに計算します。",
  "settings.unpriced.saved": "{model} の単価を保存しました。",
  "agentCard.modelPick": "モデルを選択",
  "agentCard.modelUncataloged": "{model} · カタログにありません",
  "agentCard.modelUncatalogedWarning":
    "このモデルはカタログにないため、このカードでは設定を使えません。そのままにすると、現在の状態で保存されます。",
  "agentCard.modelsLoading":
    "モデルを読み込み中… 読み込みが終わると保存できます。",
  "agentCard.modelsFailed":
    "モデルを読み込めなかったため、保存できません: {reason}",

  "agent.settingsHistory.modelRefused":
    "接続 {connection} はカードのモデル {card} を提供していないため、この設定は使えません。このモデルを提供する接続を選ぶか、モデルを変更してください。",

  "agent.modelRemoved.title":
    "モデル {model} が接続 {connection} の「使用するモデル」から外れました",
  "agent.modelRemoved.text":
    "このエージェントでは新しいセッションを開始できません。このモデルで実行中のターンは最後まで実行され、そのセッションは次のメッセージから止まったまま待機します。管理者が「設定 > システム設定 > AI モデル」でこのモデルをもう一度オンにしたあと、止まったセッションにメッセージをもう一度送ったときに、待機していたメッセージから順に再開します。設定タブでモデルを接続が提供するものに変更して保存すると、新しいセッションはそのモデルで開始し、止まったセッションもメッセージをもう一度送ればそのモデルで再開します。",

  "agentCard.judgmentModel": "判断モデル",
  "agentCard.judgmentModelCard": "カードのモデルを使う ({model})",
  "agentCard.judgmentModelCardUnset": "カードのモデルを使う",
  "agentCard.judgmentModelHint":
    "チャンネルの投稿に加わるかを判断し、チャンネルの要約をまとめるときに使うモデルです。選んだ接続が提供するモデルから選び、空のままならカードのモデルを使います。成果判定の判定モデルとは別です。",
  "agentCard.judgmentModelUncatalogedWarning":
    "この判断モデルは接続のモデル一覧にないため、判断は実行されません。このカードでは設定を使えないので、接続が提供するモデルかカードのモデルに変更してください。",
  "agent.settingsHistory.judgmentModelRefused":
    "接続 {connection} は判断モデル {model} を提供していないため、この設定は使えません。この接続のモデルを選ぶか、カードのモデルを使ってください。",
  "agent.settingsHistory.field.judgmentModel": "判断モデル",
  "agent.save.reason.judgment_model_not_in_connection":
    "接続が提供していない判断モデルです",
};
