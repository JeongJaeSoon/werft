import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../../provider.tsx");
const { SlotUse } = await import("./slot-use.tsx");

function withPlatform(node: ReactNode) {
  return render(
    <WerftProvider client={{} as ApiClient} locale="ko" renderLink={() => null}>
      {node}
    </WerftProvider>,
  );
}

describe("SlotUse", () => {
  test("실행 중/한도와 기다리는 세션 수를 보인다", () => {
    const view = withPlatform(
      <SlotUse
        slots={{ used: 3, limit: 8, line: { waiting: 5, afterSlotReturn: 1 } }}
      />,
    );
    expect(view.getByRole("meter").getAttribute("aria-valuenow")).toBe("3");
    expect(view.getByRole("meter").getAttribute("aria-valuemax")).toBe("8");
    expect(view.container.textContent).toContain("3 / 8 사용");
    expect(view.container.textContent).toContain(
      "슬롯을 기다리는 세션 5 · 그중 슬롯을 넘겨주고 다시 기다리는 세션 1",
    );
  });

  test("옛 서버라 줄 수가 없으면 그 줄만 빠지고, 읽는 동안 meter가 없다", () => {
    const old = withPlatform(<SlotUse slots={{ used: 2, limit: 4 }} />);
    expect(old.getByRole("meter")).toBeTruthy();
    expect(old.container.textContent).not.toContain("슬롯을 기다리는 세션");
    old.unmount();
    const loading = withPlatform(<SlotUse slots={null} />);
    expect(loading.queryByRole("meter")).toBeNull();
    expect(
      loading.getByText("동시 실행 슬롯 · 워크스페이스 전체"),
    ).toBeTruthy();
  });
});
