import { expect } from "bun:test";
import type { ApiErrorCode } from "@werft-ai/contracts";
import { createLogger, type LogRecord } from "@werft-ai/observability";
import { errorOf } from "./api-error.ts";

/** A logger whose lines a test reads back. */
export function recordingLogger() {
  const records: LogRecord[] = [];
  const logger = createLogger({
    sinks: [{ write: (record) => void records.push(record) }],
  });
  return { logger, records };
}

const REQUEST_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The `error` an egress authorizer answers with, as {@link errorOf} reads
 * it: no retry and no details unless the test names them, and a request id
 * made for this one answer.
 */
export function authorizerError(error: {
  code: ApiErrorCode;
  message: string;
  retryable?: boolean;
  details?: unknown;
}) {
  return {
    retryable: false,
    details: null,
    ...error,
    request_id: expect.stringMatching(REQUEST_ID),
  };
}

/**
 * A listener's refusal: the status it answered before the `/v1` shape, that
 * shape as the contract parses it, and a last log line that names the same
 * request id and, of the request, only its status and code.
 */
export async function expectRefusal(
  response: Response,
  records: readonly LogRecord[],
  status: number,
  code: string,
): Promise<void> {
  expect([code, response.status]).toEqual([code, status]);
  const error = await errorOf(response);
  expect<string>(error.code).toBe(code);
  const line = records.at(-1);
  expect([code, line?.request_id, line?.fields]).toEqual([
    code,
    error.request_id,
    { status, code },
  ]);
  // A 4xx, a 429 among them, is a refusal and no failure: info, not warn.
  expect([code, line?.level]).toEqual([code, status >= 500 ? "warn" : "info"]);
}
