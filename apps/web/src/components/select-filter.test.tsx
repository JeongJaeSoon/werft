import { describe, expect, test } from "bun:test";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";

const { render } = await setupDom();
const { SelectFilter } = await import("./select-filter.tsx");

const OPTIONS = [
  ["all", "모든 구분"],
  ["ok", "정상"],
] as const;

describe("SelectFilter", () => {
  test("내용 폭을 따르고 폰에서 둘째 줄로 넘기려 140 고정 폭을 두지 않는다", () => {
    const { container } = render(
      <SelectFilter
        label="구분"
        value="all"
        onChange={() => {}}
        options={OPTIONS}
      />,
    );
    const classes = container.firstElementChild?.className.split(" ") ?? [];
    // The design's toolbar stops a filter at 220.
    expect(classes).toContain("max-w-55");
    expect(classes).not.toContain("min-w-35");
    expect(classes).not.toContain("flex-[1_1_140px]");
  });

  test("안쪽 여백은 시안대로 왼쪽 10 오른쪽 28이고 화살표는 오른쪽 8에 놓인다", () => {
    const { getByRole, container } = render(
      <SelectFilter
        label="구분"
        value="all"
        onChange={() => {}}
        options={OPTIONS}
      />,
    );
    const select = getByRole("combobox", { name: "구분" }).className.split(" ");
    expect(select).toContain("pl-2.5");
    expect(select).toContain("pr-7");
    expect(select).not.toContain("pr-10");
    expect(container.firstElementChild?.className.split(" ")).toContain(
      "[&_[data-slot=native-select-icon]]:right-2",
    );
  });

  test("고른 값이 바뀌면 그 값 하나로 onChange가 한 번 불린다", async () => {
    const user = await setupUser();
    const seen: string[] = [];
    const { getByRole } = render(
      <SelectFilter
        label="구분"
        value="all"
        onChange={(value) => seen.push(value)}
        options={OPTIONS}
      />,
    );
    await user.selectOptions(getByRole("combobox", { name: "구분" }), "ok");
    expect(seen).toEqual(["ok"]);
  });
});
