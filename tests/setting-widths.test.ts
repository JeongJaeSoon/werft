/**
 * A setting's field is as wide as the kind of its value says (SettingInput),
 * and its row as high as every other (SettingRow): both are said once, in
 * packages/ui. A screen that writes a width on a field, or around one, or
 * reaches for a row's height is named here.
 *
 * An agent's own pages are not looked at yet.
 */
import { expect, test } from "bun:test";
import { join, relative } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");
const web = join(root, "apps/web/src");

const FIELD = "Input|NativeSelect|Textarea|Combobox|SettingInput";
// `w-auto` leaves the width to the words beside a checkbox.
const WIDTH =
  /(?:^|[\s:"`])(?:(?:min-|max-)?w-(?!auto\b)|size-|flex-1\b|grow\b|basis-)/;
/** A field's or its Field's own class, and that of an element right around it. */
const CLASSED = [
  new RegExp(
    `<(?:${FIELD})\\b(?:(?!/>|\\n\\s*>)[\\s\\S])*?className=("[^"]*"|\\{[^}]*\\})`,
    "g",
  ),
  /<Field\b[^>]*className=("[^"]*"|\{[^}]*\})/g,
  new RegExp(
    `<(?:div|span)\\b[^>]*className=("[^"]*"|\\{[^}]*\\})[^>]*>\\s*<(?:${FIELD})\\b`,
    "g",
  ),
];

const widthsIn = (source: string) =>
  CLASSED.flatMap((pattern) =>
    [...source.matchAll(pattern)].flatMap(([, className = ""]) =>
      WIDTH.test(className) ? [className] : [],
    ),
  );

/** Fields that hold no setting: how many, and what each is. */
const allowed: Record<string, { count: number; why: string }> = {
  "apps/web/src/components/agent-admins.tsx": {
    count: 1,
    why: "a person is searched for, beside the button that adds them",
  },
  "apps/web/src/components/change-managing-team.tsx": {
    count: 1,
    why: "a team is picked beside its buttons",
  },
  "apps/web/src/routes/api-keys.tsx": {
    count: 3,
    why: "the issued key beside its copy button, and the search for its agent",
  },
  "apps/web/src/routes/model-calls.tsx": {
    count: 1,
    why: "a list's filter",
  },
  "apps/web/src/routes/team-members.tsx": {
    count: 1,
    why: "the checkbox that picks everyone shown, on a phone a line over its buttons",
  },
};

const files = (
  await typescriptFiles(
    web,
    (name) => name.endsWith(".tsx") && !name.includes(".test."),
  )
)
  .map((path) => relative(root, path))
  .filter((path) => !/test-support|\/routes\/agent-detail\//.test(path));

test("no screen writes a field's width", async () => {
  const found: Record<string, readonly string[]> = {};
  for (const path of files) {
    const widths = widthsIn(await Bun.file(join(root, path)).text());
    if (widths.length > 0) found[path] = widths;
  }
  const unexplained = Object.entries(found).filter(
    ([path, widths]) => widths.length !== allowed[path]?.count,
  );
  expect(unexplained).toEqual([]);
  // A reason kept for a file that no longer needs it hides the next one.
  expect(Object.keys(allowed).filter((path) => !(path in found))).toEqual([]);
});

test("the look finds a width on a field and around it", () => {
  for (const source of [
    '<Input name="a" className="max-w-80" />',
    '<SettingInput\n  kind="text"\n  className="w-40"\n/>',
    '<Field className="max-w-140">',
    '<div className="max-w-85 *:w-full">\n  <NativeSelect value="a">',
  ])
    expect(widthsIn(source)).toHaveLength(1);
  expect(
    widthsIn('<Input name="a" />\n<div className="w-40">words</div>'),
  ).toEqual([]);
});

test("no screen reaches for a setting row's height or padding", async () => {
  const found: string[] = [];
  for (const path of files)
    if (/setting-row/.test(await Bun.file(join(root, path)).text()))
      found.push(path);
  expect(found).toEqual([
    // Its first row is a list's, as high as the setting rows below it.
    "apps/web/src/routes/workspace-slack-system.tsx",
  ]);
});
