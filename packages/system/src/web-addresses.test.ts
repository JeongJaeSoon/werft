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

  test("exact is to the character, letters pass over escapes and case", () => {
    const one = of("https://a.example/p?q=Quarterly%20numbers");
    for (const other of [
      "https://a.example/p?q=quarterly+numbers",
      "https://a.example/P?q=quarterly%2520numbers",
    ]) {
      expect(of(other).exact).not.toBe(one.exact);
      expect(of(other).letters).toBe(one.letters);
    }
    expect(of("https://a.example/p?q=quarterly").letters).not.toBe(one.letters);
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
      expect(givenDigests(input).addresses).toEqual([address]);
    }
  });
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
      writtenAddressesIn([text]);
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

test("what the assistant wrote holds an address within another's value, whole, and no part of one alone", () => {
  const to = "https://b.example/y?z=1";
  const written = (text: string) => [...writtenAddressesIn([text])].sort();
  expect(written(`see ${to} now`)).toEqual([to]);
  for (const inside of [to, encodeURIComponent(to), "b.example/y?z=1"]) {
    const address = `https://a.example/?to=${inside}`;
    expect(written(address)).toEqual([address, to]);
  }
  expect(written("https://a.example/?to=b.example/y&n=1")).toContain(
    "https://b.example/y",
  );
});

test("what the assistant wrote holds an address as it shows without its formatting", () => {
  for (const text of [
    "https:**/**/a.example/x",
    "https:&#47;/a.example/x",
    "https:&#x2f;/a.ex\u200bample/x",
    "https&colon;&sol;&sol;a&period;example/x",
    "https:\\/\\/a.example/x",
  ]) {
    expect([...writtenAddressesIn([text])]).toContain("https://a.example/x");
  }
});
