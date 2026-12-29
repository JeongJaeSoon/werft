#!/usr/bin/env bun
/**
 * Holds a CI run to the time budgets of .github/ci-budgets.yml. It fails
 * nothing: what is over gets a `::warning` and a row in the step summary,
 * and the count goes to `over=` for the "Over budget <n>" step name that a
 * later main push reads through the jobs API. Only a run of every integration
 * domain gives a count: a main push that reuses a pull request's results runs
 * no test, and its 0 would end every streak.
 *
 *   ci-budget.ts check --junit <dir> --jobs <jobs.json> --run <run.json>
 *   ci-budget.ts streak --over <n>
 *
 * `check` reads the junit reports the integration jobs uploaded, and the
 * run's jobs and run record as the REST API gives them. `streak` (a main
 * push) reads main's push runs of the two days before today: when today's
 * run and the newest reporting run of each of those days were all over, it
 * opens or updates the `ci-budget` issue (upsert-ci-issue.sh), and a run over
 * nothing closes it. A day with no
 * report among its newest RUNS_PER_DAY runs is left undecided.
 */
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readJobs } from "./integration-jobs.ts";

export const BUDGET_KEYS = [
  "unit_file_seconds",
  "integration_file_seconds",
  "unit_part_minutes",
  "shard_test_minutes",
  "run_test_minutes",
  "e2e_shard_minutes",
  "kind_job_minutes",
  "pr_check_wall_minutes",
] as const;
export type Budgets = Record<(typeof BUDGET_KEYS)[number], number>;

export function parseBudgets(value: unknown): Budgets {
  if (!value || typeof value !== "object")
    throw new Error("ci-budgets.yml is not a mapping");
  const entries = value as Record<string, unknown>;
  const unknown = Object.keys(entries).filter(
    (key) => !(BUDGET_KEYS as readonly string[]).includes(key),
  );
  if (unknown.length > 0)
    throw new Error(`ci-budgets.yml has unknown key ${unknown.join(", ")}`);
  for (const key of BUDGET_KEYS) {
    const budget = entries[key];
    if (typeof budget !== "number" || !(budget > 0))
      throw new Error(`ci-budgets.yml ${key} must be a positive number`);
  }
  return entries as Budgets;
}

// The layers of the test pyramid, by the rules of its first count: a test
// file that starts a database, a bucket, Docker, a server or a process is
// integration, and the rest is unit.
const INTEGRATION_TEXT =
  /QUEUE_DATABASE_URL|STORAGE_LOCALSTACK_TEST|DOCKER_BACKEND_TEST|testkit\/src\/postgres|localstack|pglite|Bun\.serve\(|Bun\.spawn|child_process/i;

export function layerOf(path: string, text: string): "unit" | "integration" {
  return /\.integration\.test\.[jt]sx?$/.test(path) ||
    INTEGRATION_TEXT.test(text)
    ? "integration"
    : "unit";
}

const unescapeXml = (text: string) =>
  text
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** A bun junit report: its whole time and each test file's. */
export function junitTimes(xml: string) {
  const total = Number(
    /<testsuites\b[^>]*\btime="([\d.]+)"/.exec(xml)?.[1] ?? Number.NaN,
  );
  if (!Number.isFinite(total)) throw new Error("no <testsuites time> in junit");
  const files: { file: string; seconds: number }[] = [];
  for (const [tag] of xml.matchAll(/<testsuite\b[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(tag)?.[1];
    const file = /\bfile="([^"]*)"/.exec(tag)?.[1];
    const time = /\btime="([\d.]+)"/.exec(tag)?.[1];
    // A file's own suite names the file; a describe inside it does not.
    if (name !== undefined && name === file && time !== undefined)
      files.push({ file: unescapeXml(file), seconds: Number(time) });
  }
  return { total, files };
}

export type Job = {
  name: string;
  status?: string;
  conclusion?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
};

const minutesOf = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / 60_000;

export type Over = { what: string; took: string; budget: string };

export function overBudget(input: {
  budgets: Budgets;
  files: { file: string; seconds: number; layer: "unit" | "integration" }[];
  shards: { name: string; seconds: number }[];
  jobs: Job[];
  event: string;
  runCreatedAt: string;
}): Over[] {
  const { budgets } = input;
  const over: Over[] = [];
  // The files' own time, not the shards': one more shard, or one more process
  // in it, hides growth from every other line here.
  const tested = input.files.reduce((sum, { seconds }) => sum + seconds, 0);
  if (tested > budgets.run_test_minutes * 60)
    over.push({
      what: "all test files of the run",
      took: `${(tested / 60).toFixed(1)} min`,
      budget: `${budgets.run_test_minutes} min`,
    });
  for (const { file, seconds, layer } of input.files) {
    const budget =
      layer === "unit"
        ? budgets.unit_file_seconds
        : budgets.integration_file_seconds;
    if (seconds > budget)
      over.push({
        what: `${layer} file ${file}`,
        took: `${seconds.toFixed(1)} s`,
        budget: `${budget} s`,
      });
  }
  for (const { name, seconds } of input.shards) {
    if (seconds > budgets.shard_test_minutes * 60)
      over.push({
        what: `tests of ${name}`,
        took: `${(seconds / 60).toFixed(1)} min`,
        budget: `${budgets.shard_test_minutes} min`,
      });
  }
  const jobBudget = (name: string) => {
    if (name.startsWith("check (unit: ")) return budgets.unit_part_minutes;
    if (name.startsWith("e2e (")) return budgets.e2e_shard_minutes;
    if (name === "k8s-smoke" || name === "k8s-smoke-levels")
      return budgets.kind_job_minutes;
    return undefined;
  };
  for (const job of input.jobs) {
    const budget = jobBudget(job.name);
    if (budget === undefined || !job.started_at || !job.completed_at) continue;
    if (job.conclusion === "skipped") continue;
    const took = minutesOf(job.started_at, job.completed_at);
    if (took > budget)
      over.push({
        what: `job ${job.name}`,
        took: `${took.toFixed(1)} min`,
        budget: `${budget} min`,
      });
  }
  const check = input.jobs.find((job) => job.name === "check");
  if (input.event === "pull_request" && check?.completed_at) {
    const took = minutesOf(input.runCreatedAt, check.completed_at);
    if (took > budgets.pr_check_wall_minutes)
      over.push({
        what: "pull request run to `check`",
        took: `${took.toFixed(1)} min`,
        budget: `${budgets.pr_check_wall_minutes} min`,
      });
  }
  return over;
}

export function summaryOf(over: Over[]): string {
  if (over.length === 0)
    return "### CI time budgets\n\nNothing over budget (.github/ci-budgets.yml).\n";
  return [
    "### CI time budgets",
    "",
    `${over.length} over budget (.github/ci-budgets.yml); nothing fails for it.`,
    "",
    "| Over budget | Took | Budget |",
    "|---|---|---|",
    ...over.map(
      ({ what, took, budget }) => `| ${what} | ${took} | ${budget} |`,
    ),
    "",
  ].join("\n");
}

/** `over` per day, today first; undefined where no run reported. */
export function threeDaysOver(days: (number | undefined)[]): boolean {
  return (
    days.length >= 3 &&
    days.slice(0, 3).every((over) => over !== undefined && over > 0)
  );
}

/** The count an "Over budget <n>" step name gives, if a job has one. */
export function reportedOver(jobs: { steps?: { name: string }[] }[]) {
  for (const job of jobs)
    for (const step of job.steps ?? []) {
      const found = /^Over budget (\d+)$/.exec(step.name);
      if (found) return Number(found[1]);
    }
  return undefined;
}

function option(args: string[], name: string): string {
  const at = args.indexOf(name);
  const value = at === -1 ? undefined : args[at + 1];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function check(args: string[]) {
  const root = join(import.meta.dir, "..", "..");
  const budgets = parseBudgets(
    Bun.YAML.parse(readFileSync(join(root, ".github/ci-budgets.yml"), "utf8")),
  );
  const dir = option(args, "--junit");
  const files: Parameters<typeof overBudget>[0]["files"] = [];
  const shards: Parameters<typeof overBudget>[0]["shards"] = [];
  for (const entry of existsSync(dir) ? readdirSync(dir) : []) {
    const report = join(dir, entry, "junit.xml");
    if (!existsSync(report)) continue;
    const times = junitTimes(readFileSync(report, "utf8"));
    shards.push({ name: entry.replace(/^junit-/, ""), seconds: times.total });
    for (const { file, seconds } of times.files) {
      const path = join(root, file);
      const text = existsSync(path) ? readFileSync(path, "utf8") : "";
      files.push({ file, seconds, layer: layerOf(file, text) });
    }
  }
  const { jobs } = JSON.parse(readFileSync(option(args, "--jobs"), "utf8")) as {
    jobs: Job[];
  };
  const run = JSON.parse(readFileSync(option(args, "--run"), "utf8")) as {
    created_at: string;
    event: string;
  };
  const over = overBudget({
    budgets,
    files,
    shards,
    jobs,
    event: run.event,
    runCreatedAt: run.created_at,
  });
  for (const { what, took, budget } of over)
    console.log(
      `::warning title=ci-budget::${what} took ${took}, over ${budget}`,
    );
  console.log(`${over.length} over budget`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryOf(over));
  const everyDomain = readJobs(
    readFileSync(join(root, ".github/integration-domains.yml"), "utf8"),
  ).every(({ domain }) =>
    shards.some(({ name }) => name.startsWith(`${domain}-`)),
  );
  if (process.env.GITHUB_OUTPUT && everyDomain)
    appendFileSync(process.env.GITHUB_OUTPUT, `over=${over.length}\n`);
}

function gh(...args: string[]) {
  const result = Bun.spawnSync(["gh", ...args], { stderr: "pipe" });
  if (result.exitCode !== 0)
    throw new Error(`gh ${args.join(" ")}: ${result.stderr.toString()}`);
  return JSON.parse(result.stdout.toString());
}

// One jobs request takes a few seconds, and a busy day has over 100 runs.
const RUNS_PER_DAY = 20;

function streak(args: string[]) {
  const today = Number(option(args, "--over"));
  if (!Number.isInteger(today) || today < 0)
    throw new Error("--over needs a count");
  const repo = process.env.GH_REPO;
  if (!repo) throw new Error("GH_REPO is required");
  const day = (back: number) =>
    new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
  const days: (number | undefined)[] = [today];
  for (const back of [1, 2]) {
    const { workflow_runs: runs } = gh(
      "api",
      `repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&created=${day(back)}&per_page=100`,
    ) as { workflow_runs: { id: number }[] };
    let found: number | undefined;
    // Newest first, as the API lists them.
    for (const run of runs.slice(0, RUNS_PER_DAY)) {
      const { jobs } = gh(
        "api",
        `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
      ) as { jobs: { steps?: { name: string }[] }[] };
      found = reportedOver(jobs);
      if (found !== undefined) break;
    }
    if (found === undefined && runs.length > RUNS_PER_DAY)
      console.log(
        `${day(back)} is undecided: no report in its newest ${RUNS_PER_DAY} runs, and the older ones are not read`,
      );
    days.push(found);
  }
  console.log(
    `over budget per day, today first: ${days.map((n) => n ?? "no report").join(", ")}`,
  );
  const over = threeDaysOver(days);
  if (!over && today > 0) return;
  const body = join(process.env.RUNNER_TEMP ?? "/tmp", "ci-budget-issue.md");
  writeFileSync(
    body,
    `Main's CI ran over its time budgets (.github/ci-budgets.yml) three days running: ${days.join(", ")} item(s), today first. Latest run: ${process.env.RUN_URL ?? "(no URL)"}. Its \`ci-budget\` job summary lists what is over.\n`,
  );
  const upsert = Bun.spawnSync(
    [
      join(import.meta.dir, "upsert-ci-issue.sh"),
      over ? "failed" : "success",
      "ci-budget",
      "CI over its time budgets three days running",
      body,
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  if (upsert.exitCode !== 0) throw new Error("upsert-ci-issue.sh failed");
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "check") check(rest);
  else if (command === "streak") streak(rest);
  else {
    console.error(
      "usage: ci-budget.ts check --junit <dir> --jobs <jobs.json> --run <run.json> | streak --over <n>",
    );
    process.exit(2);
  }
}
