import {
  providerErrorCodeOf,
  TURN_STORAGE_UNAVAILABLE_REASON,
} from "@werft-ai/contracts";
import { type ErrorCode, isErrorCode } from "@werft-ai/contracts/errors";
import type { FinalizeInput } from "@werft-ai/platform";
import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { modelCalls } from "../schema.ts";
import { inputReceiptError } from "./finalize-terminal.ts";

/**
 * The error table's code for a turn its worker ended `failed`: null for any
 * other end, and for a failure the table has no code of. A turn the provider
 * failed takes its last call's. That call's record may still be on its way:
 * the status the engine saw then says the provider was busy, and nothing of
 * any other, which may be an answer of Werft's own.
 */
export async function failedTurnCode(
  tx: Database,
  {
    sessionId,
    turnSequence,
    terminal,
  }: {
    sessionId: string;
    turnSequence: number;
    terminal: FinalizeInput["terminal"];
  },
): Promise<ErrorCode | null> {
  if (terminal.status !== "failed") return null;
  if (terminal.reason === TURN_STORAGE_UNAVAILABLE_REASON)
    return "BACKEND_UNAVAILABLE";
  if (terminal.reason !== "api_error") {
    const { code } = inputReceiptError(terminal);
    return isErrorCode(code) && code !== "INTERNAL_ERROR" ? code : null;
  }
  const [last] = await tx
    .select({
      end: modelCalls.endedAs,
      httpStatus: modelCalls.httpStatus,
      streamError: modelCalls.streamError,
    })
    .from(modelCalls)
    .where(
      and(
        eq(modelCalls.sessionId, sessionId),
        eq(modelCalls.turnSequence, turnSequence),
        eq(modelCalls.kind, "session"),
      ),
    )
    .orderBy(desc(modelCalls.endedAt))
    .limit(1);
  return (
    (last && providerErrorCodeOf(last)) ??
    (BUSY_STATUSES.has(statusSeen(terminal.result)) ? "PROVIDER_BUSY" : null)
  );
}

const BUSY_STATUSES: ReadonlySet<unknown> = new Set([429, 529]);

function statusSeen(result: unknown): unknown {
  if (typeof result !== "object" || result === null) return null;
  const seen = result as Record<string, unknown>;
  return seen.api_error_status ?? seen.last_retry_status;
}
