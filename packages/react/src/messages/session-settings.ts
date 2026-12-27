/** Which agent settings a session runs on, and why the current ones do not apply. */
export const sessionSettingsKo = {
  "session.settings.title": "이 세션이 쓰는 설정",
  "session.settings.notActive": "지금 설정 아님",
  "session.settings.unapplied.engineChanged":
    "새 설정을 적용하지 못함: 엔진이 다름",
  "session.settings.unapplied.connectionMissing":
    "새 설정을 적용하지 못함: 모델 연결이 꺼졌거나 없음",
  "session.settings.unapplied.modelRemoved":
    "새 설정을 적용하지 못함: 모델이 연결의 사용할 모델에서 빠짐",
  "session.settings.unapplied.runtimeUnshipped":
    "새 설정을 적용하지 못함: worker 이미지에 그 런타임 버전이 없음",
  "session.settings.unapplied.credentialUnbound":
    "새 설정을 적용하지 못함: 자격 증명이 에이전트에 연결되지 않음",
  "session.settings.unapplied.callerLimited":
    "새 설정을 적용하지 못함: 세션을 시작한 사람이나 기다리는 메시지를 보낸 사람의 호출자 제한이 새 설정을 막음",
  "session.settings.unapplied.specUnverified":
    "새 설정을 적용하지 못함: 설정을 확인하지 못함",
  "session.settings.unapplied.skillsUnresolved":
    "새 설정을 적용하지 못함: 스킬을 실을 수 없음",
} as const;

export const sessionSettingsEn: Record<keyof typeof sessionSettingsKo, string> =
  {
    "session.settings.title": "Settings this session uses",
    "session.settings.notActive": "Not the current settings",
    "session.settings.unapplied.engineChanged":
      "New settings not applied: they run on another engine",
    "session.settings.unapplied.connectionMissing":
      "New settings not applied: their model connection is disabled or gone",
    "session.settings.unapplied.modelRemoved":
      "New settings not applied: their model is off the connection's models in use",
    "session.settings.unapplied.runtimeUnshipped":
      "New settings not applied: the worker images do not ship their runtime version",
    "session.settings.unapplied.credentialUnbound":
      "New settings not applied: a credential they use is not bound to the agent",
    "session.settings.unapplied.callerLimited":
      "New settings not applied: the caller limit of whoever started the session or sent a waiting message blocks them",
    "session.settings.unapplied.specUnverified":
      "New settings not applied: they could not be verified",
    "session.settings.unapplied.skillsUnresolved":
      "New settings not applied: their skills cannot be loaded",
  };

export const sessionSettingsJa: Record<keyof typeof sessionSettingsKo, string> =
  {
    "session.settings.title": "このセッションが使う設定",
    "session.settings.notActive": "現在の設定ではない",
    "session.settings.unapplied.engineChanged":
      "新しい設定は未適用: 別のエンジンで動く",
    "session.settings.unapplied.connectionMissing":
      "新しい設定は未適用: モデル接続が無効か、なくなっている",
    "session.settings.unapplied.modelRemoved":
      "新しい設定は未適用: モデルが接続の「使用するモデル」から外れている",
    "session.settings.unapplied.runtimeUnshipped":
      "新しい設定は未適用: ランタイムのバージョンが worker イメージに入っていない",
    "session.settings.unapplied.credentialUnbound":
      "新しい設定は未適用: 認証情報がエージェントに紐づいていない",
    "session.settings.unapplied.callerLimited":
      "新しい設定は未適用: セッションを開始した人または待機中のメッセージの送信者の呼び出し元制限が新しい設定を妨げている",
    "session.settings.unapplied.specUnverified":
      "新しい設定は未適用: 設定を確認できなかった",
    "session.settings.unapplied.skillsUnresolved":
      "新しい設定は未適用: スキルを読み込めない",
  };
