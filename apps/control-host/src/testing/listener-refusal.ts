import { expect } from "bun:test";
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
