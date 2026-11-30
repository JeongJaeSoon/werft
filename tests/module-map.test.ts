import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript";
import { tableTouchBaseline } from "./table-owners.baseline.ts";
import {
  isDbProductFile,
  nonOwnerTouches,
  ownersFile,
  schemaFile,
  tableOwnerGaps,
  tableTouchProblems,
  unknownTable,
} from "./table-owners.ts";

/**
 * The rules that keep code names out of the code (docs/architecture/modules.md):
 *
 *   M1 the map names every workspace package and every domain folder, and
 *      nothing that is not there
 *   M2 no path component, file name or package name carries a code name
 *   M3 no text that leaves the repository (console copy, docs site, OpenAPI,
 *      SDK README, Slack copy, what the model reads) carries one
 *   M4 a domain has one folder name on every layer, and a module's files do
 *      not sit in another module's folder
 *   M5 every table has one owner folder (docs/architecture/table-owners.md),
 *      and no other db folder writes or reads it beyond tests/table-owners.baseline.ts
 *
 * Each rule is a function of paths and text, so the cases below break it on
 * purpose without touching the tree.
 */
const root = join(import.meta.dir, "..");
const mapFile = "docs/architecture/modules.md";

const layers = {
  contracts: "packages/contracts/src/",
  platform: "packages/platform/src/",
  db: "packages/db/src/",
  route: "apps/control-host/src/api/routes/",
} as const;
type Layer = keyof typeof layers;

/** What a module cell may say: a code name, or one of the three open answers. */
const modules = [
  "Werft",
  "Kiel",
  "Musterrolle",
  "Kollegium",
  "Wache",
  "Takelage",
  "Logbuch",
  "Lotse",
  "걸침",
  "미정",
  "공용",
];

/**
 * Code names, today's and the ones given up. A long name is found anywhere in
 * a word; a short one only as a whole word, so "kielbasa" is not one.
 */
const longNames = [
  "musterrolle",
  "kollegium",
  "takelage",
  "logbuch",
  "bootsmann",
  "speicher",
  "gewissen",
  "flaggschiff",
  "hafenmeister",
];
const shortNames = [
  "kiel",
  "lotse",
  "flotte",
  "kollege",
  "verband",
  "trosse",
  "geleit",
  "beiboot",
  "wache",
];
const codeName = new RegExp(
  `(?:${longNames.join("|")})|(?<![a-z])(?:${shortNames.join("|")})(?![a-z])`,
  "i",
);

type MapTables = {
  packages: Map<string, string>;
  domains: Map<string, { module: string; layers: string[] }>;
};

function tableRows(markdown: string, name: string): string[][] {
  const block = new RegExp(
    `<!-- ${name}:begin -->\\n([\\s\\S]*?)<!-- ${name}:end -->`,
  ).exec(markdown)?.[1];
  if (block === undefined) throw new Error(`${mapFile} has no ${name} table`);
  return block
    .split("\n")
    .filter((line) => /^\| `/.test(line))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim().replace(/^`|`$/g, "")),
    );
}

export function readMap(markdown: string): MapTables {
  const packages = new Map<string, string>();
  for (const [directory = "", module = ""] of tableRows(markdown, "packages"))
    packages.set(directory, module);
  const domains = new Map<string, { module: string; layers: string[] }>();
  for (const [name = "", module = "", where = ""] of tableRows(
    markdown,
    "domains",
  ))
    domains.set(name, {
      module,
      layers: where.split("·").map((layer) => layer.trim()),
    });
  return { packages, domains };
}

/** Each layer's domain folders: the first folder under it that holds a file. */
function domainFolders(files: readonly string[]): Map<string, Layer[]> {
  const found = new Map<string, Layer[]>();
  for (const [layer, folder] of Object.entries(layers) as [Layer, string][])
    for (const file of files) {
      if (!file.startsWith(folder)) continue;
      const [domain, ...rest] = file.slice(folder.length).split("/");
      if (!domain || rest.length === 0) continue;
      const seen = found.get(domain) ?? [];
      if (!seen.includes(layer)) seen.push(layer);
      found.set(domain, seen);
    }
  return found;
}

function workspacePackages(
  files: readonly string[],
  globs: readonly string[],
): string[] {
  return files
    .filter((file) => file.endsWith("/package.json"))
    .map((file) => file.slice(0, -"/package.json".length))
    .filter((directory) =>
      globs.some(
        (glob) =>
          glob.endsWith("/*") &&
          directory.startsWith(glob.slice(0, -1)) &&
          !directory.slice(glob.length - 1).includes("/"),
      ),
    );
}

/** M1: what the map and the tree disagree on. */
export function mapGaps(
  markdown: string,
  files: readonly string[],
  workspaceGlobs: readonly string[],
): string[] {
  const { packages, domains } = readMap(markdown);
  const gaps: string[] = [];
  for (const table of ["packages", "domains"]) {
    const names = tableRows(markdown, table).map(([name = ""]) => name);
    for (const name of new Set(names))
      if (names.indexOf(name) !== names.lastIndexOf(name))
        gaps.push(`${name} is on the map twice`);
  }
  const present = workspacePackages(files, workspaceGlobs);
  for (const directory of present)
    if (!packages.has(directory))
      gaps.push(`package ${directory} is not on the map`);
  for (const directory of packages.keys())
    if (!present.includes(directory))
      gaps.push(`the map names package ${directory}, which does not exist`);
  const folders = domainFolders(files);
  for (const [domain, where] of folders)
    if (!domains.has(domain))
      gaps.push(
        `domain folder ${domain} (${where.join(", ")}) is not on the map`,
      );
  for (const domain of domains.keys())
    if (!folders.has(domain))
      gaps.push(`the map names domain folder ${domain}, which does not exist`);
  for (const [name, module] of [
    ...packages,
    ...[...domains].map(([domain, row]) => [domain, row.module] as const),
  ])
    if (!modules.includes(module))
      gaps.push(`${name}: "${module}" is not a module the map defines`);
  return gaps.sort();
}

/**
 * M2: paths and package names that carry a code name, each named by the
 * shortest path that does.
 */
export function codeNamedPaths(
  files: readonly string[],
  packageNames: Readonly<Record<string, string>> = {},
): string[] {
  const found = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    const at = parts.findIndex(namesCode);
    if (at >= 0) found.add(parts.slice(0, at + 1).join("/"));
  }
  for (const [manifest, name] of Object.entries(packageNames))
    if (namesCode(name)) found.add(`${manifest}: package name ${name}`);
  return [...found].sort();
}

/**
 * Whether a name carries a code name. Names are split at separators, digits
 * and camelCase humps first, so workerKielStatus.ts, MCPKielStatus.ts and
 * Kiel2.ts are found and kielbasa.ts is not.
 */
function namesCode(name: string): boolean {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/);
  // An all-capitals run (MCPKIELStatus) has no hump to split at.
  const capitals = name.match(/[A-Z]{4,}/g) ?? [];
  return (
    longNames.some((long) => name.toLowerCase().includes(long)) ||
    words.some((word) => shortNames.includes(word)) ||
    capitals.some((run) =>
      shortNames.some((short) => run.includes(short.toUpperCase())),
    )
  );
}

/** Never grows. A path with a code name is renamed, not listed. */
const codeNamedPathsAllowed: readonly string[] = [];

/** The files whose text leaves the repository: shown, published, sent or read by a model. */
export function isOutwardText(file: string): boolean {
  if (/\.test\.tsx?$/.test(file) || file.includes("/__fixtures__/"))
    return false;
  return [
    // Console and component copy.
    /^apps\/web\/src\/i18n\//,
    /^packages\/react\/src\/messages\//,
    /^packages\/react\/src\/components\/.*\/messages\.ts$/,
    // The docs site, the API reference and the READMEs of published packages.
    /^apps\/docs\/content\//,
    /^apps\/docs\/src\/lib\/i18n\.ts$/,
    /^docs\/openapi\.json$/,
    /^packages\/[^/]+\/README\.md$/,
    // What Slack shows.
    /^packages\/adapters\/chat\/slack\/src\//,
    /^packages\/contracts\/src\/access-control\/slack-[^/]+\.ts$/,
    /^packages\/contracts\/src\/domain\/slack-notice\.ts$/,
    // What an account link answers a person with.
    /^packages\/contracts\/src\/access-control\/linked-accounts\.ts$/,
    // What a model reads: the built-in server's guide and instructions, and
    // the descriptions of the tools it is given.
    /^packages\/platform\/src\/extensions\/builtin\//,
    /^packages\/contracts\/src\/action\//,
    /^apps\/worker\/src\/conversation\/conversation-tools\.ts$/,
  ].some((pattern) => pattern.test(file));
}

function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
      parent.moduleSpecifier === node) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (ts.isCallExpression(parent) &&
      parent.arguments[0] === node &&
      (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(parent.expression) &&
          parent.expression.text === "require")))
  );
}

/** The text a script can show: its strings and JSX text, not its comments or import paths. */
function shownText(file: string, source: string): string[] {
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const texts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) {
      if (!isModuleSpecifier(node)) texts.push(node.text);
    } else if (
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    )
      texts.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return texts;
}

/** M3: code names in outward text, as "<file>: <name>". */
export function codeNamesShown(
  texts: Readonly<Record<string, string>>,
): string[] {
  const found = new Set<string>();
  for (const [file, source] of Object.entries(texts)) {
    if (!isOutwardText(file)) continue;
    const shown = /\.tsx?$/.test(file) ? shownText(file, source) : [source];
    for (const text of shown)
      for (const match of text.matchAll(new RegExp(codeName.source, "gi")))
        found.add(`${file}: ${match[0]}`);
  }
  return [...found].sort();
}

/** What may sit directly under an extensions/ folder. */
const extensionsChildren = [
  "skills",
  "bundles",
  "mcp",
  "builtin",
  "ports",
  "index.ts",
];
/**
 * A file named like this belongs to extensions/ on every layer that splits by
 * module, in the part named. (bundle-* is left out: checkpoints has git bundles.)
 */
const extensionsFiles: readonly [RegExp, string][] = [
  [/^(skill-|skills\.)/, "skills"],
  [/^extension-bundle/, "bundles"],
  [/^(workspace-mcp|agent-workspace-mcp|agent-mcp)/, "mcp"],
  [/^werft-mcp/, "builtin"],
];
/** Relaying an MCP call at run time is the workers' job, whatever server it reaches. */
const relayFile = /(^|-)mcp-egress\.[^/]+$/;
const sharedFolders = ["ports", "testing"];

/** M4: where a layer names a domain differently from the map, or holds another module's files. */
export function layerDrift(
  markdown: string,
  files: readonly string[],
): string[] {
  const { domains } = readMap(markdown);
  const drift: string[] = [];
  for (const [domain, where] of domainFolders(files)) {
    const listed = domains.get(domain)?.layers;
    if (listed && [...listed].sort().join() !== [...where].sort().join())
      drift.push(
        `${domain}: the map says ${listed.join(" · ")}, the tree has ${where.join(" · ")}`,
      );
  }
  for (const layer of ["platform", "db", "route"] as const)
    for (const file of files) {
      if (!file.startsWith(layers[layer])) continue;
      const parts = file.slice(layers[layer].length).split("/");
      const [domain = "", child = ""] = parts;
      const name = parts.at(-1) ?? "";
      if (parts.length < 2 || sharedFolders.includes(domain)) continue;
      if (relayFile.test(name)) {
        // platform keeps the relays together; db has one beside what it relays for.
        const home =
          domain === "workers" && ["mcp-egress", "ports"].includes(child);
        if (domain === "extensions" || (layer === "platform" && !home))
          drift.push(
            `${file}: an MCP relay belongs to workers/mcp-egress/, its port to workers/ports/`,
          );
        continue;
      }
      const part = extensionsFiles.find(([pattern]) => pattern.test(name))?.[1];
      if (domain === "extensions") {
        if (!extensionsChildren.includes(child))
          drift.push(
            `${file}: only ${extensionsChildren.join(", ")} sit directly under extensions/`,
          );
        else if (part && child !== part && child !== "ports")
          drift.push(`${file}: named like an extensions/${part}/ file`);
        continue;
      }
      if (part)
        drift.push(`${file}: named like an extensions/ file, in ${domain}/`);
    }
  return drift.sort();
}

function repositoryFiles(): string[] {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root },
  );
  if (listed.exitCode !== 0) throw new Error(listed.stderr.toString());
  return listed.stdout
    .toString()
    .split("\0")
    .filter((file) => file && existsSync(join(root, file)));
}

const read = (file: string) => readFileSync(join(root, file), "utf8");

describe("module map", () => {
  // Every case lists the tracked files, and M3 parses a few hundred of them:
  // quick here, several times slower on a CI runner that shares its process.
  const slow = 60_000;

  test(
    "M1: the map names every workspace package and domain folder, and only those",
    () => {
      const { workspaces } = JSON.parse(read("package.json")) as {
        workspaces: string[];
      };
      expect(mapGaps(read(mapFile), repositoryFiles(), workspaces)).toEqual([]);
    },
    slow,
  );

  test(
    "M2: no path, file name or package name carries a code name",
    () => {
      const files = repositoryFiles();
      const names: Record<string, string> = {};
      for (const file of files)
        if (/(^|\/|\.)package\.json$/.test(file))
          names[file] = String(
            (JSON.parse(read(file)) as { name?: string }).name ?? "",
          );
      expect(codeNamedPaths(files, names)).toEqual([...codeNamedPathsAllowed]);
      expect(codeNamedPathsAllowed).toEqual([]);
    },
    slow,
  );

  test(
    "M3: no outward text carries a code name",
    () => {
      const texts: Record<string, string> = {};
      for (const file of repositoryFiles())
        if (isOutwardText(file)) texts[file] = read(file);
      expect(Object.keys(texts).length).toBeGreaterThan(100);
      expect(codeNamesShown(texts)).toEqual([]);
    },
    slow,
  );

  test(
    "M4: a domain has one folder name on every layer and holds no other module's files",
    () => {
      expect(layerDrift(read(mapFile), repositoryFiles())).toEqual([]);
    },
    slow,
  );

  test(
    "M5: every schema.ts table has one owner folder, and the other db folders touch it no more than the baseline says",
    () => {
      const files = repositoryFiles();
      const owners = read(ownersFile);
      const schema = read(schemaFile);
      expect(tableOwnerGaps(owners, schema, files)).toEqual([]);
      const sources: Record<string, string> = {};
      for (const file of files)
        if (isDbProductFile(file)) sources[file] = read(file);
      expect(Object.keys(sources).length).toBeGreaterThan(100);
      // M5 compares sets and the baseline ratchet counts lines, so a pair
      // listed twice would let one line go while a new pair comes in.
      for (const list of [tableTouchBaseline.writes, tableTouchBaseline.reads])
        expect(list.filter((pair, at) => list.indexOf(pair) !== at)).toEqual(
          [],
        );
      expect(
        tableTouchProblems(
          nonOwnerTouches(sources, schema, owners),
          tableTouchBaseline,
          owners,
        ),
      ).toEqual([]);
    },
    slow,
  );

  const map = [
    "<!-- packages:begin -->",
    "| 패키지 | 모듈 |",
    "| --- | --- |",
    "| `apps/worker` | Kiel |",
    "| `packages/adapters/chat/slack` | Kollegium |",
    "<!-- packages:end -->",
    "<!-- domains:begin -->",
    "| 도메인 폴더 | 모듈 | 있는 층 | 비고 |",
    "| --- | --- | --- | --- |",
    "| `sessions` | Kiel | platform · db | |",
    "| `extensions` | Takelage | platform · db · route | |",
    "| `workers` | Kiel | platform | |",
    "| `ports` | 공용 | platform | |",
    "<!-- domains:end -->",
  ].join("\n");
  const tree = [
    "apps/worker/package.json",
    "packages/adapters/chat/slack/package.json",
    "packages/platform/src/index.ts",
    "packages/platform/src/sessions/service.ts",
    "packages/platform/src/extensions/index.ts",
    "packages/platform/src/extensions/ports/store.ts",
    "packages/platform/src/extensions/skills/skill-service.ts",
    "packages/platform/src/workers/mcp-egress/workspace-mcp-egress.ts",
    "packages/platform/src/workers/ports/workspace-mcp-egress.ts",
    "packages/platform/src/ports/clock.ts",
    "packages/db/src/sessions/store.ts",
    "packages/db/src/sessions/workspace-mcp-egress.ts",
    "packages/db/src/extensions/mcp/workspace-mcp.ts",
    "apps/control-host/src/api/routes/extensions/skills/skills.ts",
  ];
  const globs = ["apps/*", "packages/*", "packages/adapters/chat/*"];

  test("the fixture the cases below break is clean", () => {
    expect(mapGaps(map, tree, globs)).toEqual([]);
    expect(layerDrift(map, tree)).toEqual([]);
    expect(codeNamedPaths(tree)).toEqual([]);
  });

  test("M1 catches a folder or package the map lacks, a row with nothing behind it, a row written twice and a module nobody defined", () => {
    expect(
      mapGaps(
        map,
        [
          ...tree,
          "packages/platform/src/billing/service.ts",
          "packages/newcomer/package.json",
        ],
        globs,
      ),
    ).toEqual([
      "domain folder billing (platform) is not on the map",
      "package packages/newcomer is not on the map",
    ]);
    // A row deleted from the map leaves its folder unnamed.
    expect(
      mapGaps(map.replace(/^\| `sessions`.*\n/m, ""), tree, globs),
    ).toEqual(["domain folder sessions (platform, db) is not on the map"]);
    expect(
      mapGaps(
        map,
        tree.filter(
          (file) => !file.includes("/workers/") && !file.includes("slack"),
        ),
        globs,
      ),
    ).toEqual([
      "the map names domain folder workers, which does not exist",
      "the map names package packages/adapters/chat/slack, which does not exist",
    ]);
    expect(
      mapGaps(map.replace("| Takelage |", "| Rigging |"), tree, globs),
    ).toEqual(['extensions: "Rigging" is not a module the map defines']);
    expect(
      mapGaps(
        map.replace(
          /^(\| `ports`.*\n)/m,
          "$1| `ports` | Kiel | platform | |\n",
        ),
        tree,
        globs,
      ),
    ).toEqual(["ports is on the map twice"]);
    // A file directly under a layer is shared and needs no row.
    expect(mapGaps(map, [...tree, "packages/db/src/schema.ts"], globs)).toEqual(
      [],
    );
  });

  test("M2 catches a code name as a folder, in a file name (camelCase too) and in a package name, old names included, and not inside another word", () => {
    expect(
      codeNamedPaths(
        [
          ...tree,
          "packages/platform/src/kiel/session.ts",
          "packages/db/src/musterrolle/members.ts",
          "docs/kollegium-notes.md",
          "packages/platform/src/agents/lotseTeams.ts",
          "packages/platform/src/workers/workerKielStatus.ts",
          "packages/platform/src/workers/MCPKielStatus.ts",
          "packages/platform/src/workers/Kiel2.ts",
          "packages/platform/src/workers/MCPWACHEStatus.ts",
          "packages/platform/src/memory/logbuchStore.ts",
          "packages/speicher/src/index.ts",
          "apps/web/src/takelageList.tsx",
          "packages/platform/src/sessions/kielbasa.ts",
          "packages/platform/src/sessions/pilots.ts",
        ],
        {
          "packages/x/package.json": "@werft-ai/kiel-runtime",
          "packages/y/package.json": "@werft-ai/platform",
        },
      ),
    ).toEqual([
      "apps/web/src/takelageList.tsx",
      "docs/kollegium-notes.md",
      "packages/db/src/musterrolle",
      "packages/platform/src/agents/lotseTeams.ts",
      "packages/platform/src/kiel",
      "packages/platform/src/memory/logbuchStore.ts",
      "packages/platform/src/workers/Kiel2.ts",
      "packages/platform/src/workers/MCPKielStatus.ts",
      "packages/platform/src/workers/MCPWACHEStatus.ts",
      "packages/platform/src/workers/workerKielStatus.ts",
      "packages/speicher",
      "packages/x/package.json: package name @werft-ai/kiel-runtime",
    ]);
  });

  test("M3 catches a code name in a string, a template and a document, and not in a comment, an import path, a test or a file nobody outside reads", () => {
    expect(
      codeNamesShown({
        "apps/web/src/i18n/en.ts": [
          "// Musterrolle decides this.",
          'import { x } from "../kollegium/agents.ts";',
          'export const title = "Members";',
          'export const hint = "Asked of Musterrolle";',
          "export const more = `Run by Kiel for ${x}`;",
        ].join("\n"),
        "apps/docs/content/docs/index.mdx": "Kollegium keeps the agents.",
        "docs/openapi.json": '{"description":"The Lotse team"}',
        "packages/sdk/README.md": "Werft SDK",
        "apps/worker/src/conversation/conversation-tools.ts":
          'export const text = "Use Kiel";',
        "packages/contracts/src/access-control/linked-accounts.ts":
          'export const notice = "Linked by Kollegium";',
        "apps/docs/src/lib/i18n.ts": 'export const title = "Lotse docs";',
        "apps/web/src/i18n/i18n.test.ts": 'expect("Kiel")',
        "packages/platform/src/sessions/service.ts": 'log("Kiel")',
      }),
    ).toEqual([
      "apps/docs/content/docs/index.mdx: Kollegium",
      "apps/docs/src/lib/i18n.ts: Lotse",
      "apps/web/src/i18n/en.ts: Kiel",
      "apps/web/src/i18n/en.ts: Musterrolle",
      "apps/worker/src/conversation/conversation-tools.ts: Kiel",
      "docs/openapi.json: Lotse",
      "packages/contracts/src/access-control/linked-accounts.ts: Kollegium",
    ]);
  });

  test("M4 catches a layer the map does not list, a loose file under extensions/, an extensions file in another domain or in the wrong part, and a relay outside workers/mcp-egress", () => {
    expect(
      layerDrift(map, [
        ...tree,
        "apps/control-host/src/api/routes/sessions/sessions.ts",
        "packages/db/src/extensions/skill-store.ts",
        "packages/db/src/sessions/workspace-mcp.ts",
        "apps/control-host/src/api/routes/extensions/skills.ts",
        "packages/platform/src/sessions/agent-mcp-service.ts",
        "packages/db/src/sessions/extension-bundles.ts",
        "packages/db/src/extensions/builtin/skill-store.ts",
        "packages/platform/src/workers/github-mcp-egress.ts",
        "packages/platform/src/extensions/builtin/werft-mcp-egress.ts",
        // Shared folders and files directly under a layer are nobody's.
        "packages/platform/src/testing/workspace-mcp-fakes.ts",
        "packages/db/src/workspace-mcp-egress.integration.test.ts",
      ]),
    ).toEqual([
      "apps/control-host/src/api/routes/extensions/skills.ts: only skills, bundles, mcp, builtin, ports, index.ts sit directly under extensions/",
      "packages/db/src/extensions/builtin/skill-store.ts: named like an extensions/skills/ file",
      "packages/db/src/extensions/skill-store.ts: only skills, bundles, mcp, builtin, ports, index.ts sit directly under extensions/",
      "packages/db/src/sessions/extension-bundles.ts: named like an extensions/ file, in sessions/",
      "packages/db/src/sessions/workspace-mcp.ts: named like an extensions/ file, in sessions/",
      "packages/platform/src/extensions/builtin/werft-mcp-egress.ts: an MCP relay belongs to workers/mcp-egress/, its port to workers/ports/",
      "packages/platform/src/sessions/agent-mcp-service.ts: named like an extensions/ file, in sessions/",
      "packages/platform/src/workers/github-mcp-egress.ts: an MCP relay belongs to workers/mcp-egress/, its port to workers/ports/",
      "sessions: the map says platform · db, the tree has platform · db · route",
    ]);
  });
  const schema = [
    'export const sessions = pgTable("sessions", {});',
    'export const agents = pgTable("agents", {});',
    'export const sessionTypes = pgEnum("session_type", []);',
  ].join("\n");
  const owners = [
    "<!-- table-owners:begin -->",
    "| 표 | 주인 폴더 | 비고 |",
    "| --- | --- | --- |",
    "| `sessions` | `sessions` | Kiel |",
    "| `agents` | `agents` | Kollegium |",
    "<!-- table-owners:end -->",
  ].join("\r\n");
  const dbTree = [
    "packages/db/src/sessions/store.ts",
    "packages/db/src/agents/store.ts",
  ];

  test("M5 catches a table the owner list lacks, a row with no table, a row written twice and an owner that is no db folder", () => {
    expect(tableOwnerGaps(owners, schema, dbTree)).toEqual([]);
    expect(
      tableOwnerGaps(
        owners.replace(
          "| `agents` | `agents` | Kollegium |",
          [
            "| `agents` | `billing` | Kollegium |",
            "| `agents` | `agents` | Kollegium |",
            "| `gone` | `sessions` | Kiel |",
          ].join("\n"),
        ),
        `${schema}\nexport const turns = pgTable("turns", {});`,
        dbTree,
      ),
    ).toEqual([
      "agents: docs/architecture/table-owners.md has it twice",
      "agents: its owner billing is no folder of packages/db/src/",
      "gone: in docs/architecture/table-owners.md, not a table of packages/db/src/schema.ts",
      "turns: a table of packages/db/src/schema.ts docs/architecture/table-owners.md does not list",
    ]);
  });

  test("M5 catches writes and locks through imports, aliases, consts and SQL text outside the owner, counts the rest as reads, and leaves the owner, tests and testing/ alone", () => {
    const files: Record<string, string> = {
      "packages/db/src/sessions/store.ts": [
        'import { sessions } from "../schema.ts";',
        "await db.insert(sessions).values({});",
      ].join("\n"),
      "packages/db/src/limits/budget.ts": [
        'import { alias } from "drizzle-orm/pg-core";',
        'import { agents, sessions as session } from "../schema.ts";',
        'const held = alias(session, "held");',
        "await db.update(held).set({});",
        "await db.select().from(agents);",
      ].join("\n"),
      "packages/db/src/limits/chosen.ts": [
        'import { agents, sessions } from "../schema.ts";',
        "await db.delete(flag ? agents : sessions);",
      ].join("\n"),
      "packages/db/src/limits/lock.ts": [
        'import { agents, sessions } from "../schema.ts";',
        "const query = db.select().from(agents).innerJoin(sessions, on);",
        'await query.for("no key update");',
      ].join("\n"),
      "packages/db/src/limits/lock-of.ts": [
        'import { agents, sessions } from "../schema.ts";',
        'await db.select().from(agents).innerJoin(sessions, on).for("update", { of: agents });',
      ].join("\n"),
      // A mode M5 cannot read counts as a write lock.
      "packages/db/src/limits/lock-param.ts": [
        'import { agents } from "../schema.ts";',
        'export const of = (lock?: "update" | "share") => db.select().from(agents).for(lock);',
      ].join("\n"),
      "packages/db/src/limits/share.ts": [
        'import { agents } from "../schema.ts";',
        'await db.select().from(agents).for("share");',
      ].join("\n"),
      "packages/db/src/limits/spaced.ts": [
        'import * as schema from "../schema.ts";',
        "await db.delete(schema.agents);",
      ].join("\n"),
      "packages/db/src/limits/raw.ts": [
        'import { sessions } from "../schema.ts";',
        "await db.execute(sql`UPDATE ${sessions} SET title = ''`);",
        'await client.query("INSERT INTO agents (id) VALUES ($1)", [id]);',
        'throw new Error("could not update agents");',
      ].join("\n"),
      "packages/db/src/checkpoints/locked.ts":
        "await db.execute(sql`SELECT 1 FROM agents a JOIN sessions s ON true FOR UPDATE OF a`);",
      "packages/db/src/checkpoints/verbs.ts": [
        "await db.execute(sql`TRUNCATE agents`);",
        "await db.execute(sql`LOCK TABLE sessions IN EXCLUSIVE MODE`);",
      ].join("\n"),
      "packages/db/src/checkpoints/merged.ts":
        "await db.execute(sql`MERGE INTO agents a USING sessions s ON true WHEN MATCHED THEN DELETE`);",
      "packages/db/src/limits/maybe.ts": [
        'import { agents } from "../schema.ts";',
        "const query = flag ? db.select().from(agents) : null;",
        'await query?.for("update");',
      ].join("\n"),
      // A lock on a query a function returns names no table M5 can read.
      "packages/db/src/limits/returned.ts": [
        'import { agents } from "../schema.ts";',
        "const pick = () => db.select().from(agents);",
        'await pick().for("update");',
      ].join("\n"),
      "packages/db/src/checkpoints/listed.ts":
        "await db.execute(sql`SELECT 1 FROM agents a, sessions s WHERE true FOR UPDATE OF s`);",
      // An absent branch adds no SQL, so the other branch's lock counts.
      "packages/db/src/checkpoints/optional.ts":
        "await db.execute(sql`SELECT 1 FROM sessions ${lock ? sql`FOR UPDATE` : undefined}`);",
      // The lock ends the inner query; the outer one and the literal only read.
      "packages/db/src/checkpoints/nested.ts":
        "await db.execute(sql`SELECT (SELECT 1 FROM sessions s FOR UPDATE SKIP LOCKED), 'DELETE FROM agents' FROM agents`);",
      // M5 counts a lock only on a table the locked query names directly: OF
      // a subquery named like a table is a write to an unknown table, OF a
      // bare table a write to it.
      "packages/db/src/checkpoints/derived.ts": [
        "await db.execute(sql`SELECT * FROM (SELECT * FROM agents) AS agents FOR UPDATE OF agents`);",
        "await db.execute(sql`SELECT * FROM sessions WHERE true FOR UPDATE OF sessions`);",
      ].join("\n"),
      "packages/db/src/queries.ts": [
        'import { sessions } from "./schema.ts";',
        "export const all = () => db.select().from(sessions);",
      ].join("\n"),
      "packages/db/src/limits/budget.test.ts": [
        'import { agents } from "../schema.ts";',
        "await db.delete(agents);",
      ].join("\n"),
      "packages/db/src/testing/seed.ts": [
        'import { agents } from "../schema.ts";',
        "await db.insert(agents).values({});",
      ].join("\n"),
    };
    expect(nonOwnerTouches(files, schema, owners)).toEqual({
      writes: [
        `packages/db/src/checkpoints/derived.ts -> ${unknownTable}`,
        "packages/db/src/checkpoints/derived.ts -> sessions",
        "packages/db/src/checkpoints/listed.ts -> sessions",
        "packages/db/src/checkpoints/locked.ts -> agents",
        "packages/db/src/checkpoints/merged.ts -> agents",
        "packages/db/src/checkpoints/nested.ts -> sessions",
        "packages/db/src/checkpoints/optional.ts -> sessions",
        "packages/db/src/checkpoints/verbs.ts -> agents",
        "packages/db/src/checkpoints/verbs.ts -> sessions",
        "packages/db/src/limits/budget.ts -> sessions",
        "packages/db/src/limits/chosen.ts -> agents",
        "packages/db/src/limits/chosen.ts -> sessions",
        "packages/db/src/limits/lock-of.ts -> agents",
        "packages/db/src/limits/lock-param.ts -> agents",
        "packages/db/src/limits/lock.ts -> agents",
        "packages/db/src/limits/lock.ts -> sessions",
        "packages/db/src/limits/maybe.ts -> agents",
        "packages/db/src/limits/raw.ts -> agents",
        "packages/db/src/limits/raw.ts -> sessions",
        `packages/db/src/limits/returned.ts -> ${unknownTable}`,
        "packages/db/src/limits/spaced.ts -> agents",
      ],
      reads: [
        `packages/db/src/checkpoints/derived.ts -> ${unknownTable}`,
        "packages/db/src/checkpoints/derived.ts -> agents",
        "packages/db/src/checkpoints/derived.ts -> sessions",
        "packages/db/src/checkpoints/listed.ts -> agents",
        "packages/db/src/checkpoints/listed.ts -> sessions",
        "packages/db/src/checkpoints/locked.ts -> agents",
        "packages/db/src/checkpoints/locked.ts -> sessions",
        "packages/db/src/checkpoints/merged.ts -> agents",
        "packages/db/src/checkpoints/merged.ts -> sessions",
        "packages/db/src/checkpoints/nested.ts -> agents",
        "packages/db/src/checkpoints/nested.ts -> sessions",
        "packages/db/src/checkpoints/optional.ts -> sessions",
        "packages/db/src/checkpoints/verbs.ts -> agents",
        "packages/db/src/checkpoints/verbs.ts -> sessions",
        "packages/db/src/limits/budget.ts -> agents",
        "packages/db/src/limits/budget.ts -> sessions",
        "packages/db/src/limits/chosen.ts -> agents",
        "packages/db/src/limits/chosen.ts -> sessions",
        "packages/db/src/limits/lock-of.ts -> agents",
        "packages/db/src/limits/lock-of.ts -> sessions",
        "packages/db/src/limits/lock-param.ts -> agents",
        "packages/db/src/limits/lock.ts -> agents",
        "packages/db/src/limits/lock.ts -> sessions",
        "packages/db/src/limits/maybe.ts -> agents",
        "packages/db/src/limits/raw.ts -> agents",
        "packages/db/src/limits/raw.ts -> sessions",
        `packages/db/src/limits/returned.ts -> ${unknownTable}`,
        "packages/db/src/limits/returned.ts -> agents",
        "packages/db/src/limits/share.ts -> agents",
        "packages/db/src/limits/spaced.ts -> agents",
        "packages/db/src/queries.ts -> sessions",
      ],
    });
  });

  test("M5 refuses testing as an owner folder", () => {
    expect(
      tableOwnerGaps(
        owners.replace("| `agents` | `agents` |", "| `agents` | `testing` |"),
        schema,
        [...dbTree, "packages/db/src/testing/seed.ts"],
      ),
    ).toEqual([
      "agents: its owner testing holds test helpers; give it a domain folder",
    ]);
  });

  test("M5 follows tables through re-exports, db/src/index.ts, the package name, dynamic imports and db.query", () => {
    const files: Record<string, string> = {
      "packages/db/src/limits/tables.ts":
        'export { sessions as heldSessions } from "../schema.ts";',
      "packages/db/src/limits/all-tables.ts": 'export * from "./tables.ts";',
      "packages/db/src/limits/reexported.ts": [
        'import { heldSessions } from "./tables.ts";',
        "await db.insert(heldSessions).values({});",
      ].join("\n"),
      "packages/db/src/limits/star.ts": [
        'import * as held from "./all-tables.ts";',
        "await db.update(held.heldSessions).set({});",
      ].join("\n"),
      "packages/db/src/limits/indexed.ts": [
        'import { sessions } from "../index.ts";',
        "await db.delete(sessions);",
      ].join("\n"),
      "packages/db/src/limits/package.ts": [
        'import { agents } from "@werft-ai/db";',
        "await db.insert(agents).values({});",
      ].join("\n"),
      "packages/db/src/limits/dynamic.ts": [
        'const schema = await import("../schema.ts");',
        'const { agents } = await import("../schema.ts");',
        "await db.update(schema.sessions).set({});",
        "await db.select().from(agents);",
      ].join("\n"),
      "packages/db/src/limits/relational.ts":
        "await db.query.agents.findMany();",
      "packages/db/src/limits/default-table.ts": [
        'import { sessions } from "../schema.ts";',
        "export default sessions;",
      ].join("\n"),
      "packages/db/src/limits/defaulted.ts": [
        'import held from "./default-table.ts";',
        "await db.insert(held).values({});",
      ].join("\n"),
      "packages/db/src/limits/unpacked.ts": [
        'const schema = await import("../schema.ts");',
        "const { agents: chosen } = schema;",
        "await db.delete(chosen);",
      ].join("\n"),
      // A cycle of export * does not leave a map short for the file read later.
      "packages/db/src/limits/cycle-a.ts": [
        'export * from "./cycle-b.ts";',
        'export { sessions } from "../schema.ts";',
      ].join("\n"),
      "packages/db/src/limits/cycle-b.ts": 'export * from "./cycle-a.ts";',
      "packages/db/src/limits/cycled.ts": [
        'import { sessions as first } from "./cycle-a.ts";',
        'import { sessions as second } from "./cycle-b.ts";',
        "await db.update(second).set({});",
      ].join("\n"),
      // An import cycle: mix-b re-exports what it imports from mix-a.
      "packages/db/src/limits/mix-a.ts": [
        'import { b } from "./mix-b.ts";',
        'import { sessions } from "../schema.ts";',
        "export { sessions };",
        "await db.select().from(b);",
      ].join("\n"),
      "packages/db/src/limits/mix-b.ts": [
        'import { sessions } from "./mix-a.ts";',
        "export { sessions as b };",
      ].join("\n"),
      "packages/db/src/limits/mixed.ts": [
        'import { b } from "./mix-b.ts";',
        "await db.delete(b);",
      ].join("\n"),
      // export * passes no default; the file's own default stands.
      "packages/db/src/limits/own-default.ts": [
        'import { agents } from "../schema.ts";',
        'export * from "./default-table.ts";',
        "export default agents;",
      ].join("\n"),
      "packages/db/src/limits/own-defaulted.ts": [
        'import kept from "./own-default.ts";',
        "await db.delete(kept);",
      ].join("\n"),
      "packages/db/src/limits/star-only.ts":
        'export * from "./default-table.ts";',
      "packages/db/src/limits/star-defaulted.ts": [
        'import none from "./star-only.ts";',
        "await db.delete(none);",
      ].join("\n"),
      "packages/db/src/limits/override.ts": [
        'import { agents } from "../schema.ts";',
        'export * from "./tables.ts";',
        "export { agents as heldSessions };",
      ].join("\n"),
      "packages/db/src/limits/overridden.ts": [
        'import { heldSessions } from "./override.ts";',
        "await db.delete(heldSessions);",
      ].join("\n"),
      "packages/db/src/limits/unpacked-export.ts":
        'export const { sessions: picked } = await import("../schema.ts");',
      "packages/db/src/limits/picked.ts": [
        'import { picked } from "./unpacked-export.ts";',
        "await db.delete(picked);",
      ].join("\n"),
      "packages/db/src/limits/indexed-names.ts": [
        'import * as schema from "../schema.ts";',
        'await db["delete"](schema["sessions"]);',
        'const mode = "update" as const;',
        "await db.select().from(agents2).for(mode);",
        "await db.select().from(schema.agents).for(mode);",
      ].join("\n"),
      "packages/db/src/limits/default-read.ts": [
        'import { agents } from "../schema.ts";',
        "const { t = agents } = {};",
      ].join("\n"),
      "packages/db/src/limits/shapes.ts": [
        'import { agents, sessions } from "../schema.ts";',
        'const quoted = { "s": sessions };',
        "await db.update(quoted.s).set({});",
        "const { t = agents } = {};",
        "for (const u of [t]) for (const t of [u]) await db.delete(t);",
        "const { d = agents } = {};",
        "await db.update(d).set({});",
      ].join("\n"),
      "packages/db/src/limits/held.ts": [
        'import { agents, sessions } from "../schema.ts";',
        "const kept = { s: sessions };",
        "await db.insert(kept.s).values({});",
        "for (const t of [agents]) await db.delete(t);",
      ].join("\n"),
    };
    expect(nonOwnerTouches(files, schema, owners)).toEqual({
      writes: [
        "packages/db/src/limits/cycled.ts -> sessions",
        "packages/db/src/limits/defaulted.ts -> sessions",
        "packages/db/src/limits/dynamic.ts -> sessions",
        "packages/db/src/limits/held.ts -> agents",
        "packages/db/src/limits/held.ts -> sessions",
        `packages/db/src/limits/indexed-names.ts -> ${unknownTable}`,
        "packages/db/src/limits/indexed-names.ts -> agents",
        "packages/db/src/limits/indexed-names.ts -> sessions",
        "packages/db/src/limits/indexed.ts -> sessions",
        "packages/db/src/limits/mixed.ts -> sessions",
        "packages/db/src/limits/overridden.ts -> agents",
        "packages/db/src/limits/own-defaulted.ts -> agents",
        "packages/db/src/limits/package.ts -> agents",
        "packages/db/src/limits/picked.ts -> sessions",
        "packages/db/src/limits/reexported.ts -> sessions",
        "packages/db/src/limits/shapes.ts -> agents",
        "packages/db/src/limits/shapes.ts -> sessions",
        "packages/db/src/limits/star.ts -> sessions",
        "packages/db/src/limits/unpacked.ts -> agents",
      ],
      reads: [
        "packages/db/src/limits/cycled.ts -> sessions",
        "packages/db/src/limits/default-read.ts -> agents",
        "packages/db/src/limits/default-table.ts -> sessions",
        "packages/db/src/limits/defaulted.ts -> sessions",
        "packages/db/src/limits/dynamic.ts -> agents",
        "packages/db/src/limits/dynamic.ts -> sessions",
        "packages/db/src/limits/held.ts -> agents",
        "packages/db/src/limits/held.ts -> sessions",
        `packages/db/src/limits/indexed-names.ts -> ${unknownTable}`,
        "packages/db/src/limits/indexed-names.ts -> agents",
        "packages/db/src/limits/indexed-names.ts -> sessions",
        "packages/db/src/limits/indexed.ts -> sessions",
        "packages/db/src/limits/mix-a.ts -> sessions",
        "packages/db/src/limits/mixed.ts -> sessions",
        "packages/db/src/limits/overridden.ts -> agents",
        "packages/db/src/limits/own-default.ts -> agents",
        "packages/db/src/limits/own-defaulted.ts -> agents",
        "packages/db/src/limits/package.ts -> agents",
        "packages/db/src/limits/picked.ts -> sessions",
        "packages/db/src/limits/reexported.ts -> sessions",
        "packages/db/src/limits/relational.ts -> agents",
        "packages/db/src/limits/shapes.ts -> agents",
        "packages/db/src/limits/shapes.ts -> sessions",
        "packages/db/src/limits/star.ts -> sessions",
        "packages/db/src/limits/unpacked.ts -> agents",
      ],
    });
  });

  test("M5 reads sql.raw, sql.identifier and plain templates by the names literals and consts give, and counts a table name it cannot read as unknown, in the owner folder too", () => {
    const files: Record<string, string> = {
      "packages/db/src/limits/raw-const.ts": [
        'const T = "sessions";',
        "await db.execute(sql.raw(`delete from ${T}`));",
      ].join("\n"),
      "packages/db/src/limits/raw-dynamic.ts":
        "export const fill = (name: string) => db.execute(sql.raw(`insert into ${name} (id) values (1)`));",
      "packages/db/src/limits/identifier.ts": [
        'const T = "sessions";',
        "await db.execute(sql`DELETE FROM ${sql.identifier(T)}`);",
        "export const peek = (name: string) => db.execute(sql`SELECT * FROM ${sql.identifier(name)}`);",
      ].join("\n"),
      "packages/db/src/limits/plain.ts": [
        "const query = `SELECT id FROM agents WHERE id = ${id}`;",
        "await client.query(query);",
      ].join("\n"),
      // The shape of conversations/turn-sources.ts: a literal list walked.
      "packages/db/src/limits/walked.ts": [
        'for (const table of ["sessions", "agents"] as const) {',
        "  const t = sql.raw(table);",
        "  await tx.execute(sql`SELECT id FROM ${t} WHERE ${sql.raw(`${table}.id`)} = 1 FOR UPDATE`);",
        "}",
      ].join("\n"),
      // A raw fragment that only names a column, and FROM that takes a value.
      "packages/db/src/limits/columns.ts": [
        'await client.query("SELECT 1 FROM agents WHERE x IS DISTINCT FROM " + v);',
        "const a = sql.raw(alias);",
        "await db.execute(sql`SELECT 1 FROM agents WHERE ${a}.id IS DISTINCT FROM ${v} AND extract(epoch FROM ${at}) > 0`);",
      ].join("\n"),
      "packages/db/src/limits/opaque.ts": "await db.execute(sql.raw(build()));",
      "packages/db/src/sql-text.ts": [
        "const text = sql.raw(values.join());",
        "const named = sql.raw(alias);",
        "await db.execute(text);",
        "await db.execute(sql`SELECT ${named}.id FROM agents ${named}`);",
      ].join("\n"),
      "packages/db/src/sessions/rows.ts":
        "export const wipe = (t: unknown) => db.execute(sql`DELETE FROM ${t}`);",
      "packages/db/src/limits/joined.ts":
        'await db.execute(sql.join([sql`DELETE FROM`, sql.identifier("sessions")], sql` `));',
      "packages/db/src/limits/nested.ts": [
        "const t = sql`agents`;",
        "await db.execute(sql`DELETE FROM ${t}`);",
      ].join("\n"),
      "packages/db/src/limits/plus.ts": [
        'const text = "DELETE " + "FROM sessions";',
        "await db.execute(text);",
      ].join("\n"),
      "packages/db/src/limits/qualified.ts": [
        'await db.execute(sql.join([sql`DELETE FROM `, sql.identifier("public"), sql`.`, sql.identifier("sessions")]));',
        "await db.execute(sql.join([sql`UPDATE `, sql.raw(name), sql` SET x = 1`]));",
      ].join("\n"),
      "packages/db/src/limits/tail.ts": [
        'const text = "DELETE " + "FROM agents " + tail;',
        "await db.execute(sql.raw(text));",
      ].join("\n"),
      "packages/db/src/limits/spelled.ts": [
        'import { sql as q } from "drizzle-orm";',
        "await db.execute(q`DELETE /* why */ FROM agents WHERE id = ${id}`);",
        "const sep = flag ? sql` ` : sql`  `;",
        'await db.execute(sql.join([sql`DELETE`, sql`FROM`, sql.identifier("sessions")], sep));',
        "await db.execute(sql`DELETE FROM public.${sql.identifier(name)}`);",
      ].join("\n"),
      "packages/db/src/limits/split.ts":
        'await db.execute(sql.raw("DELETE FR" + "OM " + name));',
      "packages/db/src/limits/upper.ts":
        'await db.execute(sql`UPDATE SESSIONS SET x = 1 WHERE id IN (SELECT id FROM "AGENTS")`);',
      "packages/db/src/limits/upper-alias.ts":
        'await db.execute(sql`SELECT 1 AS ${sql.identifier("AGENTS")}`);',
      "packages/db/src/limits/quoted-note.ts":
        "await db.execute(sql`WITH seed AS (SELECT 1 AS \"agent's count\") UPDATE sessions SET title = NULL -- owner's note`);",
      "packages/db/src/limits/dashes.ts":
        "await db.execute(sql`SELECT regexp_replace(title, '--+', '-') FROM sessions`);",
      "packages/db/src/limits/whole.ts": [
        "const q = sql.raw(input);",
        "await db.execute(sql`${q}`);",
      ].join("\n"),
    };
    expect(nonOwnerTouches(files, schema, owners)).toEqual({
      writes: [
        "packages/db/src/limits/identifier.ts -> sessions",
        "packages/db/src/limits/joined.ts -> sessions",
        "packages/db/src/limits/nested.ts -> agents",
        "packages/db/src/limits/plus.ts -> sessions",
        `packages/db/src/limits/qualified.ts -> ${unknownTable}`,
        "packages/db/src/limits/qualified.ts -> sessions",
        "packages/db/src/limits/quoted-note.ts -> sessions",
        "packages/db/src/limits/raw-const.ts -> sessions",
        `packages/db/src/limits/raw-dynamic.ts -> ${unknownTable}`,
        `packages/db/src/limits/spelled.ts -> ${unknownTable}`,
        "packages/db/src/limits/spelled.ts -> agents",
        "packages/db/src/limits/spelled.ts -> sessions",
        `packages/db/src/limits/split.ts -> ${unknownTable}`,
        "packages/db/src/limits/tail.ts -> agents",
        "packages/db/src/limits/upper.ts -> sessions",
        "packages/db/src/limits/walked.ts -> agents",
        "packages/db/src/limits/walked.ts -> sessions",
        `packages/db/src/sessions/rows.ts -> ${unknownTable}`,
      ],
      reads: [
        "packages/db/src/limits/columns.ts -> agents",
        "packages/db/src/limits/dashes.ts -> sessions",
        `packages/db/src/limits/identifier.ts -> ${unknownTable}`,
        "packages/db/src/limits/identifier.ts -> sessions",
        "packages/db/src/limits/joined.ts -> sessions",
        "packages/db/src/limits/nested.ts -> agents",
        `packages/db/src/limits/opaque.ts -> ${unknownTable}`,
        "packages/db/src/limits/plain.ts -> agents",
        "packages/db/src/limits/plus.ts -> sessions",
        `packages/db/src/limits/qualified.ts -> ${unknownTable}`,
        "packages/db/src/limits/qualified.ts -> sessions",
        "packages/db/src/limits/quoted-note.ts -> sessions",
        "packages/db/src/limits/raw-const.ts -> sessions",
        `packages/db/src/limits/raw-dynamic.ts -> ${unknownTable}`,
        `packages/db/src/limits/spelled.ts -> ${unknownTable}`,
        "packages/db/src/limits/spelled.ts -> agents",
        "packages/db/src/limits/spelled.ts -> sessions",
        `packages/db/src/limits/split.ts -> ${unknownTable}`,
        `packages/db/src/limits/tail.ts -> ${unknownTable}`,
        "packages/db/src/limits/tail.ts -> agents",
        "packages/db/src/limits/upper.ts -> sessions",
        "packages/db/src/limits/walked.ts -> agents",
        "packages/db/src/limits/walked.ts -> sessions",
        `packages/db/src/limits/whole.ts -> ${unknownTable}`,
        `packages/db/src/sessions/rows.ts -> ${unknownTable}`,
        `packages/db/src/sql-text.ts -> ${unknownTable}`,
        "packages/db/src/sql-text.ts -> agents",
      ],
    });
  });

  test("M5 fails a pair the baseline lacks, naming the owner's index.ts, and a baseline line the code no longer needs", () => {
    expect(
      tableTouchProblems(
        {
          writes: [
            "packages/db/src/limits/budget.ts -> sessions",
            `packages/db/src/limits/dynamic.ts -> ${unknownTable}`,
          ],
          reads: [
            "packages/db/src/limits/budget.ts -> sessions",
            `packages/db/src/limits/dynamic.ts -> ${unknownTable}`,
          ],
        },
        {
          writes: [],
          reads: [
            "packages/db/src/limits/budget.ts -> sessions",
            "packages/db/src/limits/old.ts -> agents",
          ],
        },
        owners,
      ),
    ).toEqual([
      "packages/db/src/limits/budget.ts -> sessions: writes a table outside its owner folder; call an entrance function in packages/db/src/sessions/index.ts (add one if there is none) or move the write there",
      `packages/db/src/limits/dynamic.ts -> ${unknownTable}: reads through SQL whose table M5 cannot read (sql.raw or sql.identifier of a value no literal or const gives, or a span where a table name stands); name the table in the SQL, a const or a literal list`,
      `packages/db/src/limits/dynamic.ts -> ${unknownTable}: writes through SQL whose table M5 cannot read (sql.raw or sql.identifier of a value no literal or const gives, or a span where a table name stands); name the table in the SQL, a const or a literal list`,
      "packages/db/src/limits/old.ts -> agents: tests/table-owners.baseline.ts lists it under reads, the code no longer does it; drop the line",
    ]);
  });

  test("M5 joins sql.join chunks with the separator alone, follows @werft-ai/db/<path> imports and counts FOR NO KEY UPDATE as a write", () => {
    const files: Record<string, string> = {
      "packages/db/src/limits/join-word.ts":
        'await db.execute(sql`DELETE FROM ${sql.join([sql.raw("sess"), sql.raw("ons")], sql.raw("i"))}`);',
      "packages/db/src/limits/join-bare.ts":
        'await db.execute(sql`DELETE FROM ${sql.join([sql.raw("age"), sql.raw("nts")])}`);',
      "packages/db/src/limits/subpath.ts": [
        'import { sessions } from "@werft-ai/db/schema";',
        "await db.insert(sessions).values({});",
      ].join("\n"),
      "packages/db/src/limits/no-key.ts":
        "await db.execute(sql`SELECT id FROM agents FOR NO KEY UPDATE`);",
    };
    expect(nonOwnerTouches(files, schema, owners)).toEqual({
      writes: [
        "packages/db/src/limits/join-bare.ts -> agents",
        "packages/db/src/limits/join-word.ts -> sessions",
        "packages/db/src/limits/no-key.ts -> agents",
        "packages/db/src/limits/subpath.ts -> sessions",
      ],
      reads: [
        "packages/db/src/limits/join-bare.ts -> agents",
        "packages/db/src/limits/join-word.ts -> sessions",
        "packages/db/src/limits/no-key.ts -> agents",
        "packages/db/src/limits/subpath.ts -> sessions",
      ],
    });
  });

  test("M5 counts a use of any member of a handle another folder exports as its table, a write where one goes", () => {
    const files: Record<string, string> = {
      "packages/db/src/sessions/handles.ts": [
        'import { agents, sessions } from "../schema.ts";',
        "export const ofSession = { table: sql`${sessions}`, id: sql`${sessions.id}` };",
        "export const mixed = { a: sql`${sessions}`, b: sql`${agents}` };",
        "export const ofAgent = { table: sql`${agents}`, id: sql`${agents.id}` };",
        "export const plain = { n: 1 };",
        "export const short = { sessions };",
        "await db.select().from(ofSession.table);",
      ].join("\n"),
      "packages/db/src/sessions/index.ts":
        'export { mixed, ofAgent, ofSession, plain, short } from "./handles.ts";',
      "packages/db/src/limits/reader.ts": [
        'import { ofSession, plain } from "../sessions/index.ts";',
        "await db.select({ id: ofSession.id, n: plain.n }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/joiner.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "await db.select().from(other).innerJoin(ofSession.table, on);",
      ].join("\n"),
      "packages/db/src/limits/builder-write.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "await db.update(ofSession.table).set({});",
      ].join("\n"),
      "packages/db/src/limits/text-write.ts": [
        'import { ofSession as held } from "../sessions/index.ts";',
        "await db.execute(sql`UPDATE ${held.table} SET title = ''`);",
      ].join("\n"),
      "packages/db/src/limits/spaced-write.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "await db.delete(kiel.ofSession.table);",
      ].join("\n"),
      "packages/db/src/limits/mixed-use.ts": [
        'import { mixed } from "../sessions/handles.ts";',
        "await db.select().from(mixed.a);",
      ].join("\n"),
      // A handle's table named by a shorthand property.
      "packages/db/src/limits/short-write.ts": [
        'import { short } from "../sessions/index.ts";',
        "await db.update(short.sessions).set({});",
      ].join("\n"),
      // A handle under a local name is the same handle.
      "packages/db/src/limits/local-read.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const h = ofSession;",
        "await db.select().from(h.table);",
      ].join("\n"),
      "packages/db/src/limits/local-write.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "const h = kiel.ofSession;",
        "await db.execute(sql`DELETE FROM ${h.table}`);",
      ].join("\n"),
      // A member taken apart from a handle, by its name or another.
      "packages/db/src/limits/picked-read.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const { table } = ofSession;",
        "await db.select().from(table);",
      ].join("\n"),
      "packages/db/src/limits/picked-write.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "const { table: t } = kiel.ofSession;",
        "await db.execute(sql`UPDATE ${t} SET title = ''`);",
      ].join("\n"),
      // A handle taken apart from a module, imported whole or loaded later.
      "packages/db/src/limits/space-picked.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "const { ofSession } = kiel;",
        "await db.select({ id: ofSession.id }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/loaded-picked.ts": [
        'const { ofSession: held } = await import("../sessions/index.ts");',
        "await db.update(held.table).set({});",
      ].join("\n"),
      // Each function's name taken apart is its own, the same name or not.
      "packages/db/src/limits/space-two.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "function read() { const { ofSession: h } = kiel; return db.select({ id: h.id }).from(other); }",
        "function count() { const { plain: h } = kiel; return h.n; }",
      ].join("\n"),
      // A table taken apart from a module in a function is that binding's.
      "packages/db/src/limits/taken-write.ts": [
        'import * as schema from "../schema.ts";',
        "function drop() { const { sessions: gone } = schema; return db.delete(gone); }",
      ].join("\n"),
      // A name taken apart in a function hides, and does not replace, the
      // file's import of the same name.
      "packages/db/src/limits/shadow-name.ts": [
        'import { agents as t } from "../schema.ts";',
        'import * as kiel from "../sessions/index.ts";',
        "function count() { const { plain: t } = kiel; return t.n; }",
      ].join("\n"),
      "packages/db/src/limits/shadow-top.ts": [
        'import { ofSession as h } from "../sessions/index.ts";',
        'import * as kiel from "../sessions/index.ts";',
        "function count() { const { plain: h } = kiel; return h.n; }",
        "await db.select().from(h.table);",
      ].join("\n"),
      // A module bound in a function is that function's: the file's import
      // of the same name stays what it was.
      "packages/db/src/limits/space-shadow.ts": [
        'import * as kiel from "../sessions/index.ts";',
        'async function other() { const kiel = await import("../schema.ts"); return db.delete(kiel.agents); }',
        "function read() { const { ofSession } = kiel; return db.select({ id: ofSession.id }).from(other); }",
      ].join("\n"),
      // A table a sessions module took apart from a handle and passed on.
      "packages/db/src/sessions/re-picked.ts": [
        'import { ofSession } from "./handles.ts";',
        "export const { table: sessionTable } = ofSession;",
      ].join("\n"),
      "packages/db/src/limits/re-picked-use.ts": [
        'import { sessionTable } from "../sessions/re-picked.ts";',
        "await db.delete(sessionTable);",
      ].join("\n"),
      // A module bound below the function that takes it apart, called later.
      "packages/db/src/limits/late-module.ts": [
        "function drop() { const { sessions } = schema; return db.delete(sessions); }",
        'const schema = await import("../schema.ts");',
        "await drop();",
      ].join("\n"),
      // A table taken apart from a handle, passed on by a name of its own.
      "packages/db/src/sessions/re-named.ts": [
        'import { ofSession } from "./handles.ts";',
        "const { table: namedTable } = ofSession;",
        "export { namedTable };",
      ].join("\n"),
      "packages/db/src/limits/re-named-use.ts": [
        'import { namedTable } from "../sessions/re-named.ts";',
        "await db.delete(namedTable);",
      ].join("\n"),
      // A member taken apart from a handle taken apart from a module.
      "packages/db/src/limits/nested-picked.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "function read() { const { ofSession: { table } } = kiel; return db.select().from(table); }",
      ].join("\n"),
      // A table taken apart two deep from a module and passed on.
      "packages/db/src/sessions/deep-export.ts": [
        'import * as held from "./handles.ts";',
        "export const { ofSession: { table: deepTable } } = held;",
      ].join("\n"),
      "packages/db/src/limits/deep-use.ts": [
        'import { deepTable } from "../sessions/deep-export.ts";',
        "await db.select().from(deepTable);",
      ].join("\n"),
      // A handle passed on under another name.
      "packages/db/src/sessions/renamed.ts": [
        'import { ofSession } from "./handles.ts";',
        "export const linkedSession = ofSession;",
      ].join("\n"),
      "packages/db/src/sessions/renamed-list.ts": [
        'import { ofSession } from "./handles.ts";',
        "const listedSession = ofSession;",
        "export { listedSession };",
      ].join("\n"),
      "packages/db/src/limits/renamed-list-use.ts": [
        'import { listedSession } from "../sessions/renamed-list.ts";',
        "await db.select({ id: listedSession.id }).from(other);",
      ].join("\n"),
      "packages/db/src/sessions/fields.ts": [
        'import { sessions } from "../schema.ts";',
        "const fields = { id: sessions.id };",
        "const fieldsOut = fields;",
        "export { fieldsOut };",
      ].join("\n"),
      // Another function's const of the same name is not the module's.
      "packages/db/src/sessions/fields-shadowed.ts": [
        'import { sessions } from "../schema.ts";',
        "const fields = { id: sessions.id };",
        "const shadowedOut = fields;",
        "export { shadowedOut };",
        'function label() { const fields = { label: "x" }; return fields; }',
      ].join("\n"),
      "packages/db/src/limits/fields-shadowed-use.ts": [
        'import { shadowedOut } from "../sessions/fields-shadowed.ts";',
        "await db.select({ id: shadowedOut.id }).from(other);",
      ].join("\n"),
      // An object whose function values name the object itself.
      "packages/db/src/limits/self-ref.ts": [
        "const routes = { a: () => routes.b(), b: () => 1 };",
        "await routes.a();",
      ].join("\n"),
      // A handle chosen by a branch is still that handle.
      "packages/db/src/limits/optional-parent.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function read(withParent: boolean) { const parent = withParent ? ofSession : undefined; if (parent) return db.select({ id: parent.id }).from(other); }",
      ].join("\n"),
      // Two handles of different tables a branch chooses between: M5 cannot say which.
      "packages/db/src/limits/branch-two.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        'import { agents } from "../schema.ts";',
        "function read(fromSession: boolean) { const row = fromSession ? { id: agents.id } : ofSession; return db.select({ id: row.id }).from(other); }",
      ].join("\n"),
      "packages/db/src/limits/optional-spread.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function read(withParent: boolean) { const parent = withParent ? { ...ofSession } : undefined; if (parent) return db.select({ id: parent.id }).from(other); }",
      ].join("\n"),
      "packages/db/src/limits/spread-select.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "await db.select({ ...ofSession }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/spread-space.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "await db.select({ ...kiel.ofSession }).from(other);",
      ].join("\n"),
      // A handle of several tables spread whole reads each of them.
      "packages/db/src/limits/mixed-spread.ts": [
        'import { mixed } from "../sessions/handles.ts";',
        "await db.select({ ...mixed }).from(other);",
      ].join("\n"),
      // A handle chosen by a branch, spread whole: each table either side names.
      "packages/db/src/limits/branch-spread.ts": [
        'import { mixed, ofSession } from "../sessions/index.ts";',
        "function read(withAgent: boolean) { return db.select({ ...(withAgent ? mixed : ofSession) }).from(other); }",
      ].join("\n"),
      // A member of a handle of several tables in SQL text: an unknown table.
      "packages/db/src/limits/mixed-sql.ts": [
        'import { sql } from "drizzle-orm";',
        'import { mixed } from "../sessions/index.ts";',
        "await db.execute(sql`SELECT * FROM ${mixed.a}`);",
      ].join("\n"),
      // Written through a member of a handle of several tables: an unknown table.
      "packages/db/src/limits/mixed-update.ts": [
        'import { sql } from "drizzle-orm";',
        'import { mixed } from "../sessions/index.ts";',
        "await db.execute(sql`UPDATE ${mixed.a} SET n = 1`);",
      ].join("\n"),
      // A handle kept in an object of this file.
      "packages/db/src/limits/held-handles.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const tables = { parent: ofSession };",
        "await db.select({ id: tables.parent.id }).from(other);",
      ].join("\n"),
      // A handle taken apart from an object of this file.
      "packages/db/src/limits/held-picked.ts": [
        'import { agents } from "../schema.ts";',
        'import { ofSession } from "../sessions/index.ts";',
        "const tables = { parent: ofSession, agent: { id: agents.id } };",
        "const { parent } = tables;",
        "await db.select({ id: parent.id }).from(other);",
      ].join("\n"),
      // A column taken apart, nested, from an object of this file.
      "packages/db/src/limits/held-nested.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const tables = { parent: ofSession };",
        "const { parent: { id } } = tables;",
        "await db.select({ id }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/held-deep.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const tables = { inner: { parent: ofSession } };",
        "const { inner: { parent } } = tables;",
        "await db.select({ id: parent.id }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-handle.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "await db.select(ofSession).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-nested.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "await db.select({ session: ofSession }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-on.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "await db.selectDistinctOn([other.id], ofSession).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-helper.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const fields = () => ({ session: ofSession });",
        "await db.select(fields()).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-helper-aliased.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const fields = () => ({ session: ofSession });",
        "const selectedFields = fields;",
        "await db.select(selectedFields()).from(other);",
      ].join("\n"),
      // A condition called where it stands: each function's handles, and
      // each is handed what the call hands.
      "packages/db/src/limits/select-chosen-called.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const fullFields = () => ({ session: ofSession });",
        "const basicFields = () => ({ agent: ofAgent });",
        "await db.select((detailed ? fullFields : basicFields)()).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-chosen-handed.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readFull = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readBasic = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "await (detailed ? readFull : readBasic)(ofSession, ofAgent);",
      ].join("\n"),
      // A function given a default where it may be missing: either one.
      "packages/db/src/limits/select-fallback.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const readDefault = (h: typeof ofSession) =>",
        "  db.select({ id: h.id }).from(other);",
        "await (override ?? readDefault)(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-fallback-named.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const readDefault = (h: typeof ofSession) =>",
        "  db.select({ id: h.id }).from(other);",
        "const read = override || readDefault;",
        "await read(ofSession);",
      ].join("\n"),
      // A method of an object of this file chosen by a default, and one
      // called where it is: each is handed what the call hands.
      "packages/db/src/limits/select-method-fallback.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const reader = {",
        "  read(h: typeof ofSession) {",
        "    return db.select({ id: h.id }).from(other);",
        "  },",
        "  readAgent: (h: typeof ofAgent) => db.select({ v: h.id }).from(other),",
        "};",
        "await (override ?? reader.read)(ofSession);",
        "await reader.readAgent(ofAgent);",
      ].join("\n"),
      "packages/db/src/limits/select-shorthand.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const read = (h: typeof ofSession) => db.select({ id: h.id }).from(other);",
        "const reader = { read };",
        "await reader.read(ofSession);",
      ].join("\n"),
      // A member taken out under another name, and a function held under
      // another key.
      "packages/db/src/limits/select-member-renamed.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const reader = {",
        "  read(h: typeof ofSession) {",
        "    return db.select({ id: h.id }).from(other);",
        "  },",
        "};",
        "const run = reader.read;",
        "await run(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-member-picked.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const reader = {",
        "  read(h: typeof ofSession) {",
        "    return db.select({ id: h.id }).from(other);",
        "  },",
        "};",
        "const { read: run } = reader;",
        "await run(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-member-default.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const readDefault = (h: typeof ofSession) =>",
        "  db.select({ id: h.id }).from(other);",
        "const reader: { read?: typeof readDefault } = {};",
        "const { read: run = readDefault } = reader;",
        "await run(ofSession);",
      ].join("\n"),
      // The member a spread brings in, and the default where it may be
      // missing: each reads its own table.
      "packages/db/src/limits/select-member-spread.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readDefault = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const overrides = {",
        "  read: (h: typeof ofSession, _: typeof ofAgent) =>",
        "    db.select({ id: h.id }).from(other),",
        "};",
        "const reader = { ...overrides };",
        "const { read: run = readDefault } = reader;",
        "await run(ofSession, ofAgent);",
      ].join("\n"),
      // A spread chosen by a condition: each branch's member, and the
      // property before it where a branch does not name the key.
      "packages/db/src/limits/select-member-chosen.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readDetailed = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readCompact = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const reader = {",
        "  ...(detailed ? { read: readDetailed } : { read: readCompact }),",
        "};",
        "await reader.read(ofSession, ofAgent);",
      ].join("\n"),
      "packages/db/src/limits/select-member-partial.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const reader = {",
        "  read: readBase,",
        "  ...(detailed ? { read: readDetailed } : undefined),",
        "};",
        "await reader.read(ofSession, ofAgent);",
      ].join("\n"),
      // A spread of an object without the key leaves the property before it.
      // The same with the choice held in an object of its own.
      "packages/db/src/limits/select-member-nested.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const overrides = {",
        "  ...(detailed ? { read: readDetailed } : undefined),",
        "};",
        "const reader = { read: readBase, ...overrides };",
        "await reader.read(ofSession, ofAgent);",
      ].join("\n"),
      // The same with the choice written as an `&&`.
      "packages/db/src/limits/select-member-guarded.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const overrides = { ...(detailed && { read: readDetailed }) };",
        "const reader = { read: readBase, ...overrides };",
        "await reader.read(ofSession, ofAgent);",
      ].join("\n"),
      // The object itself chosen by a condition.
      "packages/db/src/limits/select-member-ternary.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const reader = detailed ? { read: readDetailed } : { read: readBase };",
        "await reader.read(ofSession, ofAgent);",
      ].join("\n"),
      // The object a function of this file returns.
      "packages/db/src/limits/select-member-factory.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const makeReader = () =>",
        "  detailed ? { read: readDetailed } : { read: readBase };",
        "const reader = makeReader();",
        "await reader.read(ofSession, ofAgent);",
      ].join("\n"),
      // A member chosen by a key: a literal, one a condition chooses, or one
      // known only at run time.
      "packages/db/src/limits/select-member-literal-key.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readers = { base: readBase, detailed: readDetailed };",
        'await readers["base"](ofSession, ofAgent);',
      ].join("\n"),
      "packages/db/src/limits/select-member-keyed.ts": [
        'import { mixed, ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readMixed = (_: typeof ofSession, __: typeof ofAgent, h: typeof mixed) =>",
        "  db.select({ v: h.a }).from(other);",
        "const readers = { base: readBase, again: readDetailed, detailed: readMixed };",
        'const mode = detailed ? "base" : "again";',
        "await readers[mode](ofSession, ofAgent, mixed);",
      ].join("\n"),
      "packages/db/src/limits/select-member-any-key.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readers = { base: readBase, detailed: readDetailed };",
        "await readers[String(mode)](ofSession, ofAgent);",
      ].join("\n"),
      // A key known only at run time: the members spreads bring too.
      "packages/db/src/limits/select-member-any-key-spread.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const baseReaders = { base: readBase };",
        "const readers = { ...baseReaders, detailed: readDetailed };",
        "await readers[String(mode)](ofSession, ofAgent);",
      ].join("\n"),
      // A key's const is the one bound where it is used.
      "packages/db/src/limits/select-member-key-scoped.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readers = { base: readBase, detailed: readDetailed };",
        "async function run() {",
        '  const mode = "base";',
        "  await readers[mode](ofSession, ofAgent);",
        "}",
        "function other() {",
        '  const mode = "detailed";',
        "  return mode;",
        "}",
      ].join("\n"),
      // A member the factory is handed.
      "packages/db/src/limits/select-member-factory-callback.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const makeReader = (read: typeof readBase) => ({ read });",
        "const reader = makeReader(readBase);",
        "await reader.read(ofSession, ofAgent);",
      ].join("\n"),
      // Callbacks handed on through other callbacks, and one read where the
      // call index is first asked for.
      "packages/db/src/limits/select-member-wrapped.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const callReader = (read: typeof readBase) => read(ofSession, ofAgent);",
        "const withReader = (run: typeof callReader) => run(readBase);",
        "await withReader(callReader);",
      ].join("\n"),
      "packages/db/src/limits/select-member-first-asked.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const run = (read: typeof pick) =>",
        "  db.select(read(ofSession, ofAgent)).from(other);",
        "const pick = (h: typeof ofSession, _: typeof ofAgent) => ({ id: h.id });",
        "await run(pick);",
      ].join("\n"),
      // Members under a computed name.
      "packages/db/src/limits/select-member-computed-const.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        'const baseKey = "base";',
        "const readers = { [baseKey]: readBase, detailed: readDetailed };",
        "await readers.base(ofSession, ofAgent);",
      ].join("\n"),
      "packages/db/src/limits/select-member-computed-any.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        'const baseKey = "base";',
        "const readers = { [baseKey]: readBase, detailed: readDetailed };",
        "await readers[String(mode)](ofSession, ofAgent);",
      ].join("\n"),
      "packages/db/src/limits/select-member-computed-override.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        'const baseKey = "base";',
        "const baseReaders = { base: readBase };",
        "const readers = { ...baseReaders, [baseKey]: readDetailed };",
        "await readers.base(ofSession, ofAgent);",
      ].join("\n"),
      "packages/db/src/limits/select-member-computed-unknown.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readers = { base: readBase, [String(mode)]: readDetailed };",
        "await readers.base(ofSession, ofAgent);",
      ].join("\n"),
      // A key whose value is not one const's: a let, an import.
      "packages/db/src/limits/select-member-key-let.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readers = { base: readBase, detailed: readDetailed };",
        'let mode = "base";',
        'if (detailed) mode = "detailed";',
        "await readers[mode](ofSession, ofAgent);",
      ].join("\n"),
      "packages/db/src/limits/select-member-key-imported.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        'import { mode } from "./modes.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readers = { base: readBase, detailed: readDetailed };",
        "await readers[mode](ofSession, ofAgent);",
        "function other() {",
        '  const mode = "base";',
        "  return mode;",
        "}",
      ].join("\n"),
      // A key and a member name both known only at run time.
      "packages/db/src/limits/select-member-any-both.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readers = { [String(name)]: readBase };",
        "await readers[String(mode)](ofSession, ofAgent);",
      ].join("\n"),
      // An override a later pass of the call index finds, in place of the
      // members an earlier one filed the call under.
      "packages/db/src/limits/select-member-override-late.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const readDetailed = (_: typeof ofSession, h: typeof ofAgent) =>",
        "  db.select({ v: h.id }).from(other);",
        "const readOther = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "const makeOverride = () => ({ read: readDetailed });",
        "const build = (make: typeof makeOverride) => {",
        "  const reader = { read: detailed ? readBase : readOther, ...make() };",
        "  return reader.read(ofSession, ofAgent);",
        "};",
        "await build(makeOverride);",
      ].join("\n"),
      "packages/db/src/limits/select-member-extras.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const readBase = (h: typeof ofSession) =>",
        "  db.select({ id: h.id }).from(other);",
        'const extras = { label: "x" };',
        "const reader = { read: readBase, ...extras };",
        "await reader.read(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-key-renamed.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const read = (h: typeof ofSession) => db.select({ id: h.id }).from(other);",
        "const reader = { run: read };",
        "await reader.run(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-returned.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "function fields(all: boolean) {",
        "  if (all) return { session: ofSession };",
        "  return { agent: ofAgent };",
        "}",
        "await db.select(fields(true)).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-picked.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function fields() {",
        "  return { session: ofSession };",
        "}",
        "await db.select({ picked: fields() }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-default.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function fields(session = ofSession) {",
        "  return { session };",
        "}",
        "await db.select({ picked: fields() }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/select-taken.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function read({ table, id } = ofSession) {",
        "  return db.select({ id }).from(table);",
        "}",
        "await read();",
      ].join("\n"),
      "packages/db/src/limits/select-taken-space.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "function read({ table, id } = kiel.ofSession) {",
        "  return db.select({ id }).from(table);",
        "}",
        "await read();",
      ].join("\n"),
      "packages/db/src/limits/select-handed.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "function read({ table, id }: typeof kiel.ofSession) {",
        "  return db.select({ id }).from(table);",
        "}",
        "await read(kiel.ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-handed-plain.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const read = (h: typeof ofSession) =>",
        "  db.select({ id: h.id }).from(other);",
        "await read(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/sql-taken.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function drop({ table } = ofSession) {",
        "  return db.execute(sql`DELETE FROM ${table}`);",
        "}",
        "await drop();",
      ].join("\n"),
      "packages/db/src/limits/drop-nested.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "async function drop(options: { target: typeof ofSession }) {",
        "  await db.delete(options.target.table);",
        "}",
        "await drop({ target: ofSession });",
      ].join("\n"),
      // One helper handed two handles: a member is each one's table.
      "packages/db/src/limits/select-handed-two.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const read = (h: typeof ofSession | typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "await read(ofSession);",
        "await read(ofAgent);",
      ].join("\n"),
      "packages/db/src/limits/drop-spread.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const opts = { target: ofSession };",
        "async function drop(options: { target: typeof ofSession }) {",
        "  await db.delete(options.target.table);",
        "}",
        "await drop({ ...opts });",
      ].join("\n"),
      "packages/db/src/limits/select-method-const.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const reader = {",
        "  read(h: typeof ofSession) {",
        "    return db.select({ id: h.id }).from(other);",
        "  },",
        "} as const;",
        "await reader.read(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-method-arrow.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const reader = {",
        "  read: (h: typeof ofSession) => db.select({ id: h.id }).from(other),",
        "} satisfies Record<string, unknown>;",
        "await reader.read(ofSession);",
      ].join("\n"),
      // A handle named only in a type reads nothing.
      "packages/db/src/limits/type-only.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const shapes = { check: (h: typeof ofSession) => h === undefined };",
        "export const checked = shapes.check;",
      ].join("\n"),
      "packages/db/src/limits/mixed-handed.ts": [
        'import { mixed } from "../sessions/index.ts";',
        "function read(fields: typeof mixed) {",
        "  return db.select(fields).from(other);",
        "}",
        "await read(mixed);",
      ].join("\n"),
      // Handed a mixed handle and another: a member is any of their tables,
      // the mixed one's unknown member too.
      "packages/db/src/limits/mixed-two.ts": [
        'import { mixed, ofSession } from "../sessions/index.ts";',
        "function read(h: { id: unknown }) {",
        "  return db.select({ v: h.id }).from(other);",
        "}",
        "await read(mixed);",
        "await read(ofSession);",
      ].join("\n"),
      // A spread that names the key later hides the handle before it: no
      // write; the argument still names the handle, a read.
      "packages/db/src/limits/drop-shadowed.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const disabled = { target: undefined };",
        "async function drop(options: { target?: typeof ofSession }) {",
        "  if (options.target) await db.delete(options.target.table);",
        "}",
        "await drop({ target: ofSession, ...disabled });",
      ].join("\n"),
      // The same through a const named after the options it holds.
      "packages/db/src/limits/drop-aliased.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const disabled = { target: undefined };",
        "const override = disabled;",
        "async function drop(options: { target?: typeof ofSession }) {",
        "  if (options.target) await db.delete(options.target.table);",
        "}",
        "await drop({ target: ofSession, ...override });",
      ].join("\n"),
      // A function chosen by a condition is handed what the call hands:
      // each branch reads its own parameter, so each table is the branch's.
      "packages/db/src/limits/select-chosen.ts": [
        'import { ofAgent, ofSession } from "../sessions/index.ts";',
        "const readAll = (h: typeof ofSession, _: typeof ofAgent) =>",
        "  db.select({ id: h.id }).from(other);",
        "function readOpen(_: typeof ofSession, h: typeof ofAgent) {",
        "  return db.select({ v: h.id }).from(other);",
        "}",
        "const read = includeClosed ? readAll : readOpen;",
        "await read(ofSession, ofAgent);",
      ].join("\n"),
      // So is one called by another const name.
      "packages/db/src/limits/select-aliased.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const readOpen = (h: typeof ofSession) =>",
        "  db.select({ id: h.id }).from(other);",
        "const sessionsOf = readOpen;",
        "await sessionsOf(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-satisfies.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "type Reader = (h: typeof ofSession) => unknown;",
        "const read = ((h: typeof ofSession) =>",
        "  db.select({ id: h.id }).from(other)) satisfies Reader;",
        "await read(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-method.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const reader = {",
        "  read(h: typeof ofSession) {",
        "    return db.select({ id: h.id }).from(other);",
        "  },",
        "};",
        "await reader.read(ofSession);",
      ].join("\n"),
      "packages/db/src/limits/select-inner.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "export async function read() {",
        "  function fields() {",
        "    return { session: ofSession };",
        "  }",
        "  return db.select(fields()).from(other);",
        "}",
      ].join("\n"),
      "packages/db/src/limits/select-space.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "await db.selectDistinct(kiel.ofSession).from(other);",
      ].join("\n"),
      "packages/db/src/limits/held-chain.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const tables = { inner: { parent: ofSession } };",
        "await db.select({ id: tables.inner.parent.id }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/fields-use.ts": [
        'import { fieldsOut } from "../sessions/fields.ts";',
        "await db.select({ id: fieldsOut.id }).from(other);",
      ].join("\n"),
      "packages/db/src/limits/renamed-use.ts": [
        'import { linkedSession } from "../sessions/renamed.ts";',
        "await db.select({ id: linkedSession.id }).from(other);",
      ].join("\n"),
      // A handle passed on by a module that took it apart.
      "packages/db/src/limits/passed.ts": [
        'import * as kiel from "../sessions/index.ts";',
        "export const { ofSession: passedOn } = kiel;",
      ].join("\n"),
      "packages/db/src/limits/passed-use.ts": [
        'import { passedOn } from "./passed.ts";',
        "await db.delete(passedOn.table);",
      ].join("\n"),
      // A name is the binding nearest its use: another function's binding
      // of the same name, taken from a handle or not, is not it.
      "packages/db/src/limits/picked-near.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function read() { const { table } = ofSession; return db.select().from(table); }",
        "function other(options) { const { table } = options; return table; }",
      ].join("\n"),
      "packages/db/src/limits/picked-plain.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "function other(options) { const { table } = options; return db.select().from(table); }",
        "function take() { const { table } = ofSession; }",
      ].join("\n"),
      // A member taken apart from a handle, bound nearest, is its table even
      // where another function binds the name to another table.
      "packages/db/src/limits/picked-over-const.ts": [
        'import { agents } from "../schema.ts";',
        'import { ofSession } from "../sessions/index.ts";',
        "function other() { const table = agents; return table; }",
        "function drop() { const { table } = ofSession; return db.execute(sql`DELETE FROM ${table}`); }",
      ].join("\n"),
      // Taking a member apart is no use of it.
      "packages/db/src/limits/picked-only.ts": [
        'import { ofSession } from "../sessions/index.ts";',
        "const { table, id: key } = ofSession;",
      ].join("\n"),
      // A cycle of export * does not leave a handle out for the file read later.
      "packages/db/src/sessions/hcycle-a.ts": [
        'export * from "./hcycle-b.ts";',
        'import { sessions } from "../schema.ts";',
        "export const looped = { table: sql`${sessions}` };",
      ].join("\n"),
      "packages/db/src/sessions/hcycle-b.ts": 'export * from "./hcycle-a.ts";',
      "packages/db/src/limits/hcycled.ts": [
        'import { looped as first } from "../sessions/hcycle-a.ts";',
        'import { looped as second } from "../sessions/hcycle-b.ts";',
        "await db.select().from(first.table);",
        "await db.update(second.table).set({});",
      ].join("\n"),
    };
    expect(nonOwnerTouches(files, schema, owners)).toEqual({
      writes: [
        "packages/db/src/limits/builder-write.ts -> sessions",
        "packages/db/src/limits/drop-nested.ts -> sessions",
        "packages/db/src/limits/drop-spread.ts -> sessions",
        "packages/db/src/limits/hcycled.ts -> sessions",
        "packages/db/src/limits/late-module.ts -> sessions",
        "packages/db/src/limits/loaded-picked.ts -> sessions",
        "packages/db/src/limits/local-write.ts -> sessions",
        `packages/db/src/limits/mixed-update.ts -> ${unknownTable}`,
        "packages/db/src/limits/passed-use.ts -> sessions",
        "packages/db/src/limits/picked-over-const.ts -> sessions",
        "packages/db/src/limits/picked-write.ts -> sessions",
        "packages/db/src/limits/re-named-use.ts -> sessions",
        "packages/db/src/limits/re-picked-use.ts -> sessions",
        "packages/db/src/limits/short-write.ts -> sessions",
        "packages/db/src/limits/space-shadow.ts -> agents",
        "packages/db/src/limits/spaced-write.ts -> sessions",
        "packages/db/src/limits/sql-taken.ts -> sessions",
        "packages/db/src/limits/taken-write.ts -> sessions",
        "packages/db/src/limits/text-write.ts -> sessions",
      ],
      reads: [
        "packages/db/src/limits/branch-spread.ts -> agents",
        "packages/db/src/limits/branch-spread.ts -> sessions",
        `packages/db/src/limits/branch-two.ts -> ${unknownTable}`,
        "packages/db/src/limits/branch-two.ts -> agents",
        "packages/db/src/limits/builder-write.ts -> sessions",
        "packages/db/src/limits/deep-use.ts -> sessions",
        "packages/db/src/limits/drop-aliased.ts -> sessions",
        "packages/db/src/limits/drop-nested.ts -> sessions",
        "packages/db/src/limits/drop-shadowed.ts -> sessions",
        "packages/db/src/limits/drop-spread.ts -> sessions",
        "packages/db/src/limits/fields-shadowed-use.ts -> sessions",
        "packages/db/src/limits/fields-use.ts -> sessions",
        "packages/db/src/limits/hcycled.ts -> sessions",
        "packages/db/src/limits/held-chain.ts -> sessions",
        "packages/db/src/limits/held-deep.ts -> sessions",
        "packages/db/src/limits/held-handles.ts -> sessions",
        "packages/db/src/limits/held-nested.ts -> sessions",
        "packages/db/src/limits/held-picked.ts -> agents",
        "packages/db/src/limits/held-picked.ts -> sessions",
        "packages/db/src/limits/joiner.ts -> sessions",
        "packages/db/src/limits/late-module.ts -> sessions",
        "packages/db/src/limits/loaded-picked.ts -> sessions",
        "packages/db/src/limits/local-read.ts -> sessions",
        "packages/db/src/limits/local-write.ts -> sessions",
        "packages/db/src/limits/mixed-handed.ts -> agents",
        "packages/db/src/limits/mixed-handed.ts -> sessions",
        "packages/db/src/limits/mixed-spread.ts -> agents",
        "packages/db/src/limits/mixed-spread.ts -> sessions",
        `packages/db/src/limits/mixed-sql.ts -> ${unknownTable}`,
        `packages/db/src/limits/mixed-two.ts -> ${unknownTable}`,
        "packages/db/src/limits/mixed-two.ts -> agents",
        "packages/db/src/limits/mixed-two.ts -> sessions",
        `packages/db/src/limits/mixed-update.ts -> ${unknownTable}`,
        `packages/db/src/limits/mixed-use.ts -> ${unknownTable}`,
        "packages/db/src/limits/nested-picked.ts -> sessions",
        "packages/db/src/limits/optional-parent.ts -> sessions",
        "packages/db/src/limits/optional-spread.ts -> sessions",
        "packages/db/src/limits/passed-use.ts -> sessions",
        "packages/db/src/limits/picked-near.ts -> sessions",
        "packages/db/src/limits/picked-over-const.ts -> agents",
        "packages/db/src/limits/picked-over-const.ts -> sessions",
        "packages/db/src/limits/picked-read.ts -> sessions",
        "packages/db/src/limits/picked-write.ts -> sessions",
        "packages/db/src/limits/re-named-use.ts -> sessions",
        "packages/db/src/limits/re-picked-use.ts -> sessions",
        "packages/db/src/limits/reader.ts -> sessions",
        "packages/db/src/limits/renamed-list-use.ts -> sessions",
        "packages/db/src/limits/renamed-use.ts -> sessions",
        "packages/db/src/limits/select-aliased.ts -> sessions",
        "packages/db/src/limits/select-chosen-called.ts -> agents",
        "packages/db/src/limits/select-chosen-called.ts -> sessions",
        "packages/db/src/limits/select-chosen-handed.ts -> agents",
        "packages/db/src/limits/select-chosen-handed.ts -> sessions",
        "packages/db/src/limits/select-chosen.ts -> agents",
        "packages/db/src/limits/select-chosen.ts -> sessions",
        "packages/db/src/limits/select-default.ts -> sessions",
        "packages/db/src/limits/select-fallback-named.ts -> sessions",
        "packages/db/src/limits/select-fallback.ts -> sessions",
        "packages/db/src/limits/select-handed-plain.ts -> sessions",
        "packages/db/src/limits/select-handed-two.ts -> agents",
        "packages/db/src/limits/select-handed-two.ts -> sessions",
        "packages/db/src/limits/select-handed.ts -> sessions",
        "packages/db/src/limits/select-handle.ts -> sessions",
        "packages/db/src/limits/select-helper-aliased.ts -> sessions",
        "packages/db/src/limits/select-helper.ts -> sessions",
        "packages/db/src/limits/select-inner.ts -> sessions",
        "packages/db/src/limits/select-key-renamed.ts -> sessions",
        "packages/db/src/limits/select-member-any-both.ts -> sessions",
        "packages/db/src/limits/select-member-any-key-spread.ts -> agents",
        "packages/db/src/limits/select-member-any-key-spread.ts -> sessions",
        "packages/db/src/limits/select-member-any-key.ts -> agents",
        "packages/db/src/limits/select-member-any-key.ts -> sessions",
        "packages/db/src/limits/select-member-chosen.ts -> agents",
        "packages/db/src/limits/select-member-chosen.ts -> sessions",
        "packages/db/src/limits/select-member-computed-any.ts -> agents",
        "packages/db/src/limits/select-member-computed-any.ts -> sessions",
        "packages/db/src/limits/select-member-computed-const.ts -> sessions",
        "packages/db/src/limits/select-member-computed-override.ts -> agents",
        "packages/db/src/limits/select-member-computed-unknown.ts -> agents",
        "packages/db/src/limits/select-member-computed-unknown.ts -> sessions",
        "packages/db/src/limits/select-member-default.ts -> sessions",
        "packages/db/src/limits/select-member-extras.ts -> sessions",
        "packages/db/src/limits/select-member-factory-callback.ts -> sessions",
        "packages/db/src/limits/select-member-factory.ts -> agents",
        "packages/db/src/limits/select-member-factory.ts -> sessions",
        "packages/db/src/limits/select-member-first-asked.ts -> sessions",
        "packages/db/src/limits/select-member-guarded.ts -> agents",
        "packages/db/src/limits/select-member-guarded.ts -> sessions",
        "packages/db/src/limits/select-member-key-imported.ts -> agents",
        "packages/db/src/limits/select-member-key-imported.ts -> sessions",
        "packages/db/src/limits/select-member-key-let.ts -> agents",
        "packages/db/src/limits/select-member-key-let.ts -> sessions",
        "packages/db/src/limits/select-member-key-scoped.ts -> sessions",
        "packages/db/src/limits/select-member-keyed.ts -> agents",
        "packages/db/src/limits/select-member-keyed.ts -> sessions",
        "packages/db/src/limits/select-member-literal-key.ts -> sessions",
        "packages/db/src/limits/select-member-nested.ts -> agents",
        "packages/db/src/limits/select-member-nested.ts -> sessions",
        "packages/db/src/limits/select-member-override-late.ts -> agents",
        "packages/db/src/limits/select-member-partial.ts -> agents",
        "packages/db/src/limits/select-member-partial.ts -> sessions",
        "packages/db/src/limits/select-member-picked.ts -> sessions",
        "packages/db/src/limits/select-member-renamed.ts -> sessions",
        "packages/db/src/limits/select-member-spread.ts -> agents",
        "packages/db/src/limits/select-member-spread.ts -> sessions",
        "packages/db/src/limits/select-member-ternary.ts -> agents",
        "packages/db/src/limits/select-member-ternary.ts -> sessions",
        "packages/db/src/limits/select-member-wrapped.ts -> sessions",
        "packages/db/src/limits/select-method-arrow.ts -> sessions",
        "packages/db/src/limits/select-method-const.ts -> sessions",
        "packages/db/src/limits/select-method-fallback.ts -> agents",
        "packages/db/src/limits/select-method-fallback.ts -> sessions",
        "packages/db/src/limits/select-method.ts -> sessions",
        "packages/db/src/limits/select-nested.ts -> sessions",
        "packages/db/src/limits/select-on.ts -> sessions",
        "packages/db/src/limits/select-picked.ts -> sessions",
        "packages/db/src/limits/select-returned.ts -> agents",
        "packages/db/src/limits/select-returned.ts -> sessions",
        "packages/db/src/limits/select-satisfies.ts -> sessions",
        "packages/db/src/limits/select-shorthand.ts -> sessions",
        "packages/db/src/limits/select-space.ts -> sessions",
        "packages/db/src/limits/select-taken-space.ts -> sessions",
        "packages/db/src/limits/select-taken.ts -> sessions",
        "packages/db/src/limits/shadow-top.ts -> sessions",
        "packages/db/src/limits/short-write.ts -> sessions",
        "packages/db/src/limits/space-picked.ts -> sessions",
        "packages/db/src/limits/space-shadow.ts -> agents",
        "packages/db/src/limits/space-shadow.ts -> sessions",
        "packages/db/src/limits/space-two.ts -> sessions",
        "packages/db/src/limits/spaced-write.ts -> sessions",
        "packages/db/src/limits/spread-select.ts -> sessions",
        "packages/db/src/limits/spread-space.ts -> sessions",
        "packages/db/src/limits/sql-taken.ts -> sessions",
        "packages/db/src/limits/taken-write.ts -> sessions",
        "packages/db/src/limits/text-write.ts -> sessions",
        "packages/db/src/sessions/handles.ts -> agents",
      ],
    });
  });
});
