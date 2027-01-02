#!/usr/bin/env bun

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assign, readJobs, selectDomains } from "./integration-jobs.ts";
import { suiteFiles } from "./test-files.ts";

export const PARTS = [
  "packages",
  "packages-db",
  "packages-db-areas",
  "packages-db-sessions",
  "packages-db-surface",
  "worker-web",
  "control-slack",
  "control-slack-handler",
  "control-api",
  "rest",
  "tests-slow",
  "tests",
] as const;
export type Part = (typeof PARTS)[number];

// The database fixtures' time in about four equal parts: these, surface/, the
// other folders of src/, and the files beside them. None nears the job timeout.
const DB_SESSIONS = ["sessions/", "conversations/", "scheduler/"].map(
  (dir) => `packages/db/src/${dir}`,
);

// More than half of the Slack role's time.
const SLACK_HANDLER = ["session-handler", "outbox"].map(
  (name) => `apps/control-host/src/slack/${name}`,
);

// The slowest repository tests, about half of tests/ by time.
const SLOW_TESTS = ["tests/module-load.", "tests/ci-", "tests/test-ops"];

export function partOf(path: string): Part {
  if (DB_SESSIONS.some((dir) => path.startsWith(dir))) {
    return "packages-db-sessions";
  }
  if (path.startsWith("packages/db/src/surface/")) return "packages-db-surface";
  if (/^packages\/db\/src\/[^/]+\//.test(path)) return "packages-db-areas";
  if (path.startsWith("packages/db/")) return "packages-db";
  if (path.startsWith("packages/")) return "packages";
  if (path.startsWith("apps/worker/") || path.startsWith("apps/web/")) {
    return "worker-web";
  }
  if (SLACK_HANDLER.some((prefix) => path.startsWith(prefix))) {
    return "control-slack-handler";
  }
  if (path.startsWith("apps/control-host/src/slack/")) return "control-slack";
  // The control API tests, the remaining apps and the repository tests each
  // took over 5 minutes of the 22 the two parts took after the first split.
  if (path.startsWith("apps/control-host/src/api/")) return "control-api";
  if (SLOW_TESTS.some((prefix) => path.startsWith(prefix))) return "tests-slow";
  if (path.startsWith("tests/")) return "tests";
  return "rest";
}

export function pick(files: string[], part: Part): string[] {
  const mine = files.filter((path) => partOf(path) === part);
  // `bun test` with no path runs the whole suite, so an empty part would
  // quietly repeat the other parts' work instead of doing nothing.
  if (mine.length === 0) throw new Error(`unit part ${part} has no files`);
  return mine;
}

export const LABELS: Record<Part, string> = {
  packages: "unit: packages",
  "packages-db": "unit: db",
  "packages-db-areas": "unit: db areas",
  "packages-db-sessions": "unit: db sessions, conversations, scheduler",
  "packages-db-surface": "unit: db surface",
  "worker-web": "unit: worker, web",
  "control-slack": "unit: control Slack",
  "control-slack-handler": "unit: control Slack handler, outbox",
  "control-api": "unit: control API",
  rest: "unit: other apps",
  "tests-slow": "unit: slow tests",
  tests: "unit: tests",
};

export function withoutSurface(files: string[], declaration: string): string[] {
  const ownership = assign(files, readJobs(declaration));
  const surface = ownership.get("surface");
  if (!surface) throw new Error("integration domains have no surface domain");
  const excluded = new Set(surface);
  return files.filter((path) => !excluded.has(path));
}

/**
 * The parts that hold a file of a domain, other than surface, that the changed
 * paths reach, by the same selection that plans a pull request's integration
 * domains. `suite` is every test file: ownership is assigned over all of it. A
 * part is kept whole: it runs every file of it, not only the reached domain's.
 */
export function reachedParts(
  suite: string[],
  declaration: string,
  changed: string[],
): Set<Part> {
  const { domains } = selectDomains(declaration, changed);
  const ownership = assign(suite, readJobs(declaration));
  return new Set(
    domains
      .filter((name) => name !== "surface")
      .flatMap((name) => ownership.get(name) ?? [])
      .map((path) => partOf(path)),
  );
}

export function matrix(files: string[], only?: ReadonlySet<Part>) {
  return PARTS.filter(
    (unit) =>
      (only === undefined || only.has(unit)) &&
      files.some((path) => partOf(path) === unit),
  ).map((unit) => ({ part: LABELS[unit], unit, processes: processes(unit) }));
}

/**
 * How many processes run the part's files. The repository tests start
 * processes of their own, as the policy domain's do
 * (.github/integration-domains.yml), and end well inside the limit in one.
 */
function processes(unit: Part): number {
  return unit === "tests-slow" || unit === "tests" ? 1 : 3;
}

// A documentation-only change runs the repository policy and documentation
// tests: all of tests/ and the unit tests that read the docs pages, one job per
// slice. As one job they took 20 minutes, the job's limit.
export const DOCS_SLICES = ["rest", "module-load", "slow"] as const;
export type DocsSlice = (typeof DOCS_SLICES)[number];

// The slowest files outside module-load: about 7 of those 20 minutes.
const DOCS_SLOW_TESTS = [
  "tests/architecture.test.ts",
  "tests/backup-restore.test.ts",
  "tests/ci-services.test.ts",
  "tests/select-observe.test.ts",
];

export function docsSliceOf(path: string): DocsSlice {
  if (path.startsWith("tests/module-load.")) return "module-load";
  return DOCS_SLOW_TESTS.includes(path) ? "slow" : "rest";
}

const DOCS_PAGE_TESTS = [
  "apps/control-host/src/api/werft-docs.test.ts",
  "apps/control-host/src/api/werft-test-questions.test.ts",
  "packages/platform/src/extensions/builtin/parts/docs.test.ts",
];
// Reads CHANGELOG.md, whose own pull requests take the docs-only plan; a
// pull request with code runs it in the db domain.
const DOCS_ONLY_TESTS = ["packages/db/src/migration-safety.test.ts"];

// `pagesOnly`: a pull request that changes docs pages next to code already runs
// the policy tests in its domains, so only the page tests are added.
export function docsFiles(suite: string[], pagesOnly = false): string[] {
  const missing = [
    ...DOCS_PAGE_TESTS,
    ...DOCS_ONLY_TESTS,
    ...DOCS_SLOW_TESTS,
  ].filter((path) => !suite.includes(path));
  if (missing.length > 0) {
    throw new Error(`docs tests missing from the suite: ${missing.join(", ")}`);
  }
  if (pagesOnly) return [...DOCS_PAGE_TESTS].sort();
  return [
    ...suite.filter((path) => path.startsWith("tests/")),
    ...DOCS_PAGE_TESTS,
    ...DOCS_ONLY_TESTS,
  ].sort();
}

function docsMain(options: string[]): void {
  const pagesOnly = options.length === 1 && options[0] === "--pages";
  const slice =
    options.length === 2 && options[0] === "--slice"
      ? DOCS_SLICES.find((name) => name === options[1])
      : undefined;
  if (options.length > 0 && !pagesOnly && slice === undefined) {
    console.error(
      `usage: unit-part.ts docs [--pages | --slice <${DOCS_SLICES.join("|")}>]`,
    );
    process.exit(2);
  }
  const all = docsFiles(
    suiteFiles(join(import.meta.dir, "..", "..")),
    pagesOnly,
  );
  const mine =
    slice === undefined
      ? all
      : all.filter((path) => docsSliceOf(path) === slice);
  // `bun test` with no path runs the whole suite.
  if (mine.length === 0) throw new Error(`docs slice ${slice} has no files`);
  console.error(`docs: ${mine.length} of ${all.length} files`);
  for (const path of mine) console.log(`./${path}`);
}

function main(argv: string[]): void {
  const [command, ...options] = argv;
  if (command === "docs") {
    docsMain(options);
    return;
  }
  let excludeSurface = false;
  let pathsFile: string | undefined;
  let valid =
    command !== undefined &&
    (command === "matrix" || PARTS.includes(command as Part));
  for (let index = 0; valid && index < options.length; index++) {
    const option = options[index];
    if (option === "--exclude-surface" && !excludeSurface) {
      excludeSurface = true;
    } else if (
      option === "--paths" &&
      command === "matrix" &&
      pathsFile === undefined &&
      options[index + 1] !== undefined
    ) {
      pathsFile = options[++index];
    } else {
      valid = false;
    }
  }
  if (!valid || (pathsFile !== undefined && !excludeSurface)) {
    console.error(
      `usage: unit-part.ts <${PARTS.join("|")}> [--exclude-surface] | matrix [--exclude-surface [--paths <changed code paths, NUL-separated>]]`,
    );
    process.exit(2);
  }

  const cwd = join(import.meta.dir, "..", "..");
  const all = suiteFiles(cwd);
  const declaration = readFileSync(
    join(cwd, ".github/integration-domains.yml"),
    "utf8",
  );
  const files = excludeSurface ? withoutSurface(all, declaration) : all;
  if (command === "matrix") {
    let only: Set<Part> | undefined;
    if (pathsFile !== undefined) {
      // A list that cannot be read or selected by proves nothing: every part runs.
      try {
        const changed = readFileSync(pathsFile, "utf8")
          .split("\0")
          .filter(Boolean);
        only = reachedParts(all, declaration, changed);
      } catch (error) {
        console.error(
          `unit parts: cannot judge the changed paths, running every part: ${(error as Error).message}`,
        );
      }
    }
    const entries = matrix(files, only);
    if (entries.length === 0) throw new Error("unit matrix has no files");
    const skipped = PARTS.filter(
      (unit) => !entries.some((entry) => entry.unit === unit),
    );
    console.error(
      `unit parts: ${entries.map((entry) => entry.unit).join(", ")}; not run: ${skipped.join(", ") || "none"}`,
    );
    console.log(JSON.stringify(entries));
    return;
  }
  const mine = pick(files, command as Part);
  console.error(`unit part ${command}: ${mine.length} of ${all.length} files`);
  for (const path of mine) console.log(`./${path}`);
}

if (import.meta.main) main(process.argv.slice(2));
