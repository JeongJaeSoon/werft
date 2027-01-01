import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  API_ERROR_CODE_VALUES,
  GITHUB_MCP_TOOL_ARGUMENTS,
} from "@werft-ai/contracts";
import * as ts from "typescript";
import {
  type Baseline,
  baseline,
  dbRootFiles,
  pathFixed,
} from "./architecture.baseline.ts";
import { typescriptFiles } from "./typescript-files.ts";
import { webUiAllowlist } from "./web-ui-allowlist.ts";

const root = join(import.meta.dir, "..");
const testkit = "@werft-ai/testkit";
const claudeSdk = "@anthropic-ai/claude-agent-sdk";
const runtimeCore = join("packages", "runtime-core");
const claudeAdapter = join("packages", "adapters", "runtimes", "claude");
const dockerBackend = join("packages", "adapters", "execution", "local-docker");
const kubernetesBackend = join(
  "packages",
  "adapters",
  "execution",
  "kubernetes",
);
const platform = join("packages", "platform");
const system = join("packages", "system");
const routes = join("apps", "control-host", "src", "api", "routes");
const worker = join("apps", "worker");
const web = join("apps", "web");
const ui = join("packages", "ui");
const storage = "@werft-ai/storage";
/** The one worker file allowed to know objects live in S3. */
const workerObjectStore = join(worker, "src", "object-store.ts");

type Manifest = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  imports?: Record<string, unknown>;
  name?: string;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  workspaces?: string[];
};

async function manifest(directory: string): Promise<Manifest> {
  return JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  ) as Manifest;
}

async function workspacePackages(repo = root): Promise<string[]> {
  const directories: string[] = [];
  for (const pattern of (await manifest(repo)).workspaces ?? []) {
    if (!pattern.endsWith("/*")) throw new Error(`Unsupported glob ${pattern}`);
    const group = pattern.slice(0, -2);
    for (const entry of await readdir(join(repo, group), {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory()) continue;
      const directory = join(repo, group, entry.name);
      if (await Bun.file(join(directory, "package.json")).exists())
        directories.push(directory);
    }
  }
  return directories;
}

function sourceFiles(directory: string): Promise<string[]> {
  return typescriptFiles(directory, (name) => !/\.test\.tsx?$/.test(name));
}

// Static imports, re-exports and import() calls, whichever quote they use.
const importPattern =
  /(?:from|import)\s*\(?\s*(?:"([^"]+)"|'([^']+)'|`([^`]+)`)/g;

function specifierOf(match: RegExpMatchArray): string {
  return match[1] ?? match[2] ?? match[3] ?? "";
}

function specifiers(source: string): string[] {
  return [...source.matchAll(importPattern)].map(specifierOf);
}

function packageOf(specifier: string): string {
  return specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
}

/** Files under `files` whose imports resolve to the workspace package `name`. */
async function filesImporting(
  files: string[],
  name: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const file of files) {
    const source = await readFile(file, "utf8");
    if (specifiers(source).some((s) => packageOf(s) === name)) found.push(file);
  }
  return found;
}

async function packageImports(directory: string): Promise<Set<string>> {
  const found = new Set<string>();
  for (const file of await sourceFiles(join(directory, "src"))) {
    const source = await readFile(file, "utf8");
    for (const match of source.matchAll(importPattern)) {
      const specifier = specifierOf(match);
      if (specifier.startsWith(".") || specifier.startsWith("node:")) continue;
      if (specifier === "bun") continue;
      found.add(
        specifier
          .split("/")
          .slice(0, specifier.startsWith("@") ? 2 : 1)
          .join("/"),
      );
    }
  }
  return found;
}

function declaredDependencies(manifest: Manifest): Set<string> {
  return new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
}

/**
 * Files under `directory`/src that import `name`, other than `allowed`
 * (relative to `directory`). The worker's storage dependency is confined to
 * one file so that the turn loop and the runtime adapter keep taking the
 * object-store port rather than an S3 client.
 */
export async function importsOutside(
  directory: string,
  name: string,
  allowed: string,
): Promise<string[]> {
  const files = await filesImporting(
    await sourceFiles(join(directory, "src")),
    name,
  );
  return files
    .map((file) => relative(directory, file))
    .filter((file) => file !== allowed)
    .sort();
}

/**
 * `git grep` over apps and packages outside the runtime adapters, as the
 * design's G1 and G2 commands run it, plus files not yet added: a scan that
 * missed a new file would pass until the commit that adds it.
 */
function grepOutsideAdapters(cwd: string, args: string[]): string[] {
  const result = Bun.spawnSync(
    [
      "git",
      "grep",
      "--untracked",
      "-n",
      ...args,
      "--",
      "apps",
      "packages",
      ":!packages/adapters/runtimes",
    ],
    { cwd },
  );
  if (result.exitCode === 1) return [];
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trimEnd().split("\n");
}

const engineMentions = (cwd: string) =>
  grepOutsideAdapters(cwd, [
    "-E",
    "@werft-ai/runtime-claude|@anthropic-ai/claude-agent-sdk|adapters/runtimes/claude",
  ]);

// The docs site describes the engine package paths and event fields the
// operator pages cite as evidence; prose is not a code dependency.
const isSiteDoc = (path: string) => /^apps\/docs\/content\/.*\.mdx$/.test(path);

const kindMentions = (cwd: string) =>
  grepOutsideAdapters(cwd, ["-w", "claude_agent_sdk"]);

/** G2's allowlist, for one `path:line:text` hit. */
function kindMentionAllowed(hit: string): boolean {
  const [path = "", , ...text] = hit.split(":");
  return (
    // The RUNTIME_KIND_VALUES entry, where the value is defined.
    (path === "packages/contracts/src/shared/runtime-kind.ts" &&
      text.join(":") === '  "claude_agent_sdk",') ||
    path.startsWith("apps/control-host/src/api/definitions/") ||
    path === "packages/client/src/schema.gen.ts" ||
    /\.test\.tsx?$/.test(path) ||
    /\/(test-support|fixtures)\//.test(path) ||
    // Testing helpers, one directory at a time so a new one is a decision.
    path.startsWith("apps/worker/src/testing/") ||
    // The spec a test release pins (agent release spec helpers).
    path.startsWith("packages/db/src/testing/") ||
    path.startsWith("packages/platform/src/testing/") ||
    // Example payloads in the user documentation.
    /^apps\/docs\/content\/.*\.mdx$/.test(path)
  );
}

// G3: the engine's own event shape, as stored in a v1 event: its message and
// content blocks, its wrapped and native event types, its init subtype, its
// envelope marker and its cost. Outside the adapters, readers take the
// neutral fields a codec adds instead.
const engineShapeReads = (cwd: string) =>
  grepOutsideAdapters(cwd, [
    "-E",
    [
      "sdk_event",
      "native_type",
      "sdk-envelope",
      "NativeSdkMessage",
      "total_cost_usd",
      "message\\??\\.content",
      "->+ *'(message|content)'",
      "subtype.{0,12}[\"']init[\"']",
      "[\"']init[\"'].{0,12}subtype",
    ].join("|"),
  ]);

/** G3's allowlist, for one `path:line:text` hit. */
function engineShapeReadAllowed(hit: string): boolean {
  const [path = "", , ...rest] = hit.split(":");
  const text = rest.join(":");
  return (
    // The public schema describes the engine fields as opaque.
    (path === "packages/contracts/src/api/event.ts" &&
      text === "      native_type: opaque(z.unknown().optional()),") ||
    path.startsWith("apps/control-host/src/api/definitions/") ||
    path === "packages/client/src/schema.gen.ts" ||
    // Tests feed stored v1 events to prove they still read.
    /\.test\.tsx?$/.test(path) ||
    /\/(test-support|fixtures)\//.test(path) ||
    path.startsWith("apps/worker/src/testing/") ||
    // The spec a test release pins (agent release spec helpers).
    path.startsWith("packages/db/src/testing/") ||
    path.startsWith("packages/platform/src/testing/") ||
    // The fake model and the egress proxy read Messages API bodies, not events.
    path === "packages/testkit/src/fakes/scripted-messages.ts" ||
    (path === "apps/egress-proxy/src/usage.ts" &&
      text.includes("SDK's `total_cost_usd`")) ||
    // Operator pages explain the cost and event fields they cite.
    isSiteDoc(path) ||
    // The usage reader's name for the platform's own cost sum.
    (path === "packages/db/src/usage/usage-reader.ts" &&
      /\btotal_cost_usd\b/.test(text) &&
      !text.includes("payload"))
  );
}

/**
 * `forbidden` entries match a package and everything under it, so a bare
 * scope ("@aws-sdk") covers each of its packages.
 */
function isForbidden(name: string, forbidden: readonly string[]): boolean {
  return forbidden.some(
    (entry) => name === entry || name.startsWith(`${entry}/`),
  );
}

/** Files, test files included, that import anything `forbidden` names. */
export async function forbiddenImports(
  directory: string,
  forbidden: readonly string[],
): Promise<string[]> {
  const offenders: string[] = [];
  for (const file of await typescriptFiles(
    join(directory, "src"),
    () => true,
  )) {
    for (const specifier of specifiers(await readFile(file, "utf8"))) {
      if (isForbidden(packageOf(specifier), forbidden))
        offenders.push(`${relative(directory, file)} -> ${specifier}`);
    }
  }
  return offenders.sort();
}

// What stays behind the platform ports: the business logic never sees a driver,
// an ORM, a cloud SDK or an agent SDK.
const platformForbidden = [
  "@werft-ai/db",
  "@werft-ai/storage",
  "@anthropic-ai",
  "@aws-sdk",
  "drizzle-orm",
  "pg",
];

async function scriptFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        /\.tsx?$/.test(entry.name) &&
        !entry.parentPath.includes("node_modules"),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

const isTestFile = (file: string) =>
  /\.test\.tsx?$/.test(file) || file.includes(`${sep}test-support${sep}`);

/**
 * The web app's view of the workspace: every `@werft-ai/*` package it
 * imports, and each runtime file whose contracts import carries values, from
 * the package root or any of its subpath entries. Only `import type` and
 * `export type` statements and import types count as types. The bundle ships
 * to browsers, so it takes contracts as types (no zod), calls the API through
 * packages/client, keys its cache through packages/core, takes the client
 * from packages/react's provider and draws through packages/ui; nothing
 * behind the API is reachable from it.
 */
export async function webBoundaryViolations(
  directory: string,
): Promise<string[]> {
  const allowed = new Set([
    "@werft-ai/client",
    "@werft-ai/contracts",
    "@werft-ai/core",
    "@werft-ai/react",
    "@werft-ai/ui",
  ]);
  const offenders: string[] = [];
  for (const file of await scriptFiles(directory)) {
    const source = await readFile(file, "utf8");
    const name = relative(directory, file);
    for (const specifier of specifiers(source)) {
      const target = packageOf(specifier);
      if (target.startsWith("@werft-ai/") && !allowed.has(target))
        offenders.push(`${name} -> ${specifier}`);
    }
    if (isTestFile(file)) continue;
    for (const { specifier, erased } of moduleReferences(
      parseText(file, source),
    ))
      if (!erased && packageOf(specifier) === "@werft-ai/contracts")
        offenders.push(
          `${name} -> ${specifier.slice("@werft-ai/".length)} value import`,
        );
  }
  return offenders.sort();
}

/**
 * Runtime web files that call React's `lazy`. A tab opened before a deploy
 * asks for chunk names the new build no longer serves; React.lazy then
 * crashes the whole screen, while TanStack's lazyRouteComponent reloads once.
 */
export async function webReactLazyCalls(directory: string): Promise<string[]> {
  const offenders: string[] = [];
  for (const file of await scriptFiles(directory)) {
    if (isTestFile(file)) continue;
    const source = await parse(file);
    const lazyNames = new Set<string>();
    const reactNames = new Set<string>();
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== "react"
      )
        continue;
      const clause = statement.importClause;
      if (clause?.name) reactNames.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        reactNames.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if ((element.propertyName ?? element.name).text === "lazy")
            lazyNames.add(element.name.text);
    }
    walk(source, (node) => {
      if (!ts.isCallExpression(node)) return;
      const callee = node.expression;
      const called =
        (ts.isIdentifier(callee) && lazyNames.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "lazy" &&
          ts.isIdentifier(callee.expression) &&
          reactNames.has(callee.expression.text));
      if (!called) return;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      offenders.push(`${relative(directory, file)}:${line + 1}`);
    });
  }
  return offenders.sort();
}

/** Parsed rather than matched, so comments, strings and JSX text never pass for code. */
function parseText(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

async function parse(file: string): Promise<ts.SourceFile> {
  return parseText(file, await readFile(file, "utf8"));
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** `declare module "@werft-ai/contracts"` in any form: augmentation or ambient. */
function contractsModuleDeclarations(source: ts.SourceFile): string[] {
  const found: string[] = [];
  walk(source, (node) => {
    if (
      ts.isModuleDeclaration(node) &&
      ts.isStringLiteral(node.name) &&
      node.name.text === "@werft-ai/contracts"
    ) {
      found.push(
        source.getLineAndCharacterOfPosition(node.getStart()).line + 1 + "",
      );
    }
  });
  return found;
}

function isExported(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    )
  );
}

/**
 * PascalCase value names a workspace package exports, read statically from
 * each script entry of its manifest's `exports` and the `export *` chains
 * behind them. Importing the packages instead would load React and
 * happy-dom-sensitive modules into whatever process runs this file.
 */
export async function exportedComponentNames(
  directory: string,
): Promise<Set<string>> {
  const names = new Set<string>();
  const seen = new Set<string>();
  const visit = async (file: string): Promise<void> => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const statement of (await parse(file)).statements) {
      if (ts.isExportDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        const clause = statement.exportClause;
        const from = statement.moduleSpecifier;
        if (!clause && from && ts.isStringLiteral(from)) {
          if (from.text.startsWith("."))
            await visit(moduleFile(file, from.text));
        } else if (clause && ts.isNamedExports(clause)) {
          for (const element of clause.elements)
            if (!element.isTypeOnly) names.add(element.name.text);
        }
      } else if (isExported(statement)) {
        if (
          (ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement)) &&
          statement.name
        )
          names.add(statement.name.text);
        if (ts.isVariableStatement(statement))
          for (const declaration of statement.declarationList.declarations)
            if (ts.isIdentifier(declaration.name))
              names.add(declaration.name.text);
      }
    }
  };
  const { exports } = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  ) as { exports?: unknown };
  const subpaths =
    typeof exports === "string" ? { ".": exports } : (exports ?? {});
  for (const [subpath, target] of Object.entries(subpaths)) {
    if (subpath.includes("test-support")) continue;
    for (const path of leaves(target))
      if (/\.tsx?$/.test(path)) await visit(join(directory, path));
  }
  // SCREAMING_CASE exports are constants, not components.
  return new Set(
    [...names].filter(
      (name) => /^[A-Z]/.test(name) && !/^[A-Z0-9_]+$/.test(name),
    ),
  );
}

/** Every string target of a package.json `exports` value, conditions included. */
function leaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object")
    return Object.values(value).flatMap(leaves);
  return [];
}

/** The file an extensionless or directory specifier names; an unknown one fails loudly. */
function moduleFile(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  throw new Error(`${from}: cannot resolve export * from "${specifier}"`);
}

function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    ts.isLiteralTypeNode(parent) ||
    (ts.isCallExpression(parent) &&
      parent.expression.kind === ts.SyntaxKind.ImportKeyword)
  );
}

const scriptFile = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/**
 * Raw text whose string literals could cook to "testing" with escapes: each
 * letter is itself or any escape (\u, \u{}, \x, octal, or a single-character
 * escape), and line continuations may sit between letters. It matches more
 * than it must, never less, so it only decides which files are worth parsing.
 */
const escapedTesting = new RegExp(
  [..."testing"]
    .map(
      (letter) =>
        `(?:${letter}|\\\\(?:u\\{[0-9a-fA-F]+\\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[0-7]{1,3}|[^\\r\\n\\u2028\\u2029]))`,
    )
    .join("(?:\\\\(?:\\r\\n|[\\r\\n\\u2028\\u2029]))*"),
);

/**
 * Module references from runtime files under `directory` that reach a
 * workspace package's `testing/` helpers. Test files and `testing/` itself
 * are test support and may.
 */
async function testingHelperImports(
  directory: string,
): Promise<Array<{ file: string; specifier: string }>> {
  const found: Array<{ file: string; specifier: string }> = [];
  const files = (
    await readdir(directory, { recursive: true, withFileTypes: true })
  )
    .filter((entry) => {
      const path = relative(
        directory,
        join(entry.parentPath, entry.name),
      ).split(sep);
      return (
        entry.isFile() &&
        scriptFile.test(entry.name) &&
        !entry.name.includes(".test.") &&
        path[0] !== "testing" &&
        !path.includes("node_modules")
      );
    })
    .map((entry) => join(entry.parentPath, entry.name));
  // A specifier with a `testing` segment spells that word in the text unless
  // escapes build some of its letters, so only files with either get parsed.
  const texts = await Promise.all(files.map((file) => readFile(file, "utf8")));
  for (const [index, file] of files.entries()) {
    const text = texts[index] as string;
    if (!text.includes("testing") && !escapedTesting.test(text)) continue;
    walk(parseText(file, text), (node) => {
      let reference: ts.Node | undefined;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
        reference = node.moduleSpecifier;
      else if (ts.isExternalModuleReference(node)) reference = node.expression;
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
        reference = node.argument.literal;
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      )
        reference = node.arguments[0];
      while (reference && ts.isParenthesizedExpression(reference))
        reference = reference.expression;
      if (!reference || !ts.isStringLiteralLike(reference)) return;
      const specifier = reference.text;
      const segments = specifier.startsWith(".")
        ? posix.normalize(specifier).split("/")
        : specifier.startsWith("@werft-ai/")
          ? specifier.split("/").slice(2)
          : [];
      if (segments.includes("testing")) found.push({ file, specifier });
    });
  }
  return found;
}

/**
 * Whether a constant's value is a list of link classes ("text-primary
 * hover:underline"), as opposed to a URL that merely contains "text-".
 */
function isLinkClasses(value: ts.Expression): boolean {
  let inner = value;
  while (
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isParenthesizedExpression(inner) ||
    ts.isTypeAssertionExpression(inner)
  )
    inner = inner.expression;
  const text = ts.isStringLiteralLike(inner)
    ? inner.text
    : ts.isTemplateExpression(inner)
      ? [
          inner.head.text,
          ...inner.templateSpans.map((s) => s.literal.text),
        ].join(" ")
      : undefined;
  return (
    text !== undefined &&
    text
      .split(/\s+/)
      // Any variant prefix, data-[active=true]: included; a URL's "//" is not one.
      .some((token) => /(?:^|:)!?(?:text-|underline!?$)/.test(token))
  );
}

/** Count of each web UI rule's matches, per file relative to apps/web/src. */
export type WebUiCounts = Record<string, Partial<Record<WebUiRule, number>>>;

/** What each rule catches, and what to do instead. */
const webUiRules = {
  "raw-table":
    "raw <table>: use a table from @werft-ai/ui (or SessionTable from @werft-ai/react/components); if none fits, ask ui-kit for one",
  "raw-anchor":
    "raw <a>: use the router's link or a link component from @werft-ai/ui; if none fits, ask ui-kit for one",
  "shadow-component":
    "a component named like a @werft-ai/ui or @werft-ai/react export: import that export instead of defining a second one; if it lacks what you need, ask ui-kit to extend it",
  "legacy-class":
    "legacy web-* / werft-input class: use the @werft-ai/ui component that draws it (Field, Input, PageHeader, EmptyState, ...); if none fits, ask ui-kit for one",
  "link-constant":
    "link className constant: use a link component from @werft-ai/ui; if none fits, ask ui-kit for one",
  "raw-destructive":
    "raw text-destructive status text: use ErrorState, FieldError or ApiErrorState; if none fits, ask ui-kit for one",
} as const;

export type WebUiRule = keyof typeof webUiRules;

const legacyClass = /(?<![\w-])(?:web-[a-z0-9_-]+|werft-input[a-z0-9_-]*)/g;

/**
 * Where apps/web draws its own UI instead of composing packages/ui and
 * packages/react. `components` are the names those packages export.
 */
export async function webUiViolations(
  directory: string,
  components: ReadonlySet<string>,
): Promise<WebUiCounts> {
  const counts: WebUiCounts = {};
  const add = (file: string, rule: WebUiRule, n: number) => {
    if (n === 0) return;
    counts[file] = { ...counts[file], [rule]: (counts[file]?.[rule] ?? 0) + n };
  };
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  for (const entry of entries) {
    if (!entry.isFile() || entry.parentPath.includes("node_modules")) continue;
    const file = join(entry.parentPath, entry.name);
    const name = relative(directory, file);
    if (entry.name.endsWith(".css")) {
      // Every mention, so an attribute selector ([class~="web-x"]) counts too.
      const css = (await readFile(file, "utf8")).replace(
        /\/\*[\s\S]*?\*\//g,
        "",
      );
      add(name, "legacy-class", [...css.matchAll(legacyClass)].length);
      continue;
    }
    if (!/\.tsx?$/.test(entry.name) || isTestFile(file)) continue;
    walk(await parse(file), (node) => {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        ts.isIdentifier(node.tagName)
      ) {
        if (node.tagName.text === "table") add(name, "raw-table", 1);
        if (node.tagName.text === "a") add(name, "raw-anchor", 1);
      }
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isClassDeclaration(node) ||
          ts.isClassExpression(node) ||
          ts.isVariableDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        components.has(node.name.text)
      )
        add(name, "shadow-component", 1);
      if (
        (ts.isStringLiteralLike(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)) &&
        !isModuleSpecifier(node)
      ) {
        // Whole class tokens, so "./web-utils" or ".../web-api" is not one.
        const tokens = node.text.split(/\s+/);
        const classes = (pattern: RegExp) =>
          tokens.filter((token) => pattern.test(token)).length;
        add(
          name,
          "legacy-class",
          classes(/(?:^|:)!?(?:web-[a-z0-9_-]+|werft-input[a-z0-9_-]*)!?$/),
        );
        add(
          name,
          "raw-destructive",
          classes(/(?:^|:)!?text-destructive(?:\/[^\s!]+)?!?$/),
        );
      }
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        /link/i.test(node.name.text) &&
        node.initializer &&
        isLinkClasses(node.initializer)
      )
        add(name, "link-constant", 1);
    });
  }
  return counts;
}

/**
 * The ratchet: `actual` may only shrink below `allowed`. A count above the
 * list is new UI drawn in apps/web; a count below it is a fix whose entry
 * must go, so the list never stays larger than what is there.
 */
export function webUiRatchet(
  actual: WebUiCounts,
  allowed: WebUiCounts,
): string[] {
  const problems: string[] = [];
  const files = new Set([...Object.keys(actual), ...Object.keys(allowed)]);
  for (const file of [...files].sort()) {
    for (const rule of Object.keys(webUiRules) as WebUiRule[]) {
      const found = actual[file]?.[rule] ?? 0;
      const listed = allowed[file]?.[rule] ?? 0;
      if (found > listed)
        problems.push(
          `${file} ${rule}: ${found} found, ${listed} allowed. ${webUiRules[rule]}`,
        );
      else if (found < listed)
        problems.push(
          `${file} ${rule}: ${found} found, ${listed} allowed. Lower this entry in tests/web-ui-allowlist.ts to ${found}${found === 0 ? " (remove it)" : ""}`,
        );
    }
  }
  return problems;
}

/*
 * Dependency direction: A1-A4 and R2-R9. Each check takes the repository root
 * so a fixture tree can stand in for it. A rule aimed at a path that does not
 * exist yet (platform surface/ and action/, packages/adapters/forge and chat)
 * finds nothing until the path appears, and applies from its first file.
 * Known violations live in tests/architecture.baseline.ts and only shrink.
 */

const slashed = (path: string) => path.split(sep).join("/");
const platformSrc = (repo: string) => join(repo, platform, "src");
const contractsSrc = (repo: string) =>
  join(repo, "packages", "contracts", "src");
// Directories every platform domain may use: the shared ports and test helpers.
const sharedPlatformDirs = new Set(["ports", "testing"]);

// What the shared ports/ holds. A2 lets any domain import it, so a port one
// domain owns belongs in that domain's ports/. Two stay here although one
// domain owns them: the conversation turn queue is also read by limits, and
// the surface outbox store also names an action port; owned there, each would
// be a Kiel to Wache (L1) or surface to action (R4) import.
const SHARED_PLATFORM_PORTS = [
  "context-fragment-source.ts",
  "conversation-turn-queue.ts",
  "deletion-records.ts",
  "outbound-http.ts",
  "setting-section.ts",
  "surface-outbox-said.ts",
  "surface-outbox-store.ts",
  "surface-post-removal-store.ts",
];

async function scriptsIn(directory: string): Promise<string[]> {
  return existsSync(directory) ? (await scriptFiles(directory)).sort() : [];
}

async function productSourcesIn(directory: string): Promise<string[]> {
  return (await scriptsIn(directory)).filter((file) => !isTestFile(file));
}

/**
 * Static imports, re-exports, import() and require() calls, and import types.
 * `erased` marks the forms that load nothing at run time: `import type`,
 * `export type` and import types.
 */
function moduleReferences(
  source: ts.SourceFile,
): Array<{ specifier: string; erased: boolean }> {
  const found: Array<{ specifier: string; erased: boolean }> = [];
  walk(source, (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      found.push({
        specifier: node.moduleSpecifier.text,
        erased: ts.isImportDeclaration(node)
          ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
          : node.isTypeOnly,
      });
    else if (
      ts.isExternalModuleReference(node) &&
      ts.isStringLiteral(node.expression)
    )
      found.push({
        specifier: node.expression.text,
        erased: node.parent.isTypeOnly,
      });
    else if (ts.isCallExpression(node)) {
      // import(("x")) and import("x" as string) load the same module as
      // import("x"): parentheses and type-only wrappers do not change the value.
      let first = node.arguments[0];
      while (
        first &&
        (ts.isParenthesizedExpression(first) ||
          ts.isAsExpression(first) ||
          ts.isSatisfiesExpression(first) ||
          ts.isNonNullExpression(first) ||
          ts.isTypeAssertionExpression(first))
      )
        first = first.expression;
      const callee = node.expression;
      if (
        first &&
        ts.isStringLiteralLike(first) &&
        (callee.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(callee) && callee.text === "require"))
      )
        found.push({ specifier: first.text, erased: false });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    )
      found.push({ specifier: node.argument.literal.text, erased: true });
  });
  return found;
}

function importedModules(source: ts.SourceFile): string[] {
  return moduleReferences(source).map(({ specifier }) => specifier);
}

/** The file a relative specifier names, or the bare path when none exists. */
function resolveImport(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return base;
}

/** Relative imports of `file`, resolved and written relative to `base`. */
async function relativeTargets(file: string, base: string): Promise<string[]> {
  return importedModules(await parse(file))
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) =>
      slashed(relative(base, resolveImport(file, specifier))),
    );
}

async function packagesIn(
  directory: string,
  depth: number,
): Promise<Array<{ dir: string; name: string }>> {
  if (!existsSync(directory)) return [];
  const found: Array<{ dir: string; name: string }> = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "node_modules") continue;
    const dir = join(directory, entry.name);
    if (existsSync(join(dir, "package.json"))) {
      const name = (await manifest(dir)).name;
      if (name) found.push({ dir, name });
    } else if (depth > 1) found.push(...(await packagesIn(dir, depth - 1)));
  }
  return found;
}

const adapterPackages = (repo: string) =>
  packagesIn(join(repo, "packages", "adapters"), 2);
const appPackages = (repo: string) => packagesIn(join(repo, "apps"), 1);

type Counts = Record<string, number>;

function tally(keys: readonly string[]): Counts {
  const counts: Counts = {};
  for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

/**
 * The ratchet for a baselined rule: `found` may only shrink below `allowed`.
 * A count above the list is a new violation; a count below it is a fix whose
 * entry must go, so the list never stays larger than what is there. A PR that
 * only moves a file renames the key (one fixed, one new) instead of adding.
 */
export function baselineRatchet(
  rule: string,
  found: Counts,
  allowed: Counts,
): string[] {
  const problems: string[] = [];
  for (const key of [
    ...new Set([...Object.keys(found), ...Object.keys(allowed)]),
  ].sort()) {
    const now = found[key] ?? 0;
    const listed = allowed[key] ?? 0;
    if (now > listed)
      problems.push(
        `${rule} ${key}: ${now} found, ${listed} listed. A new violation: fix the code. tests/architecture.baseline.ts never grows; a move that only renames a path renames the key.`,
      );
    else if (now < listed)
      problems.push(
        `${rule} ${key}: ${now} found, ${listed} listed. Lower this entry in tests/architecture.baseline.ts to ${now}${now === 0 ? " (remove it)" : ""}.`,
      );
  }
  return problems;
}

function baselineCounts(key: keyof Baseline): Counts {
  const listed = baseline[key];
  return Array.isArray(listed) ? tally(listed) : { ...listed };
}

/**
 * Relative imports in a workspace package's source and test files that leave
 * the package, as "<file> -> <specifier>" with the file written from `repo`.
 * A file reaches another package through an entry the package exports.
 * An import() or require() whose path is computed (a template with a
 * substitution, string concatenation) is not read; no product code has one.
 */
export async function escapingRelativeImports(repo: string): Promise<string[]> {
  const found: string[] = [];
  for (const directory of await workspacePackages(repo))
    for (const file of await typescriptFiles(
      join(directory, "src"),
      () => true,
    ))
      for (const specifier of importedModules(await parse(file)))
        if (
          specifier.startsWith(".") &&
          relative(directory, resolve(dirname(file), specifier)).startsWith(
            "..",
          )
        )
          found.push(`${slashed(relative(repo, file))} -> ${specifier}`);
  return found.sort();
}

/**
 * Workspaces whose output is a bundle (Vite, Next). Each keeps every package
 * in devDependencies so that an image's production install skips React, the
 * router and Next, and its bundler runs where devDependencies are installed.
 * Their source may import a devDependency.
 */
const bundledWorkspaces = new Set([
  "apps/docs",
  "apps/web",
  "packages/core",
  "packages/react",
]);

/**
 * Root devDependencies a workspace's tests and tooling may import without
 * declaring them. Source that an image runs may not.
 */
const rootProvided = ["typescript"];

// A workspace's own dist, Next's .next and out, fumadocs' .source: generated
// from the files read here.
const buildOutput = /^(?:dist|out|\.[^/]+)\//;

// Where a workspace keeps code no image runs: its scripts, its benchmarks and
// the tool configs at its top level.
const tooling = /^(?:scripts|bench)\/|^[^/]+\.config\.ts$/;

// Bun lists its replacements for the npm packages ws and undici as built-ins.
// Those two stay packages to declare: their types come from npm.
const builtins = new Set(
  builtinModules.filter((name) => name !== "ws" && name !== "undici"),
);

/** A relative path, or a Node or Bun built-in with or without its prefix. */
const needsNoPackage = (specifier: string) =>
  /^(?:\.|node:|bun:)/.test(specifier) || builtins.has(specifier);

/** Whether `specifier` matches `pattern`, in which one `*` stands for any text. */
function matchesPattern(pattern: string, specifier: string): boolean {
  const star = pattern.indexOf("*");
  if (star < 0) return pattern === specifier;
  return (
    specifier.length >= pattern.length - 1 &&
    specifier.startsWith(pattern.slice(0, star)) &&
    specifier.endsWith(pattern.slice(star + 1))
  );
}

/** Every string in `value`, through arrays and condition objects. */
function stringLeaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object")
    return Object.values(value).flatMap(stringLeaves);
  return [];
}

/** The alias patterns the tsconfig.json in `directory` maps to its own files. */
function pathAliases(directory: string): string[] {
  const { config } = ts.readConfigFile(
    join(directory, "tsconfig.json"),
    ts.sys.readFile,
  );
  return Object.keys(config?.compilerOptions?.paths ?? {});
}

/** The DefinitelyTyped package that carries the types of `name`. */
const typesPackageOf = (name: string) =>
  `@types/${name.replace(/^@/, "").replace("/", "__")}`;

/**
 * Imports of a package the importing workspace's package.json does not
 * declare, as "<file> -> <specifier>" with the file written from `repo`.
 * With the hoisted linker such an import resolves through whichever other
 * workspace installs the package, until that one drops it or an image's
 * filtered install leaves it out.
 *
 * A file that loads the package at run time needs it in dependencies,
 * peerDependencies or optionalDependencies: a production install skips the
 * rest. These may also take it from devDependencies or `rootProvided`: test
 * files, test-support/ and __fixtures__/, the `tooling` paths, the
 * `bundledWorkspaces`, and imports that are erased (`import type`), for which
 * the package's @types twin counts too. A file anywhere else, under src or
 * not, counts as code an image runs.
 *
 * Not packages to declare: relative paths, Node and Bun built-ins with or
 * without their prefix, the package's own name, and a specifier that a
 * `paths` pattern in the workspace's own tsconfig.json maps (`@/` in
 * apps/docs). A `#` specifier resolves through the manifest's `imports`: each
 * target it maps to is held to the same rule, and one that no entry maps is
 * reported. The check reads one direction only: a declaration nothing imports
 * is not reported. It reads .ts and .tsx files; a workspace's .mjs configs
 * are not read.
 *
 * A workspace outside `bundledWorkspaces` that declares one of them as a
 * run-time dependency is reported as "<its package.json> -> <name>": a
 * production install would link the bundled package without the
 * devDependencies its source imports.
 */
export async function undeclaredImports(repo: string): Promise<string[]> {
  const rootDev = (await manifest(repo)).devDependencies ?? {};
  const provided = rootProvided.filter((name) => name in rootDev);
  const directories = await workspacePackages(repo);
  const isBundled = (directory: string) =>
    bundledWorkspaces.has(slashed(relative(repo, directory)));
  const bundledNames = new Set<string>();
  for (const directory of directories.filter(isBundled)) {
    const name = (await manifest(directory)).name;
    if (name) bundledNames.add(name);
  }
  const found = new Set<string>();
  for (const directory of directories) {
    const pkg = await manifest(directory);
    const runtime = declaredDependencies(pkg);
    const installed = new Set([
      ...runtime,
      ...Object.keys(pkg.devDependencies ?? {}),
      ...provided,
    ]);
    const aliases = pathAliases(directory);
    const bundled = isBundled(directory);
    if (!bundled)
      for (const name of runtime)
        if (bundledNames.has(name))
          found.add(
            `${slashed(relative(repo, directory))}/package.json -> ${name}`,
          );
    for (const file of await scriptsIn(directory)) {
      const path = slashed(relative(directory, file));
      if (buildOutput.test(path)) continue;
      const shipped =
        !bundled &&
        !tooling.test(path) &&
        !isTestFile(file) &&
        !/(?:^|\/)__fixtures__\//.test(path);
      for (const { specifier, erased } of moduleReferences(await parse(file))) {
        if (
          needsNoPackage(specifier) ||
          aliases.some((pattern) => matchesPattern(pattern, specifier))
        )
          continue;
        const targets = specifier.startsWith("#")
          ? Object.entries(pkg.imports ?? {})
              .filter(([pattern]) => matchesPattern(pattern, specifier))
              .flatMap(([, target]) => stringLeaves(target))
          : [specifier];
        const declared = (target: string) => {
          const name = packageOf(target);
          if (needsNoPackage(target) || name === pkg.name) return true;
          return shipped && !erased
            ? runtime.has(name)
            : installed.has(name) ||
                (erased && installed.has(typesPackageOf(name)));
        };
        if (targets.length === 0 || !targets.every(declared))
          found.add(`${slashed(relative(repo, file))} -> ${specifier}`);
      }
    }
  }
  return [...found].sort();
}

/**
 * Files under `directory`/src, .ts and .tsx, tests included, that import a
 * package `forbidden` names. Read from the AST, so require(), import types and
 * re-exports count and a commented-out import does not.
 */
async function forbiddenModuleImports(
  directory: string,
  forbidden: readonly string[],
): Promise<string[]> {
  const found: string[] = [];
  for (const file of await scriptsIn(join(directory, "src")))
    for (const specifier of importedModules(await parse(file)))
      if (isForbidden(packageOf(specifier), forbidden))
        found.push(`${slashed(relative(directory, file))} -> ${specifier}`);
  return found.sort();
}

/** A1: contracts imports no platform, db, adapter package or app. */
export async function contractsDirection(repo: string): Promise<string[]> {
  return forbiddenModuleImports(join(repo, "packages", "contracts"), [
    "@werft-ai/platform",
    "@werft-ai/db",
    ...(await adapterPackages(repo)).map(({ name }) => name),
    ...(await appPackages(repo)).map(({ name }) => name),
  ]);
}

/**
 * A2: a domain (first directory under src, other than testing/), and the
 * shared ports/ too, imports another domain only through that domain's ports/
 * or its index.ts. Applies to platform and to db, which is split by the same
 * domains. Returns "<file> -> <target>" pairs, tests excluded; db pairs carry
 * the packages/db/src/ prefix.
 */
export async function crossDomainImports(repo: string): Promise<string[]> {
  return [
    ...(await domainImportsIn(platformSrc(repo), "")),
    ...(await domainImportsIn(
      join(repo, "packages", "db", "src"),
      "packages/db/src/",
    )),
  ].sort();
}

async function domainImportsIn(src: string, prefix: string): Promise<string[]> {
  const found: string[] = [];
  for (const file of await productSourcesIn(src)) {
    const from = slashed(relative(src, file)).split("/");
    const domain = from[0];
    if (from.length < 2 || !domain || domain === "testing") continue;
    for (const target of await relativeTargets(file, src)) {
      const to = target.split("/");
      const other = to[0];
      if (
        to.length < 2 ||
        !other ||
        other.startsWith("..") ||
        other === domain ||
        sharedPlatformDirs.has(other)
      )
        continue;
      const surface =
        to[1] === "ports" ||
        (to.length === 2 && /^index\.tsx?$/.test(to[1] ?? ""));
      if (!surface) found.push(`${prefix}${from.join("/")} -> ${target}`);
    }
  }
  // A pair, not an import statement: a type import and a value import of the
  // same file are one dependency.
  return [...new Set(found)];
}

/** The names a file imports or re-exports from other modules, as they are named there. */
function importedNames(source: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const statement of source.statements) {
    const bindings = ts.isImportDeclaration(statement)
      ? statement.importClause?.namedBindings
      : ts.isExportDeclaration(statement) && statement.moduleSpecifier
        ? statement.exportClause
        : undefined;
    if (
      bindings &&
      (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
    )
      for (const element of bindings.elements)
        names.push((element.propertyName ?? element.name).text);
  }
  return names;
}

/**
 * Where the db's session runtime (sessions/) and its Wache folders meet: a
 * conversations or surface file reaches sessions only through
 * sessions/index.ts, a sessions file imports no surface or conversations
 * file, and the Wache parts the session factories take
 * (slackSession…Participation, conversationSession…Participation) are put
 * together with them only in packages/db/src/index.ts: no product file
 * outside surface/ and conversations/ imports one. Test files and testing/
 * are left out. Returns "<rule>: <file> -> <target>" lines.
 */
export async function dbSessionSurfaceSeams(repo: string): Promise<string[]> {
  const src = join(repo, "packages", "db", "src");
  const found: string[] = [];
  for (const file of await productSourcesIn(src)) {
    const from = slashed(relative(src, file));
    const domain = from.includes("/") ? from.split("/")[0] : "";
    if (domain === "testing") continue;
    for (const target of await relativeTargets(file, src)) {
      if (
        (domain === "conversations" || domain === "surface") &&
        target.startsWith("sessions/") &&
        target !== "sessions/index.ts"
      )
        found.push(`Wache to a sessions internal: ${from} -> ${target}`);
      if (domain === "sessions" && target.startsWith("surface/"))
        found.push(`sessions to surface: ${from} -> ${target}`);
      if (domain === "sessions" && target.startsWith("conversations/"))
        found.push(`sessions to conversations: ${from} -> ${target}`);
    }
    if (
      domain !== "surface" &&
      domain !== "conversations" &&
      from !== "index.ts"
    )
      for (const name of importedNames(await parse(file)))
        if (/^(slack|conversation)Session\w*Participation$/.test(name))
          found.push(`a Wache part outside index.ts: ${from} -> ${name}`);
  }
  return found.sort();
}

/**
 * The contracts, platform, db, control-host and worker tsconfigs (every
 * tsconfig*.json at a package's top, a build one too), written from `repo`,
 * that give imports an alias through `paths` or `baseUrl`, with what they
 * extend applied. L1 resolves through the package exports and reads no tsconfig, so
 * a Kiel import through such an alias would pass it; bun and tsc both follow
 * one.
 */
export function tsconfigAliases(repo: string): string[] {
  const found: string[] = [];
  for (const workspace of [
    "packages/contracts",
    "packages/platform",
    "packages/db",
    "apps/control-host",
    "apps/worker",
  ]) {
    const dir = join(repo, workspace);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!/^tsconfig.*\.json$/.test(name)) continue;
      const config = join(dir, name);
      const parsed = ts.getParsedCommandLineOfConfigFile(config, undefined, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
          throw new Error(
            ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
          );
        },
      });
      if (parsed?.options.paths || parsed?.options.baseUrl)
        found.push(slashed(relative(repo, config)));
    }
  }
  return found;
}

/**
 * L1: Kiel cannot import Wache, and side modules cannot import either layer.
 * Lotse stands between the two: neither Kiel nor a side module imports it,
 * and it does not import Wache. The domain table in docs/architecture/modules.md assigns the modules.
 * Shared and mixed folders have no single layer. The worker is all Kiel.
 *
 * Count both the file loaded by path and the files declaring the exports
 * the importer names, including types and ports. TypeScript resolves names
 * through imports, package entries (`@werft-ai/platform`), re-exports,
 * namespaces and destructuring. A name TypeScript cannot resolve
 * (the member of an untyped require(), an import() of a wrapped path) is not
 * seen. An import() or require() whose path is not a literal counts as
 * "(computed specifier)", since nothing here can tell where it goes.
 */
export async function layerImports(repo: string) {
  const modules = mapDomainModules(
    await readFile(join(repo, "docs", "architecture", "modules.md"), "utf8"),
  );
  const named = new Set(modules.values());
  if (!named.has("Kiel") || !named.has("Wache"))
    throw new Error(
      "docs/architecture/modules.md: the domain table names no Kiel or no Wache folder",
    );
  const layers = ["contracts", "platform", "db"];
  const entries = new Map<string, string>();
  for (const layer of layers) {
    const dir = join(repo, "packages", layer);
    if (!existsSync(join(dir, "package.json"))) continue;
    const { name, exports } = JSON.parse(
      await readFile(join(dir, "package.json"), "utf8"),
    ) as { name?: string; exports?: Record<string, unknown> };
    for (const [subpath, target] of Object.entries(exports ?? {}))
      if (name && typeof target === "string")
        entries.set(posix.join(name, subpath), join(dir, target));
  }
  const domainRoots = [
    ...layers.map((layer) => `packages/${layer}/src`),
    "apps/control-host/src/api/routes",
  ];
  const workerRoot = "apps/worker/src";
  const moduleOf = (path: string) => {
    if (path.startsWith(`${workerRoot}/`)) return "Kiel";
    const root = domainRoots.find((each) => path.startsWith(`${each}/`));
    const [domain, ...rest] = root
      ? path.slice(root.length + 1).split("/")
      : [];
    return rest.length > 0 ? modules.get(domain ?? "") : undefined;
  };
  const sideModules = new Set([
    "Kollegium",
    "Musterrolle",
    "Takelage",
    "Logbuch",
  ]);
  const forbidden = {
    kiel: new Set(["Wache", "Lotse"]),
    side: new Set(["Wache", "Lotse", "Kiel"]),
    lotse: new Set(["Wache"]),
  };
  const sources = new Map<string, keyof typeof forbidden>();
  for (const root of [...domainRoots, workerRoot]) {
    for (const file of await productSourcesIn(join(repo, root))) {
      const name = moduleOf(slashed(relative(repo, file)));
      if (name === "Kiel") sources.set(file, "kiel");
      else if (name === "Lotse") sources.set(file, "lotse");
      else if (name && sideModules.has(name)) sources.set(file, "side");
    }
  }
  // The package entries resolve to their sources, so the answer does not
  // depend on node_modules.
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    allowImportingTsExtensions: true,
    jsx: ts.JsxEmit.Preserve,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: Object.fromEntries(
      [...entries].map(([specifier, file]) => [specifier, [file]]),
    ),
  };
  const program = ts.createProgram([...sources.keys()], options);
  const checker = program.getTypeChecker();
  // A loader is the global require or module.require, not a local or a method.
  const isLoader = (callee: ts.Expression): boolean => {
    const inner = unwrapped(callee);
    if (!inner) return false;
    if (inner.kind === ts.SyntaxKind.ImportKeyword) return true;
    const ambient = (node: ts.Node) =>
      !checker
        .getSymbolAtLocation(node)
        ?.declarations?.some((d) => !d.getSourceFile().isDeclarationFile);
    if (ts.isIdentifier(inner))
      return inner.text === "require" && ambient(inner);
    const owner =
      ts.isPropertyAccessExpression(inner) ||
      ts.isElementAccessExpression(inner)
        ? inner.expression
        : undefined;
    const member = ts.isPropertyAccessExpression(inner)
      ? inner.name.text
      : ts.isElementAccessExpression(inner) &&
          ts.isStringLiteralLike(inner.argumentExpression)
        ? inner.argumentExpression.text
        : undefined;
    return (
      member === "require" &&
      !!owner &&
      ts.isIdentifier(owner) &&
      owner.text === "module" &&
      ambient(owner)
    );
  };
  const pairs = {
    kiel: new Set<string>(),
    side: new Set<string>(),
    lotse: new Set<string>(),
  };
  for (const [file, origin] of sources) {
    const found = pairs[origin];
    const from = slashed(relative(repo, file));
    const source = program.getSourceFile(file);
    if (!source) continue;
    const targets: string[] = [];
    const load = (specifier: string) => {
      const target = ts.resolveModuleName(specifier, file, options, ts.sys)
        .resolvedModule?.resolvedFileName;
      if (target) targets.push(target);
    };
    const declared = (symbol: ts.Symbol | undefined) => {
      const resolved =
        symbol && symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      for (const declaration of resolved?.declarations ?? [])
        if (isModuleExport(declaration))
          targets.push(declaration.getSourceFile().fileName);
    };
    walk(source, (node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        load(node.moduleSpecifier.text);
      // export * names none of what it hands on.
      if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        (!node.exportClause || ts.isNamespaceExport(node.exportClause))
      ) {
        const module = checker.getSymbolAtLocation(node.moduleSpecifier);
        // A plain star hands on no default; a namespace holds it.
        if (module)
          for (const symbol of checker.getExportsOfModule(module))
            if (node.exportClause || symbol.escapedName !== "default")
              declared(symbol);
      }
      if (
        ts.isExternalModuleReference(node) &&
        ts.isStringLiteral(node.expression)
      )
        load(node.expression.text);
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        load(node.argument.literal.text);
      if (ts.isCallExpression(node) && isLoader(node.expression)) {
        const first = unwrapped(node.arguments[0]);
        if (first && ts.isStringLiteralLike(first)) load(first.text);
        else found.add(`${from} -> (computed specifier)`);
      }
      if (ts.isIdentifier(node) || ts.isStringLiteralLike(node))
        declared(checker.getSymbolAtLocation(node));
      // const { a } = m and ({ a } = m): a names m's export, not a local.
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = propertyKey(node.propertyName ?? node.name);
        if (key && !node.dotDotDotToken)
          declared(checker.getTypeAtLocation(node.parent).getProperty(key));
      }
      if (
        (ts.isPropertyAssignment(node) ||
          ts.isShorthandPropertyAssignment(node)) &&
        ts.isObjectLiteralExpression(node.parent) &&
        ts.isBinaryExpression(node.parent.parent) &&
        node.parent.parent.left === node.parent &&
        node.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        const key = propertyKey(node.name);
        if (key)
          declared(
            checker
              .getTypeAtLocation(node.parent.parent.right)
              .getProperty(key),
          );
      }
    });
    for (const target of targets) {
      const path = slashed(relative(repo, target));
      if (forbidden[origin].has(moduleOf(path) ?? ""))
        found.add(`${from} -> ${path}`);
    }
  }
  return {
    kiel: [...pairs.kiel].sort(),
    side: [...pairs.side].sort(),
    lotse: [...pairs.lotse].sort(),
  };
}

function propertyKey(name: ts.Node): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (
    ts.isComputedPropertyName(name) &&
    ts.isStringLiteralLike(name.expression)
  )
    return name.expression.text;
  return undefined;
}

/**
 * A module, or a declaration at the top of one, binding patterns included:
 * what an import can name. A file with no import or export of its own (a
 * declaration file of globals) is no module, and `declare module "x"` adds
 * to x without being where an import of x leads.
 */
function isModuleExport(declaration: ts.Node): boolean {
  const file = declaration.getSourceFile();
  if (!ts.isExternalModule(file)) return false;
  if (ts.isSourceFile(declaration)) return true;
  if (
    ts.isModuleDeclaration(declaration) &&
    ts.isStringLiteral(declaration.name)
  )
    return false;
  let node: ts.Node = declaration;
  while (
    ts.isBindingElement(node) ||
    ts.isObjectBindingPattern(node) ||
    ts.isArrayBindingPattern(node)
  )
    node = node.parent;
  if (ts.isVariableDeclaration(node)) node = node.parent.parent;
  return ts.isSourceFile(node.parent);
}

function unwrapped(node: ts.Expression | undefined): ts.Expression | undefined {
  let inner = node;
  while (
    inner &&
    (ts.isParenthesizedExpression(inner) ||
      ts.isAsExpression(inner) ||
      ts.isSatisfiesExpression(inner) ||
      ts.isNonNullExpression(inner) ||
      ts.isTypeAssertionExpression(inner))
  )
    inner = inner.expression;
  return inner;
}

/** The module of each domain folder, as the map's domain table gives it. */
export function mapDomainModules(markdown: string): Map<string, string> {
  const table =
    /<!-- domains:begin -->\n([\s\S]*?)<!-- domains:end -->/.exec(
      markdown.replace(/\r\n?/g, "\n"),
    )?.[1] ?? "";
  const modules = new Map<string, string>();
  for (const line of table.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const name = /^`([^`]+)`$/.exec(cells[1] ?? "")?.[1];
    if (name && cells[2]) modules.set(name, cells[2]);
  }
  return modules;
}

/**
 * Product files directly under packages/db/src that `listed` does not name,
 * and listed ones that are gone, as paths from the repository root.
 */
export async function unlistedDbRootFiles(
  repo: string,
  listed: readonly string[],
): Promise<string[]> {
  const src = join(repo, "packages", "db", "src");
  const present = (await productSourcesIn(src))
    .map((file) => slashed(relative(repo, file)))
    .filter((path) => !path.slice(`packages/db/src/`.length).includes("/"));
  return [
    ...present.filter((path) => !listed.includes(path)),
    ...listed
      .filter((path) => !present.includes(path))
      .map((path) => `${path} (listed, gone)`),
  ].sort();
}

/**
 * G1: what reads context fragments of any scope is reached only from the
 * context assembler. The fragment source and the channel summary store
 * (whose read takes any channel) are named, by any import form, namespace
 * access or type, only in the files that declare and implement them, the
 * assembler, a composition root (an app's main.ts) and test code. Their
 * implementation files are imported by path, resolved, only from each
 * other, the conversations entrance and the db package entry, so nothing
 * goes around index.ts either. Every workspace package is scanned.
 */
const fragmentReaderNames = new Set([
  "ContextFragmentSource",
  "createPostgresContextFragmentSource",
  "ChannelSummaryStore",
  "createPostgresChannelSummaryStore",
]);
const fragmentReaderFiles = [
  "packages/db/src/conversations/context-fragments",
  "packages/db/src/conversations/channel-summaries",
];
const fragmentReaderNamers = [
  /^packages\/platform\/src\/conversations\/context-assembler\.ts$/,
  /^packages\/platform\/src\/(?:ports\/context-fragment-source|conversations\/ports\/channel-summary-store)\.ts$/,
  /^packages\/db\/src\/conversations\/(?:context-fragments|channel-summaries)\.ts$/,
  /^apps\/[^/]+\/src\/(?:.*\/)?main\.ts$/,
  /\/src\/testing\//,
];
const fragmentReaderPathImporters = [
  /^packages\/db\/src\/conversations\/(?:context-fragments|channel-summaries|index)\.ts$/,
  /^packages\/db\/src\/index\.ts$/,
  /\/src\/testing\//,
];

/** The repo-relative file a specifier names, extension dropped; null for a bare package. */
function specifierTarget(
  repo: string,
  file: string,
  specifier: string,
): string | null {
  let path: string;
  if (specifier.startsWith(".")) {
    path = slashed(relative(repo, resolve(dirname(file), specifier)));
  } else {
    const deep = /^@werft-ai\/db\/(.+)$/.exec(posix.normalize(specifier));
    if (!deep) return null;
    path = `packages/db/${deep[1]}`;
  }
  return path.replace(/\.tsx?$/, "");
}

export async function contextFragmentReaders(repo: string): Promise<string[]> {
  const found: string[] = [];
  for (const directory of await workspacePackages(repo)) {
    const src = join(directory, "src");
    if (!existsSync(src)) continue;
    for (const file of await typescriptFiles(src, () => true)) {
      if (isTestFile(file)) continue;
      const path = slashed(relative(repo, file));
      const mayName = fragmentReaderNamers.some((allowed) =>
        allowed.test(path),
      );
      const mayImport = fragmentReaderPathImporters.some((allowed) =>
        allowed.test(path),
      );
      if (mayName && mayImport) continue;
      const text = await readFile(file, "utf8");
      if (
        ![
          ...fragmentReaderNames,
          "context-fragments",
          "channel-summaries",
        ].some((word) => text.includes(word))
      )
        continue;
      const source = parseText(file, text);
      const hits = new Set<string>();
      if (!mayName)
        walk(source, (node) => {
          if (
            (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
            fragmentReaderNames.has(node.text)
          )
            hits.add(node.text);
        });
      if (!mayImport)
        for (const { specifier } of moduleReferences(source)) {
          const target = specifierTarget(repo, file, specifier);
          if (target !== null && fragmentReaderFiles.includes(target))
            hits.add(specifier);
        }
      for (const hit of hits) found.push(`${path} -> ${hit}`);
    }
  }
  return found.sort();
}

/** A3: nothing under a ports/ directory imports from a tools/ directory. */
export async function portsImportingTools(repo: string): Promise<string[]> {
  const src = platformSrc(repo);
  const found: string[] = [];
  for (const file of await productSourcesIn(src)) {
    const from = slashed(relative(src, file));
    if (!from.split("/").slice(0, -1).includes("ports")) continue;
    for (const target of await relativeTargets(file, src))
      if (target.split("/").slice(0, -1).includes("tools"))
        found.push(`${from} -> ${target}`);
  }
  return found.sort();
}

/** Every name a binding introduces, destructuring included. */
function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
  );
}

/** The names a statement declares, types included. */
function declaredNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.flatMap((declaration) =>
      bindingNames(declaration.name),
    );
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement)
  )
    return statement.name ? [statement.name.text] : [];
  return [];
}

const isTypeDeclaration = (statement: ts.Statement) =>
  ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);

/**
 * A4: contracts is data, schemas and pure transforms. Counts per
 * "<file> <kind>": a class, an async function or await (I/O is a handler's
 * work), and an exported value named like a handler.
 */
export async function contractsBehaviour(repo: string): Promise<Counts> {
  const src = contractsSrc(repo);
  const found: string[] = [];
  for (const file of await productSourcesIn(src)) {
    const name = slashed(relative(src, file));
    const source = await parse(file);
    walk(source, (node) => {
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node))
        found.push(`${name} class`);
      if (
        ts.isAwaitExpression(node) ||
        (ts.canHaveModifiers(node) &&
          ts
            .getModifiers(node)
            ?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword))
      )
        found.push(`${name} async`);
    });
    const functions = functionNames(source);
    for (const { exported, local } of exportedBindings(source))
      if (
        functions.has(local) &&
        (handlerName.test(exported) || handlerName.test(local))
      )
        found.push(`${name} handler`);
  }
  return tally(found);
}

const APP_ERROR_FILE = "packages/runtime-core/src/app-error.ts";
const TX_ABORT_FILE = "packages/db/src/tx-abort.ts";

/**
 * E2: error classes that extend Error itself, per product file from the
 * repository root. A new one extends CodedError (or a family under it), so it
 * carries its code and is logged by its own name; AppError's own file is the
 * one place that extends Error, and TxAbort the one class besides: it is a
 * transaction control signal, not an error, so it has no category (the same
 * reason as AppError's file).
 */
export async function plainErrorClasses(repo: string): Promise<Counts> {
  const found = await classesExtending(repo, ["Error"]);
  return tally(
    found
      .filter(
        ({ name, path }) => !(path === TX_ABORT_FILE && name === "TxAbort"),
      )
      .map(({ path }) => path),
  );
}

/**
 * The error classes with a kind and no code: caught close to where they are
 * thrown, or raised to a code on their way out. A new class extends CodedError
 * instead, so this list only gets shorter.
 */
const UNCODED_ERROR_CLASSES = [
  "apps/control-host/src/api/github-link.ts GitHubOAuthRejectedError",
  "apps/control-host/src/api/github-link.ts GitHubOAuthUnavailableError",
  "apps/control-host/src/api/google-photo.ts PhotoRefusedError",
  "apps/control-host/src/job-database.ts DeletionsNotReplayedError",
  "apps/worker/src/remote-base.ts RemoteBaseRefused",
  "apps/worker/src/remote-base.ts RemoteBaseUnreachable",
  "apps/worker/src/workspace.ts GitOutputLimitError",
  "apps/worker/src/workspace.ts GitResourceLimitError",
  "packages/adapters/chat/slack/src/slack-api-error.ts SlackApiError",
  "packages/adapters/chat/slack/src/slack-oidc.ts SlackOidcRejectedError",
  "packages/adapters/chat/slack/src/slack-oidc.ts SlackOidcUnavailableError",
  "packages/db/src/pool.ts ConnectionLineStalledError",
  "packages/platform/src/achievements/decisions-client.ts DecisionsCallError",
  "packages/platform/src/action/ports/forge.ts ForgeCredentialError",
  "packages/platform/src/catalog/model-discovery.ts ModelDiscoveryError",
  "packages/platform/src/extensions/mcp/remote.ts WorkspaceMcpRemoteError",
  "packages/platform/src/github/ports/github-app-store.ts GitHubAppCheckError",
  "packages/platform/src/github/ports/github-gate.ts GitHubCallError",
  "packages/platform/src/github/ports/github-gate.ts GitHubPermissionError",
  "packages/platform/src/ports/outbound-http.ts OutboundRefusedError",
  "packages/runtime-core/src/worker-gateway-client.ts WorkerGatewayRequestError",
  "packages/storage/src/s3.ts BodyLimitError",
  "packages/storage/src/s3.ts BodyStallError",
  "packages/storage/src/s3.ts BodyTruncatedError",
];

export async function uncodedErrorClasses(repo: string): Promise<string[]> {
  const found = await classesExtending(repo, ["AppError", "OutsideError"]);
  return found.map(({ name, path }) => `${path} ${name ?? ""}`.trim()).sort();
}

/** What each error class says its failure is, wherever it is thrown. */
const CLASS_ERROR_CODES = {
  BackendApiError: "EXECUTION_BACKEND_FAILED",
  BackendTimeoutError: "EXECUTION_BACKEND_TIMEOUT",
  DockerPodError: "EXECUTION_UNSUPPORTED",
  ExecutionConflictError: "EXECUTION_CONFLICT",
  ExtensionBundleError: "EXTENSION_INVALID",
  GatewayModeUnsupportedError: "EXECUTION_UNSUPPORTED",
  HighestRuntimeUnavailableError: "RUNTIME_UNAVAILABLE",
  ImageReferenceError: "EXECUTION_UNSUPPORTED",
  ImageVolumeError: "EXECUTION_UNSUPPORTED",
  IsolationContractError: "ISOLATION_FAILED",
  KeyServiceError: "KEY_SERVICE_FAILED",
  MasterKeyError: "MASTER_KEY_REFUSED",
  NetworkIsolationError: "ISOLATION_FAILED",
  PluginTreeError: "EXTENSION_INVALID",
  QuotaProbeNameTakenError: "WORKSPACE_STORAGE_FAILED",
  ReleaseIdentityError: "RELEASE_UNIDENTIFIED",
  RoutineCardMovedError: "ROUTINE_TRANSITION_REFUSED",
  RoutineTransitionRefusedError: "ROUTINE_TRANSITION_REFUSED",
  RuntimeMismatch: "RUNTIME_UNAVAILABLE",
  SharedToolsError: "FORBIDDEN",
  SkillSetMismatchError: "EXTENSION_INVALID",
  UnidentifiedComponentError: "EXTENSION_INVALID",
  UnsupportedRuntime: "RUNTIME_UNAVAILABLE",
  WorkspaceClaimError: "WORKSPACE_STORAGE_FAILED",
  WorkspaceMigrationError: "WORKSPACE_STORAGE_FAILED",
  WorkspaceQuotaError: "WORKSPACE_STORAGE_FAILED",
  WorkspaceQuotaUnsupportedError: "EXECUTION_UNSUPPORTED",
};

/** The code each class under CodedError gives `super`; one that is handed its code is left out. */
export async function classErrorCodes(
  repo: string,
): Promise<Record<string, string>> {
  const codes: Record<string, string> = {};
  for (const { name, node } of await classesExtending(repo, ["CodedError"]))
    walk(node, (inner) => {
      if (
        ts.isCallExpression(inner) &&
        inner.expression.kind === ts.SyntaxKind.SuperKeyword
      ) {
        const [code] = inner.arguments;
        if (code && ts.isStringLiteral(code)) codes[name ?? ""] = code.text;
      }
    });
  return codes;
}

/** Every product class that extends one of `parents` by name, AppError's own file aside. */
async function classesExtending(
  repo: string,
  parents: readonly string[],
): Promise<{ name: string | undefined; node: ts.Node; path: string }[]> {
  const found: { name: string | undefined; node: ts.Node; path: string }[] = [];
  for (const directory of await workspacePackages(repo)) {
    if (basename(directory) === "testkit") continue;
    for (const file of await productSourcesIn(join(directory, "src"))) {
      const path = slashed(relative(repo, file));
      if (path === APP_ERROR_FILE || /(^|\/)testing\//.test(path)) continue;
      const source = await parse(file);
      walk(source, (node) => {
        if (
          (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
          node.heritageClauses?.some(
            (clause) =>
              clause.token === ts.SyntaxKind.ExtendsKeyword &&
              clause.types.some((type) =>
                parents.includes(type.expression.getText(source)),
              ),
          )
        )
          found.push({ name: node.name?.text, node, path });
      });
    }
  }
  return found;
}

const STATUS_CARRIERS = new Set(["ApiHttpError", "WorkerGatewayError"]);

/** A number, or a conditional whose two branches are each one (nested too). */
const isNumberedStatus = (expression: ts.Expression): boolean =>
  ts.isNumericLiteral(expression) ||
  (ts.isConditionalExpression(expression) &&
    isNumberedStatus(expression.whenTrue) &&
    isNumberedStatus(expression.whenFalse));

/**
 * E3: HTTP answers built with a status written as a number, per product file
 * from the repository root. A service error carries only its code, and the
 * API's error hook reads the status from the code table.
 *
 * Not counted: a number in parentheses, a unary `+`, a class alias, a
 * subclass calling `super(<number>)`, and an `as` form (none is in product
 * code today).
 */
export async function numberedStatuses(repo: string): Promise<Counts> {
  const found: string[] = [];
  for (const directory of await workspacePackages(repo)) {
    if (basename(directory) === "testkit") continue;
    for (const file of await productSourcesIn(join(directory, "src"))) {
      const path = slashed(relative(repo, file));
      if (/(^|\/)testing\//.test(path)) continue;
      const source = await parse(file);
      walk(source, (node) => {
        if (
          ts.isNewExpression(node) &&
          ts.isIdentifier(node.expression) &&
          STATUS_CARRIERS.has(node.expression.text) &&
          node.arguments?.[0] !== undefined &&
          isNumberedStatus(node.arguments[0])
        )
          found.push(path);
      });
    }
  }
  return tally(found);
}

const MESSAGE_SEARCHES = new Set([
  "endsWith",
  "includes",
  "indexOf",
  "match",
  "matchAll",
  "search",
  "startsWith",
]);
const ERROR_NAMES = /^(e|\w*(err|error|cause|failure|failed))$/i;

/**
 * E5: branches on the words of an error's message, per product file from the
 * repository root: `error.message.includes(…)` and its kin, and a pattern's
 * `.test(error.message)` or `.exec(error.message)`. What went wrong belongs
 * in a field the error carries.
 */
export async function errorMessageSearches(repo: string): Promise<Counts> {
  const found: string[] = [];
  const isErrorMessage = (node: ts.Node) =>
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "message" &&
    ts.isIdentifier(node.expression) &&
    ERROR_NAMES.test(node.expression.text);
  for (const directory of await workspacePackages(repo)) {
    if (basename(directory) === "testkit") continue;
    for (const file of await productSourcesIn(join(directory, "src"))) {
      const path = slashed(relative(repo, file));
      if (/(^|\/)testing\//.test(path)) continue;
      const source = await parse(file);
      walk(source, (node) => {
        if (
          !ts.isCallExpression(node) ||
          !ts.isPropertyAccessExpression(node.expression)
        )
          return;
        const method = node.expression.name.text;
        if (
          (MESSAGE_SEARCHES.has(method) &&
            isErrorMessage(node.expression.expression)) ||
          ((method === "test" || method === "exec") &&
            node.arguments.some(isErrorMessage))
        )
          found.push(path);
      });
    }
  }
  return tally(found);
}

/**
 * E4: a catch that throws a new Error without `{ cause }`, per product file
 * from the repository root. The baseline is the catches whose cause would
 * carry a value they keep out on purpose (a URL that may hold a credential, a
 * secrets file).
 */
export async function rethrowsWithoutCause(repo: string): Promise<Counts> {
  const found: string[] = [];
  const inCatch = (node: ts.Node) => {
    for (let at = node.parent; at; at = at.parent) {
      if (ts.isCatchClause(at)) return true;
      if (ts.isFunctionLike(at)) return false;
    }
    return false;
  };
  for (const directory of await workspacePackages(repo)) {
    if (basename(directory) === "testkit") continue;
    for (const file of await productSourcesIn(join(directory, "src"))) {
      const path = slashed(relative(repo, file));
      if (/(^|\/)testing\//.test(path)) continue;
      const source = await parse(file);
      walk(source, (node) => {
        if (
          !ts.isNewExpression(node) ||
          !ts.isThrowStatement(node.parent) ||
          node.expression.getText(source) !== "Error" ||
          !inCatch(node)
        )
          return;
        const options = node.arguments?.[1];
        const passed =
          options !== undefined &&
          (!ts.isObjectLiteralExpression(options) ||
            options.properties.some(
              (property) => property.name?.getText(source) === "cause",
            ));
        if (!passed) found.push(path);
      });
    }
  }
  return tally(found);
}

const TOOL_HANDLERS_FILE =
  "packages/platform/src/action/tools/github-handlers.ts";

/**
 * A5: the handler table is typed `ToolHandlers`, so the compiler holds one
 * line per tool the contracts define (a missing, extra or repeated line fails
 * typecheck); and no per-tool branch lives outside the table (a tool's name
 * as a string in the server or the shared dispatch).
 */
export async function toolHandlerGaps(
  repo: string,
  tools: readonly string[],
): Promise<string[]> {
  const found: string[] = [];
  let typed = false;
  walk(await parse(join(repo, TOOL_HANDLERS_FILE)), (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "GITHUB_TOOL_HANDLERS"
    )
      typed =
        node.type !== undefined &&
        ts.isTypeReferenceNode(node.type) &&
        node.type.typeName.getText() === "ToolHandlers";
  });
  if (!typed) found.push("GITHUB_TOOL_HANDLERS is not typed ToolHandlers");
  const outside = [
    ...(
      await productSourcesIn(join(repo, "packages/platform/src/action/tools"))
    ).map((file) => slashed(relative(repo, file))),
    "packages/platform/src/action/github/github-mcp-server.ts",
  ].filter((file) => file !== TOOL_HANDLERS_FILE);
  for (const file of outside) {
    walk(await parse(join(repo, file)), (node) => {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        tools.includes(node.text)
      )
        found.push(`${file} branches on the tool ${node.text}`);
    });
  }
  return found.sort();
}

/**
 * A6: access-control is the bottom platform domain. Its product sources import
 * another domain only through that domain's ports/: not its internals and not
 * its index.ts. The package root is closed too, since it re-exports every
 * domain: a file directly under src, or the package's own name. The shared
 * ports/ and testing/ stay open, as in A2.
 */
export async function accessControlOutwardImports(
  repo: string,
): Promise<string[]> {
  const src = platformSrc(repo);
  const found: string[] = [];
  for (const file of await productSourcesIn(join(src, "access-control"))) {
    const from = slashed(relative(src, file));
    for (const specifier of importedModules(await parse(file)))
      if (packageOf(specifier) === "@werft-ai/platform")
        found.push(`${from} -> ${specifier}`);
    for (const target of await relativeTargets(file, src)) {
      const to = target.split("/");
      const other = to[0] ?? "";
      if (
        other.startsWith("..") ||
        other === "access-control" ||
        sharedPlatformDirs.has(other)
      )
        continue;
      if (to[1] !== "ports") found.push(`${from} -> ${target}`);
    }
  }
  return [...new Set(found)].sort();
}

const handlerName = /^handle[A-Z]|Handler$/;

/** An arrow or function expression, parentheses and `as`/`satisfies` wrappers looked through. */
function isFunctionValue(expression: ts.Expression): boolean {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  )
    return isFunctionValue(expression.expression);
  return ts.isArrowFunction(expression) || ts.isFunctionExpression(expression);
}

/** Top-level functions: declarations and consts bound to an arrow or function expression. */
function functionNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name)
      names.add(statement.name.text);
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.initializer &&
          isFunctionValue(declaration.initializer)
        )
          names.add(declaration.name.text);
  }
  return names;
}

/** What a module exports under which name, `export { a as b }` included; re-exports have no local. */
function exportedBindings(
  source: ts.SourceFile,
): Array<{ exported: string; local: string }> {
  const bindings: Array<{ exported: string; local: string }> = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (
        !statement.isTypeOnly &&
        !statement.moduleSpecifier &&
        clause &&
        ts.isNamedExports(clause)
      )
        for (const element of clause.elements)
          if (!element.isTypeOnly)
            bindings.push({
              exported: element.name.text,
              local: (element.propertyName ?? element.name).text,
            });
    } else if (isExported(statement))
      for (const name of declaredNames(statement))
        bindings.push({ exported: name, local: name });
  }
  return bindings;
}

/** The forge and chat adapters, as opposed to the execution and runtime ones. */
function isChannelAdapter(repo: string, directory: string): boolean {
  const kind = slashed(
    relative(join(repo, "packages", "adapters"), directory),
  ).split("/")[0];
  return kind === "forge" || kind === "chat";
}

// The workspace packages a forge or chat adapter may use. testkit is the one
// shared test dependency every package may declare as a devDependency.
// system holds OS helpers with no domain meaning: the push's bounded git runs
// through it.
const channelAdapterAllowed = new Set([
  "@werft-ai/platform",
  "@werft-ai/contracts",
  "@werft-ai/observability",
  "@werft-ai/storage",
  "@werft-ai/system",
  "@werft-ai/testkit",
]);

/**
 * R2: a forge or chat adapter takes platform, contracts, observability,
 * storage, system and its own SDK only: any other workspace package (another adapter,
 * db, runtime-core, an app) is a violation, in package.json or in an import.
 */
export async function adapterBoundaryViolations(
  repo: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const adapter of await adapterPackages(repo)) {
    if (!isChannelAdapter(repo, adapter.dir)) continue;
    const outside = (name: string) =>
      name.startsWith("@werft-ai/") &&
      name !== adapter.name &&
      !channelAdapterAllowed.has(name);
    const where = slashed(relative(repo, adapter.dir));
    const pkg = await manifest(adapter.dir);
    for (const declared of [
      ...declaredDependencies(pkg),
      ...Object.keys(pkg.devDependencies ?? {}),
    ])
      if (outside(declared)) found.push(`${where}/package.json -> ${declared}`);
    for (const file of await scriptsIn(join(adapter.dir, "src")))
      for (const specifier of importedModules(await parse(file)))
        if (outside(packageOf(specifier)))
          found.push(
            `${where}/${slashed(relative(adapter.dir, file))} -> ${specifier}`,
          );
  }
  return found.sort();
}

const wiringPackages = ["@werft-ai/forge-github", "@werft-ai/chat-slack"];
const wiringDirectory = "apps/control-host/src/wiring/";

/**
 * R3: product code in apps imports a concrete forge or chat adapter only from
 * the control host's wiring/. Tests, test-support and the adapters' own
 * /testing exports are outside the rule.
 */
export async function adapterImportsOutsideWiring(
  repo: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const app of await appPackages(repo))
    for (const file of await productSourcesIn(join(app.dir, "src"))) {
      const name = slashed(relative(repo, file));
      if (name.startsWith(wiringDirectory)) continue;
      for (const specifier of importedModules(await parse(file))) {
        const pkg = packageOf(specifier);
        const rest = specifier.slice(pkg.length);
        if (
          wiringPackages.includes(pkg) &&
          rest !== "/testing" &&
          !rest.startsWith("/testing/")
        )
          found.push(`${name} -> ${specifier}`);
      }
    }
  return found.sort();
}

/** R4: platform surface/ and action/ never import each other. */
export async function surfaceActionImports(repo: string): Promise<string[]> {
  const src = platformSrc(repo);
  const found: string[] = [];
  for (const file of await productSourcesIn(src)) {
    const from = slashed(relative(src, file));
    const here = from.split("/")[0];
    if (here !== "surface" && here !== "action") continue;
    const other = here === "surface" ? "action" : "surface";
    for (const target of await relativeTargets(file, src))
      if (target.split("/")[0] === other) found.push(`${from} -> ${target}`);
  }
  return found.sort();
}

// The write sides of the pending and push stores: only decision/ may hold them.
const decisionStores = new Set(["PendingRequestStore", "PushRequestStore"]);

/**
 * R5 part 1: channel code (the forge and chat adapters, control-host's
 * routes/surface) never names the write stores. Every identifier is looked at,
 * so an aliased import, a namespace access and an import() type all count.
 */
export async function channelStoreUses(repo: string): Promise<string[]> {
  const found: string[] = [];
  const directories = [
    join(repo, "apps", "control-host", "src", "api", "routes", "surface"),
    ...(await adapterPackages(repo))
      .filter(({ dir }) => isChannelAdapter(repo, dir))
      .map(({ dir }) => join(dir, "src")),
  ];
  for (const directory of directories)
    for (const file of await productSourcesIn(directory))
      walk(await parse(file), (node) => {
        if (ts.isIdentifier(node) && decisionStores.has(node.text))
          found.push(`${slashed(relative(repo, file))} -> ${node.text}`);
      });
  return found.sort();
}

/**
 * R5 part 2: decision/index.ts, once it exists, exports the two entrance
 * types and nothing else, so channels have exactly two things to call.
 */
export async function decisionEntranceProblems(
  repo: string,
): Promise<string[]> {
  const file = join(platformSrc(repo), "decision", "index.ts");
  if (!existsSync(file)) return [];
  const types: string[] = [];
  const values: string[] = [];
  const source = await parse(file);
  // An entrance type could carry a write store out to the channel without
  // naming it: `typeof import("..").createX` or `Parameters<typeof createX>`
  // resolve to the store by inference. So the file is a closed grammar: it
  // names no store, imports and re-exports only from the contracts package,
  // and has no `import()` type, `typeof` query, `import =` alias, ambient
  // declaration or `/// <reference>`. What the AST cannot see is a type that
  // a contracts augmentation adds elsewhere in the repo.
  const stores: string[] = [];
  const reaches: string[] = [];
  walk(source, (node) => {
    if (ts.isIdentifier(node) && decisionStores.has(node.text))
      stores.push(node.text);
    if (ts.isImportTypeNode(node)) reaches.push("an import() type");
    if (ts.isTypeQueryNode(node)) reaches.push("a typeof query");
    if (ts.isImportEqualsDeclaration(node)) reaches.push("an import = alias");
    if (ts.isModuleDeclaration(node))
      reaches.push("an ambient module or global declaration");
    // A named re-export hands out another module's type under a new name,
    // a string-literal name included; only the contracts package may be one.
    if (
      ts.isExportDeclaration(node) &&
      node.exportClause &&
      node.moduleSpecifier &&
      !(
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === "@werft-ai/contracts"
      )
    )
      reaches.push(`a re-export from ${node.moduleSpecifier.getText(source)}`);
    if (
      ts.isImportDeclaration(node) &&
      !(
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === "@werft-ai/contracts"
      )
    )
      reaches.push(`an import of ${node.moduleSpecifier.getText(source)}`);
  });
  // `/// <reference>` pulls in a file whose ambient types the AST above
  // never sees.
  if (
    source.referencedFiles.length +
      source.typeReferenceDirectives.length +
      source.libReferenceDirectives.length >
    0
  )
    reaches.push("a /// <reference> directive");
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (!clause) values.push("*");
      else if (ts.isNamedExports(clause))
        for (const element of clause.elements)
          (statement.isTypeOnly || element.isTypeOnly ? types : values).push(
            element.name.text,
          );
      else values.push(clause.name.text);
    } else if (ts.isExportAssignment(statement)) values.push("default");
    else if (isExported(statement)) {
      const names = declaredNames(statement);
      // An anonymous `export default function () {}` declares no name.
      if (names.length === 0) values.push("default");
      (isTypeDeclaration(statement) ? types : values).push(...names);
    }
  }
  return [
    ...values.map(
      (name) => `decision/index.ts exports ${name}, which is not a type`,
    ),
    ...stores.map(
      (name) =>
        `decision/index.ts names ${name}, a write store a channel must not reach`,
    ),
    ...reaches.map(
      (how) =>
        `decision/index.ts reaches outside the contracts package through ${how}, which can carry a write store by inference`,
    ),
    ...(types.length === 1
      ? []
      : [`decision/index.ts exports ${types.length} types, expected 1`]),
  ];
}

// What a pure view-model function must not read or take in.
const impureGlobals = new Set(["Date", "fetch", "process", "Intl"]);
const phraseFileSegment = /^(?:i18n|locales?|messages?)(?:\.[a-z]+)?$/;

/** An identifier that is a name (`a.fetch`, `{ fetch: 1 }`), not a reference. */
function isNamePosition(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    ((ts.isPropertySignature(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isMethodDeclaration(parent)) &&
      parent.name === node)
  );
}

/** References to the named globals, `typeof fetch` and `globalThis.fetch` included. */
function globalReferences(
  source: ts.SourceFile,
  names: ReadonlySet<string>,
): string[] {
  const found: string[] = [];
  walk(source, (node) => {
    if (!ts.isIdentifier(node) || !names.has(node.text)) return;
    const parent = node.parent;
    const viaGlobalThis =
      ts.isPropertyAccessExpression(parent) &&
      parent.name === node &&
      ts.isIdentifier(parent.expression) &&
      parent.expression.text === "globalThis";
    if (viaGlobalThis || !isNamePosition(node)) found.push(node.text);
  });
  // globalThis["fetch"] has no identifier to find.
  walk(source, (node) => {
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "globalThis" &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      names.has(node.argumentExpression.text)
    )
      found.push(node.argumentExpression.text);
  });
  return found;
}

/**
 * R6: view-model files are pure. No zod, node: or phrase-file import, and no
 * Date, fetch, process or Intl. Whether a returned string is translated text
 * is not decidable here; view-model tests and review cover that.
 */
export async function impurities(
  repo: string,
  files: readonly string[],
): Promise<string[]> {
  const found: string[] = [];
  for (const file of files) {
    const name = slashed(relative(repo, file));
    const source = await parse(file);
    for (const specifier of importedModules(source))
      if (
        packageOf(specifier) === "zod" ||
        specifier.startsWith("node:") ||
        specifier.split("/").some((part) => phraseFileSegment.test(part))
      )
        found.push(`${name} -> import ${specifier}`);
    for (const global of globalReferences(source, impureGlobals))
      found.push(`${name} -> ${global}`);
  }
  return found.sort();
}

/**
 * The view-model files R6 reads: contracts surface/, and the one in shared/
 * that every surface and the session API word a waiting request with.
 * surface/slack/ is not read: it holds the zod contracts of what crosses to
 * Slack. A view-model sits directly under surface/ or in a subfolder other
 * than slack/.
 */
export async function surfaceViewModelFiles(repo: string): Promise<string[]> {
  const surface = join(contractsSrc(repo), "surface");
  return [
    ...(await productSourcesIn(surface)).filter(
      (file) => !slashed(relative(surface, file)).startsWith("slack/"),
    ),
    join(contractsSrc(repo), "shared", "present-action.ts"),
  ];
}

export async function surfaceImpurities(repo: string): Promise<string[]> {
  return impurities(repo, await surfaceViewModelFiles(repo));
}

/** A `present-*` file under surface/slack/ would be a view-model R6 never reads. */
export async function slackViewModels(repo: string): Promise<string[]> {
  const slack = join(contractsSrc(repo), "surface", "slack");
  return (await productSourcesIn(slack))
    .map((file) => slashed(relative(repo, file)))
    .filter((path) => /(^|\/)present-[^/]*$/.test(path));
}

/** R7: platform reaches outside services through a port, never `fetch`. Counts per file. */
export async function directFetch(repo: string): Promise<Counts> {
  const src = platformSrc(repo);
  const counts: Counts = {};
  for (const file of await productSourcesIn(src)) {
    const n = globalReferences(await parse(file), new Set(["fetch"])).length;
    if (n > 0) counts[slashed(relative(src, file))] = n;
  }
  return counts;
}

/** R8: platform files whose path has a "slack" segment. */
export async function slackFiles(repo: string): Promise<string[]> {
  const src = platformSrc(repo);
  return (await productSourcesIn(src))
    .map((file) => slashed(relative(src, file)))
    .filter((path) => path.split("/").some((part) => /slack/i.test(part)));
}

/** Every name a module exports: declarations, `export { a as b }` and `export * as ns`. */
function exportedNames(source: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause))
        for (const element of clause.elements) names.push(element.name.text);
      else if (clause) names.push(clause.name.text);
    } else if (isExported(statement)) names.push(...declaredNames(statement));
  }
  return names;
}

/** R8: exported names containing "slack", counted per platform file. */
export async function slackExports(repo: string): Promise<Counts> {
  const src = platformSrc(repo);
  const counts: Counts = {};
  for (const file of await productSourcesIn(src)) {
    const n = exportedNames(await parse(file)).filter((name) =>
      /slack/i.test(name),
    ).length;
    if (n > 0) counts[slashed(relative(src, file))] = n;
  }
  return counts;
}

/**
 * E6: classes with no member at all that extend a name ending in "Error",
 * counted per product file of every workspace package, written from `repo`.
 * Such a class only names a failure: a signal that leaves a transaction is a
 * TxSignal (packages/db/src/tx-abort.ts), anything else a code or a value.
 */
export async function emptyErrorClasses(repo: string): Promise<Counts> {
  const counts: Counts = {};
  for (const directory of await workspacePackages(repo))
    for (const file of await productSourcesIn(join(directory, "src"))) {
      let n = 0;
      walk(await parse(file), (node) => {
        if (!ts.isClassLike(node) || node.members.length > 0) return;
        const base = node.heritageClauses?.find(
          (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
        )?.types[0]?.expression;
        if (base && /Error$/.test(base.getText())) n++;
      });
      if (n > 0) counts[slashed(relative(repo, file))] = n;
    }
  return counts;
}

/** Type parameter names of the declarations around `node`; they hide a same-named alias. */
function typeParameterNames(node: ts.Node): Set<string> {
  const names = new Set<string>();
  for (let up: ts.Node | undefined = node; up; up = up.parent)
    if (
      (ts.isInterfaceDeclaration(up) ||
        ts.isTypeAliasDeclaration(up) ||
        ts.isMethodSignature(up) ||
        ts.isFunctionTypeNode(up)) &&
      up.typeParameters
    )
      for (const parameter of up.typeParameters) names.add(parameter.name.text);
  return names;
}

/**
 * A function type, written inline or through a type alias declared in the
 * same file. A type parameter hides a same-named alias; inside a followed
 * alias it stands for the type argument written at the use, which is judged
 * where that use is. `args` carries those arguments, `shadowed` the names with
 * no argument.
 */
function isFunctionType(
  type: ts.TypeNode,
  aliases: ReadonlyMap<string, ts.TypeAliasDeclaration>,
  shadowed: ReadonlySet<string> = new Set(),
  followed: ReadonlySet<string> = new Set(),
  args: ReadonlyMap<string, () => boolean> = new Map(),
): boolean {
  const again = (inner: ts.TypeNode) =>
    isFunctionType(inner, aliases, shadowed, followed, args);
  if (ts.isFunctionTypeNode(type)) return true;
  if (ts.isParenthesizedTypeNode(type)) return again(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.some(again);
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    const name = type.typeName.text;
    const bound = args.get(name);
    if (bound) return bound();
    const target = aliases.get(name);
    if (!target || shadowed.has(name) || followed.has(name)) return false;
    const parameters = target.typeParameters ?? [];
    const next = new Map<string, () => boolean>();
    parameters.forEach((parameter, index) => {
      const argument = type.typeArguments?.[index];
      if (argument) next.set(parameter.name.text, () => again(argument));
    });
    return isFunctionType(
      target.type,
      aliases,
      new Set(parameters.map((parameter) => parameter.name.text)),
      new Set([...followed, name]),
      next,
    );
  }
  return false;
}

/** R9: capability ports (platform action/ports, surface/ports) have no `method?:`. */
export async function optionalCapabilityMethods(
  repo: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const domain of ["action", "surface"])
    for (const file of await productSourcesIn(
      join(platformSrc(repo), domain, "ports"),
    )) {
      const source = await parse(file);
      const aliases = new Map<string, ts.TypeAliasDeclaration>();
      for (const statement of source.statements)
        if (ts.isTypeAliasDeclaration(statement))
          aliases.set(statement.name.text, statement);
      walk(source, (node) => {
        if (
          (ts.isMethodSignature(node) && node.questionToken) ||
          (ts.isPropertySignature(node) &&
            node.questionToken &&
            node.type &&
            isFunctionType(node.type, aliases, typeParameterNames(node)))
        )
          found.push(
            `${slashed(relative(repo, file))} -> ${node.name.getText(source)}`,
          );
      });
    }
  return found.sort();
}

const apiErrorCodes = new Set<string>(API_ERROR_CODE_VALUES);

/**
 * E7: the web console writes no `error.<API code>` message by hand. The
 * guidance table in packages/react is the one wording of an API code; a
 * screen that needs other words keeps them under a key of its own.
 */
export async function handWrittenApiErrorKeys(repo: string): Promise<string[]> {
  const found: string[] = [];
  for (const file of await productSourcesIn(join(repo, "apps", "web", "src"))) {
    const source = await parse(file);
    walk(source, (node) => {
      if (!ts.isPropertyAssignment(node)) return;
      const key = propertyKey(node.name);
      if (key?.startsWith("error.") && apiErrorCodes.has(key.slice(6)))
        found.push(`${slashed(relative(repo, file))} -> ${key}`);
    });
  }
  return found.sort();
}

/**
 * Which session a thread's message goes to is Wache's: platform
 * conversations/thread-sessions.ts reserves the thread's link, makes the
 * session under it and adds turns. A chat adapter calls that router; it makes
 * no session, adds no turn and writes no thread link itself, by a call, a
 * quoted key or a destructured method.
 */
const threadRoutingMethods = new Set([
  "createSession",
  "appendMessage",
  "reserve",
  "attachSession",
  "openedSession",
  "reopen",
]);

export async function chatAdapterThreadRouting(
  repo: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const file of await productSourcesIn(
    join(repo, "packages", "adapters", "chat"),
  )) {
    const source = await parse(file);
    walk(source, (node) => {
      let name: string | undefined;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee)) name = callee.name.text;
        else if (
          ts.isElementAccessExpression(callee) &&
          ts.isStringLiteralLike(callee.argumentExpression)
        )
          name = callee.argumentExpression.text;
      } else if (ts.isBindingElement(node)) {
        const key = node.propertyName ?? node.name;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key))
          name = key.text;
      }
      if (name === undefined || !threadRoutingMethods.has(name)) return;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${slashed(relative(repo, file))}:${line + 1} -> ${name}`);
    });
  }
  return found.sort();
}

const allowedSlackFields = new Set([
  // conversation_turns.slack_subject stores this key as the field names it.
  "slackUserId",
  // A web input's Slack copy: the field means Slack, as its contracts enum does.
  "slackMirror",
  // The channel door's question about a Slack account, asked of Slack.
  "slackMembership",
  // The caller principal's field, filled from a turn's subject: not a
  // conversation type's own.
  "slackUserKind",
]);

/**
 * A member's name as written: bare, quoted, or a computed string or template
 * without substitutions. A key built at run time, or one a mapped type makes
 * from a union, has no name here and is not read.
 */
function memberName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (
    ts.isComputedPropertyName(name) &&
    ts.isStringLiteralLike(name.expression)
  )
    return name.expression.text;
  return undefined;
}

export async function conversationPortSlackFields(
  repo: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const file of await productSourcesIn(
    join(repo, "packages", "platform", "src", "conversations"),
  )) {
    const source = await parse(file);
    walk(source, (node) => {
      if (
        !ts.isPropertySignature(node) &&
        !ts.isPropertyDeclaration(node) &&
        !ts.isMethodSignature(node) &&
        !ts.isMethodDeclaration(node) &&
        !ts.isPropertyAssignment(node) &&
        !ts.isShorthandPropertyAssignment(node)
      )
        return;
      const name = memberName(node.name);
      if (name === undefined) return;
      if (!/^slack(?![a-z])/.test(name) || allowedSlackFields.has(name)) return;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${slashed(relative(repo, file))}:${line + 1} -> ${name}`);
    });
  }
  return found.sort();
}

/**
 * The schemas of a pending request's stored payload: Kiel reads them, and a
 * surface takes the prompt Kiel projects from them.
 */
const pendingRequestSchemas = new Set([
  "pendingQuestionSchema",
  "permissionClassifierSchema",
  "rememberRuleSchema",
]);

export async function surfacePendingRequestSchemaImports(
  repo: string,
): Promise<string[]> {
  const found: string[] = [];
  for (const file of await productSourcesIn(
    join(repo, "packages", "db", "src", "surface"),
  )) {
    const source = await parse(file);
    walk(source, (node) => {
      if (!ts.isImportSpecifier(node)) return;
      const name = (node.propertyName ?? node.name).text;
      if (!pendingRequestSchemas.has(name)) return;
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${slashed(relative(repo, file))}:${line + 1} -> ${name}`);
    });
  }
  return found.sort();
}

/**
 * R21: the three wide surface stores are named only where they are defined,
 * implemented, wired or faked. Every other user names the narrow port it
 * needs (`SurfaceOutboxWriter`, `SurfaceBindingLookup`, …).
 */
const wideSurfaceStores = [
  "SurfaceAppStore",
  "SurfaceBindingStore",
  "SurfaceOutboxStore",
];
const wideSurfaceStoreHomes = new Set([
  "packages/platform/src/ports/surface-outbox-store.ts",
  "packages/platform/src/surface/ports/surface-app-store.ts",
  "packages/platform/src/surface/ports/surface-binding-store.ts",
  "packages/db/src/surface/slack-outbox.ts",
  "packages/db/src/surface/slack-apps.ts",
  "packages/db/src/surface/surface-bindings.ts",
]);

export async function wideSurfaceStoreUses(repo: string): Promise<string[]> {
  const found: string[] = [];
  for (const top of ["apps", "packages"]) {
    for (const file of await productSourcesIn(join(repo, top))) {
      const path = slashed(relative(repo, file));
      if (
        wideSurfaceStoreHomes.has(path) ||
        path.includes("/testing/") ||
        path.startsWith("apps/control-host/src/wiring/")
      )
        continue;
      const text = await readFile(file, "utf8");
      if (!wideSurfaceStores.some((name) => text.includes(name))) continue;
      const source = parseText(file, text);
      walk(source, (node) => {
        if (!ts.isIdentifier(node) || !wideSurfaceStores.includes(node.text))
          return;
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${path}:${line + 1} -> ${node.text}`);
      });
    }
  }
  return found.sort();
}

/**
 * R23: which kinds go together (the port a row goes through, whether it ends
 * with the AI line) is the platform's kind table, which the sender, the
 * renderer and the delivery contracts read. Outbox kinds written out as a
 * list elsewhere (an array, a union of literals, a switch's cases) are a
 * second table that a new kind can miss. A list is read when it names two
 * kinds or more and one of them is a kind's own name (one with an
 * underscore: `reply` or `notice` alone may be anything). Not read:
 * `row.kind === "a" || row.kind === "b"` chains, and kinds in SQL text.
 */
const outboxKindTableHome =
  "packages/platform/src/ports/surface-outbox-store.ts";
const outboxKindListsAllowed = new Set([
  // contracts sits under platform and cannot read its table.
  "packages/contracts/src/surface/slack/slack-outbox-channel.ts",
]);

export async function outboxKindLists(repo: string): Promise<string[]> {
  const kinds = new Set<string>();
  walk(await parse(join(repo, outboxKindTableHome)), (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "SURFACE_OUTBOX_KIND_VALUES" &&
      node.initializer
    ) {
      walk(node.initializer, (inner) => {
        if (ts.isStringLiteralLike(inner)) kinds.add(inner.text);
      });
    }
  });
  const ownNames = [...kinds].filter((kind) => kind.includes("_"));
  const found: string[] = [];
  for (const top of ["apps", "packages"]) {
    for (const file of await productSourcesIn(join(repo, top))) {
      const path = slashed(relative(repo, file));
      if (path === outboxKindTableHome || outboxKindListsAllowed.has(path))
        continue;
      const text = await readFile(file, "utf8");
      if (!ownNames.some((kind) => text.includes(kind))) continue;
      const source = parseText(file, text);
      walk(source, (node) => {
        const listed: ts.Node[] = ts.isArrayLiteralExpression(node)
          ? [...node.elements]
          : ts.isUnionTypeNode(node)
            ? node.types.map((type) =>
                ts.isLiteralTypeNode(type) ? type.literal : type,
              )
            : ts.isCaseBlock(node)
              ? node.clauses.flatMap((clause) =>
                  ts.isCaseClause(clause) ? [clause.expression] : [],
                )
              : [];
        const names = new Set(
          listed
            .filter(ts.isStringLiteralLike)
            .map((literal) => literal.text)
            .filter((name) => kinds.has(name)),
        );
        if (names.size < 2 || ![...names].some((name) => name.includes("_")))
          return;
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${path}:${line + 1} -> ${[...names].join(" ")}`);
      });
    }
  }
  return found.sort();
}

/** Listed paths that are gone: a move or delete the list forbids. */
export function missingFiles(
  repo: string,
  listed: readonly string[],
): string[] {
  return listed.filter((path) => !existsSync(join(repo, path)));
}

/**
 * Source files that a package's `exports` subpaths name but `listed` lacks.
 * A new subpath export makes a new path-fixed file, so it joins the list in
 * the PR that adds it.
 */
export async function unlistedExportTargets(
  repo: string,
  packageDirectories: readonly string[],
  listed: readonly string[],
): Promise<string[]> {
  const known = new Set(listed);
  const missing = new Set<string>();
  for (const directory of packageDirectories) {
    const { exports } = JSON.parse(
      await readFile(join(directory, "package.json"), "utf8"),
    ) as { exports?: unknown };
    if (!exports || typeof exports !== "object") continue;
    for (const [subpath, target] of Object.entries(exports)) {
      if (subpath === ".") continue;
      for (const path of leaves(target)) {
        if (!/\.tsx?$/.test(path)) continue;
        const file = slashed(relative(repo, resolve(directory, path)));
        if (!known.has(file)) missing.add(file);
      }
    }
  }
  return [...missing].sort();
}

/** Writes `files` (path -> text) under a temporary root and runs `check` on it. */
async function inFixture<T>(
  files: Record<string, string>,
  check: (repo: string) => Promise<T>,
): Promise<T> {
  const repo = await mkdtemp(join(tmpdir(), "arch-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(repo, path)), { recursive: true });
      await writeFile(join(repo, path), text);
    }
    return await check(repo);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

const manifestOf = (name: string) => JSON.stringify({ name });

/** The one file masking rules may be written in. */
const maskingRuleFiles = new Set(["packages/system/src/redaction.ts"]);
// A regular expression that names a credential shape is a masking rule.
const credentialShape =
  /gh\[pousr\]|github_pat|xox|xapp|AKIA|PRIVATE KEY|eyJ|(?:\\b|[^A-Za-z])sk-|\[a-z\]\{2,4\}_/;
const otherMarker = /<redacted>|\[redacted\]/;

/**
 * Masking written outside the one file, in the product code of every
 * package but testkit: a regular expression that names a credential shape,
 * or a placeholder other than [REDACTED].
 */
export async function maskingRuleViolations(repo: string): Promise<string[]> {
  const found: string[] = [];
  for (const directory of await workspacePackages(repo)) {
    if (basename(directory) === "testkit") continue;
    for (const file of await productSourcesIn(join(directory, "src"))) {
      const path = slashed(relative(repo, file));
      if (maskingRuleFiles.has(path)) continue;
      const source = await parse(file);
      walk(source, (node) => {
        const at = `${path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        if (
          node.kind === ts.SyntaxKind.RegularExpressionLiteral &&
          credentialShape.test(node.getText())
        )
          found.push(`${at} masking rule`);
        else if (ts.isStringLiteralLike(node) && otherMarker.test(node.text))
          found.push(`${at} placeholder`);
      });
    }
  }
  return found.sort();
}

/** The names `file` imports from `specifier`. */
async function namesImported(
  file: string,
  specifier: string,
): Promise<string[]> {
  const names: string[] = [];
  for (const statement of (await parse(file)).statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== specifier
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements)
        names.push((element.propertyName ?? element.name).text);
  }
  return names;
}

/** Lines of a file, the way `wc -l` counts them. */
function lineCount(text: string): number {
  return text.split("\n").length - 1;
}

const lineLimit = 1500;

/**
 * What is wrong with the line counts of the product files: a file past its
 * cap (the limit for a file not listed), an entry for a file at 1,500 lines
 * or fewer, and a cap for a file that is gone. A file under its cap passes:
 * baseline-ratchet.ts holds it to the line count of the main it merges onto,
 * so a pull request that shrinks a file need not touch the baseline.
 */
export function lineCapFailures(
  lines: Readonly<Record<string, number>>,
  caps: Readonly<Record<string, number>>,
): string[] {
  const failures: string[] = [];
  for (const [file, count] of Object.entries(lines)) {
    const cap = caps[file];
    if (cap === undefined) {
      if (count > lineLimit)
        failures.push(
          `${file} has ${count} lines; a new file may have ${lineLimit}`,
        );
    } else if (count > cap) {
      failures.push(`${file} has ${count} lines; its cap is ${cap}`);
    } else if (count <= lineLimit) {
      failures.push(`${file} has ${count} lines; delete its lineCap entry`);
    }
  }
  for (const file of Object.keys(caps))
    if (!(file in lines))
      failures.push(`${file} is gone; delete its lineCap entry`);
  return failures;
}

async function productLineCounts(): Promise<Record<string, number>> {
  const lines: Record<string, number> = {};
  for (const directory of await workspacePackages()) {
    if (basename(directory) === "testkit") continue;
    for (const file of await sourceFiles(join(directory, "src"))) {
      const path = slashed(relative(root, file));
      if (/\.gen\.tsx?$|(^|\/)testing\//.test(path)) continue;
      lines[path] = lineCount(await readFile(file, "utf8"));
    }
  }
  return lines;
}

describe("architecture", () => {
  test("no product file passes its line cap, and none passes 1,500 lines unlisted", async () => {
    expect(
      lineCapFailures(await productLineCounts(), baseline.lineCap),
    ).toEqual([]);
  }, 60_000);

  test("the line cap catches growth, a new long file, and a stale entry, and lets a file shrink", () => {
    const caps = { "a.ts": 2000, "gone.ts": 1600 };
    expect(lineCapFailures({ "a.ts": 2000 }, caps)).toEqual([
      "gone.ts is gone; delete its lineCap entry",
    ]);
    expect(lineCapFailures({ "a.ts": 2001, "gone.ts": 1600 }, caps)).toEqual([
      "a.ts has 2001 lines; its cap is 2000",
    ]);
    expect(
      lineCapFailures({ "a.ts": 1999, "gone.ts": 1600, "b.ts": 1501 }, caps),
    ).toEqual(["b.ts has 1501 lines; a new file may have 1500"]);
    expect(lineCapFailures({ "a.ts": 1500, "gone.ts": 1600 }, caps)).toEqual([
      "a.ts has 1500 lines; delete its lineCap entry",
    ]);
  });

  test("no source file, and no test file beyond the baseline, reaches outside its own package through a relative import", async () => {
    const found = await escapingRelativeImports(root);
    const inTest = (hit: string) => /\.test\.tsx? -> /.test(hit);
    expect(found.filter((hit) => !inTest(hit))).toEqual([]);
    expect(
      baselineRatchet(
        "test relative import",
        tally(found.filter(inTest)),
        baselineCounts("testRelativeImports"),
      ),
    ).toEqual([]);
    // Parsing every file of the repository took longer than the default
    // timeout on a loaded CI runner.
  }, 60_000);

  test("the relative-import check catches a path that leaves the package in .ts and .tsx sources and tests, by import, re-export or a template import(), not a sibling, a package entry or a string", async () => {
    expect(
      await inFixture(
        {
          "package.json": JSON.stringify({
            workspaces: ["apps/*", "packages/*"],
          }),
          "apps/a/package.json": manifestOf("@werft-ai/a"),
          "packages/b/package.json": manifestOf("@werft-ai/b"),
          "apps/a/src/flow.test.ts": [
            'import { b } from "../../../packages/b/src/b.ts";',
            'import spec from "../../../docs/openapi.json" with { type: "json" };',
            'import pkg from "../package.json" with { type: "json" };',
            'import { a } from "./a.ts";',
            'import { entry } from "@werft-ai/b";',
            "const text = 'import \"../../b/src/b.ts\";';",
            '// import "../../b/src/b.ts";',
          ].join("\n"),
          "apps/a/src/view.test.tsx":
            'const load = () => import("../../../packages/b/src/b.ts");',
          "apps/a/src/a.ts": 'import "../../../packages/b/src/b.ts";',
          "apps/a/src/leak.ts": [
            'import { pool } from "../../db/src/pool.ts";',
            "export * from '../../platform/src/index.ts';",
            "export const lazy = () => import(`../../storage/src/index.ts`);",
            'import { ok } from "./sibling.ts";',
          ].join("\n"),
          "apps/a/src/view.tsx": [
            'import { pool } from "../../db/src/pool.ts";',
            "export const View = () => <p>{pool}</p>;",
          ].join("\n"),
          "packages/b/src/b.ts": "export const b = 1;\n",
          "packages/b/src/b.test.ts": 'import "./b.ts";',
        },
        escapingRelativeImports,
      ),
    ).toEqual([
      "apps/a/src/a.ts -> ../../../packages/b/src/b.ts",
      "apps/a/src/flow.test.ts -> ../../../docs/openapi.json",
      "apps/a/src/flow.test.ts -> ../../../packages/b/src/b.ts",
      "apps/a/src/leak.ts -> ../../db/src/pool.ts",
      "apps/a/src/leak.ts -> ../../platform/src/index.ts",
      "apps/a/src/leak.ts -> ../../storage/src/index.ts",
      "apps/a/src/view.test.tsx -> ../../../packages/b/src/b.ts",
      "apps/a/src/view.tsx -> ../../db/src/pool.ts",
    ]);
  });

  test("every import names a package its workspace declares, beyond the baseline", async () => {
    // Parsing every file of every workspace can outlast the default timeout
    // on a loaded CI runner.
    expect(
      baselineRatchet(
        "undeclared import",
        tally(await undeclaredImports(root)),
        baselineCounts("undeclaredImports"),
      ),
    ).toEqual([]);
  }, 60_000);

  test("the declaration check catches an import no manifest section covers, a run-time import of a devDependency and a run-time dependency on a bundled workspace, and lets built-ins, the package's own name, mapped aliases, erased imports, tests, tooling and bundled workspaces through", async () => {
    const workspaces = ["apps/*", "packages/*"];
    const files = {
      "apps/a/package.json": JSON.stringify({
        name: "@werft-ai/a",
        imports: {
          "#local": "./src/local.ts",
          "#server": { bun: "hono", default: ["./src/local.ts", null] },
          "#tool/*": "vite/*",
        },
        dependencies: { hono: "4.0.0" },
        peerDependencies: { react: "19.0.0" },
        optionalDependencies: { fsevents: "2.0.0" },
        devDependencies: {
          "@types/babel__core": "7.0.0",
          "@types/estree": "1.0.0",
          "@types/mdast": "4.0.0",
          "@werft-ai/b": "workspace:*",
          vite: "7.0.0",
        },
      }),
      "apps/a/tsconfig.json":
        '{ /* an alias */ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      "apps/a/src/main.ts": [
        'import { Hono } from "hono";',
        'import { jsx } from "react/jsx-runtime";',
        'import "fsevents";',
        'import { readFile } from "node:fs/promises";',
        'import { existsSync } from "fs";',
        'import { writeFile } from "fs/promises";',
        'import { $ } from "bun";',
        'import { Database } from "bun:sqlite";',
        'import { self } from "@werft-ai/a/self";',
        'import { local } from "./local.ts";',
        'import { aliased } from "@/lib/aliased";',
        'import { mapped } from "#local";',
        'import { server } from "#server";',
        'import type { B } from "@werft-ai/b/types";',
        'import type { Root } from "mdast";',
        'export type Node = import("@babel/core").Node;',
        "const text = 'import \"left-pad\";';",
        '// import "left-pad";',
        'import { b } from "@werft-ai/b";',
        'export * from "vite";',
        'import * as ts from "typescript";',
        'import { walk } from "estree";',
        'import type { Missing } from "missing-types";',
        'export const lazy = () => import("pg");',
        'export const old = require("yaml/util");',
        'import { build } from "#tool/node";',
        'import { nowhere } from "#unmapped";',
        'import { WebSocket } from "ws";',
      ].join("\n"),
      "apps/a/src/main.test.ts": [
        'import { b } from "@werft-ai/b";',
        'import * as ts from "typescript";',
        'import { chromium } from "playwright-core";',
        'import { Pool } from "pg";',
        'import { build } from "#tool/node";',
      ].join("\n"),
      "apps/a/src/view.test.tsx": 'import { render } from "vite";',
      "apps/a/src/test-support/dom.ts": 'import "vite";\nimport "pg";',
      "apps/a/src/__fixtures__/vite.config.ts": 'import "vite";\nimport "pg";',
      "apps/a/vite.config.ts": [
        'import { defineConfig } from "vite";',
        'import * as ts from "typescript";',
        'import "drizzle-kit";',
      ].join("\n"),
      "apps/a/scripts/generate.ts": 'import "vite";\nimport "pg";',
      "apps/a/bench/run.ts": 'import "vite";',
      "apps/a/variants/other.ts": 'import "hono";\nimport "vite";',
      "apps/a/dist/index.ts": 'import "pg";',
      "apps/a/out/index.ts": 'import "pg";',
      "apps/a/.next/types/routes.ts": 'import "pg";',
      "apps/a/node_modules/dep/index.ts": 'import "pg";',
      "apps/web/package.json": JSON.stringify({
        name: "@werft-ai/web",
        devDependencies: { react: "19.0.0" },
      }),
      "apps/web/src/main.tsx":
        'import "react";\nimport "pg";\nimport "@/lib/aliased";',
      "packages/b/package.json": manifestOf("@werft-ai/b"),
      "packages/b/src/b.ts": "export const b = 1;\n",
      "packages/c/package.json": JSON.stringify({
        name: "@werft-ai/c",
        dependencies: { "@werft-ai/web": "workspace:*" },
      }),
      "packages/c/src/out/c.ts": 'import "@werft-ai/web";\nimport "pg";',
      "packages/unnamed/package.json": JSON.stringify({
        dependencies: { hono: "4.0.0" },
      }),
      "packages/unnamed/src/index.ts": 'import "hono";\nimport "pg";',
      "packages/react/package.json": JSON.stringify({
        name: "@werft-ai/react",
        dependencies: { "@werft-ai/web": "workspace:*" },
      }),
    };
    expect(
      await inFixture(
        {
          ...files,
          "package.json": JSON.stringify({
            workspaces,
            devDependencies: {
              "playwright-core": "1.0.0",
              typescript: "5.0.0",
            },
          }),
        },
        undeclaredImports,
      ),
    ).toEqual([
      "apps/a/scripts/generate.ts -> pg",
      "apps/a/src/__fixtures__/vite.config.ts -> pg",
      "apps/a/src/main.test.ts -> pg",
      "apps/a/src/main.test.ts -> playwright-core",
      "apps/a/src/main.ts -> #tool/node",
      "apps/a/src/main.ts -> #unmapped",
      "apps/a/src/main.ts -> @werft-ai/b",
      "apps/a/src/main.ts -> estree",
      "apps/a/src/main.ts -> missing-types",
      "apps/a/src/main.ts -> pg",
      "apps/a/src/main.ts -> typescript",
      "apps/a/src/main.ts -> vite",
      "apps/a/src/main.ts -> ws",
      "apps/a/src/main.ts -> yaml/util",
      "apps/a/src/test-support/dom.ts -> pg",
      "apps/a/variants/other.ts -> vite",
      "apps/a/vite.config.ts -> drizzle-kit",
      "apps/web/src/main.tsx -> @/lib/aliased",
      "apps/web/src/main.tsx -> pg",
      "packages/c/package.json -> @werft-ai/web",
      "packages/c/src/out/c.ts -> pg",
      "packages/unnamed/src/index.ts -> pg",
    ]);
    // `typescript` is provided only while the root manifest installs it.
    expect(
      (
        await inFixture(
          { ...files, "package.json": JSON.stringify({ workspaces }) },
          undeclaredImports,
        )
      ).filter((hit) => hit.endsWith(" -> typescript")),
    ).toEqual([
      "apps/a/src/main.test.ts -> typescript",
      "apps/a/src/main.ts -> typescript",
      "apps/a/vite.config.ts -> typescript",
    ]);
  });

  test("testkit is only ever a devDependency, and no runtime source imports it", async () => {
    const offenders: string[] = [];
    for (const directory of await workspacePackages()) {
      const pkg = await manifest(directory);
      if (pkg.name === testkit) continue;
      for (const field of [
        "dependencies",
        "optionalDependencies",
        "peerDependencies",
      ] as const)
        if (pkg[field]?.[testkit] !== undefined)
          offenders.push(`${relative(root, directory)} (${field})`);
      // src/test-support/ is test code: scripts/image-prune.sh deletes it
      // from every published image.
      for (const file of await filesImporting(
        (await sourceFiles(join(directory, "src"))).filter(
          (file) => !isTestFile(file),
        ),
        testkit,
      ))
        offenders.push(relative(root, file));
    }
    expect(offenders).toEqual([]);
  });

  // `src/testing/` helpers can bypass production invariants (commitCheckpoint
  // moves the checkpoint pointer with no turn), so only tests and other
  // helpers may reach them.
  test("no runtime source imports a package's testing helpers", async () => {
    const offenders: string[] = [];
    for (const directory of await workspacePackages())
      for (const { file, specifier } of await testingHelperImports(
        join(directory, "src"),
      ))
        offenders.push(`${relative(root, file)}: ${specifier}`);
    expect(offenders).toEqual([]);
  });

  test("the testing-helper scan sees every literal import form and skips comments and plain strings", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "arch-"));
    try {
      await mkdir(join(fixture, "src", "testing"), { recursive: true });
      const cases: Array<[string, string]> = [
        ["static.ts", 'import { x } from "@werft-ai/db/testing/a";'],
        ["view.tsx", 'import "./testing/a.ts";\nexport const V = () => <p />;'],
        ["dynamic.ts", "export const f = () => import(/* c */ `./testing/a`);"],
        ["required.js", 'module.exports = require("../src/testing/a");'],
        ["reexport.mts", 'export * from "@werft-ai/db/testing/a";'],
        ["commented.ts", '// import "@werft-ai/db/testing/a";'],
        ["climbs.ts", 'import "./testing/../runtime.ts";'],
        ["external.ts", 'import "react-dom/testing/utils";'],
        ["literal.ts", 'export type Route = "./testing/a";'],
        ["wrapped.ts", 'export const g = () => require(("./testing/w"));'],
        ["typed.ts", 'export type T = typeof import("./testing/t");'],
        ["escaped.ts", 'import "./test\\u0069ng/a";'],
        ["braced.ts", 'import "./test\\u{69}ng/b";'],
        ["hexed.ts", 'import "./\\x74esting/h";'],
        ["identity.ts", 'import "./t\\esting/i";'],
        ["continued.ts", 'import "./tes\\\nting/c";'],
        ["plain.ts", "export const x = 1;"],
        ["unit.test.tsx", 'import "./testing/a.ts";'],
        [join("testing", "a.ts"), 'import "@werft-ai/db/testing/b";'],
      ];
      for (const [name, body] of cases)
        await writeFile(join(fixture, "src", name), `${body}\n`);
      expect(
        (await testingHelperImports(join(fixture, "src")))
          .map(
            ({ file, specifier }) => `${relative(fixture, file)} ${specifier}`,
          )
          .sort(),
      ).toEqual([
        `${join("src", "braced.ts")} ./testing/b`,
        `${join("src", "continued.ts")} ./testing/c`,
        `${join("src", "dynamic.ts")} ./testing/a`,
        `${join("src", "escaped.ts")} ./testing/a`,
        `${join("src", "hexed.ts")} ./testing/h`,
        `${join("src", "identity.ts")} ./testing/i`,
        `${join("src", "reexport.mts")} @werft-ai/db/testing/a`,
        `${join("src", "required.js")} ../src/testing/a`,
        `${join("src", "static.ts")} @werft-ai/db/testing/a`,
        `${join("src", "typed.ts")} ./testing/t`,
        `${join("src", "view.tsx")} ./testing/a.ts`,
        `${join("src", "wrapped.ts")} ./testing/w`,
      ]);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  test("the Claude SDK is imported only by the adapter's runtime and run modules", async () => {
    const importing: string[] = [];
    for (const directory of await workspacePackages()) {
      for (const file of await filesImporting(
        await sourceFiles(join(directory, "src")),
        claudeSdk,
      ))
        importing.push(relative(root, file));
    }
    expect(importing.sort()).toEqual([
      join(claudeAdapter, "src", "run.ts"),
      join(claudeAdapter, "src", "runtime.ts"),
    ]);
  });

  test("only the Claude adapter declares the Claude SDK dependency", async () => {
    const declaring: string[] = [];
    for (const directory of await workspacePackages()) {
      if (declaredDependencies(await manifest(directory)).has(claudeSdk))
        declaring.push(relative(root, directory));
    }
    expect(declaring).toEqual([claudeAdapter]);
  });

  const onlyOf =
    (...allowed: string[]) =>
    (name: string) =>
      !allowed.includes(name);
  const backendAllows = onlyOf("@werft-ai/contracts", "@werft-ai/platform");

  // A row refuses what a package may not declare or import. The import scan
  // also picks up prose such as 'from "paused"' in comments; only a name that
  // resolves to an installed package is an import.
  test.each([
    [runtimeCore, onlyOf("@werft-ai/contracts", "@werft-ai/system")],
    [
      claudeAdapter,
      (name: string) =>
        isForbidden(name, [
          "@werft-ai/db",
          "@werft-ai/platform",
          "@werft-ai/storage",
          "@aws-sdk",
          "pg",
        ]),
    ],
    [
      platform,
      onlyOf(
        "@werft-ai/contracts",
        "@werft-ai/runtime-core",
        "@werft-ai/system",
        "yaml",
        "zod",
      ),
    ],
    [dockerBackend, backendAllows],
    [kubernetesBackend, backendAllows],
    [system, onlyOf("@94soon/secret-filter")],
  ])(
    "%s declares and imports only what its row allows",
    async (path, refused) => {
      const directory = join(root, path);
      expect(
        (await sourceFiles(join(directory, "src"))).length,
      ).toBeGreaterThan(0);
      const installed = (name: string) =>
        [root, directory].some((base) =>
          existsSync(join(base, "node_modules", name)),
        );
      expect(
        [
          ...declaredDependencies(await manifest(directory)),
          ...[...(await packageImports(directory))].filter(installed),
        ].filter(refused),
      ).toEqual([]);
    },
  );

  // The OIDC module verifies what a provider says and knows nothing of
  // storage, routes or the web framework, so the same code serves every
  // provider and every caller. A list of what it may import, not of what it
  // may not: a new dependency has to be added here on purpose.
  test("the OIDC module imports only itself, same-string, contracts, system and Node built-ins", async () => {
    const api = join(root, "apps/control-host/src/api");
    const files = await productSourcesIn(join(api, "oidc"));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files)
      for (const specifier of importedModules(await parse(file))) {
        const target = specifier.startsWith(".")
          ? slashed(relative(api, resolveImport(file, specifier)))
          : specifier;
        if (
          target.startsWith("oidc/") ||
          target === "same-string.ts" ||
          target === "@werft-ai/contracts" ||
          target === "@werft-ai/system" ||
          target.startsWith("node:")
        )
          continue;
        offenders.push(`${slashed(relative(api, file))} -> ${specifier}`);
      }
    expect(offenders).toEqual([]);
  });

  test("no platform file, tests included, imports a driver, ORM or SDK", async () => {
    expect(
      await forbiddenImports(join(root, platform), platformForbidden),
    ).toEqual([]);
  });

  test("the forbidden-import check matches subpaths and whole scopes", async () => {
    expect(
      await inFixture(
        {
          "src/leak.test.ts": [
            'import { drizzle } from "drizzle-orm/node-postgres";',
            "import { S3Client } from '@aws-sdk/client-s3';",
            'import { query } from "@anthropic-ai/claude-agent-sdk";',
            'import { Pool } from "pg";',
            'import { pgTable } from "pg-core-lookalike";',
            'import type { Session } from "@werft-ai/contracts";',
          ].join("\n"),
        },
        (fixture) => forbiddenImports(fixture, platformForbidden),
      ),
    ).toEqual([
      "src/leak.test.ts -> @anthropic-ai/claude-agent-sdk",
      "src/leak.test.ts -> @aws-sdk/client-s3",
      "src/leak.test.ts -> drizzle-orm/node-postgres",
      "src/leak.test.ts -> pg",
    ]);
  });

  test("no app imports or depends on another app", async () => {
    const appDirectories = (await workspacePackages()).filter(
      (directory) => relative(root, directory).split(sep)[0] === "apps",
    );
    const appNames = new Set<string>();
    for (const directory of appDirectories) {
      const name = (await manifest(directory)).name;
      if (name) appNames.add(name);
    }
    const offenders: string[] = [];
    for (const directory of appDirectories) {
      const own = (await manifest(directory)).name;
      const reached = new Set([
        ...declaredDependencies(await manifest(directory)),
        ...(await packageImports(directory)),
      ]);
      for (const name of reached) {
        if (name !== own && appNames.has(name))
          offenders.push(`${relative(root, directory)} -> ${name}`);
      }
    }
    expect(appNames.size).toBeGreaterThan(1);
    expect(offenders).toEqual([]);
  });

  test("worker containers never get the Docker socket or a host bind mount", async () => {
    // The Engine API body is the contract: a bind mount would be a `Binds`
    // key or a `Type: "bind"` mount, and neither may appear in the backend.
    const offenders: string[] = [];
    for (const file of await sourceFiles(join(root, dockerBackend, "src"))) {
      const source = await readFile(file, "utf8");
      if (/\bBinds\b/.test(source) || /Type:\s*"bind"/.test(source)) {
        offenders.push(relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  test("worker Pods never get a hostPath, the host's network or its PID namespace", async () => {
    const offenders: string[] = [];
    for (const file of await sourceFiles(
      join(root, kubernetesBackend, "src"),
    )) {
      const source = await readFile(file, "utf8");
      if (/\b(hostPath|hostNetwork|hostPID|hostIPC)\b/.test(source)) {
        offenders.push(relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  test.each([
    ["Docker", "@werft-ai/execution-local-docker"],
    ["Kubernetes", "@werft-ai/execution-kubernetes"],
  ])(
    "only the control host's scheduler role reaches the %s backend",
    async (_, backend) => {
      const host = join(root, "apps", "control-host");
      const importing = (
        await filesImporting(await sourceFiles(join(host, "src")), backend)
      ).map((file) => relative(join(host, "src"), file));
      expect(importing.length).toBeGreaterThan(0);
      expect(
        importing.filter((file) => !file.startsWith(`scheduler${sep}`)),
      ).toEqual([]);
    },
  );

  test("the worker imports runtime-core, the runtime registry, contracts, storage, system and observability only", async () => {
    const allowed = new Set([
      "@werft-ai/contracts",
      // The log format; its masking rules come from system.
      "@werft-ai/observability",
      "@werft-ai/runtime-core",
      "@werft-ai/runtime-registry",
      storage,
      "@werft-ai/system",
      // The runtime's own FFI, for one libc call; the test below holds it
      // to the file that makes it.
      "bun:ffi",
    ]);
    const directory = join(root, worker);
    const declared = [...declaredDependencies(await manifest(directory))];
    const imported = [...(await packageImports(directory))];
    expect(declared.filter((name) => !allowed.has(name))).toEqual([]);
    expect(imported.filter((name) => !allowed.has(name))).toEqual([]);
  });

  test("the worker calls native code from one file: the prctl that closes the process to the engine", async () => {
    // Read off the syntax tree, so a require or a wrapped dynamic import
    // counts as the static import does.
    const loadsFfi = (source: ts.SourceFile) =>
      importedModules(source).includes("bun:ffi");
    for (const form of [
      'import { dlopen } from "bun:ffi";',
      'export { dlopen } from "bun:ffi";',
      'const ffi = require("bun:ffi");',
      'const ffi = await import(("bun:ffi"));',
    ]) {
      expect(loadsFfi(parseText("form.ts", form))).toBe(true);
    }
    const src = join(root, worker, "src");
    const files: string[] = [];
    for (const file of await sourceFiles(src)) {
      if (loadsFfi(await parse(file))) files.push(relative(src, file));
    }
    expect(files).toEqual(["process-hardening.ts"]);
  });

  test("the worker runs a session through the runtime contract, never the Claude driver's types", async () => {
    const driverTypes = new Set([
      "AgentFrame",
      "DriverConfig",
      "DriverMode",
      "DriverRun",
      "NativeEnvelope",
      "PermissionDecision",
      "PermissionRequest",
      "RuntimeHooks",
    ]);
    const named = async (files: string[]) => {
      const found: string[] = [];
      for (const file of files) {
        walk(await parse(file), (node) => {
          if (ts.isIdentifier(node) && driverTypes.has(node.text)) {
            found.push(`${relative(root, file)}: ${node.text}`);
          }
        });
      }
      return found.sort();
    };
    expect(await named(await sourceFiles(join(root, worker, "src")))).toEqual(
      [],
    );
    expect(await named([join(root, claudeAdapter, "src", "index.ts")])).toEqual(
      [],
    );
    expect(
      new Set(
        (await named([join(root, claudeAdapter, "src", "driver.ts")])).map(
          (hit) => hit.split(": ")[1],
        ),
      ),
    ).toEqual(driverTypes);
  });

  test("only the worker's composition root picks the installed runtimes", async () => {
    const src = join(root, worker, "src");
    const importing = (
      await filesImporting(await sourceFiles(src), "@werft-ai/runtime-registry")
    )
      .map((file) => relative(src, file))
      .filter((file) => !file.startsWith(`testing${sep}`))
      .sort();
    expect(importing).toEqual(["composition.ts"]);
  });

  // G1: outside the runtime adapters nothing names an engine package or path,
  // in sources, tests, manifests and Dockerfiles alike.
  test("nothing outside the runtime adapters names an engine package (G1)", () => {
    expect(
      engineMentions(root).filter((hit) => !isSiteDoc(hit.split(":")[0] ?? "")),
    ).toEqual([]);
  });

  // G2: the runtime kind is data. Code outside the adapters never spells one
  // out, except where the value itself is defined, generated or exemplified.
  test("a runtime kind is spelled out only where G2 allows it", () => {
    expect(
      kindMentions(root).filter((hit) => !kindMentionAllowed(hit)),
    ).toEqual([]);
  });

  test("nothing outside the runtime adapters reads the engine's event shape (G3)", () => {
    expect(
      engineShapeReads(root).filter((hit) => !engineShapeReadAllowed(hit)),
    ).toEqual([]);
  });

  test("the G3 scan catches each engine shape read outside the adapters", async () => {
    const reads = [
      "const blocks = data.message.content;",
      'if (data.subtype === "init") {}',
      'if (data.subtype === "sdk_event") {}',
      "const native = data.native_type;",
      'const v = "sdk-envelope/v1";',
      "type M = NativeSdkMessage;",
      "const cost = data.total_cost_usd;",
      "sql`payload->'message'->'content'`;",
    ];
    expect(
      await inFixture(
        {
          "apps/web/src/read.ts": `${reads.join("\n")}\n`,
          "packages/adapters/runtimes/c/src/ok.ts": `${reads.join("\n")}\n`,
          "packages/b/src/read.test.ts": `${reads[0]}\n`,
          // The schema line passes; a read in the same file does not.
          "packages/contracts/src/api/event.ts":
            "      native_type: opaque(z.unknown().optional()),\n" +
            "const n = data.native_type;\n",
        },
        async (fixture) => {
          expect(
            Bun.spawnSync(["git", "init", "-q"], { cwd: fixture }).exitCode,
          ).toBe(0);
          return engineShapeReads(fixture)
            .filter((hit) => !engineShapeReadAllowed(hit))
            .map((hit) => hit.split(":").slice(0, 2).join(":"))
            .sort();
        },
      ),
    ).toEqual(
      [
        ...reads.map((_, index) => `apps/web/src/read.ts:${index + 1}`),
        "packages/contracts/src/api/event.ts:2",
      ].sort(),
    );
  });

  test("the G1 and G2 scans catch a violation in any tracked or new file", async () => {
    expect(
      await inFixture(
        {
          "apps/a/src/run.ts": `import { query } from "${claudeSdk}";\n`,
          "apps/a/package.json":
            '{ "dependencies": { "@werft-ai/runtime-claude": "workspace:*" } }\n',
          "apps/a/Dockerfile":
            "RUN bun packages/adapters/runtimes/claude/x.ts\n",
          "packages/b/src/pick.ts": 'export const k = "claude_agent_sdk";\n',
          "packages/b/src/pick.test.ts":
            'export const k = "claude_agent_sdk";\n',
          "packages/adapters/runtimes/c/src/ok.ts": `import "${claudeSdk}";\nexport const k = "claude_agent_sdk";\n`,
          "packages/contracts/src/shared/runtime-kind.ts":
            '  "claude_agent_sdk",\nif (kind === "claude_agent_sdk") {}\n',
        },
        async (fixture) => {
          for (const git of [
            ["init", "-q"],
            ["add", "apps/a/src/run.ts"],
          ])
            expect(
              Bun.spawnSync(["git", ...git], { cwd: fixture }).exitCode,
            ).toBe(0);
          return {
            engine: engineMentions(fixture)
              .map((hit) => hit.split(":")[0])
              .sort(),
            kind: kindMentions(fixture)
              .filter((hit) => !kindMentionAllowed(hit))
              .map((hit) => hit.split(":").slice(0, 2).join(":"))
              .sort(),
          };
        },
      ),
    ).toEqual({
      engine: ["apps/a/Dockerfile", "apps/a/package.json", "apps/a/src/run.ts"],
      kind: [
        "packages/b/src/pick.ts:1",
        "packages/contracts/src/shared/runtime-kind.ts:2",
      ],
    });
  });

  test("runtime-codecs reaches no engine SDK, directly or through a package it imports", async () => {
    const byName = new Map<string, string>();
    for (const directory of await workspacePackages()) {
      const { name } = await manifest(directory);
      if (name !== undefined) byName.set(name, directory);
    }
    const seen = new Set<string>();
    const pending = ["@werft-ai/runtime-codecs"];
    while (pending.length > 0) {
      const name = pending.pop() as string;
      if (seen.has(name)) continue;
      seen.add(name);
      const directory = byName.get(name);
      if (directory === undefined) continue;
      for (const next of [
        ...declaredDependencies(await manifest(directory)),
        ...(await packageImports(directory)),
      ])
        pending.push(next);
    }
    expect(
      [...seen].filter(
        (name) =>
          name.startsWith("@anthropic-ai/") ||
          name === "@werft-ai/runtime-claude",
      ),
    ).toEqual([]);
    // The walk is not vacuous: it reaches the codec it re-exports.
    expect(seen.has("@werft-ai/runtime-claude-codec")).toBe(true);
  });

  test("runtime-core's testing helpers name no engine", async () => {
    const files = await typescriptFiles(
      join(root, runtimeCore, "src", "testing"),
      () => true,
    );
    expect(files.length).toBeGreaterThan(0);
    const named: string[] = [];
    for (const file of files) {
      if (/claude|anthropic|codex|_sdk\b/i.test(await readFile(file, "utf8")))
        named.push(relative(root, file));
    }
    expect(named).toEqual([]);
  });

  // The registry hands tests an engine by kind; re-exporting an adapter's
  // names would let a test pick Claude by name again.
  test("the registry's testing entry exports only kind-selected functions", async () => {
    const testing = await import("@werft-ai/runtime-registry/testing");
    expect(Object.keys(testing).sort()).toEqual([
      "fakeRuntimeFor",
      "realRuntimeFor",
    ]);
    const entry = await readFile(
      join(root, "packages/adapters/runtimes/registry/src/testing/index.ts"),
      "utf8",
    );
    // Types never reach Object.keys, so re-exports are read from the source.
    const reexport = /\bexport\s+(?:type\s+)?(?:\*|\{)/;
    expect('export\ntype { SDKMessage } from "x";').toMatch(reexport);
    expect("export * from 'x';").toMatch(reexport);
    expect(entry).not.toMatch(reexport);
  });

  test("only the worker's object-store module imports storage", async () => {
    const directory = join(root, worker);
    expect(
      await importsOutside(
        directory,
        storage,
        relative(directory, join(root, workerObjectStore)),
      ),
    ).toEqual([]);
    // The allowance is not vacuous: the module exists and does import it.
    expect(
      (await filesImporting([join(root, workerObjectStore)], storage)).map(
        (f) => relative(root, f),
      ),
    ).toEqual([workerObjectStore]);
  });

  test("the storage-import check catches a second worker file reaching for S3", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "arch-"));
    try {
      await mkdir(join(fixture, "src"), { recursive: true });
      await writeFile(
        join(fixture, "src", "object-store.ts"),
        `import { createStorageS3Client } from "${storage}";\nexport const c = createStorageS3Client;\n`,
      );
      await writeFile(
        join(fixture, "src", "worker-host.ts"),
        `import { createCheckpointObjectStore } from '${storage}';\nexport const s = createCheckpointObjectStore;\n`,
      );
      await writeFile(
        join(fixture, "src", "reexport.ts"),
        `export * from "${storage}/src/s3.ts";\n`,
      );
      await writeFile(
        join(fixture, "src", "lazy.ts"),
        "export const load = () => import(`" + storage + "`);\n",
      );
      await writeFile(
        join(fixture, "src", "clean.ts"),
        'import type { CheckpointObjectStore } from "@werft-ai/runtime-core";\nexport type S = CheckpointObjectStore;\n',
      );
      expect(
        await importsOutside(fixture, storage, join("src", "object-store.ts")),
      ).toEqual([
        join("src", "lazy.ts"),
        join("src", "reexport.ts"),
        join("src", "worker-host.ts"),
      ]);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  test("routes know database-backed errors and records through platform ports", async () => {
    const importing = (
      await filesImporting(
        await sourceFiles(join(root, routes)),
        "@werft-ai/db",
      )
    ).map((file) => relative(join(root, routes), file));
    expect(importing).toEqual([]);
  });

  test("the Claude adapter names each export", async () => {
    const adapterEntry = await readFile(
      join(root, claudeAdapter, "src", "index.ts"),
      "utf8",
    );
    expect(adapterEntry).not.toMatch(/export (type )?\*/);
  });

  test("operational scripts take the checkpoint codec from the SDK-free package", async () => {
    const lib = join(root, "scripts", "lib");
    const scripts = await sourceFiles(lib);
    expect(await filesImporting(scripts, "@werft-ai/runtime-claude")).toEqual(
      [],
    );
    expect(
      (await filesImporting(scripts, "@werft-ai/runtime-claude-codec"))
        .map((file) => relative(lib, file))
        .sort(),
    ).toEqual(["checkpoint-pins-cli.ts", "verify-rows.ts"]);
  });

  test("the worker and the control plane read the checkpoint limits from runtime-core", async () => {
    const own =
      /const (DEFAULT_)?MAX_(MANIFEST_BYTES|MANIFEST_OBJECTS|BUNDLE_CHAIN|WORKSPACE_BUNDLE_BYTES|WORKSPACE_BUNDLE_CHAIN)\b/;
    const declaring: string[] = [];
    for (const directory of [worker, platform]) {
      for (const file of await sourceFiles(join(root, directory, "src"))) {
        if (own.test(await readFile(file, "utf8")))
          declaring.push(relative(root, file));
      }
    }
    expect(declaring).toEqual([]);
    const fromCore = /import\s*\{([^}]*)\}\s*from\s*"@werft-ai\/runtime-core"/g;
    const consumers: Array<[string, string[]]> = [
      [
        join(worker, "src", "session-checkpoints.ts"),
        [
          "DEFAULT_MAX_MANIFEST_BYTES",
          "DEFAULT_MAX_MANIFEST_OBJECTS",
          "MAX_WORKSPACE_BUNDLE_CHAIN",
        ],
      ],
      [
        join(worker, "src", "workspace-capture.ts"),
        ["DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES"],
      ],
      [
        join(platform, "src", "checkpoints", "checkpoint-service.ts"),
        [
          "DEFAULT_MAX_MANIFEST_BYTES",
          "DEFAULT_MAX_MANIFEST_OBJECTS",
          "DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES",
          "MAX_WORKSPACE_BUNDLE_CHAIN",
        ],
      ],
    ];
    for (const [file, limits] of consumers) {
      const source = await readFile(join(root, file), "utf8");
      const imported = [...source.matchAll(fromCore)].flatMap((match) =>
        (match[1] ?? "").split(",").map((name) => name.trim()),
      );
      expect({
        file,
        missing: limits.filter((n) => !imported.includes(n)),
      }).toEqual({
        file,
        missing: [],
      });
    }
  });

  test("the web app imports contracts as types, packages/client, packages/core, packages/react and packages/ui, nothing else of the workspace", async () => {
    expect(await webBoundaryViolations(join(root, web, "src"))).toEqual([]);
    const declared = [
      ...declaredDependencies(await manifest(join(root, web))),
      ...Object.keys((await manifest(join(root, web))).devDependencies ?? {}),
    ].filter((name) => name.startsWith("@werft-ai/"));
    expect(declared.sort()).toEqual([
      "@werft-ai/client",
      "@werft-ai/contracts",
      "@werft-ai/core",
      "@werft-ai/react",
      "@werft-ai/ui",
    ]);
  });

  test("the web boundary check catches a value import from a contracts subpath in every import form and lets the type-only forms and tests through", async () => {
    expect(
      await inFixture(
        {
          "card.tsx": [
            'import { AGENT_DESCRIPTION_MAX_LENGTH } from "@werft-ai/contracts/agent-card";',
            'import type { Settings } from "@werft-ai/contracts/settings";',
            'export type { Execution } from "@werft-ai/contracts/execution";',
            'export type Card = import("@werft-ai/contracts/agent-card").Card;',
            '// import { x } from "@werft-ai/contracts/settings";',
            "const text = 'import { x } from \"@werft-ai/contracts/settings\";';",
          ].join("\n"),
          "inline.ts":
            'import { type Settings } from "@werft-ai/contracts/settings";',
          "reexport.ts": 'export { x } from "@werft-ai/contracts/settings";',
          "lazy.ts":
            'export const load = () => import("@werft-ai/contracts/execution");',
          "star.ts": 'export * from "@werft-ai/contracts";',
          "card.test.tsx":
            'import { AGENT_DESCRIPTION_MAX_LENGTH } from "@werft-ai/contracts/agent-card";',
        },
        webBoundaryViolations,
      ),
    ).toEqual([
      "card.tsx -> contracts/agent-card value import",
      "inline.ts -> contracts/settings value import",
      "lazy.ts -> contracts/execution value import",
      "reexport.ts -> contracts/settings value import",
      "star.ts -> contracts value import",
    ]);
  });

  test("the web app loads code-split components with lazyRouteComponent, never React.lazy", async () => {
    expect(await webReactLazyCalls(join(root, web, "src"))).toEqual([]);
  });

  test("the React.lazy check sees named, renamed, default and namespace imports", async () => {
    expect(
      await inFixture(
        {
          "screen.tsx": [
            'import React, { lazy, lazy as load } from "react";',
            'import * as R from "react";',
            'const A = lazy(() => import("./a.tsx"));',
            'const B = load(() => import("./b.tsx"));',
            'const C = React.lazy(() => import("./c.tsx"));',
            'const D = R.lazy(() => import("./d.tsx"));',
            "// lazy(() => import('./e.tsx'))",
            'const text = "React.lazy(x)";',
          ].join("\n"),
          "other.tsx": [
            'import { lazyRouteComponent as lazy } from "@tanstack/react-router";',
            'const E = lazy(() => import("./e.tsx"));',
          ].join("\n"),
          "screen.test.tsx":
            'import { lazy } from "react";\nlazy(() => import("./f.tsx"));',
        },
        webReactLazyCalls,
      ),
    ).toEqual(["screen.tsx:3", "screen.tsx:4", "screen.tsx:5", "screen.tsx:6"]);
  });

  test("the web app draws no UI of its own beyond tests/web-ui-allowlist.ts", async () => {
    const components = new Set([
      ...(await exportedComponentNames(join(root, ui))),
      ...(await exportedComponentNames(join(root, "packages", "react"))),
    ]);
    // A reader that found nothing would pass the shadow-component rule vacuously.
    for (const name of ["Card", "EmptyState", "Input", "SessionTable"])
      expect(components).toContain(name);
    expect(
      webUiRatchet(
        await webUiViolations(join(root, web, "src"), components),
        webUiAllowlist,
      ),
    ).toEqual([]);
  });

  /** The ui package's component names and the web UI counts, from a fixture tree. */
  const webUiFixture = (files: Record<string, string>) =>
    inFixture(files, async (fixture) => {
      const components = await exportedComponentNames(join(fixture, "ui"));
      return {
        components: [...components].sort(),
        counts: await webUiViolations(join(fixture, "web"), components),
      };
    });

  test("the web UI ratchet fails on a new violation and on a list larger than the code", async () => {
    const { components, counts } = await webUiFixture({
      "ui/package.json": JSON.stringify({
        exports: {
          ".": "./src/index.ts",
          "./styles.css": "./src/styles.css",
        },
      }),
      "ui/src/index.ts": [
        'export * from "./card.tsx";',
        "export { Badge, type BadgeProps, cn, LOCALES } from './badge.tsx';",
      ].join("\n"),
      "ui/src/card.tsx":
        "export function Card() {}\nexport const EmptyState = () => null;",
      "web/routes/screen.tsx": [
        "const LINK = 'text-primary underline';",
        "export const PRIMARY_LINK =",
        '  "text-primary";',
        "const LINK_CODES = new Set([1]);",
        "export function Card() {",
        "  return (",
        '    <table className="web-table">',
        '      <a href="/x" className="werft-input web-field__hint">x</a>',
        '      <p className="text-destructive">no</p>',
        "    </table>",
        "  );",
        "}",
        "function Cardboard() { return <abbr />; }",
      ].join("\n"),
      "web/routes/screen.test.tsx":
        '<table className="web-table"><a href="/">x</a></table>',
      "web/styles.css":
        ".web-field .werft-input { color: red; }\n.werft-button {}",
    });
    expect(components).toEqual(["Badge", "Card", "EmptyState"]);
    expect(counts).toEqual({
      [join("routes", "screen.tsx")]: {
        "raw-table": 1,
        "raw-anchor": 1,
        "shadow-component": 1,
        "legacy-class": 3,
        "link-constant": 2,
        "raw-destructive": 1,
      },
      "styles.css": { "legacy-class": 2 },
    });

    // Exactly what is listed passes.
    expect(webUiRatchet(counts, counts)).toEqual([]);

    // A violation the list does not have fails, saying what to use instead.
    const added = webUiRatchet(counts, {
      ...counts,
      "styles.css": { "legacy-class": 1 },
    });
    expect(added).toHaveLength(1);
    expect(added[0]).toContain("styles.css legacy-class: 2 found, 1 allowed");
    expect(added[0]).toContain("@werft-ai/ui");
    expect(added[0]).toContain("ask ui-kit");

    // A fix whose entry stayed in the list fails until the entry goes.
    const stale = webUiRatchet(
      { "styles.css": { "legacy-class": 2 } },
      { ...counts, "styles.css": { "legacy-class": 3 } },
    );
    expect(stale).toContain(
      "styles.css legacy-class: 2 found, 3 allowed. Lower this entry in tests/web-ui-allowlist.ts to 2",
    );
    expect(stale).toContain(
      `${join("routes", "screen.tsx")} raw-table: 0 found, 1 allowed. Lower this entry in tests/web-ui-allowlist.ts to 0 (remove it)`,
    );
    expect(stale).toHaveLength(7);
  });

  test("the web UI scan reads past comments, URLs, generics and every way to declare or export a name", async () => {
    const files = {
      "ui/package.json": JSON.stringify({
        exports: { ".": { import: "./src/index.ts" } },
      }),
      "ui/src/index.ts": [
        'export * from "./card";',
        'export * from "./parts";',
        "export\ntype { CardProps } from './card';",
        "// export const Ghost = () => null;",
      ].join("\n"),
      "ui/src/card.tsx":
        "export const First = () => null, Second = () => null;\nexport const Input = () => null;",
      "ui/src/parts/index.ts": "export const APIError = () => null;",
      "web/clean.tsx": [
        '// <table> <a href="/"> web-field text-destructive',
        "/* const Card = () => null; */",
        "const identity = <table,>(value: table) => value;",
        'const HELP_LINK = "https://example.com/help";',
        'const HOME_LINK = "/home";',
        'const HASH_LINK = "#help";',
        'const help = "Use <a> or <table> for these";',
        "const Copy = () => <p>Don't worry, it's fine.</p>;",
        "function Screen({ title, Input = DefaultInput }) { return <Input />; }",
        "const CardProps = {};",
      ].join("\n"),
      "web/dirty.tsx": [
        'const LINK: string = "underline";',
        'const OTHER = 0, ROW_LINK = "hover:underline text-primary";',
        'const CONST_LINK = "text-primary underline" as const;',
        'const ACTIVE_LINK = "data-[active=true]:text-primary";',
        'const LOUD_LINK = "hover:underline!";',
        'const linkClassName = "text-primary hover:underline";',
        'const linkHref = "/text-guide";',
        'import { helper } from "./web-utils";',
        'const lazy = () => import("web-lazy");',
        'export const docsUrl = "https://example.com/web-api";',
        'const tone = cn("hover:text-destructive/80", "web-old!");',
        'const Faint = () => <p className="text-destructive/[0.5]">x</p>;',
        "export default memo(function Second() { return <section />; });",
        "const MIXED_LINK = `text-primary ${extra} underline`;",
        'const DOCS_LINK: string = "https://tailwindcss.com/docs/text-decoration-line";',
        "const NAV_LINK = `",
        "  text-primary hover:underline",
        "`;",
        "const Help = () => <><p>Don't worry.</p><a href=\"/help\">Help</a><p>It's fine.</p></>;",
        'const Quoted = () => <p>See "<a href={url}>help</a>" for details.</p>;',
        'const Upload = () => <><input accept="image/*" /><a href={url}>Help</a>{/* hint */}</>;',
        "const help2 = `<a> or <table>`;",
        "const unrelated = 0, Second = () => <div />;",
        "function APIError() { return <a/>; }",
      ].join("\n"),
      "web/styles.css": '/* .web-old */\n[class~="web-field"] { color: red; }',
    };
    expect(await webUiFixture(files)).toEqual({
      components: ["APIError", "First", "Input", "Second"],
      counts: {
        "dirty.tsx": {
          "raw-anchor": 4,
          "shadow-component": 3,
          "legacy-class": 1,
          "link-constant": 8,
          "raw-destructive": 2,
        },
        "styles.css": { "legacy-class": 1 },
      },
    });
    await expect(
      webUiFixture({
        ...files,
        "ui/src/index.ts": 'export * from "./missing";',
      }),
    ).rejects.toThrow('cannot resolve export * from "./missing"');
  });

  test("the web app's dependencies are build-time only, so no image installs them", async () => {
    // worker installs every workspace with --production; a runtime dependency
    // here would ship React and the router inside the worker image.
    expect((await manifest(join(root, web))).dependencies ?? {}).toEqual({});
  });

  test("packages/ui never fetches", async () => {
    const calls =
      /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|\bnew\s+EventSource\b/;
    const offenders: string[] = [];
    for (const file of await scriptFiles(join(root, ui, "src"))) {
      if (isTestFile(file)) continue;
      const source = await readFile(file, "utf8");
      if (
        calls.test(source) ||
        specifiers(source).some((s) => packageOf(s) === "openapi-fetch")
      )
        offenders.push(relative(root, file));
    }
    expect(offenders).toEqual([]);
  });

  const stub = "export const x = 1;\n";
  const platformFile = (path: string) => `packages/platform/src/${path}`;

  test("the baseline ratchet fails on growth and tells a fix to lower the entry", () => {
    expect(baselineRatchet("R", { a: 1 }, { a: 1 })).toEqual([]);
    expect(baselineRatchet("R", { a: 1, b: 1 }, { a: 1 })).toEqual([
      expect.stringContaining("R b: 1 found, 0 listed. A new violation"),
    ]);
    expect(baselineRatchet("R", { a: 1 }, { a: 2, b: 1 })).toEqual([
      expect.stringContaining("R a: 1 found, 2 listed. Lower this entry"),
      "R b: 0 found, 1 listed. Lower this entry in tests/architecture.baseline.ts to 0 (remove it).",
    ]);
    // A pair is the unit: a listed file that gains a second target still fails.
    expect(
      baselineRatchet(
        "A2",
        tally(["f.ts -> x.ts", "f.ts -> y.ts"]),
        tally(["f.ts -> x.ts"]),
      ),
    ).toEqual([expect.stringContaining("A2 f.ts -> y.ts: 1 found, 0 listed")]);
  });

  test("A1: contracts imports no platform, db, adapter or app", async () => {
    expect(await contractsDirection(root)).toEqual([]);
  });

  test("A1 catches contracts importing platform, db, an adapter or an app", async () => {
    expect(
      await inFixture(
        {
          "packages/adapters/chat/slack/package.json": manifestOf(
            "@werft-ai/chat-slack",
          ),
          "apps/control-host/package.json": manifestOf(
            "@werft-ai/control-host",
          ),
          "packages/contracts/src/leak.ts": [
            'import { a } from "@werft-ai/platform";',
            'import { b } from "@werft-ai/db/pool";',
            'import { c } from "@werft-ai/chat-slack";',
            'import { d } from "@werft-ai/control-host";',
            'import { z } from "zod";',
          ].join("\n"),
          "packages/contracts/src/leak.tsx":
            'export { f } from "@werft-ai/platform";',
          "packages/contracts/src/req.ts":
            'export const p = require("@werft-ai/platform");',
          "packages/contracts/src/commented.ts":
            '// import { x } from "@werft-ai/platform";',
        },
        contractsDirection,
      ),
    ).toEqual([
      "src/leak.ts -> @werft-ai/chat-slack",
      "src/leak.ts -> @werft-ai/control-host",
      "src/leak.ts -> @werft-ai/db/pool",
      "src/leak.ts -> @werft-ai/platform",
      "src/leak.tsx -> @werft-ai/platform",
      "src/req.ts -> @werft-ai/platform",
    ]);
  });

  test("G1: only the context assembler, a composition root and tests reach the fragment readers", async () => {
    expect(await contextFragmentReaders(root)).toEqual([]);
    // The allowance is not vacuous: the assembler does read through the port.
    expect(
      await readFile(
        join(root, "packages/platform/src/conversations/context-assembler.ts"),
        "utf8",
      ),
    ).toContain("ContextFragmentSource");
    // Reads every workspace source: CI's integration (worker) jobs run it
    // several times slower than a dev machine, past bun's 5 s default.
  }, 60_000);

  test("G1 catches a reader named by import, namespace, type or a deep path however written, in any workspace package or a sibling of the implementation, and lets the assembler, declarations, implementations, a composition root, tests and comments through", async () => {
    expect(
      await inFixture(
        {
          "package.json": JSON.stringify({
            workspaces: ["apps/*", "packages/*", "packages/adapters/chat/*"],
          }),
          "apps/api/package.json": manifestOf("@werft-ai/api"),
          "apps/control-host/package.json": manifestOf(
            "@werft-ai/control-host",
          ),
          "packages/db/package.json": manifestOf("@werft-ai/db"),
          "packages/platform/package.json": manifestOf("@werft-ai/platform"),
          "packages/adapters/chat/slack/package.json": manifestOf(
            "@werft-ai/chat-slack",
          ),
          "packages/platform/src/conversations/context-assembler.ts":
            'import type { ContextFragmentSource } from "../ports/context-fragment-source.ts";\nexport type S = ContextFragmentSource;\n',
          "packages/platform/src/conversations/ports/channel-summary-store.ts":
            "export interface ChannelSummaryStore { read(): void }\n",
          "packages/db/src/conversations/context-fragments.ts":
            'import { createPostgresChannelSummaryStore } from "./channel-summaries.ts";\nexport function createPostgresContextFragmentSource() { return createPostgresChannelSummaryStore; }\n',
          "packages/db/src/conversations/index.ts":
            'export { dropChannelSummaryLinesOf } from "./channel-summaries.ts";\n',
          "packages/db/src/index.ts":
            'export * from "./conversations/context-fragments.ts";\n',
          "apps/control-host/src/slack/main.ts":
            'import { createPostgresChannelSummaryStore } from "@werft-ai/db";\nexport const s = createPostgresChannelSummaryStore;\n',
          "packages/db/src/testing/fixture.ts":
            'import { createPostgresChannelSummaryStore } from "../conversations/channel-summaries.ts";\nexport const f = createPostgresChannelSummaryStore;\n',
          "packages/platform/src/sessions/reply.test.ts":
            'import type { ChannelSummaryStore } from "../conversations/ports/channel-summary-store.ts";\nexport type T = ChannelSummaryStore;\n',
          "packages/platform/src/sessions/reply.ts":
            'import type { ChannelSummaryStore } from "../conversations/ports/channel-summary-store.ts";\nexport type T = ChannelSummaryStore;\n',
          "packages/db/src/conversations/sibling.ts":
            'import { createPostgresContextFragmentSource } from "./context-fragments.ts";\nexport const again = createPostgresContextFragmentSource;\n',
          "packages/adapters/chat/slack/src/peek.ts":
            'import { createPostgresChannelSummaryStore } from "@werft-ai/db";\nexport const s = createPostgresChannelSummaryStore;\n',
          "apps/api/src/routes/summary.ts":
            'import * as db from "@werft-ai/db";\nexport const s = db.createPostgresContextFragmentSource;\n',
          "packages/db/src/surface/deep.ts":
            'export * from "../conversations/./context-fragments.ts";\n',
          "packages/db/src/surface/up.ts":
            'export * from "../surface/../conversations/channel-summaries";\n',
          "apps/api/src/routes/lazy.ts":
            'export const load = () => import("@werft-ai/db/src/conversations/channel-summaries.ts");\n',
          "apps/api/src/routes/clean.ts":
            "// ChannelSummaryStore is read by the assembler only.\nexport const note = 'context-fragments';\n",
        },
        contextFragmentReaders,
      ),
    ).toEqual([
      "apps/api/src/routes/lazy.ts -> @werft-ai/db/src/conversations/channel-summaries.ts",
      "apps/api/src/routes/summary.ts -> createPostgresContextFragmentSource",
      "packages/adapters/chat/slack/src/peek.ts -> createPostgresChannelSummaryStore",
      "packages/db/src/conversations/sibling.ts -> ./context-fragments.ts",
      "packages/db/src/conversations/sibling.ts -> createPostgresContextFragmentSource",
      "packages/db/src/surface/deep.ts -> ../conversations/./context-fragments.ts",
      "packages/db/src/surface/up.ts -> ../surface/../conversations/channel-summaries",
      "packages/platform/src/sessions/reply.ts -> ChannelSummaryStore",
    ]);
  });

  test("A2: platform and db domains reach each other only through ports/ or index.ts, and the pairs only shrink", async () => {
    expect(
      baselineRatchet(
        "A2",
        tally(await crossDomainImports(root)),
        baselineCounts("crossDomainImports"),
      ),
    ).toEqual([]);
  });

  test("A2: the shared platform ports/ holds only the ports it lists", async () => {
    const shared = join(platformSrc(root), "ports");
    expect(
      (await productSourcesIn(shared)).map((file) =>
        slashed(relative(shared, file)),
      ),
    ).toEqual(SHARED_PLATFORM_PORTS);
  });

  test("A2 catches another domain's internals, from a platform or db domain or the shared ports/, but not its ports/, its index.ts or the shared dirs", async () => {
    expect(
      await inFixture(
        {
          [platformFile("alpha/service.ts")]: [
            'import "../beta/policy.ts";',
            'import type { T } from "../beta/policy.ts";',
            'import "../beta/deep/inner.ts";',
            'import "../beta/ports/store.ts";',
            'import "../beta";',
            'import "../ports/shared.ts";',
            'import "./local.ts";',
          ].join("\n"),
          [platformFile("alpha/service.test.ts")]:
            'import "../beta/policy.ts";',
          [platformFile("alpha/local.ts")]: stub,
          [platformFile("beta/policy.ts")]: stub,
          [platformFile("beta/deep/inner.ts")]: stub,
          [platformFile("beta/ports/store.ts")]: stub,
          [platformFile("beta/index.ts")]: stub,
          [platformFile("ports/shared.ts")]: [
            'import "../beta/policy.ts";',
            'import "../beta/ports/store.ts";',
            'import "../beta/index.ts";',
            'import "./other.ts";',
          ].join("\n"),
          [platformFile("ports/other.ts")]: stub,
          [platformFile("testing/fake.ts")]: 'import "../beta/policy.ts";',
          "packages/db/src/alpha/store.ts": [
            'import "../beta/inner.ts";',
            'import "../beta/index.ts";',
            'import "../shared.ts";',
          ].join("\n"),
          "packages/db/src/beta/inner.ts": stub,
          "packages/db/src/beta/index.ts": stub,
          "packages/db/src/shared.ts": 'import "./beta/inner.ts";',
        },
        crossDomainImports,
      ),
    ).toEqual([
      "alpha/service.ts -> beta/deep/inner.ts",
      "alpha/service.ts -> beta/policy.ts",
      "packages/db/src/alpha/store.ts -> beta/inner.ts",
      "ports/shared.ts -> beta/policy.ts",
    ]);
  });

  test("the API wires verified installation webhooks to the GitHub credential registry", async () => {
    const server = await Bun.file(
      join(root, "apps/control-host/src/api/server.ts"),
    ).text();
    expect(server).toMatch(
      /wireGitHubWebhook\(\{[^}]*?installationChanged:\s*registeredGitHub\.installationChanged,/,
    );
  });

  test("the image and worker assembly install the engine guard and close the credential relay", async () => {
    const [image, composition] = await Promise.all([
      Bun.file(join(root, "apps/worker/Dockerfile")).text(),
      Bun.file(join(root, "apps/worker/src/composition.ts")).text(),
    ]);
    expect(image).toMatch(
      /COPY --from=engine-guard .+\/usr\/local\/lib\/werft-engine-guard\.so/,
    );
    expect(image).toContain(
      "ENV WERFT_ENGINE_GUARD=/usr/local/lib/werft-engine-guard.so",
    );
    expect(composition).toMatch(
      /closeCredentialRelay:\s*credentialRelay\.stop,/,
    );
  });

  test("db sessions and its Wache folders meet only at index.ts: Wache reaches sessions through sessions/index.ts, sessions imports no surface or conversations file, and only index.ts puts a Wache part with a session factory", async () => {
    expect(await dbSessionSurfaceSeams(root)).toEqual([]);
  });

  test("the db sessions seam catches a Wache import of a sessions internal, a sessions import of surface or conversations, and a Wache part imported outside index.ts, and leaves sessions/index.ts, tests and testing/ alone", async () => {
    expect(
      await inFixture(
        {
          "packages/db/src/surface/caller.ts": [
            'import { stopSessionsWork } from "../sessions/index.ts";',
            'import { stopSession } from "../sessions/emergency-stop.ts";',
            'import { type SessionStopParticipation } from "../sessions";',
          ].join("\n"),
          "packages/db/src/conversations/reader.ts":
            'import { closeAtomic } from "../sessions/close-control.ts";',
          "packages/db/src/conversations/index.ts":
            'export { conversationSessionSourceParticipation } from "./session-source-participation.ts";',
          "packages/db/src/conversations/session-source-participation.ts":
            "export const conversationSessionSourceParticipation = {};",
          "packages/db/src/surface/outbox.ts":
            'import { conversationSessionSourceParticipation } from "../conversations/index.ts";',
          "packages/db/src/sessions/reader.ts":
            'import { servedTitle } from "../conversations/index.ts";',
          "packages/db/src/usage/reader.ts":
            'import { conversationSessionSourceParticipation } from "../conversations/index.ts";',
          "packages/db/src/sessions/index.ts": stub,
          "packages/db/src/sessions/emergency-stop.ts":
            'import { slackSessionStopParticipation } from "../surface/channel-stop.ts";',
          "packages/db/src/sessions/close-control.ts": stub,
          "packages/db/src/sessions/close-control.test.ts":
            'import "../surface/channel-stop.ts";',
          "packages/db/src/surface/channel-stop.ts":
            "export const slackSessionStopParticipation = {};",
          "packages/db/src/access-control/bindings.ts":
            'export { slackSessionStopParticipation } from "../surface/channel-stop.ts";',
          "packages/db/src/testing/fixture.ts": [
            'import { slackSessionStopParticipation } from "../surface/channel-stop.ts";',
            'import "../sessions/close-control.ts";',
          ].join("\n"),
          "packages/db/src/index.ts":
            'import { slackSessionStopParticipation } from "./surface/channel-stop.ts";',
        },
        dbSessionSurfaceSeams,
      ),
    ).toEqual([
      "Wache to a sessions internal: conversations/reader.ts -> sessions/close-control.ts",
      "Wache to a sessions internal: surface/caller.ts -> sessions/emergency-stop.ts",
      "a Wache part outside index.ts: access-control/bindings.ts -> slackSessionStopParticipation",
      "a Wache part outside index.ts: sessions/emergency-stop.ts -> slackSessionStopParticipation",
      "a Wache part outside index.ts: usage/reader.ts -> conversationSessionSourceParticipation",
      "sessions to conversations: sessions/reader.ts -> conversations/index.ts",
      "sessions to surface: sessions/emergency-stop.ts -> surface/channel-stop.ts",
    ]);
  });

  test("L1: Kiel to Wache and side module to either layer import pairs only shrink", async () => {
    const { kiel, side, lotse } = await layerImports(root);
    expect(lotse).toEqual([]);
    expect(
      baselineRatchet("L1", tally(kiel), baselineCounts("kielToWacheImports")),
    ).toEqual([]);
    expect(
      baselineRatchet("L1", tally(side), baselineCounts("sideToLayerImports")),
    ).toEqual([]);
    // TypeScript resolves every name in a few hundred files.
  }, 60_000);

  test("L1 catches Kiel and side modules importing Lotse, and Lotse importing Wache, and leaves Wache to Lotse and Lotse to Kiel alone", async () => {
    const found = await inFixture(
      {
        "docs/architecture/modules.md": [
          "<!-- domains:begin -->",
          "| `access-control` | Musterrolle |",
          "| `sessions` | Kiel |",
          "| `handoffs` | Lotse |",
          "| `surface` | Wache |",
          "<!-- domains:end -->",
        ].join("\n"),
        [platformFile("sessions/start.ts")]: 'import "../handoffs/rules.ts";',
        [platformFile("sessions/ports/part.ts")]: stub,
        [platformFile("access-control/rules.ts")]:
          'import "../handoffs/rules.ts";',
        [platformFile("handoffs/rules.ts")]: [
          'import "../sessions/ports/part.ts";',
          'import "../access-control/rules.ts";',
          'import "../surface/line.ts";',
        ].join("\n"),
        [platformFile("surface/line.ts")]: 'import "../handoffs/rules.ts";',
      },
      layerImports,
    );
    expect(found).toEqual({
      kiel: [
        "packages/platform/src/sessions/start.ts -> packages/platform/src/handoffs/rules.ts",
      ],
      side: [
        "packages/platform/src/access-control/rules.ts -> packages/platform/src/handoffs/rules.ts",
      ],
      lotse: [
        "packages/platform/src/handoffs/rules.ts -> packages/platform/src/surface/line.ts",
      ],
    });
  });

  test("L1 catches side modules importing Kiel or Wache, including types and ports", async () => {
    const { side } = await inFixture(
      {
        "docs/architecture/modules.md": [
          "<!-- domains:begin -->",
          "| `agents` | Kollegium |",
          "| `access-control` | Musterrolle |",
          "| `extensions` | Takelage |",
          "| `memory` | Logbuch |",
          "| `sessions` | Kiel |",
          "| `surface` | Wache |",
          "| `github` | 걸침 |",
          "| `ports` | 공용 |",
          "<!-- domains:end -->",
        ].join("\n"),
        [platformFile("sessions/ports/store.ts")]: "export type Store = {};",
        [platformFile("surface/events.ts")]: "export const event = 1;",
        [platformFile("index.ts")]: 'export * from "./surface/events.ts";',
        [platformFile("access-control/rules.ts")]:
          'import type { Store } from "../sessions/ports/store.ts";',
        [platformFile("agents/agent.ts")]: [
          'import { event } from "../index.ts";',
          'import "../memory/read.ts";',
          'import "../github/settings.ts";',
          'import "../ports/shared.ts";',
        ].join("\n"),
        [platformFile("extensions/load.ts")]: "await import(name);",
        [platformFile("memory/read.ts")]:
          'import "../../../../apps/worker/src/main.ts";',
        [platformFile("memory/read.test.ts")]: 'import "../surface/events.ts";',
        [platformFile("github/settings.ts")]: 'import "../surface/events.ts";',
        [platformFile("ports/shared.ts")]: stub,
        "apps/worker/src/main.ts": stub,
      },
      layerImports,
    );
    expect(side).toEqual([
      "packages/platform/src/access-control/rules.ts -> packages/platform/src/sessions/ports/store.ts",
      "packages/platform/src/agents/agent.ts -> packages/platform/src/surface/events.ts",
      "packages/platform/src/extensions/load.ts -> (computed specifier)",
      "packages/platform/src/memory/read.ts -> apps/worker/src/main.ts",
    ]);
  });

  test("L1 catches a Kiel domain importing a Wache domain's internals, ports/ or index.ts, in each layer, across packages, through a package entry and by a computed path, and leaves Wache to Kiel, 걸침, shared folders and tests alone", async () => {
    const map = [
      "<!-- domains:begin -->",
      "| 도메인 폴더 | 모듈 | 있는 코드 층 | 비고 |",
      "| --- | --- | --- | --- |",
      "| `sessions` | Kiel | contracts · platform · db |  |",
      "| `access-control` | Musterrolle | db |  |",
      "| `conversations` | Wache | platform · db |  |",
      "| `surface` | Wache | contracts |  |",
      "| `github` | 걸침 | db |  |",
      "| `ports` | 공용 | platform |  |",
      "<!-- domains:end -->",
      "",
    ].join("\r\n");
    expect(
      await inFixture(
        {
          "docs/architecture/modules.md": map,
          "packages/contracts/src/sessions/session.ts":
            'import "../surface/binding.ts";',
          "packages/contracts/src/surface/binding.ts": stub,
          [platformFile("sessions/service.ts")]: [
            'import "../conversations/ports/store.ts";',
            'import "../conversations/index.ts";',
            'import "../ports/shared.ts";',
          ].join("\n"),
          [platformFile("sessions/service.test.ts")]:
            'import "../conversations/inner.ts";',
          [platformFile("conversations/ports/store.ts")]: stub,
          [platformFile("conversations/inner.ts")]:
            'import "../sessions/service.ts";',
          "packages/db/src/sessions/store.ts": [
            'import "../conversations/inner.ts";',
            'import type { T } from "../conversations/inner.ts";',
          ].join("\n"),
          "packages/db/src/conversations/inner.ts": stub,
          "packages/db/src/access-control/rules.ts":
            'import "../conversations/inner.ts";',
          "packages/db/src/github/settings.ts":
            'import "../conversations/inner.ts";',
          "packages/db/src/top.ts": 'import "./conversations/inner.ts";',
          "packages/platform/package.json": JSON.stringify({
            name: "@werft-ai/platform",
            exports: {
              ".": "./src/index.ts",
              "./heading": "./src/heading.ts",
              "./forwarded": "./src/forwarded.ts",
            },
          }),
          "packages/contracts/package.json": JSON.stringify({
            name: "@werft-ai/contracts",
            exports: { ".": "./src/index.ts" },
          }),
          "packages/contracts/src/index.ts":
            'export { card } from "./surface/card.ts";',
          "packages/contracts/src/surface/card.ts": "export const card = 1;",
          // The star comes first; the explicit export still wins.
          [platformFile("index.ts")]: [
            'export * from "./ports/shared.ts";',
            'export { sourceOf } from "./conversations/index.ts";',
            'export { card } from "@werft-ai/contracts";',
            'export { bound } from "./conversations/bound.ts";',
            'export { default } from "./conversations/heading.ts";',
          ].join("\n"),
          [platformFile("heading.ts")]:
            'export { default } from "./conversations/heading.ts";',
          [platformFile("conversations/heading.ts")]:
            "export default function heading() {}",
          [platformFile("conversations/index.ts")]:
            'export { sourceOf } from "./source.ts";',
          [platformFile("conversations/source.ts")]:
            "export function sourceOf() {}",
          [platformFile("ports/shared.ts")]: [
            'import "../conversations/inner.ts";',
            "export const shared = 1;",
            "export const sourceOf = 2;",
          ].join("\n"),
          "packages/db/src/sessions/entry.ts":
            'import { shared, sourceOf } from "@werft-ai/platform";',
          "packages/db/src/sessions/card.ts":
            'import { card } from "@werft-ai/platform";',
          "packages/db/src/sessions/heading.ts":
            'import heading from "@werft-ai/platform/heading";',
          "packages/db/src/sessions/space.ts": [
            'import * as platform from "@werft-ai/platform";',
            "platform.sourceOf();",
          ].join("\n"),
          "packages/db/src/sessions/destructured.ts":
            'const { sourceOf } = await import("@werft-ai/platform");',
          "packages/db/src/sessions/typeof.ts":
            'type Source = typeof import("@werft-ai/platform").sourceOf;',
          "packages/db/src/sessions/stored.ts": [
            'const loaded = await import("@werft-ai/platform");',
            "loaded.sourceOf();",
          ].join("\n"),
          "packages/db/src/sessions/indexed.ts": [
            'import * as platform from "@werft-ai/platform";',
            'platform["sourceOf"]();',
          ].join("\n"),
          "packages/db/src/sessions/unpacked.ts": [
            'import * as platform from "@werft-ai/platform";',
            "const { sourceOf } = platform;",
          ].join("\n"),
          // A parameter named like the namespace is not the package.
          "packages/db/src/sessions/shadowed.ts": [
            'import * as platform from "@werft-ai/platform";',
            "export const run = (platform: { sourceOf(): void }) => platform.sourceOf();",
            "platform.shared;",
          ].join("\n"),
          "packages/db/src/sessions/forwarded.ts":
            'import forwarded from "@werft-ai/platform/forwarded";',
          [platformFile("forwarded.ts")]: [
            'import { sourceOf } from "./conversations/index.ts";',
            "export default sourceOf;",
          ].join("\n"),
          // Each file is a module: the two `loaded` do not merge.
          "packages/db/src/sessions/stored-twice.ts": [
            'const loaded = await import("@werft-ai/contracts");',
            "loaded.card;",
          ].join("\n"),
          "packages/db/src/sessions/quoted.ts": [
            'import * as platform from "@werft-ai/platform";',
            'const { "sourceOf": quoted } = platform;',
          ].join("\n"),
          "packages/db/src/sessions/assigned.ts": [
            'import * as platform from "@werft-ai/platform";',
            "let late: unknown;",
            "({ sourceOf: late } = platform);",
          ].join("\n"),
          [platformFile("conversations/bound.ts")]:
            "export const { bound } = { bound: 1 };",
          "packages/db/src/sessions/bound.ts":
            'import { bound } from "@werft-ai/platform";',
          "packages/db/src/sessions/star.ts":
            'export * from "@werft-ai/platform";',
          "packages/db/src/sessions/star-space.ts":
            'export * as contracts from "@werft-ai/contracts";',
          "packages/db/src/sessions/star-whole.ts":
            'export * as platform from "@werft-ai/platform";',
          // A method or a parameter named require loads nothing.
          "packages/db/src/sessions/registry.ts": [
            "export const pick = (registry: { require(kind: string): void }, kind: string) => registry.require(kind);",
            'export const local = (require: (path: string) => void) => require("../conversations/inner.ts");',
          ].join("\n"),
          "packages/db/src/sessions/js.ts": [
            'import "../conversations/inner.js";',
            'import "../conversations/missing.ts";',
          ].join("\n"),
          "packages/db/src/sessions/paren.ts":
            '(require)("../conversations/inner.ts");',
          "packages/db/src/sessions/reach.ts":
            'import "../../../platform/src/conversations/inner.ts";',
          "packages/db/src/sessions/lazy.ts": [
            'const name = "../conversations/inner.ts";',
            "await import(name);",
            'module.require("../surface/inner.ts");',
          ].join("\n"),
          "packages/db/src/sessions/typed.ts":
            'import type { T } from "../conversations/typed.ts";',
          "packages/db/src/conversations/typed.ts": stub,
          "packages/db/src/surface/inner.ts": stub,
        },
        async (repo) => (await layerImports(repo)).kiel,
      ),
    ).toEqual([
      "packages/contracts/src/sessions/session.ts -> packages/contracts/src/surface/binding.ts",
      "packages/db/src/sessions/assigned.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/bound.ts -> packages/platform/src/conversations/bound.ts",
      "packages/db/src/sessions/card.ts -> packages/contracts/src/surface/card.ts",
      "packages/db/src/sessions/destructured.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/entry.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/forwarded.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/heading.ts -> packages/platform/src/conversations/heading.ts",
      "packages/db/src/sessions/indexed.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/js.ts -> packages/db/src/conversations/inner.ts",
      "packages/db/src/sessions/lazy.ts -> (computed specifier)",
      "packages/db/src/sessions/lazy.ts -> packages/db/src/surface/inner.ts",
      "packages/db/src/sessions/paren.ts -> packages/db/src/conversations/inner.ts",
      "packages/db/src/sessions/quoted.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/reach.ts -> packages/platform/src/conversations/inner.ts",
      "packages/db/src/sessions/space.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/star-space.ts -> packages/contracts/src/surface/card.ts",
      "packages/db/src/sessions/star-whole.ts -> packages/contracts/src/surface/card.ts",
      "packages/db/src/sessions/star-whole.ts -> packages/platform/src/conversations/bound.ts",
      "packages/db/src/sessions/star-whole.ts -> packages/platform/src/conversations/heading.ts",
      "packages/db/src/sessions/star-whole.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/star.ts -> packages/contracts/src/surface/card.ts",
      "packages/db/src/sessions/star.ts -> packages/platform/src/conversations/bound.ts",
      "packages/db/src/sessions/star.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/store.ts -> packages/db/src/conversations/inner.ts",
      "packages/db/src/sessions/stored-twice.ts -> packages/contracts/src/surface/card.ts",
      "packages/db/src/sessions/stored.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/typed.ts -> packages/db/src/conversations/typed.ts",
      "packages/db/src/sessions/typeof.ts -> packages/platform/src/conversations/source.ts",
      "packages/db/src/sessions/unpacked.ts -> packages/platform/src/conversations/source.ts",
      "packages/platform/src/sessions/service.ts -> packages/platform/src/conversations/index.ts",
      "packages/platform/src/sessions/service.ts -> packages/platform/src/conversations/ports/store.ts",
    ]);
  });

  test("L1 reads no tsconfig alias: the contracts, platform, db, control-host and worker tsconfigs set no paths or baseUrl", () => {
    expect(tsconfigAliases(root)).toEqual([]);
  });

  test("the tsconfig alias check sees paths through extends, a baseUrl and a build tsconfig, and leaves a plain one alone", async () => {
    expect(
      await inFixture(
        {
          "tsconfig.base.json": JSON.stringify({
            compilerOptions: {
              paths: { "#conv/*": ["../platform/src/conversations/*"] },
            },
          }),
          "packages/db/tsconfig.json": JSON.stringify({
            extends: "../../tsconfig.base.json",
          }),
          "packages/platform/tsconfig.json": [
            "{",
            "  // a comment, as tsconfig allows",
            '  "compilerOptions": { "baseUrl": "." }',
            "}",
          ].join("\n"),
          "packages/contracts/tsconfig.json": JSON.stringify({
            compilerOptions: { strict: true },
          }),
          "packages/contracts/tsconfig.build.json": JSON.stringify({
            extends: "./tsconfig.json",
            compilerOptions: { paths: { "@werft-ai/platform": ["../x.ts"] } },
          }),
          "apps/control-host/tsconfig.json": JSON.stringify({
            compilerOptions: { paths: { "#conv/*": ["./src/*"] } },
          }),
          "apps/worker/tsconfig.json": JSON.stringify({
            compilerOptions: { baseUrl: "." },
          }),
          "packages/contracts/src/tsconfig.json": JSON.stringify({
            compilerOptions: { paths: { "#nested/*": ["./*"] } },
          }),
        },
        async (repo) => tsconfigAliases(repo),
      ),
    ).toEqual([
      "packages/contracts/tsconfig.build.json",
      "packages/platform/tsconfig.json",
      "packages/db/tsconfig.json",
      "apps/control-host/tsconfig.json",
      "apps/worker/tsconfig.json",
    ]);
  });

  test("L1 catches a Kiel route domain and apps/worker importing a Wache domain, a Wache route domain included, and leaves routes outside a domain folder, 걸침 routes, Wache routes and tests alone", async () => {
    const reach = (up: string) =>
      `import "${up}packages/db/src/surface/inner.ts";`;
    const route = reach("../../../../../../");
    expect(
      await inFixture(
        {
          "docs/architecture/modules.md": [
            "<!-- domains:begin -->",
            "| `workers` | Kiel | platform · route |  |",
            "| `surface` | Wache | db · route |  |",
            "| `github` | 걸침 | route |  |",
            "<!-- domains:end -->",
          ].join("\n"),
          "packages/db/src/surface/inner.ts": stub,
          "apps/control-host/src/api/routes/workers/internal.ts": [
            route,
            'import "../surface/slack.ts";',
          ].join("\n"),
          "apps/control-host/src/api/routes/workers/internal.test.ts": route,
          "apps/control-host/src/api/routes/surface/slack.ts": route,
          "apps/control-host/src/api/routes/github/app.ts": route,
          "apps/control-host/src/api/routes/errors.ts":
            reach("../../../../../"),
          "apps/worker/src/main.ts": reach("../../../"),
          "apps/worker/src/conversation/tools.ts": reach("../../../../"),
          "apps/worker/src/conversation/tools.test.ts": reach("../../../../"),
        },
        async (repo) => (await layerImports(repo)).kiel,
      ),
    ).toEqual([
      "apps/control-host/src/api/routes/workers/internal.ts -> apps/control-host/src/api/routes/surface/slack.ts",
      "apps/control-host/src/api/routes/workers/internal.ts -> packages/db/src/surface/inner.ts",
      "apps/worker/src/conversation/tools.ts -> packages/db/src/surface/inner.ts",
      "apps/worker/src/main.ts -> packages/db/src/surface/inner.ts",
    ]);
  });

  test("L1 refuses a map whose domain table it cannot read", async () => {
    await expect(
      inFixture(
        { "docs/architecture/modules.md": "# 모듈 지도\n" },
        layerImports,
      ),
    ).rejects.toThrow("names no Kiel or no Wache folder");
  });

  test("only the product source files tests/architecture.baseline.ts lists sit directly under packages/db/src, where A2 does not read", async () => {
    expect(await unlistedDbRootFiles(root, dbRootFiles)).toEqual([]);
  });

  test("the db top-level check catches an unlisted file and a listed one that is gone, and skips tests and domain folders", async () => {
    expect(
      await inFixture(
        {
          "packages/db/src/index.ts": stub,
          "packages/db/src/loose.ts": stub,
          "packages/db/src/loose.test.ts": stub,
          "packages/db/src/alpha/store.ts": stub,
        },
        (repo) =>
          unlistedDbRootFiles(repo, [
            "packages/db/src/index.ts",
            "packages/db/src/gone.ts",
          ]),
      ),
    ).toEqual([
      "packages/db/src/gone.ts (listed, gone)",
      "packages/db/src/loose.ts",
    ]);
  });

  // A path that lends a credential by who asked calls the one judge. Beside it
  // a turn's requester is read by the memory folder, which judges a turn as it
  // is handed out, and for an approval, which judges the whole session. A new
  // path adds its file to the first list.
  test("who asked for an attempt's turns is read in one place and judged by one function", async () => {
    const callers = async (name: string) => {
      const found: string[] = [];
      for (const directory of await workspacePackages()) {
        for (const file of await sourceFiles(join(directory, "src"))) {
          const text = await readFile(file, "utf8");
          if (text.includes(`${name}(`)) {
            found.push(slashed(relative(root, file)));
          }
        }
      }
      return found.sort();
    };
    expect(await callers("attemptRequesterRefusal")).toEqual([
      "packages/db/src/github/mcp-egress.ts",
      "packages/db/src/sessions/workspace-stamp.ts",
      "packages/db/src/waits/wait-arm.ts",
      "packages/platform/src/access-control/attempt-requesters.ts",
      "packages/platform/src/access-control/use/mcp-connection.ts",
      "packages/platform/src/extensions/api-connections/request-service.ts",
      // Lends nothing: names a folder only where a call would be served.
      "packages/platform/src/workers/mcp-egress/document-places.ts",
    ]);
    expect(await callers("turnRequesterKindOf")).toEqual([
      "packages/db/src/access-control/guest-work.ts",
      "packages/db/src/sessions/attempt-requesters.ts",
      "packages/db/src/sessions/cut-turn-retry.ts",
    ]);
    expect(await callers("requesterSlackKindOf")).toEqual([
      "packages/db/src/sessions/attempt-requesters.ts",
      // Lends nothing: names an instruction's sender in an audit read.
      "packages/db/src/sessions/audit-reads.ts",
      // Lends nothing: who reads a line in the thread, for its words.
      "packages/db/src/surface/wait-notices.ts",
    ]);
    // Whether the agent may carry on by itself: the same file's answer.
    expect(await callers("carryingOnNeedsPerson")).toEqual([
      "packages/db/src/sessions/attempt-requesters.ts",
      "packages/db/src/surface/connection-wait-rule.ts",
      "packages/db/src/waits/wait-arm.ts",
      "packages/db/src/waits/wait-wakes.ts",
    ]);
    expect(await callers("creditedRequesterKindOf")).toEqual([
      "packages/db/src/conversations/turn-voices.ts",
      // Lends nothing: what a session not opened yet would read.
      "packages/db/src/conversations/web-task-drafts.ts",
      "packages/db/src/sessions/attempt-requesters.ts",
      // Lends nothing: what someone who asks for a memory is told.
      "packages/db/src/sessions/memory-turns.ts",
      // Lends nothing: what is kept of who called for a turn to be emptied.
      "packages/db/src/sessions/unknown-callers.ts",
    ]);
  });

  // What signs a call in to a connected MCP server is handed to the module that
  // chooses the connection, and to nothing else that makes calls.
  test("what opens an MCP connection is handed to one module, where the connection is chosen", async () => {
    const named: string[] = [];
    for (const directory of await workspacePackages()) {
      for (const file of await sourceFiles(join(directory, "src"))) {
        const path = slashed(relative(root, file));
        // Connecting a server, and reading its tools and folders as it is set.
        if (path.startsWith("packages/platform/src/extensions/mcp/")) continue;
        if (/\bcredentialFor\b/.test(await readFile(file, "utf8"))) {
          named.push(path);
        }
      }
    }
    expect(named.sort()).toEqual([
      // A monitoring destination's own credential.
      "apps/control-host/src/monitoring/service.ts",
      "apps/control-host/src/wiring/workspace-mcp.ts",
      // The GitHub App's.
      "packages/adapters/forge/github/src/forge-github.ts",
      "packages/adapters/forge/github/src/installation-credentials.ts",
      // A test fixture's gateway.
      "packages/db/src/testing/assistant-calls.ts",
      "packages/platform/src/access-control/use/mcp-connection.ts",
    ]);
  });

  test("A3: no ports/ file imports from tools/", async () => {
    expect(await portsImportingTools(root)).toEqual([]);
  });

  test("A3 catches a port importing tools/ and leaves other imports of tools/ alone", async () => {
    expect(
      await inFixture(
        {
          [platformFile("gamma/ports/store.ts")]:
            'import "../tools/registry.ts";\nimport "../service/svc.ts";',
          [platformFile("gamma/service/svc.ts")]:
            'import "../tools/registry.ts";',
          [platformFile("gamma/tools/registry.ts")]: stub,
        },
        portsImportingTools,
      ),
    ).toEqual(["gamma/ports/store.ts -> gamma/tools/registry.ts"]);
  });

  test("A4: contracts holds no class, async function or handler beyond the baseline", async () => {
    expect(
      baselineRatchet(
        "A4",
        await contractsBehaviour(root),
        baselineCounts("contractsBehaviour"),
      ),
    ).toEqual([]);
  });

  test("A4 counts a class, async code and a handler-named export, and skips types and tests", async () => {
    const src = "packages/contracts/src/api";
    expect(
      await inFixture(
        {
          [`${src}/bad.ts`]: [
            "export class Thing {}",
            "export const handleEvent = () => 1;",
            "export async function load() { return await Promise.resolve(1); }",
            "export type EventHandler = () => void;",
            "export const data = { handler: 1 };",
            'export const OtherHandler = "event-handler";',
            "export type { handleTyped };",
            "function handleTyped() {}",
            "export const handleWrapped = (() => 1);",
            'const handleLater = () => console.log("x");',
            "export { handleLater };",
          ].join("\n"),
          [`${src}/bad.test.ts`]: "export class InATest {}",
          [`${src}/ok.ts`]: "export const A = 1;\nexport const f = () => A;",
        },
        contractsBehaviour,
      ),
    ).toEqual({
      "api/bad.ts class": 1,
      "api/bad.ts async": 2,
      "api/bad.ts handler": 3,
    });
  });

  test("E2: no error class extends Error itself beyond the baseline", async () => {
    expect(
      baselineRatchet(
        "E2",
        await plainErrorClasses(root),
        baselineCounts("plainErrorClasses"),
      ),
    ).toEqual([]);
  }, 60_000);

  test("E2 counts a class that extends Error, and skips AppError's file, its subclasses, tests and testing helpers", async () => {
    const workspace = JSON.stringify({ workspaces: ["packages/*"] });
    expect(
      await inFixture(
        {
          "package.json": workspace,
          "packages/a/package.json": manifestOf("a"),
          "packages/a/src/bad.ts": [
            "export class GoneError extends Error {}",
            "export const Late = class extends Error {};",
            "export class Kept extends AppError {}",
            "export class Typed extends TypeError {}",
          ].join("\n"),
          "packages/a/src/bad.test.ts": "class InATest extends Error {}",
          "packages/a/src/testing/fake.ts": "class Fake extends Error {}",
          "packages/runtime-core/package.json": manifestOf("runtime-core"),
          "packages/runtime-core/src/app-error.ts":
            "export class AppError extends Error {}",
          "packages/testkit/package.json": manifestOf("testkit"),
          "packages/testkit/src/kit.ts": "class Kit extends Error {}",
        },
        plainErrorClasses,
      ),
    ).toEqual({ "packages/a/src/bad.ts": 2 });
  });

  test("E2: an error class with a kind has a code too, but for the ones listed", async () => {
    expect(await uncodedErrorClasses(root)).toEqual(UNCODED_ERROR_CLASSES);
  }, 60_000);

  test("E2: each error class has the code listed for it", async () => {
    expect(await classErrorCodes(root)).toEqual(CLASS_ERROR_CODES);
  }, 60_000);

  test("E2 names a class that extends AppError or OutsideError, and not one with a code", async () => {
    expect(
      await inFixture(
        {
          "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
          "packages/a/package.json": manifestOf("a"),
          "packages/a/src/bad.ts": [
            "export class Kinded extends AppError {}",
            "export class Away extends OutsideError {}",
            "export class Coded extends CodedError {}",
          ].join("\n"),
        },
        uncodedErrorClasses,
      ),
    ).toEqual(["packages/a/src/bad.ts Away", "packages/a/src/bad.ts Kinded"]);
  });

  test("E3: no HTTP answer writes its status as a number beyond the baseline", async () => {
    expect(
      baselineRatchet(
        "E3",
        await numberedStatuses(root),
        baselineCounts("numberedStatuses"),
      ),
    ).toEqual([]);
  }, 60_000);

  test("E3 counts an HTTP or worker gateway answer built with a number, not one built from a variable, tests or testing helpers", async () => {
    const workspace = JSON.stringify({ workspaces: ["packages/*"] });
    expect(
      await inFixture(
        {
          "package.json": workspace,
          "packages/a/package.json": manifestOf("a"),
          "packages/a/src/route.ts": [
            'throw new ApiHttpError(404, "NOT_FOUND", "gone");',
            'throw new WorkerGatewayError(409, "LEASE_EXPIRED", "late");',
            'throw new ApiHttpError(status, "NOT_FOUND", "gone");',
            'throw new SessionServiceError("NOT_FOUND", "gone");',
            'throw new ApiHttpError(f ? 404 : 409, "NOT_FOUND", "gone");',
          ].join("\n"),
          "packages/a/src/route.test.ts":
            'new ApiHttpError(400, "BAD_REQUEST", "x");',
          "packages/a/src/testing/fake.ts":
            'new ApiHttpError(400, "BAD_REQUEST", "x");',
        },
        numberedStatuses,
      ),
    ).toEqual({ "packages/a/src/route.ts": 3 });
  });

  test("E3 counts a conditional status only when both branches are numbers, nested ones too", async () => {
    const workspace = JSON.stringify({ workspaces: ["packages/*"] });
    expect(
      await inFixture(
        {
          "package.json": workspace,
          "packages/a/package.json": manifestOf("a"),
          "packages/a/src/route.ts": [
            'new ApiHttpError(a ? 404 : b ? 409 : 410, "X", "x");',
            'new WorkerGatewayError(a ? 403 : 503, "X", "x");',
            'new ApiHttpError(a ? 404 : status, "X", "x");',
            'new ApiHttpError(a ? status : 409, "X", "x");',
            'new ApiHttpError(a ? 404 : b ? status : 410, "X", "x");',
          ].join("\n"),
        },
        numberedStatuses,
      ),
    ).toEqual({ "packages/a/src/route.ts": 2 });
  });

  test("E2 skips only the class TxAbort in tx-abort.ts: another class there, or a TxAbort elsewhere, counts", async () => {
    const workspace = JSON.stringify({ workspaces: ["packages/*"] });
    expect(
      await inFixture(
        {
          "package.json": workspace,
          "packages/db/package.json": manifestOf("db"),
          "packages/db/src/tx-abort.ts": [
            "export class TxAbort extends Error {}",
            "export class TxAbortLike extends Error {}",
            "export class Other extends Error {}",
            "export const Late = class extends Error {};",
          ].join("\n"),
          "packages/db/src/elsewhere.ts": "class TxAbort extends Error {}",
          "packages/other/package.json": manifestOf("other"),
          "packages/other/src/tx-abort.ts":
            "export class TxAbort extends Error {}",
        },
        plainErrorClasses,
      ),
    ).toEqual({
      "packages/db/src/tx-abort.ts": 3,
      "packages/db/src/elsewhere.ts": 1,
      "packages/other/src/tx-abort.ts": 1,
    });
  });

  test("E5: no branch reads an error's message for words beyond the baseline", async () => {
    expect(
      baselineRatchet(
        "E5",
        await errorMessageSearches(root),
        baselineCounts("errorMessageSearches"),
      ),
    ).toEqual([]);
  }, 60_000);

  test("E5 counts searches of an error's message, and not of other messages, tests or testing helpers", async () => {
    const workspace = JSON.stringify({ workspaces: ["packages/*"] });
    expect(
      await inFixture(
        {
          "package.json": workspace,
          "packages/a/package.json": manifestOf("a"),
          "packages/a/src/bad.ts": [
            'if (error.message.includes("gone")) {}',
            'if (failed.message.startsWith("rate")) {}',
            "if (/too large/.test(cause.message)) {}",
            "const hit = /no (\\w+)/.exec(e.message);",
            'if (issue.message.includes("key")) {}',
            'if (error.reason === "file_size") {}',
            "if (/x/.test(error.name)) {}",
          ].join("\n"),
          "packages/a/src/bad.test.ts":
            'if (error.message.includes("gone")) {}',
          "packages/a/src/testing/fake.ts":
            'if (error.message.includes("gone")) {}',
          "packages/testkit/package.json": manifestOf("testkit"),
          "packages/testkit/src/kit.ts": 'if (error.message.includes("x")) {}',
        },
        errorMessageSearches,
      ),
    ).toEqual({ "packages/a/src/bad.ts": 4 });
  });

  test("E4: no catch drops the error it throws over beyond the baseline", async () => {
    expect(
      baselineRatchet(
        "E4",
        await rethrowsWithoutCause(root),
        baselineCounts("rethrowsWithoutCause"),
      ),
    ).toEqual([]);
  }, 60_000);

  test("E4 counts a catch's new Error without a cause, and not one with it, one outside a catch, tests or testing helpers", async () => {
    const workspace = JSON.stringify({ workspaces: ["packages/*"] });
    const bare = 'try {} catch { throw new Error("bad"); }';
    expect(
      await inFixture(
        {
          "package.json": workspace,
          "packages/a/package.json": manifestOf("a"),
          "packages/a/src/bad.ts": [
            bare,
            'try {} catch (error) { throw new Error("bad"); }',
            'try {} catch (error) { throw new Error("bad", { retry: 1 }); }',
            'try {} catch (e) { if (e) { throw new Error("bad"); } }',
            'try {} catch (error) { throw new Error("ok", { cause: error }); }',
            'try {} catch (cause) { throw new Error("ok", { cause }); }',
            'try {} catch (error) { throw new OtherError("ok"); }',
            'try {} catch { const f = () => { throw new Error("ok"); }; }',
            'throw new Error("ok");',
          ].join("\n"),
          "packages/a/src/bad.test.ts": bare,
          "packages/a/src/testing/fake.ts": bare,
          "packages/testkit/package.json": manifestOf("testkit"),
          "packages/testkit/src/kit.ts": bare,
        },
        rethrowsWithoutCause,
      ),
    ).toEqual({ "packages/a/src/bad.ts": 4 });
  });

  test("masking rules live in one file, and [REDACTED] is the one placeholder", async () => {
    expect(await maskingRuleViolations(root)).toEqual([]);
  });

  test("the masking check catches a credential shape or another placeholder outside the one file, but not in tests or testkit", async () => {
    const leak = [
      "const slack = /\\bxox[a-z]-\\w/;",
      'const marker = "<redacted>";',
      "const scheduler = `[redacted]`;",
      "const header = /^Bearer (.+)$/;",
      "const model = /\\bsk-[a-z]/;",
      "const platform = /\\b[a-z]{2,4}_x/;",
    ].join("\n");
    expect(
      await inFixture(
        {
          "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
          "packages/system/package.json": manifestOf("@werft-ai/system"),
          "packages/system/src/redaction.ts": leak,
          "packages/platform/package.json": manifestOf("@werft-ai/platform"),
          "packages/platform/src/leak.ts": leak,
          "packages/platform/src/leak.test.ts": leak,
          "packages/testkit/package.json": manifestOf("@werft-ai/testkit"),
          "packages/testkit/src/fakes.ts": leak,
        },
        maskingRuleViolations,
      ),
    ).toEqual([
      "packages/platform/src/leak.ts:1 masking rule",
      "packages/platform/src/leak.ts:2 placeholder",
      "packages/platform/src/leak.ts:3 placeholder",
      "packages/platform/src/leak.ts:5 masking rule",
      "packages/platform/src/leak.ts:6 masking rule",
    ]);
  });

  test("the log and the session events mask with the same code from system", async () => {
    const system = "@werft-ai/system";
    expect(
      await namesImported(
        join(root, "packages/system/src/log-record.ts"),
        "./redaction.ts",
      ),
    ).toEqual(expect.arrayContaining(["sanitizeFields", "sanitizeText"]));
    for (const logger of [
      "packages/observability/src/index.ts",
      "apps/worker/src/console-logger.ts",
      "apps/egress-proxy/src/logger.ts",
    ])
      expect(
        await namesImported(join(root, logger), `${system}/log-record`),
        logger,
      ).toContain("logRecord");
    expect(
      await namesImported(join(root, claudeAdapter, "src/mapper.ts"), system),
    ).toEqual([
      "countSecretShapes",
      "inOneLimit",
      "maskAnswer",
      "maskForReader",
      "maskOrWithhold",
      "redactWhole",
    ]);
    expect(
      await namesImported(join(root, platform, "src/text-checks.ts"), system),
    ).toEqual(expect.arrayContaining(["maskSecretShapes"]));
  });

  test("R2: forge and chat adapters import no other adapter, db or app", async () => {
    expect(await adapterBoundaryViolations(root)).toEqual([]);
  });

  test("R2 catches a forge or chat adapter reaching db, another adapter or an app, but not a runtime adapter", async () => {
    expect(
      await inFixture(
        {
          "packages/adapters/forge/github/package.json": JSON.stringify({
            name: "@werft-ai/forge-github",
            dependencies: {
              "@octokit/rest": "1.0.0",
              "@werft-ai/db": "workspace:*",
              "@werft-ai/platform": "workspace:*",
            },
          }),
          "packages/adapters/forge/github/src/index.ts": [
            'import "@werft-ai/platform";',
            'import "@werft-ai/db";',
            'import "@werft-ai/chat-slack";',
            'import "@werft-ai/control-host";',
            'import "@werft-ai/runtime-core";',
            'import "@octokit/rest";',
          ].join("\n"),
          "packages/adapters/chat/slack/package.json": manifestOf(
            "@werft-ai/chat-slack",
          ),
          "packages/adapters/chat/slack/src/index.ts": [
            'import "@werft-ai/forge-github/testing";',
            'import "@werft-ai/contracts";',
            'import "@werft-ai/observability";',
            'import "@werft-ai/storage";',
          ].join("\n"),
          "packages/adapters/runtimes/claude/package.json": manifestOf(
            "@werft-ai/runtime-claude",
          ),
          "packages/adapters/runtimes/claude/src/index.ts":
            'import "@werft-ai/db";',
          "apps/control-host/package.json": manifestOf(
            "@werft-ai/control-host",
          ),
        },
        adapterBoundaryViolations,
      ),
    ).toEqual([
      "packages/adapters/chat/slack/src/index.ts -> @werft-ai/forge-github/testing",
      "packages/adapters/forge/github/package.json -> @werft-ai/db",
      "packages/adapters/forge/github/src/index.ts -> @werft-ai/chat-slack",
      "packages/adapters/forge/github/src/index.ts -> @werft-ai/control-host",
      "packages/adapters/forge/github/src/index.ts -> @werft-ai/db",
      "packages/adapters/forge/github/src/index.ts -> @werft-ai/runtime-core",
    ]);
  });

  test("R3: only the control host's wiring/ imports a concrete forge or chat adapter", async () => {
    expect(await adapterImportsOutsideWiring(root)).toEqual([]);
  });

  test("R3 catches an import outside wiring/ in any app but lets tests and /testing exports through", async () => {
    expect(
      await inFixture(
        {
          "apps/control-host/package.json": manifestOf(
            "@werft-ai/control-host",
          ),
          "apps/worker/package.json": manifestOf("@werft-ai/worker"),
          "apps/control-host/src/wiring/forge.ts":
            'import "@werft-ai/forge-github";',
          "apps/control-host/src/api/routes/leak.ts": [
            'import "@werft-ai/forge-github";',
            'export * from "@werft-ai/chat-slack/src/outbox.ts";',
          ].join("\n"),
          "apps/control-host/src/api/routes/fakes.ts":
            'import "@werft-ai/chat-slack/testing/fakes";',
          "apps/control-host/src/api/routes/leak.test.ts":
            'import "@werft-ai/forge-github";',
          "apps/worker/src/main.ts":
            'export const m = import("@werft-ai/chat-slack");',
        },
        adapterImportsOutsideWiring,
      ),
    ).toEqual([
      "apps/control-host/src/api/routes/leak.ts -> @werft-ai/chat-slack/src/outbox.ts",
      "apps/control-host/src/api/routes/leak.ts -> @werft-ai/forge-github",
      "apps/worker/src/main.ts -> @werft-ai/chat-slack",
    ]);
  });

  test("A5: every defined tool has one handler and nothing outside the table branches on a tool", async () => {
    expect(
      await toolHandlerGaps(root, Object.keys(GITHUB_MCP_TOOL_ARGUMENTS)),
    ).toEqual([]);
  });

  test("A5 reports an untyped table and a branch by name", async () => {
    const dir = "packages/platform/src/action";
    expect(
      await inFixture(
        {
          [`${dir}/tools/github-handlers.ts`]: [
            "export const GITHUB_TOOL_HANDLERS = {",
            "  alpha: async () => 1,",
            "};",
          ].join("\n"),
          [`${dir}/tools/dispatch.ts`]:
            'export const x = (t: string) => t === "beta";',
          [`${dir}/github/github-mcp-server.ts`]: "export const y = 1;",
        },
        (repo) => toolHandlerGaps(repo, ["alpha", "beta"]),
      ),
    ).toEqual([
      "GITHUB_TOOL_HANDLERS is not typed ToolHandlers",
      `${dir}/tools/dispatch.ts branches on the tool beta`,
    ]);
  });

  test("A6: access-control imports another platform domain only through its ports/", async () => {
    expect(await accessControlOutwardImports(root)).toEqual([]);
  });

  test("A6 catches another domain's internals, its index.ts and the package root in each import form the scan reads, but not its ports/, the shared dirs, a sibling or a test", async () => {
    expect(
      await inFixture(
        {
          [platformFile("access-control/internal.ts")]:
            'import { a } from "../beta/service.ts";',
          [platformFile("access-control/entrance.ts")]: [
            'import { a } from "../beta/index.ts";',
            'import { b } from "../gamma";',
          ].join("\n"),
          [platformFile("access-control/typed.ts")]:
            'import type { T } from "../beta/service.ts";',
          [platformFile("access-control/reexport.ts")]:
            'export * from "../beta/deep/inner.ts";',
          [platformFile("access-control/dynamic.ts")]:
            'export const m = import("../beta/index.ts");',
          [platformFile("access-control/wrapped.ts")]: [
            'export const m = import(("../beta/service.ts"));',
            'export const n = require((("../gamma/index.ts")));',
          ].join("\n"),
          [platformFile("access-control/asserted.ts")]: [
            'export const a = import("../beta/service.ts" as string);',
            'export const b = import("../gamma/index.ts" satisfies string);',
            'export const c = import("../beta/index.ts"!);',
          ].join("\n"),
          [platformFile("access-control/root.ts")]: 'import "../index.ts";',
          [platformFile("access-control/named.ts")]: [
            'import { a } from "@werft-ai/platform";',
            'import { b } from "@werft-ai/platform/testing/refusal";',
            'import { c } from "@werft-ai/contracts";',
          ].join("\n"),
          [platformFile("access-control/allowed.ts")]: [
            'import "../beta/ports/store.ts";',
            'import "../ports/shared.ts";',
            'import "../testing/refusal.ts";',
            'import "./policy.ts";',
          ].join("\n"),
          [platformFile("access-control/internal.test.ts")]:
            'import "../beta/service.ts";',
          [platformFile("access-control/policy.ts")]: stub,
          // Only access-control is held to this: beta may import an entrance.
          [platformFile("beta/service.ts")]: 'import "../gamma/index.ts";',
          [platformFile("beta/deep/inner.ts")]: stub,
          [platformFile("beta/ports/store.ts")]: stub,
          [platformFile("beta/index.ts")]: stub,
          [platformFile("gamma/index.ts")]: stub,
          [platformFile("ports/shared.ts")]: stub,
          [platformFile("testing/refusal.ts")]: stub,
          [platformFile("index.ts")]: stub,
        },
        accessControlOutwardImports,
      ),
    ).toEqual([
      "access-control/asserted.ts -> beta/index.ts",
      "access-control/asserted.ts -> beta/service.ts",
      "access-control/asserted.ts -> gamma/index.ts",
      "access-control/dynamic.ts -> beta/index.ts",
      "access-control/entrance.ts -> beta/index.ts",
      "access-control/entrance.ts -> gamma/index.ts",
      "access-control/internal.ts -> beta/service.ts",
      "access-control/named.ts -> @werft-ai/platform",
      "access-control/named.ts -> @werft-ai/platform/testing/refusal",
      "access-control/reexport.ts -> beta/deep/inner.ts",
      "access-control/root.ts -> index.ts",
      "access-control/typed.ts -> beta/service.ts",
      "access-control/wrapped.ts -> beta/service.ts",
      "access-control/wrapped.ts -> gamma/index.ts",
    ]);
  });

  test("R4: platform surface/ and action/ import each other nowhere beyond the baseline", async () => {
    expect(
      baselineRatchet(
        "R4",
        tally(await surfaceActionImports(root)),
        baselineCounts("surfaceActionImports"),
      ),
    ).toEqual([]);
  });

  test("R4 catches both directions and leaves a shared decision/ import alone", async () => {
    expect(
      await inFixture(
        {
          [platformFile("surface/a.ts")]: 'import "../action/b.ts";',
          [platformFile("surface/e.ts")]: 'import "../decision/d.ts";',
          [platformFile("surface/ports/p.ts")]:
            'import "../../action/ports/q.ts";',
          [platformFile("action/b.ts")]: 'import "../surface/a.ts";',
          [platformFile("action/c.ts")]: 'import "../decision/d.ts";',
          [platformFile("action/ports/q.ts")]: stub,
          [platformFile("decision/d.ts")]: stub,
        },
        surfaceActionImports,
      ),
    ).toEqual([
      "action/b.ts -> surface/a.ts",
      "surface/a.ts -> action/b.ts",
      "surface/ports/p.ts -> action/ports/q.ts",
    ]);
  });

  test("R5: channel code names neither write store, and decision/index.ts is one type", async () => {
    expect(await channelStoreUses(root)).toEqual([]);
    expect(await decisionEntranceProblems(root)).toEqual([]);
  });

  test("R5 catches a write store taken through an alias, a namespace or an import type", async () => {
    const routes = "apps/control-host/src/api/routes";
    expect(
      await inFixture(
        {
          "packages/adapters/chat/slack/package.json": manifestOf(
            "@werft-ai/chat-slack",
          ),
          "packages/adapters/chat/slack/src/in.ts":
            'import type { PushRequestStore } from "@werft-ai/platform";',
          [`${routes}/surface/events.ts`]: [
            'import type { PendingRequestStore as Store } from "@werft-ai/platform";',
            "export const take = (s: Store) => s;",
          ].join("\n"),
          [`${routes}/surface/ns.ts`]: [
            'import type * as p from "@werft-ai/platform";',
            "export type S = p.PushRequestStore;",
          ].join("\n"),
          [`${routes}/surface/dyn.ts`]:
            'export type D = import("@werft-ai/platform").PendingRequestStore;',
          [`${routes}/surface/ok.ts`]: [
            'import type { DecisionEntrance } from "@werft-ai/platform";',
            "// PendingRequestStore is only named in this comment",
            'export const s = "PushRequestStore";',
          ].join("\n"),
          [`${routes}/other/free.ts`]:
            'import type { PendingRequestStore } from "@werft-ai/platform";',
        },
        channelStoreUses,
      ),
    ).toEqual([
      `${routes}/surface/dyn.ts -> PendingRequestStore`,
      `${routes}/surface/events.ts -> PendingRequestStore`,
      `${routes}/surface/ns.ts -> PushRequestStore`,
      "packages/adapters/chat/slack/src/in.ts -> PushRequestStore",
    ]);
  });

  test("R5 holds decision/index.ts to the one entrance type", async () => {
    const index = platformFile("decision/index.ts");
    expect(
      await inFixture(
        {
          [index]: [
            'import type { PostSessionAnswerResponse } from "@werft-ai/contracts";',
            "export interface Answer { answer(): PostSessionAnswerResponse }",
          ].join("\n"),
        },
        decisionEntranceProblems,
      ),
    ).toEqual([]);
    expect(
      await inFixture(
        {
          [index]: [
            "export interface A {}",
            "export type B = string;",
            "export interface C {}",
            "export const decide = () => 1;",
            'export * from "./other.ts";',
            "export default function () { return 1; }",
          ].join("\n"),
        },
        decisionEntranceProblems,
      ),
    ).toEqual([
      "decision/index.ts exports decide, which is not a type",
      "decision/index.ts exports *, which is not a type",
      "decision/index.ts exports default, which is not a type",
      "decision/index.ts exports 3 types, expected 1",
    ]);
  });

  test("R5 fails an entrance type that names a write store", async () => {
    const index = platformFile("decision/index.ts");
    expect(
      await inFixture(
        {
          [index]: [
            'import type { PushRequestStore as Store } from "@werft-ai/contracts";',
            "export type Answer = { answer(): void; store: Store };",
          ].join("\n"),
        },
        decisionEntranceProblems,
      ),
    ).toEqual([
      "decision/index.ts names PushRequestStore, a write store a channel must not reach",
    ]);
  });

  test("R5 fails an entrance type that reaches a write store only by inference", async () => {
    const index = platformFile("decision/index.ts");
    // Neither store name appears: the optional member resolves to the store
    // of createPendingRequestService, and the service-fits-entrance check
    // would still pass because the member is optional.
    expect(
      await inFixture(
        {
          [index]: [
            "export interface Answer {",
            "  answer(): void;",
            '  store?: Parameters<typeof import("../index.ts").createPendingRequestService>[0]["store"];',
            "}",
          ].join("\n"),
        },
        decisionEntranceProblems,
      ),
    ).toEqual([
      "decision/index.ts reaches outside the contracts package through an import() type, which can carry a write store by inference",
    ]);
  });

  test("R5 fails a typeof query, a re-export, an import = alias, an ambient declaration and a reference directive", async () => {
    const index = platformFile("decision/index.ts");
    const problems = (lines: string[]) =>
      inFixture({ [index]: lines.join("\n") }, decisionEntranceProblems);
    const one = ["export interface Answer { answer(): void }"];
    const reach = (how: string) =>
      `decision/index.ts reaches outside the contracts package through ${how}, which can carry a write store by inference`;
    expect(
      await problems(["const seed = 1;", ...one, "type T = typeof seed;"]),
    ).toEqual([reach("a typeof query")]);
    // Even a string-literal export name, which no identifier check sees.
    expect(
      await problems([
        'export type { "PendingRequestStore" as Answer } from "../ports/pending-requests.ts";',
      ]),
    ).toEqual([reach('a re-export from "../ports/pending-requests.ts"')]);
    expect(
      await problems(["import type S = require('./bridge.ts');", ...one]),
    ).toEqual([reach("an import = alias")]);
    expect(
      await problems([...one, "declare global { type Hidden = string }"]),
    ).toEqual([reach("an ambient module or global declaration")]);
    expect(
      await problems(['/// <reference path="./ambient.d.ts" />', ...one]),
    ).toEqual([reach("a /// <reference> directive")]);
  });

  test("R5 fails an entrance file that imports a service module", async () => {
    const index = platformFile("decision/index.ts");
    expect(
      await inFixture(
        {
          [index]: [
            'import type { PendingRequestService } from "../sessions/pending-service.ts";',
            'export type Answer = Pick<PendingRequestService, "answer">;',
          ].join("\n"),
        },
        decisionEntranceProblems,
      ),
    ).toEqual([
      'decision/index.ts reaches outside the contracts package through an import of "../sessions/pending-service.ts", which can carry a write store by inference',
    ]);
  });

  test("R6: contracts surface/ files and shared/present-action.ts are pure", async () => {
    expect(await surfaceImpurities(root)).toEqual([]);
  });

  test("R6 catches zod, node:, a phrase-file import, and Date, Intl, process and fetch, in surface/ and in shared/present-action.ts", async () => {
    const surface = "packages/contracts/src/surface";
    const bad = `${surface}/bad.ts`;
    expect(
      await inFixture(
        {
          [bad]: [
            'import { z } from "zod";',
            'import { readFileSync } from "node:fs";',
            'import { en } from "../i18n/en.ts";',
            "export const now = () => new Date();",
            "export const fmt = (n: number) => new Intl.NumberFormat().format(n);",
            "export const env = () => process.env.X;",
            'export const get = () => fetch("/x");',
            "export const g = () => globalThis.fetch;",
            'export const d = () => new globalThis["Date"]();',
          ].join("\n"),
          [`${surface}/bad.test.ts`]: "export const t = new Date();",
          "packages/contracts/src/shared/present-action.ts": [
            'import { z } from "zod";',
            "export const at = () => new Date();",
          ].join("\n"),
          "packages/contracts/src/shared/other.ts":
            "export const t = new Date();",
          [`${surface}/ok.ts`]: [
            "// Date and fetch only appear in this comment",
            'import type { Phase } from "../api/event.ts";',
            'export const label = (p: Phase) => ({ key: "date", text: "fetch", p });',
            "export const o = { Date: 1 }.Date;",
          ].join("\n"),
        },
        surfaceImpurities,
      ),
    ).toEqual([
      "packages/contracts/src/shared/present-action.ts -> Date",
      "packages/contracts/src/shared/present-action.ts -> import zod",
      `${bad} -> Date`,
      `${bad} -> Date`,
      `${bad} -> Intl`,
      `${bad} -> fetch`,
      `${bad} -> fetch`,
      `${bad} -> import ../i18n/en.ts`,
      `${bad} -> import node:fs`,
      `${bad} -> import zod`,
      `${bad} -> process`,
    ]);
  });

  test("R6 reads present-turn-event.ts and shared/present-action.ts, so the slack/ exclusion cannot empty the list", async () => {
    expect(
      (await surfaceViewModelFiles(root)).map((file) =>
        slashed(relative(root, file)),
      ),
    ).toEqual(
      expect.arrayContaining([
        "packages/contracts/src/surface/present-turn-event.ts",
        "packages/contracts/src/shared/present-action.ts",
      ]),
    );
  });

  test("R6 skips surface/slack/ and still reads a surface/ file in another subfolder", async () => {
    const surface = "packages/contracts/src/surface";
    expect(
      await inFixture(
        {
          [`${surface}/slack/schema.ts`]: 'import { z } from "zod";',
          [`${surface}/slackish/x.ts`]: 'import { z } from "zod";',
          [`${surface}/s-view.ts`]: 'import { z } from "zod";',
          [`${surface}/view/model.ts`]: 'import { z } from "zod";',
          [`${surface}/top.ts`]: "export const t = new Date();",
          "packages/contracts/src/shared/present-action.ts":
            "export const ok = 1;",
        },
        surfaceImpurities,
      ),
    ).toEqual([
      `${surface}/s-view.ts -> import zod`,
      `${surface}/slackish/x.ts -> import zod`,
      `${surface}/top.ts -> Date`,
      `${surface}/view/model.ts -> import zod`,
    ]);
  });

  test("surface/slack/ holds no present-* view-model, which R6 would never read", async () => {
    expect(await slackViewModels(root)).toEqual([]);
    const slack = "packages/contracts/src/surface/slack";
    expect(
      await inFixture(
        {
          [`${slack}/present-notice.ts`]: "export const a = 1;",
          [`${slack}/slack-events.ts`]: "export const b = 1;",
          [`${slack}/deep/present-card.ts`]: "export const c = 1;",
          "packages/contracts/src/surface/present-turn-event.ts":
            "export const d = 1;",
        },
        slackViewModels,
      ),
    ).toEqual([`${slack}/deep/present-card.ts`, `${slack}/present-notice.ts`]);
  });

  test("R7: platform calls no outside service directly, and the fetch references only shrink", async () => {
    expect(
      baselineRatchet(
        "R7",
        await directFetch(root),
        baselineCounts("directFetch"),
      ),
    ).toEqual([]);
  });

  test("R7 counts a fetch call, a typeof fetch type and globalThis.fetch, not a property name or text", async () => {
    expect(
      await inFixture(
        {
          [platformFile("a/net.ts")]: [
            'export const get = () => fetch("/x");',
            "export type Deps = { fetch?: typeof fetch };",
            "export const d = (deps: Deps) => deps.fetch ?? globalThis.fetch;",
            'export const e = () => globalThis["fetch"]("/x");',
            "// fetch in a comment",
            'export const text = "fetch";',
          ].join("\n"),
          [platformFile("a/net.test.ts")]: 'export const t = fetch("/x");',
        },
        directFetch,
      ),
    ).toEqual({ "a/net.ts": 4 });
  });

  test("R8: platform gains no file or export name with slack in it", async () => {
    expect(
      baselineRatchet(
        "R8 file",
        tally(await slackFiles(root)),
        baselineCounts("slackFiles"),
      ),
    ).toEqual([]);
    expect(
      baselineRatchet(
        "R8 export",
        await slackExports(root),
        baselineCounts("slackExports"),
      ),
    ).toEqual([]);
  });

  test("R8 finds a slack path segment and every kind of slack export", async () => {
    const files = {
      [platformFile("a/slack-thing.ts")]: [
        "export const SlackThing = 1;",
        "export function postToSlack() {}",
        "const x = 1;",
        "export { x as slackX };",
        'export * as Slack from "./other.ts";',
        "export interface SlackShape {}",
        "export type Plain = string;",
        "export const { SlackClient, nested: [SlackItem] } = { SlackClient: 1, nested: [2] };",
      ].join("\n"),
      [platformFile("a/slack-thing.test.ts")]: "export const SlackTest = 1;",
      [platformFile("a/other.ts")]: "export const Chat = 1;",
      [platformFile("slack/inner.ts")]: stub,
    };
    expect(await inFixture(files, slackFiles)).toEqual([
      "a/slack-thing.ts",
      "slack/inner.ts",
    ]);
    expect(await inFixture(files, slackExports)).toEqual({
      "a/slack-thing.ts": 7,
    });
  });

  test("E6: no product file gains an error class with no member", async () => {
    expect(
      baselineRatchet(
        "E6",
        await emptyErrorClasses(root),
        baselineCounts("emptyErrorClasses"),
      ),
    ).toEqual([]);
  });

  test("E6 counts a bare class of any *Error, a class expression too, and skips one with a member, another base and tests", async () => {
    const files = {
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/a/package.json": manifestOf("a"),
      "packages/a/src/errors.ts": [
        "class Gone extends Error {}",
        "export class Refused extends TypeError {}",
        "export class Late extends errors.ApiError {}",
        "export const Inline = class extends Error {};",
        "class Carries extends Error { constructor(readonly v: number) { super(); } }",
        "class Named extends Error { override name = 'Named'; }",
        "class Plain extends Base {}",
        "class Bare {}",
        "const text = 'class Fake extends Error {}';",
      ].join("\n"),
      "packages/a/src/errors.test.ts": "class InTest extends Error {}",
      "packages/a/src/test-support/fake.ts": "class InSupport extends Error {}",
    };
    expect(await inFixture(files, emptyErrorClasses)).toEqual({
      "packages/a/src/errors.ts": 4,
    });
  });

  test("R9: capability ports declare no optional method", async () => {
    expect(await optionalCapabilityMethods(root)).toEqual([]);
  });

  test("R9 catches method?() and method?: () => void, not an optional data field or a method elsewhere", async () => {
    const ports = platformFile("action/ports/git.ts");
    expect(
      await inFixture(
        {
          [ports]: [
            "export interface GitPusher {",
            "  push(branch: string): Promise<void>;",
            "  cancel?(id: string): void;",
            "  onDone?: (id: string) => void;",
            "  note?: string;",
            "  retry?: (() => void) | undefined;",
            "  aliased?: Send;",
            "  data?: Plain;",
            "}",
            "type Send = () => Promise<void>;",
            "type Plain = { id: string };",
            "export interface Generic<Send> { data?: Send; run?: Chained }",
            "type Chained = Send;",
            "type Boxed<Send> = Send;",
            "export interface Wrapped { box?: Boxed<string>; fn?: Boxed<Send> }",
            "export type Api = { close?(): void };",
          ].join("\n"),
          [platformFile("surface/ports/notice.ts")]:
            "export interface Sink { send?: ((text: string) => void) }",
          [platformFile("action/service.ts")]:
            "export interface Deps { m?(): void }",
          [platformFile("action/ports/git.test.ts")]:
            "export interface T { m?(): void }",
        },
        optionalCapabilityMethods,
      ),
    ).toEqual([
      `${ports} -> aliased`,
      `${ports} -> cancel`,
      `${ports} -> close`,
      `${ports} -> fn`,
      `${ports} -> onDone`,
      `${ports} -> retry`,
      `${ports} -> run`,
      `${platformFile("surface/ports/notice.ts")} -> send`,
    ]);
  });

  test("E7: the web writes no API error code's message by hand", async () => {
    expect(await handWrittenApiErrorKeys(root)).toEqual([]);
  });

  test("E7 catches a quoted or computed error.<API code> key in web source, and leaves web-only codes, a key from a variable, other areas' keys, tests and other packages alone", async () => {
    const table = "apps/web/src/i18n/errors.ts";
    expect(
      await inFixture(
        {
          [table]: [
            "const code = 'error.NOT_FOUND';",
            "export const errorsKo = {",
            '  "error.NOT_FOUND": "a",',
            '  ["error.FORBIDDEN"]: "b",',
            '  "error.NETWORK_ERROR": "c",',
            "  [code]: 'd',",
            '  "agents.error.NOT_FOUND": "e",',
            "};",
          ].join("\n"),
          "apps/web/src/i18n/errors.test.ts":
            'export const t = { "error.NOT_FOUND": "a" };',
          "packages/react/src/table.ts":
            'export const t = { "error.NOT_FOUND": "a" };',
        },
        handWrittenApiErrorKeys,
      ),
    ).toEqual([`${table} -> error.FORBIDDEN`, `${table} -> error.NOT_FOUND`]);
  });

  test("B7: chat adapters route a thread's message only through the Wache router", async () => {
    expect(await chatAdapterThreadRouting(root)).toEqual([]);
  });

  test("B7 catches a session made, a turn added or a link written in a chat adapter, by call, quoted key or destructuring", async () => {
    const handler = "packages/adapters/chat/slack/src/handler.ts";
    expect(
      await inFixture(
        {
          [handler]: [
            "await deps.sessions.createSession(caller, input);",
            'await deps.sessions["appendMessage"](caller, id, input);',
            "const { attachSession, reopen: again } = deps.sessionLinks;",
            "await deps.threadSessions.open(caller, link, opening, done);",
            "const reserve = 1;",
            "// deps.sessionLinks.reserve(input)",
            'const text = "createSession";',
          ].join("\n"),
          "packages/adapters/chat/slack/src/handler.test.ts":
            "await deps.sessions.createSession(caller, input);",
          "packages/platform/src/conversations/thread-sessions.ts":
            "await deps.links.reserve(input);",
        },
        chatAdapterThreadRouting,
      ),
    ).toEqual([
      `${handler}:1 -> createSession`,
      `${handler}:2 -> appendMessage`,
      `${handler}:3 -> attachSession`,
      `${handler}:3 -> reopen`,
    ]);
  });

  test("R36: platform conversation types name no Slack field but slackUserId and slackMirror", async () => {
    expect(await conversationPortSlackFields(root)).toEqual([]);
  });

  test("R36 catches a Slack-named member of a conversation file: bare, quoted, computed, a class's, a method or an object key", async () => {
    const port = "packages/platform/src/conversations/ports/turn-store.ts";
    expect(
      await inFixture(
        {
          [port]: [
            "export type Turn = { slackInstallationId: string;",
            '  "slackAppId": string | null;',
            "  slack: Place | null; slackUserId: string;",
            "  slackening: number; installationId: string };",
            "const slackSubject = 1;",
            'type K = { ["slackTeamId"]: string; [`slackTs`]: string };',
            "class Row { slackChannel = 1; slackOpen(): void {} }",
            "const row = { slackAppId: id, slackTeam };",
            "type Door = { slackPost(): void };",
            // Not read: a mapped type's keys and a key built at run time.
            'type M = { [K in "slackHidden"]: string };',
            'const dynamic = { ["slack" + kind]: 1 };',
          ].join("\n"),
          "packages/platform/src/conversations/ports/turn-store.test.ts":
            "type T = { slackSubject: string };",
          "packages/platform/src/surface/ports/app-store.ts":
            "type A = { slackAppId: string };",
        },
        conversationPortSlackFields,
      ),
    ).toEqual([
      `${port}:1 -> slackInstallationId`,
      `${port}:2 -> slackAppId`,
      `${port}:3 -> slack`,
      `${port}:6 -> slackTeamId`,
      `${port}:6 -> slackTs`,
      `${port}:7 -> slackChannel`,
      `${port}:7 -> slackOpen`,
      `${port}:8 -> slackAppId`,
      `${port}:8 -> slackTeam`,
      `${port}:9 -> slackPost`,
    ]);
  });

  test("R37: the Slack outbox reads no pending request's stored payload, only the prompt Kiel projects", async () => {
    expect(await surfacePendingRequestSchemaImports(root)).toEqual([]);
  });

  test("R37 catches a pending request schema a surface file imports, renamed or not", async () => {
    const outbox = "packages/db/src/surface/outbox.ts";
    expect(
      await inFixture(
        {
          [outbox]: [
            'import { pendingQuestionSchema } from "@werft-ai/contracts";',
            'import { rememberRuleSchema as rules, sessionMessageSchema } from "@werft-ai/contracts";',
            'import { permissionClassifierSchema } from "../sessions/index.ts";',
          ].join("\n"),
          "packages/db/src/surface/outbox.test.ts":
            'import { pendingQuestionSchema } from "@werft-ai/contracts";',
          "packages/db/src/sessions/pending-requests.ts":
            'import { pendingQuestionSchema } from "@werft-ai/contracts";',
        },
        surfacePendingRequestSchemaImports,
      ),
    ).toEqual([
      `${outbox}:1 -> pendingQuestionSchema`,
      `${outbox}:2 -> rememberRuleSchema`,
      `${outbox}:3 -> permissionClassifierSchema`,
    ]);
  });

  test("R21: a surface store's users name the narrow port they need, not the whole store", async () => {
    expect(await wideSurfaceStoreUses(root)).toEqual([]);
  }, 60_000);

  test("R21 catches a whole surface store named outside its homes, and spares the homes, wiring and fakes", async () => {
    const enqueue = "packages/adapters/chat/slack/src/enqueue.ts";
    expect(
      await inFixture(
        {
          [enqueue]: [
            'import type { SurfaceOutboxStore } from "@werft-ai/platform";',
            'type Deps = { apps: SurfaceAppStore; bindings: Pick<SurfaceBindingStore, "list"> };',
          ].join("\n"),
          "packages/adapters/chat/slack/src/enqueue.test.ts":
            "type Deps = { outbox: SurfaceOutboxStore };",
          "packages/adapters/chat/slack/src/testing/fakes.ts":
            "type Deps = { outbox: SurfaceOutboxStore };",
          "packages/db/src/surface/slack-outbox.ts":
            "type Deps = { outbox: SurfaceOutboxStore };",
          "apps/control-host/src/wiring/slack-api.ts":
            "type Deps = { apps: SurfaceAppStore };",
        },
        wideSurfaceStoreUses,
      ),
    ).toEqual([
      `${enqueue}:1 -> SurfaceOutboxStore`,
      `${enqueue}:2 -> SurfaceAppStore`,
      `${enqueue}:2 -> SurfaceBindingStore`,
    ]);
  });

  test("R23: outbox kinds are grouped in the platform's kind table alone", async () => {
    expect(await outboxKindLists(root)).toEqual([]);
  }, 60_000);

  test("R23 catches a list of outbox kinds outside the table: an array, a union, a switch's cases", async () => {
    const sender = "packages/adapters/chat/slack/src/sender.ts";
    expect(
      await inFixture(
        {
          "packages/platform/src/ports/surface-outbox-store.ts":
            'export const SURFACE_OUTBOX_KIND_VALUES = ["reply", "notice", "failure_notice", "input_notice"] as const;',
          [sender]: [
            'const notices = ["notice", "failure_notice"];',
            'type Decision = "input_notice" | "notice";',
            'switch (kind) { case "reply": case "input_notice": break; }',
            'const words = ["reply", "notice"];',
            'const one = kind === "notice" || kind === "failure_notice";',
            'const other = ["failure_notice", "approval_dm"];',
          ].join("\n"),
          "packages/adapters/chat/slack/src/sender.test.ts":
            'const notices = ["notice", "failure_notice"];',
          "packages/contracts/src/surface/slack/slack-outbox-channel.ts":
            'const top = new Set(["notice", "failure_notice"]);',
        },
        outboxKindLists,
      ),
    ).toEqual([
      `${sender}:1 -> notice failure_notice`,
      `${sender}:2 -> input_notice notice`,
      `${sender}:3 -> reply input_notice`,
    ]);
  });

  test("path-fixed files stay where the references that name them expect them", async () => {
    const gone = missingFiles(root, pathFixed).map(
      (path) =>
        `${path}: named by a path-fixed reference (an exports subpath, a preload, a deploy command or a test). Update the reference and tests/architecture.baseline.ts together, or leave the file in place`,
    );
    expect(gone).toEqual([]);
  });

  test("every source file a platform, db or contracts exports subpath names is on the path-fixed list", async () => {
    expect(
      await unlistedExportTargets(
        root,
        ["platform", "db", "contracts"].map((name) =>
          join(root, "packages", name),
        ),
        pathFixed,
      ),
    ).toEqual([]);
  });

  test("the path-fixed checks catch a missing file and an unlisted exports subpath", async () => {
    const listed = ["packages/db/src/pool.ts", "packages/gone.ts"];
    await inFixture(
      {
        "packages/db/package.json": JSON.stringify({
          name: "@werft-ai/db",
          exports: {
            ".": "./src/index.ts",
            "./pool": "./src/pool.ts",
            "./testing/x": "./src/testing/x.ts",
            "./styles.css": "./src/styles.css",
          },
        }),
        "packages/db/src/pool.ts": stub,
      },
      async (repo) => {
        expect(missingFiles(repo, listed)).toEqual(["packages/gone.ts"]);
        expect(
          await unlistedExportTargets(
            repo,
            [join(repo, "packages", "db")],
            listed,
          ),
        ).toEqual(["packages/db/src/testing/x.ts"]);
      },
    );
  });

  test("no file declares a module named @werft-ai/contracts", async () => {
    const directories = [...(await workspacePackages()), join(root, "tests")];
    const offenders: string[] = [];
    for (const directory of directories) {
      const entries = await readdir(directory, {
        recursive: true,
        withFileTypes: true,
      });
      const files = entries
        .filter(
          (entry) =>
            entry.isFile() &&
            /\.tsx?$/.test(entry.name) &&
            !entry.parentPath.includes(`${sep}node_modules`) &&
            !entry.parentPath.includes(`${sep}dist`),
        )
        .map((entry) => join(entry.parentPath, entry.name));
      for (const file of files) {
        // Parsing every file of the repository took longer than the default
        // timeout on a loaded CI runner. The package name can be written with
        // escapes, the `declare` keyword cannot.
        const text = await readFile(file, "utf8");
        if (!text.includes("declare")) continue;
        for (const line of contractsModuleDeclarations(parseText(file, text))) {
          offenders.push(`${slashed(relative(root, file))}:${line}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  }, 60_000);

  test("the contracts module ban sees an augmentation and an ambient declaration, not a string or a comment", () => {
    const hits = (text: string) =>
      contractsModuleDeclarations(parseText("x.ts", text));
    expect(hits('declare module "@werft-ai/contracts" { }')).toHaveLength(1);
    expect(
      hits(
        'declare module "@werft-ai/contracts" { interface A {} }\nexport {};',
      ),
    ).toHaveLength(1);
    // An escaped spelling names the same module, and still starts with `declare`.
    const escaped = 'declare module "@werft-ai/contr\\u0061cts" { }';
    expect(hits(escaped)).toHaveLength(1);
    expect(escaped).toContain("declare");
    expect(hits('declare module "other" { }')).toEqual([]);
    expect(
      hits(
        '// declare module "@werft-ai/contracts"\nconst a = "declare module";',
      ),
    ).toEqual([]);
  });
});
