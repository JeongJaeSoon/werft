import { describe, expect, test } from "bun:test";
import {
  textsIn,
  webAddressDigest,
  webAddressesIn,
  webAddressOf,
} from "./web-addresses.ts";

describe("a web address", () => {
  test("has one spelling: over TLS, without its fragment", () => {
    expect(webAddressOf("http://Example.com")).toBe("https://example.com/");
    expect(webAddressOf("https://example.com/a?b=1#c")).toBe(
      "https://example.com/a?b=1",
    );
    expect(webAddressOf("https://example.com:8443/a")).toBe(
      "https://example.com:8443/a",
    );
  });

  test("is none with a user in it, of another scheme, or without end", () => {
    for (const raw of [
      "https://user@example.com/",
      "ftp://example.com/",
      "example.com/a",
      `https://example.com/${"a".repeat(5_000)}`,
    ]) {
      expect(webAddressOf(raw)).toBeNull();
    }
  });
});

describe("the addresses in a text", () => {
  test.each([
    ["https://a.example/b를 읽어줘", "https://a.example/b"],
    ["(https://a.example/b).", "https://a.example/b"],
    ["https://a.example/A_(b)", "https://a.example/A_(b)"],
    ["<https://a.example/b|label>", "https://a.example/b"],
    ["[b](https://a.example/b), then", "https://a.example/b"],
    ["https://a.example/?a=1&amp;b=2", "https://a.example/?a=1&b=2"],
    ["https://a.example/한국", "https://a.example/%ED%95%9C%EA%B5%AD"],
  ])("%p", (text, address) => {
    expect([...webAddressesIn(text)]).toContain(address);
  });

  test("a name with no scheme counts only where asked", () => {
    const text = "see a.example/b?c=1, not me@b.example";
    expect([...webAddressesIn(text)]).toEqual([]);
    expect([...webAddressesIn(text, { bare: true })]).toEqual([
      "https://a.example/b?c=1",
    ]);
  });

  test("a long run of letters is read in no time", () => {
    const started = performance.now();
    webAddressesIn(`${"a-".repeat(200_000)} ${"a.".repeat(100_000)}`, {
      bare: true,
    });
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

test("a JSON value is read to its end, and JSON in its texts too", () => {
  const texts = textsIn({
    a: ["two", { b: '{"c":"https:\\/\\/a.example\\/"}' }],
    d: null,
  });
  expect(texts).toContain("two");
  expect(texts).toContain("https://a.example/");
  const deep = `${"[".repeat(50_000)}${"]".repeat(50_000)}`;
  expect(textsIn(deep)).toEqual([deep]);
});

test("what an address is compared by is its own to the character", () => {
  const one = webAddressDigest("https://a.example/p?q=Quarterly%20numbers");
  expect(webAddressDigest("https://a.example/p?q=Quarterly%20numbers")).toBe(
    one,
  );
  for (const other of [
    "https://a.example/p?q=quarterly%20numbers",
    "https://a.example/p?q=Quarterly+numbers",
    "https://a.example/p",
  ]) {
    expect(webAddressDigest(other)).not.toBe(one);
  }
});

describe("a long text", () => {
  const LONG = 200_000;
  test.each([
    ...[..."()[].,;:!?*_~`'\"<>\\/=&#%@-+|{}a0가。）\n "],
    "&amp;",
    "%25",
    "%2F",
    "a.",
    "http://",
    "https://a.example/",
    "&#47;",
  ])("of %j is read in time its length alone sets", (one) => {
    const run = one.repeat(LONG / one.length);
    for (const text of [run, `https://a.example/${run}`]) {
      const from = performance.now();
      webAddressesIn(text, { bare: true });
      expect(performance.now() - from).toBeLessThan(2_000);
    }
  });
});

test("an address run together with the next is read apart, and one in another's path or query with it", () => {
  const [one, two] = ["https://a.example/x", "https://b.example/y"];
  expect([...webAddressesIn(`[${one}](${one})[z](${two})`)].sort()).toContain(
    two,
  );
  expect(webAddressesIn(`${one}](edited)`)).toContain(one);
  expect([...webAddressesIn(`${one}/${two}?to=${two}`)]).toEqual([
    `${one}/${two}?to=${two}`,
  ]);
});
