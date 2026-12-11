// No imports: main.ts loads this before it knows its role.

/** What a container runtime and a terminal send to stop a role. */
export const STOP_SIGNALS = ["SIGTERM", "SIGINT"] as const;
export type StopSignal = (typeof STOP_SIGNALS)[number];

/**
 * Calls `stop` on either signal. With `once` each handler goes after its
 * first call, so a second signal ends the process the default way.
 */
export function onStopSignals(
  stop: (signal: StopSignal) => void,
  { once }: { once: boolean },
): void {
  for (const signal of STOP_SIGNALS) {
    if (once) process.once(signal, () => stop(signal));
    else process.on(signal, () => stop(signal));
  }
}
