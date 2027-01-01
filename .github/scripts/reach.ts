// What a set of repository files reaches, for the CI guards that check a
// declared path list names everything a job's files can read.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";
import { GENERATED } from "../../scripts/generate-api.ts";

/**
 * How far an import reaches. "package": an import of a workspace package
 * reaches all of its source, whatever the importer takes from it. "file": it
 * reaches the file the package's exports name for that specifier, and from
 * there what each module imports or re-exports; edges that carry only types
 * are not followed, since Bun loads none of them and CI's typecheck sees type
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
    let stat: ReturnType<typeof statSync> | undefined;
    try {
      stat = statSync(join(repo, path), { throwIfNoEntry: false });
    } catch {
      // A path through a file (`a.ts/b`) names nothing.
    }
    kinds.set(
      path,
      // The plan job installs nothing, so the generated files are not there.
      stat?.isFile() || path in GENERATED
        ? "file"
        : stat?.isDirectory()
          ? "dir"
          : stat && "other",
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

const owned = new Map<string, { paths: string[]; computed: string[] }>();
const host = ts.createCompilerHost({});

/**
 * The repository paths a module names from its own place: join() or
 * resolve() onto import.meta.dir (or dirname, or a const holding such a
 * path), a template or `+` after it, and new URL("…", import.meta.url). A
 * piece is a literal, or a const a for…of takes from an array of literals;
 * after a piece that is neither, the directory the pieces before it name is
 * read whole. The module's directory, or one above it, handed on as it is
 * (readdir(import.meta.dir)) is read whole too. The repository root is no own
 * place: a path built onto it is one of the strings from the root that reach
 * takes, or not followed. `computed` lists, as `line: text`, the uses that
 * name no path this way: a piece of neither kind joined straight onto the
 * module's directory or one above it, and import.meta.url handed on.
 */
export function ownPaths(file: string, text: string) {
  const hit = owned.get(file);
  if (hit) return hit;
  const result = { paths: [] as string[], computed: [] as string[] };
  owned.set(file, result);
  if (!text.includes("import.meta")) return result;
  const here = dirname(file);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const meta = (node: ts.Node, names: string[]) =>
    ts.isPropertyAccessExpression(node) &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    names.includes(node.name.text);
  const callee = (node: ts.CallExpression | ts.NewExpression) =>
    ts.isIdentifier(node.expression)
      ? node.expression.text
      : ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : "";
  const literal = (node: ts.Node | undefined) =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;
  // Which declaration a name means where it is used: the same name in
  // another scope (a parameter, an inner const) holds something else. The
  // checker binds the file, which gives each scope its names (`locals`);
  // nothing is type checked.
  ts.createProgram(
    [file],
    { noLib: true, noResolve: true, types: [] },
    {
      ...host,
      getSourceFile: (name) => (name.endsWith(file) ? source : undefined),
    },
  ).getTypeChecker();
  const declarationOf = (name: ts.Identifier) => {
    for (let scope: ts.Node | undefined = name; scope; scope = scope.parent) {
      const { locals } = scope as { locals?: Map<string, ts.Symbol> };
      const symbol = locals?.get(name.text);
      if (symbol) return symbol.valueDeclaration;
    }
  };
  const bases = new Map<ts.Node, string>();
  const loops = new Map<ts.Node, string[]>();
  type Named = { paths: string[]; whole: boolean };
  const one = (path: string): Named => ({ paths: [path], whole: true });
  // The repository paths an expression names from the module's place, and
  // whether a piece of neither kind follows them.
  const named = (node: ts.Node): Named | undefined => {
    if (meta(node, ["dir", "dirname"])) return one(here);
    if (meta(node, ["path", "filename"])) return one(file);
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      const path = declaration && bases.get(declaration);
      return path === undefined ? undefined : one(path);
    }
    if (ts.isParenthesizedExpression(node)) return named(node.expression);
    if (ts.isNewExpression(node) && callee(node) === "URL") {
      const [spec, base] = node.arguments ?? [];
      const relative = literal(spec);
      if (
        base === undefined ||
        !meta(base, ["url"]) ||
        relative === undefined ||
        /^(?:\/|[a-z]+:)/.test(relative)
      )
        return undefined;
      return one(normalize(join(here, relative.replace(/[?#].*$/, ""))));
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "pathname")
      return named(node.expression);
    if (ts.isCallExpression(node)) {
      const name = callee(node);
      const [first, ...rest] = node.arguments;
      if (first === undefined) return undefined;
      if (name === "fileURLToPath" && rest.length === 0)
        return meta(first, ["url"]) ? one(file) : named(first);
      if (name !== "dirname" && name !== "join" && name !== "resolve")
        return undefined;
      const start = named(first);
      if (!start?.whole) return undefined;
      if (name === "dirname")
        return rest.length === 0
          ? { paths: start.paths.map((path) => dirname(path)), whole: true }
          : undefined;
      let { paths } = start;
      for (const arg of rest) {
        const piece = literal(arg);
        const loop = ts.isIdentifier(arg) ? declarationOf(arg) : undefined;
        const each = piece !== undefined ? [piece] : loop && loops.get(loop);
        if (each === undefined) {
          // `../migrations/${name}.sql`: the text up to the first substitution.
          const head = ts.isTemplateExpression(arg) ? arg.head.text : "";
          return {
            paths: paths.map((path) => normalize(join(path, head))),
            whole: false,
          };
        }
        paths = paths.flatMap((path) =>
          each.map((item) => normalize(join(path, item))),
        );
      }
      return { paths, whole: true };
    }
    // Text glued on: a query (`${file}?run=${n}`) and what follows it are no
    // part of the path.
    const glued = (start: Named, text: string | undefined, more: boolean) => {
      const piece = text?.replace(/[?#].*$/, "");
      return {
        paths: start.paths.map((path) => normalize(join(path, piece ?? ""))),
        whole: piece !== undefined && (piece !== text || !more),
      };
    };
    if (ts.isTemplateExpression(node) && node.head.text === "") {
      const [span, ...more] = node.templateSpans;
      const start = span && named(span.expression);
      if (!span || !start?.whole) return undefined;
      return glued(start, span.literal.text, more.length > 0);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const start = named(node.left);
      if (!start?.whole) return undefined;
      return glued(start, literal(node.right), false);
    }
    return undefined;
  };
  // A const may be used above its declaration (inside a function), so the
  // bindings are taken before any use is read.
  const bind = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const
    ) {
      const loop = node.parent.parent;
      if (node.initializer) {
        const value = named(node.initializer);
        const [path] = value?.paths ?? [];
        if (value?.whole && value.paths.length === 1 && path !== undefined)
          bases.set(node, path);
      } else if (
        ts.isForOfStatement(loop) &&
        ts.isArrayLiteralExpression(loop.expression)
      ) {
        const items = loop.expression.elements.map(literal);
        if (items.every((item) => item !== undefined))
          loops.set(node, items as string[]);
      }
    }
    ts.forEachChild(node, bind);
  };
  for (let size = -1; size !== bases.size + loops.size; ) {
    size = bases.size + loops.size;
    bind(source);
  }
  const ancestor = (path: string) =>
    path === here || here.startsWith(`${path}/`);
  const line = (node: ts.Node) =>
    `${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node
      .getText()
      .replace(/\s+/g, " ")
      .slice(0, 120)}`;
  const paths = new Set<string>();
  const add = (path: string) => {
    if (kind(path) !== undefined)
      paths.add(kind(path) === "dir" ? `${path}/` : path);
  };
  const visit = (node: ts.Node, outer: boolean) => {
    const { parent } = node;
    // A const that holds a path names nothing until it is used.
    const bound =
      ts.isVariableDeclaration(parent) &&
      ((parent.initializer === node && bases.has(parent)) ||
        parent.name === node);
    const value = outer && !bound ? named(node) : undefined;
    // Handed on, not a declaration, a property's name or the place Bun
    // resolves a package from.
    const handed =
      outer &&
      !(
        (ts.isVariableDeclaration(parent) &&
          (parent.initializer === node || parent.name === node)) ||
        ((ts.isPropertyAccessExpression(parent) ||
          ts.isPropertyAssignment(parent)) &&
          parent.name === node) ||
        (ts.isCallExpression(parent) &&
          callee(parent) === "resolveSync" &&
          !literal(parent.arguments[0])?.startsWith("."))
      );
    if (value) {
      for (let path of value.paths.map((path) => path.replace(/\/$/, ""))) {
        // What follows the pieces may be anything under the directory they
        // reach.
        if (!value.whole)
          while (path !== "." && kind(path) !== "dir") path = dirname(path);
        if (path === "." || path.startsWith("..")) continue;
        if (!ancestor(path)) add(path);
        else if (!value.whole) result.computed.push(line(node));
        else if (handed) add(path);
      }
    } else if (handed && meta(node, ["url"])) {
      result.computed.push(line(parent));
    }
    // What a recognised expression holds is part of it, not a use apart.
    ts.forEachChild(node, (child) => visit(child, outer && !value && !bound));
  };
  ts.forEachChild(source, (node) => visit(node, true));
  result.paths = [...paths];
  return result;
}

type Workspace = { root: string; dir: string; exports: unknown };

// name -> the package's directory, its exports, and the directory an importer
// reaches by package: src/ when every export points there, else the whole
// package.
let knownWorkspaces: Map<string, Workspace> | undefined;
function workspaceMap() {
  if (knownWorkspaces) return knownWorkspaces;
  const workspaces = new Map<string, Workspace>();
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
  knownWorkspaces = workspaces;
  return workspaces;
}

// The file a package's exports name for a specifier's subpath ("" or
// "/settings"), if it is one.
const exported = ({ root, exports }: Workspace, subpath: string) => {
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

/**
 * What one file adds to a reach: paths taken as they are, and files to follow
 * (`dir` stands for every source file of a package). `asTest` says whether
 * strings from the repository root count in this file.
 */
type Edges = { reached: string[]; follow: (string | { dir: string })[] };

// A file's edges do not depend on which reach asks, and hundreds of test files
// reach most of the same modules: each is worked out once a process.
const known = new Map<string, Edges>();
function edgesOf(
  file: string,
  rootStrings: boolean,
  precision: ReachPrecision,
  asTest: boolean,
) {
  const key = `${precision} ${rootStrings} ${asTest} ${file}`;
  let edges = known.get(key);
  if (!edges) {
    edges = readEdges(file, rootStrings, precision, asTest);
    // Kept only once whole: a read that threw leaves nothing behind.
    known.set(key, edges);
  }
  return edges;
}
function readEdges(
  file: string,
  rootStrings: boolean,
  precision: ReachPrecision,
  asTest: boolean,
) {
  const edges: Edges = { reached: [], follow: [] };
  const { reached, follow } = edges;
  // ci-plan.sh counts it as changed with any file it is made from.
  if (file in GENERATED) return edges;
  // A compose file a test names starts containers whose commands run files.
  const leaf = (path: string) => {
    if (rootStrings && /\.ya?ml$/.test(path)) follow.push(path);
    else reached.push(path);
  };
  if (!/\.(sh|bash|ya?ml|m?[jt]sx?|css)$/.test(file)) return edges;
  const text = read(file);
  // A container that mounts the repository at /app imports or runs a file
  // by that path; a path with more after it (`:269:13`, `:ro`) is not one.
  if (rootStrings && text.includes("/app/"))
    for (const [, path = ""] of text.matchAll(
      /(?:^|[\s"'`=([])\/app\/((?:apps|packages|tests|docs|deploy|scripts|infra)\/[^\s"'`:,)\]]*)(?=$|[\s"'`,)\]])/gm,
    )) {
      if (isFile(path)) follow.push(path);
      else if (kind(path) === "dir")
        reached.push(`${path.replace(/\/$/, "")}/`);
    }
  if (/\.(sh|bash)$/.test(file)) {
    // A script names what it reads from the repository root.
    for (const path of repoPaths(text)) reached.push(path);
    return edges;
  }
  if (!/\.(m?[jt]sx?|css)$/.test(file)) return edges;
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
      if (found) follow.push(found);
      else reached.push(`${base}/`);
    } else {
      const parts = spec.split("/");
      const name = spec.startsWith("@")
        ? parts.slice(0, 2).join("/")
        : parts[0];
      const pkg = workspaceMap().get(name ?? "");
      if (!pkg) continue;
      follow.push(`${pkg.root}/package.json`);
      const entry =
        precision === "file"
          ? exported(pkg, spec.slice((name ?? "").length))
          : undefined;
      // Else all of what it exports, and through it what that imports in
      // turn.
      follow.push(entry ?? { dir: pkg.dir });
    }
  }
  for (const path of ownPaths(file, text).paths)
    if (path.endsWith("/")) reached.push(path);
    else leaf(path);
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
      else reached.push(`${path.replace(/\/$/, "")}/`);
  }
  // Test code reads repository files by such strings; elsewhere they are
  // mostly names in messages.
  if (!asTest) return edges;
  for (const [, spec = ""] of text.matchAll(
    /["']((?:apps|packages|tests|docs|deploy|scripts|infra)\/[^"'$\s]*)["']/g,
  )) {
    const path = spec.replace(/\/$/, "");
    if (isFile(path)) leaf(path);
    else if (kind(path) === "dir") reached.push(`${path}/`);
  }
  return edges;
}

const packageFiles = new Map<string, string[]>();

/**
 * What a job's files reach: relative imports, CSS @import and @source, the
 * workspace packages they import (as each package.json), and relative path
 * strings such as "../../docs/openapi.json" (and with `rootStrings`, ones from
 * the repository root such as "infra/compose.yml"), and the paths a module
 * names from its own place (ownPaths). Not followed: paths built from pieces,
 * which a reviewer of the job's own files has to catch.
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
  const named = new Set(entries);
  const listed = new Set<string>();
  const seen = new Set<string>();
  const reached = new Set<string>();
  const stack = [...entries];
  while (stack.length > 0) {
    const file = stack.pop() ?? "";
    if (seen.has(file)) continue;
    seen.add(file);
    reached.add(file);
    const asTest =
      rootStrings && (named.has(file) || file.startsWith("tests/"));
    const edges = edgesOf(file, rootStrings, precision, asTest);
    for (const path of edges.reached) reached.add(path);
    for (const next of edges.follow) {
      if (typeof next === "string") stack.push(next);
      else if (!listed.has(next.dir)) {
        listed.add(next.dir);
        const files = packageFiles.get(next.dir) ?? source(next.dir);
        packageFiles.set(next.dir, files);
        for (const one of files) stack.push(one);
      }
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
