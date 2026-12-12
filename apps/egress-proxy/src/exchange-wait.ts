import type { Admission } from "./admission.ts";
import type { ExchangeLine, Place } from "./exchange-line.ts";
import type { EgressPurpose } from "./purposes.ts";
import type { createHeldBodies, HeldBody } from "./request-bodies.ts";

/** Why an exchange's wait gave it nothing. */
export type WaitEnded = "gone" | "wait_room" | "client" | "line" | "body_room";

/**
 * An exchange's wait, in order: for one of its client's own slots, for one
 * of the line's, then for its body's room. The room is taken with the slot
 * in hand: a body not yet read is not held, so a body waiting for a slot
 * would hold its bytes for nothing. Each wait ends at the place's
 * `waitEndsAt`, and a place whose wait ended so is kept: the request sent
 * again stands where it stood. Past the client slots' wait room it is turned
 * away at once. What it took, released in one call; or why it got nothing,
 * with all it took let go.
 */
export async function waitTurn(
  lines: {
    clientSlots: Admission;
    turnLine: ExchangeLine;
    reserveBody: ReturnType<typeof createHeldBodies>;
  },
  exchange: {
    client: string;
    place: Place;
    bytes: number;
    purpose: EgressPurpose;
  },
  gone: AbortSignal,
): Promise<HeldBody | WaitEnded> {
  const { client, place } = exchange;
  const endsAt = lines.turnLine.waitEndsAt(place);
  const ended = new AbortController();
  const timer = setTimeout(() => ended.abort(), endsAt - performance.now());
  const own = await lines.clientSlots.admit(
    client,
    AbortSignal.any([gone, ended.signal]),
  );
  clearTimeout(timer);
  if (own === null) {
    if (gone.aborted) return "gone";
    if (!ended.signal.aborted) return "wait_room";
    lines.turnLine.keep(place);
    return "client";
  }
  // The line keeps the place of a wait it ends itself.
  const slot = await lines.turnLine.enter(place, gone);
  if (slot === null) {
    own();
    return gone.aborted ? "gone" : "line";
  }
  const body = await lines.reserveBody(exchange.bytes, exchange.purpose, {
    place,
    endsAt,
    gone,
  });
  if (body === null) {
    slot();
    own();
    if (gone.aborted) return "gone";
    lines.turnLine.keep(place);
    return "body_room";
  }
  return {
    release: () => {
      body.release();
      slot();
      own();
    },
  };
}
