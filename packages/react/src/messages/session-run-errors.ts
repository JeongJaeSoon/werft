import {
  CONSOLE_NAMES,
  workspacePathOf,
} from "@werft-ai/contracts/console-menu";

const LIMITS = CONSOLE_NAMES.limits;
const MODELS = workspacePathOf("models");

export const sessionRunErrorsKo = {
  "session.event.error.modelNotAllowed":
    "{model} 모델이 연결의 모델 목록에서 제외되어 이 세션의 모델 요청이 차단되었습니다. 오너에게 모델 목록 복원을 요청하거나, 다른 모델로 새 세션을 시작하세요.",
  "session.event.error.modelRemoved":
    "이 세션이 쓰던 {model} 모델이 {connection} 연결의 사용할 모델에서 빠져 멈췄습니다. 보낸 메시지는 지워지지 않고 기다립니다. 오너가 " +
    MODELS.ko +
    "에서 그 모델을 다시 켠 뒤, 메시지를 한 번 더 보내야 기다리던 메시지부터 이어서 실행됩니다. 에이전트의 모델을 다른 모델로 바꿔 저장했을 때도 메시지를 한 번 더 보내면 새 모델로 이어서 실행됩니다.",
  "session.event.error.sessionSpend":
    "이번 호출의 예상 사용량을 더하면 이 세션의 비용 또는 토큰 한도를 넘어 모델을 부르지 못했습니다. 오너가 " +
    LIMITS.ko +
    "의 '세션 하나의 비용 최대치'나 '세션 하나의 토큰 최대치'를 올리면 풀립니다.",
  "session.event.error.sessionUnknownPriceTokens":
    "비용을 셀 수 없어 모델을 부르지 않았습니다. 요청한 모델에 이 호출에 맞는 단가가 없거나, 이 세션의 앞선 호출 중 비용을 셀 수 없는 호출이 있었기 때문입니다(앞선 호출 때문이면 이 세션에서는 모델을 더 부르지 않습니다). 단가를 아는 모델로 새 세션을 시작하세요. 과금하지 않는 자체 호스팅 모델이면 워크스페이스 오너가 " +
    MODELS.ko +
    "에서 사설망 주소로 연결을 추가해 쓸 수 있습니다. 사설망 연결에서 단가표에 없는 모델은 0원으로 셉니다.",
  "session.event.noCapacity":
    "자리가 없어 시작하지 못했습니다. 기다리던 입력은 실패했습니다.",
  "session.event.noCapacityPaused":
    "자리가 없어 다시 시작하지 못했습니다. 세션은 일시 정지 상태로 두었습니다.",
  "session.event.error.modelConnectionRemoved":
    "{model} 모델을 쓰던 모델 연결이 꺼지거나 없어져 이 세션의 모델 요청이 차단되었습니다. 오너에게 연결 복원을 요청하거나, 다른 연결을 쓰는 설정으로 새 세션을 시작하세요.",
  "session.event.modelMigrated":
    "{from} 모델이 허용 목록에서 빠져 같은 시리즈의 {to} 모델로 옮겼습니다. 다음 턴부터 {to} 모델로 실행됩니다.",
} as const;

export const sessionRunErrorsEn: Record<
  keyof typeof sessionRunErrorsKo,
  string
> = {
  "session.event.error.modelNotAllowed":
    "Model requests for this session were blocked because {model} is no longer on its connection's model list. Ask an owner to restore access, or start a new session with another model.",
  "session.event.error.modelRemoved":
    "This session stopped: its model {model} was taken off the models in use of connection {connection}. The messages you sent are kept and wait. After an owner turns the model back on under " +
    MODELS.en +
    ", send one more message: only then does the session run again, starting with the ones that waited. If the agent was saved with another model instead, one more message runs them on that model.",
  "session.event.error.sessionSpend":
    "With this call's expected usage, this session would pass its cost or token limit, so the model could not be called. An owner can raise “Most one session may cost” or “Most tokens one session may use” under " +
    LIMITS.en +
    ".",
  "session.event.error.sessionUnknownPriceTokens":
    "The cost can't be counted, so the model was not called: the requested model has no known price for this call, or an earlier call in this session had a cost that could not be counted (in that case this session calls no further model). Start a new session on a model with a known price. For a self-hosted model that bills nothing, a workspace owner can add a connection on a private-network address under " +
    MODELS.en +
    ": there, a model the price tables don't know costs nothing.",
  "session.event.noCapacity":
    "There was no room to start. The waiting input failed.",
  "session.event.noCapacityPaused":
    "There was no room to resume. The session stays paused.",
  "session.event.error.modelConnectionRemoved":
    "Model requests for this session were blocked because the model connection that served {model} was disabled or is gone. Ask an owner to restore it, or start a new session on settings that use another connection.",
  "session.event.modelMigrated":
    "{from} left the allowed list, so the session moved to {to}, the next model of the same series. It runs on {to} from this turn on.",
};

export const sessionRunErrorsJa: Record<
  keyof typeof sessionRunErrorsKo,
  string
> = {
  "session.event.error.modelNotAllowed":
    "{model} が接続のモデル一覧から外れたため、このセッションのモデルリクエストがブロックされました。オーナーに許可の復元を依頼するか、別のモデルで新しいセッションを開始してください。",
  "session.event.error.modelRemoved":
    "このセッションが使っていたモデル {model} が接続 {connection} の「使用するモデル」から外れたため、止まりました。送ったメッセージは消えずに待機します。オーナーが「" +
    MODELS.ja +
    "」でそのモデルをもう一度オンにしたあと、メッセージをもう一度送ったときに、待機していたメッセージから順に再開します。エージェントのモデルを別のモデルに変えて保存した場合も、メッセージをもう一度送ると新しいモデルで続きから再開します。",
  "session.event.error.sessionSpend":
    "この呼び出しの見込み使用量を加えると、このセッションの費用またはトークンの上限を超えるため、モデルを呼び出せませんでした。オーナーが「" +
    LIMITS.ja +
    "」の「1セッションの最大コスト」または「1セッションの最大トークン数」を上げると解除されます。",
  "session.event.error.sessionUnknownPriceTokens":
    "費用を数えられないため、モデルを呼び出しませんでした。要求したモデルにこの呼び出しに合う単価がないか、このセッションの前の呼び出しに費用を数えられないものがあったためです（後者の場合、このセッションではこれ以上モデルを呼び出しません）。単価が分かるモデルで新しいセッションを始めてください。課金のない自前ホストのモデルなら、ワークスペースオーナーが「" +
    MODELS.ja +
    "」で、プライベートネットワークのアドレスの接続を追加して使えます。プライベートネットワークの接続では、単価表にないモデルは0円で数えます。",
  "session.event.noCapacity":
    "空きがなく開始できませんでした。待っていた入力は失敗しました。",
  "session.event.noCapacityPaused":
    "空きがなく再開できませんでした。セッションは一時停止のままです。",
  "session.event.error.modelConnectionRemoved":
    "{model} を使っていたモデル接続が無効になったかなくなったため、このセッションのモデルリクエストがブロックされました。オーナーに復元を依頼するか、別の接続を使う設定で新しいセッションを開始してください。",
  "session.event.modelMigrated":
    "{from} が許可リストから外れたため、同じシリーズの {to} に切り替えました。このターンから {to} で実行されます。",
};
