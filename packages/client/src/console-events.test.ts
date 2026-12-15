import { describe, expect, test } from "bun:test";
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
      { event: "resync", data: {} },
    ]);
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
