// No imports: main.ts loads this before it knows its role.

/**
 * The `service` of every log line a process of this executable writes: one
 * per role, and one for every operator's command and one-shot job. Datadog
 * labels and monitors name the same values (infra/compose.datadog.yml).
 */
export const LOG_SERVICES = {
  api: "werft-api",
  metrics: "werft-metrics",
  scheduler: "werft-scheduler",
  reconciler: "werft-reconciler",
  slack: "werft-slack",
  cli: "werft-cli",
} as const;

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
