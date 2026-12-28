/**
 * What a turn's events say as it runs, how it ended, and why the model gave
 * it no answer.
 */
export const turnOutputKo = {
  "session.event.init": "세션 시작",
  "session.event.vcsChanged": "작업 트리 변경",
  "session.event.thinkingTokens": "생각 중 ({count})",
  "session.event.thought": "생각함",
  "session.event.toolResult": "{tool} 결과",
  "session.event.toolResult.unknown": "도구 결과",
  "session.event.toolResult.ok": "성공",
  "session.event.toolResult.error": "오류",
  "session.event.toolResult.notRun": "실행 안 함",
  "session.event.toolResult.lines": "{count}줄",
  "session.event.result.failed": "턴 실패",
  "session.event.modelFailed.busy": "모델이 붐벼 답하지 못했습니다",
  "session.event.modelFailed.error": "모델에서 오류가 나 답하지 못했습니다",
  "session.event.modelFailed.interrupted": "모델의 답이 도중에 끊겼습니다",
  "session.event.modelFailed.refused":
    "모델 연결이 거절되어 답하지 못했습니다. 어드민에게 연결의 키, 권한, 결제를 확인해 달라고 요청하세요",
  "session.event.modelFailed.unreached":
    "모델에 연결하지 못해 답하지 못했습니다",
  "session.event.result.success": "턴 완료",
  "session.event.result.other": "턴 끝남({subtype})",
  "session.event.result.tokens": "토큰 {count}",
} as const;

export const turnOutputEn: Record<keyof typeof turnOutputKo, string> = {
  "session.event.init": "Session started",
  "session.event.vcsChanged": "Working tree changed",
  "session.event.thinkingTokens": "Thinking ({count})",
  "session.event.thought": "Thought",
  "session.event.toolResult": "{tool} result",
  "session.event.toolResult.unknown": "Tool result",
  "session.event.toolResult.ok": "Succeeded",
  "session.event.toolResult.error": "Failed",
  "session.event.toolResult.notRun": "Not run",
  "session.event.toolResult.lines": "{count} lines",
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
  "session.event.result.success": "Turn complete",
  "session.event.result.other": "Turn ended ({subtype})",
  "session.event.result.tokens": "{count} tokens",
};

export const turnOutputJa: Record<keyof typeof turnOutputKo, string> = {
  "session.event.init": "セッション開始",
  "session.event.vcsChanged": "作業ツリーの変更",
  "session.event.thinkingTokens": "思考中（{count}）",
  "session.event.thought": "思考内容",
  "session.event.toolResult": "{tool}の結果",
  "session.event.toolResult.unknown": "ツール結果",
  "session.event.toolResult.ok": "成功",
  "session.event.toolResult.error": "エラー",
  "session.event.toolResult.notRun": "未実行",
  "session.event.toolResult.lines": "{count}行",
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
  "session.event.result.success": "ターン完了",
  "session.event.result.other": "ターン終了（{subtype}）",
  "session.event.result.tokens": "{count}トークン",
};
