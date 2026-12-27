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

const screens: [string, string][] = [
  ["home", "/"],
  ["session list", "/sessions"],
  ["agent list", "/agents"],
];
const browser = await chromium.launch({
  executablePath: process.env.WEB_E2E_BROWSER!,
});
const samples: Sample[] = [];
const paths = new Map<string, Partial<Record<Side, string>>>();
const plain = (path: string) =>
  path
    .replace(/[0-9a-f-]{36}/g, ":id")
    .replace(/(since|until|cursor)=[^&]+/g, "$1=…");

type Seen = { context: BrowserContext; page: Page };

async function newVisitor(side: Side): Promise<Seen> {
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
  await context.addInitScript(() => {
    const w = window as any;
    new MutationObserver(() => {
      w.__last = performance.now();
    }).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  return { context, page: await context.newPage() };
}

async function visit(
  side: Side,
  screen: string,
  path: string,
  { page }: Seen,
  again: boolean,
) {
  const open = new Set<unknown>();
  let slowest = 0;
  const asked = (request: any) => {
    if (request.url().includes("/v1/")) open.add(request);
  };
  const failed = (request: any) => open.delete(request);
  const answered = (response: any) => {
    const request = response.request();
    open.delete(request);
    const url = new URL(response.url());
    if (
      !url.pathname.startsWith("/v1/") ||
      /events|stream/.test(url.pathname)
    )
      return;
    if (response.status() >= 400)
      console.log("not ok", side, response.status(), url.pathname);
    if (request.method() === "GET") {
      const key = plain(url.pathname + url.search);
      paths.set(key, { ...paths.get(key), [side]: url.pathname + url.search });
    }
    const t = request.timing();
    if (t.responseStart >= 0)
      slowest = Math.max(slowest, t.responseStart - t.requestStart);
  };
  page.on("request", asked);
  page.on("requestfailed", failed);
  page.on("response", answered);
  if (again) await page.reload({ waitUntil: "commit" });
  else
    await page.goto(`${stacks[side].api}${path}`, { waitUntil: "commit" });
  const began = Date.now();
  let settled = 0;
  for (;;) {
    await page.waitForTimeout(200);
    const state = await page
      .evaluate(() => ({
        last: (window as any).__last as number | undefined,
        now: performance.now(),
        loading: [
          ...document.querySelectorAll(
            '[data-slot="skeleton"], .animate-pulse, [aria-busy="true"]',
          ),
        ].filter(
          (el) =>
            el.checkVisibility() && el.getBoundingClientRect().width > 24,
        ).length,
      }))
      .catch(() => null);
    if (!state?.last) continue;
    settled = state.last;
    if (
      state.now - state.last > 1500 &&
      open.size === 0 &&
      state.loading === 0
    )
      break;
    if (Date.now() - began > 20_000) {
      console.log("no quiet", side, screen, open.size, state.loading);
      break;
    }
  }
  page.off("request", asked);
  page.off("requestfailed", failed);
  page.off("response", answered);
  const mode = again ? "again" : "first";
  samples.push({ side, what: `${screen}, ${mode} visit: settled`, ms: settled });
  samples.push({
    side,
    what: `${screen}, ${mode} visit: slowest API answer`,
    ms: slowest,
  });
}

for (const side of SIDES) {
  const rows = await query(
    stacks[side],
    "SELECT (SELECT count(*) FROM sessions) || ' sessions, ' || (SELECT count(*) FROM agents) || ' agents, jit ' || current_setting('jit')",
  );
  await say(`- ${side}: ${rows}`);
}
await inTurn(10, async (side, round) => {
  for (const [screen, path] of screens) {
    const seen = await newVisitor(side);
    await visit(side, screen, path, seen, false);
    await visit(side, screen, path, seen, true);
    if (round === 0) {
      await seen.page.screenshot({
        path: `${process.env.RUNNER_TEMP}/results/${side}-${screen.replace(" ", "-")}.png`,
      });
    }
    await seen.context.close();
  }
});
await browser.close();
await table("Console at 50,000 sessions, ms", samples);

const reads: Sample[] = [];
for (const [key, path] of paths) {
  if (!path.before || !path.after) {
    console.log("one side only", key);
    continue;
  }
  await inTurn(9, async (side, round) => {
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
  .slice(0, 15);
await table(
  "The 15 slowest reads of those screens, one at a time, ms",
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
