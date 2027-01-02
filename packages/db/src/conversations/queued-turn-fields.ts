import { conversationRuntimeTurnSchema } from "@werft-ai/contracts";
import type { QueuedConversationTurn } from "@werft-ai/platform";

/**
 * While an upgrade replaces the servers one by one, a turn queued by a newer
 * one may be read by an older one that does not know all its fields. Every
 * field added to a queued turn is declared here with what such a server does:
 *
 * - `left_out`: it runs the turn without the field. Only for what the turn does
 *   as well without, never for a check, a permission or a limit.
 * - `needed`: it leaves the turn in the queue, for a server that knows it.
 *
 * A field not declared is `needed` to any server that does not know it. A
 * declaration may go once no supported upgrade starts from a release without
 * the field.
 */
export const QUEUED_TURN_FIELDS_ADDED: Partial<
  Record<keyof QueuedConversationTurn, "left_out" | "needed">
> = {
  // A runtime of an older release runs the turn without it too.
  answer_expected: "left_out",
};

export const queuedTurnSchema = conversationRuntimeTurnSchema.omit({
  lease_id: true,
  lease_expires_at: true,
});
type QueuedTurnSchema = Pick<typeof queuedTurnSchema, "shape" | "safeParse">;

/**
 * How long a turn at the front of its topic waits for a server that reads it:
 * longer than an upgrade runs old and new servers side by side.
 */
export const UNREAD_TURN_WAIT_MS = 5 * 60_000;

/** Beside the turn's fields: those of them a server may run it without. */
const LEFT_OUT = "fields_left_out";

/** The turn as the queue keeps it; no more than its fields while none is new. */
export function writtenTurn(
  turn: QueuedConversationTurn,
  added: Readonly<
    Record<string, "left_out" | "needed">
  > = QUEUED_TURN_FIELDS_ADDED,
): string {
  const leftOut = Object.keys(turn).filter((f) => added[f] === "left_out");
  return JSON.stringify(
    leftOut.length === 0 ? turn : { ...turn, [LEFT_OUT]: leftOut },
  );
}

/**
 * A turn `writtenTurn` wrote, without the fields not known here it may run
 * without; null when this server does not read it whole otherwise.
 */
export function readTurn(
  written: string,
  schema: QueuedTurnSchema = queuedTurnSchema,
): QueuedConversationTurn | null {
  const { [LEFT_OUT]: leftOut, ...fields } = JSON.parse(written);
  for (const field of Array.isArray(leftOut) ? leftOut : []) {
    if (!(field in schema.shape)) delete fields[field];
  }
  return schema.safeParse(fields).data ?? null;
}
