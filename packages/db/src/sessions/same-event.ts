import { type KeptEvent, payloadHash } from "@werft-ai/platform";
import { notBefore } from "./session-events.ts";

// Two submissions of one source_sequence are the same event only if every
// stored field matches: a reused sequence that moved to another turn or
// another time is a different event wearing the same number. The time stored
// is the one sent raised to `floor`, the stream's clock when it was written.
export function sameEvent(
  stored: {
    type: string;
    payload: unknown;
    sentHash: string | null;
    turnId: number | null;
    occurredAt: Date | null;
  },
  event: KeptEvent,
  turnRowId: number | null,
  floor: Date | null = null,
): boolean {
  return (
    stored.type === event.event &&
    stored.turnId === turnRowId &&
    stored.occurredAt?.getTime() ===
      notBefore(new Date(event.occurred_at), floor).getTime() &&
    (stored.sentHash ?? payloadHash(stored.payload)) === sentHashOf(event)
  );
}

/** Of two events in one batch, whether their worker sent the same. */
export const sentAlike = (one: KeptEvent, other: KeptEvent): boolean =>
  one.event === other.event &&
  one.occurred_at === other.occurred_at &&
  sentHashOf(one) === sentHashOf(other);

/** Of the event as its worker sent it, whatever is stored of it. */
export const sentHashOf = (event: KeptEvent): string =>
  payloadHash(event.sent_as ?? event.data);
