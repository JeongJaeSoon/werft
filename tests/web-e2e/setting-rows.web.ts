import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  AUTHORIZATION_ACTION_VALUES,
  GOOGLE_DRIVE_MCP,
} from "@werft-ai/contracts";
import {
  CONSOLE_GROUPS,
  WORKSPACE_MENU,
} from "@werft-ai/contracts/console-menu";
import { VALUES } from "@werft-ai/contracts/setting-value";
import type { Page } from "playwright-core";
import {
  type Locale,
  type MessageKey,
  translate,
} from "../../apps/web/src/i18n/i18n.tsx";
import {
  NO_ROW,
  PLACED_SETTINGS,
} from "../../apps/web/src/menu/setting-places.ts";
import { AGENT_TABS } from "../../apps/web/src/routes/agent-detail/navigation.ts";
import { connections, DRIVE, HELPDESK } from "./connections-fixture.ts";
import {
  type Console,
  DEMO_FIXTURES,
  openPage,
  startConsole,
} from "./harness.ts";
import { inParts } from "./parts.ts";

/*
 * Every setting row of the console, in a real browser: as high as the next
 * whatever it holds, each setting on the one screen it is placed on, and on a
 * phone all a PC does there behind one press of the row. The screens come from
 * the menus, so a new one is measured without being named here.
 */

const AGENT = "00000000-0000-4000-8000-000200000001";
const TEAM = "00000000-0000-4000-8000-000300000001";
const WORKSPACE = "/v1/workspaces/00000000-0000-4000-8000-000000000002";
const NOW = Date.parse(DEMO_FIXTURES.recorded_at);
const AT = "2026-12-02T00:00:00.000Z";

const SETTINGS = "/settings/workspace";
const AGENT_PAGES = AGENT_TABS.filter((tab) => tab !== "overview").map(
  (tab) => `/agents/${AGENT}?tab=${tab}`,
);
const SCREENS = inParts([
  ...new Set<string>([
    ...CONSOLE_GROUPS.flatMap((group) =>
      WORKSPACE_MENU[group].map(({ to }) => to),
    ),
    `${SETTINGS}/network-access?tab=web`,
    `${SETTINGS}/mcp-servers/${DRIVE}`,
    `${SETTINGS}/transfer`,
    `${SETTINGS}/runtime/packages`,
    "/audit-log/view",
    "/achievements/rules",
    "/account",
    `/teams/${TEAM}`,
    `${SETTINGS}/mcp-servers/${HELPDESK}`,
    `/agents/${AGENT}?tab=mcp&server=${GOOGLE_DRIVE_MCP.name}`,
    ...AGENT_PAGES,
  ]),
]);
/** Where each screen of the placement is, and its tab. */
const addressOf = ({ screen, tab }: (typeof PLACED_SETTINGS)[number]) => {
  const menu = CONSOLE_GROUPS.flatMap(
    (group): readonly { id: string; to: string }[] => WORKSPACE_MENU[group],
  );
  const to =
    { auditView: "/audit-log/view", achievementRules: "/achievements/rules" }[
      screen as string
    ] ?? menu.find(({ id }) => id === screen)?.to;
  return tab === undefined ? to : `${to}?tab=${tab}`;
};

// biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
type Answers = Record<string, { status: number; json: any }>;
const answersOf = (fixtures: typeof DEMO_FIXTURES) =>
  fixtures.responses as unknown as Answers;

/** The demo with what it has no record of, and the primary owner reading. */
function filled() {
  const fixtures = structuredClone(DEMO_FIXTURES);
  const answers = answersOf(fixtures);
  const me = answers["/v1/auth/me"]?.json;
  me.permissions = [...AUTHORIZATION_ACTION_VALUES];
  me.user.primary_owner = true;
  const console = "https://console.example.test";
  const more = {
    ...connections(AGENT),
    [`${WORKSPACE}/memory-ceiling`]: { access_ceiling: "read_write" },
    [`${WORKSPACE}/achievement-judge`]: {
      achievement_judge: me.workspace.settings.achievement_judge,
      connections: ["anthropic"],
    },
    "/v1/achievement-rules": { items: [] },
    "/v1/slack-settings": {
      events_public_url: null,
      computed_events_base: console,
      events_url_template: `${console}/v1/slack/events/{agent_id}`,
    },
    [`${WORKSPACE}/slack/config-token`]: {
      configured: true,
      last4: null,
      updated_at: AT,
      updated_by: null,
      urls: {
        redirect_url: `${console}/v1/slack/apps/oauth/callback`,
        events_url_template: `${console}/v1/slack/events/{agent_id}`,
      },
      state: "active",
      expires_at: null,
      issuer: { team_id: "T0DEMO", user_id: "U0DEMO" },
    },
    [`${WORKSPACE}/slack/apps`]: { items: [] },
    [`${WORKSPACE}/slack/system-app`]: {
      state: "not_installed",
      install: null,
      recipients: { active: 6, reachable: 0 },
      last_notice: null,
      reaches_you: false,
      config_token: "active",
    },
  };
  for (const [path, json] of Object.entries(more))
    answers[path] = { status: 200, json };
  // A budget too small for a call, stopped by what calls hold.
  const budget = answers[`/v1/agents/${AGENT}/budget-limit`]?.json;
  budget.limit.cost_usd = 1;
  budget.turn_call_usd = 12.34;
  Object.assign(budget.usage.cost_usd, {
    spent: 0.4,
    billed: 0.4,
    reserved: 0.6,
    agent_stopped: true,
    stopped: true,
  });
  return fixtures;
}

/** The same as a member who manages the agent sees it. */
function asMember() {
  const fixtures = filled();
  const me = answersOf(fixtures)["/v1/auth/me"]?.json;
  me.principal.role = "member";
  me.user.primary_owner = false;
  me.permissions = ["api_key.manage_own", "account.link", "agent.create"];
  return fixtures;
}

const LONG = {
  name: "고객사별 계약서 검토와 회신 초안 작성, 그리고 주간 요약까지 함께 맡는 아주 긴 이름의 에이전트",
  word: "unbroken-name-that-no-line-can-fold-".repeat(3),
};

/** What a person typed as long as it may be, and every saved value unusable. */
function atItsLongest() {
  const fixtures = filled();
  const answers = answersOf(fixtures);
  const me = answers["/v1/auth/me"]?.json;
  me.workspace.name = LONG.name;
  const agent = answers[`/v1/agents/${AGENT}`]?.json.agent;
  agent.name = LONG.word;
  agent.description = `${LONG.name} ${LONG.word}`;
  Object.assign(answers[`${WORKSPACE}/slack/system-app`]?.json, {
    state: "connected",
    install: {
      team_id: "T0DEMO",
      team_name: LONG.name,
      installed_at: AT,
      installed_by: LONG.word,
      disconnected_at: null,
    },
  });
  const config = answers["/v1/installation-config"]?.json;
  for (const entry of Object.values(config) as { blocked?: boolean }[])
    if (entry !== null && typeof entry === "object" && "blocked" in entry)
      entry.blocked = true;
  return fixtures;
}

const sites: Record<"owner" | "member" | "longest", Console | undefined> = {
  owner: undefined,
  member: undefined,
  longest: undefined,
};
type Who = keyof typeof sites;
beforeAll(async () => {
  const now = () => NOW;
  sites.owner = await startConsole({ fixtures: filled(), now });
  sites.member = await startConsole({ fixtures: asMember(), now });
  sites.longest = await startConsole({ fixtures: atItsLongest(), now });
});
afterAll(async () => {
  for (const site of Object.values(sites)) await site?.close();
});

const BROWSER_LOCALE: Record<Locale, string> = {
  ko: "ko-KR",
  en: "en-US",
  ja: "ja-JP",
};

async function newPage(who: Who, locale: Locale, width: number) {
  const page = await openPage(sites[who] as Console, {
    width,
    height: width < 768 ? 844 : 900,
    locale: BROWSER_LOCALE[locale],
    trace: false,
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(NOW));
  return page;
}

/** At an address, with all that folds open and nothing moving any more. */
async function go(page: Page, who: Who, path: string) {
  // Another part of the page on show would not be read again.
  if (path.includes("#")) await page.goto("about:blank");
  await page.goto(`${sites[who]?.url}${path}`);
  await page.locator("main").waitFor();
  await settled(page);
  await page.evaluate(() => {
    for (const head of document.querySelectorAll<HTMLElement>(
      "main [data-slot=fold-head]",
    ))
      if (
        head.getAttribute("aria-expanded") === "false" ||
        head.parentElement?.matches("details:not([open])")
      )
        head.click();
  });
  await settled(page);
}

const settled = (page: Page) =>
  page.evaluate(async () => {
    const drawn = () =>
      [...document.querySelectorAll("main *, [role=dialog]")]
        .map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return `${x} ${y} ${width} ${height}`;
        })
        .join();
    const started = performance.now();
    let last = "";
    for (let same = 0; same < 4 && performance.now() - started < 5_000; ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const now = drawn();
      const busy = document.querySelector('main [aria-busy="true"]');
      same = now === last && !busy ? same + 1 : 0;
      last = now;
    }
  });

/** Runs `work` on each item, a few pages at a time. */
async function spread<T>(
  items: readonly T[],
  open: () => Promise<Page>,
  work: (page: Page, item: T) => Promise<void>,
) {
  const left = [...items];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      const page = await open();
      for (let item = left.shift(); item !== undefined; item = left.shift())
        await work(page, item);
      await page.context().close();
    }),
  );
}

/** What is wrong with the rows drawn now, and how many were looked at. */
const look = (page: Page) =>
  page.evaluate(() => {
    const phone = innerWidth < 768;
    const wrong: string[] = [];
    const round = (value: number) => Math.round(value * 10) / 10;
    const shown = (part: Element | null): part is Element =>
      part !== null && part.checkVisibility();
    const said = (part: Element) =>
      (part as HTMLElement).innerText.replace(/\s+/g, " ").slice(0, 50);
    if (document.documentElement.scrollWidth > innerWidth)
      wrong.push("wider than the window");
    const rows = [
      ...document.querySelectorAll("main [data-slot=setting-row]"),
    ].filter(shown);
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      const bad = (what: string) => wrong.push(`${what}: ${said(row)}`);
      if (round(box.height) !== (phone ? 56 : 64))
        bad(`${round(box.height)} high`);
      // Its ground reaches past the page's edges, and so does the empty side of
      // its arrow's box. Nothing else in it does, but what an ellipsis ends.
      const clipped = (part: Element) => {
        for (
          let one = part.parentElement;
          one && one !== row;
          one = one.parentElement
        )
          if (getComputedStyle(one).overflowX !== "visible") return true;
        return false;
      };
      const spills = () =>
        [
          ...row.querySelectorAll(
            "*:not([data-slot=setting-row-press], svg, svg *)",
          ),
        ].some((part) => {
          const { right, width } = part.getBoundingClientRect();
          return (
            right > box.right + 0.5 &&
            width > 1 &&
            shown(part) &&
            !clipped(part)
          );
        });
      if (spills()) bad("wider than its list");
      const value = row.querySelector("[data-slot=setting-row-value]");
      const end = row.querySelector("[data-slot=setting-row-end]") ?? value;
      const title = row.querySelector("label, .font-medium");
      if (!title) {
        bad("no name");
        continue;
      }
      // On a PC the title's box is whole where its holder cuts it.
      const name = phone ? title : (title.parentElement as Element);
      if (
        shown(end) &&
        end.getBoundingClientRect().width > 0 &&
        name.getBoundingClientRect().right >
          end.getBoundingClientRect().left + 0.5
      )
        bad("the name runs into the value");
      const cut = (part: Element) =>
        part.scrollWidth > part.clientWidth + 1 ||
        part.scrollHeight > part.clientHeight + 1;
      // A PC names it over one line, and [Details] has the whole of it.
      if (
        cut(name) &&
        !row.querySelector("[data-slot=setting-row-below] button")
      )
        bad("the name is cut");
      const words = phone ? value?.lastElementChild : value;
      if (!phone && words && cut(words)) bad("the value is cut");
      // A phone keeps it on the name's line, and has the whole in the window.
      if (phone && words) {
        const all = document.createRange();
        all.selectNodeContents(words);
        const middles = [...all.getClientRects()]
          .filter(({ width }) => width > 0)
          .map(({ top, bottom }) => (top + bottom) / 2);
        if (Math.max(...middles) - Math.min(...middles) > 10)
          bad("the value is on two lines");
      }
      // A PC says why it cannot be changed before anything else of the line.
      if (
        !phone &&
        row.querySelector("[data-slot=setting-row-lock]") &&
        !row
          .querySelector("[data-slot=setting-row-below] > span")
          ?.firstElementChild?.matches("[data-slot=setting-row-reason]")
      )
        bad("locked, and its line does not start with why");
      // That is a sentence of its own, a link at its end too.
      const why = row.querySelector<HTMLElement>(
        "[data-slot=setting-row-reason]",
      );
      if (
        why?.nextElementSibling &&
        !/[.。]$/.test((why.textContent ?? "").trim())
      )
        bad("why it is locked runs into what it does");
      // What warns of the value is whole, however long the name is.
      const state = row.querySelector("[data-slot=setting-row-warning]");
      if (
        phone &&
        state &&
        (cut(state) ||
          state.getBoundingClientRect().right >
            (words as Element).getBoundingClientRect().right + 0.5)
      )
        bad("the warning is cut");
      if (
        phone &&
        words &&
        cut(words) &&
        !row.querySelector("[data-slot=setting-row-press]")
      )
        bad("the value is cut, and nothing opens");
      // A name that fits two lines beside the whole value leaves it whole.
      if (
        phone &&
        value instanceof HTMLElement &&
        words &&
        !state &&
        cut(words)
      ) {
        value.style.flexShrink = "0";
        const fits = !cut(name) && name.clientWidth >= 80 && !spills();
        value.style.flexShrink = "";
        if (fits) bad("the value is cut where the name could break");
      }
    }
    // What a press came to has a line under the row, and no room before that.
    for (const line of document.querySelectorAll<HTMLElement>(
      "main [data-slot=setting-row-result]",
    ))
      if (line.innerText.trim() === "" && line.offsetHeight > 1)
        wrong.push(`an empty line ${line.offsetHeight} high`);
    // The app's own row: a list's row of two lines among the settings.
    const app = document
      .querySelector('main img[src="/werft-face-180.png"]')
      ?.closest("li");
    if (app && shown(app) && app.offsetHeight !== (phone ? 72 : 64))
      wrong.push(`the app's row ${app.offsetHeight} high`);
    const heads = [
      ...document.querySelectorAll<HTMLElement>("main [data-slot=fold-head]"),
    ].filter(shown);
    for (const head of heads) {
      const high = round(head.getBoundingClientRect().height);
      const two = head.dataset.lines !== undefined;
      if (high !== (phone ? (two ? 72 : 56) : 64))
        wrong.push(`a fold's head ${high} high: ${said(head)}`);
    }
    return { rows: rows.length, heads: heads.length, wrong };
  });

const WIDTHS = [360, 390, 820, 1024, 1280, 1440, 2560];

for (const [who, locales] of [
  ["owner", ["ko", "en", "ja"]],
  ["member", ["ko", "en", "ja"]],
  ["longest", ["ko", "en", "ja"]],
] as const)
  for (const locale of locales)
    test(`every setting row is as high as the next: ${who}, ${locale}`, async () => {
      const wrong: string[] = [];
      const seen = new Map<number, number>();
      let heads = 0;
      await spread(
        SCREENS,
        () => newPage(who, locale, 1440),
        async (page, path) => {
          await page.setViewportSize({ width: 1440, height: 900 });
          await go(page, who, path);
          for (const width of WIDTHS) {
            await page.setViewportSize({
              width,
              height: width < 768 ? 844 : 900,
            });
            await settled(page);
            const at = await look(page);
            seen.set(width, (seen.get(width) ?? 0) + at.rows);
            heads += at.heads;
            wrong.push(
              ...at.wrong
                // What a person typed this long stands on two lines, whole in
                // the row's window.
                .filter(
                  (what) =>
                    who !== "longest" ||
                    !(
                      what.startsWith("the value is cut:") ||
                      (what.startsWith("the name is cut") &&
                        what.includes("unbroken-name"))
                    ),
                )
                .map((what) => `${path} ${width}: ${what}`),
            );
          }
        },
      );
      expect(wrong).toEqual([]);
      // Not green because nothing was drawn.
      const least = who === "member" ? 12 : 80;
      for (const width of WIDTHS)
        expect(seen.get(width) ?? 0).toBeGreaterThan(least);
      if (who !== "member") expect(heads).toBeGreaterThan(WIDTHS.length * 3);
    }, 180_000);

// What a press costs or takes away is read before it, without [Details].
const SAYS_THE_COST: readonly (readonly [string, MessageKey])[] = [
  [`/agents/${AGENT}?tab=routines`, "agent.routines.digest.title"],
  [`/agents/${AGENT}?tab=slack`, "slack.proactive"],
  [`/agents/${AGENT}?tab=budget`, "agentBudget.spent"],
  [`/agents/${AGENT}?tab=budget`, "agentBudget.amount"],
  [`${SETTINGS}/limits`, "setting.warm_seats.name"],
  [`${SETTINGS}/limits`, "setting.session_cleanup_after_days.name"],
  ...PLACED_SETTINGS.filter(
    ({ id }) => id === "storage_limit_bytes" || id === "audit_export_enabled",
  ).map(
    (one) =>
      [
        addressOf(one) as string,
        `setting.${one.id}.name` as MessageKey,
      ] as const,
  ),
];
for (const locale of ["ko", "en", "ja"] as const)
  test(`a PC shows the whole line of a row that warns: ${locale}`, async () => {
    const cut: string[] = [];
    await spread(
      SAYS_THE_COST,
      () => newPage("owner", locale, 1440),
      async (page, [path, key]) => {
        const title = translate(locale, key);
        for (const width of [1440, 2560]) {
          await page.setViewportSize({ width, height: 900 });
          await go(page, "owner", path);
          const room = await page.evaluate((name) => {
            const line = [
              ...document.querySelectorAll("main [data-slot=setting-row]"),
            ]
              .find(
                (row) =>
                  row.querySelector("label, .font-medium")?.textContent ===
                  name,
              )
              ?.querySelector("[data-slot=setting-row-below] > span");
            return line && line.textContent !== ""
              ? line.clientWidth - line.scrollWidth
              : null;
          }, title);
          if (room === null) cut.push(`${title} ${width}: no line`);
          else if (room < 0) cut.push(`${title} ${width}: ${-room}px cut`);
        }
      },
    );
    expect(cut).toEqual([]);
  }, 60_000);

test("each setting has its row on the screen it is placed on, and on no other", async () => {
  const ids = PLACED_SETTINGS.map(({ id }) => id);
  const found = new Map<string, string[]>();
  const names = new Map<string, string>();
  await spread(
    SCREENS,
    () => newPage("owner", "ko", 1440),
    async (page, path) => {
      await go(page, "owner", path);
      const there = await page.evaluate(
        (all) =>
          all.flatMap((id) => {
            const row = document.querySelector<HTMLElement>(
              `main [id="${id}"]`,
            );
            // Saved as one, a group's fields each have a row, and its name or
            // its screen's word for it stands over them.
            const words = (row?.closest("section") ?? row)?.innerText ?? "";
            return row?.checkVisibility() ? [[id, words] as const] : [];
          }),
        ids as string[],
      );
      for (const [id, text] of there) {
        found.set(id, [...(found.get(id) ?? []), path.split("#")[0] as string]);
        names.set(id, text);
      }
    },
  );
  const rows = PLACED_SETTINGS.filter(({ id }) => !NO_ROW[id]);
  const wrong = rows.flatMap((one) => {
    const at = found.get(one.id) ?? [];
    const called = [
      translate("ko", `setting.${one.id}.name` as MessageKey),
      ...(VALUES[one.id].kind === "group"
        ? [translate("ko", one.section.title)]
        : []),
    ];
    return at.length === 1 &&
      at[0] === addressOf(one) &&
      called.some((name) => names.get(one.id)?.includes(name))
      ? []
      : [`${one.id}: ${at.join(", ") || "nowhere"}: ${names.get(one.id)}`];
  });
  expect(wrong).toEqual([]);
}, 60_000);

// The card cuts off what is drawn outside a row, so a row search leads to, and
// one a phone presses, draws its focus ring inside itself.
test("the focus ring of a setting row is drawn inside it", async () => {
  const path = "/settings/workspace/limits#cost";
  const page = await newPage("owner", "ko", 1440);
  const ring = (selector: string) =>
    page.evaluate((found) => {
      const row = document.querySelector<HTMLElement>(found);
      row?.focus({ focusVisible: true } as FocusOptions);
      if (row === null || document.activeElement !== row) return "no focus";
      const { outlineOffset, outlineStyle, outlineWidth } =
        getComputedStyle(row);
      return `${outlineWidth} ${outlineStyle} ${outlineOffset}`;
    }, selector);
  await go(page, "owner", path);
  const inside = "2px solid -2px";
  expect(await ring("main [data-slot=setting-row][tabindex]")).toBe(inside);
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
  expect(await ring("main [data-slot=setting-row-press]")).toBe(inside);
}, 60_000);

/** A row's words and what can be pressed in it, as a PC shows them. */
const onPc = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("main [data-slot=setting-row]")]
      .filter((row) => row.checkVisibility())
      .map((row) => {
        const end = row.querySelector("[data-slot=setting-row-end]");
        const name = (part: Element) =>
          (
            part.getAttribute("aria-label") ?? (part as HTMLElement).innerText
          ).trim();
        const select = end?.querySelector("select");
        const toggle = end?.querySelector<HTMLButtonElement>("[role=switch]");
        const line = row.querySelector(
          "[data-slot=setting-row-facts]",
        ) as HTMLElement | null;
        return {
          title: (row.querySelector("label, .font-medium") as HTMLElement)
            .innerText,
          line: line?.innerText.trim() ?? "",
          locked: row.querySelector("[data-slot=setting-row-lock]") !== null,
          options: select
            ? [...select.options].map((option) => option.text)
            : toggle
              ? toggle.disabled
                ? []
                : ["켬", "끔"]
              : [
                  ...(end?.querySelectorAll(
                    "[data-slot=segmented-control-item]",
                  ) ?? []),
                ].map(name),
          presses: [
            ...(end?.querySelectorAll(
              "button:not([role=switch], [data-slot=segmented-control-item]), a",
            ) ?? []),
          ].map(name),
        };
      }),
  );

test("a value a phone cuts is whole in the window its row opens", async () => {
  const wrong: string[] = [];
  let cut = 0;
  await spread(
    SCREENS,
    () => newPage("longest", "ko", 390),
    async (page, path) => {
      await page.setViewportSize({ width: 360, height: 844 });
      await go(page, "longest", path);
      const rows = page.locator("main [data-slot=setting-row]:visible");
      for (let index = 0; index < (await rows.count()); index++) {
        const row = rows.nth(index);
        const value = await row.evaluate((one) => {
          const words = one.querySelector(
            "[data-slot=setting-row-value]",
          )?.lastElementChild;
          return words && words.scrollWidth > words.clientWidth
            ? (words.textContent ?? "")
            : "";
        });
        if (value === "") continue;
        const press = row.locator("[data-slot=setting-row-press]");
        // A link's own screen has it.
        if ((await press.evaluate((one) => one.tagName)) === "A") continue;
        cut++;
        await press.press("Enter");
        const window = page.locator("[role=dialog], [role=alertdialog]").last();
        await window.waitFor({ timeout: 2_000 }).catch(() => {});
        const there =
          (await window.count()) === 0
            ? ""
            : await window.evaluate((one) =>
                [
                  one.textContent,
                  ...[...one.querySelectorAll("input, textarea")].map(
                    (field) => (field as HTMLInputElement).value,
                  ),
                ].join(" "),
              );
        if (!there.includes(value)) wrong.push(`${path}: ${value}`);
        await go(page, "longest", path);
      }
    },
  );
  expect(wrong).toEqual([]);
  expect(cut).toBeGreaterThan(3);
}, 180_000);

test("on a phone one press of a row reaches all a PC does there", async () => {
  const wrong: string[] = [];
  let pressed = 0;
  await spread(
    SCREENS,
    () => newPage("owner", "ko", 1440),
    async (page, path) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await go(page, "owner", path);
      const wide = await onPc(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await settled(page);
      // A phone may have one row for a choice a PC lays out, and has a name's
      // badge beside it.
      const names = (await onPc(page)).map(({ title }) => title);
      for (const [nth, pc] of wide.entries()) {
        const where = `${path}: ${pc.title}`;
        const before = wide
          .slice(0, nth)
          .filter((one) => one.title === pc.title);
        const index = names.flatMap((title, at) =>
          title.startsWith(pc.title) ? [at] : [],
        )[before.length];
        if (index === undefined) {
          wrong.push(`${where}: no row`);
          continue;
        }
        const row = page
          .locator("main [data-slot=setting-row]:visible")
          .nth(index);
        const press = row.locator("[data-slot=setting-row-press]");
        const value = await row.evaluate((one) => {
          const words = one.querySelector<HTMLElement>(
            "[data-slot=setting-row-value] > :last-child",
          );
          return words
            ? {
                text: words.innerText.trim(),
                cut: words.scrollWidth > words.clientWidth,
              }
            : { text: "", cut: false };
        });
        // A PC's line that only says the value stands whole on the row itself.
        const line = !value.cut && value.text === pc.line ? "" : pc.line;
        const does =
          pc.options.length + pc.presses.length > 0 ||
          line !== "" ||
          pc.locked ||
          // Its window has the whole of a value with no room here.
          value.cut;
        if ((await press.count()) !== (does ? 1 : 0)) {
          wrong.push(`${where}: ${await press.count()} ways in`);
          continue;
        }
        if (!does) continue;
        // One thing to a reader and a keyboard: its name and what it is now.
        const name = await press.evaluate((button) =>
          (button.getAttribute("aria-labelledby") ?? "")
            .split(" ")
            .map((id) => document.getElementById(id)?.textContent ?? "")
            .join(" "),
        );
        if (!name.startsWith(pc.title)) wrong.push(`${where}: named ${name}`);
        const from = page.url();
        await press.press("Enter");
        pressed++;
        const window = page.locator(
          "[role=dialog]:not([data-covered]), [role=alertdialog]:not([data-covered])",
        );
        await window
          .first()
          .waitFor({ timeout: 2_000 })
          .catch(() => {});
        if ((await window.count()) === 0) {
          // A link leads to its own screen; a long text is written on the page.
          const writing = await page.evaluate(
            () => document.activeElement?.matches("main textarea") ?? false,
          );
          if (page.url() === from && !writing)
            wrong.push(`${where}: nothing opened`);
          await go(page, "owner", path);
          continue;
        }
        const text = (await window.last().innerText()).replace(/\s+/g, " ");
        const buttons = await window
          .last()
          .locator("button, a")
          .evaluateAll((all) =>
            all.map((one) =>
              (
                one.getAttribute("aria-label") ?? (one as HTMLElement).innerText
              ).trim(),
            ),
          );
        const missing = pc.locked
          ? []
          : pc.options.filter(
              (option) => !buttons.some((one) => one.startsWith(option)),
            );
        // The one button's own window is as good as the button.
        const own =
          pc.presses.length === 1 && !buttons.includes(pc.presses[0] as string);
        if (!pc.locked && !own)
          missing.push(...pc.presses.filter((one) => !buttons.includes(one)));
        if (missing.length > 0)
          wrong.push(`${where}: without ${missing.join(", ")}`);
        // What the PC's line says is read there, unless the button's own
        // window opened instead.
        const unread = line
          .split(" · ")
          .filter((part) => !text.includes(part.replace(/\s+/g, " ").trim()));
        if (!own && unread.length > 0)
          wrong.push(`${where}: its line is not there: ${unread.join(" · ")}`);
        await page.keyboard.press("Escape");
        await window.first().waitFor({ state: "detached", timeout: 2_000 });
        await page
          .waitForFunction(
            (button) => document.activeElement === button,
            await press.elementHandle(),
            { timeout: 1_000 },
          )
          .catch(() => wrong.push(`${where}: the focus is lost`));
      }
    },
  );
  expect(wrong).toEqual([]);
  expect(pressed).toBeGreaterThan(80);
}, 180_000);
