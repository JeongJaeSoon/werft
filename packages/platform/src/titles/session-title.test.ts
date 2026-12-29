import { describe, expect, test } from "bun:test";
import {
  SESSION_TITLE_MAX_GRAPHEMES,
  sessionTitleSchema,
  titleGraphemes,
} from "@werft-ai/contracts";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { deriveSessionTitle, isTitleOf, titlesFor } from "./session-title.ts";

const rules = companyRules(
  { name: "사번", regex: /staff-\d+/g },
  { name: "고객 번호", regex: /customer \d+/g, blocksPush: false },
);
const owner = { workspaceId: "workspace-1" };
const cutWith = async (text: string) =>
  (await titlesFor(async () => rules, owner))(text);

describe("titlesFor", () => {
  test("hides what every rule of the workspace finds, and what Werft's own do", async () => {
    expect(await cutWith("staff-17 휴가를\n정리해 줘")).toBe(
      "[가린 값: 사번] 휴가를 정리해 줘",
    );
    expect(await cutWith("고객 customer 42 문의")).toBe(
      "고객 [가린 값: 고객 번호] 문의",
    );
    const key = fakeSecret("github-pat");
    for (const of of [undefined, async () => null, async () => rules]) {
      const titleIn = await titlesFor(of, owner);
      const title = await titleIn(`check ${key} please`);
      expect(title).toBe("check [Hidden key: GitHub] please");
    }
  });

  test("hides a value before it is cut, and one the line breaks had apart", async () => {
    const long = await cutWith(`${"가".repeat(75)} staff-1234567890`);
    expect(long).not.toContain("staff");
    expect(await cutWith("고객 customer\n  42 문의")).toBe(
      "고객 [가린 값: 고객 번호] 문의",
    );
  });

  test("hides a value a rule tells by its line, before the lines are one", async () => {
    const byLine = companyRules({ name: "담당", regex: /^담당: .+$/gm });
    const titleIn = await titlesFor(async () => byLine, owner);
    expect(await titleIn("휴가\n담당: 민아\n정리해 줘")).toBe(
      "휴가 [가린 값: 담당] 정리해 줘",
    );
  });

  test("is none where the rules could not be read or did not answer", async () => {
    const late = () => Promise.reject(new Error("late"));
    expect(await (await titlesFor(late, owner))("정리해 줘")).toBeNull();
    const silent = { names: new Set<string>(), find: late };
    expect(
      await (await titlesFor(async () => silent, owner))("정리해 줘"),
    ).toBeNull();
  });

  test("reads the rules once, for the owner it is given", async () => {
    const asked: unknown[] = [];
    const titleIn = await titlesFor(async (of) => {
      asked.push(of);
      return rules;
    }, owner);
    await titleIn("하나");
    await titleIn("둘");
    expect(asked).toEqual([owner]);
  });

  test("is none when blanks leave less of what is read than a title may hold", async () => {
    const blanks = " ".repeat(64 * 1024 - 10);
    expect(await cutWith(`정리${blanks}staff-17 휴가`)).toBeNull();
    expect(await cutWith(`${"정리 ".repeat(100)}${blanks}`)).toEndWith("…");
  });
});

describe("isTitleOf", () => {
  test.each([
    "staff-17 휴가를\n정리해 줘",
    "휴가 staff-17,  staff-18 정리해 줘",
    `휴가 staff-17 ${"정리해 줘 ".repeat(40)}`,
    // Cut inside the marker.
    ...[70, 74, 78].map((length) => `${"가".repeat(length)} staff-17 휴가`),
    "휴가 정리해 줘",
  ])("a title cut from %j is one of it", async (text) => {
    expect(isTitleOf(await cutWith(text), text)).toBe(true);
    expect(isTitleOf(deriveSessionTitle(text), text)).toBe(true);
  });

  test("one left out as it could not be checked is too", () => {
    expect(isTitleOf(null, "정리해 줘")).toBe(true);
  });

  test("another's is not, with a value hidden or without", async () => {
    const text = "staff-17 휴가를 정리해 줘";
    for (const title of [
      "휴가",
      "휴가 정리…",
      "[가린 값: 사번] 출장을 정리해 줘",
      "먼저 [가린 값: 사번] 휴가를 정리해 줘",
      "먼저 정리해 [가린…",
      "휴가를 [가린 값: 사번] 정리해 줘",
    ]) {
      expect(isTitleOf(title, text)).toBe(false);
    }
  });
});

describe("deriveSessionTitle", () => {
  test("keeps a short message as it is", () => {
    expect(deriveSessionTitle("Fix the flaky checkout test")).toBe(
      "Fix the flaky checkout test",
    );
  });

  test("collapses line breaks, tabs and runs of spaces and trims the ends", () => {
    expect(
      deriveSessionTitle("  \n\tFix the\r\n\r\nflaky   checkout test \n"),
    ).toBe("Fix the flaky checkout test");
  });

  test("is null for a message of only whitespace", () => {
    expect(deriveSessionTitle(" \n\t　 ")).toBeNull();
    expect(deriveSessionTitle("")).toBeNull();
  });

  test.each([
    ["<@U012AB3CD> ask <#C012AB3CD> about it", null],
    ["<@U012AB3CD> ask <#C012AB3CD> about pay", "ask the channel about pay"],
    ["ask <@U012AB3CD|mina> in <#C012AB3CD|ops>", null],
    ["<@U012AB3CD> <#C012AB3CD|>", null],
    ["render <Button> and a < b", "render <Button> and a < b"],
  ])("Slack's names and ids are never in a title: %p", (text, title) => {
    expect(deriveSessionTitle(text)).toBe(title);
  });

  test("keeps exactly the limit uncut", () => {
    const text = "a".repeat(SESSION_TITLE_MAX_GRAPHEMES);
    expect(deriveSessionTitle(text)).toBe(text);
  });

  test("cuts a longer one to the limit, ellipsis included", () => {
    const title = deriveSessionTitle("b".repeat(500));
    expect(title).toBe(`${"b".repeat(SESSION_TITLE_MAX_GRAPHEMES - 1)}…`);
    expect(titleGraphemes(title ?? "")).toHaveLength(
      SESSION_TITLE_MAX_GRAPHEMES,
    );
  });

  test("drops the space a cut ends on before the ellipsis", () => {
    const text = `${"c".repeat(SESSION_TITLE_MAX_GRAPHEMES - 2)} tail words`;
    expect(deriveSessionTitle(text)).toBe(
      `${"c".repeat(SESSION_TITLE_MAX_GRAPHEMES - 2)}…`,
    );
  });

  test("counts and cuts CJK by character", () => {
    const text = "세션에 제목을 붙인다".repeat(10);
    const title = deriveSessionTitle(text) ?? "";
    expect(titleGraphemes(title)).toHaveLength(SESSION_TITLE_MAX_GRAPHEMES);
    expect(title.startsWith("세션에 제목을 붙인다세션에")).toBe(true);
  });

  test("never splits an emoji, a flag or a family sequence", () => {
    const family = "👨‍👩‍👧‍👦";
    const flag = "🇰🇷";
    const text = `${family}${flag}`.repeat(SESSION_TITLE_MAX_GRAPHEMES);
    const title = deriveSessionTitle(text) ?? "";
    const parts = titleGraphemes(title);
    expect(parts).toHaveLength(SESSION_TITLE_MAX_GRAPHEMES);
    expect(parts.at(-1)).toBe("…");
    for (const part of parts.slice(0, -1)) {
      expect([family, flag]).toContain(part);
    }
  });

  test("is the same for the same message", () => {
    const text = `Investigate\n\n${"why ".repeat(40)}`;
    expect(deriveSessionTitle(text)).toBe(deriveSessionTitle(text));
  });
});

describe("sessionTitleSchema", () => {
  test("takes a title up to the limit once collapsed", () => {
    const longRaw = ` ${"d".repeat(SESSION_TITLE_MAX_GRAPHEMES)}\n\n`;
    expect(sessionTitleSchema.safeParse(longRaw).success).toBe(true);
    expect(sessionTitleSchema.safeParse("한국어 제목 🚀").success).toBe(true);
  });

  test("refuses one past the limit, an empty one and only whitespace", () => {
    for (const bad of [
      "e".repeat(SESSION_TITLE_MAX_GRAPHEMES + 1),
      "",
      " \n\t ",
    ]) {
      expect(sessionTitleSchema.safeParse(bad).success).toBe(false);
    }
  });
});
