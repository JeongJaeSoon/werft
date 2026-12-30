import type { ConsoleEvent, ConsoleSessionChange } from "@werft-ai/contracts";
import type { ApiClient } from "./client.ts";
import { type ApiError, errorFromResponse, retryHints } from "./errors.ts";
import {
  jittered,
  type RetryTiming,
  type StreamState,
  sleep,
} from "./events.ts";
import { createFrameParser, type RawFrame } from "./sse.ts";

export interface ConsoleSubscribeOptions {
  /** The caller's way to stop; the returned promise resolves once it aborts. */
  readonly signal: AbortSignal;
  readonly onEvent: (event: ConsoleEvent) => void;
  readonly onState?: (state: StreamState) => void;
  /** A refusal the stream does not come back from; the subscription has ended. */
  readonly onError?: (error: ApiError) => void;
  readonly retry?: Pick<RetryTiming, "initialMs" | "maxMs" | "idleMs">;
}

const isChange = (value: unknown): value is ConsoleSessionChange => {
  const change = value as Partial<ConsoleSessionChange> | null;
  return (
    typeof change?.session_id === "string" &&
    typeof change.status === "string" &&
    Array.isArray(change.open_request_ids) &&
    change.open_request_ids.every((id) => typeof id === "string")
  );
};

// A frame of a kind this client does not know is dropped: a newer server
// may say more than it reads.
function readConsoleFrame(raw: RawFrame): ConsoleEvent | null {
  if (raw.event === "resync") return { event: "resync", data: {} };
  if (raw.event !== "sessions" && raw.event !== "talk") return null;
  try {
    const data = JSON.parse(raw.data) as {
      items?: unknown;
      agent_id?: unknown;
    };
    if (raw.event === "talk")
      return typeof data?.agent_id === "string"
        ? { event: "talk", data: { agent_id: data.agent_id } }
        : null;
    const items = Array.isArray(data?.items) ? data.items : [];
    return items.length > 0 && items.every(isChange)
      ? { event: "sessions", data: { items } }
      : null;
  } catch {
    return null;
  }
}

/**
 * GET /v1/console/stream over fetch, reconnecting after any drop. Its frames
 * only hurry a screen along, so nothing is replayed: a reconnect is followed
 * by a `resync` for the screen to read again.
 */
export async function subscribeConsoleEvents(
  client: ApiClient,
  options: ConsoleSubscribeOptions,
): Promise<void> {
  const { signal } = options;
  const initialMs = options.retry?.initialMs ?? 1_000;
  const maxMs = options.retry?.maxMs ?? 30_000;
  const idleMs = options.retry?.idleMs ?? 45_000;
  let backoff = initialMs;
  let opened = 0;

  /** One connection; resolves to the wait before the next, or null to end. */
  const connect = async (): Promise<number | null> => {
    if (signal.aborted) return null;
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    signal.addEventListener("abort", stop, { once: true });
    let idle: ReturnType<typeof setTimeout> | undefined;
    const touch = () => {
      clearTimeout(idle);
      idle = setTimeout(stop, idleMs);
    };
    touch();
    try {
      const open = () =>
        client.GET("/v1/console/stream", {
          headers: { accept: "text/event-stream" },
          parseAs: "stream",
          signal: attempt.signal,
        });
      let result: Awaited<ReturnType<typeof open>>;
      try {
        result = await open();
      } catch {
        return signal.aborted ? null : jittered(backoff);
      }
      const { data: body, error, response } = result;
      if (!response.ok) {
        const { retryAfterMs } = retryHints(response, error);
        if (response.status === 429 || response.status === 503)
          return retryAfterMs ? retryAfterMs : jittered(backoff);
        if (response.status >= 500 || response.status === 408)
          return jittered(backoff);
        options.onError?.(errorFromResponse(response, error));
        return null;
      }
      if (!body) return jittered(backoff);
      opened += 1;
      options.onState?.("open");
      // What changed while it was down went untold.
      if (opened > 1) options.onEvent({ event: "resync", data: {} });
      const reader = body.getReader();
      const decoder = new TextDecoder();
      const parser = createFrameParser();
      for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch {
          break;
        }
        if (chunk.done) break;
        // A server that answers 200 and closes at once never lets the wait
        // start over: only bytes show it is really there.
        backoff = initialMs;
        touch();
        for (const raw of parser.push(
          decoder.decode(chunk.value, { stream: true }),
        )) {
          if (signal.aborted) break;
          const event = readConsoleFrame(raw);
          if (event !== null) options.onEvent(event);
        }
      }
      await reader.cancel().catch(() => {});
      return signal.aborted ? null : jittered(backoff);
    } finally {
      clearTimeout(idle);
      signal.removeEventListener("abort", stop);
    }
  };

  try {
    while (!signal.aborted) {
      options.onState?.("connecting");
      const wait = await connect();
      if (wait === null) return;
      backoff = Math.min(backoff * 2, maxMs);
      await sleep(wait, signal);
    }
  } finally {
    options.onState?.("closed");
  }
}
