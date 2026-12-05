import { describe, expect, test } from "bun:test";
import { cutText } from "./cut-text.ts";

const GRIN = "😀";

describe("cutText", () => {
  test("text that fits is kept whole", () => {
    expect(cutText("abc", 3)).toBe("abc");
    expect(cutText("a".repeat(198) + GRIN, 200)).toBe("a".repeat(198) + GRIN);
    expect(cutText("", 5)).toBe("");
  });

  test("a pair that would be cut in half is left out whole", () => {
    expect(cutText("a".repeat(199) + GRIN, 200)).toBe("a".repeat(199));
    expect(cutText("a".repeat(1023) + GRIN, 1024)).toBe("a".repeat(1023));
    expect(cutText(GRIN + GRIN, 3)).toBe(GRIN);
    expect(cutText(GRIN, 1)).toBe("");
    expect(cutText("abc", 0)).toBe("");
  });

  test("a surrogate standing alone becomes U+FFFD, wherever it is", () => {
    const high = GRIN.charAt(0);
    const low = GRIN.charAt(1);
    const mark = String.fromCharCode(0xfffd);
    expect(cutText(`a${high}b`, 10)).toBe(`a${mark}b`);
    expect(cutText(`a${low}b`, 10)).toBe(`a${mark}b`);
    expect(cutText(`ab${high}`, 10)).toBe(`ab${mark}`);
    expect(cutText(`${low}${high}`, 10)).toBe(`${mark}${mark}`);
  });

  test("a NUL becomes U+FFFD, wherever it is", () => {
    const nul = String.fromCharCode(0);
    const mark = String.fromCharCode(0xfffd);
    expect(cutText(`a${nul}b`, 10)).toBe(`a${mark}b`);
    expect(cutText(`${nul}${nul}`, 10)).toBe(`${mark}${mark}`);
    expect(cutText(`ab${nul}`, 10)).toBe(`ab${mark}`);
  });

  test("what is kept never exceeds max UTF-16 units, as the contract's max counts them", () => {
    const text = `${GRIN}é`.repeat(300);
    for (const max of [1, 2, 3, 199, 200, 201]) {
      expect(cutText(text, max).length).toBeLessThanOrEqual(max);
    }
  });
});
