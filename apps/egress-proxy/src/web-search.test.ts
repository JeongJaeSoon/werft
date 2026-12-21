import { describe, expect, test } from "bun:test";
import { heldWebSearch, webSearchHoldOf } from "./web-search.ts";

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

  test("a call with other tools, none, or a body that is no JSON goes on unchanged", () => {
    const bash = { name: "Bash", input_schema: { type: "object" } };
    for (const body of [
      call([bash]),
      call([]),
      new TextEncoder().encode('{"messages":[]}'),
      new TextEncoder().encode("not json"),
      new TextEncoder().encode("[1,2]"),
    ]) {
      expect(heldWebSearch({ off: true }, body)).toBe("unchanged");
    }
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
