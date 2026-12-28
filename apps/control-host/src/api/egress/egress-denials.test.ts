import { describe, expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import {
  expectRefusal,
  recordingLogger,
} from "../../testing/listener-refusal.ts";
import {
  createEgressDenialHandler,
  EGRESS_DENIALS_PATH,
  routeEgressDenials,
} from "./egress-denials.ts";

const SERVICE = "s".repeat(40);
const URL_OF = `http://authorizer.internal${EGRESS_DENIALS_PATH}`;

function setup(record = async () => ({ outcome: "recorded" })) {
  const calls: Array<{
    tokenHash: Uint8Array;
    host: string;
    port: number;
    reason?: string | undefined;
    method?: string | undefined;
    hint?: string | undefined;
  }> = [];
  const lines: string[] = [];
  const handler = createEgressDenialHandler({
    record: async (report) => {
      calls.push(report);
      return record();
    },
    logger: createLogger({
      sinks: [{ write: (record) => void lines.push(JSON.stringify(record)) }],
    }),
    token: SERVICE,
  });
  return { calls, handler, lines };
}

const post = (body: unknown, auth = `Bearer ${SERVICE}`) =>
  new Request(URL_OF, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("refusals", () => {
  test("each refusal keeps its status, in the /v1 shape, and its log line names the same request id", async () => {
    const bearer = "denials-listener-bearer";
    const report = { token: "egress-report", host: "example.com", port: 443 };
    const ask = (
      init: { method?: string; bearer?: string; body?: unknown } = {},
      headers: Record<string, string> = {},
    ) =>
      new Request(URL_OF, {
        method: init.method ?? "POST",
        headers: {
          authorization: `Bearer ${init.bearer ?? bearer}`,
          "content-type": "application/json",
          ...headers,
        },
        ...((init.method ?? "POST") === "POST"
          ? {
              body:
                typeof init.body === "string"
                  ? init.body
                  : JSON.stringify(init.body ?? report),
            }
          : {}),
      });
    // Each status is the one this listener answered before the `/v1` shape.
    const cases: Array<[number, string, Request, "store down"?]> = [
      [405, "BAD_REQUEST", ask({ method: "GET" })],
      [401, "UNAUTHORIZED", ask({ bearer: "another" })],
      [413, "PAYLOAD_TOO_LARGE", ask({}, { "content-length": "4097" })],
      [413, "PAYLOAD_TOO_LARGE", ask({ body: "x".repeat(4097) })],
      [400, "BAD_REQUEST", ask({ body: "not json" })],
      [400, "BAD_REQUEST", ask({ body: { host: "example.com" } })],
      [503, "BACKEND_UNAVAILABLE", ask(), "store down"],
    ];
    for (const [status, code, request, down] of cases) {
      const { logger, records } = recordingLogger();
      const handler = createEgressDenialHandler({
        record: async () => {
          if (down) throw new Error("down");
          return { outcome: "recorded" };
        },
        logger,
        token: bearer,
      });
      await expectRefusal(await handler(request), records, status, code);
    }
  });
});

describe("egress denial reports", () => {
  test("a report from the proxy is recorded by the token's hash", async () => {
    const { calls, handler, lines } = setup();
    const response = await handler(
      post({ token: "egress-trace-marker", host: "example.com", port: 443 }),
    );
    expect(response.status).toBe(204);
    expect(calls).toEqual([
      {
        tokenHash: hashToken("egress-trace-marker"),
        host: "example.com",
        port: 443,
      },
    ]);
    expect(lines.join("\n")).not.toContain("egress-trace-marker");
  });

  test("only the proxy's bearer reaches it", async () => {
    const { calls, handler } = setup();
    for (const auth of ["", "Bearer wrong", `Basic ${SERVICE}`]) {
      const response = await handler(
        post(
          { token: "egress-trace-marker", host: "example.com", port: 443 },
          auth,
        ),
      );
      expect(response.status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  test("a host carrying anything but a name, or a bad port, is refused", async () => {
    const { calls, handler } = setup();
    for (const body of [
      "not json",
      { token: "egress-trace-marker", host: "example.com/path", port: 443 },
      { token: "egress-trace-marker", host: "example.com?q=1", port: 443 },
      { token: "egress-trace-marker", host: "user@example.com", port: 443 },
      { token: "egress-trace-marker", host: "Example.com", port: 443 },
      { token: "egress-trace-marker", host: "example.com", port: 0 },
      { token: "t", host: "abc:def", port: 443 },
      { token: "t", host: `${"a".repeat(64)}.example`, port: 443 },
      { token: "", host: "example.com", port: 443 },
      {
        token: "egress-trace-marker",
        host: "example.com",
        port: 443,
        path: "/x",
      },
    ]) {
      expect((await handler(post(body))).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  test("a name longer than DNS allows is recorded, not refused: the store keeps it cut", async () => {
    const { calls, handler } = setup();
    const long = Array.from({ length: 6 }, () => "a".repeat(60)).join(".");
    expect(long.length).toBeGreaterThan(253);
    const token = `egress-trace-${crypto.randomUUID()}`;
    const response = await handler(post({ token, host: long, port: 443 }));
    expect(response.status).toBe(204);
    expect(calls).toEqual([
      { tokenHash: hashToken(token), host: long, port: 443 },
    ]);
  });

  test("a refusal of a request the proxy read is recorded with its reason, its method and its hint", async () => {
    const { calls, handler, lines } = setup();
    const told = `egress-trace-${crypto.randomUUID().replaceAll("-", "")}`;
    const why = { reason: "method", method: "POST", hint: "git_fetch" };
    const response = await handler(
      post({ token: told, host: "git.example.com", port: 443, ...why }),
    );
    expect(response.status).toBe(204);
    expect(calls).toEqual([
      {
        tokenHash: hashToken(told),
        host: "git.example.com",
        port: 443,
        reason: "method",
        method: "POST",
        hint: "git_fetch",
      },
    ]);
    const line = lines.find((one) => one.includes("Egress denial reported"));
    expect(JSON.parse(line ?? "{}").fields).toEqual({
      host: "git.example.com",
      port: 443,
      reason: "method",
      method: "POST",
      hint: "git_fetch",
      outcome: "recorded",
    });
    for (const reason of [
      "blocked",
      "path",
      "traversal",
      "rule_error",
      "websocket",
      "tls_handshake_failed",
      "look_around",
    ]) {
      const one = await handler(
        post({ token: told, host: "git.example.com", port: 443, reason }),
      );
      expect([reason, one.status]).toEqual([reason, 204]);
    }
  });

  test("[보안] a model call refused for its web search tool is recorded by its token's hash, and a report naming a session or a body is refused", async () => {
    const { calls, handler } = setup();
    const carried = crypto.randomUUID();
    const report = {
      token: carried,
      host: "litellm.example.com",
      port: 443,
      reason: "web_search_off",
    };
    expect((await handler(post(report))).status).toBe(204);
    expect(calls).toEqual([
      {
        tokenHash: hashToken(carried),
        host: "litellm.example.com",
        port: 443,
        reason: "web_search_off",
      },
    ]);
    // The session is the token's; no report says which, nor what the call held.
    for (const more of [
      { session_id: crypto.randomUUID() },
      { attempt_id: "att-1" },
      { body: '{"tools":[]}' },
    ]) {
      const response = await handler(post({ ...report, ...more }));
      expect([more, response.status]).toEqual([more, 400]);
    }
    expect(calls).toHaveLength(1);
  });

  test("a reason, a method or a hint off its list is refused, and so is anything said of the path", async () => {
    const { calls, handler } = setup();
    const told = `egress-trace-${crypto.randomUUID().replaceAll("-", "")}`;
    const report = { token: told, host: "git.example.com", port: 443 };
    for (const off of [
      // Off the lists is told by leaving the reason out.
      { reason: "not_listed" },
      // A connection's reasons are kept where its request is judged.
      { reason: "foreign_key" },
      { reason: "place" },
      // A cut host is no reason: the store marks it in a column of its own.
      { reason: "host_truncated" },
      { reason: "because" },
      { reason: "method", method: "M-SEARCH" },
      { reason: "method", method: "A".repeat(33) },
      { reason: "method", method: "" },
      { reason: "method", hint: "git_push" },
      { reason: "path", path: "/acme/tools.git/git-upload-pack" },
      { reason: "path", query: "token=1" },
    ]) {
      const response = await handler(post({ ...report, ...off }));
      expect([off, response.status]).toEqual([off, 400]);
    }
    expect(calls).toEqual([]);
  });

  test("a store that fails answers 503", async () => {
    const { handler } = setup(async () => {
      throw new Error("down");
    });
    const response = await handler(
      post({ token: "egress-trace-marker", host: "example.com", port: 443 }),
    );
    expect(response.status).toBe(503);
  });

  test("a kept refusal's line names its session, for the operator a refusal alert sends looking, on its own row or counted on one; one not kept names none", async () => {
    const sessionId = crypto.randomUUID();
    const answers = [
      { outcome: "recorded", sessionId },
      { outcome: "counted", sessionId },
      { outcome: "stale" },
    ];
    const reported = [];
    for (const answer of answers) {
      const { handler, lines } = setup(
        async () => answer as { outcome: string },
      );
      const response = await handler(
        post({ token: "t", host: "example.com", port: 443 }),
      );
      expect(response.status).toBe(204);
      reported.push(
        lines
          .map((line) => JSON.parse(line))
          .find((line) => line.message === "Egress denial reported"),
      );
    }
    expect(reported.map((line) => line?.session_id)).toEqual([
      sessionId,
      sessionId,
      undefined,
    ]);
    expect(reported.map((line) => line?.fields.outcome)).toEqual([
      "recorded",
      "counted",
      "stale",
    ]);
  });

  test("the denial path is taken off the authorizer's listener, nothing else", async () => {
    const seen: string[] = [];
    const route = routeEgressDenials(
      async () => {
        seen.push("denials");
        return new Response(null, { status: 204 });
      },
      async () => {
        seen.push("authorizer");
        return new Response(null, { status: 404 });
      },
    );
    await route(new Request(URL_OF, { method: "POST" }));
    await route(
      new Request("http://authorizer.internal/authorize", { method: "POST" }),
    );
    expect(seen).toEqual(["denials", "authorizer"]);
  });
});
