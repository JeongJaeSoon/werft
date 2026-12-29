/**
 * The demo build's whole backend: GET answers come from recorded fixtures,
 * every other method is refused with DEMO_READ_ONLY, and nothing leaves the
 * page. Timestamps move forward by the time since the recording, so "expires
 * in 3 days" and "2 hours ago" read the same on any day.
 */

export type DemoResponse =
  | { readonly status: number; readonly json: unknown }
  | { readonly status: number; readonly sse: string };

export interface DemoFixtures {
  readonly recorded_at: string;
  /** Keyed by fixtureKey(url). */
  readonly responses: Readonly<Record<string, DemoResponse>>;
}

export interface DemoFetchOptions {
  readonly now?: () => number;
  /** Called for each refused write, before its answer. */
  readonly onWrite?: (method: string, path: string) => void;
}

export const DEMO_READ_ONLY = "DEMO_READ_ONLY";

const KEEPALIVE_MS = 15_000;
const DAY_MS = 86_400_000;
const DATE_TIME =
  /"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))"/g;
const DATE = /"(\d{4}-\d{2}-\d{2})"/g;

/** Path plus the query sorted by name, so parameter order never misses. */
export function fixtureKey(url: URL): string {
  const params = [...url.searchParams].sort(([a, av], [b, bv]) =>
    a === b ? av.localeCompare(bv) : a.localeCompare(b),
  );
  const query = new URLSearchParams(params).toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}

/**
 * The exact recording, or else the one on the same path sharing the most
 * query parameters: a screen asks for date ranges computed from today. A
 * parameter with another value counts for less, but tells one range's
 * recording from an answer to another question.
 */
function findResponse(
  fixtures: DemoFixtures,
  url: URL,
): DemoResponse | undefined {
  const exact = fixtures.responses[fixtureKey(url)];
  if (exact) return exact;
  let best: DemoResponse | undefined;
  let bestScore = -1;
  for (const [key, response] of Object.entries(fixtures.responses)) {
    const recorded = new URL(key, url.origin);
    if (recorded.pathname !== url.pathname) continue;
    let score = 0;
    for (const [name, value] of url.searchParams)
      if (recorded.searchParams.getAll(name).includes(value)) score += 2;
      else if (recorded.searchParams.has(name)) score += 1;
    if (score > bestScore) {
      best = response;
      bestScore = score;
    }
  }
  return best;
}

/** A tool's calls are recorded once; the `outcome` asked for picks among them. */
function ofOutcome(json: unknown, outcome: string | null): unknown {
  const calls = (json as { calls?: readonly { outcome?: string }[] } | null)
    ?.calls;
  return outcome === null || calls === undefined
    ? json
    : {
        ...(json as object),
        calls: calls.filter((call) => call.outcome === outcome),
      };
}

/** An access log is recorded whole; what the screen asks for picks from it. */
function ofLog(json: unknown, url: URL): unknown {
  if (!url.pathname.endsWith("/egress-log")) return json;
  const { items } = json as {
    items: readonly {
      result: string;
      agent_id: string | null;
      host: string;
      port: number;
    }[];
  };
  const result = url.searchParams.get("result");
  const agent = url.searchParams.get("agent_id");
  const q = url.searchParams.get("q")?.toLowerCase() ?? "";
  return {
    ...(json as object),
    items: items.filter(
      (line) =>
        (result === null || line.result === result) &&
        (agent === null || line.agent_id === agent) &&
        `${line.host}:${line.port}`.includes(q),
    ),
  };
}

/**
 * Moves each timestamp by `deltaMs` and each date by `days`. The caller counts
 * the days between UTC dates: rounding the delta would move a day's figures
 * ahead of the console's UTC day from the afternoon of the recording on.
 */
export function shiftTimes(
  text: string,
  deltaMs: number,
  days: number,
): string {
  if (deltaMs === 0 && days === 0) return text;
  return text
    .replace(DATE_TIME, (whole, value: string) => {
      const time = Date.parse(value);
      return Number.isNaN(time)
        ? whole
        : `"${new Date(time + deltaMs).toISOString()}"`;
    })
    .replace(DATE, (whole, value: string) => {
      const time = Date.parse(`${value}T00:00:00Z`);
      return Number.isNaN(time)
        ? whole
        : `"${new Date(time + days * DAY_MS).toISOString().slice(0, 10)}"`;
    });
}

/** The frames after `lastEventId`, or all of them. */
function framesAfter(body: string, lastEventId: string | null): string {
  if (!lastEventId) return body;
  const frames = body.split("\n\n");
  const index = frames.findIndex((frame) =>
    frame.split("\n").includes(`id: ${lastEventId}`),
  );
  return index < 0 ? body : frames.slice(index + 1).join("\n\n");
}

function errorResponse(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message, retryable: false } },
    { status },
  );
}

/**
 * A recorded stream replays, then stays open with keepalives (as the server's
 * does) until the caller aborts: closing it would reconnect in a loop.
 */
function streamResponse(body: string, signal: AbortSignal): Response {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const stop = () => {
        clearInterval(timer);
        controller.error(signal.reason);
      };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      if (body) controller.enqueue(encoder.encode(body));
      timer = setInterval(
        () => controller.enqueue(encoder.encode(": keepalive\n\n")),
        KEEPALIVE_MS,
      );
    },
    cancel() {
      clearInterval(timer);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream" },
  });
}

export function createDemoFetch(
  fixtures: DemoFixtures,
  options: DemoFetchOptions = {},
): typeof fetch {
  const now = options.now ?? Date.now;
  const recordedAt = Date.parse(fixtures.recorded_at);
  const demoFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (request.method !== "GET") {
      options.onWrite?.(request.method, url.pathname);
      return errorResponse(
        403,
        DEMO_READ_ONLY,
        "This read-only demo does not save changes.",
      );
    }
    const found = findResponse(fixtures, url);
    if (!found)
      return errorResponse(404, "NOT_FOUND", "Not part of the demo data.");
    const at = now();
    const delta = Number.isNaN(recordedAt) ? 0 : at - recordedAt;
    const days = Number.isNaN(recordedAt)
      ? 0
      : Math.floor(at / DAY_MS) - Math.floor(recordedAt / DAY_MS);
    if ("sse" in found)
      return streamResponse(
        shiftTimes(
          framesAfter(found.sse, request.headers.get("last-event-id")),
          delta,
          days,
        ),
        request.signal,
      );
    if (found.status === 204) return new Response(null, { status: 204 });
    const json = ofLog(
      ofOutcome(found.json, url.searchParams.get("outcome")),
      url,
    );
    return new Response(shiftTimes(JSON.stringify(json), delta, days), {
      status: found.status,
      headers: { "content-type": "application/json" },
    });
  };
  return demoFetch as typeof fetch;
}
