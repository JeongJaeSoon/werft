import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  ACCOUNT_ROW,
  ADMIN_MENU,
  AGENT_MENU,
  CONSOLE_NAMES,
  type ConsoleRow,
  UNDER_MENU,
  WORK_MENU,
  WORKSPACE_MENU,
} from "@werft-ai/contracts/console-menu";
import type { Page } from "playwright-core";
import {
  type Console,
  DEMO_FIXTURES,
  openPage,
  startConsole,
} from "./harness.ts";

/*
 * One frame for every screen of the menu table: where the title and the first
 * content stand, how high a row is, where a line is drawn. And from screen to
 * screen without a reload, the head says what that screen alone says. A row
 * added to the table is checked with the rest.
 */

const NOW = Date.parse(DEMO_FIXTURES.recorded_at);
const AGENT = "/agents/00000000-0000-4000-8000-000200000001";
const OTHER_AGENT = "/agents/00000000-0000-4000-8000-000200000002";
const TEAM = "/teams/00000000-0000-4000-8000-000300000001";

const rows = (menu: Readonly<Record<string, readonly ConsoleRow[]>>) =>
  Object.values(menu).flat();
const pageOf = (agent: string, { to }: ConsoleRow) =>
  to === "overview" ? agent : `${agent}?tab=${to}`;

const WORKSPACE = rows(WORKSPACE_MENU).map(({ to }) => to);
const AGENT_PAGES = rows(AGENT_MENU).map((row) => pageOf(AGENT, row));
const UNDER = (UNDER_MENU as readonly ConsoleRow[])
  .filter(({ hash }) => !hash)
  .map(({ to }) => to);
const EVERY = [
  ...new Set<string>([
    ...[...WORK_MENU, ...ADMIN_MENU, ACCOUNT_ROW].map(({ to }) => to),
    ...WORKSPACE,
    ...UNDER,
    ...AGENT_PAGES,
    TEAM,
  ]),
];

let site: Console;
beforeAll(async () => {
  site = await startConsole({ now: () => NOW });
});
afterAll(async () => {
  await site?.close();
});

async function newPage(width: number, locale = "ko-KR") {
  const height = width < 768 ? 844 : 900;
  const page = await openPage(site, { width, height, locale, trace: false });
  page.setDefaultTimeout(10_000);
  await page.clock.setFixedTime(NOW);
  await page.emulateMedia({ reducedMotion: "reduce" });
  return page;
}

async function settle(page: Page) {
  await page.locator("h1").first().waitFor({ state: "attached" });
  await page.waitForFunction(
    () =>
      !document.querySelector('main [aria-busy="true"], main .animate-pulse') &&
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
      ),
  );
}

/** Runs `work` over `items`, a few pages at a time. */
async function spread<T>(
  items: readonly T[],
  pages: number,
  work: (page: Page, item: T) => Promise<void>,
  open: () => Promise<Page>,
) {
  const left = [...items];
  await Promise.all(
    Array.from({ length: pages }, async () => {
      const page = await open();
      for (let item = left.shift(); item !== undefined; item = left.shift())
        await work(page, item);
      await page.context().close();
    }),
  );
}

/** What of the frame a drawn screen breaks, in words. */
function broken(width: number): string[] {
  const bad: string[] = [];
  const main = document.querySelector("main") as HTMLElement;
  const box = (part: Element) => part.getBoundingClientRect();
  const drawn = (part: Element) =>
    box(part).width > 2 &&
    box(part).height > 2 &&
    getComputedStyle(part).visibility !== "hidden";
  const all = (query: string, root: ParentNode = main) =>
    [...root.querySelectorAll<HTMLElement>(query)].filter(drawn);
  const lineUnder = (part: Element) =>
    Number.parseFloat(getComputedStyle(part).borderBottomWidth) || 0;
  const said = (part: Element) =>
    (part as HTMLElement).innerText.slice(0, 20).replace(/\s+/g, " ");
  const phone = width < 768;
  const desk = width >= 1024;

  if (document.documentElement.scrollWidth > innerWidth + 1)
    bad.push("wider than the window");

  // The title: the menu's own icon at its left, on one height everywhere.
  const icons = all('[data-slot="page-icon"]', document);
  if (icons.length !== 1) bad.push(`${icons.length} title icons`);
  const icon = icons[0];
  const mark = (part: Element | null | undefined) =>
    part?.innerHTML.replace(/id="[^"]*"|url\([^)]*\)/g, "");
  // A phone lists no row beside the page. An agent's first page has its face,
  // and the link to all of one's sessions has no icon of its own.
  const row =
    phone ||
    location.pathname === "/my-sessions" ||
    /^\/agents\/[\w-]{36}$/.test(location.pathname + location.search)
      ? undefined
      : all("nav [data-slot=app-nav-item][aria-current=page] svg", document)[0];
  if (icon && row)
    if (mark(row) !== mark(icon.querySelector("svg")))
      bad.push("not the menu's icon");
  const head = main.querySelector<HTMLElement>('[data-slot="page-header"]');
  const title = main.querySelector("h1");
  const tabs = all(
    '[data-slot="link-tabs"] > [data-variant="line"], [data-slot="tabs-list"][data-variant="line"]',
  )[0];
  if (!head || !title) bad.push("no head");
  else if (!phone && icon) {
    if (
      Math.round(box(icon).width) !== 32 ||
      Math.round(box(icon).height) !== 32
    )
      bad.push(`icon of ${box(icon).width}x${box(icon).height}`);
    if (Math.abs(box(icon).left - box(head).left) > 1)
      bad.push("title off the page's edge");
    if (desk) {
      if (Math.abs(box(title).top - 40) > 1)
        bad.push(`title at ${Math.round(box(title).top)}`);
      const first = [...(head.parentElement?.children ?? [])].find(
        (part) => part !== head && drawn(part),
      );
      const words = head.querySelector("p");
      // Around the tabs is room for the focus ring; what is seen is inside it.
      const seen = first?.matches("[data-slot=link-tabs]") ? tabs : first;
      const at = Math.round(box(seen ?? main).top);
      // A description of two lines pushes it down by one.
      if (first && Math.abs(at - 112) > 1 && !(words && box(words).height > 24))
        bad.push(`first content at ${at}`);
    }
  }
  if (tabs) {
    const bottom = box(tabs).bottom;
    const gap = Math.min(
      ...all("*:not([data-slot=tabs-content])")
        .filter(
          (part) =>
            !tabs.contains(part) &&
            !part.contains(tabs) &&
            box(part).top >= bottom - 1 &&
            !["absolute", "fixed"].includes(getComputedStyle(part).position),
        )
        .map((part) => Math.round(box(part).top - bottom)),
    );
    if (gap < 14 || gap > 24) bad.push(`${gap} under the tabs`);
  }

  // An answer to a request is the request's own, not the page's.
  const blue = all(".bg-primary").filter(
    (part) =>
      part.matches("button, a") &&
      !part.closest("[role=dialog], [data-slot=request-answers]") &&
      !["/inbox", "/my-sessions"].includes(location.pathname) &&
      !location.pathname.startsWith("/settings/workspace/integrations/"),
  );
  if (blue.length > 1)
    bad.push(`${blue.length} blue buttons: ${blue.map(said).join(" / ")}`);
  for (const one of blue)
    if (!one.closest('[data-slot="page-header"]'))
      bad.push(`a blue button off the title's line: ${said(one)}`);

  for (const table of all("table")) {
    if (box(table).height < 30) continue;
    const lines = all("tbody tr", table);
    const last = lines.at(-1);
    if (
      last &&
      !table.querySelector("tfoot") &&
      Math.max(...[last, ...last.children].map(lineUnder)) > 0
    )
      bad.push(`a line under the last row: ${said(last)}`);
    const framed = table.closest("[data-framed]") !== null;
    const named = all("h2, h3").some(
      (heading) =>
        !heading.closest('[data-slot="page-header"]') &&
        box(heading).top < box(table).top &&
        box(heading).left < box(table).right,
    );
    if (!named && framed)
      bad.push(`the page's own list in a card: ${said(table)}`);
    if (!named && !framed && desk) {
      const least = Math.min(
        ...lines
          .filter((line) => !line.querySelector("[scope=rowgroup]"))
          .map((line) => box(line).height),
      );
      if (least < 48) bad.push(`a row of ${least} in the page's own list`);
    }
  }
  for (const list of all("ul, ol")) {
    const last = [...list.children].filter(drawn).at(-1);
    if (last && list.children.length > 1 && lineUnder(last) > 0)
      bad.push(`a line under the last row: ${said(last)}`);
  }
  // The filled row is the sidebar's: a page's own list marks by its words.
  if (desk)
    for (const here of all("[data-slot=side-nav-link][aria-current]"))
      if (getComputedStyle(here).backgroundColor !== "rgba(0, 0, 0, 0)")
        bad.push(`a filled row in the page's own list: ${said(here)}`);
  for (const part of all("button, a")) {
    const style = getComputedStyle(part);
    if (
      part.scrollWidth > part.clientWidth + 2 &&
      style.textOverflow !== "ellipsis" &&
      style.overflow !== "visible"
    )
      bad.push(`words cut off: ${said(part)}`);
  }
  return bad;
}

const ALL_SCREENS_MS = 120_000;

describe("one frame on every screen of the menus", () => {
  test.each([1440, 820, 390])(
    "at %d px",
    async (width) => {
      const found: string[] = [];
      await spread(
        EVERY,
        4,
        async (page, path) => {
          await page.goto(`${site.url}${path}`);
          await settle(page);
          for (const what of await page.evaluate(broken, width))
            found.push(`${path}: ${what}`);
        },
        () => newPage(width),
      );
      expect(found.sort()).toEqual([]);
    },
    ALL_SCREENS_MS,
  );

  test.each([
    ["en-US", "en"],
    ["ja-JP", "ja"],
  ] as const)(
    "in %s every settings and agent page has the menu's word for a title",
    async (locale, of) => {
      const found: [string, string][] = [];
      const titled = [
        ...rows(WORKSPACE_MENU).map((row) => [row.id, row.to] as const),
        ...rows(AGENT_MENU)
          .filter(({ id }) => id !== "overview")
          .map((row) => [row.id, pageOf(AGENT, row)] as const),
      ];
      await spread(
        titled,
        4,
        async (page, [id, path]) => {
          await page.goto(`${site.url}${path}`);
          await settle(page);
          found.push([id, await page.locator("h1").first().innerText()]);
        },
        () => newPage(1440, locale),
      );
      expect(
        found.filter(([id, title]) => {
          const name = CONSOLE_NAMES[id as keyof typeof CONSOLE_NAMES][of];
          return title !== name;
        }),
      ).toEqual([]);
    },
    ALL_SCREENS_MS,
  );
});

/** Rows and section titles a phone draws unevenly, in words. */
function uneven(): string[] {
  const bad: string[] = [];
  const said = (part: HTMLElement) =>
    part.innerText.slice(0, 20).replace(/\s+/g, " ");
  let below = 0;
  for (const end of document.querySelectorAll<HTMLElement>(
    "main [data-slot=setting-row-end][data-stack]",
  )) {
    const row = end.closest("li") as HTMLElement;
    const words = row.querySelector("label, span") as HTMLElement;
    const [out, first, last] = [row, words, end].map((part) =>
      part.getBoundingClientRect(),
    ) as [DOMRect, DOMRect, DOMRect];
    if (last.height < 2 || last.top < first.bottom) continue;
    below++;
    const line = Number.parseFloat(getComputedStyle(row).borderBottomWidth);
    const over = first.top - out.top;
    const under = out.bottom - line - last.bottom;
    if (Math.abs(over - under) > 1)
      bad.push(`${over} over and ${under} under: ${said(row)}`);
  }
  for (const title of document.querySelectorAll<HTMLElement>(
    "main [data-slot=section] :is(h2, h3)",
  )) {
    const lines = new Range();
    lines.selectNodeContents(title);
    if (new Set([...lines.getClientRects()].map(({ top }) => top)).size > 1)
      bad.push(`a title of two lines: ${said(title)}`);
  }
  return [...bad, `rows of two parts: ${below > 0 ? "some" : "none"}`];
}

const LANGUAGES = [["ko-KR"], ["en-US"], ["ja-JP"]] as const;

describe("in every language", () => {
  test.each(LANGUAGES)(
    "on a phone in %s a row has as much room under it as over it, and a section's title is one line",
    async (locale) => {
      const found: string[] = [];
      let rowsSeen = 0;
      await spread(
        [...WORKSPACE, ...AGENT_PAGES],
        4,
        async (page, path) => {
          await page.goto(`${site.url}${path}`);
          await settle(page);
          for (const what of await page.evaluate(uneven))
            if (what === "rows of two parts: some") rowsSeen++;
            else if (what !== "rows of two parts: none")
              found.push(`${path}: ${what}`);
        },
        () => newPage(390, locale),
      );
      expect(found.sort()).toEqual([]);
      expect(rowsSeen).toBeGreaterThan(3);
    },
    ALL_SCREENS_MS,
  );

  test.each(LANGUAGES)(
    "in %s a laptop's window shows every row of an agent's menu, and a lower one says there are more",
    async (locale) => {
      const page = await newPage(1440, locale);
      await page.goto(`${site.url}${AGENT}`);
      await settle(page);
      const list = page.locator("[data-slot=app-nav-list]");
      const links = list.locator("[data-slot=app-nav-item]");
      expect(await links.count()).toBe(rows(AGENT_MENU).length);
      const hidden = () =>
        list.evaluate((part) => part.scrollHeight - part.clientHeight);
      expect(await hidden()).toBe(0);

      // The list's own edge, left of the rows: only the ground is drawn there.
      const foot = async () => {
        const box = await list.boundingBox();
        if (!box) throw new Error("no menu");
        const clip = { x: box.x + 1, width: 4, height: 2 };
        const at = (y: number) =>
          page.screenshot({ clip: { ...clip, y: Math.floor(y) } });
        const [end, ground] = [
          await at(box.y + box.height - 3),
          await at(box.y + box.height / 2),
        ];
        return end.equals(ground) ? "plain" : "shaded";
      };
      expect(await foot()).toBe("plain");
      await page.setViewportSize({ width: 1440, height: 700 });
      expect(await hidden()).toBeGreaterThan(0);
      expect(await foot()).toBe("shaded");
      await list.evaluate((part) => part.scrollTo(0, part.scrollHeight));
      expect(await foot()).toBe("plain");
      await page.context().close();
    },
    30_000,
  );
});

/** What the head says and offers, as read and as pressed. */
function headSays(): string {
  const head = document.querySelector('main [data-slot="page-header"]');
  const presses = [...(head?.querySelectorAll("button, a") ?? [])]
    .filter((part) => part.getBoundingClientRect().width > 2)
    .map((part) => part.getAttribute("aria-label") ?? part.textContent);
  return [
    document.querySelector("h1")?.textContent,
    (head as HTMLElement | null)?.innerText,
    ...presses,
  ]
    .join(" | ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every ordered pair of screens once, in one walk. */
function walkOf(screens: readonly string[]): string[] {
  const left = new Map(
    screens.map((from) => [from, screens.filter((to) => to !== from)]),
  );
  const stack = [screens[0] as string];
  const path: string[] = [];
  while (stack.length > 0) {
    const next = left.get(stack.at(-1) as string)?.pop();
    if (next) stack.push(next);
    else path.push(stack.pop() as string);
  }
  return path.reverse();
}

describe("from screen to screen without a reload", () => {
  test.each([1440, 390])(
    "at %d px the head says only what the screen on show says",
    async (width) => {
      const agents = [
        ...AGENT_PAGES,
        OTHER_AGENT,
        ...["slack", "github"].map((tab) => `${OTHER_AGENT}?tab=${tab}`),
      ];
      const rest = [
        ...EVERY.filter((path) => !path.startsWith(AGENT)),
        AGENT,
        `${AGENT}?tab=slack`,
      ];
      const alone = new Map<string, string>();
      await spread(
        [...new Set([...agents, ...rest])],
        4,
        async (page, path) => {
          await page.goto(`${site.url}${path}`);
          await settle(page);
          alone.set(path, await page.evaluate(headSays));
        },
        () => newPage(width),
      );
      const left: string[] = [];
      const walk = async (path: readonly string[]) => {
        const page = await newPage(width);
        await page.goto(`${site.url}${path[0]}`);
        await settle(page);
        // A reload would take this away.
        await page.evaluate(() => {
          document.documentElement.dataset.sameLoad = "";
        });
        for (const [at, to] of path.entries()) {
          if (at === 0) continue;
          const row = page.locator(`nav a[href="${to}"]`).first();
          if (width >= 768 && (await row.count()) > 0) await row.click();
          else
            await page.evaluate((next) => {
              history.pushState({}, "", next);
              dispatchEvent(new PopStateEvent("popstate", { state: {} }));
            }, to);
          const says = alone.get(to) as string;
          const same = await page
            .waitForFunction(
              `(${headSays})() === ${JSON.stringify(says)}`,
              null,
              {
                timeout: 3000,
                polling: 30,
              },
            )
            .then(
              () => true,
              () => false,
            );
          if (!same)
            left.push(
              `${path[at - 1]} → ${to}: ${await page.evaluate(headSays)} ≠ ${says}`,
            );
          // One fault repeats on every way; a few say enough.
          if (left.length > 10) break;
        }
        expect(
          await page.evaluate(
            () => document.documentElement.dataset.sameLoad === "",
          ),
        ).toBe(true);
        await page.context().close();
      };
      const parts = (path: readonly string[], count: number) =>
        Array.from({ length: count }, (_, n) =>
          path.slice(
            Math.floor((n * (path.length - 1)) / count),
            Math.floor(((n + 1) * (path.length - 1)) / count) + 1,
          ),
        );
      await Promise.all(
        [...parts(walkOf(agents), 2), ...parts(walkOf(rest), 3)].map(walk),
      );
      expect(left).toEqual([]);
    },
    240_000,
  );
});
