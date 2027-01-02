import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { AGENT_TABS } from "../../apps/web/src/routes/agent-detail/navigation.ts";
import { connections, DRIVE, STOPPED } from "./connections-fixture.ts";
import {
  type Console,
  DEMO_FIXTURES,
  openPage,
  startConsole,
} from "./harness.ts";
import {
  BOOKED,
  HIDDEN,
  hiddenConversations,
  UNSEEN,
} from "./hidden-fixture.ts";
import { inParts } from "./parts.ts";
import {
  offPhoneFrame,
  type PhoneFault,
  phoneFaults,
} from "./phone-measure.ts";

/*
 * The console held in a hand: every screen measured at 390 and 360 wide in
 * the three languages, and its windows opened to see where they stand.
 * This opens the windows the demo's answers can reach.
 */

const AGENT = "00000000-0000-4000-8000-000200000001";
const TEAM = "00000000-0000-4000-8000-000300000001";
const WORKSPACE = "00000000-0000-4000-8000-000000000002";
const PERSON = "00000000-0000-4000-8000-000100000003";
const EVENT = "00000000-0000-4000-8000-00a000000001";
const DOCUMENT = "00000000-0000-4000-8000-00a000000002";
const ROLE = "00000000-0000-4000-8000-00a000000003";
const ROUTINE = "00000000-0000-4000-8000-001300000001";
const APP = "A0EXAMPLE01";
const AT = "2026-12-02T00:00:00.000Z";
const PAGES_AT_ONCE = 8;
const NOW = Date.parse(DEMO_FIXTURES.recorded_at);

const answer = (json: unknown) => ({ status: 200, json });

/** What the demo has none of, so that each kind of page has one to open. */
function withOneOfEach(): typeof DEMO_FIXTURES {
  const agentAt = `/v1/agents/${AGENT}`;
  const recorded = DEMO_FIXTURES.responses[agentAt] as { json: object };
  const detail = recorded.json as {
    readonly settings_history: readonly object[];
    readonly versions: readonly { readonly card: object }[];
  };
  const [settings] = detail.settings_history;
  const [version] = detail.versions;
  const held = {
    document_id: DOCUMENT,
    path: "plan.md",
    revision: 2,
    cause: "held_apart",
    session_id: null,
    turn_id: null,
    created_at: AT,
  };
  const app = {
    slack_app_id: APP,
    agent: { id: AGENT, name: "리뷰 도우미" },
    team_name: "플랫폼 팀",
    state: "needs_approval",
    missing_features: [{ feature: "reactions", scopes: ["reactions:write"] }],
    last_started: null,
    last_approved: null,
  };
  const { items } = (
    DEMO_FIXTURES.responses[`${agentAt}/routines`] as {
      json: { items: readonly { readonly id: string }[] };
    }
  ).json;
  const ran = {
    scheduled_at: AT,
    state: "ended",
    reason: null,
    missed_count: 0,
    session_id: SESSION.slice("/sessions/".length),
    tokens_used: 48_210,
    cost_usd: "0.42",
    ended_at: AT,
    github_write_blocked_at: null,
  };
  return {
    ...DEMO_FIXTURES,
    responses: {
      ...DEMO_FIXTURES.responses,
      ...Object.fromEntries(
        Object.entries({
          ...connections(AGENT),
          ...hiddenConversations(),
        }).map(([path, json]) => [path, answer(json)]),
      ),
      [agentAt]: answer({
        ...detail,
        versions: [
          ...detail.versions,
          {
            ...version,
            id: "before",
            version_no: 8,
            card: { ...version?.card, role: "문서 리뷰", language: "ja" },
          },
        ],
        settings_history: [
          ...detail.settings_history,
          {
            ...settings,
            id: "review-v8",
            version_id: "before",
            label: "2026-11-20_10:00:00",
            created_at: "2026-11-20T01:00:00.000Z",
            activated_at: "2026-11-20T01:00:00.000Z",
            deactivated_at: AT,
          },
        ],
      }),
      [`/v1/routines/${ROUTINE}`]: answer({
        routine: items.find(({ id }) => id === ROUTINE),
        people: [],
        runs: [
          { ...ran, id: "ran" },
          { ...ran, id: "failed", state: "failed", reason: "budget_exceeded" },
        ],
        next_cursor: null,
      }),
      [`${agentAt}/memory/held`]: answer({ items: [held], next_cursor: null }),
      [`${agentAt}/memory/held/${DOCUMENT}/2`]: answer({
        ...held,
        body: "# 할 일\n- 문서 정리\n",
      }),
      [`/v1/workspaces/${WORKSPACE}/slack/app-approvals`]: answer({
        items: [app],
        total: 1,
        counts: { needs_approval: 1, unfinished: 0, approved: 0 },
        missing_features: [
          { feature: "reactions", scopes: ["reactions:write"], apps: 1 },
        ],
        next: app,
        last_approved: null,
        config_token: "active",
      }),
      "/v1/audit/events": answer({
        items: [
          {
            kind: "decision",
            id: EVENT,
            at: AT,
            request_id: null,
            actor: {
              principal_kind: "user",
              principal_id: PERSON,
              user_id: PERSON,
              agent_id: null,
            },
            action: "audit_log.read",
            target: { kind: "workspace", id: WORKSPACE },
            outcome: "allow",
            reason_code: null,
            surface: "web",
            mcp: null,
          },
        ],
        next_cursor: null,
        retention_start: "2026-08-22T00:00:00.000Z",
      }),
      "/v1/audit/actors": answer({
        items: [{ user_id: PERSON, display_name: "박하린" }],
      }),
      "/v1/workspace/permissions": answer({
        revision: 1,
        policy: {
          version: 1,
          workspace_id: WORKSPACE,
          groups: [],
          roles: [
            {
              id: ROLE,
              name: "리뷰어",
              permissions: [{ action: "agent.create", effect: "allow" }],
            },
          ],
          assignments: [],
        },
        matrix: [
          {
            action: "agent.create",
            roles: ["admin", "member"],
            scope: null,
            check: "role",
            assignable: true,
            primary_owner: false,
            outside_share: false,
            agent_admin: false,
          },
        ],
        users: [
          {
            id: PERSON,
            name: "박하린",
            email: "harin@hanbit.example",
            role: "owner",
          },
        ],
        teams: [{ id: TEAM, name: "플랫폼 팀" }],
      }),
    },
  };
}

const agentTab = (tab: string) => `/agents/${AGENT}?tab=${tab}`;
/** What is blue there adds nothing: it approves, and it connects again. */
const BLUE_ON_PURPOSE = new Set(["/agents/slack-approvals", agentTab("mcp")]);
/**
 * Lists whose rows say all of it: why an address needs care, what was asked of
 * one, and until when a deletion can be cancelled.
 */
const TALL_ROWS = new Set([
  agentTab("network"),
  agentTab("secrets#con-secret-log"),
  "/sessions/cleanups",
  "/sessions/hidden",
  `/sessions/hidden/new?conversation=${HIDDEN}`,
  `/sessions/hidden/new?conversation=${UNSEEN}`,
]);
const settings = (screen: string) => `/settings/workspace/${screen}`;
const SESSION = "/sessions/3bb67940-0000-4000-8000-000000000000";

const SCREENS = [
  "/",
  "/inbox",
  "/members",
  "/members/invites",
  "/teams",
  "/sessions",
  "/sessions/3ecd8e9d-0000-4000-8000-000000000000",
  "/sessions/3cf2e832-0000-4000-8000-000000000000",
  SESSION,
  "/my-sessions",
  `/dm/${AGENT}`,
  `/dm/${AGENT}?threads=true`,
  "/more",
  "/more/settings",
  "/account",
  "/account/api-keys/new",
  "/settings/workspace",
  "/achievements",
  "/achievements/rules",
  ...[
    "integrations/slack",
    "integrations/github",
    "api-keys",
    "model-connections",
    "mcp-servers",
    `mcp-servers/${DRIVE}`,
    `mcp-servers/${DRIVE}/sign-in`,
    "network-access",
    "secrets",
    "skills",
    "login",
    "limits",
    "monitoring",
    "conversation-runtimes",
    "runtime/packages",
    "permissions",
    "transfer",
  ].map(settings),
  "/audit-log",
  "/audit-log/view",
  "/package-security",
  "/package-security/blocked",
  "/package-security/installed",
  "/agents",
  "/agents/new",
  "/agents/ownerless",
  "/agents/slack-approvals",
  `/agents/${AGENT}/routines/${ROUTINE}`,
  "/sessions/cleanups",
  "/sessions/hidden",
  ...[
    BOOKED,
    HIDDEN,
    UNSEEN,
    `new?conversation=${HIDDEN}`,
    `new?conversation=${UNSEEN}`,
  ].map((one) => `/sessions/hidden/${one}`),
  "/operations",
  "/operations/usage",
  "/operations/model-calls",
  "/operations/tools",
  "/operations/limits",
  ...[
    ...AGENT_TABS,
    "routines#watching",
    "secrets#con-secret-log",
    "network#con-log",
    "network#con-web",
  ].map(agentTab),
];
/** And each part of one that shows a part at a time. */
const EVERY = [...new Set([...SCREENS, ...inParts(SCREENS)])];

/** Each window that shows one thing, by the address that opens it. */
const PAGES: Readonly<Record<string, string>> = {
  "an inbox request":
    "/inbox?request=3e2f5724-0000-4000-8000-000000000000%3Areq-4",
  "a team": `/teams?team=${TEAM}`,
  "an audit record": `/audit-log?event=decision:${EVENT}`,
  "a session's facts": `${SESSION}?panel=open`,
  "a conversation's sessions and memory": `/dm/${AGENT}?panel=open`,
  "a tool": "/operations/tools?tool=Read",
  "a model call":
    "/operations/model-calls?call=00000000-0000-4000-8000-001700000006",
  "a role": `${settings("permissions")}?entry=roles:${ROLE}`,
  "a turn": `${agentTab("conversations")}&turn=00000000-0000-4000-8000-001400000002`,
  "what a setting changed": `${agentTab("history")}&changes=review-v9`,
  "a held memory": `${agentTab("memory")}&held=${DOCUMENT}:2`,
  "a bot's missing features": `/agents/slack-approvals?off=${APP}`,
  "the judging model": "/achievements/rules?judge=open",
  "a model's price": `${settings("model-connections")}?price=anthropic%3Ahanbit%2Fhanbit-internal-small`,
  "a model connection": `${settings("model-connections")}?connection=anthropic`,
  "the repositories": `${settings("integrations/github")}?repositories=open`,
};

const TOP_WINDOW =
  "[role=dialog][data-phone-window]:not([data-covered]), [role=alertdialog][data-phone-window]:not([data-covered])";
const ANY_WINDOW =
  "[role=dialog]:not([data-covered], [data-slot=popover-content]), [role=alertdialog]:not([data-covered])";

let site: Console;
beforeAll(async () => {
  site = await startConsole({ fixtures: withOneOfEach(), now: () => NOW });
});
afterAll(() => site.close());

async function phonePage(locale: string, width = 390): Promise<Page> {
  const page = await openPage(site, {
    width,
    height: 844,
    locale,
    trace: false,
  });
  // Windows stand where they end up, with no time to rise in.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(NOW));
  return page;
}

async function go(page: Page, path: string) {
  // Another part of the page on show would not be read again.
  if (path.includes("#")) await page.goto("about:blank");
  await page.goto(`${site.url}${path}`);
  // Not by its role: under an open window it has none.
  await page.locator("main").waitFor();
  await page
    .waitForFunction(
      () => !document.querySelector('[aria-busy="true"]'),
      undefined,
      { timeout: 2_000 },
    )
    .catch(() => {});
  await settled(page);
}

/**
 * Until nothing on the page has moved or changed for a while: a slow machine
 * is otherwise measured with half a conversation there, or in the frame
 * between a new width and what arranges itself to it.
 */
async function settled(page: Page) {
  await page.evaluate(async () => {
    const drawn = () =>
      [...document.querySelectorAll("body *")]
        .map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return `${x} ${y} ${width} ${height}`;
        })
        .join();
    const started = performance.now();
    let last = "";
    for (let same = 0; same < 4 && performance.now() - started < 5_000; ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = drawn();
      same = now === last ? same + 1 : 0;
      last = now;
    }
  });
}

/** Every item of `items` by some page of a few, each open once. */
async function acrossPages<T>(
  items: readonly T[],
  locale: string,
  each: (page: Page, item: T) => Promise<void>,
) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: PAGES_AT_ONCE }, async () => {
      const page = await phonePage(locale);
      for (let item = queue.shift(); item; item = queue.shift())
        await each(page, item);
      await page.context().close();
    }),
  );
}

const lines = (where: string, faults: readonly PhoneFault[]) =>
  faults.map(({ rule, what }) => `${where}: ${rule} ${what}`);

/**
 * What is wrong with where the window on top stands: it fits the edges, its
 * buttons are in sight at its foot, one place closes it, and what covers the
 * screen has its title beside the way back.
 */
async function misplaced(page: Page, selector = TOP_WINDOW) {
  const at = await page
    .locator(selector)
    .last()
    .evaluate((window) => {
      const { left, right, top, bottom } = window.getBoundingClientRect();
      const feet = [
        ...window.querySelectorAll(
          "[data-slot=dialog-footer], [data-window-foot], [data-window-body] [data-window-answers]",
        ),
      ].filter((foot) => getComputedStyle(foot).display !== "none");
      const loose = [
        ...feet.filter(
          (foot) =>
            Math.abs(foot.getBoundingClientRect().bottom - innerHeight) > 0.5,
        ),
        ...[...window.querySelectorAll("[type=submit]")].filter(
          (button) =>
            button.checkVisibility() &&
            !feet.some((foot) => foot.contains(button)),
        ),
      ].map((node) => node.textContent);
      // One place closes a window: the arrow, a ×, or a button that says so.
      const ways = [...window.querySelectorAll("button")]
        .filter(
          (button) =>
            button.checkVisibility() &&
            !button.closest("[role=tablist], table, li, fieldset") &&
            (button.closest("[data-slot=window-back]") !== null ||
              button.querySelector("svg.lucide-x") !== null ||
              /^(취소|닫기|완료|キャンセル)$/.test(button.textContent.trim())),
        )
        .map(
          (button) =>
            button.getAttribute("aria-label") ?? button.textContent.trim(),
        );
      const title = document.getElementById(
        window.getAttribute("aria-labelledby") ?? "",
      );
      const beside = window.querySelector("[data-slot=window-back] button");
      return {
        loose,
        ways,
        /** The title is on the line of the way back, or this is no page. */
        titled:
          beside === null ||
          (title !== null &&
            (title.getBoundingClientRect().width <= 1 ||
              title.getBoundingClientRect().top <
                beside.getBoundingClientRect().bottom)),
        kind: window.getAttribute("data-phone-window"),
        left,
        right: innerWidth - right,
        top,
        bottom: innerHeight - bottom,
      };
    });
  const off = (["left", "right", "bottom"] as const).filter(
    (side) => Math.abs(at[side]) > 0.5,
  );
  const tooHigh = at.kind === "page" ? at.top !== 0 : at.top < 24;
  return at.kind === null ||
    off.length > 0 ||
    tooHigh ||
    at.loose.length > 0 ||
    at.ways.length !== 1 ||
    !at.titled
    ? [JSON.stringify(at)]
    : [];
}

describe("on a phone", () => {
  for (const locale of ["ko-KR", "en-US", "ja-JP"])
    test(`every screen reads and presses well at 390 and 360: ${locale}`, async () => {
      const wrong: string[] = [];
      await acrossPages(EVERY, locale, async (page, path) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await go(page, path);
        for (const width of [390, 360]) {
          if (width === 360) {
            await page.setViewportSize({ width, height: 844 });
            await settled(page);
          }
          wrong.push(
            ...(await offPhoneFrame(page))
              .filter(
                (what) =>
                  !(TALL_ROWS.has(path) && what.startsWith("rows of")) &&
                  !(BLUE_ON_PURPOSE.has(path) && what.startsWith("a blue")),
              )
              .map((what) => `${path} ${width}: ${what}`),
            ...lines(`${path} ${width}`, await phoneFaults(page)),
          );
        }
      });
      expect(wrong).toEqual([]);
    }, 300_000);

  test("a page of an agent opened from another says on top what it says opened alone", async () => {
    const page = await phonePage("ko-KR");
    const onTop = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll(
            "[data-slot=phone-header] :is(button, a, h1, span), [data-slot=phone-tabs-place] :is([role=tablist], [role=tab], a)",
          ),
        ]
          .filter((part) => part.checkVisibility())
          .map((part) => part.getAttribute("aria-label") ?? part.textContent),
      );
    const pages = AGENT_TABS.filter((tab) => tab !== "overview");
    const alone = new Map<string, unknown>();
    for (const tab of pages) {
      await go(page, agentTab(tab));
      alone.set(tab, await onTop());
    }
    await go(page, `/agents/${AGENT}`);
    const overview = await onTop();
    const wrong: string[] = [];
    for (const tab of pages) {
      await page.locator(`main nav a[href$="?tab=${tab}"]:visible`).click();
      await settled(page);
      if (!Bun.deepEquals(await onTop(), alone.get(tab)))
        wrong.push(`${tab}: ${JSON.stringify(await onTop())}`);
      await page.goBack();
      await settled(page);
      if (!Bun.deepEquals(await onTop(), overview))
        wrong.push(`back from ${tab}: ${JSON.stringify(await onTop())}`);
    }
    await page.context().close();
    expect(wrong).toEqual([]);
  }, 120_000);

  test.each(["ko-KR", "en-US", "ja-JP"])(
    "a routine's facts are each named on one line, and its runs begin where the page's words do: %s",
    async (locale) => {
      const page = await phonePage(locale, 360);
      await go(page, `/agents/${AGENT}/routines/${ROUTINE}`);
      const at = await page.locator("main").evaluate((main) => {
        const words = (part: Element) => {
          const range = document.createRange();
          range.selectNodeContents(part);
          return range;
        };
        return {
          lines: [
            ...main.querySelectorAll("[data-slot=key-value-list] dt"),
          ].map(
            (name) =>
              new Set(
                [...words(name).getClientRects()].map(({ top }) =>
                  Math.round(top),
                ),
              ).size,
          ),
          runs: [...main.querySelectorAll("tbody tr")].map((row) => {
            const time = row.querySelector("time") as Element;
            return Math.round(words(time).getBoundingClientRect().left);
          }),
        };
      });
      expect(at.lines.length).toBeGreaterThan(4);
      expect(at.lines.filter((lines) => lines !== 1)).toEqual([]);
      expect(at.runs).toEqual([16, 16]);
      await page.context().close();
    },
  );

  test("what shows one thing covers the screen, opens by its address and leaves on Back", async () => {
    const wrong: string[] = [];
    await acrossPages(
      Object.entries(PAGES),
      "ko-KR",
      async (page, [name, path]) => {
        await go(page, path.replace(/[?&][^?&]*$/, ""));
        await go(page, path);
        const top = page.locator(TOP_WINDOW);
        if ((await top.count()) !== 1) {
          wrong.push(`${name}: ${await top.count()} open`);
          return;
        }
        if ((await top.getAttribute("data-phone-window")) !== "page")
          wrong.push(`${name}: not a page`);
        for (const width of [390, 360]) {
          await page.setViewportSize({ width, height: 844 });
          wrong.push(
            ...(await misplaced(page)).map((at) => `${name} ${width}: ${at}`),
            ...lines(
              `${name} ${width}`,
              await phoneFaults(page, "[data-phone-window]"),
            ),
          );
        }
        await page.goBack();
        await page.waitForTimeout(150);
        if ((await top.count()) !== 0) wrong.push(`${name}: open after Back`);
      },
    );
    expect(wrong).toEqual([]);
  }, 120_000);

  test("Back asks each time before words that are not saved are lost, and goes once told to", async () => {
    const page = await phonePage("ko-KR");
    await go(page, agentTab("memory"));
    const list = page.url();
    await page
      .getByRole("navigation", { name: "기억 파일" })
      .locator("li li button:visible")
      .first()
      .click();
    await page.getByRole("button", { name: "고치기" }).click();
    const field = page.getByRole("textbox", { name: "고치기" });
    await field.fill("아직 저장하지 않은 글");
    const file = page.url();
    expect(file).not.toBe(list);
    const question = page.getByRole("dialog", {
      name: "고친 내용을 버릴까요?",
    });
    const back = async (answer: string) => {
      await page.goBack();
      await question.waitFor();
      // A window takes no press as it rises.
      await page.waitForTimeout(500);
      await question.getByRole("button", { name: answer }).click();
      await question.waitFor({ state: "detached" });
      await page.waitForTimeout(150);
    };
    for (const _ of ["once", "and again"]) {
      await back("취소");
      expect(page.url()).toBe(file);
      expect(await field.inputValue()).toBe("아직 저장하지 않은 글");
    }
    await back("버리기");
    expect(page.url()).toBe(list);
    expect(await field.count()).toBe(0);
    await page.context().close();
  }, 60_000);

  test("whatever waits in the inbox has its answers at the window's foot", async () => {
    const page = await phonePage("ko-KR");
    await go(page, "/inbox");
    const rows = page.locator("main [data-inbox-link]");
    const answers = page.locator(
      `:is(${TOP_WINDOW}) [data-window-body] [data-window-answers]`,
    );
    const wrong: string[] = [];
    const count = await rows.count();
    for (let index = 0; index < count; index += 1) {
      await rows.nth(index).click();
      await page.waitForTimeout(150);
      const at = await misplaced(page);
      if ((await answers.count()) !== 1) at.push("no answers");
      wrong.push(...at.map((fault) => `${page.url()}: ${fault}`));
      await page.goBack();
      await page.waitForTimeout(150);
    }
    await page.context().close();
    expect(wrong).toEqual([]);
    expect(count).toBeGreaterThanOrEqual(4);
  }, 60_000);

  test("every window a button opens rises from the bottom, edge to edge", async () => {
    const wrong: string[] = [];
    const opened = new Set<string>();
    // One of a list's rows stands for the rest.
    const buttons =
      "main button:visible:not(tbody tr:not(:first-child) *, li:nth-child(n+3) *)";
    await acrossPages(EVERY, "ko-KR", async (page, path) => {
      page.setDefaultTimeout(4_000);
      const start = async () => {
        // A screen may keep what was picked on it: a language, a filter.
        await page.evaluate(() => localStorage.clear()).catch(() => {});
        await go(page, path);
      };
      const look = async (by: string) => {
        const window = page.locator(ANY_WINDOW).last();
        if ((await window.count()) === 0) return false;
        opened.add(
          await window.evaluate(
            (node) =>
              document.getElementById(
                node.getAttribute("aria-labelledby") ?? "",
              )?.textContent ??
              node.getAttribute("aria-label") ??
              "",
          ),
        );
        const where = `${path} > ${by}`;
        wrong.push(
          ...(await misplaced(page, ANY_WINDOW)).map((at) => `${where}: ${at}`),
          ...lines(where, await phoneFaults(page, ANY_WINDOW)),
        );
        return true;
      };
      const press = async (index: number) => {
        await page
          .locator(buttons)
          .nth(index)
          .click({ timeout: 1_000 })
          .catch(() => {});
        await page.waitForTimeout(100);
      };
      await start();
      const url = page.url();
      const count = await page.locator(buttons).count();
      for (let index = 0; index < count; index += 1) {
        const by = await page
          .locator(buttons)
          .nth(index)
          .evaluate(
            (node) => node.getAttribute("aria-label") ?? node.textContent ?? "",
          )
          .catch(() => "");
        await press(index);
        let moved = await look(by);
        const items = page.locator("[role=menu] [role=menuitem]:visible");
        const choices = moved ? 0 : await items.count();
        for (let choice = 0; choice < choices; choice += 1) {
          if (choice > 0) await press(index);
          await items
            .nth(choice)
            .click({ timeout: 1_000 })
            .catch(() => {});
          await page.waitForTimeout(100);
          // Left over a button of what opened, the pointer would open its note.
          await page.mouse.move(0, 0);
          await look(`${by} > ${choice + 1}`);
          await start();
        }
        moved ||= page.url() !== url;
        if (moved) await start();
      }
    });
    expect(wrong).toEqual([]);
    // Fewer means that this no longer reaches them, not that all is well.
    expect(opened.size).toBeGreaterThanOrEqual(55);
  }, 600_000);
});

/** One server's name longer than a phone is wide. */
async function withLongName(page: Page) {
  for (const [path, json] of Object.entries(connections(AGENT)))
    await page.route(`**${path}`, (route) =>
      route.fulfill({
        json: JSON.parse(
          JSON.stringify(json).replaceAll(STOPPED, `${STOPPED}-`.repeat(9)),
        ),
      }),
    );
}

test("rows of a name over a line are one height, and what is cut says so", async () => {
  const wrong: string[] = [];
  /** Each list by the button that opens it, and the rows it has. */
  const lists = [
    ["/account#linked-accounts", null, "#linked-accounts li", 4],
    [
      "/account#linked-accounts",
      /계정 연결|Connect account|アカウントを接続/,
      null,
      4,
    ],
    [
      settings("mcp-servers"),
      /서버 등록|Register server|サーバーを登録/,
      null,
      2,
    ],
  ] as const;
  for (const [locale, width] of ["ko-KR", "en-US", "ja-JP"].flatMap((locale) =>
    [1440, 390, 360].map((width) => [locale, width] as const),
  )) {
    const page = await phonePage(locale, width);
    await withLongName(page);
    for (const [path, opener, list, count] of lists) {
      const rows = list ?? "[role=dialog] ul > li";
      // Slack too is left to connect, once its connected row was measured.
      if (list === null)
        await page.route("**/v1/linked-accounts", (route) =>
          route.fulfill({
            json: { items: [], linkable_providers: ["slack", "github"] },
          }),
        );
      await go(page, path);
      if (opener !== null)
        await page.getByRole("button", { name: opener }).first().click();
      await page.locator(rows).first().waitFor();
      const seen = await page.locator(rows).evaluateAll((items) => {
        const height = (item: Element) => item.getBoundingClientRect().height;
        // A frame's own line is one row's and not the next's.
        const odd = items
          .filter(
            (item) => Math.abs(height(item) - height(items[0] as Element)) > 1,
          )
          .map((item) => `${height(item)} "${item.textContent}"`);
        // Words that run past their box end in an ellipsis on their one line.
        const spills = items
          .flatMap((item) => [...item.querySelectorAll("button, span")])
          .filter(
            (box) =>
              box.scrollWidth > box.clientWidth + 1 &&
              box.clientWidth > 0 &&
              getComputedStyle(box).overflowX === "visible" &&
              getComputedStyle(box).display !== "inline",
          )
          .map((box) => `spills "${box.textContent}"`);
        return { count: items.length, wrong: [...odd, ...spills] };
      });
      const where = `${path} ${locale} ${width}`;
      if (seen.count !== count) wrong.push(`${where}: ${seen.count} rows`);
      wrong.push(...seen.wrong.map((what) => `${where}: ${what}`));
    }
    await page.context().close();
  }
  expect(wrong).toEqual([]);
}, 60_000);

test("opening the usage filters moves neither their button nor the periods beside it", async () => {
  for (const [locale, width] of ["ko-KR", "en-US", "ja-JP"].flatMap((locale) =>
    [390, 360].map((width) => [locale, width] as const),
  )) {
    const page = await phonePage(locale, width);
    await go(page, "/operations/usage");
    const filters = page.locator("[data-slot=usage-filters]");
    const button = filters.locator("button[aria-expanded]");
    const look = () =>
      filters.evaluate((row) => {
        const at = (element: Element) => {
          const { x, y, width } = element.getBoundingClientRect();
          return {
            x: Math.round(x),
            y: Math.round(y),
            end: Math.round(x + width),
          };
        };
        const button = row.querySelector("button[aria-expanded]") as Element;
        // The periods share the button's line; the rest opens under it.
        const line = button.parentElement as Element;
        return [
          ...line.querySelectorAll("[data-slot=segmented-control-item]"),
          button,
        ].map(at);
      });
    const before = await look();
    expect(before).toHaveLength(5);
    await button.click();
    await settled(page);
    expect(await button.getAttribute("aria-expanded")).toBe("true");
    const after = await look();
    expect({ locale, width, at: after }).toEqual({ locale, width, at: before });
    // Side by side, none over the next.
    for (const [i, item] of after.entries())
      expect(item.x).toBeGreaterThanOrEqual(after[i - 1]?.end ?? 0);
    await page.context().close();
  }
}, 60_000);

test("on a phone a server's row is two lines, and names no more than one agent", async () => {
  for (const [locale, width] of ["ko-KR", "en-US", "ja-JP"].flatMap((locale) =>
    [390, 360].map((width) => [locale, width] as const),
  )) {
    const page = await phonePage(locale, width);
    await withLongName(page);
    await go(page, settings("mcp-servers"));
    const rows = await page
      .getByRole("table", {
        name: /워크스페이스 서버|Workspace servers|ワークスペースのサーバー/,
      })
      .locator("tbody tr")
      .evaluateAll((items) =>
        items.map((item) => ({
          height: Math.round(item.getBoundingClientRect().height),
          text: item.textContent,
        })),
      );
    const heights = rows.map(({ height }) => height);
    expect({ locale, width, heights }).toEqual({
      locale,
      width,
      heights: Array(5).fill(72),
    });
    if (locale === "ko-KR") expect(rows[0]?.text).toContain("문서 지기 외 3개");
    await page.context().close();
  }
}, 60_000);

test("on a tablet and a PC windows stand where they did", async () => {
  const middle = { x: 0.5, y: 0.5 };
  const windows = [
    ["/members/invites", "초대", middle],
    [agentTab("general"), "에이전트 삭제", middle],
    // The repositories hang from the right edge, a search from above.
    [settings("integrations/github"), "저장소 관리", { right: 1, y: 0.5 }],
    ["/teams", "검색", { x: 0.5, top: 0.12 }],
  ] as const;
  const wrong: string[] = [];
  for (const width of [820, 1440]) {
    const page = await phonePage("ko-KR", width);
    for (const [path, name, stands] of windows) {
      await go(page, path);
      await page.getByRole("button", { name }).first().click();
      await page.waitForTimeout(100);
      const at = await page
        .locator(ANY_WINDOW)
        .last()
        .evaluate((window) => {
          const box = window.getBoundingClientRect();
          return {
            x: (box.left + box.right) / 2 / document.body.clientWidth,
            y: (box.top + box.bottom) / 2 / innerHeight,
            right: box.right / document.body.clientWidth,
            top: box.top / innerHeight,
          };
        });
      for (const [side, share] of Object.entries(stands))
        if (Math.abs(at[side as keyof typeof at] - share) > 0.02)
          wrong.push(`${name} ${width}: ${JSON.stringify(at)}`);
    }
    await page.context().close();
  }
  expect(wrong).toEqual([]);
}, 60_000);

test.each([390, 820, 1440])(
  "a form longer than the window keeps its buttons in view, at %i",
  async (width) => {
    const page = await phonePage("ko-KR", width);
    await page.setViewportSize({ width, height: 560 });
    await go(page, agentTab("secrets"));
    await page.getByRole("button", { name: "비밀 값 추가" }).click();
    const window = page.getByRole("dialog");
    await window.getByRole("button", { name: /^고급/ }).click();
    await window.getByLabel("넣는 위치").selectOption("header");
    const seen = () =>
      window.evaluate((form) => ({
        scrolls: form.scrollHeight > form.clientHeight,
        pressable: [
          ...form.querySelectorAll("[data-slot=dialog-footer] button"),
        ].map((button) => {
          const box = button.getBoundingClientRect();
          return button.contains(
            document.elementFromPoint(
              (box.left + box.right) / 2,
              (box.top + box.bottom) / 2,
            ),
          );
        }),
      }));
    for (const to of [0, 9_999]) {
      await window.evaluate((form, top) => form.scrollTo({ top }), to);
      expect(await seen()).toEqual({ scrolls: true, pressable: [true, true] });
    }
    await page.context().close();
  },
  30_000,
);
