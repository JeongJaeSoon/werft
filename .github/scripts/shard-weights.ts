// Sizes the integration shards from measured test time.
//
//   bun .github/scripts/shard-weights.ts [run id ...] [--limit N] [--target S] [--max S]
//
// Downloads the `junit-<domain>-<shard>-<attempt>` artifacts of the given CI
// runs (default: the last --limit successful main push runs of ci.yml), takes
// each test file's median time, and for every domain prints the fewest shards
// whose slowest shard stays within --target seconds (default 300), as YAML for
// .github/integration-domains.yml. A domain that cannot get under --max
// (default 360) with the shards it could use is reported on stderr and exits 1.
// Files under WEIGHT_FLOOR seconds count as 1s, as integration-jobs.ts does.

import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shardFiles } from "./integration-jobs.ts";

const WEIGHT_FLOOR = 15;
const MAX_SHARDS = 10;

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

/** The slowest shard's seconds when `files` are dealt into `shards` by `weights`. */
export function slowest(
  seconds: Map<string, number>,
  shards: number,
  weights: Record<string, number>,
): number {
  const owned = [...seconds.keys()].sort();
  let worst = 0;
  for (let shard = 1; shard <= shards; shard++) {
    const sum = shardFiles(owned, shards, shard, weights).reduce(
      (total, file) => total + (seconds.get(file) ?? 0),
      0,
    );
    worst = Math.max(worst, sum);
  }
  return worst;
}

export function plan(
  seconds: Map<string, number>,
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
  const limit = Math.min(MAX_SHARDS, seconds.size);
  let best = { shards: 1, worst: Infinity };
  for (
    let shards = Math.max(1, Math.ceil(total / target));
    shards <= limit;
    shards++
  ) {
    const worst = slowest(seconds, shards, weights);
    best = { shards, worst };
    if (worst <= target) break;
  }
  return { ...best, weights, ok: best.worst <= max };
}

function yaml(domain: string, p: ReturnType<typeof plan>): string {
  const lines = [`${domain}:`, `  shards: ${p.shards}`];
  if (p.shards > 1 && Object.keys(p.weights).length > 0) {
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

function main(argv: string[]): number {
  const ids: string[] = [];
  let limit = 5;
  let target = 300;
  let max = 360;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--limit") limit = Number(argv[++i]);
    else if (a === "--target") target = Number(argv[++i]);
    else if (a === "--max") max = Number(argv[++i]);
    else if (/^\d+$/.test(a)) ids.push(a);
    else throw new Error(`unknown argument ${a}`);
  }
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
    // A domain's shards are one report of the whole domain; a retry replaces
    // the same files, so keep only the highest attempt of each shard.
    const latest = new Map<string, { attempt: number; name: string }>();
    for (const name of readdirSync(dir)) {
      const m = /^junit-(.+)-(\d+)-(\d+)$/.exec(name);
      if (!m) continue;
      const key = `${m[1]}-${m[2]}`;
      const attempt = Number(m[3]);
      if (attempt > (latest.get(key)?.attempt ?? 0))
        latest.set(key, { attempt, name });
    }
    const perDomain = new Map<string, Map<string, number>>();
    for (const [key, { name }] of latest) {
      const domain = key.replace(/-\d+$/, "");
      const merged = perDomain.get(domain) ?? new Map<string, number>();
      const report = fileSeconds(
        readFileSync(join(dir, name, "junit.xml"), "utf8"),
      );
      for (const [file, s] of report) merged.set(file, s);
      perDomain.set(domain, merged);
    }
    for (const [domain, report] of perDomain) {
      runs.set(domain, [...(runs.get(domain) ?? []), report]);
    }
  }
  let failed = false;
  for (const [domain, seconds] of [...domainMedians(runs)].sort()) {
    const p = plan(seconds, target, max);
    const total = [...seconds.values()].reduce((a, b) => a + b, 0);
    console.log(
      `# ${domain}: ${Math.round(total)}s of tests in ${seconds.size} files, ` +
        `slowest shard ~${Math.round(p.worst)}s`,
    );
    console.log(yaml(domain, p));
    if (!p.ok) {
      failed = true;
      console.error(
        `${domain}: no split gets under ${max}s (slowest ${Math.round(p.worst)}s)`,
      );
    }
  }
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
