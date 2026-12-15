import type { ApiErrorCode } from "@werft-ai/contracts";
import { problemResponse } from "../listener-problem.ts";

/**
 * A refusal no retry mends, said outright: a 503 that names no retry reads
 * as the authorizer being down, not as one that could not decide.
 */
export function problem(
  status: number,
  code: ApiErrorCode,
  message: string,
): Response {
  return problemResponse(status, code, message, { retryable: false });
}

/**
 * The store a decision is read from could not be read in time. No decision,
 * so no grant; marked apart from every other 503 because this one alone may
 * be answered differently a moment later, and the proxy asks again on it.
 */
export function undecided(
  message: string,
  reasonCode?: string,
  headers: Record<string, string> = {},
): Response {
  return problemResponse(503, "BACKEND_UNAVAILABLE", message, {
    retryable: true,
    details: reasonCode === undefined ? null : { reason_code: reasonCode },
    headers: { "retry-after": "1", ...headers },
  });
}

/** The body, or null the moment it passes `max`: the rest is never read. */
export async function readAtMost(
  request: Request,
  max: number,
): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks, total);
}
