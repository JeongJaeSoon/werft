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
