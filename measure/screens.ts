// Console home, session list and agent list over 50,000 sessions, then every
// read those screens make, one at a time, then the bytes of the main files.
import { $ } from "bun";
import { type BrowserContext, chromium, type Page } from "playwright-core";
import {
  inTurn,
  keep,
  query,
  type Sample,
  type Side,
  SIDES,
  say,
  stacks,
  table,
} from "./lib.ts";

const CAP = 40_000;
const ROUNDS = 8;
const temp = process.env.RUNNER_TEMP!;
const screens: [string, string][] = [
  ["home", "/"],
  ["session list", "/sessions"],
  ["agent list", "/agents"],
];
const browser = await chromium.launch({
  executablePath: process.env.WEB_E2E_BROWSER!,
});
const samples: Sample[] = [];
const refused: string[] = [];
const paths = new Map<string, Partial<Record<Side, string>>>();
const plain = (path: string) =>
  path
    .replace(/[0-9a-f-]{36}/g, ":id")
    .replace(/(since|until|cursor|ids)=[^&]+/g, "$1=…");

async function newVisitor(side: Side): Promise<BrowserContext> {
  const [name, ...rest] = stacks[side].cookie.split("=");
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "ko",
  });
  await context.addCookies([
    {
      name: name!,
      value: rest.join("="),
      domain: new URL(stacks[side].api).hostname,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  return context;
}

/** Nothing an earlier screen asked for still runs in either database. */
async function quiet() {
  for (const side of SIDES) {
    for (let i = 0; i < 60; i++) {
      const busy = await query(
        stacks[side],
        "SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND backend_type = 'client backend' AND pid <> pg_backend_pid() AND now() - query_start > interval '200 ms'",
      );
      if (busy === "0") break;
      await Bun.sleep(500);
    }
  }
}

/**
 * Filled: every read the screen asked for has had its first good answer, and
 * no placeholder is left. A read asked again later does not count.
 */
async function visit(side: Side, screen: string, path: string, page: Page) {
  const waiting = new Map<string, number>();
  const answered = new Set<string>();
  let slowest = { ms: 0, key: "" };
  let began = 0;
  const now = () => performance.now() - began;
  const keyOf = (url: string) => {
    const { pathname, search } = new URL(url);
    return pathname.startsWith("/v1/") && !/events|stream/.test(pathname)
      ? pathname + search
      : null;
  };
  page.on("request", (request) => {
    const key = request.method() === "GET" ? keyOf(request.url()) : null;
    if (key !== null && !answered.has(key) && !waiting.has(key))
      waiting.set(key, now());
  });
  page.on("response", (response) => {
    const key = keyOf(response.url());
    if (key === null) return;
    if (response.status() >= 400) {
      refused.push(`${side}: ${response.status()} ${plain(key)}`);
      return;
    }
    const from = waiting.get(key);
    if (from === undefined) return;
    waiting.delete(key);
    answered.add(key);
    paths.set(plain(key), { ...paths.get(plain(key)), [side]: key });
    if (now() - from > slowest.ms) slowest = { ms: now() - from, key };
  });
  began = performance.now();
  await page.goto(`${stacks[side].api}${path}`, { waitUntil: "commit" });
  let filled = 0;
  while (now() < CAP) {
    await page.waitForTimeout(50);
    const loading = await page
      .evaluate(() =>
        [
          ...document.querySelectorAll(
            '[data-slot="skeleton"], .animate-pulse, [aria-busy="true"]',
          ),
        ].some(
          (el) => el.checkVisibility() && el.getBoundingClientRect().width > 24,
        ),
      )
      .catch(() => true);
    if (loading || waiting.size > 0 || answered.size === 0) filled = 0;
    else {
      filled ||= now();
      if (now() - filled > 700) break;
    }
  }
  if (!filled)
    console.log("not filled", side, screen, [...waiting.keys()].map(plain));
  const ms = filled || CAP;
  console.log(
    side,
    screen,
    Math.round(ms),
    Math.round(slowest.ms),
    plain(slowest.key),
  );
  samples.push({ side, what: `${screen}: filled`, ms });
  samples.push({ side, what: `${screen}: slowest answer`, ms: slowest.ms });
}

for (const side of SIDES) {
  const rows = await query(
    stacks[side],
    "SELECT (SELECT count(*) FROM sessions) || ' sessions, ' || (SELECT count(*) FROM agents) || ' agents, jit ' || current_setting('jit')",
  );
  await say(`- ${side}: ${rows}`);
}
await inTurn(ROUNDS, async (side, round) => {
  for (const [screen, path] of screens) {
    await quiet();
    const context = await newVisitor(side);
    const page = await context.newPage();
    await visit(side, screen, path, page);
    if (round === 0) {
      await page.screenshot({
        path: `${temp}/results/${side}-${screen.replace(" ", "-")}.png`,
      });
    }
    await context.close();
  }
});
await browser.close();
await quiet();
await table(`Console at 50,000 sessions, ms (cut at ${CAP})`, samples);
for (const what of new Set(refused))
  await say(`- ${what}: ${refused.filter((one) => one === what).length} times`);

const reads: Sample[] = [];
for (const [key, path] of paths) {
  if (!path.before || !path.after) {
    console.log("one side only", key);
    continue;
  }
  await inTurn(6, async (side, round) => {
    const began = performance.now();
    const response = await fetch(`${stacks[side].api}${path[side]}`, {
      headers: { cookie: stacks[side].cookie },
    });
    await response.arrayBuffer();
    if (!response.ok) console.log("not ok", side, response.status, key);
    if (round > 0)
      reads.push({ side, what: key, ms: performance.now() - began });
  });
}
const before = (what: string) => {
  const ms = reads
    .filter((r) => r.what === what && r.side === "before")
    .map((r) => r.ms)
    .sort((a, b) => a - b);
  return ms[ms.length >> 1] ?? 0;
};
const slow = [...new Set(reads.map((r) => r.what))]
  .sort((a, b) => before(b) - before(a))
  .slice(0, 12);
await table(
  "The 12 slowest reads of those screens, one at a time, ms",
  slow.flatMap((what) => reads.filter((r) => r.what === what)),
);
await keep("console", { samples, reads });

await say("\n### Bytes received\n");
await say("| file | Accept-Encoding | before | after |");
await say("| --- | --- | --- | --- |");
for (const kind of ["js", "css"]) {
  for (const encoding of ["gzip", "identity"]) {
    const cells: string[] = [];
    for (const side of SIDES) {
      const { api } = stacks[side];
      const page = await (await fetch(api)).text();
      const file = page.match(
        new RegExp(`/assets/index-[^"]+\\.${kind}`),
      )?.[0];
      const out =
        await $`curl -sS -o /dev/null -D - -w ${"bytes=%{size_download}"} -H ${`Accept-Encoding: ${encoding}`} ${`${api}${file}`}`.text();
      const header = (name: string) =>
        out.match(new RegExp(`^${name}: (.*?)\\r?$`, "im"))?.[1] ?? "none";
      cells.push(
        `${out.match(/bytes=(\d+)/)?.[1]} (encoding ${header("content-encoding")}, vary ${header("vary")})`,
      );
    }
    await say(`| main ${kind} | ${encoding} | ${cells.join(" | ")} |`);
  }
}
