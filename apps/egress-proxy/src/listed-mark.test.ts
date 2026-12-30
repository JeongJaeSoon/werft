import { describe, expect, test } from "bun:test";
import { mint } from "@werft-ai/system/wire-values";
import type {
  ForwardAddressQuestion,
  ForwardAllow,
  ForwardQuestion,
} from "./forward-allow.ts";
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

const token = mint("egressTraceId");
const LISTED: EgressDecision = {
  allowed: true,
  addresses: ["93.184.216.40"],
  scope: "public",
};
const request = {
  kind: "connect" as const,
  host: "registry.example.com",
  port: 443,
  proxyAuthorization: () => `Basic ${btoa(`${token}:none`)}`,
};

function marking(
  mark: ForwardAllow["mark"],
  markAt: ForwardAllow["markAt"] = async () => "unread",
  logger: ProxyLogger = silent,
) {
  const asked: ForwardQuestion[] = [];
  const askedAt: ForwardAddressQuestion[] = [];
  const unused = () => {
    throw new Error("not asked");
  };
  const forwardAllow: ForwardAllow = {
    ask: unused,
    mark: (question) => {
      asked.push(question);
      return mark(question);
    },
    markAt: (question) => {
      askedAt.push(question);
      return markAt(question);
    },
    bind: unused,
    judge: unused,
    deniedNow: unused,
    watch: unused,
    stop() {},
  };
  return {
    asked,
    askedAt,
    markListed: createListedMark({
      logger,
      forwardAllow,
      gateway: { host: "gateway.internal", port: 8080 },
    }),
  };
}

const UNREAD: UnlistedReply = {
  kind: "reply",
  status: 503,
  message: expect.stringContaining('"code":"address_not_checked"'),
  head: expect.stringMatching(/^retry-after: 1\r\n/),
  error: expect.objectContaining({ code: "address_not_checked" }),
};

describe("the question about a destination on the proxy's own lists", () => {
  test("a question not answered by the dispatch's deadline opens nothing", async () => {
    const { markListed } = marking(() => new Promise(() => {}));
    const started = Date.now();
    expect(await markListed(request, LISTED, "10.0.3.2", () => 20)).toEqual({
      ...UNREAD,
      unanswered: true,
    });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("with no peer address no attempt can be asked about, and nothing opens", async () => {
    const { asked, markListed } = marking(async () => "open");
    expect(await markListed(request, LISTED, "", () => 1_000)).toEqual(UNREAD);
    expect(asked).toEqual([]);
  });

  test("an attempt that holds its session opens, asked with the token at the peer", async () => {
    const { asked, markListed } = marking(async () => "token");
    expect(await markListed(request, LISTED, "10.0.3.2", () => 1_000)).toEqual({
      kind: "open",
      mark: "token",
    });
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
    expect(await markListed(request, refused, "10.0.3.2", () => 1_000)).toEqual(
      { kind: "open" },
    );
    expect(asked).toEqual([]);
  });
});

describe("a listed destination asked for without a token", () => {
  const unnamed = { ...request, proxyAuthorization: () => undefined };

  test("a request without a token asks by its peer address before a listed destination is dialled", async () => {
    const order: string[] = [];
    const { asked, askedAt, markListed } = marking(
      async () => "token",
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push("answered");
        return "address";
      },
    );
    const opened = await markListed(unnamed, LISTED, "10.0.3.2", () => 1_000);
    order.push("opened");
    expect(opened).toEqual({ kind: "open", mark: "address" });
    expect([asked, askedAt, order]).toEqual([
      [],
      [{ host: "registry.example.com", port: 443, client: "10.0.3.2" }],
      ["answered", "opened"],
    ]);
  });

  test("the worker gateway is not asked about, token or none", async () => {
    const { asked, askedAt, markListed } = marking(
      async () => "token",
      async () => "address",
    );
    for (const sent of [request, unnamed]) {
      expect(
        await markListed(
          {
            ...sent,
            kind: "forward",
            host: "gateway.internal",
            port: 8080,
          },
          LISTED,
          "10.0.3.2",
          () => 1_000,
        ),
      ).toEqual({ kind: "open", mark: "none" });
    }
    expect([asked, askedAt]).toEqual([[], []]);
  });

  test("an older API's refusal of the address question opens nothing: 503", async () => {
    const { markListed } = marking(
      async () => "token",
      async () => "unread",
    );
    expect(await markListed(unnamed, LISTED, "10.0.3.2", () => 1_000)).toEqual(
      UNREAD,
    );
  });

  test("an address whose one attempt lost its session is refused: 403", async () => {
    const { markListed } = marking(
      async () => "token",
      async () => "stale",
    );
    const refused = await markListed(unnamed, LISTED, "10.0.3.2", () => 1_000);
    expect(refused.kind === "reply" ? refused.status : null).toBe(403);
  });

  test("an address more than one attempt is bound to is refused: 403, its line saying why", async () => {
    for (const sent of [request, unnamed]) {
      const logged: Array<[string, unknown]> = [];
      const { markListed } = marking(
        async () => "shared_address",
        async () => "shared_address",
        {
          ...silent,
          info: (message, fields) => logged.push([message, fields]),
        },
      );
      const refused = await markListed(sent, LISTED, "10.0.3.2", () => 1_000);
      expect(refused.kind === "reply" ? refused.status : null).toBe(403);
      // Exactly these fields: no peer address, session, attempt or token.
      expect(logged).toEqual([
        [
          "Egress denied",
          {
            host: "registry.example.com",
            reason: "shared_address",
            method: "connect",
            port: 443,
            list: "proxy",
          },
        ],
      ]);
    }
  });

  test("an answer that names no one it knows opens nothing: 503", async () => {
    for (const said of ["admin", "", "TOKEN"]) {
      const { markListed } = marking(
        async () => said as never,
        async () => said as never,
      );
      for (const sent of [request, unnamed]) {
        expect(await markListed(sent, LISTED, "10.0.3.2", () => 1_000)).toEqual(
          UNREAD,
        );
      }
    }
  });

  test("a request without a token from a peer that is no address opens nothing: 503", async () => {
    const { asked, askedAt, markListed } = marking(
      async () => "token",
      async () => "address",
    );
    for (const client of ["", "worker", "10.0.3.2:9"]) {
      expect(await markListed(unnamed, LISTED, client, () => 1_000)).toEqual(
        UNREAD,
      );
    }
    expect([asked, askedAt]).toEqual([[], []]);
  });

  test("a proxy with no authorizer asks no one and opens as the lists alone do", async () => {
    const markListed = createListedMark({ logger: silent });
    for (const sent of [request, unnamed]) {
      expect(await markListed(sent, LISTED, "10.0.3.2", () => 1_000)).toEqual({
        kind: "open",
        mark: "none",
      });
    }
  });

  test("whose request it was seen as is carried as the API said it, and left out when it did not say", async () => {
    for (const said of ["token", "address", "none"] as const) {
      const { markListed } = marking(
        async () => said,
        async () => said,
      );
      for (const sent of [request, unnamed]) {
        expect(await markListed(sent, LISTED, "10.0.3.2", () => 1_000)).toEqual(
          { kind: "open", mark: said },
        );
      }
    }
    const older = marking(async () => "open");
    expect(
      await older.markListed(request, LISTED, "10.0.3.2", () => 1_000),
    ).toEqual({ kind: "open" });
  });
});
