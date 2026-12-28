import { describe, expect, test } from "bun:test";
import { fakeSecret, unsaid } from "@werft-ai/testkit/secret-shapes";

import { pathShape, tracedFetch } from "./outbound-fetch.ts";
import {
  runWithSpanContext,
  type SpanAttributeValue,
  type SpanContext,
  type StartSpanOptions,
  type Tracer,
} from "./tracer.ts";

type Drawn = {
  name: string;
  options: StartSpanOptions;
  attributes: Record<string, SpanAttributeValue>;
  error?: string;
  ended: boolean;
};

function recording() {
  const spans: Drawn[] = [];
  const tracer: Tracer = {
    startSpan(name, options) {
      const drawn: Drawn = {
        name,
        options,
        attributes: { ...options.attributes },
        ended: false,
      };
      spans.push(drawn);
      return {
        context: {
          traceId: "1".repeat(32),
          spanId: "2".repeat(16),
          sampled: true,
        },
        setAttribute: (key, value) => {
          drawn.attributes[key] = value;
        },
        setError: (message) => {
          drawn.error = message;
        },
        end: () => {
          drawn.ended = true;
        },
      };
    },
    withSpan: () => {
      throw new Error("not used");
    },
  };
  return { spans, tracer };
}

const PARENT: SpanContext = {
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  sampled: true,
};

function answering(status: number) {
  const sent: { url: string; headers: Headers }[] = [];
  const send = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response("{}", { status });
    },
    { preconnect: fetch.preconnect },
  );
  return { sent, send };
}

const shape = (url: string) => pathShape(new URL(url));

describe("pathShape", () => {
  test("ids, shas, token shapes and long segments become {}; no query stays", () => {
    expect(
      shape("https://api.github.com/repos/acme/widgets/pulls/123?per_page=100"),
    ).toBe("/repos/acme/widgets/pulls/{}");
    expect(
      shape(
        `https://api.github.com/repos/acme/widgets/git/commits/${"0f".repeat(20)}`,
      ),
    ).toBe("/repos/acme/widgets/git/commits/{}");
    expect(
      shape("https://api.github.com/app/installations/987654/access_tokens"),
    ).toBe("/app/installations/{}/access_tokens");
    expect(shape("https://h.example/hooks/deadbeefcafe/run")).toBe(
      "/hooks/{}/run",
    );
    for (const kind of ["github-pat", "slack-bot-token", "short-openai-key"]) {
      const key = fakeSecret(kind);
      expect(unsaid(shape(`https://h.example/k/${key}/v`), key)).toBe(
        "/k/{}/v",
      );
    }
    expect(shape(`https://h.example/k/${"a".repeat(41)}`)).toBe("/k/{}");
    expect(shape("https://h.example/k/token=abc")).toBe("/k/{}");
  });

  test("a lowercase segment over 40 characters becomes {}; one of 40 stays", () => {
    // `z` is not a hex digit, so only the length decides.
    expect(shape(`https://h.example/oauth/${"z".repeat(41)}`)).toBe(
      "/oauth/{}",
    );
    expect(shape(`https://h.example/oauth/${"z".repeat(40)}`)).toBe(
      `/oauth/${"z".repeat(40)}`,
    );
  });

  test("lowercase owner and repo names stay, and so does an uppercase one's {}", () => {
    expect(shape("https://api.github.com/repos/acme/widgets/pulls")).toBe(
      "/repos/acme/widgets/pulls",
    );
    expect(shape("https://api.github.com/repos/Acme/widgets")).toBe(
      "/repos/{}/widgets",
    );
  });

  test("Slack's /api/<method> keeps the method on Slack's host only", () => {
    expect(shape("https://slack.com/api/chat.postMessage")).toBe(
      "/api/chat.postMessage",
    );
    expect(
      shape("https://acme.slack.com/api/conversations.members?channel=C1"),
    ).toBe("/api/conversations.members");
    expect(shape("https://h.example/users/john.Doe")).toBe("/users/{}");
    expect(shape("https://h.example/api/chat.postMessage")).toBe("/api/{}");
    expect(shape("https://slack.com/api/oauth.v2.access")).toBe(
      "/api/oauth.v2.access",
    );
    expect(shape("https://h.example/api/oauth.v2.access")).toBe("/api/{}");
    expect(shape("https://slack.com/api/files/F0123ABC")).toBe("/api/files/{}");
  });
});

describe("tracedFetch", () => {
  test("draws a CLIENT span under the active span with method, host, path shape and status", async () => {
    const { spans, tracer } = recording();
    const { send } = answering(201);
    const traced = tracedFetch(tracer, send);
    const response = await runWithSpanContext(PARENT, () =>
      traced("https://ghe.example:8443/api/v3/repos/acme/widgets/pulls", {
        method: "post",
      }),
    );
    expect(response.status).toBe(201);
    expect(spans).toEqual([
      {
        name: "POST",
        options: expect.objectContaining({ kind: "client" }),
        attributes: {
          "http.request.method": "POST",
          "server.address": "ghe.example",
          "server.port": 8443,
          "werft.http.path_shape": "/api/{}/repos/acme/widgets/pulls",
          "http.response.status_code": 201,
        },
        ended: true,
      },
    ]);
    expect(spans[0]?.options.parent).toBeUndefined();
  });

  test("draws nothing outside a span, and sends the same request", async () => {
    const { spans, tracer } = recording();
    const { sent, send } = answering(200);
    await tracedFetch(tracer, send)("https://slack.com/api/chat.postMessage");
    expect(spans).toEqual([]);
    expect(sent.map((request) => request.url)).toEqual([
      "https://slack.com/api/chat.postMessage",
    ]);
  });

  test("sends no traceparent", async () => {
    const { tracer } = recording();
    const { sent, send } = answering(200);
    await runWithSpanContext(PARENT, () =>
      tracedFetch(tracer, send)("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { "content-type": "application/json" },
      }),
    );
    expect([...(sent[0]?.headers.keys() ?? [])]).toEqual(["content-type"]);
  });

  test("no query, header, body or token reaches an attribute", async () => {
    const { spans, tracer } = recording();
    const { send } = answering(403);
    const secret = "ghs_secretvalue0123456789";
    await runWithSpanContext(PARENT, () =>
      tracedFetch(tracer, send)(
        `https://api.github.com/repos/acme/widgets/contents/${secret}?access_token=${secret}`,
        {
          method: "PUT",
          headers: { authorization: `Bearer ${secret}` },
          body: JSON.stringify({ token: secret }),
        },
      ),
    );
    const values = Object.values(spans[0]?.attributes ?? {}).map(String);
    expect(values.some((value) => value.includes("secret"))).toBe(false);
    expect(values.some((value) => value.includes("?"))).toBe(false);
    expect(spans[0]?.attributes["error.type"]).toBe("403");
    expect(spans[0]?.error).toBe("403");
  });

  test("a failed send marks the span with the error's class, not its message", async () => {
    const { spans, tracer } = recording();
    const send = Object.assign(
      async () => {
        throw new TypeError("fetch failed: https://h.example/a?code=secret");
      },
      { preconnect: fetch.preconnect },
    );
    await expect(
      runWithSpanContext(PARENT, () =>
        tracedFetch(tracer, send)("https://h.example/a?code=secret"),
      ),
    ).rejects.toThrow(TypeError);
    expect(spans[0]?.attributes["error.type"]).toBe("TypeError");
    expect(spans[0]?.error).toBe("TypeError");
    expect(spans[0]?.ended).toBe(true);
  });

  test("a method outside HTTP's own is _OTHER", async () => {
    const { spans, tracer } = recording();
    const { send } = answering(200);
    await runWithSpanContext(PARENT, () =>
      tracedFetch(tracer, send)("https://h.example/a", { method: "PURGE" }),
    );
    expect(spans[0]?.name).toBe("HTTP");
    expect(spans[0]?.attributes["http.request.method"]).toBe("_OTHER");
  });
});
