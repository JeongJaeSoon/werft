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
  return Response.json(
    {
      error: {
        code,
        message,
        retryable: API_ERROR_DEFINITIONS[code].retryable,
        request_id: requestId,
        details: null,
      },
    },
    { status, headers },
  );
}
