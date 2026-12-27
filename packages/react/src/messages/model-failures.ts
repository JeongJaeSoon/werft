/** That a turn failed, and why the model gave it no answer. */
export const modelFailuresKo = {
  "session.event.result.failed": "턴 실패",
  "session.event.modelFailed.busy": "모델이 붐벼 답하지 못했습니다",
  "session.event.modelFailed.error": "모델에서 오류가 나 답하지 못했습니다",
  "session.event.modelFailed.interrupted": "모델의 답이 도중에 끊겼습니다",
  "session.event.modelFailed.refused":
    "모델 연결이 거절되어 답하지 못했습니다. 어드민에게 연결의 키, 권한, 결제를 확인해 달라고 요청하세요",
  "session.event.modelFailed.unreached":
    "모델에 연결하지 못해 답하지 못했습니다",
} as const;

export const modelFailuresEn: Record<keyof typeof modelFailuresKo, string> = {
  "session.event.result.failed": "Turn failed",
  "session.event.modelFailed.busy": "The model was too busy to answer",
  "session.event.modelFailed.error":
    "The model ran into an error and could not answer",
  "session.event.modelFailed.interrupted":
    "The model's answer was cut off partway",
  "session.event.modelFailed.refused":
    "The model connection was refused, so there is no answer. Ask an administrator to check its key, permissions and billing",
  "session.event.modelFailed.unreached":
    "The model could not be reached, so there is no answer",
};

export const modelFailuresJa: Record<keyof typeof modelFailuresKo, string> = {
  "session.event.result.failed": "ターン失敗",
  "session.event.modelFailed.busy":
    "モデルが混み合っていて回答できませんでした",
  "session.event.modelFailed.error":
    "モデルでエラーが発生し、回答できませんでした",
  "session.event.modelFailed.interrupted": "モデルの回答が途中で途切れました",
  "session.event.modelFailed.refused":
    "モデル接続が拒否され、回答できませんでした。管理者に接続のキー、権限、支払いの確認を依頼してください",
  "session.event.modelFailed.unreached":
    "モデルに接続できず、回答できませんでした",
};
