// What a set of repository files reaches, for the CI guards that check a
// declared path list names everything a job's files can read.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";

/**
 * How far an import reaches. "package": an import of a workspace package
 * reaches all of its source, whatever the importer takes from it. "file": it
 * reaches the file the package's exports name for that specifier, and from
 * there what each module imports or re-exports; edges that carry only types
 * are not followed, since Bun loads none of them and check (static) sees type
 * errors.
 */
export type ReachPrecision = "package" | "file";

const repo = join(import.meta.dir, "../..");

const importSpec =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|@source\s+|@import\s+)["']([^"']+)["']/g;

// The tree does not change while CI takes reaches, one per test file, so each
// path is looked up, read and parsed once a process.
const texts = new Map<string, string>();
const read = (file: string) => {
  let text = texts.get(file);
  if (text === undefined) {
    text = readFileSync(join(repo, file), "utf8");
    texts.set(file, text);
  }
  return text;
};
const kinds = new Map<string, "file" | "dir" | "other" | undefined>();
const kind = (path: string) => {
  if (!kinds.has(path)) {
    const stat = statSync(join(repo, path), { throwIfNoEntry: false });
    kinds.set(
      path,
      stat?.isFile() ? "file" : stat?.isDirectory() ? "dir" : stat && "other",
    );
  }
  return kinds.get(path);
};
const isFile = (path: string) => kind(path) === "file";
const parsed = new Map<string, string[]>();

/**
 * The specifiers a module loads: import and export declarations that carry a
 * value, import() and require() calls, and what the import pattern finds in
 * no declaration (code inside a string, such as a spawned `bun -e`).
 */
export function valueSpecs(file: string, text: string) {
  const hit = parsed.get(file);
  if (hit) return hit;
  const known = new Set<string>();
  const values = new Set<string>();
  const onlyTypes = (
    named: ts.NamedImportBindings | ts.NamedExportBindings | undefined,
  ) =>
    named !== undefined &&
    (ts.isNamedImports(named) || ts.isNamedExports(named)) &&
    named.elements.length > 0 &&
    named.elements.every((element) => element.isTypeOnly);
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      known.add(spec);
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      const types =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (ts.isImportClause(clause)
            ? !clause.name && onlyTypes(clause.namedBindings)
            : onlyTypes(clause.exportClause)));
      if (!types) values.add(spec);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require")) &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      known.add(node.arguments[0].text);
      values.add(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  for (const [, spec = ""] of text.matchAll(importSpec))
    if (!known.has(spec)) values.add(spec);
  const specs = [...values];
  parsed.set(file, specs);
  return specs;
}

/**
 * What a job's files reach: relative imports, CSS @import and @source, the
 * workspace packages they import (as each package.json), and relative path
 * strings such as "../../docs/openapi.json" (and with `rootStrings`, ones from
 * the repository root such as "infra/compose.yml"). Not followed: paths built
 * from pieces, which a reviewer of the job's own files has to catch.
 */
export function reach(
  entries: string[],
  {
    rootStrings = false,
    precision = "package",
  }: { rootStrings?: boolean; precision?: ReachPrecision } = {},
) {
  if (precision !== "package" && precision !== "file") {
    throw new Error(`unknown reach precision: ${precision}`);
  }
  // name -> the package's directory, its exports, and the directory an
  // importer reaches by package: src/ when every export points there, else
  // the whole package.
  const workspaces = new Map<
    string,
    { root: string; dir: string; exports: unknown }
  >();
  for (const pattern of JSON.parse(
    readFileSync(join(repo, "package.json"), "utf8"),
  ).workspaces as string[]) {
    const parent = pattern.replace(/\/\*$/, "");
    for (const name of readdirSync(join(repo, parent))) {
      const manifest = join(repo, parent, name, "package.json");
      if (!existsSync(manifest)) continue;
      const { name: pkg, exports } = JSON.parse(readFileSync(manifest, "utf8"));
      const targets =
        JSON.stringify(exports ?? null).match(/"\.\/[^"]*"/g) ?? [];
      const keys =
        typeof exports === "object" && exports !== null
          ? Object.keys(exports)
          : [];
      const srcOnly =
        targets.length > 0 &&
        targets
          .filter((target) => !keys.includes(target.slice(1, -1)))
          .every((target) => target.startsWith('"./src/'));
      const root = `${parent}/${name}`;
      workspaces.set(pkg, {
        root,
        dir: `${root}${srcOnly ? "/src" : ""}`,
        exports,
      });
    }
  }
  // The file a package's exports name for a specifier's subpath ("" or
  // "/settings"), if it is one.
  const exported = (
    { root, exports }: { root: string; exports: unknown },
    subpath: string,
  ) => {
    const key = `.${subpath}`;
    const target =
      typeof exports === "string"
        ? key === "."
          ? exports
          : undefined
        : (exports as Record<string, unknown> | null)?.[key];
    if (typeof target !== "string") return undefined;
    const path = normalize(join(root, target));
    return isFile(path) ? path : undefined;
  };
  const seen = new Set<string>();
  const reached = new Set<string>();
  const stack = [...entries];
  // A compose file a test names starts containers whose commands run files.
  const leaf = (path: string) => {
    if (rootStrings && /\.ya?ml$/.test(path)) stack.push(path);
    else reached.add(path);
  };
  while (stack.length > 0) {
    const file = stack.pop() ?? "";
    if (seen.has(file)) continue;
    seen.add(file);
    reached.add(file);
    if (!/\.(sh|bash|ya?ml|m?[jt]sx?|css)$/.test(file)) continue;
    const text = read(file);
    // A container that mounts the repository at /app imports or runs a file
    // by that path; a path with more after it (`:269:13`, `:ro`) is not one.
    if (rootStrings && text.includes("/app/"))
      for (const [, path = ""] of text.matchAll(
        /(?:^|[\s"'`=([])\/app\/((?:apps|packages|tests|docs|deploy|scripts|infra|examples)\/[^\s"'`:,)\]]*)(?=$|[\s"'`,)\]])/gm,
      )) {
        if (isFile(path)) stack.push(path);
        else if (kind(path) === "dir")
          reached.add(`${path.replace(/\/$/, "")}/`);
      }
    if (/\.(sh|bash)$/.test(file)) {
      // A script names what it reads from the repository root.
      for (const path of repoPaths(text)) reached.add(path);
      continue;
    }
    if (!/\.(m?[jt]sx?|css)$/.test(file)) continue;
    const resolve = (spec: string) => normalize(join(dirname(file), spec));
    const specs =
      precision === "file" && !file.endsWith(".css")
        ? valueSpecs(file, text)
        : Array.from(text.matchAll(importSpec), ([, spec = ""]) => spec);
    for (const spec of specs) {
      if (spec.startsWith(".")) {
        const base = resolve(spec);
        const found = [
          base,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
          base.replace(/\.js$/, ".ts"),
          base.replace(/\.js$/, ".tsx"),
        ].find(isFile);
        if (found) stack.push(found);
        else reached.add(`${base}/`);
      } else {
        const parts = spec.split("/");
        const name = spec.startsWith("@")
          ? parts.slice(0, 2).join("/")
          : parts[0];
        const pkg = workspaces.get(name ?? "");
        if (!pkg) continue;
        stack.push(`${pkg.root}/package.json`);
        const entry =
          precision === "file"
            ? exported(pkg, spec.slice((name ?? "").length))
            : undefined;
        // Else all of what it exports, and through it what that imports in
        // turn.
        if (entry) stack.push(entry);
        else stack.push(...source(pkg.dir));
      }
    }
    // Such a string may be relative to a root the file names (join(ROOT,
    // "../../LICENSE")), not to the file: every ancestor's reading that exists
    // counts, and with none the file's own reading must match.
    for (const [, spec = ""] of text.matchAll(
      /["'`]((?:\.\.\/)+[^"'`$]+)["'`]/g,
    )) {
      const readings: string[] = [];
      for (let dir = dirname(file); dir !== "."; dir = dirname(dir))
        readings.push(normalize(join(dir, spec)));
      const existing = readings.filter((path) => kind(path) !== undefined);
      for (const path of existing.length > 0 ? existing : [resolve(spec)])
        if (isFile(path)) leaf(path);
        else reached.add(`${path.replace(/\/$/, "")}/`);
    }
    // Test code reads repository files by such strings; elsewhere they are
    // mostly names in messages.
    if (!rootStrings || !(entries.includes(file) || file.startsWith("tests/")))
      continue;
    for (const [, spec = ""] of text.matchAll(
      /["']((?:apps|packages|tests|docs|deploy|scripts|infra|examples)\/[^"'$\s]*)["']/g,
    )) {
      const path = spec.replace(/\/$/, "");
      if (isFile(path)) leaf(path);
      else if (kind(path) === "dir") reached.add(`${path}/`);
    }
  }
  return [...reached].filter((path) => !path.startsWith(".."));
}

/**
 * The repository paths a shell text names: each token that is a file or a
 * directory from the root (a glob is cut at its first *).
 */
export function repoPaths(text: string) {
  const out = new Set<string>();
  for (const [token = ""] of text.matchAll(/[\w.-]+(?:\/[\w.*-]+)*/g)) {
    const path = token.replace(/\/?[^/]*\*.*$/, "").replace(/\/$/, "");
    // A bare word counts only as a root file with an extension or a capital
    // name (README.md, LICENSE), not as every directory a word names.
    if (path.startsWith("..") || path === "") continue;
    if (!token.includes("/") && !/\.|^[A-Z]+$/.test(path)) continue;
    const stat = statSync(join(repo, path), { throwIfNoEntry: false });
    if (stat?.isFile()) out.add(path);
    else if (stat?.isDirectory() && token.includes("/")) out.add(`${path}/`);
  }
  return [...out];
}

export function filesUnder(dir: string): string[] {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      if (
        ["node_modules", "dist", "out"].includes(entry.name) ||
        entry.name.startsWith(".")
      )
        return [];
      const path = `${dir}/${entry.name}`;
      return entry.isDirectory() ? filesUnder(path) : [path];
    },
  );
}

export const source = (dir: string) =>
  filesUnder(dir).filter((file) => !/\.test\.[jt]sx?$/.test(file));
