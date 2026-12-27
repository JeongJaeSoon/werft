import { describe, expect, test } from "bun:test";
import postcss from "postcss";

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

  test("the page's text is drawn antialiased, as in the prototype's body", () => {
    const smoothing = postcss
      .parse(css)
      .nodes.filter(
        (node): node is postcss.Rule =>
          node.type === "rule" && node.selector === "body",
      )
      .flatMap((rule) => rule.nodes)
      .filter(
        (node): node is postcss.Declaration =>
          node.type === "decl" && node.prop === "-webkit-font-smoothing",
      );
    expect(smoothing.at(-1)?.value).toBe("antialiased");
  });

  test("Japanese wraps between characters, not only at spaces", () => {
    expect(css).toMatch(/:lang\(ja\) body \{\s*word-break: normal;/);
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
    for (const selector of ["a", "button", "input", "select"]) {
      expect(rule).toContain(`${selector}:focus-visible`);
    }
  });

  // A global link rule outranks the Link part's hover-only underline.
  test("leaves link color and underline to the ui Link", () => {
    expect(css).not.toMatch(
      /(?:^|[\s,])a(?::not\([^)]*\))*\s*\{[^}]*(?:color|text-decoration):/m,
    );
  });

  test("breaks Korean between words", () => {
    const body = css.match(/\nbody \{([^}]*)\}/)?.[1] ?? "";
    expect(body).toContain("word-break: keep-all");
  });

  test("declares no animation of its own; motion comes from utilities", () => {
    expect(css).not.toContain("@keyframes");
  });
});
