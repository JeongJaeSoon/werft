import { describe, expect, test } from "bun:test";
import {
  createDenialReporter,
  denialHintOf,
  reportedMethodOf,
} from "./denial-report.ts";
import type { ProxyLogger } from "./logger.ts";

const silent: ProxyLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const token = `egress-trace-${crypto.randomUUID().replaceAll("-", "")}`;

/** A fake authorizer that answers each report by `answer`, and keeps them. */
function reportsTo(answer: (body: Record<string, unknown>) => number) {
  const received: Array<Record<string, unknown>> = [];
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      received.push(body);
      return new Response(null, { status: answer(body) });
    },
  });
  const settled = async (count: number) => {
    const until = Date.now() + 5_000;
    while (received.length < count && Date.now() < until) await Bun.sleep(5);
    await Bun.sleep(30);
  };
  return { authorizer, received, settled };
}

describe("a refusal with a reason", () => {
  test("is reported with its reason, its method and its hint", async () => {
    const { authorizer, received, settled } = reportsTo(() => 204);
    try {
      const report = createDenialReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: crypto.randomUUID(),
        logger: silent,
      });
      report({
        token,
        host: "git.example.com",
        port: 443,
        reason: "method",
        method: "POST",
        hint: "git_fetch",
      });
      await settled(1);
      expect(received).toEqual([
        {
          token,
          host: "git.example.com",
          port: 443,
          reason: "method",
          method: "POST",
          hint: "git_fetch",
        },
      ]);
    } finally {
      authorizer.stop(true);
    }
  });

  test("an API from before the reason refuses its shape, and is told the address alone, once", async () => {
    const { authorizer, received, settled } = reportsTo((body) =>
      "reason" in body ? 400 : 204,
    );
    try {
      const report = createDenialReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: crypto.randomUUID(),
        logger: silent,
      });
      report({
        token,
        host: "api.example.com",
        port: 443,
        reason: "path",
        method: "GET",
      });
      await settled(2);
      expect(received).toEqual([
        {
          token,
          host: "api.example.com",
          port: 443,
          reason: "path",
          method: "GET",
        },
        { token, host: "api.example.com", port: 443 },
      ]);
    } finally {
      authorizer.stop(true);
    }
  });

  test("the same refusal is not reported again within its memory, and another is", async () => {
    const { authorizer, received, settled } = reportsTo(() => 204);
    try {
      let at = 0;
      const report = createDenialReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: crypto.randomUUID(),
        logger: silent,
        reasonMemoryMs: 5_000,
        now: () => at,
      });
      const refused = {
        token,
        host: "api.example.com",
        port: 443,
        reason: "method",
        method: "POST",
      } as const;
      report(refused);
      report(refused);
      report({ ...refused, method: "DELETE" });
      at = 4_999;
      report(refused);
      at = 5_000;
      report(refused);
      await settled(3);
      expect(received.map((one) => one.method)).toEqual([
        "POST",
        "DELETE",
        "POST",
      ]);
    } finally {
      authorizer.stop(true);
    }
  });

  test("a refusal off the lists, which carries no reason, is reported each time", async () => {
    const { authorizer, received, settled } = reportsTo(() => 204);
    try {
      const report = createDenialReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: crypto.randomUUID(),
        logger: silent,
      });
      report({ token, host: "off.example.com", port: 443 });
      report({ token, host: "off.example.com", port: 443 });
      await settled(2);
      expect(received).toHaveLength(2);
    } finally {
      authorizer.stop(true);
    }
  });
});

describe("what a refusal's report keeps of the request", () => {
  test("the git fetch hint is a POST whose path ends in /git-upload-pack, and nothing else", () => {
    expect(denialHintOf("POST", "/acme/tools.git/git-upload-pack")).toBe(
      "git_fetch",
    );
    expect(denialHintOf("POST", "/git-upload-pack")).toBe("git_fetch");
    expect(denialHintOf("GET", "/acme/tools.git/git-upload-pack")).toBe(
      undefined,
    );
    expect(denialHintOf("POST", "/acme/tools.git/git-receive-pack")).toBe(
      undefined,
    );
    expect(denialHintOf("POST", "/acme/git-upload-pack/x")).toBe(undefined);
    expect(denialHintOf(undefined, "/git-upload-pack")).toBe(undefined);
  });

  test("a method is reported only when it is letters, 32 at most", () => {
    expect(reportedMethodOf("POST")).toEqual({ method: "POST" });
    expect(reportedMethodOf("propfind")).toEqual({ method: "propfind" });
    expect(reportedMethodOf("A".repeat(32))).toEqual({
      method: "A".repeat(32),
    });
    expect(reportedMethodOf("A".repeat(33))).toEqual({});
    expect(reportedMethodOf("M-SEARCH")).toEqual({});
    expect(reportedMethodOf(undefined)).toEqual({});
  });
});
