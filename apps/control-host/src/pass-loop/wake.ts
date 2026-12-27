import {
  ProvenListener,
  type ProvenListenerOptions,
} from "../proven-listener.ts";
import type { PassWakeup } from "./loop.ts";

// How long a worker's container takes to end after its release commits: with
// the wakeup's gathering on top, past the p90 measured on Compose. The wake at
// once catches a quick exit, this one the rest, and the interval anything slower.
export const RELEASED_SETTLE_MS = 500;

/** The scheduler's answer to a notice on its wake channel. */
export function wakeSchedulerOn(
  wakeup: Pick<PassWakeup, "wake">,
): (payload: string) => void {
  return (payload) => {
    wakeup.wake();
    if (payload === "released") wakeup.wake(RELEASED_SETTLE_MS);
  };
}

/**
 * Hears one channel for a pass loop. While notices do not arrive the loop
 * runs at its interval alone; once they do the caller looks again, since
 * anything sent while the channel was down was missed.
 */
export class PassWakeListener extends ProvenListener {
  constructor(
    connectionString: string,
    options: Omit<ProvenListenerOptions, "name" | "unprovedMessage">,
  ) {
    super(connectionString, {
      ...options,
      name: "Pass wake listener",
      unprovedMessage:
        "Pass wake notices do not arrive on the listening connection; passes run at the interval only",
    });
  }
}
