#!/usr/bin/env bun
// The integration suite runs as one CI job per domain, each with
// only the services its tests need. Which files a job owns and which services
// it starts are declared once, in .github/integration-domains.yml; this script
// reads it from there, and gives ci.yml's `changes` job the matrix entries of
// the planned domains.
//
// A job never sees another's list, so the whole assignment is checked on every
// `files` and `verify` call before anything is printed: a file that belongs to no job would pass
// silently, which is the one failure this split must not have.
//
// usage:
// A domain declared with `shards: N` runs as N jobs of that matrix, each with
// its own runner and services (so its own database), and every file of the
// domain in exactly one of them: sorted, the i-th file goes to shard i mod N.
//
// usage:
//   integration-jobs.ts matrix <domains>                 the matrix entries of those domains (a
//                                                        JSON array of names), one per shard, as
//                                                        one line of JSON
//   integration-jobs.ts select <paths>                   for a pull request's changed paths (a
//                                                        NUL-separated file, prose left out):
//                                                        `domains=<JSON array>` and
//                                                        `product=true|false` (selectDomains)
//   integration-jobs.ts check [--root <dir>]             fails unless every test file of the suite
//                                                        belongs to exactly one job (what `files`
//                                                        and `verify` check, run once in the plan);
//                                                        <dir> is the repository to check, this
//                                                        one by default
//   integration-jobs.ts files <domain> <shard>           the files that shard runs, one ./path per line
//   integration-jobs.ts verify <domain> <shard> <junit>  fails unless the junit report ran exactly
//                                                        those files and skipped only what the
//                                                        domain declares for them
// A pull request that runs only some files of a domain gives `matrix`
// `--only <picked.json>` (`{"<domain>": [files]}`, the domains cut) and each
// job `files` and `verify` `--shards <n> --only <its domain's [files]>`: the
// shard's files are then its share of those, and verify holds the run to them.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { suiteFiles, TEST_FILE } from "./test-files.ts";

export type DeclaredSkip = { file: string; test: string };

export type IntegrationJob = {
  domain: string;
  paths: string[];
  skips: DeclaredSkip[];
  shards: number;
  /** Seconds per file, for the files that outweigh the rest: see shardFiles. */
  weights: Record<string, number>;
};

type Services = {
  postgres: boolean;
  localstack: boolean;
  docker: boolean;
};

/** One job of the matrix: `name` is "db" alone, or "db 2/3" for a shard. */
export type MatrixEntry = Services & {
  domain: string;
  name: string;
  shard: number;
  shards: number;
};

const DECLARATION = ".github/integration-domains.yml";

type Entry = IntegrationJob & Services & { readsTree: string[] };

function readEntries(declaration: string): Entry[] {
  const parsed = Bun.YAML.parse(declaration) as {
    domains?: Record<string, unknown>[];
  } | null;
  const entries = parsed?.domains;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`${DECLARATION} has no domains list`);
  }
  return entries.map((entry, index) => {
    const {
      domain,
      paths,
      skips = [],
      shards = 1,
      weights = {},
      reads_tree: readsTree = [],
    } = entry;
    if (typeof domain !== "string" || domain === "") {
      throw new Error(`${DECLARATION} entry ${index + 1} has no domain`);
    }
    for (const flag of ["postgres", "localstack", "docker"]) {
      // The services and opt-in variables key off these; a missing one reads
      // as false in an expression and would drop a service without a word.
      if (typeof entry[flag] !== "boolean") {
        throw new Error(`${domain}: ${flag} must be true or false`);
      }
    }
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      !paths.every((path) => typeof path === "string" && path !== "")
    ) {
      throw new Error(`${domain}: paths must be a non-empty list of prefixes`);
    }
    if (
      !Array.isArray(readsTree) ||
      !readsTree.every((path) => typeof path === "string" && path !== "")
    ) {
      throw new Error(`${domain}: reads_tree must be a list of prefixes`);
    }
    if (
      !Array.isArray(skips) ||
      !skips.every(
        (skip) =>
          typeof skip?.file === "string" && typeof skip?.test === "string",
      )
    ) {
      throw new Error(`${domain}: skips must be a list of {file, test}`);
    }
    if (typeof shards !== "number" || !Number.isInteger(shards) || shards < 1) {
      throw new Error(`${domain}: shards must be a whole number of 1 or more`);
    }
    if (
      typeof weights !== "object" ||
      weights === null ||
      Array.isArray(weights) ||
      !Object.values(weights).every(
        (seconds) =>
          typeof seconds === "number" &&
          Number.isFinite(seconds) &&
          seconds > 0,
      )
    ) {
      throw new Error(
        `${domain}: weights must map test files to seconds above 0`,
      );
    }
    return {
      domain,
      postgres: entry.postgres as boolean,
      localstack: entry.localstack as boolean,
      docker: entry.docker as boolean,
      paths,
      skips: skips as DeclaredSkip[],
      shards,
      weights: weights as Record<string, number>,
      readsTree: readsTree as string[],
    };
  });
}

/** Every domain's `reads_tree` prefixes, in declaration order. */
export function treeReaders(declaration: string): string[] {
  return readEntries(declaration).flatMap(({ readsTree }) => readsTree);
}

/** The domains declared in .github/integration-domains.yml, in order. */
export function readJobs(declaration: string): IntegrationJob[] {
  return readEntries(declaration).map(
    ({ domain, paths, skips, shards, weights }) => ({
      domain,
      paths,
      skips,
      shards,
      weights,
    }),
  );
}

/**
 * The `integration-domain` matrix entries of the planned domains, in
 * declaration order. An empty, malformed or unknown plan throws: Actions would
 * start no job for an empty matrix, and a name no entry declares would drop
 * a domain without a word. With `picked` (a planned domain's picked files, for
 * the domains that run only some, and the files each domain owns), such a
 * domain runs pickedShards of them.
 */
export function matrix(
  declaration: string,
  planned: string,
  picked?: { files: Record<string, unknown>; owned: Map<string, string[]> },
): MatrixEntry[] {
  let names: unknown;
  try {
    names = JSON.parse(planned);
  } catch {
    names = undefined;
  }
  if (
    !Array.isArray(names) ||
    names.length === 0 ||
    !names.every((name) => typeof name === "string")
  ) {
    throw new Error(
      `planned domains must be a non-empty JSON array of names: ${planned}`,
    );
  }
  const wanted: string[] = names;
  if (new Set(wanted).size !== wanted.length) {
    throw new Error(`planned domains name one twice: ${planned}`);
  }
  const entries = readEntries(declaration);
  const unknown = wanted.filter(
    (name) => !entries.some((entry) => entry.domain === name),
  );
  if (unknown.length > 0) {
    throw new Error(`no integration domain named ${unknown.join(", ")}`);
  }
  const unplanned = Object.keys(picked?.files ?? {}).filter(
    (name) => !wanted.includes(name),
  );
  if (unplanned.length > 0) {
    throw new Error(
      `picked files of unplanned domains: ${unplanned.join(", ")}`,
    );
  }
  const shardsOf = (entry: Entry) => {
    if (!picked || !Object.hasOwn(picked.files, entry.domain)) {
      return entry.shards;
    }
    const owned = picked.owned.get(entry.domain) ?? [];
    return pickedShards(
      entry,
      owned,
      pickedOf(entry.domain, owned, picked.files[entry.domain]),
    );
  };
  return entries
    .filter((entry) => wanted.includes(entry.domain))
    .map((entry) => ({ ...entry, shards: shardsOf(entry) }))
    .flatMap(({ domain, postgres, localstack, docker, shards }) =>
      Array.from({ length: shards }, (_, index) => ({
        domain,
        name: shards === 1 ? domain : `${domain} ${index + 1}/${shards}`,
        shard: index + 1,
        shards,
        postgres,
        localstack,
        docker,
      })),
    );
}

// The top-level directories the domain lists sort; a path anywhere else is
// one nobody has sorted.
const SORTED_ROOTS = [
  "apps/",
  "packages/",
  "tests/",
  "docs/",
  "deploy/",
  "scripts/",
  "infra/",
  "examples/",
];

/**
 * Why a changed path runs every domain and e2e whatever the domain lists say,
 * or undefined: what every job is built from (CI files, dependencies, root
 * files), what every domain's code meets (contracts, migrations), or a path
 * nobody has sorted.
 */
export function runAllReason(path: string): string | undefined {
  if (path.startsWith(".github/")) return "CI workflows, scripts and actions";
  if (
    path === "bun.lock" ||
    path === "scripts/bun-install.sh" ||
    /(^|\/)package\.json$/.test(path)
  ) {
    return "dependencies";
  }
  if (!path.includes("/")) return "a root file";
  if (path.startsWith("packages/contracts/")) return "contracts";
  if (path.startsWith("packages/db/migrations/")) return "migrations";
  if (!SORTED_ROOTS.some((root) => path.startsWith(root))) {
    return "a directory no list sorts";
  }
  return undefined;
}

/**
 * The suites ci.yml's workspace-quota job runs against a quota-capable daemon.
 * That job is planned with the product jobs, and only it runs their quota
 * branch.
 */
export const WORKSPACE_QUOTA_SUITES = [
  "packages/adapters/execution/local-docker/src/workspace.integration.test.ts",
  "packages/adapters/execution/local-docker/src/workspace-migration.integration.test.ts",
];

/**
 * Whether a change can reach what e2e, the executable guides and
 * workspace-quota run: the images copy apps/ and packages/ whole, the stacks
 * read infra/, scripts/ and tests/e2e, tests/conformance and tests/fixtures,
 * and workspace-quota runs WORKSPACE_QUOTA_SUITES. Not another suite's test
 * file, examples/ or the docs site.
 */
export function isProductInput(path: string): boolean {
  if (WORKSPACE_QUOTA_SUITES.includes(path)) return true;
  if (/^tests\/(e2e|conformance|fixtures)\//.test(path)) return true;
  if (TEST_FILE.test(path) || path.startsWith("tests/")) return false;
  return !/^(examples|apps\/docs)\//.test(path);
}

export type Selection = {
  domains: string[];
  product: boolean;
  reason: string;
};

/**
 * What a pull request's changed paths (prose left out) run. A domain runs for
 * a path under its own `paths` or its `inputs`, and every domain for a path
 * under `shared`; tests/ci-plan.test.ts follows each domain's test files and
 * fails on a path they reach that does not select it. A path runAllReason
 * names, or one no domain lists, runs everything.
 */
export function selectDomains(declaration: string, paths: string[]): Selection {
  if (paths.length === 0) throw new Error("no changed paths to select by");
  const parsed = Bun.YAML.parse(declaration) as {
    shared?: unknown;
    domains?: Record<string, unknown>[];
  } | null;
  const prefixes = (value: unknown, what: string) => {
    if (
      !Array.isArray(value) ||
      !value.every((path) => typeof path === "string" && path !== "")
    ) {
      throw new Error(`${what} must be a list of path prefixes`);
    }
    return value as string[];
  };
  const shared = prefixes(parsed?.shared, "shared");
  if (shared.length === 0) throw new Error("shared must not be empty");
  const reaches = new Map(
    readEntries(declaration).map((entry, index) => [
      entry.domain,
      [
        ...entry.paths,
        ...prefixes(
          parsed?.domains?.[index]?.inputs ?? [],
          `${entry.domain}: inputs`,
        ),
      ],
    ]),
  );
  const all = [...reaches.keys()];
  const product = paths.some(isProductInput);
  for (const path of paths) {
    const reason = runAllReason(path);
    if (reason) {
      return { domains: all, product: true, reason: `${path}: ${reason}` };
    }
  }
  const chosen = new Set<string>();
  for (const path of paths) {
    if (shared.some((prefix) => path.startsWith(prefix))) {
      return {
        domains: all,
        product,
        reason: `${path}: every domain reaches it`,
      };
    }
    const hit = all.filter((domain) =>
      reaches.get(domain)!.some((prefix) => path.startsWith(prefix)),
    );
    if (hit.length === 0) {
      return {
        domains: all,
        product: true,
        reason: `${path}: no domain lists it`,
      };
    }
    for (const domain of hit) chosen.add(domain);
  }
  return {
    domains: all.filter((domain) => chosen.has(domain)),
    product,
    reason: "the domains the changed paths reach",
  };
}

/**
 * The files of one shard (1-based) of a domain's `owned` files. Without
 * weights, every `shards`-th file from the shard's own position. With them,
 * each file, heaviest first, goes to the shard with the least so far (a file
 * without a weight counts as 1s): by position, one new file shifts every
 * later one and can stack the slow files in one shard. Throws on a shard the
 * domain does not have.
 */
export function shardFiles(
  owned: string[],
  shards: number,
  shard: number,
  weights: Record<string, number> = {},
): string[] {
  if (!Number.isInteger(shard) || shard < 1 || shard > shards) {
    throw new Error(`no shard ${shard} of ${shards}`);
  }
  if (Object.keys(weights).length === 0) {
    return owned.filter((_, index) => index % shards === shard - 1);
  }
  const weight = (file: string) => weights[file] ?? 1;
  const load = Array.from({ length: shards }, () => 0);
  const mine = new Set<string>();
  const heaviestFirst = [...owned].sort(
    (a, b) => weight(b) - weight(a) || (a < b ? -1 : 1),
  );
  for (const file of heaviestFirst) {
    const lightest = load.indexOf(Math.min(...load));
    load[lightest]! += weight(file);
    if (lightest === shard - 1) mine.add(file);
  }
  return owned.filter((file) => mine.has(file));
}

/**
 * The files of a domain's `owned` ones a pull request picked, in that order.
 * Throws on an empty list and on a file the domain does not own: the plan and
 * the job then read different trees, and the list may only leave files out.
 */
export function pickedOf(
  domain: string,
  owned: string[],
  picked: unknown,
): string[] {
  if (
    !Array.isArray(picked) ||
    picked.length === 0 ||
    !picked.every((file) => typeof file === "string")
  ) {
    throw new Error(`${domain}: the picked files must be a non-empty list`);
  }
  const mine = new Set(owned);
  const stray = picked.filter((file) => !mine.has(file));
  if (stray.length > 0) {
    throw new Error(
      `${domain}: picked files it does not own: ${stray.join(" ")}`,
    );
  }
  const chosen = new Set<string>(picked);
  return owned.filter((file) => chosen.has(file));
}

/**
 * How many shards a domain runs its picked files in: the declared count
 * scaled by their share of the domain's weight (shardFiles' weights, 1 s for
 * a file without one), rounded up, at least 1 and never more than the files.
 */
export function pickedShards(
  job: IntegrationJob,
  owned: string[],
  picked: string[],
): number {
  const weight = (files: string[]) =>
    files.reduce((n, file) => n + (job.weights[file] ?? 1), 0);
  return Math.max(
    1,
    Math.min(
      picked.length,
      Math.ceil((job.shards * weight(picked)) / weight(owned)),
    ),
  );
}

/**
 * The picked files of one shard (1-based) of `shards`. At the declared count
 * each shard keeps the picked files it has in the full run, so none runs
 * longer than there; when that leaves a shard none, or the count is cut, the
 * picked files are dealt anew. Never an empty shard: `bun test` would read an
 * empty list as the whole suite.
 */
export function pickedShardFiles(
  job: IntegrationJob,
  owned: string[],
  picked: string[],
  shards: number,
  shard: number,
): string[] {
  if (shards > picked.length) {
    throw new Error(`${picked.length} picked files for ${shards} shards`);
  }
  if (shards === job.shards) {
    const chosen = new Set(picked);
    const kept = Array.from({ length: shards }, (_, index) =>
      shardFiles(owned, shards, index + 1, job.weights).filter((file) =>
        chosen.has(file),
      ),
    );
    if (kept.every((files) => files.length > 0)) {
      return shardFiles(owned, shards, shard, job.weights).filter((file) =>
        chosen.has(file),
      );
    }
  }
  return shardFiles(picked, shards, shard, job.weights);
}

/** The job one shard runs: a declared skip belongs to the shard that runs its file. */
export function forShard(job: IntegrationJob, owned: string[]): IntegrationJob {
  return {
    ...job,
    skips: job.skips.filter((skip) => owned.includes(skip.file)),
  };
}

/**
 * Each file goes to the job whose path prefix it starts with; when prefixes
 * nest, the longest one owns it, so a domain split off another (`sessions`
 * out of `db`'s `packages/db/`) names only what it takes. Throws unless that
 * is exactly one job for every file — two jobs with equally long prefixes for
 * it are a mistake — and unless every prefix and every job still owns
 * something: a stale entry means the matrix no longer says what the jobs run.
 */
export function assign(
  files: string[],
  jobs: IntegrationJob[],
): Map<string, string[]> {
  const byDomain = new Map<string, string[]>();
  for (const job of jobs) {
    if (byDomain.has(job.domain)) {
      throw new Error(`domain ${job.domain} is declared twice`);
    }
    byDomain.set(job.domain, []);
  }
  const problems: string[] = [];
  const usedPaths = new Set<string>();
  for (const file of files) {
    const matches = jobs.flatMap((job) =>
      job.paths
        .filter((path) => file.startsWith(path))
        .map((path) => ({ job, path })),
    );
    const longest = Math.max(0, ...matches.map(({ path }) => path.length));
    const owners = matches.filter(({ path }) => path.length === longest);
    const domains = [...new Set(owners.map(({ job }) => job.domain))];
    for (const { job, path } of owners) {
      usedPaths.add(`${job.domain}\0${path}`);
    }
    if (owners.length === 0) {
      problems.push(`${file} belongs to no integration job`);
    } else if (domains.length > 1) {
      problems.push(`${file} belongs to ${domains.join(" and ")}`);
    } else {
      byDomain.get(domains[0]!)!.push(file);
    }
  }
  for (const job of jobs) {
    for (const path of job.paths) {
      if (!usedPaths.has(`${job.domain}\0${path}`)) {
        problems.push(`${job.domain}: ${path} matches no test file`);
      }
    }
    // `bun test` with no path runs the whole suite, so an empty job would
    // quietly repeat every other job's work instead of doing nothing.
    const count = byDomain.get(job.domain)!.length;
    if (count === 0) {
      problems.push(`${job.domain} has no files`);
    } else if (count < job.shards) {
      // The same for an empty shard: it would run the whole suite.
      problems.push(
        `${job.domain} has ${count} files for ${job.shards} shards`,
      );
    }
    for (const skip of job.skips) {
      if (!byDomain.get(job.domain)!.includes(skip.file)) {
        problems.push(
          `${job.domain}: declared skip in ${skip.file}, which it does not run`,
        );
      }
    }
    for (const file of Object.keys(job.weights)) {
      if (!byDomain.get(job.domain)!.includes(file)) {
        problems.push(
          `${job.domain}: weight for ${file}, which it does not run`,
        );
      }
    }
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return byDomain;
}

/**
 * The declared jobs, every test file of the suite in the repository at `cwd`,
 * and the assignment of one to the other. Throws what `assign` throws, so the
 * plan (`check`) and each job (`files`, `verify`) judge by one rule.
 */
export function assignSuite(cwd: string): {
  jobs: IntegrationJob[];
  files: string[];
  assigned: Map<string, string[]>;
} {
  const jobs = readJobs(readFileSync(join(cwd, DECLARATION), "utf8"));
  const files = suiteFiles(cwd);
  return { jobs, files, assigned: assign(files, jobs) };
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  quot: '"',
};

function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) {
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    }
    if (name.startsWith("#")) {
      return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    }
    return ENTITIES[name] ?? whole;
  });
}

function attribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(attributes);
  return match ? unescapeXml(match[1]!) : undefined;
}

export type JunitCase = { file: string; test: string; skipped: boolean };
export type TimedCase = JunitCase & { seconds: number };

/** The test cases of a report written by `bun test --reporter=junit`. */
export function readJunit(xml: string): TimedCase[] {
  const cases: TimedCase[] = [];
  for (const match of xml.matchAll(
    /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
  )) {
    const attributes = match[1]!;
    const file = attribute(attributes, "file");
    const test = attribute(attributes, "name");
    if (file === undefined || test === undefined) {
      throw new Error(`a junit testcase has no file or name: ${match[0]}`);
    }
    cases.push({
      file,
      seconds: Number(attribute(attributes, "time") ?? 0),
      skipped: /<skipped\b/.test(match[2] ?? ""),
      test,
    });
  }
  return cases;
}

/**
 * bun's own limit for a test that sets none. The suite steps of ci.yml give
 * such a test a longer one, so past this it passes there and is cut on a
 * developer's machine.
 */
export const DEFAULT_TEST_SECONDS = 5;

/** The cases that ran longer than `seconds`, slowest first. */
export function slowCases(cases: TimedCase[], seconds: number): TimedCase[] {
  return cases
    .filter((c) => c.seconds > seconds)
    .sort((a, b) => b.seconds - a.seconds);
}

/** One line per slow case, as the notice shows it. */
function slowLines(slow: TimedCase[]): string[] {
  return slow.map((c) => `${c.seconds.toFixed(1)}s ${c.file} > ${c.test}`);
}

// What the runner unescapes in a workflow command: a test's name may hold any
// of these, and a raw line break would end the command there.
const commandData = (text: string) =>
  text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const commandProperty = (text: string) =>
  commandData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");

/** The workflow command that puts a job's slow cases on the run's page. */
export function slowNotice(name: string, slow: TimedCase[]): string {
  const title = `${name}: ${slow.length} tests over ${DEFAULT_TEST_SECONDS}s`;
  return `::notice title=${commandProperty(title)}::${slowLines(slow).map(commandData).join("%0A")}`;
}

/**
 * Problems with one job's run: a file it owns that did not run, a file it
 * does not own that did, a skip it did not declare, or a declared skip that
 * did not happen. An undeclared skip is how a test lands in a job without the
 * service it needs — its opt-in variable is unset there, so it skips instead
 * of failing.
 */
export function verifyRun(
  job: IntegrationJob,
  owned: string[],
  cases: JunitCase[],
): string[] {
  const problems: string[] = [];
  const ran = new Set(cases.map((c) => c.file));
  for (const file of owned) {
    if (!ran.has(file)) problems.push(`${file} did not run`);
  }
  for (const file of ran) {
    if (!owned.includes(file)) problems.push(`${file} ran but is not owned`);
  }
  const declared = new Set(job.skips.map((s) => `${s.file} > ${s.test}`));
  const skipped = new Set(
    cases.filter((c) => c.skipped).map((c) => `${c.file} > ${c.test}`),
  );
  for (const key of skipped) {
    if (!declared.has(key)) problems.push(`undeclared skip: ${key}`);
  }
  for (const key of declared) {
    if (!skipped.has(key)) problems.push(`declared skip did not skip: ${key}`);
  }
  return problems;
}

/**
 * A command's trailing `--name value` pairs, when they are exactly the names
 * given (all or none); undefined otherwise.
 */
function flags(
  rest: string[],
  names: string[],
): Record<string, string> | undefined {
  if (rest.length === 0) return {};
  if (rest.length !== names.length * 2) return undefined;
  const found: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i]!.replace(/^--/, "");
    if (!rest[i]!.startsWith("--") || !names.includes(name) || name in found) {
      return undefined;
    }
    found[name] = rest[i + 1]!;
  }
  return found;
}

function main(argv: string[]): void {
  const [command, domain, shardArg, junitPath] = argv;
  const options =
    command === "matrix"
      ? flags(argv.slice(2), ["only"])
      : command === "files"
        ? flags(argv.slice(3), ["shards", "only"])
        : command === "verify"
          ? flags(argv.slice(4), ["shards", "only"])
          : {};
  if (
    !options ||
    !(
      (command === "matrix" && argv.length >= 2) ||
      (command === "select" && argv.length === 2) ||
      (command === "check" &&
        (argv.length === 1 || (argv.length === 3 && domain === "--root"))) ||
      (command === "files" && argv.length >= 3) ||
      (command === "verify" && argv.length >= 4)
    )
  ) {
    console.error(
      "usage: integration-jobs.ts matrix <domains> [--only <picked.json>] | select <paths, NUL-separated> | check [--root <dir>] | files <domain> <shard> [--shards <n> --only <picked.json>] | verify <domain> <shard> <junit.xml> [--shards <n> --only <picked.json>]",
    );
    process.exit(2);
  }

  const cwd =
    command === "check" && shardArg
      ? resolve(shardArg)
      : join(import.meta.dir, "..", "..");
  if (command === "check") {
    try {
      const { files, jobs } = assignSuite(cwd);
      console.error(`${files.length} test files belong to ${jobs.length} jobs`);
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
    return;
  }
  const declaration = readFileSync(join(cwd, DECLARATION), "utf8");
  if (command === "select") {
    try {
      const paths = readFileSync(domain!, "utf8").split("\0").filter(Boolean);
      const { domains, product, reason } = selectDomains(declaration, paths);
      console.error(`domains: ${reason}`);
      console.log(`domains=${JSON.stringify(domains)}\nproduct=${product}`);
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
    return;
  }
  if (command === "matrix") {
    try {
      const picked = options.only
        ? {
            files: JSON.parse(readFileSync(options.only, "utf8")) as Record<
              string,
              unknown
            >,
            owned: assignSuite(cwd).assigned,
          }
        : undefined;
      console.log(JSON.stringify(matrix(declaration, domain!, picked)));
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
    return;
  }
  let suite: ReturnType<typeof assignSuite>;
  try {
    suite = assignSuite(cwd);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  const { jobs, files, assigned } = suite;
  const job = jobs.find((candidate) => candidate.domain === domain);
  if (!job) {
    console.error(`no integration job named ${domain}`);
    process.exit(2);
  }
  const whole = (text: string | undefined) =>
    /^[1-9]\d*$/.test(text ?? "") ? Number(text) : Number.NaN;
  const shard = whole(shardArg);
  let shards = job.shards;
  let owned: string[];
  try {
    const all = assigned.get(job.domain)!;
    if (options.only) {
      // The plan cut the matrix to these shards; a job that counts otherwise
      // would split the picked files differently from its siblings.
      const picked = pickedOf(
        job.domain,
        all,
        JSON.parse(readFileSync(options.only, "utf8")),
      );
      shards = whole(options.shards);
      const planned = pickedShards(job, all, picked);
      if (shards !== planned) {
        throw new Error(
          `the matrix gives ${options.shards} shards for ${picked.length} picked files, not ${planned}`,
        );
      }
      owned = pickedShardFiles(job, all, picked, shards, shard);
    } else {
      owned = shardFiles(all, job.shards, shard, job.weights);
    }
    if (owned.length === 0) throw new Error(`shard ${shard} has no files`);
  } catch (error) {
    console.error(`${domain}: ${(error as Error).message}`);
    process.exit(2);
  }
  const name = shards === 1 ? job.domain : `${job.domain} ${shard}/${shards}`;
  const scoped = forShard(job, owned);

  if (command === "files") {
    console.error(`${name}: ${owned.length} of ${files.length} files`);
    for (const path of owned) console.log(`./${path}`);
    return;
  }

  const cases = readJunit(readFileSync(junitPath!, "utf8"));
  const problems = verifyRun(scoped, owned, cases);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.error(
    `${name}: ${owned.length} files ran, ${cases.length} tests, ${scoped.skips.length} declared skips`,
  );
  // Named by every job that passes, so that the longer limit hides no slow
  // test. One escaped workflow command and no plain copy beside it: a test's
  // name may hold a line break, which would let a log line start a command.
  const slow = slowCases(cases, DEFAULT_TEST_SECONDS);
  if (slow.length > 0) console.log(slowNotice(name, slow));
}

if (import.meta.main) main(process.argv.slice(2));
