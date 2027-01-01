import { describe, expect, test } from "bun:test";
import type { JSX } from "react";

import { setupDom, setupUser } from "../test-support/dom.ts";

const { render, waitFor } = await setupDom();
// Radix Popover portals only when it found a DOM at import time.
const { RowMenu, RowMenuItem } = await import("./row-menu.tsx");

function Row({
  loading,
  onOpen,
}: {
  readonly loading: boolean;
  readonly onOpen: () => void;
}): JSX.Element {
  return (
    <RowMenu label="주간 보고 메뉴" loading={loading} onOpen={onOpen}>
      {(close) =>
        loading ? null : (
          <RowMenuItem onSelect={() => close()}>대화 숨기기</RowMenuItem>
        )
      }
    </RowMenu>
  );
}

describe("RowMenu", () => {
  test("열 때만 알리고, 항목이 늦게 와도 첫 항목에 초점이 간다", async () => {
    let opened = 0;
    const onOpen = () => {
      opened += 1;
    };
    const user = await setupUser();
    const { getByRole, rerender } = render(<Row loading onOpen={onOpen} />);
    expect(opened).toBe(0);
    await user.click(getByRole("button", { name: "주간 보고 메뉴" }));
    expect(opened).toBe(1);
    expect(getByRole("menu").getAttribute("aria-busy")).toBe("true");

    rerender(<Row loading={false} onOpen={onOpen} />);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("대화 숨기기"),
    );
    expect(getByRole("menu").hasAttribute("aria-busy")).toBe(false);

    await user.keyboard("{Escape}");
    expect(opened).toBe(1);
  });
});
