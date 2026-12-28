import { describe, expect, test } from "bun:test";

import { setupDom, setupUser } from "../test-support/dom.ts";

const { render } = await setupDom();
const { SearchInput } = await import("./search-input.tsx");

describe("SearchInput", () => {
  test("aria-label로 읽히고 아이콘은 숨는다", async () => {
    const { getByRole } = render(
      <SearchInput aria-label="세션 검색" placeholder="세션 검색" />,
    );
    const input = getByRole("textbox", { name: "세션 검색" });
    expect(input.tagName).toBe("INPUT");
    const wrapper = input.parentElement;
    expect(wrapper?.getAttribute("data-slot")).toBe("search-input");
    const icon = wrapper?.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.getAttribute("stroke-width")).toBe("1.5");
    await (await setupUser()).type(input, "배포");
    expect((input as HTMLInputElement).value).toBe("배포");
  });
});
