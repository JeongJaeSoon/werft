import { expect, test } from "bun:test";
import { webAddressesIn } from "@werft-ai/system/web-addresses";
import { WEB_PAGE_TEXT_CHARS, webPageText } from "./web-page-text.ts";

const address = "https://a.example/docs/page?x=1";
const read = (body: string | Uint8Array, type = "text/html") =>
  webPageText({
    address,
    type,
    body: typeof body === "string" ? new TextEncoder().encode(body) : body,
  });

test("a page is read as its words, each link beside its own", () => {
  const page = read(
    `<!doctype html><title>Pay &amp; go</title><style>p{}</style>
    <h1>One</h1><p>Read <a href="../more?a=1&amp;b=2#top">the <b>rest</b></a>,
    or <a href="mailto:x">write</a>.<br>End
    <script>const a = "https://script.example/";</script>
    <ul><li>first<li><a href=/second>second</a></ul>
    <pre>if (a) {
  b();
}</pre>`,
  );
  expect(page).toEqual({
    text: [
      "Pay & go",
      "One",
      "Read [the rest](https://a.example/more?a=1&b=2), or write.",
      "End",
      "first",
      "[second](https://a.example/second)",
      "if (a) {\n  b();\n}",
    ].join("\n"),
    cut: false,
  });
});

test("a link reads back from the text as the one address", () => {
  const { text } = read(
    `<base href="https://b.example/in/"><a href="A_(b)|c'd?q=결제">x</a>`,
  ) as { text: string };
  expect([...webAddressesIn(text)]).toEqual([
    "https://b.example/in/A_%28b%29%7Cc%27d?q=%EA%B2%B0%EC%A0%9C",
  ]);
});

test("a page's own charset is read, and one unknown as UTF-8", () => {
  const korean = new Uint8Array([0xb0, 0xe1, 0xc1, 0xa6]);
  expect(read(korean, "text/plain; charset=euc-kr")?.text).toBe("결제");
  const page = new Uint8Array([
    ...new TextEncoder().encode('<meta charset="euc-kr"><p>'),
    ...korean,
  ]);
  expect(read(page)?.text).toBe("결제");
  expect(read("결제", "text/plain; charset=none-such")?.text).toBe("결제");
});

test("content that is no text is not read", () => {
  for (const type of ["image/png", "application/pdf", "", "text"]) {
    expect(read("x", type)).toBeNull();
  }
  expect(read('{"a":1}', "application/problem+json")?.text).toBe('{"a":1}');
});

test("a long text ends before the address it would cut", () => {
  const lead = "a ".repeat(WEB_PAGE_TEXT_CHARS / 2 - 10);
  const page = read(`${lead}https://long.example/of/a/page`, "text/plain");
  expect(page?.cut).toBe(true);
  expect([...webAddressesIn(page?.text ?? "")]).toEqual([]);
});
