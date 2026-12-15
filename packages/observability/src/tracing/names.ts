// Every `werft.*` span name in one place, so a move to a stable convention's
// names is one edit. HTTP spans are named by the HTTP convention instead.
export const SPAN_NAMES = {
  turn: "werft.turn",
  queueWait: "werft.queue_wait",
  workerLaunch: "werft.worker_launch",
  engineStart: "werft.engine_start",
  llmRequest: "werft.llm_request",
  tool: "werft.tool",
  permissionWait: "werft.permission_wait",
  questionWait: "werft.question_wait",
  checkpoint: "werft.checkpoint",
  slackEvent: "werft.slack_event",
  slackDelivery: "werft.slack_delivery",
} as const;

export const SPAN_ATTRIBUTES = {
  turnQueueWaitMs: "werft.turn.queue_wait_ms",
  // The same words as a log record's `error.code`, `error.category` and
  // `error.retryable`, so one search finds a failure in both.
  errorCode: "werft.error.code",
  errorCategory: "werft.error.category",
  errorRetryable: "werft.error.retryable",
} as const;
