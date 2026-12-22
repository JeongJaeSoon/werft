import type { WorkerEvent } from "@werft-ai/contracts";
import { payloadHash } from "@werft-ai/platform";
import { notBefore } from "./session-events.ts";

// Two submissions of one source_sequence are the same event only if every
// stored field matches: a reused sequence that moved to another turn or
// another time is a different event wearing the same number. The time stored
// is the one sent raised to `floor`, the stream's clock when it was written.
export function sameEvent(
  stored: {
    type: string;
    payload: unknown;
    turnId: number | null;
    occurredAt: Date | null;
  },
  event: WorkerEvent,
  turnRowId: number | null,
  floor: Date | null = null,
): boolean {
  return (
    stored.type === event.event &&
    stored.turnId === turnRowId &&
    stored.occurredAt?.getTime() ===
      notBefore(new Date(event.occurred_at), floor).getTime() &&
    payloadHash(stored.payload) === payloadHash(event.data)
  );
}
