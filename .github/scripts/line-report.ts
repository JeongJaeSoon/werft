/**
 * Reports how many hand-written lines the tracked tree holds, split into
 * tests and product code. On a pull request run it also shows the change
 * against the base. It never fails the job: it only prints numbers.
 *
 *   bun .github/scripts/line-report.ts [<base ref>]
 *
 * Lines are newline bytes, as `wc -l` counts. Files are read from the git
 * object store, so the result does not depend on the working tree.
 */
import { appendFileSync } from "node:fs";

const isSecretLike = (p: string) =>
  /(^|\/)\.env(\.|$)/.test(p) ||
  /\.(pem|key|crt|p12|pfx|jks)$/.test(p) ||
  /(^|\/)credentials\.json$/.test(p);

const isGenerated = (p: string) =>
  /^packages\/db\/migrations\/meta\//.test(p) ||
  p === "docs/openapi.json" ||
  p === "docs/api/index.html" ||
  /\.gen\.ts$/.test(p) ||
  /(^|\/)bun\.lock$/.test(p) ||
  /\.snap$/.test(p) ||
  p === "THIRD_PARTY_NOTICES.md" ||
  /\.woff2$/.test(p);

const isMigrationSql = (p: string) =>
  /^packages\/db\/migrations\/[^/]+\.sql$/.test(p);

const isTest = (p: string) =>
  /\.(test|spec)\.(ts|tsx|mjs|js)$/.test(p) ||
  /\.(e2e|conformance)\.ts$/.test(p) ||
  /^tests\//.test(p) ||
  /^packages\/testkit\//.test(p) ||
  /(^|\/)(__fixtures__|fixtures|__snapshots__|test-support|testing)\//.test(
    p,
  ) ||
  /\.payload$/.test(p);

const isScript = (p: string) => /(^|\/)scripts\//.test(p);

const isDocs = (p: string) =>
  (/^apps\/docs\//.test(p) && /\.mdx$/.test(p)) ||
  /^docs\//.test(p) ||
  /\.md$/.test(p) ||
  /(^|\/)changelog\.d\//.test(p);

const isDeploy = (p: string) =>
  /^deploy\//.test(p) ||
  /^infra\//.test(p) ||
  /^\.github\/workflows\//.test(p) ||
  /\.ya?ml$/.test(p) ||
  /(^|\/)Dockerfile[^/]*$/.test(p);

const isProduct = (p: string) => /\.(ts|tsx|js|mjs|css)$/.test(p);

export type Kind =
  | "generated"
  | "migration_sql"
  | "test"
  | "script"
  | "docs"
  | "deploy_ci"
  | "product"
  | "other";

export function kindOf(p: string): Kind {
  if (isGenerated(p)) return "generated";
  if (isMigrationSql(p)) return "migration_sql";
  if (isTest(p)) return "test";
  if (isScript(p)) return "script";
  if (isDocs(p)) return "docs";
  if (isDeploy(p)) return "deploy_ci";
  if (isProduct(p)) return "product";
  return "other";
}

export interface Totals {
  hand: number;
  test: number;
  product: number;
}

export function countNewlines(buf: Uint8Array): number {
  let n = 0;
  for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) n++;
  return n;
}

export function addFile(totals: Totals, path: string, lines: number): void {
  const kind = kindOf(path);
  if (kind === "generated") return;
  totals.hand += lines;
  if (kind === "test") totals.test += lines;
  if (kind === "product") totals.product += lines;
}

function git(args: string[], input?: Uint8Array): Buffer {
  const r = Bun.spawnSync(["git", ...args], {
    stdin: input,
    maxBuffer: 1 << 30,
  });
  if (r.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  }
  return r.stdout;
}

/** Totals of the tree at `ref`; secret-like paths are never read. */
export function countTree(ref: string): Totals {
  const entries: { path: string; sha: string }[] = [];
  for (const row of git(["ls-tree", "-r", "-z", ref]).toString().split("\0")) {
    const m = /^(\d+) blob ([0-9a-f]+)\t(.*)$/s.exec(row);
    if (!m) continue;
    const [, mode = "", sha = "", path = ""] = m;
    if (mode === "120000" || isSecretLike(path)) continue;
    entries.push({ path, sha });
  }
  const out = git(
    ["cat-file", "--batch"],
    new TextEncoder().encode(`${entries.map((e) => e.sha).join("\n")}\n`),
  );
  const totals: Totals = { hand: 0, test: 0, product: 0 };
  let at = 0;
  for (const e of entries) {
    const eol = out.indexOf(10, at);
    const size = Number(out.subarray(at, eol).toString().split(" ")[2]);
    at = eol + 1;
    addFile(totals, e.path, countNewlines(out.subarray(at, at + size)));
    at += size + 1;
  }
  return totals;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const signed = (n: number) =>
  (n > 0 ? "+" : n < 0 ? "-" : "") + fmt(Math.abs(n));

export function render(
  now: Totals,
  base?: Totals,
): { line: string; md: string } {
  const rows: [string, number, number | undefined][] = [
    ["hand-written", now.hand, base?.hand],
    ["test", now.test, base?.test],
    ["product", now.product, base?.product],
  ];
  const line = rows
    .map(([name, n, b]) =>
      b === undefined
        ? `${name} ${fmt(n)}`
        : `${name} ${fmt(n)} (${signed(n - b)})`,
    )
    .join(", ");
  const md = [
    "### Hand-written lines",
    "",
    base ? "| | now | change vs base |" : "| | now |",
    base ? "|---|---:|---:|" : "|---|---:|",
    ...rows.map(([name, n, b]) =>
      b === undefined
        ? `| ${name} | ${fmt(n)} |`
        : `| ${name} | ${fmt(n)} | ${signed(n - b)} |`,
    ),
    "",
  ].join("\n");
  return { line: `line-report: ${line}`, md };
}

if (import.meta.main) {
  const baseRef = process.argv[2];
  const { line, md } = render(
    countTree("HEAD"),
    baseRef ? countTree(baseRef) : undefined,
  );
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  }
}
