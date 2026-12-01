import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript";

// The workspace roles are admin and member. A role named "owner" written back
// into product code, or into a new migration, is refused here; what is listed
// below uses the word for something else, or is history.

const root = join(import.meta.dir, "..");

/** File (repo-relative) → why its "owner" literals are not a role. */
const ALLOWED_SOURCES: Record<string, string> = {
  "apps/web/src/routes/github-permission-table.ts":
    "a GitHub connection's owner field: the account the App is installed on",
  "packages/db/src/sessions/turn-projections.ts":
    "a JSON key of a turn's budget projection (who the budget is charged to)",
  "scripts/dev/demo-rich-seed.ts":
    "the demo persona key of demo-owner@example.test, whose role is admin",
  "scripts/verify/web-user.mjs":
    "the verify persona named owner, signed in as the first admin",
  "scripts/verify/lib.sh": "the cookie file of the verify persona named owner",
};

/** Migrations that name the role: the ones before the merge, and the merge. */
const ALLOWED_MIGRATIONS = [
  /^0100_auth_identity\.sql$/,
  /^0142_agent_admins\.sql$/,
  /^0277_login_settings\.sql$/,
  /^0300_setup_links\.sql$/,
  /^\d{4}_merge_owner_into_admin\.sql$/,
];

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

/** Lines of the string literals that are "owner", or SQL that says 'owner'. */
function ownerLiterals(path: string): number[] {
  const text = readFileSync(path, "utf8");
  if (!text.includes("owner")) return [];
  if (path.endsWith(".sh")) {
    return text
      .split("\n")
      .flatMap((line, index) =>
        /(['"])owner\1/.test(line) ? [index + 1] : [],
      );
  }
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : path.endsWith(".mjs")
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS,
  );
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    const literal =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node);
    if (
      literal &&
      ((node as ts.LiteralLikeNode).text === "owner" ||
        (node as ts.LiteralLikeNode).text.includes("'owner'"))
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

describe("no workspace role named owner", () => {
  test('product code holds no "owner" literal outside the listed non-role uses', () => {
    const found: string[] = [];
    const seen = new Set<string>();
    for (const top of SOURCE_ROOTS) {
      for (const path of sourceFiles(join(root, top))) {
        const lines = ownerLiterals(path);
        if (lines.length === 0) continue;
        const file = relative(root, path);
        seen.add(file);
        if (file in ALLOWED_SOURCES) continue;
        for (const line of lines) found.push(`${file}:${line}`);
      }
    }
    expect(found).toEqual([]);
    // An entry whose literal is gone goes too.
    expect(Object.keys(ALLOWED_SOURCES).filter((f) => !seen.has(f))).toEqual(
      [],
    );
  }, 120_000);

  test("the codes that protected an owner are named nowhere in product code", () => {
    const found: string[] = [];
    for (const top of SOURCE_ROOTS) {
      for (const path of sourceFiles(join(root, top))) {
        const lines = readFileSync(path, "utf8").split("\n");
        lines.forEach((line, index) => {
          if (/\b(OWNER_PROTECTED|LAST_OWNER)\b/.test(line)) {
            found.push(`${relative(root, path)}:${index + 1}`);
          }
        });
      }
    }
    expect(found).toEqual([]);
  }, 120_000);

  test("no migration names the role but the listed ones", () => {
    const folder = join(root, "packages", "db", "migrations");
    const naming = readdirSync(folder)
      .filter((name) => name.endsWith(".sql"))
      .filter((name) =>
        readFileSync(join(folder, name), "utf8").includes("'owner'"),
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
