import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CONSOLE_GROUPS,
  CONSOLE_NAMES,
  type ConsoleName,
  UNDER_MENU,
  WORKSPACE_MENU,
} from "@werft-ai/contracts/console-menu";

/*
 * A way through the console that a document writes ("Workspace settings >
 * Connections > Slack") is one the menu table has, in the words of the page's
 * language: a screen renamed or moved in the table fails here until the
 * documents follow.
 */

const root = join(import.meta.dir, "..");
type Language = "ko" | "en" | "ja";

const languageOf = (path: string): Language =>
  /\.en\.mdx?$/.test(path) ? "en" : /\.ja\.mdx?$/.test(path) ? "ja" : "ko";

// The part for a version that is out names the menus that version had.
const OF_A_RELEASE = /\/upgrade-(?:compose|kubernetes)(?:\.\w+)?\.mdx$/;

const documents = [
  ...new Bun.Glob("apps/docs/content/**/*.{md,mdx}").scanSync(root),
  ...new Bun.Glob(".claude/skills/verify-werft/**/*.md").scanSync({
    cwd: root,
    dot: true,
  }),
  "docs/quickstart.md",
  "scripts/local.sh",
].filter((path) => !OF_A_RELEASE.test(path));

const say = (id: ConsoleName, language: Language) =>
  CONSOLE_NAMES[id][language];

/** What may follow "Workspace settings >": a group, then a screen of it. */
const ways = (language: Language) =>
  CONSOLE_GROUPS.flatMap((group) =>
    WORKSPACE_MENU[group].map(
      ({ id }) =>
        `${say(`group.${group}`, language)} > ${say(id, language)}` as const,
    ),
  );

/** The first step of a way outside the settings, with its second if known. */
const UNDER = (language: Language) =>
  new Map<string, string[]>(
    [...new Set(UNDER_MENU.map(({ under }) => under))].map((under) => [
      say(under, language),
      UNDER_MENU.filter((row) => row.under === under).map(({ id }) =>
        say(id, language),
      ),
    ]),
  );

const flat = (line: string) =>
  line.replaceAll("**", "").replaceAll('"', "").replaceAll(" › ", " > ");

function wrongWays(text: string, language: Language): string[] {
  const settings = say("workspaceSettings", language);
  const right = ways(language);
  return text.split("\n").flatMap((written) => {
    const line = flat(written);
    const wrong: string[] = [];
    for (
      let at = line.indexOf(`${settings} > `);
      at >= 0;
      at = line.indexOf(`${settings} > `, at + 1)
    ) {
      const way = line.slice(at + settings.length + 3);
      if (!right.some((one) => way.startsWith(one)))
        wrong.push(line.slice(at, at + 60));
    }
    return wrong;
  });
}

test("a way into the workspace's settings is one the menu table has", () => {
  let read = 0;
  const wrong = documents.flatMap((path) => {
    const text = readFileSync(join(root, path), "utf8");
    const language = languageOf(path);
    read += flat(text).split(`${say("workspaceSettings", language)} > `).length;
    return wrongWays(text, language).map((way) => `${path}: ${way}`);
  });
  expect(wrong).toEqual([]);
  // Not green because nothing was found.
  expect(read - documents.length).toBeGreaterThan(200);
});

test("a way to a screen under another names both as the menu table does", () => {
  // Tabs and sections of a screen that the table does not hold.
  const TABS: Record<Language, readonly string[]> = {
    ko: ["전체", "계정", "초대"],
    en: ["All", "Account", "Invites"],
    ja: ["すべて", "アカウント", "招待"],
  };
  const wrong = documents.flatMap((path) => {
    const language = languageOf(path);
    const under = UNDER(language);
    const text = readFileSync(join(root, path), "utf8");
    return [...text.matchAll(/\*\*([^*\n]+? [>›] [^*\n]+)\*\*/g)].flatMap(
      ([, way]) => {
        const [first, second] = flat(way ?? "").split(" > ") as [
          string,
          string,
        ];
        const known = under.get(first);
        return known === undefined ||
          [...known, ...TABS[language]].includes(second)
          ? []
          : [`${path}: ${way}`];
      },
    );
  });
  expect(wrong).toEqual([]);
});

test("a name or a group that is not in the table is told", () => {
  expect(
    wrongWays("**Workspace settings > Connections > Slack**", "en"),
  ).toEqual([]);
  expect(wrongWays("워크스페이스 설정 › 연결 › 슬랙에서", "ko")).toHaveLength(
    1,
  );
  expect(
    wrongWays("**워크스페이스 설정** › **관리** › **세션 규칙**", "ko"),
  ).toHaveLength(1);
  expect(wrongWays("Workspace settings > System > AI models", "en")).toEqual([
    "Workspace settings > System > AI models",
  ]);
});
