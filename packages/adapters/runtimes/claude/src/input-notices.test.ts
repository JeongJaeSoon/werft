import { expect, test } from "bun:test";
import { InputNotices } from "./input-notices.ts";
import { HOOK_TEXT_MAX } from "./repository-guides.ts";

async function told(notices: InputNotices): Promise<string[]> {
  const answers = await Promise.all(
    notices.matcher.hooks.map((callback) => callback()),
  );
  return answers.flatMap(
    ({ hookSpecificOutput }) => hookSpecificOutput?.additionalContext ?? [],
  );
}

test("an input is told of its own notices, once, and never of an earlier one's", async () => {
  const notices = new InputNotices();
  notices.set(["of the first"]);
  notices.set(["of the second", "and more of it"]);
  expect(await told(notices)).toEqual(["of the second\n\nand more of it"]);
  expect(await told(notices)).toEqual([]);
  notices.set(["of the third"]);
  notices.set();
  expect(await told(notices)).toEqual([]);
});

test("as much as the worker can have to say is told whole, in texts the engine shows whole", async () => {
  const line = (at: number) => `- ${at} ${"n".repeat(790)}`;
  const notices = Array.from({ length: 6 }, (_, kind) =>
    Array.from({ length: 21 }, (_, at) => line(100 * kind + at)).join("\n"),
  );
  expect(notices.join("").length).toBeGreaterThan(100_000);
  const all = new InputNotices();
  all.set(notices);
  const texts = await told(all);
  expect(Math.max(...texts.map(({ length }) => length))).toBeLessThanOrEqual(
    HOOK_TEXT_MAX,
  );
  expect(texts.join("\n").replaceAll("\n\n", "\n")).toBe(notices.join("\n"));
});
