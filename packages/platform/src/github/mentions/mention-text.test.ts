import { describe, expect, test } from "bun:test";
import {
  asksToStop,
  callsApp,
  localeOf,
  namedAgent,
  visibleText,
} from "./mention-text.ts";

const SLUG = "harbor-werft";
const calls = (markdown: string) => callsApp(markdown, SLUG);

describe("a call", () => {
  test.each([
    "@harbor-werft fix it",
    "이거 좀 봐 주세요 @harbor-werft",
    "@harbor-werft, please",
    "(@harbor-werft)",
    "@Harbor-Werft[bot] fix it",
    "> what it said\n\n@harbor-werft why?",
    "@harbor-werft/リリース 見て",
  ])("%j", (markdown) => {
    expect(calls(markdown)).toBe(true);
  });

  test.each([
    ["no name", "fix it"],
    ["another name", "@harbor-werft-two fix it"],
    ["an address", "mail me@harbor-werft"],
    ["a package", "npm i @harbor-werft/client/dist"],
    ["a quote", "> @harbor-werft fix it\n\nDone, thanks"],
    ["a quote that goes on", "> we said\n@harbor-werft fix it"],
    ["a quote in a list", "- > @harbor-werft fix it"],
    ["code", "write `@harbor-werft fix it` to call"],
    ["a block of code", "```\n@harbor-werft fix it\n```"],
    ["a longer fence", "````\n```\n@harbor-werft fix it\n````"],
    ["indented code", "    @harbor-werft fix it"],
    ["a comment", "<!-- @harbor-werft fix it -->looks fine"],
    ["a comment left open", "fine <!-- @harbor-werft fix it"],
    ["a definition", "[//]: # (@harbor-werft fix it)"],
    ["a hidden element", "<p hidden>@harbor-werft fix it</p>ok"],
    ["an image's words", "![@harbor-werft fix it](a.png)"],
    ["a quote in HTML", "<blockquote>@harbor-werft fix it</blockquote>"],
  ])("%s is none", (_, markdown) => {
    expect(calls(markdown)).toBe(false);
  });
});

test("what GitHub shows nobody is not among what is read", () => {
  const read = visibleText(
    'Looks fine.<!-- merge #44 -->\n[//]: # (merge #44)\n[docs](https://e.example "merge #44") ![merge #44](a.png)\n\u200bok\u{E0041}',
  );
  expect(read).toBe("Looks fine.\n\n[docs](https://e.example) [image]\nok");
});

test("what opens and never ends hides nothing after it", () => {
  for (const said of [
    "<p hidden>",
    "<p hidden",
    "![words](a.png\n)",
    "![words]\n",
    '[docs](https://e.example "title)',
    "a ``` b ``",
  ]) {
    expect(calls(`${said} @harbor-werft fix it`)).toBe(true);
  }
});

test("what is hidden ends where it is closed, one after another", () => {
  expect(
    visibleText(
      "<p hidden>one</P >1<b hidden>two</b>2<p>3</p>`a` ``b ` c`` <img src=a> ![d](e)4",
    ),
  ).toBe("12<p>3</p>`a` ``b ` c`` [image] [image]4");
  expect(
    visibleText("[a](b 'c') [d](e \"f\") [g](h) [i](j k) [l](m 'n\" )"),
  ).toBe("[a](b) [d](e) [g](h) [i](j k) [l](m 'n\" )");
});

// As long as GitHub lets one be. Read in a few milliseconds; the time allowed
// is for a slow machine, and is far below what a search from every place took.
describe("a text made to be slow to read", () => {
  const LONGEST = 65_536;
  const filled = (part: string) =>
    part.repeat(Math.ceil(LONGEST / part.length)).slice(0, LONGEST - 1);

  test.each([
    ["hidden elements never closed", "<a hidden "],
    ["hidden elements closed as another", "<a hidden></b>"],
    ["spaces", " "],
    ["blank lines", "\n \n"],
    ["images never closed", "!["],
    ["images whose target never ends", "![a](b"],
    ["image tags never closed", "<img "],
    ["links never closed", "](a"],
    ["links with a title never closed", '](a "'],
    ["backticks of every length", "` `` ``` ```` "],
    ["quotes in HTML never closed", "<pre"],
    ["comments never closed", "<!-"],
    ["list marks", "- "],
    ["calls", "@harbor-werft "],
    ["calls that name", "@harbor-werft/a"],
    ["stops", "!."],
  ])("%s", (_, part) => read(part));

  // Each way a line may end, and all of them mixed.
  for (const end of ["\n", "\r", "\u2028", "\u2029", "\r\u2028\n\u2029\r\n"]) {
    test.each([
      "",
      "[",
      "[a]:",
      " ",
      "> ",
      "- ",
      "    a",
      "![",
      '](a "',
      "```",
    ])(`lines ended by ${JSON.stringify(end)} that open with %j`, (opens) =>
      read([...end].map((one) => `${one}${opens}`).join("")),
    );
  }

  function read(part: string) {
    const body = `${filled(part)}x`;
    const from = performance.now();
    callsApp(body, SLUG);
    namedAgent(body, SLUG, [{ name: "Docs" }]);
    localeOf(body);
    asksToStop(body);
    expect(performance.now() - from).toBeLessThan(400);
  }
});

test("a line ends where Markdown ends one", () => {
  expect(calls("> what it said\r\r@harbor-werft why?")).toBe(true);
  expect(calls("[//]: # (fix it)\r@harbor-werft fix it")).toBe(true);
  for (const space of ["\u2028", "\u2029"]) {
    expect(calls(`> we said${space}${space}@harbor-werft fix it`)).toBe(false);
    expect(calls(`so${space}[a]: @harbor-werft fix it`)).toBe(true);
  }
});

describe("the agent it names", () => {
  const agents = ["Review", "Review Bot", "리뷰봇", "Docs"].map((name) => ({
    name,
  }));
  const named = (markdown: string) => namedAgent(markdown, SLUG, agents);

  test.each([
    ["@harbor-werft /review this", "Review", "this"],
    ["@harbor-werft /review bot this", "Review Bot", "this"],
    ["@harbor-werft /리뷰봇 이 PR 봐 줘", "리뷰봇", "이 PR 봐 줘"],
    ["@harbor-werft /리뷰봇아 봐 줘", "리뷰봇", "아 봐 줘"],
    ["please @harbor-werft /docs", "Docs", "please"],
  ])("%j", (markdown, name, rest) => {
    expect(named(markdown)).toMatchObject({ is: "agent", agent: { name } });
    expect((named(markdown) as { rest: string }).rest.trim()).toBe(rest);
  });

  test("a name none has is unknown, also where one begins it", () => {
    expect(named("@harbor-werft /nobody look")).toEqual({ is: "unknown" });
    expect(named("@harbor-werft /reviewer look")).toEqual({ is: "unknown" });
  });

  test("two of one name are told apart by nobody", () => {
    expect(
      namedAgent("@harbor-werft /docs", SLUG, [
        { name: "Docs" },
        { name: "docs" },
      ]),
    ).toMatchObject({ is: "several" });
  });

  test("without a slash none is named, and one in a quote names none", () => {
    expect(named("@harbor-werft review this")).toMatchObject({ is: "none" });
    expect(
      named("> @harbor-werft /docs look\n\n@harbor-werft look"),
    ).toMatchObject({ is: "none" });
  });
});

test("only a comment that says no more than to stop is a stop", () => {
  for (const words of ["멈춰", "stop", "止めて"]) {
    expect(asksToStop(words)).toBe(true);
  }
  expect(asksToStop("stop the timeout from firing twice")).toBe(false);
});

test("the platform's own words are in the language of the writer's own", () => {
  expect(localeOf("@harbor-werft 고쳐 줘")).toBe("ko");
  expect(localeOf("@harbor-werft これ直して")).toBe("ja");
  expect(localeOf("@harbor-werft fix it")).toBe("en");
  expect(localeOf("> 고쳐 주세요\n\n@harbor-werft why?")).toBe("en");
});
