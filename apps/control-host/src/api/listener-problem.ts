import type { ApiErrorCode } from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import type { StructuredLogger } from "@werft-ai/observability";

export type ListenerLogger = Pick<
  StructuredLogger,
  "info" | "warn" | "withContext"
>;

/**
 * A refusal from a listener outside the Hono app, in the `/v1` error shape.
 * Nothing upstream gave the request an id, so one is made here; the log
 * line carries the same id where an API line does, and besides it only the
 * status and the code: never what the request said.
 */
export function listenerProblem(
  logger: ListenerLogger,
  status: number,
  code: ApiErrorCode,
  message: string,
  headers: Record<string, string> = {},
): Response {
  const requestId = crypto.randomUUID();
  logger.withContext({ request_id: requestId }, () => {
    if (status >= 500) logger.warn("Listener request failed", { status, code });
    else logger.info("Listener request refused", { status, code });
  });
  return problemResponse(status, code, message, { requestId, headers });
}

/**
 * The `/v1` error body alone, with no log line: for an answer whose route
 * already logs its own, or one asked again many times a minute.
 * `retryable` falls back to the error table's.
 */
export function problemResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
  options: {
    retryable?: boolean;
    details?: Readonly<Record<string, unknown>> | null;
    headers?: Record<string, string>;
    requestId?: string;
  } = {},
): Response {
  return Response.json(
    {
      error: {
        code,
        message,
        retryable: options.retryable ?? API_ERROR_DEFINITIONS[code].retryable,
        request_id: options.requestId ?? crypto.randomUUID(),
        details: options.details ?? null,
      },
    },
    { status, headers: options.headers ?? {} },
  );
}
