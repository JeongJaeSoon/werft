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
import { en } from "../apps/web/src/i18n/en.ts";
import { ja } from "../apps/web/src/i18n/ja.ts";
import { ko } from "../apps/web/src/i18n/ko.ts";
import { SCREENS } from "../apps/web/src/menu/screens.ts";

/*
 * A way through the console that a document writes ("Workspace settings >
 * Connections > Slack") is one the menu table has, in the words of the page's
 * language: a screen renamed or moved in the table fails here until the
 * documents follow. A section, tab or button is named as the console's messages
 * name it.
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

/** Everything the console says in a language: a section's or a button's name. */
const LABELS: Record<Language, ReadonlySet<string>> = {
  ko: new Set(Object.values(ko)),
  en: new Set(Object.values(en)),
  ja: new Set(Object.values(ja)),
};
const PRODUCTS = ["Google Drive"];
const named = (name: string, language: Language) =>
  PRODUCTS.includes(name) ||
  LABELS[language].has(name) ||
  Object.values(CONSOLE_NAMES).some((names) => names[language] === name);

/** What a screen was called before, in any of the languages. */
const FORMER = Object.values(SCREENS).flatMap((screen) =>
  "former" in screen ? screen.former.split(" / ") : [],
);

/** Ways written as one bold name: `**A > B > C**`, `**A** › **B**`. */
const wholeWays = (text: string): string[][] =>
  [
    ...text
      .replaceAll(/\*\* ?[>›] ?\*\*/g, " > ")
      .matchAll(/\*\*([^*\n]+? [>›] [^*\n]+)\*\*/g),
  ].map(([, way = ""]) => way.split(/ [>›→] /).map((step) => step.trim()));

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
      const [group] = way.split(" > ");
      if (
        !right.some((one) => way.startsWith(one)) ||
        FORMER.some(
          (name) =>
            way.startsWith(`${group} > ${name}`) &&
            !right.some((one) => one.startsWith(`${group} > ${name}`)),
        )
      )
        wrong.push(line.slice(at, at + 60));
    }
    return wrong;
  });
}

/** Of the ways written whole, those with a step the console does not have. */
const wrongSteps = (text: string, language: Language): string[] =>
  wholeWays(text)
    .filter(([first, group, screen, ...sections]) => {
      if (first !== say("workspaceSettings", language)) return false;
      return (
        (screen !== undefined &&
          !ways(language).some((one) => one === `${group} > ${screen}`)) ||
        sections.some((section) => !named(section, language))
      );
    })
    .map((steps) => steps.join(" > "));

test("a way into the workspace's settings is one the menu table has", () => {
  let read = 0;
  const wrong = documents.flatMap((path) => {
    const text = readFileSync(join(root, path), "utf8");
    const language = languageOf(path);
    read += flat(text).split(`${say("workspaceSettings", language)} > `).length;
    return [...wrongWays(text, language), ...wrongSteps(text, language)].map(
      (way) => `${path}: ${way}`,
    );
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
        const [first, second, ...sections] = flat(way ?? "").split(" > ") as [
          string,
          string,
          ...string[],
        ];
        const known = under.get(first);
        return known === undefined ||
          ([...known, ...TABS[language]].includes(second) &&
            sections.every((section) => named(section, language)))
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

// Sections, buttons and tags of the console that have another name now.
const RENAMED: Record<Language, readonly string[]> = {
  ko: [
    "암호화된 연결 검사 인증서",
    "연결 끊기",
    "공급자에 등록할 값",
    "서버가 요청을 보내는 곳",
    "누가 들어오나",
    "초대 없이도",
    "누가 들어올 수 있나",
    "주소 증명",
    "이 계정이 로그인하면",
    "붙는 요청",
    "볼 수 없는 세션의 요청",
    "안 씀",
    "누가 보나",
    "고른 팀",
    "고른 사람",
    "고른 팀만",
    "닫는 조건",
    "얼린 세션",
    "할 일이 남은 것",
    "볼 일",
    "내가 관리",
    "끝나지 않은 세션",
    "청구된 비용",
    "환산한 비용",
    "캐릭터 고르기",
    "따로 지정",
  ],
  en: [
    "Certificate for inspecting HTTPS",
    "Values to register at the provider",
    "Where the server sends requests",
    "Who can come in",
    "Without an invitation too",
    "Address proof",
    "If this account signs in",
    "Attached to",
    "Requests of sessions you cannot view",
    "Who can see it",
    "Chosen teams",
    "Chosen people",
    "Chosen teams only",
    "Closing rules",
    "Still to do",
    "Managed by me",
    "Unfinished sessions",
    "Execution seats",
    "Shared with",
    "Named directly",
  ],
  ja: [
    "HTTPS 検査用の証明書",
    "接続を切る",
    "プロバイダーに登録する値",
    "サーバーのリクエスト先",
    "参加できる人",
    "招待なしでも",
    "誰が入れるか",
    "アドレスの証明",
    "このアカウントがログインすると",
    "付けるリクエスト",
    "見られないセッションのリクエスト",
    "ブロック中",
    "表示できる人",
    "選んだチーム",
    "選んだ人",
    "選んだチームのみ",
    "まだ設定が必要なもの",
    "自分が管理",
    "未完了のセッション",
    "請求された費用",
    "換算した費用",
    "キャラクターを選ぶ",
    "エージェントの月間予算",
  ],
};
// Its pages follow with the screens they are about.
const LATER = /\/docs\/(?:autonomy\/|agents\/memory)/;

/** Names a text shows as the screen's: bold, quoted, or a table's first cell. */
const shown = (text: string): string[] =>
  [
    ...text.matchAll(
      /\*\*([^*\n]+)\*\*|"([^"\n]+)"|「([^」\n]+)」|^\| ([^|\n]+) \|/gm,
    ),
  ].flatMap(([, ...names]) => names.filter((name) => name !== undefined));

const renamedIn = (text: string, language: Language) =>
  shown(text).filter((name) => RENAMED[language].includes(name));

test("a section or button is called what the console calls it now", () => {
  for (const language of ["ko", "en", "ja"] as const)
    for (const name of RENAMED[language])
      expect(named(name, language) ? `${language}: ${name}` : null).toBeNull();
  const pages = documents.filter((path) => !LATER.test(path));
  expect(pages.length).toBeGreaterThan(100);
  expect(
    pages.flatMap((path) =>
      renamedIn(readFileSync(join(root, path), "utf8"), languageOf(path)).map(
        (name) => `${path}: ${name}`,
      ),
    ),
  ).toEqual([]);
});

test("a former name, and a section the screen does not have, are told", () => {
  for (const way of [
    "**워크스페이스 설정 > 기본 > 스킬 라이브러리**",
    "**워크스페이스 설정 > 관리 > 로그인 > 없는 구역**",
    "**워크스페이스 설정** › **관리** › **로그인** › **없는 구역**",
  ])
    expect(wrongSteps(way, "ko")).toHaveLength(1);
  expect(
    wrongWays("워크스페이스 설정 > 기본 > 스킬 라이브러리에서", "ko"),
  ).toHaveLength(1);
  for (const way of [
    "**워크스페이스 설정 > 기본 > 일반 > 설정 내보내기·가져오기**",
    "**워크스페이스 설정 > 관리 > 로그인 > 가입 방식**",
  ])
    expect(wrongSteps(way, "ko")).toEqual([]);
  expect(renamedIn("**연결 끊기**를 누른다", "ko")).toEqual(["연결 끊기"]);
  expect(renamedIn("| 주소 증명 | 뜻 |", "ko")).toEqual(["주소 증명"]);
  expect(renamedIn("**연결 해제**를 누른다", "ko")).toEqual([]);
});
