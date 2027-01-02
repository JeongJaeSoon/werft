import { describe, expect, test } from "bun:test";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { render } = await setupDom();
// After setupDom: the toolbar loads @werft-ai/ui, whose Radix decides at
// import time whether a DOM exists.
const { FilterMenu, SegmentedControl, SegmentedControlItem } = await import(
  "@werft-ai/ui"
);
const { ListToolbar } = await import("./list-toolbar.tsx");

function Filter() {
  return (
    <SegmentedControl aria-label="분류" value="all" onValueChange={() => {}}>
      <SegmentedControlItem value="all" count={3}>
        전체
      </SegmentedControlItem>
    </SegmentedControl>
  );
}

describe("ListToolbar", () => {
  test("분류 → 칩 → 표시방식 → 검색 순으로 놓고 검색은 260px로 고정한다", () => {
    const { container, getByRole } = render(
      <ListToolbar
        filter={<Filter />}
        filters={
          <FilterMenu
            label="관계"
            options={[{ value: "all", label: "모든 관계" }]}
            value="all"
            onValueChange={() => {}}
          />
        }
        view={<button type="button">표</button>}
        search={{ "aria-label": "찾기", type: "search" }}
      />,
    );
    const order = [...container.querySelectorAll("input, button")].map(
      (node) => node.getAttribute("aria-label") ?? node.textContent,
    );
    expect(order).toEqual(["전체 3", "관계모든 관계", "표", "찾기"]);
    const wrapper = getByRole("searchbox").parentElement;
    expect(wrapper?.dataset.slot).toBe("search-input");
    for (const name of ["sm:w-[260px]", "max-w-none", "flex-1", "min-w-0"]) {
      expect(wrapper?.className.split(" ")).toContain(name);
    }
  });

  test("칩만 있어도 오른쪽 묶음을 그린다", () => {
    const { container } = render(
      <ListToolbar filter={<Filter />} filters={<span>칩</span>} />,
    );
    expect(
      container.querySelector('[data-slot="list-toolbar-end"]')?.textContent,
    ).toBe("칩");
  });

  test("검색도 표시방식도 없으면 오른쪽 묶음을 그리지 않는다", () => {
    const { container } = render(<ListToolbar filter={<Filter />} />);
    expect(
      container.querySelector('[data-slot="list-toolbar-end"]'),
    ).toBeNull();
  });
});
