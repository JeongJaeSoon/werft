/**
 * The card's model picker and the release form's model check, kept apart
 * from ko.ts and en.ts like sessions.ts; both catalogs spread these in.
 */
export const modelsKo = {
  "agentCard.modelPick": "모델을 고르세요",
  "agentCard.modelUncataloged": "{model} · 카탈로그에 없음",
  "agentCard.modelUncatalogedWarning":
    "이 모델은 카탈로그에 없어 이 카드로는 설정을 쓸 수 없습니다. 바꾸지 않으면 그대로 저장됩니다.",
  "agentCard.modelsLoading":
    "모델 목록을 불러오는 중… 다 불러온 뒤에 저장할 수 있습니다.",
  "agentCard.modelsFailed":
    "모델 목록을 불러오지 못해 저장할 수 없습니다: {reason}",

  "agent.releases.modelRefused":
    "카드 모델 {card}을(를) 연결 {connection}이(가) 제공하지 않아 이 설정을 쓸 수 없습니다. 이 모델을 제공하는 연결을 고르거나 모델을 바꾸세요.",

  "agent.modelRemoved.title":
    "모델 {model}이(가) 연결 {connection}의 사용할 모델에서 빠졌습니다",
  "agent.modelRemoved.text":
    "이 에이전트로는 새 세션이 시작되지 않습니다. 이 모델로 실행 중인 턴은 끝까지 실행되고, 그 세션의 다음 메시지부터는 멈춘 채 기다립니다. 관리자가 워크스페이스 설정 > 에이전트 연결 > 모델 연결에서 이 모델을 다시 켠 뒤, 멈춘 세션에 메시지를 한 번 더 보내야 기다리던 메시지부터 이어서 실행됩니다. 상세 설정 탭에서 모델을 연결이 제공하는 모델로 바꿔 저장하면 새 세션은 그 모델로 시작하고, 멈춘 세션도 메시지를 한 번 더 보내면 그 모델로 이어서 실행됩니다.",

  "agentCard.judgmentModel": "판단 모델",
  "agentCard.judgmentModelCard": "카드 모델 사용 ({model})",
  "agentCard.judgmentModelCardUnset": "카드 모델 사용",
  "agentCard.judgmentModelHint":
    "채널 글에 끼어들지 판단하고 채널 요약을 접을 때 쓰는 모델입니다. 고른 연결이 제공하는 모델 중에서 고르고, 비워 두면 카드 모델을 씁니다. 성과 판정의 판정 모델과는 따로입니다.",
  "agentCard.judgmentModelUncatalogedWarning":
    "이 판단 모델은 연결의 모델 목록에 없어 판단을 돌리지 않습니다. 이 카드로는 설정을 쓸 수 없으니 연결이 제공하는 모델이나 카드 모델 사용으로 바꾸세요.",
  "agent.releases.judgmentModelRefused":
    "판단 모델 {model}을(를) 연결 {connection}이(가) 제공하지 않아 이 설정을 쓸 수 없습니다. 이 연결의 모델을 고르거나 카드 모델 사용으로 바꾸세요.",
  "agent.releases.field.judgmentModel": "판단 모델",
  "agent.save.reason.judgment_model_not_in_connection":
    "연결이 제공하지 않는 판단 모델입니다",
};

export const modelsEn: Record<keyof typeof modelsKo, string> = {
  "agentCard.modelPick": "Choose a model",
  "agentCard.modelUncataloged": "{model} · not in the catalog",
  "agentCard.modelUncatalogedWarning":
    "This model is not in the catalog, so settings with this card cannot be used. If you leave it, it is saved as it is.",
  "agentCard.modelsLoading":
    "Loading the models… You can save once they are loaded.",
  "agentCard.modelsFailed":
    "Could not load the models, so you cannot save: {reason}",

  "agent.releases.modelRefused":
    "Connection {connection} does not offer the card's model {card}, so these settings cannot be used. Choose a connection that offers it, or change the model.",

  "agent.modelRemoved.title":
    "Model {model} was taken off the models in use of connection {connection}",
  "agent.modelRemoved.text":
    "This agent starts no new session. A turn already running on this model runs to its end, and from its session's next message on the session stays stopped and the messages wait. After an admin turns the model back on under Workspace settings > Agent connections > Model connections, a stopped session runs again, starting with the messages that waited, only once one more message is sent to it. Changing the model to one the connection offers in the Settings tab and saving starts new sessions on that model, and a stopped session runs on it too once one more message is sent to it.",

  "agentCard.judgmentModel": "Judgment model",
  "agentCard.judgmentModelCard": "Use the card's model ({model})",
  "agentCard.judgmentModelCardUnset": "Use the card's model",
  "agentCard.judgmentModelHint":
    "The model that judges whether to step into channel messages and folds channel summaries. Choose among the models the chosen connection offers; left empty, the card's model is used. It is separate from the decision model of achievement judging.",
  "agentCard.judgmentModelUncatalogedWarning":
    "This judgment model is not on the connection's model list, so no judgment runs. Settings with this card cannot be used: choose a model the connection offers, or use the card's model.",
  "agent.releases.judgmentModelRefused":
    "Connection {connection} does not offer the judgment model {model}, so these settings cannot be used. Choose one of its models, or use the card's model.",
  "agent.releases.field.judgmentModel": "Judgment model",
  "agent.save.reason.judgment_model_not_in_connection":
    "The connection does not offer this judgment model",
};

export const modelsJa: Record<keyof typeof modelsKo, string> = {
  "agentCard.modelPick": "モデルを選択",
  "agentCard.modelUncataloged": "{model} · カタログにありません",
  "agentCard.modelUncatalogedWarning":
    "このモデルはカタログにないため、このカードでは設定を使えません。そのままにすると、現在の状態で保存されます。",
  "agentCard.modelsLoading":
    "モデルを読み込み中… 読み込みが終わると保存できます。",
  "agentCard.modelsFailed":
    "モデルを読み込めなかったため、保存できません: {reason}",

  "agent.releases.modelRefused":
    "接続 {connection} はカードのモデル {card} を提供していないため、この設定は使えません。このモデルを提供する接続を選ぶか、モデルを変更してください。",

  "agent.modelRemoved.title":
    "モデル {model} が接続 {connection} の「使用するモデル」から外れました",
  "agent.modelRemoved.text":
    "このエージェントでは新しいセッションを開始できません。このモデルで実行中のターンは最後まで実行され、そのセッションは次のメッセージから止まったまま待機します。管理者が「ワークスペース設定 > エージェント接続 > モデル接続」でこのモデルをもう一度オンにしたあと、止まったセッションにメッセージをもう一度送ったときに、待機していたメッセージから順に再開します。詳細設定タブでモデルを接続が提供するものに変更して保存すると、新しいセッションはそのモデルで開始し、止まったセッションもメッセージをもう一度送ればそのモデルで再開します。",

  "agentCard.judgmentModel": "判断モデル",
  "agentCard.judgmentModelCard": "カードのモデルを使う ({model})",
  "agentCard.judgmentModelCardUnset": "カードのモデルを使う",
  "agentCard.judgmentModelHint":
    "チャンネルの投稿に加わるかを判断し、チャンネルの要約をまとめるときに使うモデルです。選んだ接続が提供するモデルから選び、空のままならカードのモデルを使います。成果判定の判定モデルとは別です。",
  "agentCard.judgmentModelUncatalogedWarning":
    "この判断モデルは接続のモデル一覧にないため、判断は実行されません。このカードでは設定を使えないので、接続が提供するモデルかカードのモデルに変更してください。",
  "agent.releases.judgmentModelRefused":
    "接続 {connection} は判断モデル {model} を提供していないため、この設定は使えません。この接続のモデルを選ぶか、カードのモデルを使ってください。",
  "agent.releases.field.judgmentModel": "判断モデル",
  "agent.save.reason.judgment_model_not_in_connection":
    "接続が提供していない判断モデルです",
};
