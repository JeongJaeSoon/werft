import { describe, expect, test } from "bun:test";

import { setupDom } from "./dom.ts";

const { render } = await setupDom();

/** What a failing assertion says, without its colours. */
function said(assertion: () => void): string {
  try {
    assertion();
  } catch (error) {
    return Bun.stripANSI((error as Error).message);
  }
  throw new Error("the assertion passed");
}

// Without the preload's hook each of these walks the window and the React tree:
// hundreds of megabytes, or a run ended by the memory limit.
describe("a failed assertion on a DOM node", () => {
  const screen = () => {
    const { container } = render(
      <div>
        <button type="button">업무</button>
        <button type="button">관리</button>
      </div>,
    );
    const all: HTMLElement[] = [...container.querySelectorAll("button")];
    const [one, other] = all as [HTMLElement, HTMLElement];
    return { container, all, one, other };
  };

  test.each([
    ["toBeNull", ({ one }) => expect(one).toBeNull()],
    ["toBe", ({ one, other }) => expect(one).toBe(other)],
    ["toEqual a list", ({ all }) => expect(all).toEqual([])],
    ["toEqual a node", ({ one, other }) => expect([one]).toEqual([other])],
    [
      "toStrictEqual",
      ({ one }) => expect<unknown>({ at: one }).toStrictEqual({}),
    ],
    ["toContain", ({ all, container }) => expect(all).toContain(container)],
    [
      "toEqual a NodeList",
      ({ container }) =>
        expect<unknown>(container.querySelectorAll("button")).toEqual([]),
    ],
  ] satisfies [string, (at: ReturnType<typeof screen>) => void][])(
    "%s names the node, briefly",
    (_, assertion) => {
      const message = said(() => assertion(screen()));
      expect(message).toContain("<button");
      expect(message).toContain("업무");
      expect(message.length).toBeLessThan(2_000);
    },
  );

  test("the matchers decide as before", async () => {
    const { container, all, one, other } = screen();
    expect(all).toEqual([one, other]);
    expect(all).not.toEqual([other, one]);
    expect(all).toContain(other);
    expect(all).not.toContain(container);
    expect<unknown>(container.querySelectorAll("button")).toContain(one);
    await expect(Promise.resolve(all)).resolves.toEqual([one, other]);
    await expect(Promise.reject(one)).rejects.toEqual(one);
    expect(said(() => expect(all).not.toEqual([one, other]))).toContain(
      "<button",
    );
  });
});
