import { createHash } from "node:crypto";

declare const traceIdBrand: unique symbol;
/**
 * A trace id this module derived. The ingest listener's allow-sets hold
 * these alone, so an id that skipped the derivation (a turn id, say) does
 * not compile there.
 */
export type TraceId = string & { readonly [traceIdBrand]: true };

function derived(input: string): TraceId {
  return createHash("sha256")
    .update(input)
    .digest("hex")
    .slice(0, 32) as TraceId;
}

/**
 * The trace id of one turn, derived so the API, the worker, the ingest
 * listener and every log line agree on it without passing it around.
 * `turnId` is the per-session public sequence number, so the session id is
 * part of the input.
 */
export function turnTraceId(sessionId: string, turnId: number): TraceId {
  return derived(`werft.turn:${sessionId}:${turnId}`);
}

/**
 * The trace id of one conversation turn, derived as `turnTraceId` is. Its
 * prefix is another, so it never equals a session turn's.
 */
export function conversationTurnTraceId(turnId: string): TraceId {
  return derived(`werft.conversation_turn:${turnId}`);
}
