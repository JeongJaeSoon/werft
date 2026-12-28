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
  // On the span the statements ran under, which are not drawn one by one.
  dbQueryCount: "werft.db.query_count",
  dbDurationMs: "werft.db.duration_ms",
  // On a model call's span: the number the provider gave its answer, by the
  // OpenTelemetry convention's name, and the call's own (`exchange_id` in the
  // logs), which the ingest listener adds as the worker is never told it.
  messageId: "gen_ai.response.id",
  exchangeId: "werft.exchange_id",
} as const;

/**
 * What a span the session worker or the conversation runtime drew may say of
 * its work, each a number or one word. Any other attribute stays inside: a
 * name not listed here may be one that carries what a person or a model
 * wrote. The turn spans' test fails on an attribute drawn and not listed.
 */
export const WORKER_SPAN_ATTRIBUTES: ReadonlySet<string> = new Set([
  "error.type",
  "gen_ai.tool.call.id",
  "gen_ai.tool.name",
  "gen_ai.usage.cache_creation.input_tokens",
  "gen_ai.usage.cache_read.input_tokens",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "service.name",
  "service.namespace",
  "service.version",
  "werft.answer_surface",
  "werft.checkpoint_revision",
  "werft.pending_request_id",
  "werft.permission_decision",
  "werft.permission_grant",
  "werft.question_decision",
  "werft.telemetry_dropped",
  "werft.tool.decision",
  "werft.tool.decision_basis",
  "werft.turn.status",
  "werft.turn_id",
  SPAN_ATTRIBUTES.errorCategory,
  SPAN_ATTRIBUTES.errorCode,
  SPAN_ATTRIBUTES.errorRetryable,
  SPAN_ATTRIBUTES.messageId,
  SPAN_ATTRIBUTES.turnQueueWaitMs,
]);

// A database span is named by the database convention: the statement's
// leading word when it is one of these, the system's name otherwise. Never a
// table: the name stays one of a fixed few.
export const DB_SYSTEM = "postgresql";
export const DB_OPERATIONS: ReadonlySet<string> = new Set([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "WITH",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
  "SET",
  "LOCK",
]);
