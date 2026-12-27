// Sizes the integration shards from measured test time.
//
//   bun .github/scripts/shard-weights.ts [run id ...] [--limit N] [--target S] [--max S]
//
// Downloads the `junit-<domain>-<shard>-<attempt>` artifacts of the given CI
// runs (default: the last --limit successful main push runs of ci.yml), takes
// each test file's median time, and for every domain prints the fewest shards
// whose slowest shard stays within --target seconds (default 300), as YAML for
// .github/integration-domains.yml. A shard runs its files in the domain's
// `processes` side by side: it takes as long as its longest file, or as their
// sum over the processes if that is more. A domain that cannot get under --max
// (default 360) with the shards it could use is reported on stderr and exits 1.
// Files under WEIGHT_FLOOR seconds count as 1s, as integration-jobs.ts does.

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJobs, shardFiles } from "./integration-jobs.ts";

const WEIGHT_FLOOR = 15;

/** Seconds per top-level test file of one junit report. */
export function fileSeconds(xml: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of xml.matchAll(/^ {2}<testsuite [^>]*>/gm)) {
    const tag = m[0];
    const file = /\bfile="([^"]*)"/.exec(tag)?.[1];
    const time = /\btime="([^"]*)"/.exec(tag)?.[1];
    if (file && time) out.set(file, (out.get(file) ?? 0) + Number(time));
  }
  return out;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** A domain's median seconds per file over every run that reported it. */
export function domainMedians(
  runs: Map<string, Map<string, number>[]>,
): Map<string, Map<string, number>> {
  const result = new Map<string, Map<string, number>>();
  for (const [domain, reports] of runs) {
    const samples = new Map<string, number[]>();
    for (const report of reports) {
      for (const [file, s] of report) {
        samples.set(file, [...(samples.get(file) ?? []), s]);
      }
    }
    result.set(
      domain,
      new Map([...samples].map(([file, s]) => [file, median(s)])),
    );
  }
  return result;
}

/** The slowest shard's seconds when its files are dealt by `weights`. */
export function slowest(
  seconds: Map<string, number>,
  shards: number,
  processes: number,
  weights: Record<string, number>,
): number {
  const owned = [...seconds.keys()].sort();
  let worst = 0;
  for (let shard = 1; shard <= shards; shard++) {
    const times = shardFiles(owned, shards, shard, weights).map(
      (file) => seconds.get(file)!,
    );
    const sum = times.reduce((a, b) => a + b, 0);
    worst = Math.max(worst, sum / processes, ...times);
  }
  return worst;
}

export function plan(
  seconds: Map<string, number>,
  processes: number,
  target: number,
  max: number,
): {
  shards: number;
  weights: Record<string, number>;
  worst: number;
  ok: boolean;
} {
  const weights: Record<string, number> = {};
  for (const [file, s] of [...seconds].sort((a, b) => b[1] - a[1])) {
    if (s >= WEIGHT_FLOOR) weights[file] = Math.round(s);
  }
  const total = [...seconds.values()].reduce((a, b) => a + b, 0);
  // No split makes a shard quicker than its longest file.
  const goal = Math.max(target, ...seconds.values());
  let best = { shards: 1, worst: seconds.size === 0 ? 0 : Infinity };
  for (
    let shards = Math.max(
      1,
      Math.min(seconds.size, Math.ceil(total / processes / goal)),
    );
    shards <= seconds.size;
    shards++
  ) {
    const worst = slowest(seconds, shards, processes, weights);
    best = { shards, worst };
    if (worst <= goal) break;
  }
  return { ...best, weights, ok: best.worst <= max };
}

export function yaml(domain: string, p: ReturnType<typeof plan>): string {
  const lines = [`${domain}:`, `  shards: ${p.shards}`];
  if (Object.keys(p.weights).length > 0) {
    lines.push("  weights:");
    for (const [file, s] of Object.entries(p.weights)) {
      lines.push(`    ${file}: ${s}`);
    }
  }
  return lines.join("\n");
}

function sh(args: string[]): string {
  const r = Bun.spawnSync(args, { stderr: "inherit" });
  if (r.exitCode !== 0) throw new Error(`${args.join(" ")} failed`);
  return r.stdout.toString();
}

export function parseArgs(argv: string[]) {
  const args = { ids: [] as string[], limit: 5, target: 300, max: 360 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--limit") args.limit = Number(argv[++i]);
    else if (a === "--target") args.target = Number(argv[++i]);
    else if (a === "--max") args.max = Number(argv[++i]);
    else if (/^\d+$/.test(a)) args.ids.push(a);
    else throw new Error(`unknown argument ${a}`);
  }
  return args;
}

/** The report for every domain; `err` lists those that cannot get under max. */
export function render(
  runs: Map<string, Map<string, number>[]>,
  processes: Map<string, number>,
  target: number,
  max: number,
): { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  for (const [domain, seconds] of [...domainMedians(runs)].sort()) {
    const p = plan(seconds, processes.get(domain)!, target, max);
    const total = [...seconds.values()].reduce((a, b) => a + b, 0);
    out.push(
      `# ${domain}: ${Math.round(total)}s of tests in ${seconds.size} files, ` +
        `slowest shard ~${Math.round(p.worst)}s`,
      yaml(domain, p),
    );
    if (!p.ok) {
      err.push(
        `${domain}: no split gets under ${max}s (slowest ${Math.round(p.worst)}s)`,
      );
    }
  }
  return { out, err };
}

/**
 * One report per domain from `junit-<domain>-<shard>-<attempt>` artifacts, in
 * any order. A domain's shards are one report of the whole domain. A retry
 * reports the same files again, and sorting puts the later attempt last.
 */
export function latestReports(
  names: string[],
  read: (name: string) => string,
): Map<string, Map<string, number>> {
  const perDomain = new Map<string, Map<string, number>>();
  for (const name of [...names].sort()) {
    const domain = /^junit-(.+)-\d+-\d+$/.exec(name)?.[1];
    if (!domain) continue;
    const merged = perDomain.get(domain) ?? new Map<string, number>();
    for (const [file, s] of fileSeconds(read(name))) merged.set(file, s);
    perDomain.set(domain, merged);
  }
  return perDomain;
}

/** `latestReports` of a `gh run download` directory. */
export function domainReports(dir: string): Map<string, Map<string, number>> {
  return latestReports(readdirSync(dir), (name) =>
    readFileSync(join(dir, name, "junit.xml"), "utf8"),
  );
}

function main(argv: string[]): number {
  const { ids, limit, target, max } = parseArgs(argv);
  if (ids.length === 0) {
    const listed = sh([
      "gh",
      "run",
      "list",
      "--workflow",
      "ci.yml",
      "--branch",
      "main",
      "--event",
      "push",
      "--status",
      "success",
      "--limit",
      String(limit),
      "--json",
      "databaseId",
      "--jq",
      ".[].databaseId",
    ]);
    ids.push(...listed.split("\n").filter(Boolean));
  }
  const runs = new Map<string, Map<string, number>[]>();
  for (const id of ids) {
    const dir = mkdtempSync(join(tmpdir(), `shard-weights-${id}-`));
    const got = Bun.spawnSync(
      ["gh", "run", "download", id, "--pattern", "junit-*", "--dir", dir],
      { stderr: "ignore" },
    );
    if (got.exitCode !== 0) {
      console.error(`run ${id}: no junit artifacts, skipped`);
      continue;
    }
    for (const [domain, report] of domainReports(dir)) {
      runs.set(domain, [...(runs.get(domain) ?? []), report]);
    }
  }
  const declared = readJobs(
    readFileSync(
      join(import.meta.dir, "..", "integration-domains.yml"),
      "utf8",
    ),
  );
  const processes = new Map(declared.map((j) => [j.domain, j.processes]));
  const { out, err } = render(runs, processes, target, max);
  for (const line of out) console.log(line);
  for (const line of err) console.error(line);
  return err.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
