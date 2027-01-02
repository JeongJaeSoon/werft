import { describe, expect, test } from "bun:test";

import { setupDom, setupUser } from "../test-support/dom.ts";

const { render } = await setupDom();
const { FoldingRowGroup, RowGroup } = await import("./row-group.tsx");

describe("RowGroup", () => {
  test("이름이 묶음의 이름이고, 개수는 그 이름에 들지 않는다", () => {
    const { getByRole } = render(
      <RowGroup label="진행 중" count={3}>
        <p>결제 오류</p>
      </RowGroup>,
    );
    const group = getByRole("region", { name: "진행 중" });
    expect(group.textContent).toBe("진행 중3결제 오류");
    expect(getByRole("heading", { level: 2 }).textContent).toBe("진행 중3");
  });

  test("접힌 묶음은 줄을 그리지 않고, 이름을 누르면 펴진다", async () => {
    const user = await setupUser();
    const { getByRole, queryAllByText } = render(
      <FoldingRowGroup label="끝남" count={2} folded>
        <p>주간 보고</p>
      </FoldingRowGroup>,
    );
    const name = getByRole("button", { name: "끝남 2" });
    expect(name.getAttribute("aria-expanded")).toBe("false");
    expect(queryAllByText("주간 보고")).toHaveLength(0);
    await user.click(name);
    expect(name.getAttribute("aria-expanded")).toBe("true");
    expect(queryAllByText("주간 보고")).toHaveLength(1);
  });
});
