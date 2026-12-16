import { describe, expect, test } from "bun:test";
import type { ForwardAllow, ForwardQuestion } from "./forward-allow.ts";
import { createListedMark } from "./listed-mark.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressDecision } from "./policy.ts";
import type { UnlistedReply } from "./unlisted.ts";

const silent: ProxyLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const token = `wed_${crypto.randomUUID()}`;
const LISTED: EgressDecision = {
  allowed: true,
  addresses: ["93.184.216.40"],
  scope: "public",
};
const request = {
  kind: "connect" as const,
  host: "registry.example.com",
  port: 443,
  proxyAuthorization: () => `Basic ${btoa(`werft:${token}`)}`,
};

function marking(mark: ForwardAllow["mark"]) {
  const asked: ForwardQuestion[] = [];
  const unused = () => {
    throw new Error("not asked");
  };
  const forwardAllow: ForwardAllow = {
    ask: unused,
    mark: (question) => {
      asked.push(question);
      return mark(question);
    },
    bind: unused,
    judge: unused,
    deniedNow: unused,
    watch: unused,
    stop() {},
  };
  return {
    asked,
    markListed: createListedMark({
      logger: silent,
      forwardAllow,
      gateway: { host: "gateway.internal", port: 8080 },
    }),
  };
}

const UNREAD: UnlistedReply = {
  kind: "reply",
  status: 503,
  message: "allow list could not be read",
  head: "retry-after: 1\r\n",
};

describe("the question about a destination on the proxy's own lists", () => {
  test("a question not answered by the dispatch's deadline opens nothing", async () => {
    const { markListed } = marking(() => new Promise(() => {}));
    const started = Date.now();
    expect(await markListed(request, LISTED, "10.0.3.2", () => 20)).toEqual(
      UNREAD,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("with no peer address no attempt can be asked about, and nothing opens", async () => {
    const { asked, markListed } = marking(async () => "open");
    expect(await markListed(request, LISTED, "", () => 1_000)).toEqual(UNREAD);
    expect(asked).toEqual([]);
  });

  test("an attempt that holds its session opens, asked with the token at the peer", async () => {
    const { asked, markListed } = marking(async () => "open");
    expect(await markListed(request, LISTED, "10.0.3.2", () => 1_000)).toBe(
      null,
    );
    expect(asked).toEqual([
      {
        token,
        host: "registry.example.com",
        port: 443,
        client: "10.0.3.2",
      },
    ]);
  });

  test("a private list destination is asked about before it is dialled, and opens nothing when the answer is unread", async () => {
    const PRIVATE_LISTED: EgressDecision = {
      allowed: true,
      addresses: ["10.0.0.8"],
      scope: "private",
    };
    const tunnel = { ...request, host: "db.internal", port: 5432 };
    const { asked, markListed } = marking(async () => "unread");
    expect(
      await markListed(tunnel, PRIVATE_LISTED, "10.0.3.2", () => 1_000),
    ).toEqual(UNREAD);
    expect(asked).toEqual([
      { token, host: "db.internal", port: 5432, client: "10.0.3.2" },
    ]);
  });

  test("a destination the lists refused is not this module's to ask about", async () => {
    const { asked, markListed } = marking(async () => "unread");
    const refused: EgressDecision = {
      allowed: false,
      failure: "denied",
      reason: "destination is not allowlisted",
    };
    expect(await markListed(request, refused, "10.0.3.2", () => 1_000)).toBe(
      null,
    );
    expect(asked).toEqual([]);
  });
});
