// Model calls of past days, read as the console reads them.
//   settings | read <label> <first|same|lost> [<lost day>,<lost day>]
// PAST: how many days ago the calls were made to end. Prints counts, sums and
// short hashes of the answers; never a row.
import { appendFileSync } from "node:fs";
import { as, call, check, keep, login, must, quiet, read, root } from "./data.ts";

const DAY = 86_400_000;
const past = Number(process.env.PAST ?? "60");
const short = (value: unknown) =>
  new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 16);

/** What is read when, and which screen links there are, may differ. */
function steady(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(steady);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !["refreshed_at", "next_cursor"].includes(key))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, held]) => [key, steady(held)]),
  );
}

/** Where two answers differ: paths, and the values only when short and no id. */
function differs(a: unknown, b: unknown, path = ""): string[] {
  const kind = (v: unknown) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
  if (kind(a) === "object" && kind(b) === "object") {
    const x = a as Record<string, unknown>;
    const y = b as Record<string, unknown>;
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((key) =>
      !(key in y)
        ? [`${path}.${key} is gone`]
        : !(key in x)
          ? [`${path}.${key} is new`]
          : differs(x[key], y[key], `${path}.${key}`),
    );
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return [`${path}: ${a.length} -> ${b.length} rows`];
    return a.flatMap((v, i) => differs(v, b[i], `${path}[]`));
  }
  const told = (v: unknown) =>
    typeof v === "string" && (v.length > 40 || /[0-9a-f]{8}-/.test(v)) ? "(text)" : JSON.stringify(v);
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [`${path}: ${told(a)} -> ${told(b)}`];
}

async function answers(who: string) {
  await as(who);
  const scope = who === "owner" ? "all" : "me";
  const start = Math.floor(Date.now() / DAY) * DAY;
  const out: Record<string, unknown> = {};
  const got: Record<string, unknown> = {};
  const whole: Record<string, unknown> = {};
  for (const back of [past, past + 1]) {
    const from = new Date(start - back * DAY).toISOString();
    const to = new Date(start - (back - 1) * DAY).toISOString();
    const q = `scope=${scope}&period=24h&from=${from}&to=${to}`;
    const items: { id: string }[] = [];
    let cursor: string | null = null;
    let status = 0;
    let reason: string | null = null;
    let at: string | null = null;
    do {
      const page = await quiet(
        "GET",
        `/v1/usage/model-calls?${q}&limit=50${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      status = page.status;
      reason = page.json.error?.details?.reason_code ?? null;
      at = page.json.error?.details?.day ?? null;
      if (status !== 200) break;
      items.push(...page.json.items);
      cursor = page.json.next_cursor;
    } while (cursor !== null);
    const summary = await quiet("GET", `/v1/usage/model-calls/summary?${q}`);
    const file = await quiet("GET", `/v1/usage/model-calls/file?${q}`);
    const one = items[0]
      ? await quiet("GET", `/v1/usage/model-calls/${items[0].id}`)
      : null;
    const cost = await quiet(
      "GET",
      `/v1/usage/summary?scope=${who === "owner" ? "installation" : "me"}&since=${from}&until=${to}`,
    );
    got[from.slice(0, 10)] = {
      list: [status, items.length],
      ...(status === 200 ? {} : { reason, at }),
      summary: [summary.status, summary.json.period_call_count],
      file: file.status,
      detail: one?.status ?? null,
      cost: [cost.status, cost.json.totals?.cost_usd ?? cost.json.cost_usd ?? null],
    };
    whole[from.slice(0, 10)] = steady({
      list: items,
      summary: summary.json,
      detail: one?.json ?? null,
      cost: cost.json,
    });
    out[from.slice(0, 10)] = {
      list: short(steady(items)),
      summary: short(steady(summary.json)),
      detail: short(steady(one?.json ?? null)),
      cost: short(steady(cost.json)),
    };
  }
  return { got, out, whole };
}

const [verb, label = "", how, days = ""] = process.argv.slice(2);
if (verb === "settings") {
  await login();
  const saved = await call("PATCH", "/v1/installation-config", {
    session_archive_after_days: 30,
    session_archive_dry_run: how === "count",
  });
  check(`${label}: the setting is saved`, saved.status, 200);
  await must("GET", "/v1/installation-config");
} else if (verb === "read") {
  for (const who of ["owner", "mate"]) {
    const now = await answers(who);
    const file = `moved-${who}.json`;
    console.log(`SEEN ${label}: ${who} reads ${JSON.stringify(now.got)}`);
    if (how === "first") {
      keep(file, now);
      const days = Object.values(now.got) as { list: [number, number] }[];
      if (who === "owner" && days.every((d) => d.list[1] === 0))
        appendFileSync(`${root}/failed`, `${label}: no past call to read\n`);
    } else if (how === "lost") {
      const was = read(`${root}/${file}`).got as Record<string, any>;
      for (const [day, seen] of Object.entries(now.got) as [string, any][]) {
        if (!days.split(",").includes(day))
          check(`${label}: ${who}: ${day}, which was not lost`, seen, was[day]);
        else {
          check(
            `${label}: ${who}: the list of the lost day`,
            [seen.list[0], seen.reason, seen.at],
            [503, "archived_calls_lost", day],
          );
          check(`${label}: ${who}: the cost of the lost day`, seen.cost, was[day].cost);
          console.log(`SEEN ${label}: ${who}: lost day: ${JSON.stringify(seen)}`);
        }
      }
    } else {
      const was = read(`${root}/${file}`);
      check(`${label}: ${who}: status, rows and cost`, now.got, was.got);
      console.log(`SEEN ${label}: ${who}: hashes ${JSON.stringify(now.out)}`);
      const lines = new Map<string, number>();
      for (const line of differs(was.whole, now.whole)) lines.set(line, (lines.get(line) ?? 0) + 1);
      for (const [line, n] of [...lines].slice(0, 25))
        console.log(`SEEN ${label}: ${who}: differs ${n}x ${line}`);
    }
  }
} else throw new Error("unknown verb");
