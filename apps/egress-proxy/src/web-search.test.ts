import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  grantedCall,
  heldWebSearch,
  WEB_SEARCH_OFF_REPLY,
  webSearchHoldOf,
} from "./web-search.ts";

const call = (tools: unknown[]) =>
  new TextEncoder().encode(
    JSON.stringify({
      model: "claude-sonnet",
      max_tokens: 1024,
      messages: [{ role: "user", content: "find it" }],
      tools,
    }),
  );
const search = (extra: Record<string, unknown> = {}) => ({
  type: "web_search_20250305",
  name: "web_search",
  max_uses: 5,
  ...extra,
});
const toolsOf = (held: ReturnType<typeof heldWebSearch>) => {
  if (!(held instanceof Uint8Array)) throw new Error(String(held));
  return (
    JSON.parse(new TextDecoder().decode(held)) as {
      tools: Record<string, unknown>[];
    }
  ).tools;
};

describe("[보안] web search off", () => {
  test("a call carrying the web search tool is refused, whichever version", () => {
    for (const type of ["web_search_20250305", "web_search_20260209"]) {
      expect(heldWebSearch({ off: true }, call([{ type, name: "x" }]))).toBe(
        "refused",
      );
    }
  });

  test("a JSON call with other tools, none, or no body goes on unchanged", () => {
    const bash = { name: "Bash", input_schema: { type: "object" } };
    for (const body of [
      call([bash]),
      call([]),
      new TextEncoder().encode('{"messages":[]}'),
      new Uint8Array(0),
    ]) {
      expect(heldWebSearch({ off: true }, body)).toBe("unchanged");
      expect(heldWebSearch({ off: true }, body, "identity")).toBe("unchanged");
    }
  });

  test("a body that cannot be read as a JSON object is refused", () => {
    for (const body of [
      new TextEncoder().encode("not json"),
      new TextEncoder().encode("[1,2]"),
      new TextEncoder().encode("null"),
      new TextEncoder().encode("42"),
      new TextEncoder().encode('"x"'),
      new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
      // JSON in shape, with a byte that is no UTF-8: read leniently it
      // would pass as an object carrying no tool.
      new Uint8Array([...new TextEncoder().encode('{"a":"'), 0xff, 0x22, 0x7d]),
    ]) {
      expect(heldWebSearch({ off: true }, body), String(body)).toBe("refused");
    }
  });

  test("identity, in any case or spacing, is no encoding", () => {
    for (const encoding of ["identity", " IDENTITY ", ""]) {
      expect(heldWebSearch({ off: true }, call([]), encoding)).toBe(
        "unchanged",
      );
    }
  });

  test("an encoded body is refused, even one that hides no tool", () => {
    for (const encoding of [
      "gzip",
      "br",
      "deflate",
      " GZIP ",
      "gzip, identity",
    ]) {
      expect(
        heldWebSearch({ off: true }, gzipSync(call([search()])), encoding),
      ).toBe("refused");
      expect(heldWebSearch({ off: true }, call([]), encoding)).toBe("refused");
    }
  });

  test("with web search on under a list, an unread body goes on unchanged", () => {
    const allow = { allowedDomains: ["docs.example.com"] };
    expect(heldWebSearch(allow, gzipSync(call([search()])), "gzip")).toBe(
      "unchanged",
    );
    expect(heldWebSearch(allow, new TextEncoder().encode("not json"))).toBe(
      "unchanged",
    );
  });
});

describe("[보안] a provider call while web search is off", () => {
  const grant = {
    reservedCall: false,
    upstream: new URL("https://LiteLLM.invalid:8443/v1"),
    webSearch: { off: true } as const,
    logFields: { session: "s-1" },
  };
  const route = { path: "/v1/messages", search: "", purpose: "provider" };
  const token = `egress-trace-${crypto.randomUUID()}`;

  test("an encoded or broken body is refused, and the refusal is reported", async () => {
    for (const [body, encoding] of [
      [gzipSync(call([])), "gzip"],
      [new TextEncoder().encode("{broken"), null],
    ] as const) {
      expect(
        await grantedCall(grant, route, Promise.resolve(body), token, encoding),
      ).toEqual({
        reply: WEB_SEARCH_OFF_REPLY,
        because: "Provider call refused: web search is off",
        fields: { session: "s-1", path: "/v1/messages" },
        denial: {
          token,
          host: "litellm.invalid",
          port: 8443,
          reason: "web_search_off",
        },
      });
    }
  });

  test("a plain JSON call goes on as it came", async () => {
    expect(
      await grantedCall(grant, route, Promise.resolve(call([])), token, null),
    ).toBeNull();
  });

  test("another route's body is not held", async () => {
    const body = Promise.resolve(gzipSync(call([search()])));
    expect(
      await grantedCall(
        grant,
        { ...route, purpose: "judgment" },
        body,
        token,
        "gzip",
      ),
    ).toBeNull();
  });
});

describe("[보안] the workspace's domain list", () => {
  const allow = { allowedDomains: ["docs.example.com", "example.org"] };
  const block = { blockedDomains: ["spam.example.com"] };

  test("an allow list keeps the model's domains that are on it", () => {
    const [tool] = toolsOf(
      heldWebSearch(
        allow,
        call([
          search({ allowed_domains: ["docs.example.com", "elsewhere.com"] }),
        ]),
      ),
    );
    expect(tool).toEqual(
      search({ allowed_domains: ["docs.example.com"] }) as never,
    );
  });

  test("an allow list is used whole when the model chose none of it, or nothing", () => {
    for (const extra of [{ allowed_domains: ["elsewhere.com"] }, {}]) {
      const [tool] = toolsOf(heldWebSearch(allow, call([search(extra)])));
      expect(tool?.allowed_domains).toEqual([
        "docs.example.com",
        "example.org",
      ]);
    }
  });

  test("an allow list drops the model's block list, which the API refuses beside it", () => {
    const [tool] = toolsOf(
      heldWebSearch(
        allow,
        call([search({ blocked_domains: ["docs.example.com"] })]),
      ),
    );
    expect(tool).not.toHaveProperty("blocked_domains");
    expect(tool?.allowed_domains).toEqual(["docs.example.com", "example.org"]);
  });

  test("a block list adds to the model's and drops its allow list", () => {
    const [tool] = toolsOf(
      heldWebSearch(
        block,
        call([
          search({
            blocked_domains: ["ads.example.net"],
            allowed_domains: ["spam.example.com"],
          }),
        ]),
      ),
    );
    expect(tool).not.toHaveProperty("allowed_domains");
    expect(tool?.blocked_domains).toEqual([
      "ads.example.net",
      "spam.example.com",
    ]);
  });

  test("only the web search tool is changed; the rest of the call stays", () => {
    const bash = { name: "Bash", input_schema: { type: "object" } };
    const held = heldWebSearch(block, call([bash, search()]));
    const tools = toolsOf(held);
    expect(tools[0]).toEqual(bash);
    expect(tools[1]?.blocked_domains).toEqual(["spam.example.com"]);
    const parsed = JSON.parse(new TextDecoder().decode(held as Uint8Array));
    expect(parsed.messages).toEqual([{ role: "user", content: "find it" }]);
    expect(parsed.max_tokens).toBe(1024);
  });

  test("a call without the tool goes on unchanged", () => {
    expect(heldWebSearch(allow, call([]))).toBe("unchanged");
  });
});

describe("the grant's word on web search", () => {
  test("off and each list read; nothing said is nothing held", () => {
    expect(webSearchHoldOf(undefined)).toBeUndefined();
    expect(webSearchHoldOf({ off: true })).toEqual({ off: true });
    expect(webSearchHoldOf({ allowed_domains: ["a.example"] })).toEqual({
      allowedDomains: ["a.example"],
    });
    expect(webSearchHoldOf({ blocked_domains: ["b.example"] })).toEqual({
      blockedDomains: ["b.example"],
    });
  });

  test("[보안] a hold it cannot read is null, so the grant is refused", () => {
    for (const value of [
      null,
      "off",
      { off: false },
      {},
      { off: true, allowed_domains: ["a.example"] },
      { allowed_domains: [] },
      { allowed_domains: [1] },
      { blocked_domains: "b.example" },
      { allowed_domains: Array.from({ length: 101 }, () => "a.example") },
    ]) {
      expect(webSearchHoldOf(value), JSON.stringify(value)).toBeNull();
    }
  });
});
