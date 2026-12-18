import {
  DEFAULT_USER_LOCALE,
  type ReleaseUnappliedReason,
  type UserLocale,
} from "@werft-ai/contracts";

/**
 * One post in the session's thread per agent release the session could not
 * be pinned to, however many turns meet it and whatever the reason becomes.
 */
export function releaseUnappliedDedupeKey(
  workspaceId: string,
  sessionId: string,
  releaseId: string,
  sessionLinkId: string,
): string {
  return `release-unapplied:${workspaceId}:${sessionId}:${releaseId}:${sessionLinkId}`;
}

const WHY: Record<UserLocale, Record<ReleaseUnappliedReason, string>> = {
  ko: {
    engine_changed: "새 설정은 다른 엔진으로 돌아요",
    connection_missing: "새 설정의 모델 연결이 꺼졌거나 없어요",
    model_removed: "새 설정의 모델이 연결의 사용할 모델에서 빠졌어요",
    runtime_unshipped:
      "새 설정의 런타임 버전을 지금 worker 이미지가 싣지 않아요",
    credential_unbound:
      "새 설정이 쓰는 자격 증명이 에이전트에 연결되지 않았어요",
    caller_limited:
      "세션을 시작한 사람이나 기다리는 메시지를 보낸 사람의 호출자 제한이 새 설정을 막아요",
    spec_unverified: "새 설정을 확인하지 못했어요",
    skills_unresolved: "새 설정의 스킬을 실을 수 없어요",
  },
  ja: {
    engine_changed: "新しい設定は別のエンジンで動きます",
    connection_missing: "新しい設定のモデル接続が無効か、なくなっています",
    model_removed:
      "新しい設定のモデルが接続の「使用するモデル」から外れています",
    runtime_unshipped:
      "新しい設定のランタイムのバージョンが今の worker イメージに入っていません",
    credential_unbound:
      "新しい設定が使う認証情報がエージェントに紐づいていません",
    caller_limited:
      "セッションを開始した人または待機中のメッセージの送信者の呼び出し元制限が、新しい設定を妨げています",
    spec_unverified: "新しい設定を確認できませんでした",
    skills_unresolved: "新しい設定のスキルを読み込めません",
  },
  en: {
    engine_changed: "the new settings run on another engine",
    connection_missing:
      "the model connection of the new settings is disabled or gone",
    model_removed:
      "the model of the new settings is off its connection's models in use",
    runtime_unshipped:
      "the worker images do not ship the runtime version of the new settings",
    credential_unbound:
      "a credential the new settings use is not bound to the agent",
    caller_limited:
      "the caller limit of who started the session or sent a waiting message blocks the new settings",
    spec_unverified: "the new settings could not be verified",
    skills_unresolved: "the skills of the new settings cannot be loaded",
  },
};

const COPY: Record<UserLocale, (agent: string, why: string) => string> = {
  ko: (agent, why) =>
    `에이전트 ${agent}의 설정이 바뀌었지만 이 대화에는 적용하지 못했어요(${why}). 앞 설정으로 계속해요.`,
  ja: (agent, why) =>
    `エージェント ${agent} の設定が変わりましたが、この会話には適用できませんでした(${why})。前の設定で続けます。`,
  en: (agent, why) =>
    `The settings of agent ${agent} changed, but could not be applied to this conversation (${why}). It carries on with the settings it had.`,
};

/** The session link goes in the row's `link_url`. */
export function releaseUnappliedNoticeText(
  locale: UserLocale | null | undefined,
  agent: string,
  reason: ReleaseUnappliedReason,
): string {
  const language = locale ?? DEFAULT_USER_LOCALE;
  return COPY[language](agent, WHY[language][reason]);
}
