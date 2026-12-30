import { describe, expect, test } from "bun:test";

import { setupDom } from "../test-support/dom.ts";

const { render } = await setupDom();
const { Fold } = await import("./fold.tsx");

describe("Fold", () => {
  test("닫혀 있을 때는 이름만 있고, 키보드가 닿는 summary가 연다", () => {
    const { container, getByText } = render(
      <Fold label="자세히">되살릴 수 있습니다.</Fold>,
    );
    const details = container.querySelector("details");
    const summary = container.querySelector("summary");
    expect(details?.open).toBe(false);
    // The browser's own disclosure: focusable, pressed by Enter and Space,
    // read out as collapsed. Nothing here may take that away.
    expect(details?.firstElementChild === summary).toBe(true);
    expect(summary?.textContent).toBe("자세히");
    expect(summary?.getAttribute("tabindex")).toBeNull();
    expect(summary?.getAttribute("role")).toBeNull();
    expect(summary?.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(summary?.contains(getByText("되살릴 수 있습니다."))).toBe(false);
    summary?.click();
    expect(details?.open).toBe(true);
  });

  test("폰에서는 손가락으로 누를 높이가 있다", () => {
    const { container } = render(<Fold label="자세히">글</Fold>);
    expect(
      container.querySelector("summary")?.classList.contains("max-lg:min-h-11"),
    ).toBe(true);
  });
});
