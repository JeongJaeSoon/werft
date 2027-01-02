import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright-core";
import {
  type Console,
  DEMO_FIXTURES,
  openPage,
  startConsole,
} from "./harness.ts";

/*
 * What only a drawn page can say of the shared parts: how high they stand at
 * each width, how far a finger reaches, what gives way first, how they move.
 */

const AGENT = "00000000-0000-4000-8000-000200000001";
const NOW = Date.parse(DEMO_FIXTURES.recorded_at);
const LONG_AGENT = "환불과 배송 문의를 맡는 고객지원 도우미";
const LONG_PERSON = "아주 긴 이름을 쓰는 고객지원 담당자";

const MCP_SERVER = "00000000-0000-4000-8000-001200000001";
const THREADS = [
  ["3bb67940-0000-4000-8000-000000000000", "waiting", "needs_input"],
  ["3ecd8e9d-0000-4000-8000-000000000000", "resting", "stopped"],
] as const;

/** The demo, with a talk that has threads and a server whose tools changed. */
function withThreadsAndChanges() {
  const fixtures = structuredClone(DEMO_FIXTURES);
  const answer = (path: string) => {
    const found = fixtures.responses[path];
    if (!found || !("json" in found)) throw new Error(`no answer for ${path}`);
    // biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
    return found.json as any;
  };
  const talk = answer(`/v1/agents/${AGENT}/dm/talk`);
  const [first] = talk.items;
  talk.items.push({
    ...first,
    id: "00000000-0000-4000-8000-000900000031",
    sent_at: "2026-12-16T03:10:00.000Z",
    body: "이 둘을 봐 주세요.",
    threads: THREADS.map(([id]) => ({ topic_id: id, placed_by: "agent" })),
    turns: [{ ...first.turns[0], decision: "spawn_task", answer: null }],
  });
  answer(`/v1/agents/${AGENT}/dm/threads`).items = THREADS.map(
    ([id, group, status]) => ({
      id,
      started_at: "2026-12-16T03:10:00.000Z",
      last_activity_at: "2026-12-16T03:20:00.000Z",
      first_message: { source: "web", preview: null, body_state: null },
      open: false,
      slack_thread: null,
      group,
      session: {
        id,
        title: "결제 웹훅이 실패하면 다시 보내기",
        status,
        admission_state: "active",
        pause_reason: null,
        awaiting: [],
        last_turn_cut_off: false,
        closed_unfinished: false,
      },
      from_talk: [],
    }),
  );
  const [server] = answer("/v1/workspace/mcp-servers").items;
  server.tools_unread = { added: 1, now_writes: 0, now_reads: 0, removed: 0 };
  server.tools.push({
    name: "close_ticket",
    description: null,
    read_only: false,
    permission: "block",
    off: "new",
  });
  return fixtures;
}

const MANY = 60;
/** The demo with a server of many tools: each group, each length of words. */
function withManyTools() {
  const fixtures = structuredClone(DEMO_FIXTURES);
  const toolsOf = (path: string) => {
    const found = fixtures.responses[path];
    if (!found || !("json" in found)) throw new Error(`no answer for ${path}`);
    // biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
    return (found.json as any).items[0];
  };
  const tools = Array.from({ length: MANY }, (_, at) => ({
    name:
      at % 10 === 9
        ? `update_the_assignee_and_the_due_date_of_several_tickets_at_once_${at}`
        : `tool_${at}`,
    description: [
      "문의를 읽습니다.",
      "문의를 찾아 담당자와 상태와 마지막 답변까지 한 번에 읽어서, 그 문의에 이어진 다른 문의와 함께 목록으로 돌려주는 도구입니다. ".repeat(
        3,
      ),
      null,
    ][at % 3],
    read_only: at % 2 === 0,
    permission: (["allow", "ask", "block"] as const)[at % 3],
    ...(at % 20 === 19 ? { permission: "block", off: "new" } : {}),
  }));
  toolsOf("/v1/workspace/mcp-servers").tools = tools;
  Object.assign(toolsOf(`/v1/agents/${AGENT}/mcp/workspace-servers`), {
    tool_count: MANY,
    tools: tools.map((tool) => ({
      ...tool,
      workspace_permission: tool.permission,
    })),
  });
  return fixtures;
}

let site: Console;
let manyTools: Console;
let longNames: Console;
beforeAll(async () => {
  const renamed = JSON.parse(
    JSON.stringify(DEMO_FIXTURES)
      .replaceAll("배포 지기", LONG_AGENT)
      .replaceAll("김도현", LONG_PERSON)
      .replaceAll("정서윤", "아주 긴 이름을 쓰는 첫 번째 관리자")
      .replaceAll("박하린", "아주 긴 이름을 쓰는 두 번째 관리자"),
  ) as typeof DEMO_FIXTURES;
  [site, manyTools, longNames] = await Promise.all([
    startConsole({ fixtures: withThreadsAndChanges(), now: () => NOW }),
    startConsole({ fixtures: withManyTools(), now: () => NOW }),
    startConsole({ fixtures: renamed, now: () => NOW }),
  ]);
});
afterAll(async () => {
  await Promise.all([site?.close(), manyTools?.close(), longNames?.close()]);
});

/**
 * What a screen draws once an answer comes, with no placeholder until then:
 * nothing else on the page says it is still to come.
 */
const COMES_LATE: readonly (readonly [path: RegExp, parts: string[]])[] = [
  // The threads of the last message, and what one of them asks.
  [
    /^\/dm\/[^?]*$/,
    [
      'main button[aria-label="다른 스레드로 옮기기"] >> nth=1',
      'main [data-slot="request-answers"]',
    ],
  ],
  [/^\/dm\/.*\?topic=/, ['main [data-slot="request-answers"]']],
];

async function open(
  path: string,
  width: number,
  { on = site, still = false, locale = "ko-KR" } = {},
) {
  const page = await openPage(on, { width, locale, trace: false });
  page.setDefaultTimeout(10_000);
  // How wide a time is depends on how long ago it was.
  await page.clock.setFixedTime(NOW);
  await page.emulateMedia({
    reducedMotion: still ? "reduce" : "no-preference",
  });
  // A session is drawn once it is known that it opens in no conversation.
  const placed = /^\/sessions\/[0-9a-f-]{36}$/.test(path)
    ? page.waitForResponse((answer) =>
        new URL(answer.url()).pathname.endsWith(`${path}/conversation`),
      )
    : null;
  await page.goto(`${on.url}${path}`);
  await placed;
  // On a phone a thread covers the talk, title and all.
  await page.locator("h1").first().waitFor({ state: "attached" });
  for (const [screen, parts] of COMES_LATE)
    if (screen.test(path))
      for (const part of parts) await page.locator(part).waitFor();
  // A window stands outside main.
  await page.waitForFunction(
    () => !document.querySelector('[aria-busy="true"]'),
  );
  // Until then another font's widths stand on the page.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return page;
}

const box = async (part: Locator) => {
  const at = await part.boundingBox();
  if (!at) throw new Error("not drawn");
  return at;
};

describe("one set of sizes on every screen", () => {
  /** Each shared part's height and, where it has words, the size of them. */
  const drawn = (page: Page) =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-werft-button]:not([data-variant="link"]), [data-slot="input"], [data-slot="native-select"], [data-slot="segmented-control"]:not([data-stacked]), [data-slot="switch"], [data-slot="checkbox"]',
        ),
      ]
        .filter((part) => part.checkVisibility() && part.offsetWidth > 1)
        // Allow, deny and what stands beside them have a size of their own, and
        // so have a phone's title line, a window's way back there and the foot
        // of a screen that makes something.
        .filter(
          (part) =>
            !part.closest(
              '[data-slot="request-answers"], [data-window-buttons], [data-slot="phone-header"], [data-slot="window-back"], [data-slot="making-foot"]',
            ),
        )
        .map((part) => {
          const style = getComputedStyle(part);
          // A field's own 44px holds a clear border around the line drawn.
          const clear = Number.parseFloat(style.borderTopWidth);
          const height =
            part.offsetHeight -
            (part.matches("input, select") && clear > 1 ? 2 * clear + 2 : 0);
          return [
            part.hasAttribute("data-werft-button")
              ? `button ${part.dataset.size ?? "default"}${part.dataset.size === "sm" && part.closest("tr, li, [data-slot$='-row']") ? " in a row" : ""}`
              : `${part.dataset.slot}${part.matches('select[data-size="sm"]') ? " sm" : ""}`,
            part.matches("[data-werft-button], input, select")
              ? `${height}/${Number.parseFloat(style.fontSize)}`
              : `${height}`,
          ] as const;
        }),
    );

  // An `sm` button stands as high as any other; only a row's are lower.
  test.each([
    [
      390,
      {
        "button default": ["36/14"],
        "button icon": ["36/14"],
        "button icon-sm": ["32/14"],
        "button sm": ["36/14"],
        "button sm in a row": ["32/14"],
        input: ["36/16"],
        "native-select": ["36/14"],
        "segmented-control": ["32", "36"],
        switch: ["26"],
        checkbox: ["20"],
      },
    ],
    [
      820,
      {
        "button default": ["32/14"],
        "button icon": ["32/14"],
        "button icon-sm": ["28/14"],
        "button sm": ["32/14"],
        "button sm in a row": ["28/14"],
        input: ["32/14"],
        "native-select": ["32/14"],
        "segmented-control": ["28", "32"],
        switch: ["24"],
        checkbox: ["18"],
      },
    ],
    [
      1440,
      {
        "button default": ["32/14"],
        "button icon": ["32/14"],
        "button icon-sm": ["28/14"],
        "button sm": ["32/14"],
        "button sm in a row": ["28/14"],
        input: ["32/14"],
        "native-select": ["32/14"],
        "segmented-control": ["28", "32"],
        switch: ["20"],
        checkbox: ["16"],
      },
    ],
  ])("at %i", async (width, sizes) => {
    const seen: Record<string, Set<string>> = {};
    await Promise.all(
      [
        "/settings/workspace/model-connections",
        "/agents",
        "/members",
        "/sessions",
        "/account",
        "/agents/new",
        "/audit-log",
        "/my-sessions",
        "/operations/model-calls",
        "/operations/tools?tool=Read",
        "/operations/usage",
        "/settings/workspace/integrations/github?repositories=open",
        "/settings/workspace/integrations/slack",
        "/settings/workspace/model-connections?connection=anthropic",
        "/settings/workspace/monitoring",
        `/agents/${AGENT}?tab=permissions`,
        `/agents/${AGENT}?tab=general`,
        `/agents/${AGENT}?tab=memory`,
        `/agents/${AGENT}?tab=mcp`,
        `/agents/${AGENT}?tab=mcp&server=helpdesk`,
        `/settings/workspace/mcp-servers/${MCP_SERVER}`,
        `/dm/${AGENT}`,
        `/dm/${AGENT}?topic=${THREADS[0][0]}`,
      ].map(async (path) => {
        const page = await open(path, width, { still: true });
        for (const [kind, size] of await drawn(page)) {
          seen[kind] ??= new Set();
          seen[kind].add(size);
        }
        await page.context().close();
      }),
    );
    expect(
      Object.fromEntries(
        Object.entries(seen).map(([kind, all]) => [kind, [...all].sort()]),
      ),
    ).toEqual(sizes);
  });
});

test("on a phone the two buttons under a move are one height, of two lines or of one", async () => {
  const page = await open(`/agents/${AGENT}?tab=memory`, 390);
  const nobody = {
    people_count: 0,
    people: [],
    gained_count: 0,
    gained: [],
    lost_count: 0,
    lost: [],
    notices: [],
  };
  await page.route("**/memory/files/preview", (route) =>
    route.fulfill({
      json: {
        destinations: [
          { kind: "everyone", ...nobody },
          {
            kind: "team",
            team_id: "00000000-0000-4000-8000-000300000032",
            team_name: "아주 긴 이름을 쓰는 고객지원과 환불과 배송 담당 팀",
            ...nobody,
          },
        ],
        running_sessions: 0,
      },
    }),
  );
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "여러 개 고르기" }).click();
  // A file of the agent's own channel can go to either.
  await main.getByRole("checkbox").last().click();
  await main.getByRole("button", { name: "옮기기", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const heights = () =>
    dialog
      .locator("[data-window-foot] button")
      .evaluateAll((all) =>
        all.map((button) => Math.round(button.getBoundingClientRect().height)),
      );
  await dialog.getByRole("radio").first().click();
  const [short = 0, beside] = await heights();
  expect(beside).toBe(short);
  await dialog.getByRole("radio").last().click();
  const [tall = 0, cancel] = await heights();
  expect(tall).toBeGreaterThan(short);
  expect(cancel).toBe(tall);
  await page.context().close();
});

describe("under a finger", () => {
  test.each([
    [
      "two icons in a row",
      "/operations/model-calls?call=00000000-0000-4000-8000-001700000006",
      "위의 호출",
      "아래 호출",
    ],
    [
      "two icons of a conversation's head",
      "/sessions/3bb67940-0000-4000-8000-000000000000",
      "세션 메뉴",
      "옆 칸 열기",
    ],
    [
      "a menu beside a switch",
      `/agents/${AGENT}?tab=slack`,
      "#dev 메뉴",
      "#dev에서 사용",
    ],
  ])("%s take 44px each and none of the other's", async (_, path, a, b) => {
    const page = await open(path, 820);
    for (const name of [a, b]) {
      const part = page.getByLabel(name).first();
      await part.scrollIntoViewIfNeeded();
      const missed = await part.evaluate((element) => {
        const at = element.getBoundingClientRect();
        const x = (at.left + at.right) / 2;
        const y = (at.top + at.bottom) / 2;
        return [
          [x - 21, y],
          [x + 21, y],
          [x, y - 21],
          [x, y + 21],
        ].filter(
          ([left = 0, top = 0]) =>
            !element.contains(document.elementFromPoint(left, top)),
        ).length;
      });
      expect(`${name} misses ${missed}`).toBe(`${name} misses 0`);
    }
    await page.context().close();
  });

  test.each([
    [390, 44],
    [820, 44],
    [1440, 37],
  ])("at %i a screen's tabs stand %i tall", async (width, height) => {
    const seen = await Promise.all(
      [
        `/agents/${AGENT}?tab=network`,
        "/settings/workspace/permissions?tab=roles",
        "/settings/workspace/network-access",
        `/dm/${AGENT}`,
      ].map(async (path) => {
        const page = await open(path, width);
        const heights = await page
          .locator(
            '[data-slot=link-tab]:visible, [data-variant="line"] > [role=tab]:visible',
          )
          .evaluateAll((tabs) => [
            ...new Set(tabs.map((tab) => tab.getBoundingClientRect().height)),
          ]);
        await page.context().close();
        return { path, heights };
      }),
    );
    expect(seen).toEqual(seen.map(({ path }) => ({ path, heights: [height] })));
  });

  test.each(["ko-KR", "en-US", "ja-JP"])(
    "the last of a phone's tabs stands whole in the screen when its page opens: %s",
    async (locale) => {
      for (const path of ["/operations/limits", "/sessions/hidden"]) {
        const page = await open(path, 390, { locale });
        const on = page.locator(
          "[data-slot=link-tabs] [aria-current=page], [role=tab][aria-selected=true]",
        );
        const whole = async (when: string) => {
          const at = await box(on.first());
          expect([path, when, at.x >= 0, at.x + at.width <= 390]).toEqual([
            path,
            when,
            true,
            true,
          ]);
        };
        await whole("open");
        // As a font that comes late does.
        await on.first().evaluate(async (tab) => {
          const row = tab.closest("ul, [role=tablist]") as HTMLElement;
          row.style.letterSpacing = "2px";
          for (let frame = 0; frame < 3; frame += 1)
            await new Promise(requestAnimationFrame);
        });
        await whole("widened");
        await page.context().close();
      }
    },
  );

  test.each([390, 820])(
    "at %i a press anywhere in what is drawn is its own",
    async (width) => {
      const taken = await Promise.all(
        [
          `/agents/${AGENT}?tab=permissions`,
          `/agents/${AGENT}?tab=memory`,
          "/agents/new",
          "/my-sessions",
          "/operations/tools",
          "/settings/workspace/monitoring",
          "/settings/workspace/network-access",
          "/settings/workspace/permissions?tab=roles",
          `/settings/workspace/mcp-servers/${MCP_SERVER}`,
          `/agents/${AGENT}?tab=mcp&server=helpdesk`,
          `/dm/${AGENT}`,
        ].map(async (path) => {
          const page = await open(path, width, { still: true });
          const found = await page.evaluate(() => {
            const CONTROL =
              "[data-werft-button], [role=checkbox], [role=radio], [role=switch], [data-slot=segmented-control-item]";
            return [
              ...document.querySelectorAll<HTMLElement>(`main :is(${CONTROL})`),
            ].flatMap((part) => {
              if (!part.checkVisibility() || part.offsetWidth < 3) return [];
              part.scrollIntoView({ block: "center" });
              const at = part.getBoundingClientRect();
              const x = (at.left + at.right) / 2;
              const y = (at.top + at.bottom) / 2;
              return [
                [x, at.top + 1],
                [x, at.bottom - 1],
                [at.left + 1, y],
                [at.right - 1, y],
              ].flatMap(([left = 0, top = 0]) => {
                const hit = document
                  .elementFromPoint(left, top)
                  ?.closest(`main :is(${CONTROL})`);
                return hit && hit !== part
                  ? [`${part.outerHTML.slice(0, 80)} → ${hit.id}`]
                  : [];
              });
            });
          });
          await page.context().close();
          return found.map((one) => `${path} ${one}`);
        }),
      );
      expect(taken.flat()).toEqual([]);
    },
  );

  test.each([390, 820])(
    "at %i the edge of a stacked checkbox changes that one",
    async (width) => {
      const page = await open(`/agents/${AGENT}?tab=permissions`, width);
      const boxes = page.locator("main [role=checkbox]");
      const states = () =>
        boxes.evaluateAll((all) =>
          all.map((one) => one.getAttribute("aria-checked")),
        );
      const before = await states();
      await boxes.first().scrollIntoViewIfNeeded();
      const at = await box(boxes.first());
      await page.mouse.click(at.x + at.width / 2, at.y + at.height - 1);
      expect(await states()).toEqual(
        before.map((state, index) =>
          index > 0 ? state : state === "true" ? "false" : "true",
        ),
      );
      await page.context().close();
    },
  );
});

describe("room", () => {
  test.each(["ko-KR", "en-US", "ja-JP"])(
    "a phone's title line holds its button's words whole, beside the name: %s",
    async (locale) => {
      const page = await open(`/agents/${AGENT}`, 390, { locale });
      const line = page.locator('[data-slot="phone-header"]');
      const buttons = line.locator('[data-werft-button], a[href^="/dm/"]');
      // The stop, and the way to the conversation, which has no words.
      expect(await buttons.count()).toBe(2);
      const [stop, talk] = await Promise.all([
        box(buttons.first()),
        box(buttons.last()),
      ]);
      expect(stop.y + stop.height / 2).toBe(talk.y + talk.height / 2);
      const spare = await buttons.first().evaluate((element) => {
        const words = document.createRange();
        words.selectNodeContents(element);
        return (
          element.getBoundingClientRect().width -
          words.getBoundingClientRect().width
        );
      });
      expect(spare).toBeGreaterThan(20);
      const name = line.locator('[data-slot="phone-header-title"]');
      expect(
        await name.evaluate((title) => title.scrollWidth - title.clientWidth),
      ).toBe(0);
      await page.context().close();
    },
  );

  test("a dropdown on a setting row has the shared width, however short its words", async () => {
    const page = await open(`/agents/${AGENT}?tab=routines`, 1440);
    for (const name of ["모으기 시작하는 시각", "끝나고 올리는 시각"])
      expect(
        (await box(page.getByRole("combobox", { name, exact: true }))).width,
      ).toBe(256);
    await page.context().close();
  });

  test.each([
    ["/sessions", 768, false],
    ["/sessions", 1023, false],
    ["/sessions", 390, true],
    ["/agents", 768, true],
    ["/teams", 390, true],
  ])(
    "%s at %i: rows only where the columns do not fit",
    async (path, width, rows) => {
      const page = await open(path, width);
      const table = page.locator('[data-slot="table"]').first();
      await table.locator("tbody tr").first().waitFor({ state: "attached" });
      expect(await table.evaluate((t) => t.hasAttribute("data-narrow"))).toBe(
        rows,
      );
      if (path === "/sessions" && !rows)
        expect(
          await table
            .locator("thead th")
            .evaluateAll((all) =>
              all
                .filter((head) => head.checkVisibility())
                .map((head) => head.textContent),
            ),
        ).toEqual(["제목", "에이전트", "상태", "시작", "비용", "대화 메뉴"]);
      await page.context().close();
    },
  );

  test.each(["ko-KR", "en-US"])(
    "on a phone a table is rows even where its columns would fit: %s",
    async (locale) => {
      const page = await open(`/agents/${AGENT}`, 390, { locale });
      const table = page.locator('[data-slot="table"]').first();
      await table.locator("tbody tr").first().waitFor({ state: "attached" });
      expect(await table.evaluate((t) => t.hasAttribute("data-narrow"))).toBe(
        true,
      );
      expect(await table.locator("[data-cut]").count()).toBe(0);
      await page.context().close();
    },
  );

  /** What reaches past the page, and past the place a table scrolls in. */
  const sideways = (page: Page) =>
    page.evaluate(() => {
      const wide = (element: Element) =>
        element.scrollWidth > element.clientWidth + 1;
      return [document.documentElement, ...document.querySelectorAll("*")]
        .filter(
          (element) =>
            wide(element) &&
            /auto|scroll/.test(getComputedStyle(element).overflowX) &&
            !element.matches(
              '[data-slot="table-container"], [data-slot="link-tabs"]',
            ),
        )
        .map((element) => `${element.tagName} ${element.className}`);
    });

  test("a wide table in an answer scrolls in its own place, its dates and numbers whole", async () => {
    const fixtures = withThreadsAndChanges();
    const answer = [
      "| 날짜 | 모델 | 입력 토큰 | 출력 토큰 | 캐시 읽기 | 메모 |",
      "|---|---|---:|---:|---:|---|",
      "| 2026-12-30 | sample-model | 192,400,000 | 8,120,400 | 1,204,000,000 | 환불 문의가 몰린 날입니다 |",
    ].join("\n");
    const session = "3bb67940-0000-4000-8000-000000000000";
    // biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
    const responses = fixtures.responses as any;
    const events = responses[`/v1/sessions/${session}/events`];
    events.sse = events.sse.replace(
      /("type":"assistant","text":)"[^"]*"/,
      (_: string, start: string) => start + JSON.stringify(answer),
    );
    const talk = responses[`/v1/agents/${AGENT}/dm/talk`].json.items;
    talk[0].turns[0].answer = answer;
    const on = await startConsole({ fixtures, now: () => NOW });
    try {
      for (const path of [`/dm/${AGENT}`, `/sessions/${session}`]) {
        const page = await open(path, 390, { on });
        const cells = page.locator('[data-slot="markdown"] td');
        await cells.first().waitFor();
        expect([path, await sideways(page)]).toEqual([path, []]);
        const lines = await cells.evaluateAll((all) =>
          all.map((cell) => {
            const words = document.createRange();
            words.selectNodeContents(cell);
            return new Set(
              [...words.getClientRects()].map((rect) => Math.round(rect.top)),
            ).size;
          }),
        );
        // All but the model's name and the note, which are words.
        expect([path, [0, 2, 3, 4].map((at) => lines[at])]).toEqual([
          path,
          [1, 1, 1, 1],
        ]);
        const place = page
          .locator('[data-slot="markdown"] [data-slot="table-container"]')
          .first();
        expect(
          await place.evaluate((at) => at.scrollWidth > at.clientWidth),
        ).toBe(true);
        await page.context().close();
      }
    } finally {
      await on.close();
    }
  });

  test("the longest tool name ends in … in its card, and the page stays as wide", async () => {
    const tool = `mcp__customer_support__${"list_every_ticket_with_its_".repeat(4)}notes`;
    const on = await startConsole({
      fixtures: JSON.parse(
        JSON.stringify(DEMO_FIXTURES).replaceAll("WebFetch", tool),
      ),
      now: () => NOW,
    });
    try {
      for (const width of [1440, 1280, 1024, 390]) {
        const page = await open("/operations/tools", width, { on });
        const named = page.locator(`main span[title="${tool}"]`);
        await named.first().waitFor();
        const cut = await named.evaluateAll((all) =>
          all.map(
            (name) =>
              name.scrollWidth > name.clientWidth &&
              getComputedStyle(name).textOverflow,
          ),
        );
        expect([width, cut, await sideways(page)]).toEqual([
          width,
          ["ellipsis", "ellipsis"],
          [],
        ]);
        await page.context().close();
      }
    } finally {
      await on.close();
    }
  });

  describe("a session with a title of more than two lines", () => {
    const id = "3bb67940-0000-4000-8000-000000000000";
    const title =
      "결제 웹훅이 실패하면 다시 보내고 밀린 환불 자료를 새 표로 옮기는 차례를 정한 뒤 담당 팀에 알리기 ".repeat(
        2,
      );
    let on: Console;
    beforeAll(async () => {
      const fixtures = JSON.parse(
        JSON.stringify(DEMO_FIXTURES).replaceAll(
          "결제 웹훅 재시도 고치기",
          title.trim(),
        ),
      );
      const session = `/v1/sessions/${id}`;
      fixtures.responses[session].json.carried_from = {
        session_id: "3cf2e832-0000-4000-8000-000000000000",
        title,
        readable: true,
      };
      fixtures.responses[`${session}/carried-turns`] = {
        status: 200,
        json: {
          items: [
            {
              asked: "환불 사유 칸을 더해 주세요.",
              asked_by: "정서윤",
              answered: "더했습니다. ".repeat(60),
              said_at: "2026-12-16T03:02:00.000Z",
              withheld: false,
            },
          ],
        },
      };
      on = await startConsole({ fixtures, now: () => NOW });
    });
    afterAll(() => on?.close());

    test("on a phone the line of a carried conversation still says it was carried", async () => {
      for (const [locale, words] of [
        ["ko-KR", "’에서 이어받은 대화"],
        ["en-US", "Carried over from “"],
        ["ja-JP", "」から引き継いだ会話"],
      ] as const) {
        const page = await open(`/sessions/${id}`, 390, { on, locale });
        const line = page.locator('[data-slot="session-carried"] summary');
        const said = line.getByText(words, { exact: true });
        const [all, at] = [await box(line), await box(said)];
        const name = await box(line.getByText(title.trim(), { exact: true }));
        expect([locale, all.height]).toEqual([locale, 44]);
        expect([
          locale,
          at.x >= all.x && at.x + at.width <= all.x + all.width,
          await said.evaluate((it) => it.scrollWidth <= it.clientWidth),
          name.width > 48,
        ]).toEqual([locale, true, true, true]);
        await page.context().close();
      }
    });

    test("an answer's lines end before the room a scrollbar over them takes", async () => {
      const page = await open(`/sessions/${id}`, 1440, { on });
      // Not the carried words, which are folded.
      await page.locator('[data-slot="chat-list"]:visible').first().waitFor();
      const [scroller, words] = await page.evaluate(() => {
        const lists = [
          ...document.querySelectorAll('[data-slot="chat-list"]'),
        ].filter((list) => list.checkVisibility());
        let place = lists[0]?.parentElement;
        while (place && getComputedStyle(place).overflowY !== "auto")
          place = place.parentElement;
        const right = (part?: Element | null) =>
          part?.getBoundingClientRect().right ?? 0;
        return [right(place), Math.max(...lists.map(right))];
      });
      expect(words).toBeGreaterThan(0);
      expect(scroller - words).toBeGreaterThanOrEqual(16);
      expect(await sideways(page)).toEqual([]);
      await page.context().close();
    });
  });

  test("a carried conversation is one line, and its first message is in view once opened", async () => {
    const session = "/v1/sessions/3bb67940-0000-4000-8000-000000000000";
    const source = "3cf2e832-0000-4000-8000-000000000000";
    const asked = `환불 사유 칸을 더해 주세요. ${"되돌리는 방법도 적어 주세요. ".repeat(6)}`;
    const fixtures = structuredClone(DEMO_FIXTURES);
    // biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
    const responses = fixtures.responses as any;
    responses[session].json.carried_from = {
      session_id: source,
      title: "환불 사유 칸을 더하고 지난 분기 자료를 옮기는 차례 정하기",
      readable: true,
    };
    responses[`/v1/sessions/${source}/restarts`] = {
      status: 200,
      json: { can_rearm: false, items: [] },
    };
    responses[`${session}/carried-turns`] = {
      status: 200,
      json: {
        items: [
          {
            asked,
            asked_by: "정서윤",
            answered: "칸을 비운 채로 먼저 더합니다.\n\n".repeat(12),
            said_at: "2026-12-16T03:02:00.000Z",
            withheld: false,
          },
        ],
      },
    };
    const on = await startConsole({ fixtures, now: () => NOW });
    try {
      for (const width of [390, 1440]) {
        const page = await open(session.slice(3), width, { on });
        const line = page.locator('[data-slot="session-carried"] summary');
        await line.waitFor();
        expect([width, (await box(line)).height]).toEqual([
          width,
          width < 1024 ? 44 : 32,
        ]);
        await line.click();
        const first = page.getByText(asked.trim());
        await first.waitFor();
        await page.waitForTimeout(200);
        expect([
          width,
          await first.evaluate((words) => {
            const { top, bottom } = words.getBoundingClientRect();
            const seen = (y: number) =>
              document.elementFromPoint(
                words.getBoundingClientRect().left + 4,
                y,
              ) === words;
            return seen(top + 4) && seen(bottom - 4);
          }),
        ]).toEqual([width, true]);
        await page.context().close();
      }
    } finally {
      await on.close();
    }
  });

  test("on a phone a tool's name goes on after a _, and its description opens to all that was kept", async () => {
    const tool = "mcp__customer_support__list_open_tickets_by_teams";
    const kept = `Lists tickets. Give \`team\` and \`state\`. ${"Closed ones are left out. ".repeat(5)}Pass \`with_not…`;
    const on = await startConsole({
      fixtures: JSON.parse(
        JSON.stringify(DEMO_FIXTURES)
          .replaceAll("mcp__helpdesk__get_ticket", tool)
          .replaceAll("문의 하나를 읽습니다", kept),
      ),
      now: () => NOW,
    });
    try {
      const page = await open("/operations/tools", 390, { on });
      await page.getByRole("button", { name: tool, exact: true }).click();
      const title = page.getByRole("dialog").getByRole("heading", {
        name: tool,
      });
      await title.waitFor();
      const lines = await title.evaluate((heading) => {
        const found: string[] = [];
        let top: number | undefined;
        const walk = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          for (let at = 0; at < (node.nodeValue?.length ?? 0); at += 1) {
            const letter = document.createRange();
            letter.setStart(node, at);
            letter.setEnd(node, at + 1);
            const line = Math.round(letter.getBoundingClientRect().top);
            if (line !== top) found.push("");
            top = line;
            found[found.length - 1] += letter.toString();
          }
        }
        return found;
      });
      expect(lines.join("")).toBe(tool);
      expect(lines.length).toBe(2);
      expect(lines[0]?.endsWith("_")).toBe(true);

      const words = page.locator('[data-slot="tool-detail"] > div').first();
      const whole = () =>
        words
          .locator("[id]")
          .first()
          .evaluate((at) => at.scrollHeight <= at.clientHeight + 2);
      expect(await whole()).toBe(false);
      await words.getByRole("button", { name: "더 보기" }).click();
      expect(await whole()).toBe(true);
      expect(await words.locator("[id]").first().textContent()).toBe(
        kept.replaceAll("`", ""),
      );
      expect(await words.locator("code").allTextContents()).toEqual([
        "team",
        "state",
        "with_not…",
      ]);
      await page.context().close();
    } finally {
      await on.close();
    }
  });

  test.each(["ko-KR", "en-US", "ja-JP"])(
    "on a phone a session's time is whole beside the longest names: %s",
    async (locale) => {
      const page = await open("/sessions", 390, { on: longNames, locale });
      for (const path of ["/sessions", "/my-sessions"]) {
        await page.goto(`${longNames.url}${path}`);
        // When it was, or how long it has waited.
        const waits = '[data-slot="row-wait"]:visible';
        const times = page.locator(
          `[data-slot="table-summary"] time:visible, ${waits}`,
        );
        for (const width of [390, 360]) {
          await page.setViewportSize({ width, height: 844 });
          await times.first().waitFor();
          if (path === "/sessions") await page.locator(waits).first().waitFor();
          const cut = await times.evaluateAll((all) =>
            all.flatMap((time) => {
              const words = document.createRange();
              words.selectNodeContents(time);
              const { right } = words.getBoundingClientRect();
              for (let at = time.parentElement; at; at = at.parentElement)
                if (
                  getComputedStyle(at).overflowX !== "visible" &&
                  at.getBoundingClientRect().right + 1 < right
                )
                  return [time.textContent];
              return [];
            }),
          );
          expect(await times.count()).toBeGreaterThan(5);
          expect([path, width, cut]).toEqual([path, width, []]);
        }
      }
      await page.context().close();
    },
  );

  test("the longest permission's code is all there to read, on a PC and a phone", async () => {
    const code = "agent.without_manager.assign";
    const fixtures = structuredClone(DEMO_FIXTURES);
    // biome-ignore lint/suspicious/noExplicitAny: recorded answers of any shape
    const responses = fixtures.responses as any;
    responses["/v1/workspace/permissions"] = {
      status: 200,
      json: {
        revision: 1,
        policy: {
          version: 1,
          workspace_id: "00000000-0000-4000-8000-000000000002",
          groups: [],
          roles: [],
          assignments: [],
        },
        matrix: [
          {
            action: code,
            roles: ["admin"],
            scope: "workspace",
            check: "role",
            assignable: true,
            primary_owner: false,
            outside_share: false,
            agent_admin: false,
          },
        ],
        users: [],
        teams: [],
      },
    };
    const on = await startConsole({ fixtures, now: () => NOW });
    try {
      for (const width of [1440, 1024, 390]) {
        const page = await open("/settings/workspace/permissions", width, {
          on,
        });
        if (width === 390) {
          // The menu stands in the title's line, not in one of its own over
          // the tabs.
          const head = page.getByRole("banner");
          const middle = async (part: Locator) => {
            const at = await box(part);
            return at.y + at.height / 2;
          };
          expect(
            Math.abs(
              (await middle(head)) -
                (await middle(
                  head.getByRole("button", { name: "내보내기와 가져오기" }),
                )),
            ),
          ).toBeLessThanOrEqual(2);
        }
        await page.getByRole("button", { name: "권한 전체 보기" }).click();
        const words = page.getByText(code);
        if (width === 390)
          await page.getByRole("button", { name: /^에이전트/ }).click();
        await words.waitFor();
        expect([
          width,
          await words.evaluate((at) => {
            const cell = at.closest("td") as HTMLElement;
            return (
              at.getBoundingClientRect().right <=
                cell.getBoundingClientRect().right &&
              cell.scrollWidth <= cell.clientWidth
            );
          }),
          await sideways(page),
        ]).toEqual([width, true, []]);
        await page.context().close();
      }
    } finally {
      await on.close();
    }
  });

  test.each([
    [1440, "ko-KR"],
    [1440, "en-US"],
    [1440, "ja-JP"],
    [2560, "en-US"],
  ] as const)(
    "at %i in %s a file's name cut in the memory's list is whole under the pointer, other words go on below, and a folder's count stands in the middle of its row",
    async (width, locale) => {
      const page = await open(`/agents/${AGENT}?tab=memory`, width, {
        locale,
      });
      const list = page.locator("main [data-slot=page-body] nav");
      const folders = list.locator("li button[aria-expanded]");
      await folders.first().waitFor();
      expect(
        await list.evaluate((nav) =>
          [...nav.querySelectorAll("*")]
            .filter(
              (part) =>
                part.textContent !== "" &&
                getComputedStyle(part).textOverflow === "ellipsis" &&
                part.scrollWidth > part.clientWidth &&
                part.getAttribute("title") !== part.textContent,
            )
            .map((part) => part.textContent),
        ),
      ).toEqual([]);
      const rows = await folders.evaluateAll((buttons) =>
        buttons.map((button) => {
          const words = button.querySelector(":scope > span");
          const count = button.lastElementChild;
          if (!words || !count) throw new Error("not a folder's row");
          const middle = (part: Element) => {
            const at = part.getBoundingClientRect();
            return at.top + at.height / 2;
          };
          return {
            tall: button.getBoundingClientRect().height,
            off: Math.abs(middle(words) - middle(count)),
          };
        }),
      );
      // One of them has more than a line of description.
      expect(Math.max(...rows.map((row) => row.tall))).toBeGreaterThan(44);
      expect(rows.filter((row) => row.off > 2)).toEqual([]);
      await page.context().close();
    },
  );

  test("on a phone neither the agent's name nor who asked is cut", async () => {
    const page = await open("/sessions", 390, { on: longNames });
    const line = page
      .locator('[data-slot="session-admin-row"]')
      .filter({ hasText: LONG_PERSON })
      .filter({ hasText: LONG_AGENT })
      .first()
      .locator('[data-slot="table-summary"]');
    expect(await line.innerText()).toContain(LONG_PERSON);
    expect(await line.innerText()).toContain(LONG_AGENT);
    expect(
      await line.evaluate((all) =>
        [all, ...all.querySelectorAll<HTMLElement>("*")]
          .filter(
            (part) =>
              getComputedStyle(part).display !== "inline" &&
              part.scrollWidth > part.clientWidth + 1,
          )
          .map((part) => part.textContent),
      ),
    ).toEqual([]);
    await page.context().close();
  });

  test.each(["ko-KR", "en-US", "ja-JP"])(
    "a long name gives way before the role beside it: %s",
    async (locale) => {
      const page = await open("/members", 768, { on: longNames, locale });
      for (const width of [768, 820, 1023, 1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        // The table is fitted in a frame of its own.
        await page.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            ),
        );
        const roles = await page
          .locator('main tbody [data-slot="badge"]')
          .evaluateAll((all) =>
            all.map((badge) => {
              const cell = badge.closest("td") as HTMLElement;
              const name = cell.querySelector("[data-gives]") as HTMLElement;
              return {
                past: Math.max(
                  0,
                  badge.getBoundingClientRect().right -
                    cell.getBoundingClientRect().right,
                ),
                cut: badge.scrollWidth > badge.clientWidth,
                name: name.clientWidth >= 48 && name.title.length > 10,
              };
            }),
          );
        // The primary owner, who is the reader ("(나)"), and another owner.
        expect([width, roles]).toEqual([
          width,
          [
            { past: 0, cut: false, name: true },
            { past: 0, cut: false, name: true },
          ],
        ]);
      }
      await page.context().close();
    },
  );
});

describe("a server's tools, sixty of them", () => {
  for (const [whose, path] of [
    ["the workspace", `/settings/workspace/mcp-servers/${MCP_SERVER}`],
    ["an agent", `/agents/${AGENT}?tab=mcp&server=helpdesk`],
  ] as const)
    for (const locale of ["ko-KR", "en-US", "ja-JP"])
      test(`of ${whose} stand in even rows and one column of choices: ${locale}`, async () => {
        const page = await open(path, 1440, { on: manyTools, locale });
        for (const width of [360, 390, 820, 1440, 2560]) {
          await page.setViewportSize({ width, height: 900 });
          // What is cut, and so gets a way to the rest, is found once drawn.
          await page.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(done)),
              ),
          );
          const at = await page.evaluate(() => {
            const round = (value: number) => Math.round(value * 2) / 2;
            const some = (values: number[]) => [...new Set(values.map(round))];
            const sides = (part: Element) => part.getBoundingClientRect();
            const rows = [
              ...document.querySelectorAll<HTMLElement>('[data-kind="tool"]'),
            ];
            const heads = [
              ...document.querySelectorAll<HTMLElement>(
                '[data-kind="tool-group"]',
              ),
            ];
            const choice = (part: Element) =>
              part.querySelector('[data-slot="segmented-control"]') as Element;
            // None over the tools the workspace keeps blocked.
            const choices = [...rows, ...heads]
              .map(choice)
              .filter((one) => one !== null);
            return {
              rows: rows.length,
              groups: heads.length,
              // The line of a group's name. A phone has a note of it on a
              // second.
              headLines: some(
                heads
                  .filter(
                    (head) =>
                      innerWidth >= 768 ||
                      head.querySelector("p, h3 span") === null,
                  )
                  .map((head) => sides(head).height),
              ),
              headToCard: some(
                heads.map(
                  (head) =>
                    sides(head.nextElementSibling as Element).top -
                    sides(head).bottom,
                ),
              ),
              groupToGroup: some(
                heads
                  .slice(1)
                  .map(
                    (head, before) =>
                      sides(head).top -
                      sides(
                        (heads[before] as Element)
                          .nextElementSibling as Element,
                      ).bottom,
                  ),
              ),
              offCard: some(
                heads.map(
                  (head) =>
                    sides(head.querySelector("h3") as Element).left -
                    sides(head.nextElementSibling as Element).left,
                ),
              ),
              heights: some(rows.map((row) => sides(row).height)).sort(),
              names: some(
                rows.map(
                  (row) => sides(row.querySelector("code") as Element).left,
                ),
              ).length,
              lefts: some(choices.map((one) => sides(one).left)).length,
              rights: some(choices.map((one) => sides(one).right)).length,
              over: rows.filter(
                (row) =>
                  sides(row.querySelector("code") as Element).right >
                  sides(choice(row)).left,
              ).length,
              // What is cut has the whole of it behind a press.
              lost: rows.filter(
                (row) =>
                  [...row.querySelectorAll(".truncate")].some(
                    (one) => one.scrollWidth > one.clientWidth + 1,
                  ) !==
                  (row.querySelector("button[aria-expanded]") !== null),
              ).length,
              wide: document.documentElement.scrollWidth > innerWidth,
            };
          });
          expect({ width, ...at }).toEqual({
            width,
            rows: MANY,
            groups: 3,
            headLines: [24],
            headToCard: [12],
            groupToGroup: [24],
            offCard: [0],
            heights: [width < 768 ? 72 : width < 1024 ? 68 : 64],
            names: 1,
            lefts: 1,
            rights: 1,
            over: 0,
            lost: 0,
            wide: false,
          });
        }
        await page.context().close();
      }, 60_000);
});

describe("what a row of a table opened", () => {
  const ACCESS_LOG = `/agents/${AGENT}?tab=network#con-log`;
  /** The ground of the part's cell once it has come. */
  const ground = (part: Locator) =>
    part.evaluate(async (element) => {
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      await Promise.all(element.getAnimations().map((a) => a.finished));
      return getComputedStyle(element).backgroundColor;
    });
  const ring = (part: Locator) =>
    part.evaluate((element) => [
      document.activeElement === element,
      getComputedStyle(element).outlineStyle,
    ]);

  test("it takes no ground from the mouse, and a press beside its controls focuses nothing", async () => {
    const page = await open(ACCESS_LOG, 1440);
    const opener = page.locator("main tr button[aria-expanded]").first();
    await opener.waitFor();
    if ((await opener.getAttribute("aria-expanded")) === "false")
      await opener.click();
    const row = page.locator("main tr:has(button[aria-expanded]) td").first();
    const content = page.locator("main td[colspan]:only-child").first();
    const table = page
      .locator("[data-slot=table-container]")
      .filter({ has: page.locator("td[colspan]:only-child") })
      .first();
    await page.mouse.move(0, 0);
    const plain = await ground(content);
    await row.hover();
    expect(await ground(row)).not.toBe(plain);
    await content.hover({ position: { x: 3, y: 3 } });
    expect(await ground(content)).toBe(plain);
    // The keyboard was used last: the browser may then show where focus is.
    await page.keyboard.press("Shift");
    await page.mouse.down();
    expect(await ground(content)).toBe(plain);
    expect(await ring(table)).toEqual([false, "none"]);
    await page.mouse.up();
    await page.keyboard.press("ArrowDown");
    expect(await ring(table)).toEqual([false, "none"]);
    await page.context().close();
  });

  test("the keyboard still stops at the table and shows it, after a press too", async () => {
    const page = await open(ACCESS_LOG, 1440);
    const opener = page.locator("main tr button[aria-expanded]").first();
    const table = page
      .locator("[data-slot=table-container]")
      .filter({ has: page.locator("tr button[aria-expanded]") })
      .first();
    await opener.click();
    await page
      .locator('[data-slot=table-container][tabindex="0"]')
      .filter({ has: page.locator("tr button[aria-expanded]") })
      .first()
      .waitFor();
    await opener.focus();
    // The heads hold no stop of their own, so the one before is the table.
    await page.keyboard.press("Shift+Tab");
    expect(await ring(table)).toEqual([true, "solid"]);
    await page.context().close();
  });
});

describe("motion", () => {
  const scaleOf = (part: Locator) =>
    part.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((a) => a.finished));
      return getComputedStyle(element).scale;
    });

  test("a press on a button's edge shrinks it, moves nothing else and still counts", async () => {
    const page = await open("/members", 1440);
    const button = page.getByRole("button", { name: "초대", exact: true });
    const others = () =>
      page
        .locator("main :is(h1, a[href], button, input, select)")
        .filter({ hasNotText: /^초대$/ })
        .evaluateAll((all) =>
          all.map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return [x, y, width, height].join();
          }),
        );
    // The tab's count comes last.
    await page.locator('[data-slot="item-count"]').first().waitFor();
    const before = await others();
    const at = await box(button);
    await page.mouse.move(at.x + 1, at.y + at.height / 2);
    await page.mouse.down();
    expect(await scaleOf(button)).toBe("0.96");
    expect(await others()).toEqual(before);
    await page.mouse.up();
    await page.getByRole("dialog").waitFor();
    await page.context().close();
  });

  const TITLE_BUTTON = '[data-slot="page-actions"] [data-werft-button]';
  test.each([
    [
      "on a phone's title line",
      390,
      "",
      '[data-slot="phone-header"] [data-werft-button]',
      false,
      "0.96",
    ],
    [
      "words that press like a link",
      1440,
      "?tab=memory",
      'main [data-werft-button][data-variant="link"]',
      false,
      "1",
    ],
    ["under reduced motion", 1440, "", TITLE_BUTTON, true, "none"],
  ])("%s, pressed", async (_, width, tab, selector, still, scale) => {
    const page = await open(`/agents/${AGENT}${tab}`, width, { still });
    const part = page.locator(selector).first();
    await part.scrollIntoViewIfNeeded();
    const at = await box(part);
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    expect(await scaleOf(part)).toBe(scale);
    await page.context().close();
  });

  test.each([
    [false, "0.3s", "0.15s"],
    [true, "none", "none"],
  ])("a toast comes and goes (reduced: %p)", async (still, comes, goes) => {
    const page = await open("/members/invites", 1440, { still });
    await page.route("**/v1/invites/*", (route) =>
      route.fulfill({ status: 204 }),
    );
    // The page's own clock: a toast stays for seconds.
    await page.clock.install();
    await page.getByRole("button", { name: /초대 거두기$/ }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "거두기" })
      .click();
    const toast = page.locator("[data-toast-box]");
    const motion = () =>
      toast.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.animationName === "none"
          ? "none"
          : style.animationDuration;
      });
    await toast.waitFor();
    expect(await motion()).toBe(comes);
    await page.clock.pauseAt(Date.now() + 3_600_000);
    await page.locator("[data-toast-box][data-leaving]").waitFor();
    expect(await motion()).toBe(goes);
    await page.context().close();
  });
});
