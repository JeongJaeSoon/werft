import { describe, expect, test } from "bun:test";
import type { LogError, LogRecord } from "@werft-ai/system/log-record";
import {
  logLinesOf,
  WORKER_ERROR_PARTS,
  WORKER_LINE_PARTS,
  withoutWords,
} from "./log-lines.ts";
import { otlpLogOf } from "./log-records.ts";

const SAID = "what the user wrote";
const AT = "2026-12-01T00:00:00.000Z";

describe("[보안] a worker's line on its way out", () => {
  test("no part that can hold a sentence carries one, whichever part it is put in", () => {
    const everywhere = (parts: object) =>
      Object.fromEntries(Object.keys(parts).map((part) => [part, SAID]));
    const record = {
      ...everywhere(WORKER_LINE_PARTS),
      timestamp: AT,
      level: "error",
      error: everywhere(WORKER_ERROR_PARTS),
      fields: { [SAID]: SAID },
      // One nobody named: a newer worker's.
      transcript: SAID,
    } as unknown as LogRecord;
    const out = withoutWords(record);
    expect(JSON.stringify(out)).not.toContain(SAID);
    expect(out).toEqual({
      timestamp: AT,
      level: "error",
      event: "worker.line",
      message: "worker.line",
      error: { kind: "Error", message: "worker.line" },
    });
  });

  test("a name goes only up to eighty characters", () => {
    const eventOf = (event: string) =>
      withoutWords({ timestamp: AT, level: "info", message: SAID, event })
        .event;
    expect(eventOf("x".repeat(80))).toHaveLength(80);
    expect(eventOf("x".repeat(81))).toBe("worker.line");
  });

  test("what says what happened, and to what, goes", () => {
    const error = {
      code: "MODEL_REFUSED",
      type: "service_refused",
      category: "upstream",
      retryable: false,
      kind: "TypeError",
      message: SAID,
    } as unknown as LogError;
    expect(
      withoutWords({
        timestamp: AT,
        level: "warn",
        event: "turn.failed",
        message: SAID,
        session_id: "s-1",
        // Another service's names are not the worker's to hand over.
        error: { ...error, source: "one-word", source_code: "one-word" },
      }),
    ).toEqual({
      timestamp: AT,
      level: "warn",
      event: "turn.failed",
      message: "turn.failed",
      session_id: "s-1",
      error: { ...error, message: "turn.failed" },
    });
  });
});

test("lines are read as they were written, and what is no line is counted", () => {
  const line: LogRecord = {
    timestamp: AT,
    level: "info",
    event: "pass.done",
    message: "Pass done",
    fields: { rows: 3 },
  };
  expect(
    logLinesOf(
      `${JSON.stringify(line)}\n\n{"level":"info"}\nnull\n${JSON.stringify({ ...line, trace_id: "not a trace" })}\n`,
    ),
  ).toEqual({ records: [line, line], unread: 2 });
});

test("a line as a monitoring tool is given it: its level, name, ids and error under the convention's names", () => {
  const resource = { "service.name": "werft-api" };
  expect(
    otlpLogOf(
      {
        timestamp: AT,
        level: "error",
        service: "werft-api",
        version: "1",
        event: "turn.failed",
        message: "Turn failed",
        session_id: "s-1",
        trace_id: "0af7651916cd43dd8448eb211c80319c",
        span_id: "b7ad6b7169203331",
        error: {
          kind: "TypeError",
          code: "MODEL_REFUSED",
          message: SAID,
          stack: SAID,
          source: "github",
          causes: [{ kind: "Error", message: SAID, source_code: "ENOENT" }],
        } as LogError,
        fields: { attempts: 2, expires_at: new Date(0), none: null },
      },
      resource,
    ),
  ).toEqual({
    resource,
    atMs: Date.parse(AT),
    severity: { number: 17, text: "error" },
    body: "Turn failed",
    eventName: "turn.failed",
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: "b7ad6b7169203331",
    attributes: {
      "werft.session_id": "s-1",
      "werft.attempts": 2,
      "werft.expires_at": "1970-01-01T00:00:00.000Z",
      "error.type": "MODEL_REFUSED",
      "exception.type": "TypeError",
      "werft.error.source": "github",
      "werft.error.causes": [{ kind: "Error", source_code: "ENOENT" }],
    },
  });
});
