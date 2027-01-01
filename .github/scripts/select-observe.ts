#!/usr/bin/env bun
// Selecting integration tests by what each test file reaches. A pull request
// runs the domains that hold a file of the new list (`select`, which
// ci-plan.sh calls). Within those domains every file still runs, so after
// the run's integration and e2e jobs `observe` lists the files the new rule
// would run, and counts the failed files it would have left out.
//
// usage:
//   select-observe.ts select <code paths, NUL-separated>      `domains=<JSON array>`,
//                                                            `product=true|false`, and
//                                                            `files=<JSON array>` when
//                                                            only those are to run
//   select-observe.ts observe --paths <code paths, NUL-separated> --domains <JSON array>
//                             --junit <dir> --e2e <dir> --out <json>
//                             [--integration <the integration jobs' result>]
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
import { GENERATED } from "../../scripts/generate-api.ts";
import {
  type AlwaysWith,
  alwaysWith,
  alwaysWithFiles,
  assign,
  type IntegrationJob,
  narrow,
  readJobs,
  runAllReason,
  type Selection,
  selectDomains,
  shardFiles,
  treeReaders,
} from "./integration-jobs.ts";
import { reach } from "./reach.ts";
import { suiteFiles, TEST_FILE } from "./test-files.ts";

export type NewList = { files: string[]; reason: string; deleted: string[] };

const REACHED = "what the changed paths reach";

/**
 * The test files a change would run when each file is chosen by what it
 * reaches. Everything runs for a path runAllReason names (contracts aside,
 * which reach covers) and for one the bunfig preload reaches; the policy
 * domain and the files under `treeReaders` prefixes list the tree rather than
 * import what they check, so any change runs them. A changed path under an
 * `always_with` group's `when` runs that group's files too. A path the tree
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
  alwaysWith?: AlwaysWith[];
}): NewList {
  const {
    domains,
    changed,
    exists,
    reachOf,
    preload,
    treeReaders,
    declaration,
    alwaysWith: groups = [],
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
  const suite = new Set(every);
  // `domains` may be a part of the suite; "names suite files that some domain
  // runs" in tests/ci-plan.test.ts checks that every group file is in the
  // whole one.
  for (const file of alwaysWithFiles(groups, changed)) {
    if (suite.has(file)) hit.add(file);
  }
  for (const path of deleted) {
    for (const domain of selectDomains(declaration, [path]).domains) {
      for (const file of domains.get(domain) ?? []) hit.add(file);
    }
  }
  for (const file of every) {
    if (!hit.has(file) && touches(reachOf(file))) hit.add(file);
  }
  return {
    files: [...hit].sort(),
    reason: REACHED,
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
    // The plan job installs nothing, so the generated files are not there.
    exists: (path) => path in GENERATED || existsSync(join(cwd, path)),
    reachOf: (file) => reach([file], options),
    preload: reach(preload, options),
    treeReaders: treeReaders(declaration),
    declaration,
    alwaysWith: alwaysWith(declaration),
  });
}

/** The domains that hold a file of `list`, in declaration order. */
export function domainsOf(
  domains: Map<string, string[]>,
  list: NewList,
): string[] {
  const chosen = new Set(list.files);
  return [...domains]
    .filter(([, files]) => files.some((file) => chosen.has(file)))
    .map(([domain]) => domain);
}

// A change to product code or to what the services start from keeps its
// domains whole: that covers permissions, session isolation and secrets, which
// an import does not always lead to.
const PRODUCT_ROOT = /^(apps(?!\/docs\/)|packages|infra)\//;

/**
 * The files to run in place of the whole domains, for a change that holds no
 * product code and reaches at most half the suite (the list travels in an
 * environment variable). Undefined keeps the domains whole.
 */
export function narrowedFiles(
  changed: string[],
  list: NewList,
  every: number,
): string[] | undefined {
  const product = changed.some(
    (path) => PRODUCT_ROOT.test(path) && !TEST_FILE.test(path),
  );
  return !product && list.reason === REACHED && list.files.length <= every / 2
    ? list.files
    : undefined;
}

/**
 * What a pull request's changed code paths run: the domains that hold a file
 * of their new list, and the files where narrowedFiles gives them. e2e and the
 * guides still follow the declared rules (selectDomains), which also throw on
 * an empty list.
 */
export function selectByReach(input: {
  cwd: string;
  declaration: string;
  domains: Map<string, string[]>;
  changed: string[];
}): Selection & { files: string[] | undefined } {
  const { product } = selectDomains(input.declaration, input.changed);
  const list = changedList(input);
  const every = [...input.domains.values()].flat().length;
  const files = narrowedFiles(input.changed, list, every);
  return {
    domains: domainsOf(input.domains, list),
    product,
    reason: `${list.reason} (${list.files.length} of ${every} files${files ? ", only those run" : ""})`,
    files,
  };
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

/** The jobs the planned domains run, each with its shard's files. */
export function plannedJobs(
  domains: Map<string, string[]>,
  jobs: IntegrationJob[],
  planned: string[],
): PlannedJob[] {
  return jobs
    .filter((job) => planned.includes(job.domain))
    .flatMap((job) =>
      Array.from({ length: job.shards }, (_, index) => ({
        job: `${job.domain}-${index + 1}`,
        files: shardFiles(
          domains.get(job.domain) ?? [],
          job.shards,
          index + 1,
          job.weights,
        ),
      })),
    );
}

/**
 * One attempt of one integration job: the files it failed, and the files it
 * should have run with no report to say how they went.
 */
export type JobRun = {
  job: string;
  attempt: number;
  failed: string[];
  unreported?: string[];
};

/**
 * The runs of the planned jobs from their reports. A file its job's report
 * does not name failed to load, and counts as failed. A planned job without
 * any report (its services never came up, it timed out, the runner or the
 * report was lost) left all its files unreported.
 */
export function jobRuns(
  plan: PlannedJob[],
  reports: { job: string; attempt: number; xml: string }[],
): JobRun[] {
  const runs: JobRun[] = reports.map(({ job, attempt, xml }) => {
    const named = new Set(reportedFiles(xml));
    const files = plan.find((planned) => planned.job === job)?.files ?? [];
    const failed = new Set(failedFiles(xml));
    for (const file of files) if (!named.has(file)) failed.add(file);
    return { job, attempt, failed: [...failed], unreported: [] };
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
 * counts apart. A file the last attempt left unreported did not run (the
 * services never came up, the runner was lost, its report never arrived): no
 * test of it failed or passed, so it counts apart from the failures, and
 * `notRun` names its job to run again.
 */
export function countFailures(list: ReadonlySet<string>, runs: JobRun[]) {
  const byJob = new Map<string, JobRun[]>();
  for (const run of runs)
    byJob.set(run.job, [...(byJob.get(run.job) ?? []), run]);
  const failed = new Set<string>();
  const unreported = new Set<string>();
  const earlier = new Set<string>();
  const notRun = new Set<string>();
  for (const attempts of byJob.values()) {
    attempts.sort((a, b) => a.attempt - b.attempt);
    const last = attempts.pop();
    if (!last) continue;
    for (const file of last.failed) failed.add(file);
    for (const file of last.unreported ?? []) unreported.add(file);
    if ((last.unreported ?? []).length > 0) notRun.add(last.job);
    for (const run of attempts) {
      for (const file of run.failed) {
        if (!last.failed.includes(file)) earlier.add(file);
      }
    }
  }
  const outsideOf = (files: Iterable<string>) =>
    [...files].filter((file) => !list.has(file)).sort();
  return {
    failed: [...failed].sort(),
    unreported: [...unreported].sort(),
    outside: outsideOf(failed),
    unreportedOutside: outsideOf(unreported),
    flakyOutside: outsideOf([...earlier].filter((file) => !failed.has(file))),
    notRun: [...notRun].sort(),
  };
}

/**
 * The warnings a run's record calls for: a planned job without a report, and
 * the jobs whose tests did not run. Those tests neither passed nor failed, so
 * the jobs run again whether or not the new list holds their files. Where
 * every integration job passed, `verify` saw each file run: the missing
 * report was lost on the way here.
 */
export function notRunWarnings(input: {
  plan: PlannedJob[];
  reports: { job: string }[];
  notRun: string[];
  integration: string;
}): string[] {
  const { plan, reports, notRun, integration } = input;
  const missing = plan
    .map(({ job }) => job)
    .filter((job) => !reports.some((report) => report.job === job));
  const warnings: string[] = [];
  if (missing.length > 0) {
    warnings.push(
      `no junit report was read for ${missing.join(", ")}: a lost upload or download, or a job that never ran`,
    );
  }
  if (notRun.length === 0) return warnings;
  if (integration === "success") {
    warnings.push(
      `every integration job passed, so ${notRun.join(", ")} ran all their files; the record lost their reports, and their files count as unreported`,
    );
  } else {
    warnings.push(
      `the tests of ${notRun.join(", ")} did not run, which is not a pass: run those jobs again, whatever the new rule selects`,
    );
  }
  return warnings;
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
  /**
   * Absent from records written before it was counted. Up to the records of
   * the selection itself, it also held the files that failed to load, and
   * `outside` held the unreported files the new list lacked.
   */
  unreported?: number;
  /** The unreported files the new list lacks: not in `outside`. */
  unreported_outside?: number;
  /** The jobs whose tests did not run, to be run again. */
  not_run?: string[];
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
  `select-observe: new=${o.new} old=${o.old} reduced=${o.reduced} new_only=${o.new_only} failed=${o.failed} unreported=${o.unreported} unreported_outside=${o.unreported_outside} outside=${o.outside} flaky_outside=${o.flaky_outside} e2e_failed=${o.e2e_failed} deleted_paths=${o.deleted_paths} jobs_planned=${o.jobs_planned} reports_read=${o.reports_read}`;

function markdown(o: Observation) {
  const files = (title: string, list: string[]) =>
    list.length === 0
      ? []
      : ["", `${title}:`, ...list.map((file) => `- \`${file}\``)];
  return [
    "### Test file selection, observed (this run selects by domain)",
    "",
    "| | files |",
    "|---|---|",
    `| the new rule would run | ${o.new} |`,
    `| this run's domains run (${o.old_domains.join(", ") || "none"}) | ${o.old} |`,
    `| fewer than this run | ${o.reduced} |`,
    `| only in the new rule | ${o.new_only} |`,
    `| failed in integration (a file no report names failed to load) | ${o.failed} |`,
    `| planned to run in a job with no report: did not run | ${o.unreported} |`,
    `| of those, not in the new rule (not counted below) | ${o.unreported_outside} |`,
    `| **failed and not in the new rule** | **${o.outside}** |`,
    `| failed in an earlier attempt only, not in the new rule | ${o.flaky_outside} |`,
    `| failed in e2e (not chosen by file) | ${o.e2e_failed} |`,
    `| changed paths the tree no longer has | ${o.deleted_paths} |`,
    `| integration jobs planned / junit reports read | ${o.jobs_planned} / ${o.reports_read} |`,
    "",
    `The new rule runs: ${o.reason}.`,
    ...((o.not_run ?? []).length === 0
      ? []
      : [
          "",
          `Tests that did not run, not a pass: ${(o.not_run ?? []).join(", ")}.`,
        ]),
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

function observe(args: Record<string, string>) {
  const cwd = join(import.meta.dir, "..", "..");
  const declaration = readFileSync(
    join(cwd, ".github/integration-domains.yml"),
    "utf8",
  );
  const whole = readJobs(declaration);
  const domains = assign(suiteFiles(cwd), whole);
  const ran = narrow(whole, domains, process.env.PLAN_FILES);
  const planned = JSON.parse(args.domains ?? "[]") as string[];
  const { paths = "", out = "" } = args;
  if (out === "") throw new Error("--out is required");
  const changed = existsSync(paths)
    ? readFileSync(paths, "utf8").split("\0").filter(Boolean)
    : [];
  const list = changedList({ cwd, declaration, domains, changed });
  const old = new Set(
    planned.flatMap((domain) => ran.assigned.get(domain) ?? []),
  );
  const chosen = new Set(list.files);
  const plan = plannedJobs(ran.assigned, ran.jobs, planned);
  const reports = artifactReports(
    args.junit ?? "",
    /^junit-(.+-\d+)-(\d+)$/,
  ).map(({ match, xml }) => ({
    job: match[1] ?? "",
    attempt: Number(match[2]),
    xml,
  }));
  const counted = countFailures(chosen, jobRuns(plan, reports));
  for (const warning of notRunWarnings({
    plan,
    reports,
    notRun: counted.notRun,
    integration: args.integration ?? "",
  })) {
    console.log(`::warning::select-observe: ${warning}`);
  }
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
    unreported_outside: counted.unreportedOutside.length,
    not_run: counted.notRun,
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
    list.reduce((n, o) => n + ((o[key] as number | undefined) ?? 0), 0);
  const gone = all.filter((o) => o.deleted_paths > 0);
  const kept = all.filter((o) => o.deleted_paths === 0);
  const bad = all.filter((o) => o.outside > 0);
  const unreported = all.filter((o) => (o.unreported ?? 0) > 0);
  return [
    `select-observe report since ${since}`,
    `runs with a record: ${all.length} (${new Set(all.map((o) => o.pr)).size} pull requests), without: ${runsWithoutRecord}`,
    `failed and not in the new rule (flakes left out): ${sum(all, "outside")} in ${bad.length} runs`,
    `  of which in runs with deleted paths: ${sum(gone, "outside")} (${gone.length} runs); in the others: ${sum(kept, "outside")} (${kept.length} runs)`,
    `runs with planned files no report named (not counted above): ${unreported.length} runs, ${sum(unreported, "unreported")} files, of which not in the new rule: ${sum(unreported, "unreported_outside")}`,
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

function select(pathsFile: string) {
  const cwd = join(import.meta.dir, "..", "..");
  const declaration = readFileSync(
    join(cwd, ".github/integration-domains.yml"),
    "utf8",
  );
  const domains = assign(suiteFiles(cwd), readJobs(declaration));
  const changed = readFileSync(pathsFile, "utf8").split("\0").filter(Boolean);
  const {
    domains: chosen,
    product,
    reason,
    files,
  } = selectByReach({
    cwd,
    declaration,
    domains,
    changed,
  });
  console.error(`domains: ${reason}`);
  console.log(`domains=${JSON.stringify(chosen)}\nproduct=${product}`);
  if (files) console.log(`files=${JSON.stringify(files)}`);
}

function main(argv: string[]) {
  const [command, ...rest] = argv;
  if (command === "select" && rest.length === 1) {
    // ci-plan.sh falls back to the declared rules on a failure here.
    try {
      select(rest[0] ?? "");
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
    return;
  }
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
  console.error(
    "usage: select-observe.ts select <paths, NUL-separated> | observe --paths <file> --domains <json> --junit <dir> --e2e <dir> --out <json> [--integration <result>] | report [--days 3] [--repo owner/name]",
  );
  process.exit(2);
}

if (import.meta.main) main(process.argv.slice(2));
