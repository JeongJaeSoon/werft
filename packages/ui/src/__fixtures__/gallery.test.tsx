import { describe, expect, test } from "bun:test";

import { setupDom, setViewport } from "../test-support/dom.ts";
import { htmlOf } from "../test-support/html.ts";

const { render } = await setupDom();
// The gallery reaches Radix through the dialogs, so it loads after the DOM.
const { Gallery } = await import("./gallery.tsx");

const WIDTHS = [360, 768, 1440] as const;
const SETTING_ROWS = "[data-slot=setting-row],[data-slot=danger-zone-row]";

function galleryAt(width: number, without?: string): string {
  setViewport({ width, height: 900 });
  const { container, unmount } = render(<Gallery />);
  const gallery = container.firstElementChild?.cloneNode(true) as Element;
  if (without)
    for (const part of gallery.querySelectorAll(without)) part.remove();
  const markup = htmlOf(gallery);
  // Before the next width, which this one would answer too.
  unmount();
  return markup;
}

describe("컴포넌트 갤러리", () => {
  test("360px", () => {
    expect(galleryAt(360)).toMatchSnapshot();
  });

  test("폭이 바뀌어도, 휴대폰에서 창을 여는 설정 줄 말고는 마크업이 그대로다", () => {
    // A table measures its place once drawn, and marks itself.
    const [narrow, ...rest] = WIDTHS.map((width) =>
      galleryAt(width, SETTING_ROWS).replaceAll(' data-narrow=""', ""),
    );
    for (const markup of rest) {
      // Breakpoints belong to CSS. A JS branch on width would desync SSR and
      // client and would not survive a window resize.
      expect(markup).toBe(narrow as string);
    }
  });

  test("열린 검색 창", () => {
    setViewport({ width: 360, height: 900 });
    const { baseElement } = render(<Gallery openDialog="command" />);
    expect(
      htmlOf(baseElement.querySelector("[data-slot='command-search']")),
    ).toMatchSnapshot();
  });

  test("열린 다이얼로그까지 포함한 좁은 화면", () => {
    setViewport({ width: 360, height: 900 });
    const { baseElement } = render(<Gallery openDialog="destructive" />);
    expect(
      htmlOf(baseElement.querySelector("[role='dialog']")),
    ).toMatchSnapshot();
  });
});
