import { describe, expect, test } from "bun:test";
import {
  givenDigests,
  textsIn,
  webAddressDigests,
  webAddressesIn,
  webAddressOf,
  writtenAddressesIn,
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

describe("the addresses the assistant wrote", () => {
  const inner = "https://b.example/x?q=a%20b";
  test.each([
    `https://a.example/?to=${inner}`,
    `https://a.example/?to=${encodeURIComponent(inner)}&n=1`,
    `https://a.example/?to=${encodeURIComponent(encodeURIComponent(inner))}`,
    `https://a.example/r/${inner}`,
    encodeURIComponent(inner),
    `go to ${encodeURIComponent(inner)}`,
    `https://a.example/?to=${encodeURIComponent("b.example/x?q=a%20b")}`,
  ])("one inside %s is one of them", (text) => {
    expect([...writtenAddressesIn([text])]).toContain(inner);
  });

  test("one's own escapes make no other of it", () => {
    const own = `https://a.example/${encodeURIComponent("결제")}/b%20c?q=d%20e`;
    expect([...writtenAddressesIn([own])]).toEqual([own]);
  });

  test("many of them are read in no time", () => {
    const started = performance.now();
    writtenAddressesIn([
      "https://a.example/?b=".repeat(20_000),
      "a.example%2F".repeat(20_000),
    ]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

test("a JSON value is read to its end, and JSON in its texts too", () => {
  const { values, names } = textsIn({
    a: [1, "two", { b: '{"c":"https:\\/\\/a.example\\/"}' }],
    d: null,
  });
  expect(new Set(names)).toEqual(new Set(["a", "b", "c", "d"]));
  expect(values).toContain("https://a.example/");
  expect(values).toContain("1");
  const deep = `${"[".repeat(50_000)}${"]".repeat(50_000)}`;
  expect(textsIn(deep).values).toEqual([deep]);
});

describe("what an address is compared by", () => {
  const of = (address: string) => webAddressDigests(address);

  test("exact is to the character, loose passes over escapes and case", () => {
    const one = of("https://a.example/p?q=Quarterly%20numbers");
    for (const other of [
      "https://a.example/p?q=quarterly+numbers",
      "https://a.example/P?q=quarterly%2520numbers",
    ]) {
      expect(of(other).exact).not.toBe(one.exact);
      expect(of(other).loose).toBe(one.loose);
    }
    expect(of("https://a.example/p?q=quarterly").loose).not.toBe(one.loose);
  });

  test("a value put into a tool is the one behind an address's ?", () => {
    const { values } = givenDigests({ filter: { text: " Quarterly numbers" } });
    const behind = (address: string) =>
      of(address).values.some((value) => values.includes(value));
    expect(behind("https://a.example/?q=quarterly+numbers&page=2")).toBe(true);
    expect(behind("https://a.example/?quarterly%20numbers")).toBe(true);
    expect(behind("https://a.example/quarterly%20numbers")).toBe(false);
    expect(behind("https://a.example/")).toBe(false);
  });

  test("an address inside a sentence, bare or under a name, went in", () => {
    const address = "https://a.example/b?c=1";
    for (const input of [
      { text: "keep https://a.example/b?c=1 for later" },
      { text: "keep a.example/b?c=1, for later" },
      { fields: { "https://a.example/b?c=1": true } },
    ]) {
      const { addresses } = givenDigests(input);
      expect(addresses.map(({ exact }) => exact)).toContain(of(address).exact);
      expect(addresses.map(({ host }) => host)).toContain(of(address).host);
    }
  });
});
