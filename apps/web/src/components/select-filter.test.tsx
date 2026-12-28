import { describe, expect, test } from "bun:test";
import { setupDom, setupUser } from "@werft-ai/ui/test-support/dom";

const { render } = await setupDom();
const { SelectFilter } = await import("./select-filter.tsx");

const OPTIONS = [
  ["all", "모든 구분"],
  ["ok", "정상"],
] as const;

describe("SelectFilter", () => {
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
