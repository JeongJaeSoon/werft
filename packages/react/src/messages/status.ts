/**
 * Status words for the axes `sessions.ts` has no keys for, and the axis
 * names a screen reader hears first. The session and admission words are
 * `sessions.status.*` and `sessions.admission.*`.
 */
export const statusKo = {
  "status.axis.session": "작업",
  "status.axis.admission": "세션",
  "status.axis.turn": "턴",
  "status.axis.receipt": "접수",
  "status.axis.execution": "실행",

  "status.turn.queued": "대기 중",
  "status.turn.running": "작업 중",
  "status.turn.needs_input": "답변 대기",
  "status.turn.completed": "완료",
  "status.turn.failed": "실패",
  "status.turn.interrupted": "중단됨",
  "status.turn.cancelled": "취소됨",
  "status.turn.outcome_unknown": "결과 미확정",

  "status.receipt.accepted": "접수됨",
  "status.receipt.succeeded": "확정됨",
  "status.receipt.failed": "실패",
  "status.receipt.unknown": "결과 미확정",

  "status.execution.pending": "준비 중",
  "status.execution.running": "실행 중",
  "status.execution.suspended": "멈춤",
  "status.execution.terminating": "정리 중",
  "status.execution.terminated": "정리됨",
  "status.execution.unknown": "상태 미확인",

  "status.stale": "갱신 지연",
  "status.staleHint": "마지막으로 확인한 값입니다",
} as const;

export const statusEn: Record<keyof typeof statusKo, string> = {
  "status.axis.session": "Work",
  "status.axis.admission": "Session",
  "status.axis.turn": "Turn",
  "status.axis.receipt": "Receipt",
  "status.axis.execution": "Execution",

  "status.turn.queued": "Queued",
  "status.turn.running": "Working",
  "status.turn.needs_input": "Waiting for an answer",
  "status.turn.completed": "Completed",
  "status.turn.failed": "Failed",
  "status.turn.interrupted": "Interrupted",
  "status.turn.cancelled": "Cancelled",
  "status.turn.outcome_unknown": "Outcome unknown",

  "status.receipt.accepted": "Accepted",
  "status.receipt.succeeded": "Confirmed",
  "status.receipt.failed": "Failed",
  "status.receipt.unknown": "Outcome unknown",

  "status.execution.pending": "Preparing",
  "status.execution.running": "Running",
  "status.execution.suspended": "Suspended",
  "status.execution.terminating": "Shutting down",
  "status.execution.terminated": "Shut down",
  "status.execution.unknown": "State unknown",

  "status.stale": "Out of date",
  "status.staleHint": "This is the last value seen",
};

export const statusJa: Record<keyof typeof statusKo, string> = {
  "status.axis.session": "作業",
  "status.axis.admission": "セッション",
  "status.axis.turn": "ターン",
  "status.axis.receipt": "受付",
  "status.axis.execution": "実行",

  "status.turn.queued": "待機中",
  "status.turn.running": "作業中",
  "status.turn.needs_input": "回答待ち",
  "status.turn.completed": "完了",
  "status.turn.failed": "失敗",
  "status.turn.interrupted": "中断",
  "status.turn.cancelled": "キャンセル済み",
  "status.turn.outcome_unknown": "結果未確定",

  "status.receipt.accepted": "受付済み",
  "status.receipt.succeeded": "確定済み",
  "status.receipt.failed": "失敗",
  "status.receipt.unknown": "結果未確定",

  "status.execution.pending": "準備中",
  "status.execution.running": "実行中",
  "status.execution.suspended": "停止",
  "status.execution.terminating": "終了処理中",
  "status.execution.terminated": "終了処理済み",
  "status.execution.unknown": "状態不明",

  "status.stale": "更新遅延",
  "status.staleHint": "最後に確認した値です",
};
