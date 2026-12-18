import { useEffect, useState } from "react";

/** How long a send or an answer may go unanswered before the page says why. */
export const SLOW_PENDING_MS = 3_000;

/**
 * Whether a command has been on its way for `SLOW_PENDING_MS`. The server
 * queues commands when it is busy, so a long wait is the queue, not a failure.
 */
export function useSlowPending(pending: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), SLOW_PENDING_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  // `slow` lags one effect behind `pending`; without the guard a finished
  // command would draw the line once more.
  return pending && slow;
}
