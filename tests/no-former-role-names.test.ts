import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript";

// A workspace has owners and members, and a team has managers and members. A
// role named "admin" or "lead" written back into product code, a script or a
// new migration is refused here; what is listed below uses the word for
// something else, or is history. The types refuse the same names in a
// comparison, so this looks where they do not reach: SQL, scripts and JSON.

const root = join(import.meta.dir, "..");

/** File (repo-relative) → why its SQL's 'admin' is not a role. */
const ALLOWED_SQL: Record<string, string> = {
  "packages/db/src/github/schema.ts":
    "who pinned an installation's id: an admin's own choice of it",
  "packages/db/src/limits/schema.ts": "where a price came from: one typed in",
  "packages/db/src/sessions/schema-executions.ts":
    "where a price came from: one typed in",
  "packages/db/src/sessions/schema.ts":
    "who stopped a session from running: a person or the operator's command",
};

/** Migrations that name a former role: the ones before it left, and its end. */
const ALLOWED_MIGRATIONS = [
  /^\d{14}_baseline\.sql$/,
  /^\d{14}_workspace_owner_team_manager\.sql$/,
];

/** A role's name beside the word "role": `role: "admin"`, `role = 'lead'`. */
const ROLE_NAMED =
  /\brole\w*["'`]?\)?\s*(?::|=+|!==?|<>|\bIN\b)\s*\(?\s*\\?["'](?:admin|lead)\\?["']/i;

const SOURCE_ROOTS = ["apps", "packages", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "migrations"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")
        ? []
        : sourceFiles(path);
    }
    return /\.(tsx?|mjs|sh)$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name) &&
      !/\.d\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** The lines of a TypeScript file whose string holds SQL that says 'admin'. */
function sqlLines(path: string, text: string): number[] {
  if (!/'(?:admin|lead)'/.test(text)) return [];
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      /'(?:admin|lead)'/.test(node.text)
    ) {
      lines.push(
        source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

const sources = SOURCE_ROOTS.flatMap((top) => sourceFiles(join(root, top))).map(
  (path) => ({
    file: relative(root, path),
    path,
    text: readFileSync(path, "utf8"),
  }),
);

describe("no role under a former name", () => {
  test("nothing gives, asks for or compares a role named admin or lead", () => {
    expect(
      sources.flatMap(({ file, text }) =>
        text
          .split("\n")
          .flatMap((line, i) =>
            ROLE_NAMED.test(line) ? [`${file}:${i + 1}`] : [],
          ),
      ),
    ).toEqual([]);
    for (const line of [
      `web PATCH "/v1/members/1" '{"role":"admin"}'`,
      `if (row.role === "lead") return;`,
      "WHERE m.role = 'admin'",
      "AND tm.role IN ('lead')",
      `const role = "admin";`,
    ]) {
      expect([line, ROLE_NAMED.test(line)]).toEqual([line, true]);
    }
    for (const line of [`role: "owner"`, `pricedBy: "admin"`]) {
      expect([line, ROLE_NAMED.test(line)]).toEqual([line, false]);
    }
  });

  test("no SQL names one but where the word is not a role", () => {
    const found = sources.flatMap(({ file, path, text }) =>
      sqlLines(path, text).map((line) => ({ file, at: `${file}:${line}` })),
    );
    expect(
      found.filter(({ file }) => !(file in ALLOWED_SQL)).map(({ at }) => at),
    ).toEqual([]);
    // An entry whose literal is gone goes too.
    expect(
      Object.keys(ALLOWED_SQL).filter((f) => !found.some((e) => e.file === f)),
    ).toEqual([]);
  }, 120_000);

  test("no migration names one but the listed ones", () => {
    const folder = join(root, "packages", "db", "migrations");
    const naming = readdirSync(folder)
      .filter((name) => name.endsWith(".sql"))
      .filter((name) =>
        /'(?:admin|lead)'/.test(readFileSync(join(folder, name), "utf8")),
      );
    expect(
      naming.filter(
        (name) => !ALLOWED_MIGRATIONS.some((allowed) => allowed.test(name)),
      ),
    ).toEqual([]);
    for (const allowed of ALLOWED_MIGRATIONS) {
      expect(naming.some((name) => allowed.test(name))).toBe(true);
    }
  });
});

// The words people read. Every tracked source is read, tests and comments with
// it, so what a screen, a page, a Slack message or an API text calls a role is
// one name in each language. "admin" by itself is not read: it is also the
// console's Admin part, GitHub's permission level, the server operator's
// command and Slack's or an identity provider's own administrator. A text for
// everyone in a team says its people: "team member" is one role of two.
const FORMER_WORDS: Readonly<Record<string, RegExp>> = {
  ko: /어드민|관리자 팀|구성원|(?<![가-힣])리드(?=[은는이가를와의에로]?(?![가-힣]))|비상 ?(?:어드민|관리자|오너)|비상 로그인 담당(?!\(이전 설정\))|설치 ?(?:관리자|어드민|오너|운영자|admin)|서버를 (?:관리|운영)하는 사람/,
  en: /\b(?:workspace|agent|team) admin(?:istrator)?s?\b(?! API)|\badmin teams?\b|\bteam leads?\b|\bteam's leads?\b|\bemergency (?:admin(?:istrator)?|owner|manager)s?\b|\binstallation (?:admin(?:istrator)?|owner|manager)s?\b|\binstallation(?:'s)? operators?\b|\bserver administrators?\b|\b(?:whoever|person who) runs the (?:server|installation)\b|\bany member of (?:the|a|your) team\b|\b(?:an|another|every|other|new|only) admins?\b(?! (?:API|command|recovery))/i,
  ja: /アドミン|ワークスペース(?:の)?管理者|管理者チーム|チームリード|チームのリード|(?<!ネットワーク)構成員|緊急(?:用の)?(?:管理者|オーナー)|緊急ログイン担当(?!（以前の設定）)|(?:設置|インストール|インストール環境|サーバー)の?(?:管理者|オーナー)|(?:設置|インストール|環境)の?運用(?:担当)?者|サーバー(?:運用|の運用担当)者|サーバーを管理する人|チームの(?:有効な|現在の)?メンバー/,
};

/** Where a former name is told of or was, and why each stays. */
const TELLS_OF_THEM: readonly (readonly [RegExp, string])[] = [
  [/^changelog\.d\/(?:v|94S-4026\.md$)/, "what a release changed"],
  [/^apps\/docs\/content\/upgrade\.d\/94S-4026\//, "the steps of the rename"],
  [/\/upgrade(?:-[^/]*)?\.(?:[a-z]{2}\.)?mdx$/, "what past releases asked for"],
  [/^packages\/db\/migrations\//, "applied already"],
  [/^docs\/ci\/checks\.md$/, "구성원 there is a job a check is made of"],
  [/^tests\/no-former-role-names\.test\.ts$/, "this file"],
  [/^apps\/docs\/redirects\.json$/, "addresses that were"],
  [/^apps\/control-host\/src\/api\/renamed\.ts$/, "refuses the former names"],
  [
    /^tests\/compat\/upgrade\.compat\.ts$/,
    "how the old release reads an owner",
  ],
];

/** A page keeps the address its headings had: `#구성원의-…` is no name. */
const withoutAnchors = (line: string) => line.replace(/#[^\s)\]"'`]+/g, "");

describe("no role is called by a former name", () => {
  const tracked = Bun.spawnSync(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard"],
    { cwd: root },
  )
    .stdout.toString()
    .split("\n")
    .concat("docs/openapi.json") // Git does not hold it.
    .filter(
      (file) =>
        /\.(tsx?|mjs|mdx?|json|ya?ml|sh|sql|snap|payload)$/.test(file) &&
        !file.startsWith("CHANGELOG") &&
        existsSync(join(root, file)),
    );

  test("in what people read, in any language", () => {
    expect(tracked).toContain("apps/web/src/i18n/members.ts");
    expect(tracked).toContain("docs/openapi.json");
    const said = tracked
      .filter((file) => !TELLS_OF_THEM.some(([path]) => path.test(file)))
      .flatMap((file) =>
        readFileSync(join(root, file), "utf8")
          .split("\n")
          .flatMap((line, at) =>
            Object.values(FORMER_WORDS).some((former) =>
              former.test(withoutAnchors(line)),
            )
              ? [`${file}:${at + 1}`]
              : [],
          ),
      );
    expect(said).toEqual([]);
    // A reason whose files are gone goes too, but for the notes a release
    // collects: its pull request takes them away and changes no test.
    expect(
      TELLS_OF_THEM.filter(
        ([path]) =>
          !path.source.includes("94S-4026") &&
          !tracked.some((f) => path.test(f)),
      ),
    ).toEqual([]);
  }, 60_000);

  test("each former name is caught, and what only looks like one is not", () => {
    const caught = (line: string) =>
      Object.values(FORMER_WORDS).some((former) =>
        former.test(withoutAnchors(line)),
      );
    for (const line of [
      "어드민에게 물어보세요",
      "구성원·팀",
      "관리자 팀을 더합니다",
      "팀의 리드가 정합니다",
      "Ask a workspace admin",
      "Agent admins",
      "the team lead",
      "a team's lead",
      "until an admin hides it",
      "ワークスペースの管理者に",
      "管理者チーム",
      "チームのリード",
      "비상 어드민",
      "비상 로그인 담당이 들어옵니다",
      "설치 관리자에게",
      "Set emergency admin",
      "Installation administrators",
      "Ask your server administrator",
      "설치 운영자에게",
      "Installation operators",
      "Ask the person who runs the server",
      "設置運用者",
      "サーバーの運用担当者に",
      "Any member of the team can set it",
      "緊急管理者",
      "設置管理者",
      "インストールの管理者",
      "チームのメンバーなら設定できます",
    ]) {
      expect([line, caught(line)]).toEqual([line, true]);
    }
    for (const line of [
      "에이전트 관리자",
      "GitHub 저장소의 관리자",
      "릴리드",
      "[기록](/members#구성원-변경)",
      "a Slack admin",
      "Admin",
      "an admin command",
      "エージェント管理者",
      "비상 로그인",
      "비상 로그인 담당(이전 설정)",
      "서버 운영자",
      "the server's operator",
      "サーバーの運用者",
      "Emergency login holder (earlier setting)",
      "緊急ログイン担当（以前の設定）",
      "チームメンバー",
      "チームの人",
    ]) {
      expect([line, caught(line)]).toEqual([line, false]);
    }
  });

  test("in the values the API's texts give for a role", () => {
    const texts = readFileSync(join(root, "docs/openapi.json"), "utf8");
    expect(texts.match(/\brole\b[^."]{0,80}`(?:admin|lead)`/g)).toBeNull();
  });
});
