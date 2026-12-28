/**
 * What the worker's loopback relays (credential-relay.ts,
 * conversation/permit-relay.ts and telemetry/engine-relay.ts) share when the
 * way on fails: the line they log and the body they pass on.
 */
import { createConsoleLogger } from "./console-logger.ts";

export type RelayWarn = (
  message: string,
  fields: Record<string, unknown>,
) => void;

/** Told of a failure before an answer began, or in the middle of one. */
export type RelayFailed = (
  phase: "before_answer" | "in_answer",
  error: unknown,
) => void;

/**
 * One line for each failure: its name and code and where it came, and nothing
 * of what was asked for.
 */
export function relayFailed(
  relay: "credential" | "permit" | "telemetry",
  warn: RelayWarn = (message, fields) =>
    createConsoleLogger().warn(message, fields),
): RelayFailed {
  return (phase, error) => {
    const { name, code, stack } = (
      error instanceof Error ? error : {}
    ) as Partial<NodeJS.ErrnoException>;
    warn("worker.relay.failed", {
      relay,
      phase,
      error: Object.assign(new Error("The relayed request failed"), {
        name: name ?? "Error",
        code,
      }),
      at: /^\s+at .*?([\w.-]+:\d+:\d+)\)?$/m.exec(stack ?? "")?.[1] ?? null,
    });
  };
}

/**
 * A fetched body on its way to whoever asked, a chunk each time one is taken.
 * Read here, not handed to a Response as it is, so that its failure is
 * `failed`'s to tell. `left` is the asker's own going, which is no failure.
 */
export function relayedBody(
  body: ReadableStream<Uint8Array> | null,
  left: AbortSignal,
  failed: RelayFailed,
  passed: (bytes: number) => void = () => {},
): ReadableStream<Uint8Array> | null {
  if (body === null) return null;
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) return controller.close();
        passed(next.value.byteLength);
        controller.enqueue(next.value);
      } catch (error) {
        if (!left.aborted) failed("in_answer", error);
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}
