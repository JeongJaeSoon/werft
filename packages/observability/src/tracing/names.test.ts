import { expect, test } from "bun:test";

import { SPAN_ATTRIBUTES, SPAN_NAMES } from "./names.ts";

// Operators search and chart by these strings; moving them into constants
// must not change a byte, and a rename is a decision of its own.
test("span names are the strings operators already search by", () => {
  expect(SPAN_NAMES).toEqual({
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
  });
});

test("attribute names are the strings operators search by", () => {
  expect(SPAN_ATTRIBUTES).toEqual({
    turnQueueWaitMs: "werft.turn.queue_wait_ms",
    errorCode: "werft.error.code",
    errorCategory: "werft.error.category",
    errorRetryable: "werft.error.retryable",
    dbQueryCount: "werft.db.query_count",
    dbDurationMs: "werft.db.duration_ms",
    messageId: "gen_ai.response.id",
    exchangeId: "werft.exchange_id",
  });
});
