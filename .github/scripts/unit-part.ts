#!/usr/bin/env bun

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assign, readJobs, selectDomains } from "./integration-jobs.ts";
import { suiteFiles } from "./test-files.ts";

export const PARTS = [
  "packages",
  "packages-db",
  "packages-db-sessions",
  "worker-web",
  "control-slack",
  "control-api",
  "rest",
  "tests-slow",
  "tests",
] as const;
export type Part = (typeof PARTS)[number];

// About half of the database fixtures' time, so neither db part nears the
// job timeout alone.
const DB_SESSIONS = ["sessions/", "conversations/", "scheduler/"].map(
  (dir) => `packages/db/src/${dir}`,
);

// The slowest repository tests, about half of tests/ by time.
const SLOW_TESTS = ["tests/module-load.", "tests/ci-", "tests/test-ops"];

export function partOf(path: string): Part {
  if (DB_SESSIONS.some((dir) => path.startsWith(dir))) {
    return "packages-db-sessions";
  }
  if (path.startsWith("packages/db/")) return "packages-db";
  if (path.startsWith("packages/")) return "packages";
  if (path.startsWith("apps/worker/") || path.startsWith("apps/web/")) {
    return "worker-web";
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
  "packages-db-sessions": "unit: db sessions, conversations, scheduler",
  "worker-web": "unit: worker, web",
  "control-slack": "unit: control Slack",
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
  ).map((unit) => ({ part: LABELS[unit], unit }));
}

// A documentation-only change runs the repository policy and documentation
// tests: all of tests/ and the unit tests that read the docs pages. They are
// dealt over DOCS_PARTS jobs by position in the sorted list.
export const DOCS_PARTS = 3;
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
  const missing = [...DOCS_PAGE_TESTS, ...DOCS_ONLY_TESTS].filter(
    (path) => !suite.includes(path),
  );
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

export function docsPart(files: string[], part: number): string[] {
  const mine = files.filter((_, index) => index % DOCS_PARTS === part - 1);
  if (mine.length === 0) throw new Error(`docs part ${part} has no files`);
  return mine;
}

function docsMain(options: string[]): void {
  const part = Number(options[0]);
  const pagesOnly = options[1] === "--pages";
  if (
    options.length !== (pagesOnly ? 2 : 1) ||
    !Number.isInteger(part) ||
    part < 1 ||
    part > DOCS_PARTS
  ) {
    console.error(`usage: unit-part.ts docs <1..${DOCS_PARTS}> [--pages]`);
    process.exit(2);
  }
  const all = docsFiles(
    suiteFiles(join(import.meta.dir, "..", "..")),
    pagesOnly,
  );
  const mine = docsPart(all, part);
  console.error(`docs part ${part}: ${mine.length} of ${all.length} files`);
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
