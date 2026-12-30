import { describe, expect, test } from "bun:test";

/*
 * happy-dom has no layout engine, so widths and motion cannot be observed by
 * rendering. These are properties of the stylesheet instead, as in
 * packages/ui/src/foundations/styles.test.ts.
 */
const css = await Bun.file(`${import.meta.dir}/styles.css`).text();

describe("styles.css", () => {
  test("takes the Tailwind theme from packages/ui instead of its own", () => {
    const imports = [...css.matchAll(/@import "([^"]+)";/g)].map(([, p]) => p);
    expect(imports).toEqual([
      "tailwindcss",
      "@werft-ai/ui/styles.css",
      "@werft-ai/ui/theme.css",
    ]);
    expect(css).not.toContain("@theme");
  });

  test("holds the scrollbar's room, so a page that scrolls keeps the others' x; not on a phone, whose windows reach the edge", () => {
    expect(css).toMatch(
      /html \{\s*\/\*[^*]*\*\/\s*@variant md \{\s*scrollbar-gutter: stable;\s*\}/,
    );
    // Nor under a dialog, whose overlay would stop short of it.
    expect(css).toMatch(
      /html:has\(> body\[data-scroll-locked\]\) \{\s*scrollbar-gutter: auto;/,
    );
    expect(css.match(/scrollbar-gutter/g)).toHaveLength(2);
  });

  test("below 768 the focus scrolls clear of the phone's header and tab lines", () => {
    expect(css).toMatch(
      /html \{\s*\/\*[^*]*\*\/\s*@variant max-md \{\s*scroll-padding-top: var\(--werft-layout-mobile-header-height\);\s*scroll-padding-bottom: var\(--werft-layout-mobile-tabbar-height\);/,
    );
  });

  test("Japanese wraps between phrases or characters, not only at spaces", () => {
    expect(css).toMatch(
      /:lang\(ja\) body \{\s*word-break: normal;\s*@supports \(word-break: auto-phrase\) \{\s*word-break: auto-phrase;/,
    );
  });

  test("Japanese takes a Japanese face before Pretendard, so no word mixes faces", () => {
    const stack =
      css.match(/:lang\(ja\) \{\s*--werft-font-sans:([^;]+);/)?.[1] ?? "";
    expect(stack.indexOf("Hiragino Sans")).toBeGreaterThan(-1);
    expect(stack.indexOf("Hiragino Sans")).toBeLessThan(
      stack.indexOf("Pretendard"),
    );
    expect(css).toMatch(
      /\[lang="ja"\] \{\s*font-family: var\(--werft-font-sans\);/,
    );
  });

  test("steps at 768 and fixes nothing wider than 360px", () => {
    expect(css).toContain("@media (min-width: 48rem)");
    for (const [, value] of css.matchAll(
      /(?:^|[\s;{])(?:min-)?width:\s*(\d+)px/g,
    )) {
      expect(Number(value)).toBeLessThanOrEqual(360);
    }
  });

  test("shows keyboard focus on every interactive element", () => {
    const rule =
      css.match(/([^}]*):focus-visible\s*\{[^}]*outline:[^}]*\}/)?.[0] ?? "";
    // A line field is ringed around what is drawn of it (packages/ui).
    const line = ":not(.werft-line-field)";
    for (const selector of ["a", "button", `input${line}`, `select${line}`]) {
      expect(rule).toContain(`${selector}:focus-visible`);
    }
  });

  test("breaks Korean between words", () => {
    const body = css.match(/\nbody \{([^}]*)\}/)?.[1] ?? "";
    expect(body).toContain("word-break: keep-all");
  });

  test("declares no animation of its own; motion comes from utilities", () => {
    expect(css).not.toContain("@keyframes");
  });
});
