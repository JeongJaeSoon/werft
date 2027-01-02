/**
 * Gaps are of seven values, and a screen takes them from the kit: its parts,
 * or `STACK` by what is stacked. So is the column a page stands in. Classes
 * are read as text, so one put together at run time is not seen.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { STACK } from "../packages/ui/src/foundations/stack.ts";
import { ownColumns, screenGapsAllowlist } from "./screen-gaps-allowlist.ts";

const root = join(import.meta.dir, "..");
const screens = "apps/web/src";

/** A gap or a margin other than 0; a negative one takes back another's. */
const ownGap =
  /(?<![\w-])(?:gap(?:-[xy])?|space-[xy]|m[xytrblse]?)-(?!0(?![.\d]))[\d([]/g;
/** One between things in a whole step that is none of the seven values. */
const offScale =
  /(?<![\w-])(?:gap(?:-[xy])?|space-[xy]|m[ytb])-(?!(?:0|1|2|3|4|6|8|16)(?![\d]))\d+(?![\d.])/g;
const ownColumn = /(?<![\w-])mx-auto(?![\w-])|--werft-w-/;

async function sources(...directories: string[]) {
  const files: [path: string, text: string][] = [];
  for (const directory of directories)
    for await (const path of new Bun.Glob("**/*.{ts,tsx,css}").scan(
      join(root, directory),
    )) {
      if (/\.test\.|(?:^|\/)(?:demo|test-support|__fixtures__)\//.test(path))
        continue;
      const name = `${directory}/${path}`;
      files.push([name, await Bun.file(join(root, name)).text()]);
    }
  expect(files.length).toBeGreaterThan(300);
  return files;
}

test("a screen writes no gap of its own beyond tests/screen-gaps-allowlist.ts", async () => {
  expect('"flex gap-2 mt-0 -mt-1 md:mb-3 gap-0.5"'.match(ownGap)).toHaveLength(
    3,
  );
  const counts: Record<string, number> = {};
  for (const [path, text] of await sources(screens)) {
    const found = text.match(ownGap)?.length ?? 0;
    const folder = path.slice(screens.length + 1).split("/")[0] as string;
    if (found) counts[folder] = (counts[folder] ?? 0) + found;
  }
  const wrong = Object.keys({ ...screenGapsAllowlist, ...counts }).flatMap(
    (folder) => {
      const [now, listed] = [
        counts[folder] ?? 0,
        screenGapsAllowlist[folder] ?? 0,
      ];
      if (now === listed) return [];
      return now < listed
        ? [
            `${screens}/${folder} has ${now} gaps, and the list says ${listed}: write ${now} in tests/screen-gaps-allowlist.ts.`,
          ]
        : [
            `${screens}/${folder} has ${now} gaps, ${now - listed} more than listed. Do not raise the list. A stack of things takes its class from STACK of @werft-ai/ui: ${Object.entries(
              STACK,
            )
              .map(([name, value]) => `${name} (${value.match(/gap-\d+/)})`)
              .join(
                ", ",
              )}. A list, a section, a row of filters or a window's foot is a part of @werft-ai/ui: RowList, SettingsSection, FilterBar, DialogFooter. See packages/ui/README.md.`,
          ];
    },
  );
  expect(wrong).toEqual([]);
});

test("every gap is one of the seven values", async () => {
  expect('"gap-5 mt-10 gap-16 mb-1.5 gap-1"'.match(offScale)).toEqual([
    "gap-5",
    "mt-10",
  ]);
  const found = (
    await sources(screens, "packages/react/src", "packages/ui/src")
  )
    .flatMap(([path, text]) =>
      (text.match(offScale) ?? []).map(
        (gap) => `${path}: ${gap}, not one of 1, 2, 3, 4, 6, 8 and 16`,
      ),
    )
    .sort();
  expect(found).toEqual([]);
});

test("the room over a page is the page frame's alone", async () => {
  const used = (await sources(screens, "packages/react/src", "packages/ui/src"))
    .filter(([, text]) => text.includes("--werft-space-page-top"))
    .map(([path]) => path)
    .sort();
  expect(used).toEqual([
    "packages/ui/src/foundations/tokens.css",
    "packages/ui/src/patterns/page-frame.tsx",
  ]);
});

test("a screen places no column of its own", async () => {
  const found = (await sources(screens))
    .filter(([, text]) => ownColumn.test(text))
    .map(([path]) => path.slice(screens.length + 1))
    .sort();
  expect(found).toEqual(Object.keys(ownColumns).sort());
});

test("every --werft- value that is read is set somewhere", async () => {
  const files = await sources(screens, "packages/react/src", "packages/ui/src");
  const set = new Set<string>();
  for (const [, text] of files)
    for (const [, name = ""] of text.matchAll(
      /(--werft-[\w-]*\w)["'\]]*\s*[:,]/g,
    ))
      set.add(name);
  const unset = files.flatMap(([path, text]) =>
    // With a fallback it may be unset.
    [...text.matchAll(/(?:var\(|-\()\s*(--werft-[\w-]*\w)\s*\)/g)]
      .map(([, name = ""]) => name)
      .filter((name) => !set.has(name))
      .map((name) => `${path}: ${name}`),
  );
  expect([...new Set(unset)].sort()).toEqual([]);
});
