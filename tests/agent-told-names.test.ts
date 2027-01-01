import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONSOLE_NAMES,
  CONSOLE_ROLES,
} from "../packages/contracts/src/shared/console-menu.ts";

const root = join(import.meta.dir, "..");
const PARTS = "packages/platform/src/extensions/builtin/parts";
const TOLD = [
  "packages/contracts/src/shared/agent-error-rows.ts",
  "packages/contracts/src/shared/agent-screens.ts",
  "packages/contracts/src/shared/agent-tool-rows.ts",
  "packages/platform/src/extensions/builtin/instructions.ts",
  ...readdirSync(join(root, PARTS))
    .filter((name) => /^(status|guide).*\.ts$/.test(name))
    .filter((name) => !name.includes(".test."))
    .map((name) => `${PARTS}/${name}`),
];
const EVERY = [
  ...Object.entries(CONSOLE_NAMES),
  ...Object.entries(CONSOLE_ROLES),
];

/** Names a sentence uses as plain words, or that are a product's own. */
const PLAIN = new Set([
  "GitHub",
  "MCP servers",
  "Slack",
  "에이전트",
  "エージェント",
]);

/** Names of the console, and ways through its menus, written out in `text`. */
const writtenOut = (text: string): string[] => {
  const code = text.replace(/^\s*(\/\*\*?|\*|\/\/).*$/gm, "");
  const names = EVERY.flatMap(([, { en, ko, ja }]) => [
    // One English word is any sentence's; two in this case are a screen's.
    ...(/^[A-Z]\S* \S/.test(en) && !PLAIN.has(en) ? [en] : []),
    ...[ko, ja].filter(
      (name) => !/^[\x20-\x7e]*$/.test(name) && !PLAIN.has(name),
    ),
  ]);
  return [
    ...names.filter((name) => code.includes(name)),
    ...(code.match(
      /[A-Z가-힣ぁ-ん][\w가-힣ぁ-んァ-ヶ一-龠 ]* (>|›) [A-Z가-힣ぁ-んァ-ヶ一-龠]/g,
    ) ?? []),
  ];
};

test("what an agent is told takes the console's names from the menu table", () => {
  expect(TOLD.length).toBeGreaterThan(5);
  expect(
    TOLD.flatMap((path) =>
      writtenOut(readFileSync(join(root, path), "utf8")).map(
        (name) => `${path}: ${name}`,
      ),
    ),
  ).toEqual([]);
});

test("a name or a way written out is caught", () => {
  for (const [text, found] of [
    ['who: "ask in Session rules"', ["Session rules"]],
    ['menu: "설정 > 없는 화면"', ["설정 > 없"]],
    ['menu: "Settings > Nowhere"', ["Settings > N"]],
    ['say: "에이전트 관리자"', ["관리", "에이전트 관리자"]],
  ] as const)
    expect(writtenOut(text)).toEqual(expect.arrayContaining([...found]));
});
