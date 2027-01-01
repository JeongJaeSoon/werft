import { describe, expect, jest, test } from "bun:test";
import { resolve } from "node:path";

import { setupDom } from "./dom.ts";

const { fireEvent, render } = await setupDom();

/** What a failing assertion says, without its colours. */
function said(assertion: () => void): string {
  try {
    assertion();
  } catch (error) {
    return Bun.stripANSI((error as Error).message);
  }
  throw new Error("the assertion passed");
}

function screen() {
  const pressed = jest.fn();
  const { container } = render(
    <div>
      <button type="button" onClick={pressed}>
        업무
      </button>
      <button type="button">관리</button>
    </div>,
  );
  const all: HTMLElement[] = [...container.querySelectorAll("button")];
  const [one, other] = all as [HTMLElement, HTMLElement];
  fireEvent.click(one);
  const taken = jest.fn();
  taken(one);
  return { container, all, one, other, taken, pressed };
}

type Screen = ReturnType<typeof screen>;

// Without the setup each of these walks the window and the React tree: hundreds
// of megabytes, or a run ended by the memory limit.
const failing: [string, (at: Screen) => void][] = [
  ["toBeNull", ({ one }) => expect(one).toBeNull()],
  ["toBe", ({ one, other }) => expect(one).toBe(other)],
  ["toBe a list", ({ all }) => expect(all).toBe([] as never)],
  ["toEqual a list", ({ all }) => expect(all).toEqual([])],
  ["toEqual a node", ({ one, other }) => expect([one]).toEqual([other])],
  [
    "toEqual a NodeList",
    ({ container }) =>
      expect<unknown>(container.querySelectorAll("button")).toEqual([]),
  ],
  ["toStrictEqual", ({ one }) => expect<unknown>({ one }).toStrictEqual({})],
  [
    "toMatchObject",
    ({ one, other }) => expect({ at: one }).toMatchObject({ at: other }),
  ],
  ["toContain", ({ all, container }) => expect(all).toContain(container)],
  ["toContainEqual", ({ all }) => expect<unknown>(all).toContainEqual(1)],
  ["not.toEqual", ({ one }) => expect({ at: one }).not.toEqual({ at: one })],
  [
    "not.toEqual any element",
    ({ one }) =>
      expect({ at: one }).not.toEqual({ at: expect.any(HTMLElement) }),
  ],
  [
    "not.toEqual objectContaining",
    ({ one }) =>
      expect({ at: one }).not.toEqual(expect.objectContaining({ at: one })),
  ],
  [
    "toEqual any input",
    ({ one }) => expect<unknown>(one).toEqual(expect.any(HTMLInputElement)),
  ],
  ["toHaveBeenCalledWith", ({ taken }) => expect(taken).toHaveBeenCalledWith()],
  [
    "toHaveBeenCalledWith an event",
    ({ pressed }) => expect(pressed).toHaveBeenCalledWith("업무"),
  ],
  [
    "toHaveBeenLastCalledWith",
    ({ taken, other }) => expect(taken).toHaveBeenLastCalledWith(other),
  ],
  [
    "toHaveBeenNthCalledWith",
    ({ taken, other }) => expect(taken).toHaveBeenNthCalledWith(1, other),
  ],
  [
    "not.toHaveBeenCalledWith",
    ({ taken, one }) => expect(taken).not.toHaveBeenCalledWith(one),
  ],
];

describe("a failed assertion on a DOM node", () => {
  test.each(failing)("%s names the node, briefly", (_, assertion) => {
    const at = screen();
    const message = said(() => assertion(at));
    expect(message).toContain("<button");
    expect(message).toContain("업무");
    expect(message.length).toBeLessThan(5_000);
  });

  test("the matchers decide as before", async () => {
    const { container, all, one, other, taken } = screen();
    expect(all).toEqual([one, other]);
    expect(all).not.toEqual([other, one]);
    expect(all).toContain(other);
    expect(all).not.toContain(container);
    expect<unknown>({ at: one }).toEqual({ at: expect.any(HTMLElement) });
    expect({ at: one }).toEqual(expect.objectContaining({ at: one }));
    expect({ at: one }).toStrictEqual(expect.objectContaining({ at: one }));
    expect<unknown>({ at: one, as: ["업무"] }).toEqual({
      at: one,
      as: [expect.stringContaining("업")],
    });
    expect({ at: one, and: 1 }).toMatchObject({ at: one });
    expect({ at: one }).not.toMatchObject({ at: other });
    expect(taken).toHaveBeenCalledWith(one);
    expect(taken).toHaveBeenLastCalledWith(expect.any(HTMLElement));
    expect(taken).toHaveBeenNthCalledWith(1, one);
    expect(taken).not.toHaveBeenCalledWith(other);
    expect(taken).not.toHaveBeenCalledWith(one, undefined);
    await expect(Promise.resolve(all)).resolves.toEqual([one, other]);
    await expect(Promise.reject(one)).rejects.toEqual(one);
  });

  test.each([
    [{ a: [1, 2] }, { a: expect.arrayContaining([3]) }],
    [{ a: { b: 1 } }, { a: expect.objectContaining({ b: 2 }) }],
    [[1, 2], Object.assign(new Array(2), { 0: 1 })],
  ])("toMatchObject still refuses %j", (received, expected) => {
    expect(() => expect(received).toMatchObject(expected)).toThrow();
    expect(received).not.toMatchObject(expected);
  });

  test("one without a node reads as the matcher says it", () => {
    expect(said(() => expect({ a: 1 }).toEqual({ a: 2 }))).toContain(
      "- Expected",
    );
    class Box {
      a = 1;
    }
    expect(said(() => expect(new Box()).toStrictEqual({ a: 1 }))).toContain(
      "toStrictEqual",
    );
  });

  test("a passing assertion counts once", () => {
    const { one, taken } = screen();
    expect.assertions(4);
    expect([one]).toEqual([one]);
    expect({ a: 1 }).toStrictEqual({ a: 1 });
    expect({ a: 1 }).toMatchObject({ a: 1 });
    expect(taken).toHaveBeenCalledWith(one);
  });

  // The root's preload does this setup too, so a run from there cannot tell
  // that `setupDom` does not.
  test.skipIf(Boolean(process.env.BRIEF_NODES_IN_PACKAGE))(
    "is as brief under `bun test` in the package's folder",
    () => {
      const run = Bun.spawnSync(
        [process.execPath, "test", "./src/test-support/brief-nodes.test.tsx"],
        {
          cwd: resolve(import.meta.dir, "../.."),
          env: {
            ...process.env,
            BRIEF_NODES_IN_PACKAGE: "1",
          },
          timeout: 60_000,
        },
      );
      expect(run.stderr.toString()).toContain(" 0 fail");
      expect(run.exitCode).toBe(0);
    },
    60_000,
  );
});
