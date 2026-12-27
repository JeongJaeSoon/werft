import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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
  /^0142_agent_admins\.sql$/,
  /^0219_github_app_connections\.sql$/,
  /^0223_managing_team\.sql$/,
  /^0230_pin_by_claim\.sql$/,
  /^0417_merge_owner_into_admin\.sql$/,
  /^0524_operator_rate_priced_by\.sql$/,
  /^0538_execution_revoked_by\.sql$/,
  /^0671_workspace_primary_owner\.sql$/,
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
