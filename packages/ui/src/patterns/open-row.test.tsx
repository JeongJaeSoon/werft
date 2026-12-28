import { describe, expect, test } from "bun:test";

import { setupDom, setupUser } from "../test-support/dom.ts";

const { render } = await setupDom();
const { ChoiceList, OpenRow } = await import("./open-row.tsx");

describe("OpenRow", () => {
  test("its button is named by the title alone and opens by keyboard", async () => {
    let opened = 0;
    const { getByRole } = render(
      <ChoiceList>
        <OpenRow
          title="Slack"
          badge="다시 로그인 필요"
          description="정서윤"
          onOpen={() => opened++}
        />
      </ChoiceList>,
    );
    const user = await setupUser();
    await user.tab();
    expect(document.activeElement).toBe(getByRole("button", { name: "Slack" }));
    await user.keyboard("{Enter}");
    expect(opened).toBe(1);
  });

  test("one with nothing to open is still reached, and does nothing", async () => {
    let opened = 0;
    const { container, getByRole } = render(
      <ChoiceList>
        <OpenRow
          title="Google Drive"
          description="이미 등록했습니다."
          disabled
          onOpen={() => opened++}
        />
      </ChoiceList>,
    );
    const user = await setupUser();
    await user.tab();
    const button = getByRole("button", { name: "Google Drive" });
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Enter}");
    await user.click(button);
    expect(opened).toBe(0);
    expect(container.querySelector("svg")).toBeNull();
  });
});
