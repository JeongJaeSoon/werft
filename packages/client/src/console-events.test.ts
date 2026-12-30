import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConsoleEvent, ConsoleSessionChange } from "@werft-ai/contracts";
import { type ApiClientOptions, createApiClient } from "./client.ts";
import { subscribeConsoleEvents } from "./console-events.ts";
import type { ApiError } from "./errors.ts";

const change: ConsoleSessionChange = {
  session_id: randomUUID(),
  status: "running",
  open_request_ids: ["req-1"],
};

const streamOf = (text: string) =>
  new Response(text, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });

function clientWith(answers: Array<() => Response>) {
  let calls = 0;
  const fetch = async () => {
    const answer = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    if (!answer) throw new Error("no answer");
    return answer();
  };
  return {
    client: createApiClient({
      baseUrl: "https://console.test",
      fetch: fetch as unknown as NonNullable<ApiClientOptions["fetch"]>,
    }),
    calls: () => calls,
  };
}

describe("subscribeConsoleEvents", () => {
  test("delivers the frames it knows, drops the rest, and asks for a resync after a reconnect", async () => {
    const stop = new AbortController();
    const { client } = clientWith([
      () =>
        streamOf(
          [
            ": connected",
            "",
            "event: sessions",
            `data: ${JSON.stringify({ items: [change] })}`,
            "",
            "event: sessions",
            `data: ${JSON.stringify({ items: [{ session_id: 1 }] })}`,
            "",
            "event: talk",
            `data: ${JSON.stringify({ agent_id: change.session_id })}`,
            "",
            "event: talk",
            "data: {}",
            "",
            "event: something_newer",
            "data: {}",
            "",
            "",
          ].join("\n"),
        ),
      () => streamOf(": connected\n\n"),
    ]);
    const got: ConsoleEvent[] = [];
    await subscribeConsoleEvents(client, {
      signal: stop.signal,
      retry: { initialMs: 1, maxMs: 2 },
      onEvent: (event) => {
        got.push(event);
        if (event.event === "resync") stop.abort();
      },
    });
    expect(got).toEqual([
      { event: "sessions", data: { items: [change] } },
      { event: "talk", data: { agent_id: change.session_id } },
      { event: "resync", data: {} },
    ]);
  });

  test("bytes every 20 ms keep a 60 ms idle timer from firing", async () => {
    const stop = new AbortController();
    const encoder = new TextEncoder();
    let calls = 0;
    const client = createApiClient({
      baseUrl: "https://console.test",
      fetch: (async (request: Request) => {
        calls += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const timer = setInterval(() => {
                try {
                  controller.enqueue(encoder.encode(": k\n\n"));
                } catch {
                  clearInterval(timer);
                }
              }, 20);
              request.signal.addEventListener("abort", () => {
                clearInterval(timer);
                controller.error(new DOMException("aborted", "AbortError"));
              });
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }) as unknown as NonNullable<ApiClientOptions["fetch"]>,
    });
    const done = subscribeConsoleEvents(client, {
      signal: stop.signal,
      retry: { initialMs: 1, maxMs: 2, idleMs: 60 },
      onEvent: () => {},
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    stop.abort();
    await done;
    expect(calls).toBe(1);
  });

  describe("the wait before a reconnect", () => {
    // Every wait the subscription sleeps, each one run at once.
    async function waitsOf(answer: () => Response, count: number) {
      const stop = new AbortController();
      const waits: number[] = [];
      const real = globalThis.setTimeout;
      const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
        run: () => void,
        ms: number,
      ) => {
        if (ms === 45_000) return real(() => {}, 0);
        waits.push(ms);
        if (waits.length >= count) stop.abort();
        queueMicrotask(run);
        return real(() => {}, 0);
      }) as unknown as typeof setTimeout);
      const random = spyOn(Math, "random").mockReturnValue(1);
      try {
        await subscribeConsoleEvents(
          createApiClient({
            baseUrl: "https://console.test",
            fetch: (async () => answer()) as unknown as NonNullable<
              ApiClientOptions["fetch"]
            >,
          }),
          { signal: stop.signal, onEvent: () => {} },
        );
      } finally {
        timers.mockRestore();
        random.mockRestore();
      }
      return waits;
    }
    const closed = () =>
      new Response(
        new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    const greeted = () => streamOf(": connected\n\n");

    test("grows while the server answers 200 and closes before any byte", async () => {
      expect(await waitsOf(closed, 4)).toEqual([1_000, 2_000, 4_000, 8_000]);
    });

    test("starts over once a connection delivered bytes", async () => {
      expect(await waitsOf(greeted, 4)).toEqual([1_000, 1_000, 1_000, 1_000]);
    });
  });

  test("a refused credential ends the subscription", async () => {
    const { client, calls } = clientWith([
      () =>
        new Response(
          JSON.stringify({
            error: {
              code: "UNAUTHORIZED",
              message: "Authentication is required",
            },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
    ]);
    const errors: ApiError[] = [];
    await subscribeConsoleEvents(client, {
      signal: new AbortController().signal,
      onEvent: () => {},
      onError: (error) => errors.push(error),
    });
    expect(errors.map((error) => error.status)).toEqual([401]);
    expect(calls()).toBe(1);
  });
});
