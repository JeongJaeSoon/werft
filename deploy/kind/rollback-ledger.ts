/**
 * Compares two copies of the audit, cost, session and checkpoint rows
 * (rollback-scene.sh rb_ledger): every row of the first is in the second, with
 * the same content in the columns it had.
 *
 *   bun deploy/kind/rollback-ledger.ts <before.jsonl> <after.jsonl> <keys.json> [session whose calls moved]
 */
import { readFileSync } from "node:fs";

const [beforePath = "", afterPath = "", keysPath = "", moved = ""] =
  process.argv.slice(2);
type Row = Record<string, unknown>;
const keys: Record<string, string[]> = JSON.parse(
  readFileSync(keysPath, "utf8"),
);
// Rows nothing writes again once they are settled.
const KEPT = new Set([
  "receipts",
  "authz_decisions",
  "provider_usage",
]);
// Columns the release drops, as its upgrade page lists them.
const DROPPED: Record<string, string[]> = {};
const MONEY = /(usd|micros|cost|spent)(?!.*_at$)/;
const label = `${beforePath} to ${afterPath}`.replace(/\S*ledger-|\.jsonl/g, "");

function read(path: string) {
  const tables = new Map<string, Map<string, Row>>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    const { t, r } = JSON.parse(line) as { t: string; r: Row };
    const key = (keys[t] ?? ["id"]).filter((name) => name !== "slot");
    const id = JSON.stringify(key.map((name) => r[name]));
    const rows = tables.get(t) ?? new Map<string, Row>();
    // One pair's total is over its slots, which the older schema has one of.
    if (t === "provider_usage_totals") {
      delete r.slot;
      const other = rows.get(id);
      if (other) {
        for (const [name, value] of Object.entries(r)) {
          if (name === "first_at") {
            r[name] = [String(value), String(other[name])].sort()[0];
          } else if (!key.includes(name)) {
            r[name] = Number(
              (Number(value) + Number(other[name])).toFixed(6),
            );
          }
        }
      }
    }
    rows.set(id, r);
    tables.set(t, rows);
  }
  return tables;
}
// Micro-units in integers: a sum of decimals in floats is off by a hair.
const units = (value: unknown) =>
  (typeof value === "number" || typeof value === "string") &&
  Number.isFinite(Number(value))
    ? BigInt(Math.round(Number(value) * 1e9))
    : 0n;
const shown = (sum: bigint) => (Number(sum) / 1e9).toString();
const settled = (row: Row) =>
  !["accepted", "pending", "running", "open", "uploading"].includes(
    String(row.status ?? row.state ?? ""),
  );

const before = read(beforePath);
const after = read(afterPath);
let problems = 0;
function check(name: string, seen: number, wanted: number) {
  console.log(`CHECK ledger ${label}: ${name}: ${seen} (${wanted})`);
  if (seen === wanted) return;
  problems += 1;
  console.log(`PROBLEM ledger ${label}: ${name}: ${seen}, not ${wanted}`);
}
for (const table of Object.keys(keys).sort()) {
  const old = before.get(table) ?? new Map<string, Row>();
  const now = after.get(table) ?? new Map<string, Row>();
  let missing = 0;
  let changed = 0;
  const dropped = new Set<string>();
  const columns: Record<string, number> = {};
  const sums = new Map<string, [bigint, bigint, bigint]>();
  for (const [id, row] of old) {
    const same = now.get(id);
    if (!same) {
      if (!(table === "model_calls" && moved && row.session_id === moved)) {
        missing += 1;
      }
      continue;
    }
    let differs = false;
    for (const [name, value] of Object.entries(row)) {
      if (!(name in same) && DROPPED[table]?.includes(name)) {
        dropped.add(name);
        continue;
      }
      if (JSON.stringify(value) !== JSON.stringify(same[name])) {
        columns[name] = (columns[name] ?? 0) + 1;
        differs = true;
      }
      if (MONEY.test(name) && typeof value !== "object") {
        const sum = sums.get(name) ?? [0n, 0n, 0n];
        sum[0] += units(value);
        sum[1] += units(same[name]);
        sums.set(name, sum);
      }
    }
    if (differs && settled(row)) changed += 1;
  }
  for (const row of now.values()) {
    for (const [name, value] of Object.entries(row)) {
      if (!MONEY.test(name) || typeof value === "object") continue;
      const sum = sums.get(name) ?? [0n, 0n, 0n];
      sum[2] += units(value);
      sums.set(name, sum);
    }
  }
  const money = [...sums]
    .filter(([, sum]) => sum.some((one) => one !== 0n))
    .map(
      ([name, [a, b, all]]) =>
        `${name} ${shown(a)} then ${shown(b)} of the same rows, ${shown(all)} of all`,
    );
  console.log(
    `LEDGER ${label} | ${table} | ${old.size} rows then ${now.size} | changed ${JSON.stringify(columns)} dropped ${[...dropped].join(",") || "-"} | ${money.join("; ") || "-"}`,
  );
  check(`${table} rows lost`, missing, 0);
  if (table === "provider_usage_totals") {
    let less = 0;
    for (const [id, row] of old) {
      const same = now.get(id) ?? {};
      for (const name of ["calls", "input_tokens", "output_tokens", "cost_usd"]) {
        if (Number(same[name]) + 1e-6 < Number(row[name])) less += 1;
      }
    }
    check(`${table} counts that went down`, less, 0);
  }
  if (KEPT.has(table)) check(`${table} settled rows changed`, changed, 0);
}
if (problems > 0) process.exit(1);
