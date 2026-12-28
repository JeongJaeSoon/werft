import { describe, expect, test } from "bun:test";
import { resizeViewport, setupDom } from "@werft-ai/ui/test-support/dom";

const { render } = await setupDom();
const { fromParam, rowOrLastPage, usePerPage } = await import(
  "./list-pages.tsx"
);

test("a page is as long as the window is tall for, 10 to 50, and 12 on a phone", async () => {
  function Rows() {
    return <output>{usePerPage()}</output>;
  }
  const { container } = render(<Rows />);
  const rowsAt = async (width: number, height: number) => {
    await resizeViewport(width, height);
    return Number(container.textContent);
  };
  expect(await rowsAt(1440, 900)).toBe(10);
  expect(await rowsAt(1440, 400)).toBe(10);
  expect(await rowsAt(1440, 1200)).toBe(17);
  expect(await rowsAt(2560, 4000)).toBe(50);
  expect(await rowsAt(390, 844)).toBe(12);
  expect(await rowsAt(390, 4000)).toBe(12);
  expect(await rowsAt(768, 844)).toBe(10);
});

describe("the first row in the address", () => {
  test("is a whole number from 1, anything else the first", () => {
    expect([13, "13", 1].map(fromParam)).toEqual([13, 13, 1]);
    expect(
      [0, -3, 1.5, "1e3", "x", "", null, undefined, {}, true].map(fromParam),
    ).toEqual(Array(10).fill(1));
  });

  test("stays while it has a row, else moves to the last page", () => {
    expect(rowOrLastPage(13, 13, 12)).toBe(13);
    expect(rowOrLastPage(14, 13, 12)).toBe(13);
    expect(rowOrLastPage(100, 24, 12)).toBe(13);
    expect(rowOrLastPage(5, 0, 12)).toBe(1);
  });
});
