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
const ASSISTANT = "/agents/assistant";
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
const ROLES = "/settings/workspace/permissions";
// A table or two panes are these pages' whole work.
const WHOLE_FRAME = [
  "/audit-log",
  "/members",
  "/teams",
  "/package-security",
  ROLES,
];
// Everything about the workspace, an agent, a team or the person that is set.
const SETTINGS = [
  ...WORKSPACE.filter((path) => !WHOLE_FRAME.includes(path)),
  ...UNDER.filter((path) => /^\/(settings|account)/.test(path)),
  ASSISTANT,
  TEAM,
  ...AGENT_PAGES.filter(
    (path) => !/^[^?]*$|=(conversations|memory)$/.test(path),
  ),
];
// What stands over the first section here is still to go to the title's lines.
const STARTS_LOWER = ["/settings/workspace/login", ASSISTANT];
const TALK = `/dm/${AGENT.slice("/agents/".length)}`;
const SESSION = "/sessions/3bb67940-0000-4000-8000-000000000000";
const EVERY = [
  ...new Set<string>([
    ...[...WORK_MENU, ...ADMIN_MENU, ACCOUNT_ROW].map(({ to }) => to),
    ...WORKSPACE,
    ...UNDER,
    ...AGENT_PAGES,
    TEAM,
  ]),
];

/** The demo with the workspace's Slack connected: its record has no such answers. */
function withSlackConnected() {
  const slack = "/v1/workspaces/00000000-0000-4000-8000-000000000002/slack";
  const at = "2026-12-15T00:12:00.000Z";
  const console = "https://console.example.test";
  const issuer = { team_id: "T0DEMO", user_id: "U0DEMO" };
  const secret = {
    configured: true,
    last4: null,
    updated_at: at,
    updated_by: null,
  };
  const app = (key: string, index: number, name: string, slug: string) => ({
    slack_app: {
      id: `00000000-0000-4000-8000-00190000000${index}`,
      kind: "agent",
      agent_id: `00000000-0000-4000-8000-00020000000${index}`,
      state: "created",
      app_id: `A0${key}`,
      client_id: `2000.${index}`,
      redirect_url: `${console}/callback`,
      created_by_token_user: issuer.user_id,
      created_at: at,
      updated_at: at,
      secrets: {
        slack_signing_secret: secret,
        slack_client_secret: secret,
        slack_bot_token: secret,
      },
    },
    agent: {
      id: `00000000-0000-4000-8000-00020000000${index}`,
      name,
      slug,
      installed: true,
    },
  });
  const answers = {
    [`${slack}/config-token`]: {
      ...secret,
      urls: {
        redirect_url: `${console}/v1/slack/apps/oauth/callback`,
        events_url_template: `${console}/v1/slack/events/{agent_id}`,
      },
      state: "active",
      expires_at: null,
      issuer,
    },
    [`${slack}/apps`]: {
      items: [
        app("REVIEW", 1, "리뷰 도우미", "review-helper"),
        app("DEPLOY", 2, "배포 지기", "deploy-keeper"),
      ],
    },
    [`${slack}/system-app`]: {
      state: "connected",
      install: {
        team_id: issuer.team_id,
        team_name: "hanbit",
        installed_at: at,
        installed_by: "정서윤",
        disconnected_at: null,
      },
      recipients: { active: 6, reachable: 5 },
      last_notice: { at, status: "sent" },
      reaches_you: true,
      config_token: "active",
    },
    "/v1/slack-settings": {
      events_public_url: null,
      computed_events_base: console,
      events_url_template: `${console}/v1/slack/events/{agent_id}`,
    },
  };
  const responses = { ...DEMO_FIXTURES.responses };
  for (const [path, json] of Object.entries(answers))
    responses[path] = { status: 200, json };
  return { ...DEMO_FIXTURES, responses };
}

let site: Console;
beforeAll(async () => {
  site = await startConsole({ fixtures: withSlackConnected(), now: () => NOW });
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

  // The title: a picture before it only where the page is an agent's own or a
  // service's, and one height and one left edge everywhere.
  const service = /[/=](slack|github)$/.test(location.href);
  const face = /^\/agents\/[\w-]{36}$/.test(
    location.pathname + location.search,
  );
  const icons = all('[data-slot="page-icon"]', document);
  const pictures = all(
    '[data-slot="page-title"] :is(svg, img), [data-slot="phone-header"] > :not(:has(a, button)) :is(svg, img)',
    document,
  );
  if (!service && !face && icons.length + pictures.length > 0)
    bad.push("a picture before the title");
  if ((service || face) && icons.length !== 1)
    bad.push(`${icons.length} pictures before the title`);
  const icon = icons[0];
  const mark = (part: Element | null | undefined) =>
    part?.innerHTML.replace(/id="[^"]*"|url\([^)]*\)/g, "");
  if (service && !phone) {
    const row = all(
      "nav [data-slot=app-nav-item][aria-current=page] svg",
      document,
    )[0];
    if (mark(row) !== mark(icon?.querySelector("svg")))
      bad.push("not the service's logo");
  }
  const head = main.querySelector<HTMLElement>('[data-slot="page-header"]');
  const title = main.querySelector("h1");
  const tabs = all(
    '[data-slot="link-tabs"] > [data-variant="line"], [data-slot="tabs-list"][data-variant="line"]',
  )[0];
  if (!head || !title) bad.push("no head");
  else if (!phone) {
    if (Math.abs(box(icon ?? title).left - box(head).left) > 1)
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
            // A phone's tabs stand over the frame, not in it, and what a
            // finger presses of a field reaches past the line it is drawn on.
            !part.querySelector("[data-slot=page-frame-body]") &&
            !part.matches(".werft-line-field") &&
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

/**
 * What of a settings page is not on its one column's edges, in words. From
 * 1280px a contents list stands to the left of the column, which is then
 * `beside` wide.
 */
function offColumn([alone, beside]: readonly [number, number]): string[] {
  const bad: string[] = [];
  const at = (part: Element) => part.getBoundingClientRect();
  const head = document.querySelector("main [data-slot=page-header]");
  const body = document.querySelector("main [data-slot=page-body]");
  if (!head || !body) return ["no page"];
  let column = alone;
  let { left } = at(body);
  const list = body.querySelector("[data-slot=side-nav]");
  if (list && innerWidth >= 1280) {
    column = beside;
    const text = document.createRange();
    text.selectNodeContents(
      list.querySelector("[data-slot=side-nav-link]") as Element,
    );
    const from = text.getBoundingClientRect().left;
    const title = at(
      head.querySelector("[data-slot=page-icon], h1") as Element,
    );
    if (Math.abs(from - title.left) > 1)
      bad.push(`its contents list's words at ${from}`);
    left = at(list).right + 32;
    const words = list.nextElementSibling as Element;
    if (Math.abs(at(words).left - left) > 1)
      bad.push(`its words at ${at(words).left}`);
    if (at(list).top > at(words).top + 1) bad.push("its list under its words");
  }
  // On a phone the header line says the title and the head is not drawn.
  const wide = left === at(body).left ? column : column + 232;
  for (const part of [head, body])
    if (at(part).width > 2 && Math.abs(at(part).width - wide) > 1)
      bad.push(`${(part as HTMLElement).dataset.slot} of ${at(part).width}`);
  const buttons = head.querySelectorAll(
    "[data-slot=page-actions] :is(a, button)",
  );
  const last = buttons[buttons.length - 1];
  if (last && innerWidth >= 768 && Math.abs(at(last).right - left - column) > 1)
    bad.push(`the head's button ends at ${at(last).right}`);
  const cards = [...body.querySelectorAll("section, .shadow-card")].filter(
    (part) =>
      at(part).width > 2 &&
      !part.parentElement?.closest("section .shadow-card, .grid"),
  );
  // The rows of a page's own list reach past its edges on both sides:
  // by 4px on a phone, by 12px on a wider screen.
  for (const card of cards)
    if (
      ![0, 4, 12].some(
        (past) =>
          Math.abs(left - at(card).left - past) <= 1 &&
          Math.abs(at(card).width - column - 2 * past) <= 1,
      )
    )
      bad.push(
        `${card.tagName} of ${at(card).width}: ${(card as HTMLElement).innerText.slice(0, 20).replace(/\s+/g, " ")}`,
      );
  // Under tabs it stands by the tabs.
  if (
    column > 700 &&
    !body.querySelector("[data-slot=link-tabs], [data-slot=tabs-list]")
  ) {
    const first = [
      ...body.querySelectorAll("h2, h3, .shadow-card, table"),
    ].find((part) => at(part).height > 2);
    if (first) {
      const top = Math.round(at(first).top);
      const named = first.matches("h2, h3");
      if (named ? top !== 116 : top < 112 || top > 124)
        bad.push(`${named ? "a name" : "a card"} at ${top}`);
    }
  }
  return bad;
}

/**
 * What of a page is not in the sizes of type, or whose gaps and room at the
 * sides are no multiple of 4px, in words.
 */
function offScale(): string[] {
  const bad = new Set<string>();
  const phone = innerWidth < 768;
  const said = (part: Element) =>
    (part.textContent ?? "").trim().slice(0, 20).replace(/\s+/g, " ");
  const shown = (part: Element) =>
    part.checkVisibility({ visibilityProperty: true }) &&
    part.getBoundingClientRect().width > 1;
  const main = document.querySelector("main") as HTMLElement;
  const words = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  for (let node = words.nextNode(); node; node = words.nextNode()) {
    const part = node.parentElement;
    if (!node.textContent?.trim() || !part || !shown(part)) continue;
    // Letters in a face, and a count on an icon's corner.
    if (
      part.closest(
        "[data-slot^=avatar], [data-slot=service-mark], [data-slot=item-count]",
      )
    )
      continue;
    const size = Number.parseFloat(getComputedStyle(part).fontSize);
    if (!(phone ? [14, 16, 24, 32] : [12, 14, 16, 24, 32]).includes(size))
      bad.add(`${size}px words: ${said(part)}`);
  }
  for (const part of main.querySelectorAll("*")) {
    // The groove its choices sit in, a count on a corner, and the bars of a
    // chart, which share its width by the number of days.
    if (
      !shown(part) ||
      part.closest(
        "[data-slot=segmented-control], [data-slot=item-count], [data-slot=bar-chart]",
      )
    )
      continue;
    const style = getComputedStyle(part);
    const room = (side: string) => {
      const [inner, line] = [`padding-${side}`, `border-${side}-width`].map(
        (name) => Number.parseFloat(style.getPropertyValue(name)) || 0,
      ) as [number, number];
      // A line round it takes its own 1px of the room.
      return [inner, inner + line].some((px) => px % 4 === 0) ? null : inner;
    };
    for (const side of ["left", "right"]) {
      const px = room(side);
      if (px !== null) bad.add(`a gap of ${px}px ${side}: ${said(part)}`);
    }
    if (!/flex|grid/.test(style.display)) continue;
    if ([...part.children].filter(shown).length < 2) continue;
    for (const gap of [style.rowGap, style.columnGap])
      if ((Number.parseFloat(gap) || 0) % 4 !== 0)
        bad.add(`a gap of ${gap}: ${said(part)}`);
  }
  return [...bad];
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
    [1440, 896, 896],
    [1280, 896, 749],
    [390, 358, 358],
  ])(
    "at %d px every settings page is one column of %d px, %d px beside its contents list",
    async (width, alone, beside) => {
      const found: string[] = [];
      let lists = 0;
      await spread(
        SETTINGS,
        4,
        async (page, path) => {
          await page.goto(`${site.url}${path}`);
          await settle(page);
          const held = await page.locator("[data-slot=side-nav]").count();
          lists += held;
          for (const what of await page.evaluate(offColumn, [
            alone,
            beside,
          ] as const))
            if (!(STARTS_LOWER.includes(path) && what.startsWith("a name at")))
              found.push(`${path}: ${what}`);
        },
        () => newPage(width),
      );
      expect(found.sort()).toEqual([]);
      expect(lists).toBeGreaterThan(5);
    },
    ALL_SCREENS_MS,
  );

  test.each([1440, 390])(
    "at %d px every word is of one of the sizes of type and every gap is in steps of 4px",
    async (width) => {
      const found: string[] = [];
      await spread(
        [...new Set([...EVERY, ...SETTINGS, TALK, SESSION])],
        4,
        async (page, path) => {
          await page.goto(`${site.url}${path}`);
          await settle(page);
          for (const what of await page.evaluate(offScale))
            found.push(`${path}: ${what}`);
        },
        () => newPage(width),
      );
      expect(found.sort()).toEqual([]);
    },
    ALL_SCREENS_MS,
  );

  // Twelve columns fit a wide window, ten a laptop's. What stands beside
  // something starts on the same line of them on every page.
  test.each([
    [2560, 928, 696],
    [1440, 812, 580],
  ])(
    "at %d px what stands on the right starts at %d, or at %d to read what a list picked",
    async (width, side, read) => {
      const found: string[] = [];
      const stands = [
        [TALK, "[data-slot=talk-layout] > section > *", side],
        [SESSION, "[data-slot=detail-panel]", side],
        [
          `/my-sessions?session=${SESSION.slice("/sessions/".length)}`,
          "[data-slot=detail-panel]",
          side,
        ],
        [ROLES, "[data-slot=detail-panel]", side],
        ["/audit-log", "[data-slot=detail-panel]", side],
        [AGENT, '[data-slot=section]:has(a[href*="tab=permissions"])', side],
        ["/inbox", "[data-slot=detail-panel]", read],
        [`${AGENT}?tab=memory`, "[data-slot=page-body] nav", 0],
        [`${AGENT}?tab=memory`, "[data-slot=page-body] nav + *", 232],
        // In a card, whose own room is 16px.
        ["/operations/model-calls", "main aside", 16],
        ["/operations/model-calls", "main aside + *", 16 + 232],
      ] as const;
      await spread(
        stands,
        4,
        async (page, [path, part, line]) => {
          await page.goto(`${site.url}${path}`);
          await settle(page);
          const at = await page
            .locator(`main :is(${part})`)
            .first()
            .evaluate((element) => {
              const frame = document.querySelector(
                "main [data-slot=page-frame-body]",
              ) as Element;
              return (
                element.getBoundingClientRect().left -
                frame.getBoundingClientRect().left
              );
            });
          if (Math.abs(at - line) > 1)
            found.push(`${path}: ${part} at ${at}, not ${line}`);
        },
        () => auditedPage(width),
      );
      expect(found.sort()).toEqual([]);
    },
    ALL_SCREENS_MS,
  );

  // A picked role stands beside its list where both fit, and else over it.
  test.each([
    [1440, true],
    [1280, false],
    [390, false],
  ])(
    "at %d px every tab of the roles screen fills the frame, a role beside its list: %p",
    async (width, column) => {
      const page = await newPage(width);
      await page.goto(`${site.url}${ROLES}`);
      await settle(page);
      await page.getByRole("tab", { name: "역할", exact: true }).click();
      await page.getByRole("button", { name: "새 역할", exact: true }).click();
      const name = page.getByRole("textbox", { name: "이름", exact: true });
      await name.waitFor();
      expect(await page.getByRole("dialog").count()).toBe(column ? 0 : 1);
      expect(
        await page.locator("[data-slot=detail-panel]").first().isVisible(),
      ).toBe(column);
      if (!column) await page.keyboard.press("Escape");
      for (const tab of ["역할", "멤버", "팀"]) {
        await page.getByRole("tab", { name: tab, exact: true }).click();
        await settle(page);
        const off = await page.evaluate(() => {
          const frame = document.querySelector("[data-slot=page-frame-body]");
          const full = frame?.getBoundingClientRect();
          return [
            // A phone's line on top has the head's words.
            ...(innerWidth < 768 ? [] : ["[data-slot=page-header]"]),
            "[role=tablist]",
            '[role=tabpanel][data-state="active"]',
            'section[aria-label="저장하지 않은 변경이 있습니다."]',
          ].filter((part) => {
            const box = document
              .querySelector(`main ${part}`)
              ?.getBoundingClientRect();
            // A phone's tabs scroll under both edges of the screen.
            const over =
              part === "[role=tablist]" && innerWidth < 768 && full
                ? full.left
                : 0;
            return !(
              box &&
              full &&
              Math.abs(box.left + over - full.left) < 1 &&
              Math.abs(box.right - over - full.right) < 1
            );
          });
        });
        off.push(...(await page.evaluate(offScale)));
        // The line after the last shows through padding under it.
        off.push(
          ...(await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("main *")]
              .filter((part) => {
                const style = getComputedStyle(part);
                return (
                  style.webkitLineClamp !== "none" &&
                  Number.parseFloat(style.paddingBottom) > 0
                );
              })
              .map((part) => `a cut line shows: ${part.textContent}`),
          )),
        );
        expect([tab, off]).toEqual([tab, []]);
      }
      await page.context().close();
    },
  );

  // No page of the demo has both, so the button is put there.
  test.each([
    [1440, 896],
    [1280, 749],
  ])(
    "at %d px a button on the head of a page with a contents list ends where its cards do",
    async (width, beside) => {
      const page = await newPage(width);
      await page.goto(`${site.url}/settings/workspace/integrations/github`);
      await settle(page);
      await page.evaluate(() =>
        document
          .querySelector("[data-slot=page-actions] > span")
          ?.append(document.createElement("button")),
      );
      expect(
        await page.locator("[data-slot=page-actions] button").count(),
      ).toBe(1);
      expect(await page.evaluate(offColumn, [896, beside] as const)).toEqual(
        [],
      );
      await page.context().close();
    },
  );

  // Its parts are saved one by one, so a save stands in each and none above.
  test.each([1440, 820, 390])(
    "the assistant's settings, with a save by each part, at %d px",
    async (width) => {
      const page = await newPage(width);
      await page.goto(`${site.url}${ASSISTANT}`);
      await settle(page);
      const found = await page.evaluate(broken, width);
      expect(found.filter((what) => !what.includes("blue button"))).toEqual([]);
      expect(
        await page.locator('[data-slot="page-header"] button').count(),
      ).toBe(0);
      expect(
        await page
          .locator("form", { hasText: "월 예산 (USD)" })
          .getByRole("button", { name: "저장", exact: true })
          .count(),
      ).toBe(1);
      await page.context().close();
    },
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

const AGENT_ID = AGENT.slice("/agents/".length);
/** An owner's changes of one day, and their looks over two, newest first. */
const FOLDED = ["20T06:51", "20T06:20", "18T23:55", "17T10:05"].map(
  (time, at) => ({
    kind: at < 2 ? "receipt" : "decision",
    id: `00000000-0000-4000-8000-00130000000${at}`,
    at: `2026-11-${time}:00.000Z`,
    request_id: null,
    actor: {
      principal_kind: "user",
      principal_id: AGENT_ID,
      user_id: AGENT_ID,
      agent_id: null,
    },
    action: at < 2 ? "set_workspace_permissions" : "agent.read",
    target: { kind: "workspace", id: AGENT_ID, name: "한빛랩" },
    outcome: at < 2 ? "succeeded" : "allow",
    reason_code: null,
    surface: null,
    mcp: null,
  }),
);

/** A page whose audit log has those; the demo has recorded none. */
async function auditedPage(width: number, locale?: string) {
  const page = await newPage(width, locale);
  await page.route("**/v1/audit/events?*", (route) =>
    route.fulfill({
      json: {
        items: FOLDED,
        next_cursor: null,
        retention_start: "2026-08-22T00:00:00.000Z",
      },
    }),
  );
  return page;
}

/** The folded lines' times a reader can't see whole, and how many lines. */
function cutTimes(): string[] {
  const lines = [
    ...document.querySelectorAll<HTMLElement>("main tr [aria-expanded]"),
  ];
  const cut = lines.flatMap((button) => {
    const cell = button.closest("td") as HTMLElement;
    // A phone says it in the line under the name.
    const time = [...cell.querySelectorAll<HTMLElement>("time")].find(
      (part) => part.offsetWidth > 0,
    );
    if (!time?.textContent?.includes("–")) return ["no time"];
    const range = new Range();
    range.selectNodeContents(time);
    const drawn = range.getBoundingClientRect();
    const arrow = button.querySelector("svg") as SVGElement;
    const end = Math.max(drawn.right, arrow.getBoundingClientRect().right);
    const days = time.textContent.includes(" – ") ? 2 : 1;
    return time.scrollWidth > time.clientWidth ||
      end > cell.getBoundingClientRect().right
      ? [`cut: ${time.textContent}`]
      : drawn.height > days * 24
        ? [`over ${days} lines: ${time.textContent}`]
        : [];
  });
  return [...cut, `${lines.length} folded`];
}

/** The permission codes a line ends inside a word of. */
function brokenCodes(): string[] {
  const codes = [
    ...document.querySelectorAll<HTMLElement>("main tbody .font-mono"),
  ].filter((code) => code.offsetWidth > 0);
  const broken = codes.filter((code) =>
    [...code.childNodes].some((part) => {
      const range = new Range();
      range.selectNodeContents(part);
      const words = part.textContent?.includes(" ") ? [] : [part];
      return (
        words.length > 0 &&
        new Set([...range.getClientRects()].map(({ top }) => top)).size > 1
      );
    }),
  );
  return [
    ...broken.map((code) => code.textContent ?? ""),
    codes.length > 20 ? "many" : `${codes.length} codes`,
  ];
}

describe("in every language", () => {
  test.each(LANGUAGES)(
    "in %s a folded line shows its first and last time whole, and a permission's code breaks between its words",
    async (locale) => {
      for (const width of [1440, 390]) {
        const page = await auditedPage(width, locale);
        await page.goto(`${site.url}/audit-log`);
        await settle(page);
        expect(await page.evaluate(cutTimes)).toEqual(["2 folded"]);
        if (width === 1440) {
          await page.goto(`${site.url}${ROLES}`);
          await settle(page);
          await page
            .getByRole("button", {
              name: /^(권한 전체 보기|See all permissions|すべての権限を見る)$/,
            })
            .click();
          expect(await page.evaluate(brokenCodes)).toEqual(["many"]);
        }
        await page.context().close();
      }
    },
    30_000,
  );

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

/** Where the section with this id stands under the folded list's line. */
function standing(id: string): string {
  const line = document.querySelector('[data-slot="side-nav"]') as HTMLElement;
  const title = document
    .getElementById(id)
    ?.querySelector("h2, h3") as HTMLElement;
  for (const [name, part] of Object.entries({ line, title })) {
    const { left, top, height } = part.getBoundingClientRect();
    const seen = document.elementFromPoint(left + 20, top + height / 2);
    if (!part.contains(seen)) return `its ${name} is out of sight`;
  }
  const page = document.scrollingElement as Element;
  const under =
    title.getBoundingClientRect().top - line.getBoundingClientRect().bottom;
  // The last ones stop where the page ends.
  const atEnd =
    page.scrollTop + page.clientHeight >= page.scrollHeight - 1 ||
    page.scrollTop === 0;
  return under <= 24 || atEnd ? "under the line" : `${under}px under the line`;
}

describe("the folded contents list of a phone", () => {
  test.each(["/account", "/settings/workspace/integrations/github"])(
    "of %s puts the picked section's title right under its line",
    async (path) => {
      const page = await newPage(390);
      await page.goto(`${site.url}${path}`);
      await settle(page);
      const line = page.locator("[data-slot=side-nav] > button");
      const links = page.locator("[role=dialog] [data-slot=side-nav-link]");
      await line.click();
      const ids = await links.evaluateAll((all) =>
        all.map((link) => link.getAttribute("href")?.slice(1) ?? ""),
      );
      await page.keyboard.press("Escape");
      const landed: string[] = [];
      // Down the page and up again.
      const picks = [...ids.slice(1), ...ids.slice(0, -1).reverse()];
      for (const id of picks) {
        await line.click();
        await page.locator(`[role=dialog] a[href="#${id}"]`).click();
        await links.first().waitFor({ state: "detached" });
        // The window's step leaves the history a moment later.
        await page.waitForTimeout(300);
        landed.push(`${id}: ${await page.evaluate(standing, id)}`);
      }
      expect(landed).toEqual(picks.map((id) => `${id}: under the line`));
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

/** Opens each window with a field that files go with. */
const WRITES: Record<string, (page: Page, width: number) => Promise<void>> = {
  "new conversation": async (page) => {
    await page.goto(`${site.url}/my-sessions`);
    await settle(page);
    await page.getByRole("button", { name: "새 대화", exact: true }).click();
  },
  "new session with an agent": async (page, width) => {
    await page.goto(`${site.url}${AGENT}`);
    await settle(page);
    if (width >= 768)
      return page.locator("[data-slot=new-session] button").click();
    await page.getByRole("button", { name: "더 보기", exact: true }).click();
    await page.getByRole("menuitem", { name: "이 에이전트로 새 세션" }).click();
  },
};

describe.each(Object.keys(WRITES))("the text of a %s", (name) => {
  test.each([1440, 390])(
    "starts at its field's left padding, clear of the button for files, at %d px",
    async (width) => {
      const page = await newPage(width);
      await page.route("**/v1/files", (route) =>
        route.fulfill({
          status: 201,
          json: { id: "file-1", name: "매출.csv", bytes: 12 },
        }),
      );
      await WRITES[name]?.(page, width);
      const field = page.locator("[role=dialog] [data-slot=attach-box]");
      const text = field.locator("textarea");
      await text.waitFor();
      const placed = () =>
        field.evaluate((box) => {
          const words = box.querySelector("textarea") as HTMLElement;
          const button = box.querySelector(":scope > button") as HTMLElement;
          const [out, inner, plus] = [box, words, button].map((part) =>
            part.getBoundingClientRect(),
          ) as [DOMRect, DOMRect, DOMRect];
          const style = getComputedStyle(words);
          return {
            start: inner.left + Number.parseFloat(style.paddingLeft) - out.left,
            clear: plus.top >= inner.bottom && plus.bottom <= out.bottom,
            scrolls: words.scrollHeight > words.clientHeight,
          };
        });
      // 12px as in every other field, and its 1px line.
      expect(await placed()).toEqual({
        start: 13,
        clear: true,
        scrolls: false,
      });
      await field.locator("input[type=file]").setInputFiles({
        name: "매출.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("a,b"),
      });
      await field.locator("[data-slot=file-card]").waitFor();
      await text.fill("긴 글입니다. ".repeat(400));
      expect(await placed()).toEqual({ start: 13, clear: true, scrolls: true });

      // The keyboard goes from the button to the text. A phone's window gives
      // no field the focus until it is pressed.
      await text.click();
      await field.locator(":scope > button").focus();
      await page.keyboard.press("Tab");
      expect(
        await text.evaluate((part) => part === document.activeElement),
      ).toBe(true);
      await page.context().close();
    },
    30_000,
  );
});
