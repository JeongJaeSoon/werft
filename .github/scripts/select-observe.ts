#!/usr/bin/env bun
// Selecting integration test files by what each reaches, in place of selecting
// whole domains. `select` gives a pull request the domains that own a file the
// changed paths reach, and of those domains only the files that list names
// (ci-plan.sh). `observe` keeps counting, after the run's integration and e2e
// jobs, the failed files outside that list and the planned files no report
// named, as it did while every file of the planned domains still ran.
//
// usage:
//   select-observe.ts select <code paths, NUL-separated>       `domains=<JSON array>`,
//                                                              `product=true|false`, like
//                                                              integration-jobs.ts select,
//                                                              and `test_files=<pickedFiles JSON>`
//   select-observe.ts observe --paths <code paths, NUL-separated> --domains <JSON array>
//                             [--files <picked.json>] --junit <dir> --e2e <dir> --out <json>
//   select-observe.ts report [--days 3] [--repo owner/name]   what the runs of the last days recorded

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import {
  assign,
  type IntegrationJob,
  pickedShardFiles,
  pickedShards,
  readJobs,
  runAllReason,
  type Selection,
  selectDomains,
  shardFiles,
  treeReaders,
} from "./integration-jobs.ts";
import { reach } from "./reach.ts";
import { suiteFiles } from "./test-files.ts";

export type NewList = { files: string[]; reason: string; deleted: string[] };

/**
 * The test files a change would run when each file is chosen by what it
 * reaches. Everything runs for a path runAllReason names (contracts aside,
 * which reach covers) and for one the bunfig preload reaches; the policy
 * domain and the files under `treeReaders` prefixes list the tree rather than
 * import what they check, so any change runs them. A path the tree
 * no longer has cannot be followed: it runs the files of the domains the
 * declared rules give it.
 */
export function newList(input: {
  domains: Map<string, string[]>;
  changed: string[];
  exists: (path: string) => boolean;
  reachOf: (file: string) => string[];
  preload: string[];
  treeReaders: string[];
  declaration: string;
}): NewList {
  const {
    domains,
    changed,
    exists,
    reachOf,
    preload,
    treeReaders,
    declaration,
  } = input;
  const every = [...domains.values()].flat().sort();
  const deleted = changed.filter((path) => !exists(path));
  const present = changed.filter(exists);
  for (const path of changed) {
    const reason = runAllReason(path);
    if (reason && reason !== "contracts") {
      return { files: every, reason: `${path}: ${reason}`, deleted };
    }
  }
  const touches = (reached: string[]) => {
    const paths = new Set(reached);
    const dirs = reached.filter((path) => path.endsWith("/"));
    return present.some(
      (path) => paths.has(path) || dirs.some((dir) => path.startsWith(dir)),
    );
  };
  if (touches(preload)) {
    return { files: every, reason: "a path the preload reaches", deleted };
  }
  const hit = new Set(domains.get("policy") ?? []);
  for (const file of every) {
    if (treeReaders.some((prefix) => file.startsWith(prefix))) hit.add(file);
  }
  for (const path of deleted) {
    for (const domain of selectDomains(declaration, [path]).domains) {
      for (const file of domains.get(domain) ?? []) hit.add(file);
    }
  }
  // reach() parses the tree: only a change that leaves a file to follow needs it.
  if (present.length > 0) {
    for (const file of every) {
      if (!hit.has(file) && touches(reachOf(file))) hit.add(file);
    }
  }
  return {
    files: [...hit].sort(),
    reason: "what the changed paths reach",
    deleted,
  };
}

/**
 * newList for a run's changed paths in the checkout at `cwd`, with what reach,
 * bunfig.toml's preload and the declaration's tree readers give it.
 */
export function changedList(input: {
  cwd: string;
  declaration: string;
  domains: Map<string, string[]>;
  changed: string[];
}): NewList {
  const { cwd, declaration, domains, changed } = input;
  if (changed.length === 0) {
    return {
      files: [...domains.values()].flat(),
      reason: "no changed paths were read",
      deleted: [],
    };
  }
  const options = { rootStrings: true, precision: "file" } as const;
  const preload = (
    Bun.TOML.parse(readFileSync(join(cwd, "bunfig.toml"), "utf8")) as {
      test: { preload: string[] };
    }
  ).test.preload.map((path) => normalize(path));
  return newList({
    domains,
    changed,
    exists: (path) => existsSync(join(cwd, path)),
    reachOf: (file) => reach([file], options),
    preload: reach(preload, options),
    treeReaders: treeReaders(declaration),
    declaration,
  });
}

/**
 * The integration domains a pull request runs, in declaration order: those
 * with a file in the new list, so a domain none of the changed paths reaches
 * takes no runner. `product` (e2e and the guides) stays what the declared
 * rules say. An empty list would hand the matrix nothing, which fails the
 * job instead of skipping it; it keeps the declared rules' domains, which
 * cannot happen while the policy files, always in the list, exist.
 */
export function selectByReach(input: {
  declaration: string;
  domains: Map<string, string[]>;
  list: NewList;
  paths: string[];
}): Selection {
  const { declaration, domains, list, paths } = input;
  const declared = selectDomains(declaration, paths);
  const files = new Set(list.files);
  const picked = [...domains.keys()].filter((domain) =>
    (domains.get(domain) ?? []).some((file) => files.has(file)),
  );
  if (picked.length === 0) {
    return {
      ...declared,
      reason: "no file in the new list: the declared rules",
    };
  }
  return { domains: picked, product: declared.product, reason: list.reason };
}

/**
 * The new list's files of each selected domain that runs only some of its
 * own: `{domain: [files]}`, which integration-jobs.ts `matrix`, `files` and
 * `verify` take as `--only`. A domain the list covers whole is left out and
 * runs as declared.
 */
export function pickedFiles(
  domains: Map<string, string[]>,
  selected: string[],
  list: NewList,
): Record<string, string[]> {
  const files = new Set(list.files);
  const picked: Record<string, string[]> = {};
  for (const domain of selected) {
    const owned = domains.get(domain) ?? [];
    const mine = owned.filter((file) => files.has(file));
    if (mine.length > 0 && mine.length < owned.length) picked[domain] = mine;
  }
  return picked;
}

/** The files with a failed or errored test case in a bun junit report. */
export function failedFiles(xml: string): string[] {
  const files = new Set<string>();
  for (const match of xml.matchAll(
    /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
  )) {
    if (!/<(?:failure|error)\b/.test(match[2] ?? "")) continue;
    const file = /\sfile="([^"]*)"/.exec(match[1] ?? "")?.[1];
    if (file !== undefined) files.add(file.replaceAll("&amp;", "&"));
  }
  return [...files];
}

/**
 * The files a bun junit report names. A file that fails to load (a missing
 * import, a throw at the top) has no testsuite in it at all.
 */
export function reportedFiles(xml: string): string[] {
  const files = new Set<string>();
  for (const match of xml.matchAll(
    /<test(?:suite|case)\b[^>]*?\sfile="([^"]*)"/g,
  )) {
    files.add((match[1] ?? "").replaceAll("&amp;", "&"));
  }
  return [...files];
}

/** One planned integration job, `<domain>-<shard>`, and the files it runs. */
export type PlannedJob = { job: string; files: string[] };

/**
 * The jobs the planned domains run, each with its shard's files: of the
 * picked ones where the plan ran only some (pickedFiles).
 */
export function plannedJobs(
  domains: Map<string, string[]>,
  jobs: IntegrationJob[],
  planned: string[],
  picked: Record<string, string[]> = {},
): PlannedJob[] {
  return jobs
    .filter((job) => planned.includes(job.domain))
    .flatMap((job) => {
      const owned = domains.get(job.domain) ?? [];
      const mine = picked[job.domain];
      const shards = mine ? pickedShards(job, owned, mine) : job.shards;
      return Array.from({ length: shards }, (_, index) => ({
        job: `${job.domain}-${index + 1}`,
        files: mine
          ? pickedShardFiles(job, owned, mine, shards, index + 1)
          : shardFiles(owned, job.shards, index + 1, job.weights),
      }));
    });
}

/**
 * One attempt of one integration job: the files it failed, and the files it
 * should have run that its report does not name.
 */
export type JobRun = {
  job: string;
  attempt: number;
  failed: string[];
  unreported?: string[];
};

/**
 * The runs of the planned jobs from their reports. A planned job without any
 * report (timed out, runner lost) left all its files unreported.
 */
export function jobRuns(
  plan: PlannedJob[],
  reports: { job: string; attempt: number; xml: string }[],
): JobRun[] {
  const runs = reports.map(({ job, attempt, xml }) => {
    const named = new Set(reportedFiles(xml));
    const files = plan.find((planned) => planned.job === job)?.files ?? [];
    return {
      job,
      attempt,
      failed: failedFiles(xml),
      unreported: files.filter((file) => !named.has(file)),
    };
  });
  for (const { job, files } of plan) {
    if (!runs.some((run) => run.job === job)) {
      runs.push({ job, attempt: 0, failed: [], unreported: [...files] });
    }
  }
  return runs;
}

/**
 * The failed files outside the new list. A job's last attempt decides: a file
 * that failed in an earlier attempt and not in the last one is a flake, and
 * counts apart. A file the last attempt left unreported counts as failed.
 */
export function countFailures(list: ReadonlySet<string>, runs: JobRun[]) {
  const byJob = new Map<string, JobRun[]>();
  for (const run of runs)
    byJob.set(run.job, [...(byJob.get(run.job) ?? []), run]);
  const failed = new Set<string>();
  const unreported = new Set<string>();
  const earlier = new Set<string>();
  const lost = (run: JobRun) => [...run.failed, ...(run.unreported ?? [])];
  for (const attempts of byJob.values()) {
    attempts.sort((a, b) => a.attempt - b.attempt);
    const last = attempts.pop();
    if (!last) continue;
    for (const file of last.failed) failed.add(file);
    for (const file of last.unreported ?? []) unreported.add(file);
    const lastLost = lost(last);
    for (const run of attempts) {
      for (const file of lost(run)) {
        if (!lastLost.includes(file)) earlier.add(file);
      }
    }
  }
  const counted = new Set([...failed, ...unreported]);
  const flaky = [...earlier].filter((file) => !counted.has(file));
  return {
    failed: [...failed].sort(),
    unreported: [...unreported].sort(),
    outside: [...counted].filter((file) => !list.has(file)).sort(),
    flakyOutside: flaky.filter((file) => !list.has(file)).sort(),
  };
}

export type Observation = {
  run_id: number;
  attempt: number;
  pr: number | null;
  sha: string;
  reason: string;
  old_domains: string[];
  new: number;
  old: number;
  reduced: number;
  new_only: number;
  failed: number;
  /** Absent from records written before it was counted. */
  unreported?: number;
  outside: number;
  flaky_outside: number;
  e2e_failed: number;
  deleted_paths: number;
  jobs_planned?: number;
  reports_read?: number;
  outside_files: string[];
  flaky_outside_files: string[];
};

/** The one line a run's log and summary carry, for grep. */
export const summaryLine = (o: Observation) =>
  `select-observe: new=${o.new} old=${o.old} reduced=${o.reduced} new_only=${o.new_only} failed=${o.failed} unreported=${o.unreported} outside=${o.outside} flaky_outside=${o.flaky_outside} e2e_failed=${o.e2e_failed} deleted_paths=${o.deleted_paths} jobs_planned=${o.jobs_planned} reports_read=${o.reports_read}`;

function markdown(o: Observation) {
  const files = (title: string, list: string[]) =>
    list.length === 0
      ? []
      : ["", `${title}:`, ...list.map((file) => `- \`${file}\``)];
  return [
    "### Test file selection, observed",
    "",
    "| | files |",
    "|---|---|",
    `| the new rule runs | ${o.new} |`,
    `| this run planned (${o.old_domains.join(", ") || "none"}) | ${o.old} |`,
    `| fewer than this run | ${o.reduced} |`,
    `| only in the new rule | ${o.new_only} |`,
    `| failed in integration | ${o.failed} |`,
    `| planned to run, named by no report (counted as failed) | ${o.unreported} |`,
    `| **failed and not in the new rule** | **${o.outside}** |`,
    `| failed in an earlier attempt only, not in the new rule | ${o.flaky_outside} |`,
    `| failed in e2e (not chosen by file) | ${o.e2e_failed} |`,
    `| changed paths the tree no longer has | ${o.deleted_paths} |`,
    `| integration jobs planned / junit reports read | ${o.jobs_planned} / ${o.reports_read} |`,
    "",
    `The new rule runs: ${o.reason}.`,
    ...files("Failed and not in the new rule", o.outside_files),
    ...files("Flaked and not in the new rule", o.flaky_outside_files),
    "",
    `\`${summaryLine(o)}\``,
  ].join("\n");
}

/** Every `*.xml` one level under the artifact directories whose name matches. */
function artifactReports(dir: string, name: RegExp) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const match = entry.isDirectory() ? name.exec(entry.name) : null;
    if (!match) return [];
    const root = join(dir, entry.name);
    return readdirSync(root)
      .filter((file) => file.endsWith(".xml"))
      .map((file) => ({ match, xml: readFileSync(join(root, file), "utf8") }));
  });
}

/** The declaration, its jobs and the test files each domain owns, in this checkout. */
function readSuite() {
  const cwd = join(import.meta.dir, "..", "..");
  const declaration = readFileSync(
    join(cwd, ".github/integration-domains.yml"),
    "utf8",
  );
  const jobs = readJobs(declaration);
  return { cwd, declaration, jobs, domains: assign(suiteFiles(cwd), jobs) };
}

/** A NUL-separated list of changed paths, none when the file is missing. */
function readPaths(file: string) {
  return existsSync(file)
    ? readFileSync(file, "utf8").split("\0").filter(Boolean)
    : [];
}

/**
 * ci-plan.sh's selection for a pull request: `domains=` and `product=` as
 * integration-jobs.ts `select` prints them. A failure exits 1 and the plan
 * falls back to that command.
 */
function select(pathsFile: string) {
  const { cwd, declaration, domains } = readSuite();
  const paths = readPaths(pathsFile);
  const list = changedList({ cwd, declaration, domains, changed: paths });
  const picked = selectByReach({ declaration, domains, list, paths });
  console.error(`domains: ${picked.reason}`);
  console.log(
    `domains=${JSON.stringify(picked.domains)}\nproduct=${picked.product}\ntest_files=${JSON.stringify(pickedFiles(domains, picked.domains, list))}`,
  );
}

function observe(args: Record<string, string>) {
  const { cwd, declaration, jobs, domains } = readSuite();
  const planned = JSON.parse(args.domains ?? "[]") as string[];
  const { paths = "", out = "" } = args;
  if (out === "") throw new Error("--out is required");
  const changed = readPaths(paths);
  const list = changedList({ cwd, declaration, domains, changed });
  const picked =
    args.files && existsSync(args.files)
      ? (JSON.parse(readFileSync(args.files, "utf8")) as Record<
          string,
          string[]
        >)
      : {};
  const plan = plannedJobs(domains, jobs, planned, picked);
  const old = new Set(plan.flatMap((job) => job.files));
  const chosen = new Set(list.files);
  const reports = artifactReports(
    args.junit ?? "",
    /^junit-(.+-\d+)-(\d+)$/,
  ).map(({ match, xml }) => ({
    job: match[1] ?? "",
    attempt: Number(match[2]),
    xml,
  }));
  const counted = countFailures(chosen, jobRuns(plan, reports));
  const e2e = new Set(
    artifactReports(args.e2e ?? "", /^e2e-record-\d+$/).flatMap(({ xml }) =>
      failedFiles(xml),
    ),
  );
  const observation: Observation = {
    run_id: Number(process.env.GITHUB_RUN_ID ?? 0),
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? 1),
    pr: process.env.PR_NUMBER ? Number(process.env.PR_NUMBER) : null,
    sha: process.env.HEAD_SHA ?? "",
    reason: list.reason,
    old_domains: planned,
    new: chosen.size,
    old: old.size,
    reduced: [...old].filter((file) => !chosen.has(file)).length,
    new_only: [...chosen].filter((file) => !old.has(file)).length,
    failed: counted.failed.length,
    unreported: counted.unreported.length,
    outside: counted.outside.length,
    flaky_outside: counted.flakyOutside.length,
    e2e_failed: e2e.size,
    deleted_paths: list.deleted.length,
    jobs_planned: plan.length,
    reports_read: reports.length,
    outside_files: counted.outside,
    flaky_outside_files: counted.flakyOutside,
  };
  writeFileSync(out, `${JSON.stringify(observation, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${markdown(observation)}\n`,
    );
  }
  console.log(summaryLine(observation));
}

/** What a set of runs' observations add up to; a run's latest attempt counts. */
export function summarize(
  found: Observation[],
  runsWithoutRecord: number,
  since: string,
) {
  const latest = new Map<number, Observation>();
  for (const o of found) {
    const seen = latest.get(o.run_id);
    if (!seen || seen.attempt < o.attempt) latest.set(o.run_id, o);
  }
  const all = [...latest.values()];
  const sum = (list: Observation[], key: keyof Observation) =>
    list.reduce((n, o) => n + (o[key] as number), 0);
  const gone = all.filter((o) => o.deleted_paths > 0);
  const kept = all.filter((o) => o.deleted_paths === 0);
  const bad = all.filter((o) => o.outside > 0);
  const unreported = all.filter((o) => (o.unreported ?? 0) > 0);
  return [
    `select-observe report since ${since}`,
    `runs with a record: ${all.length} (${new Set(all.map((o) => o.pr)).size} pull requests), without: ${runsWithoutRecord}`,
    `failed and not in the new rule (flakes left out): ${sum(all, "outside")} in ${bad.length} runs`,
    `  of which in runs with deleted paths: ${sum(gone, "outside")} (${gone.length} runs); in the others: ${sum(kept, "outside")} (${kept.length} runs)`,
    `runs with planned files no report named (counted as failed): ${unreported.length} runs, ${sum(unreported, "unreported")} files`,
    `flaked and not in the new rule: ${sum(all, "flaky_outside")}`,
    `failed in e2e: ${sum(all, "e2e_failed")}`,
    `files a run would skip against its domains, in all: ${sum(all, "reduced")}; files only the new rule runs: ${sum(all, "new_only")}`,
    ...bad.map(
      (o) =>
        `  run ${o.run_id} pr ${o.pr ?? "-"} ${o.sha.slice(0, 8)}: ${o.outside_files.join(" ")}`,
    ),
  ].join("\n");
}

async function report(args: Record<string, string>) {
  const repo = args.repo ?? "JeongJaeSoon/werft";
  const since = new Date(Date.now() - Number(args.days ?? 3) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const gh = async (...argv: string[]) => {
    const child = Bun.spawn(["gh", ...argv], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    return { out, code };
  };
  const listed = await gh(
    "run",
    "list",
    "--repo",
    repo,
    "--workflow",
    "ci.yml",
    "--event",
    "pull_request",
    "--created",
    `>=${since}`,
    "--limit",
    "1000",
    "--json",
    "databaseId",
  );
  if (listed.code !== 0) throw new Error("gh run list failed");
  const ids = (JSON.parse(listed.out) as { databaseId: number }[]).map(
    (run) => run.databaseId,
  );
  const scratch = join(tmpdir(), `select-observe-${process.pid}`);
  mkdirSync(scratch, { recursive: true });
  const found: Observation[] = [];
  let without = 0;
  for (let from = 0; from < ids.length; from += 8) {
    await Promise.all(
      ids.slice(from, from + 8).map(async (id) => {
        const dir = join(scratch, String(id));
        const { code } = await gh(
          "run",
          "download",
          String(id),
          "--repo",
          repo,
          "--pattern",
          "select-observe-*",
          "--dir",
          dir,
        );
        // Whether gh puts one artifact under its own folder or not.
        const records =
          code === 0 && existsSync(dir)
            ? readdirSync(dir, { recursive: true }).filter((path) =>
                String(path).endsWith("select-observe.json"),
              )
            : [];
        if (records.length === 0) without++;
        for (const path of records) {
          found.push(JSON.parse(readFileSync(join(dir, String(path)), "utf8")));
        }
      }),
    );
  }
  console.log(summarize(found, without, since));
}

function main(argv: string[]) {
  const [command, ...rest] = argv;
  const args: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    args[(rest[i] ?? "").replace(/^--/, "")] = rest[i + 1] ?? "";
  }
  if (command === "observe") {
    // Observation only: whatever goes wrong must not fail the run.
    try {
      observe(args);
    } catch (error) {
      console.log(`::warning::select-observe: ${(error as Error).message}`);
    }
    return;
  }
  if (command === "report") {
    report(args).catch((error) => {
      console.error((error as Error).message);
      process.exit(1);
    });
    return;
  }
  if (command === "select" && rest.length === 1) {
    try {
      select(rest[0] ?? "");
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
    return;
  }
  console.error(
    "usage: select-observe.ts select <paths file> | observe --paths <file> --domains <json> --junit <dir> --e2e <dir> --out <json> | report [--days 3] [--repo owner/name]",
  );
  process.exit(2);
}

if (import.meta.main) main(process.argv.slice(2));
