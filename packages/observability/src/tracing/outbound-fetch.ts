import { sanitizeText } from "@werft-ai/system";

import { currentSpanContext, type Tracer } from "./tracer.ts";

const METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "DELETE",
  "CONNECT",
  "OPTIONS",
  "TRACE",
  "PATCH",
]);

// A segment that may name one thing rather than a kind of thing: an id, a
// sha, a token. A lowercase word (the API's own, an owner's or a repo's
// name) stays.
const ONE_THING = /[0-9A-Z]|^.{41,}$|^[0-9a-f]{8,}$/;
// `chat.postMessage`: on Slack's host only, where `/api/<method>` names the
// call. Elsewhere a dotted segment may be a person (`john.Doe`).
const SLACK_METHOD = /^[a-z]+(\.[a-zA-Z0-9]+)+$/;

function slackMethod(url: URL, segments: readonly string[]): boolean {
  const host = url.hostname;
  return (
    (host === "slack.com" || host.endsWith(".slack.com")) &&
    segments.length === 3 &&
    segments[1] === "api" &&
    SLACK_METHOD.test(segments[2] ?? "")
  );
}

/** The path with every segment that may name one thing as `{}`; never the query. */
export function pathShape(url: URL): string {
  const segments = url.pathname.split("/");
  if (slackMethod(url, segments)) return sanitizeText(url.pathname);
  const hidden = (segment: string) =>
    ONE_THING.test(segment) || sanitizeText(segment) !== segment;
  return sanitizeText(
    segments.map((segment) => (hidden(segment) ? "{}" : segment)).join("/"),
  );
}

/**
 * `send` drawing a CLIENT span under the active span, and nothing outside
 * one. Only the method, host, port, path shape and status are written: never
 * the query, a header or a body. No `traceparent` goes out: the other end is
 * not ours to join to the trace.
 */
export function tracedFetch(tracer: Tracer, send: typeof fetch): typeof fetch {
  const traced = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    if (currentSpanContext() === undefined) return send(input, init);
    const url = new URL(input instanceof Request ? input.url : input);
    const asked = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const method = METHODS.has(asked) ? asked : "_OTHER";
    const span = tracer.startSpan(method === "_OTHER" ? "HTTP" : method, {
      kind: "client",
      attributes: {
        "http.request.method": method,
        "server.address": url.hostname,
        ...(url.port === "" ? {} : { "server.port": Number(url.port) }),
        "werft.http.path_shape": pathShape(url),
      },
    });
    try {
      const response = await send(input, init);
      span.setAttribute("http.response.status_code", response.status);
      if (response.status >= 400) {
        span.setAttribute("error.type", String(response.status));
        span.setError(String(response.status));
      }
      return response;
    } catch (error) {
      // The class only: a fetch error's message may carry the whole URL.
      const type = error instanceof Error ? error.name : "Error";
      span.setAttribute("error.type", type);
      span.setError(type);
      throw error;
    } finally {
      span.end();
    }
  };
  return Object.assign(traced, { preconnect: send.preconnect });
}
