import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import ts from "typescript";

/**
 * A test under packages/<name>/ runs in that package's unit part, and a PR
 * that changes nothing the package imports skips the part (a web-only PR
 * skips packages/db's). A test that walks directories above packages/
 * (apps/, scripts/, the repository root) reads files no import reaches, so a
 * change there can break it while its part stays out. Such a test belongs
 * under tests/, which always runs.
 *
 * Reading one named file above packages/ is fine: only a directory walk
 * (readdir, glob, scan) is a read no import graph can name.
 */

const repo = join(import.meta.dir, "..");

// These two walk above packages/ but sit in the `packages` unit part, which a
// web-only PR still runs, so nothing is skipped. Moving them to tests/ drops
// them from this list; a listed file that stops walking fails the ratchet.
const STILL_IN_PACKAGES = new Set([
  "packages/platform/src/checkpoints/hold-release-paths.test.ts",
  "packages/platform/src/extensions/builtin/parts/docs.test.ts",
]);

const WALKERS = new Set([
  "readdirSync",
  "readdir",
  "opendirSync",
  "opendir",
  "globSync",
  "glob",
  "scanSync",
  "scan",
]);
const BASES = new Set(["import.meta.dir", "import.meta.dirname", "__dirname"]);
const JOINERS = new Set(["join", "resolve"]);
// Calls that hand a path on unchanged: `fileURLToPath(new URL(".", base))`.
const PASSES = new Set([...JOINERS, "fileURLToPath"]);
// A call that takes one named file, never a directory.
const FILE_READS = new Set([
  "readFileSync",
  "readFile",
  "existsSync",
  "statSync",
  "file",
]);

function packageTests(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(repo, dir), { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.test\.tsx?$/.test(entry.name)) found.push(path);
    }
  };
  for (const pkg of readdirSync(join(repo, "packages"))) {
    try {
      walk(`packages/${pkg}/src`);
    } catch {
      // A package without a src directory has no tests to read.
    }
  }
  return found;
}

const calleeName = (call: ts.CallExpression): string | undefined => {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
};

/**
 * Paths above packages/ that `source` builds from its own directory and then
 * hands to something other than a single-file read, when the file also walks
 * directories.
 */
export function aboveReaches(source: string, file: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const reaches: string[] = [];
  const named = new Map<string, string>();
  let walks = false;

  // The place a path leaves the package for, from this file's directory and
  // the parts it is built with.
  const outside = (...parts: string[]): string | undefined => {
    const target = posix
      .normalize(posix.join(dirname(file), ...parts))
      .replace(/(.)\/$/, "$1");
    return target.startsWith("packages/") ? undefined : target;
  };

  const above = (node: ts.Node): string | undefined => {
    // join(DIR, "..", "x"), also as path.join or path.resolve
    if (ts.isCallExpression(node) && JOINERS.has(calleeName(node) ?? "")) {
      const [base, ...rest] = node.arguments;
      if (
        base === undefined ||
        !BASES.has(base.getText(tree)) ||
        !rest.every(ts.isStringLiteralLike)
      ) {
        return undefined;
      }
      return outside(...rest.map((part) => part.text));
    }
    // `${DIR}/../x`, DIR + "/../x"
    if (ts.isTemplateExpression(node)) {
      const [span] = node.templateSpans;
      return node.head.text === "" &&
        node.templateSpans.length === 1 &&
        span !== undefined &&
        BASES.has(span.expression.getText(tree))
        ? outside(span.literal.text)
        : undefined;
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      BASES.has(node.left.getText(tree)) &&
      ts.isStringLiteralLike(node.right)
    ) {
      return outside(node.right.text);
    }
    // new URL("../x", import.meta.url)
    if (
      ts.isNewExpression(node) &&
      node.expression.getText(tree) === "URL" &&
      node.arguments?.[1]?.getText(tree) === "import.meta.url"
    ) {
      const relative = node.arguments[0];
      return relative !== undefined && ts.isStringLiteralLike(relative)
        ? outside(relative.text)
        : undefined;
    }
    return undefined;
  };

  // The expression an above-packages path flows up through, join by join,
  // until a call takes it: a single-file read ends it, anything else reaches.
  const takenByWalk = (node: ts.Node): boolean => {
    let at: ts.Node = node;
    while (at.parent !== undefined) {
      const parent: ts.Node = at.parent;
      if (ts.isCallExpression(parent)) {
        const name = calleeName(parent);
        if (name !== undefined && FILE_READS.has(name)) return false;
        if (name !== undefined && PASSES.has(name)) {
          at = parent;
          continue;
        }
        return true;
      }
      if (
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isAwaitExpression(parent) ||
        ts.isArrayLiteralExpression(parent) ||
        ts.isTemplateExpression(parent) ||
        ts.isTemplateSpan(parent) ||
        // `{ cwd: PATH }`, the way a glob takes its directory
        ts.isShorthandPropertyAssignment(parent) ||
        (ts.isPropertyAssignment(parent) && parent.initializer === at) ||
        ts.isObjectLiteralExpression(parent) ||
        // new URL(...).pathname
        (ts.isPropertyAccessExpression(parent) &&
          parent.expression === at &&
          parent.name.text === "pathname")
      ) {
        at = parent;
        continue;
      }
      return false;
    }
    return false;
  };

  const collect = (node: ts.Node) => {
    if (ts.isIdentifier(node) && WALKERS.has(node.text)) walks = true;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const target = node.initializer && above(node.initializer);
      if (target !== undefined) named.set(node.name.text, target);
    }
    ts.forEachChild(node, collect);
  };
  collect(tree);

  const visit = (node: ts.Node) => {
    const direct = above(node);
    if (direct !== undefined && takenByWalk(node)) reaches.push(direct);
    const via = ts.isIdentifier(node) ? named.get(node.text) : undefined;
    if (
      via !== undefined &&
      !ts.isVariableDeclaration(node.parent) &&
      takenByWalk(node)
    ) {
      reaches.push(via);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return walks ? [...new Set(reaches)] : [];
}

describe("a package test does not walk above packages/", () => {
  const offenders = packageTests().filter(
    (file) =>
      aboveReaches(readFileSync(join(repo, file), "utf8"), file).length > 0,
  );

  test("no test under packages/*/src walks apps/, scripts/ or the repository root", () => {
    expect(offenders.filter((file) => !STILL_IN_PACKAGES.has(file))).toEqual(
      [],
    );
  });

  test("a listed exception still walks above packages/", () => {
    expect(
      [...STILL_IN_PACKAGES].filter((f) => !offenders.includes(f)),
    ).toEqual([]);
  });

  test("the shape of the old turn-insert-sites test is caught", () => {
    const old = `
      import { readdirSync } from "node:fs";
      import { join } from "node:path";
      const ROOT = join(import.meta.dir, "../../..");
      const SCANNED = ["packages", "apps", "scripts"];
      function sources(directory) { return readdirSync(directory); }
      sources(join(ROOT, SCANNED[1]));
    `;
    expect(
      aboveReaches(old, "packages/db/src/turn-insert-sites.test.ts"),
    ).toEqual(["."]);
  });

  const UP = `join(import.meta.dir, "../../../apps")`;
  const reaches = (body: string) =>
    aboveReaches(body, "packages/db/src/a.test.ts");

  // Each walker alone, so dropping one from WALKERS turns a case red.
  test.each([
    ["readdirSync", `readdirSync(${UP})`],
    ["readdir", `await readdir(${UP})`],
    ["opendirSync", `opendirSync(${UP})`],
    ["opendir", `await opendir(${UP})`],
    ["globSync", `globSync("**/*.ts", { cwd: ${UP} })`],
    ["glob", `glob("**/*.ts", { cwd: ${UP} }, done)`],
    ["scanSync", `new Bun.Glob("**/*.ts").scanSync({ cwd: ${UP} })`],
    ["scan", `new Bun.Glob("**/*.ts").scan({ cwd: ${UP} })`],
    ["a namespace call", `await fs.promises.readdir(${UP})`],
    ["fs.readdirSync", `fs.readdirSync(${UP}, { recursive: true })`],
  ])("a walk by %s is caught", (_, body) => {
    expect(reaches(body)).toEqual(["apps"]);
  });

  // Each way of naming the directory above, with the same walk.
  test.each([
    ["path.join", `readdirSync(path.join(import.meta.dir, "../../../apps"))`],
    [
      "path.resolve",
      `readdirSync(nodePath.resolve(import.meta.dir, "../../../apps"))`,
    ],
    ["a Glob cwd", `new Bun.Glob("*").scanSync({ cwd: ${UP} })`],
    [
      "a Glob cwd through a name",
      `const APPS = ${UP}; new Bun.Glob("*").scanSync({ cwd: APPS });`,
    ],
    [
      "a Glob cwd as a shorthand",
      `const cwd = ${UP}; new Bun.Glob("*").scanSync({ cwd });`,
    ],
    ["a template string", "readdirSync(`${import.meta.dir}/../../../apps`)"],
    ["a concatenation", `readdirSync(import.meta.dir + "/../../../apps")`],
    ["a URL", `readdirSync(new URL("../../../apps/", import.meta.url))`],
    [
      "a URL file path",
      `readdirSync(fileURLToPath(new URL("../../../apps/", import.meta.url)))`,
    ],
    [
      "a URL pathname",
      `readdirSync(new URL("../../../apps/", import.meta.url).pathname)`,
    ],
  ])("a path built as %s is caught", (_, body) => {
    expect(reaches(body)).toEqual(["apps"]);
  });

  test("the repository root by URL is caught", () => {
    expect(
      reaches(`readdirSync(new URL("../../..", import.meta.url))`),
    ).toEqual(["."]);
  });

  test("the same paths read as one named file, or inside the package, are left alone", () => {
    for (const body of [
      `readdirSync(import.meta.dir); readFileSync(path.join(import.meta.dir, "../../../docs/a.json"))`,
      "readdirSync(import.meta.dir); readFileSync(`${import.meta.dir}/../../../docs/a.json`)",
      `readdirSync(import.meta.dir); readFileSync(new URL("../../../docs/a.json", import.meta.url))`,
      `readdirSync(import.meta.dir); readFileSync(fileURLToPath(new URL("../../../docs/a.json", import.meta.url)))`,
      `readdirSync(import.meta.dir); new Bun.Glob("*").scanSync({ cwd: join(import.meta.dir, "../migrations") })`,
      `readdirSync(new URL("../migrations/", import.meta.url))`,
      `readdirSync(import.meta.dir + "/../migrations")`,
    ]) {
      expect(reaches(body)).toEqual([]);
    }
  });

  test("a read inside the package, or a named file read, is left alone", () => {
    const inside = `readdirSync(join(import.meta.dir, "../migrations"));`;
    const fileOnly = `
      const DOCUMENT = join(import.meta.dir, "..", "..", "..", "..", "docs");
      readFile(join(DOCUMENT, "openapi.json"), "utf8");
      readdir(import.meta.dir);
    `;
    expect(aboveReaches(inside, "packages/db/src/a.test.ts")).toEqual([]);
    expect(aboveReaches(fileOnly, "packages/core/src/a/b.test.ts")).toEqual([]);
  });
});
