import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Locator, Page, Route } from "playwright-core";
import {
  apiError,
  type Console,
  DEMO_FIXTURES,
  openPage,
  startConsole,
} from "./harness.ts";
import { BOOKED, hiddenConversations } from "./hidden-fixture.ts";
import { AGENT, PROPOSAL, ROUTINE, withProposals } from "./proposals.ts";

/*
 * A button stands where it stood, as wide as it was, from before it is
 * pressed until its answer is read: what else would be under the finger is
 * another button.
 */

const NOW = Date.parse(DEMO_FIXTURES.recorded_at);

let linked: Console;
let unlinked: Console;
beforeAll(async () => {
  const start = (is: boolean) => {
    const fixtures = withProposals(is);
    const hidden = Object.entries(hiddenConversations()).map(
      ([path, json]) => [path, { status: 200, json }] as const,
    );
    return startConsole({
      fixtures: {
        ...fixtures,
        responses: { ...fixtures.responses, ...Object.fromEntries(hidden) },
      },
      now: () => NOW,
    });
  };
  [linked, unlinked] = await Promise.all([start(true), start(false)]);
});
afterAll(async () => {
  await Promise.all([linked?.close(), unlinked?.close()]);
});

async function open(site: Console, path: string, width: number) {
  const page = await openPage(site, { width, locale: "ko-KR", trace: false });
  // Under a test's own time, which would take the browser down with it.
  page.setDefaultTimeout(10_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto(`${site.url}${path}`);
  return page;
}

/** Holds the page's next write; the returned call lets it go. */
async function holdWrite(page: Page) {
  let arrived: (route: Route) => void = () => {};
  const write = new Promise<Route>((resolve) => {
    arrived = resolve;
  });
  await page.route("**/v1/**", (route) =>
    route.request().method() === "GET" ? route.fallback() : arrived(route),
  );
  return write;
}

/**
 * Notes where every control is, in the window on top or else on the page. The
 * returned call names those that are elsewhere, or another size, by then.
 */
async function watch(page: Page) {
  const marks = await page.evaluateHandle(() => {
    const controls =
      'button, a[href], input, select, textarea, [role="switch"]';
    const top = [
      ...document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
    ].at(-1);
    return [...(top ?? document).querySelectorAll<HTMLElement>(controls)]
      .filter((element) => element.checkVisibility())
      .map((element) => ({ element, at: element.getBoundingClientRect() }));
  });
  return () =>
    marks.evaluate((all) =>
      all.flatMap(({ element, at }) => {
        if (!element.isConnected) return ["gone"];
        const now = element.getBoundingClientRect();
        const moved = (["x", "y", "width", "height"] as const).map((side) =>
          Math.round(now[side] - at[side]),
        );
        return moved.some(Boolean)
          ? [`${element.ariaLabel ?? element.textContent}: ${moved}`]
          : [];
      }),
    );
}

const note = (page: Page) => page.locator("[data-refusal-note]");
const AT_WORK = 300;

describe("a write held, then refused, moves nothing and says why beside its button", () => {
  type Scene = {
    readonly path: string;
    /** Opens what holds the button, and gives it. */
    readonly button: (page: Page) => Promise<Locator> | Locator;
    /** Of a list to choose from: the choice made, in place of a press. */
    readonly pick?: string;
    /**
     * A phone's row of settings and the choice made in its window, which
     * leaves with it: the row is the button that stays.
     */
    readonly inRow?: readonly [row: RegExp, choice: string | RegExp];
  };
  const SESSION = "/sessions/3bb67940-0000-4000-8000-000000000000";
  const fromLog = async (page: Page) => {
    await page
      .getByRole("button", { name: /paste\.example\.com.*허용/ })
      .click();
    return page.getByRole("dialog").locator("button[type=submit]");
  };
  const inPackageWindow = async (page: Page, row: RegExp, name: string) => {
    await page.getByRole("button", { name: row }).first().click();
    return page.getByRole("dialog").getByRole("button", { name });
  };
  const newRole = async (page: Page) => {
    await page.getByRole("tab", { name: "역할", exact: true }).click();
    await page.getByRole("button", { name: "새 역할" }).click();
    await page.getByLabel("이름", { exact: true }).fill("기록 담당");
    // On a phone the role is a window of its own, over the button's.
    const role = page.getByRole("dialog");
    if (await role.isVisible())
      await role.getByRole("button", { name: "닫기" }).click();
    return page.getByRole("button", { name: "변경 검토" });
  };
  const SCENES: Record<string, Scene> = {
    "a switch far down a long settings screen": {
      path: "/settings/workspace/integrations/github",
      button: (page) => page.getByRole("switch").last(),
      inRow: [/^PR 병합/, "켬"],
    },
    "a choice an agent's screen saves at once": {
      path: `/agents/${AGENT}?tab=memory`,
      button: (page) => page.getByRole("button", { name: "읽기 전용" }),
    },
    "a request allowed in the inbox's list": {
      path: "/inbox",
      button: (page) => page.getByRole("button", { name: /^허용: / }).first(),
    },
    "a request allowed on its session": {
      path: SESSION,
      button: (page) => page.getByRole("button", { name: /^허용: / }),
    },
    "a session paused": {
      path: SESSION,
      button: (page) => page.getByRole("button", { name: "일시 정지" }),
    },
    "an agent's emergency stop": {
      path: `/agents/${AGENT}`,
      button: async (page) => {
        await page.getByRole("button", { name: "긴급 정지" }).click();
        const window = page.getByRole("dialog");
        await window.getByRole("textbox").fill("환불 안내를 멈춥니다");
        return window.getByRole("button", { name: "긴급 정지" });
      },
    },
    "an agent's name": {
      path: `/agents/${AGENT}?tab=general`,
      button: async (page) => {
        // On a phone the row is pressed, named with what the name is now.
        await page.getByRole("button", { name: /^이름( 변경$| 리뷰)/ }).click();
        const window = page.getByRole("dialog");
        await window.getByRole("textbox").fill("환불 도우미");
        return window.getByRole("button", { name: "저장" });
      },
    },
    "a switch on an agent's general page": {
      path: `/agents/${AGENT}?tab=general`,
      button: (page) => page.getByRole("switch", { name: "개인 대화" }),
      inRow: [/^개인 대화/, "끔"],
    },
    "an agent's language": {
      path: `/agents/${AGENT}?tab=instructions`,
      button: (page) => page.getByRole("combobox", { name: "답변 언어" }),
      pick: "en",
      inRow: [/^답변 언어/, "English"],
    },
    "an agent's new secret": {
      path: `/agents/${AGENT}?tab=secrets`,
      button: async (page) => {
        await page.getByRole("button", { name: "비밀 값 추가" }).click();
        const window = page.getByRole("dialog");
        await window.getByLabel("이름", { exact: true }).fill("SAMPLE_NAME");
        await window.getByLabel("값", { exact: true }).fill("x".repeat(12));
        await window.getByLabel("보낼 주소").fill("api.partner.example");
        return window.getByRole("button", { name: "저장" });
      },
    },
    "a switch in a list of services": {
      path: `/agents/${AGENT}?tab=mcp`,
      button: (page) => page.getByRole("switch", { name: "helpdesk 켜기" }),
    },
    "a tool blocked for an agent": {
      path: `/agents/${AGENT}?tab=mcp&server=helpdesk`,
      button: (page) =>
        page
          .getByRole("group", { name: /^reply_ticket/ })
          .getByRole("button", { name: "차단" }),
    },
    "an agent's shell commands": {
      path: `/agents/${AGENT}?tab=runtime`,
      button: (page) =>
        page
          .getByRole("group", { name: "셸", exact: true })
          .getByRole("button", { name: "차단" }),
      // What each choice does is read with its name there.
      inRow: [/^셸 /, /^차단/],
    },
    "an address allowed from an agent's log": {
      path: `/agents/${AGENT}?tab=network#con-log`,
      button: fromLog,
    },
    "an address allowed from everyone's log": {
      path: "/settings/workspace/network-access?tab=blocked",
      button: fromLog,
    },
    "an agent's web search": {
      path: `/agents/${AGENT}?tab=network#con-web`,
      button: (page) => page.getByRole("switch", { name: /웹 검색/ }),
      inRow: [/^이 에이전트의 웹 검색/, "끔"],
    },
    "a booked deletion called off": {
      path: `/sessions/hidden/${BOOKED}`,
      button: (page) => page.getByRole("button", { name: "삭제 취소" }),
    },
    "a change of permissions to look over": {
      path: "/settings/workspace/permissions",
      button: newRole,
    },
    "a change of permissions looked over": {
      path: "/settings/workspace/permissions",
      button: async (page) => {
        await page.route("**/v1/workspace/permissions/preview", (route) => {
          const { revision, document } = route.request().postDataJSON();
          const { id } = document.roles.at(-1);
          return route.fulfill({
            json: {
              revision,
              policy: document,
              changes: [{ section: "roles", id, change: "add" }],
            },
          });
        });
        await (await newRole(page)).click();
        return page.getByRole("button", { name: "저장", exact: true });
      },
    },
    "a form in a window": {
      path: "/teams",
      button: async (page) => {
        await page.getByRole("button", { name: "팀 만들기" }).click();
        const window = page.getByRole("dialog");
        await window.getByLabel("팀 이름").fill("결제팀");
        return window.getByRole("button", { name: "팀 만들기" });
      },
    },
    "an update handed to an agent": {
      path: "/package-security",
      button: (page) =>
        inPackageWindow(page, /hanbit\/payments/, "업데이트 맡기기"),
    },
    "automatic updates turned off": {
      path: "/package-security",
      button: async (page) => {
        await (
          await inPackageWindow(page, /hanbit\/payments/, "자동 업데이트: 변경")
        ).click();
        return page
          .getByRole("dialog")
          .getByRole("button", { name: "자동 업데이트 끄기" });
      },
    },
    "a refused version allowed": {
      path: "/package-security/blocked",
      button: async (page) => {
        await (await inPackageWindow(page, /foo-utils/, "7일간 허용")).click();
        const window = page.getByRole("dialog");
        await window.getByText("7일간 허용할까요?").waitFor();
        return window.getByRole("button", { name: "7일간 허용" });
      },
    },
    "an allowance ended": {
      path: "/package-security/blocked",
      button: (page) => inPackageWindow(page, /bar-helper/, "허용 취소"),
    },
    "a malicious package dealt with": {
      path: "/package-security",
      button: async (page) => {
        await page.getByRole("button", { name: "조치 완료" }).click();
        return page
          .getByRole("dialog")
          .getByRole("button", { name: "조치 완료" });
      },
    },
  };

  for (const [name, { path, button, pick, inRow }] of Object.entries(SCENES))
    for (const width of [1440, 390])
      test(`${name} at ${width}`, async () => {
        const page = await open(linked, path, width);
        const row = width === 390 ? inRow : undefined;
        try {
          const pressed = row
            ? page.getByRole("button", { name: row[0] })
            : await button(page);
          await pressed.waitFor();
          await page.evaluate(() => document.fonts.ready);
          // What the page reads after it shows; its event streams never end.
          await page.waitForTimeout(500);
          // After a session has gone to its newest line by itself.
          await pressed.scrollIntoViewIfNeeded();
          const chosen = async () =>
            row
              ? pressed.locator("xpath=..").innerText()
              : pick === undefined
                ? ((await pressed.getAttribute("aria-checked")) ??
                  (await pressed.getAttribute("aria-pressed")))
                : pressed.inputValue();
          const before = await chosen();
          const moved = await watch(page);
          const write = holdWrite(page);
          if (row) {
            await pressed.click();
            await page
              .getByRole("dialog")
              .getByRole("button", { name: row[1], exact: true })
              .click();
          } else if (pick === undefined) await pressed.click();
          else {
            await pressed.focus();
            await pressed.selectOption(pick);
          }
          const route = await await write;
          await page.waitForTimeout(AT_WORK);
          expect(await moved()).toEqual([]);
          await apiError(route, 403, "FORBIDDEN");
          await note(page).waitFor();
          expect(await moved()).toEqual([]);
          expect(await chosen()).toBe(before);
          expect(
            await pressed.evaluate((it) => it === document.activeElement),
          ).toBe(true);
          const said = await note(page).boundingBox();
          const from = await pressed.boundingBox();
          if (!said || !from) throw new Error("nothing to see");
          const view = page.viewportSize();
          expect(said.x).toBeGreaterThanOrEqual(0);
          expect(said.y).toBeGreaterThanOrEqual(0);
          expect(said.x + said.width).toBeLessThanOrEqual(view?.width ?? 0);
          expect(said.y + said.height).toBeLessThanOrEqual(view?.height ?? 0);
          // Over the button or under it, never on it.
          expect(
            said.y + said.height <= from.y || said.y >= from.y + from.height,
          ).toBe(true);
          // A phone's window is read whole while the note stands over it.
          const window = await pressed.evaluate((it) =>
            it
              .closest('[data-slot="dialog-footer"], [data-window-foot]')
              ?.closest('[role$="dialog"]')
              ?.getBoundingClientRect()
              .toJSON(),
          );
          if (width === 390 && window?.top >= 96)
            expect(said.y + said.height).toBeLessThanOrEqual(window.top);
        } finally {
          await page.context().close();
        }
      }, 30_000);
});

describe("a choice pressed stays where it was, while it is read and after", () => {
  const CEILING = "**/v1/workspaces/*/memory-ceiling";
  const TEAM = "/teams/00000000-0000-4000-8000-000300000001";
  const PERMISSIONS = "/settings/workspace/permissions";
  // A phone chooses these in the row's window, which leaves with the choice.
  const inRow = ["the language", "memory off", "memory read only"];
  for (const [name, path, press] of [
    ["the language", "/account", /^English$/],
    ["memory off", "/settings/workspace", /^끄기$/],
    ["memory read only", "/settings/workspace", /^읽기 전용$/],
    ["the calls' period", "/operations/model-calls", /^7일$/],
    ["the calls' result", "/operations/model-calls", /^성공/],
    ["the slow calls", "/operations/model-calls", /^10초 넘게 걸림/],
    ["an area of the permissions", PERMISSIONS, /^세션/],
    ["a team's person", TEAM, /님 고르기$/],
  ] as const)
    for (const width of inRow.includes(name) ? [1440] : [1440, 390])
      test(`${name} at ${width}`, async () => {
        const page = await open(linked, path, width);
        try {
          await page.route(CEILING, (route) =>
            route.fulfill({
              json: route.request().postDataJSON() ?? {
                access_ceiling: "read_write",
              },
            }),
          );
          await page.reload();
          if (path === PERMISSIONS)
            await page.getByRole("button", { name: "권한 전체 보기" }).click();
          // A phone's rows have their boxes once several are to be picked.
          if (path === TEAM && width === 390)
            await page.getByRole("button", { name: "선택" }).click();
          // Itself, not what else has its name once it is pressed.
          const choice = await page
            .locator("main")
            .getByRole(path === TEAM ? "checkbox" : "button", { name: press })
            .first()
            .elementHandle();
          if (!choice) throw new Error("nothing to press");
          await page.waitForTimeout(500);
          await choice.scrollIntoViewIfNeeded();
          // With those it stands among: a wider one moves its neighbours.
          const places = () =>
            choice.evaluate((element) =>
              [...(element.parentElement?.children ?? [])].map((one) => {
                const { x, y, width, height } = one.getBoundingClientRect();
                return [x, y, width, height].map(Math.round);
              }),
            );
          const before = await places();
          const held: Route[] = [];
          await page.route("**/v1/**", (route) => void held.push(route));
          await choice.click();
          await page.waitForTimeout(AT_WORK);
          expect(await places()).toEqual(before);
          await page.unroute("**/v1/**");
          for (const route of held) await route.fallback();
          await page.waitForTimeout(AT_WORK);
          expect(await places()).toEqual(before);
        } finally {
          await page.context().close();
        }
      }, 30_000);
});

for (const width of [1440, 390])
  test(`[다시 설치] comes back from every refusal and failure, at ${width}`, async () => {
    const page = await open(linked, `/agents/${AGENT}?tab=slack`, width);
    try {
      const install = page.getByRole("button", { name: "다시 설치" });
      // On a phone it is in the window of the app's row, and leaves with it.
      const row = page.getByRole("button", { name: /^리뷰 도우미 앱/ });
      const press = width === 390 ? row : install;
      await press.waitFor();
      await page.waitForTimeout(500);
      // Slack may take its time over the channels: the install waits for none.
      await page.route("**/slack/channels*", () => {});
      let asked = 0;
      await page.route("**/slack/install/start", (route) => {
        asked += 1;
        if (asked % 2 === 0) return apiError(route, 403, "FORBIDDEN");
        return asked % 4 === 1
          ? apiError(route, 503, "BACKEND_UNAVAILABLE")
          : route.abort();
      });
      for (let turn = 1; turn <= 40; turn += 1) {
        const start = page.waitForRequest("**/slack/install/start");
        await press.click();
        if (press === row) await install.click();
        await start;
        if (press === install)
          await page
            .locator("button:not([aria-disabled], :disabled)")
            .filter({ hasText: /^다시 설치$/ })
            .waitFor();
        await note(page).waitFor();
        expect(asked).toBe(turn);
      }
      await page.waitForTimeout(AT_WORK);
      const said = await note(page).boundingBox();
      const from = await press.boundingBox();
      if (!said || !from) throw new Error("nothing to see");
      const gap = Math.max(
        said.y - (from.y + from.height),
        from.y - (said.y + said.height),
      );
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(from.height);
    } finally {
      await page.context().close();
    }
  }, 60_000);

describe("what is wrong with one field is said over that field, and moves nothing", () => {
  for (const width of [1440, 390])
    test(`a team's name already taken, at ${width}`, async () => {
      const page = await open(linked, "/teams", width);
      try {
        await page.getByRole("button", { name: "팀 만들기" }).click();
        const window = page.getByRole("dialog");
        const field = window.getByLabel("팀 이름");
        await field.fill("결제팀");
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        const moved = await watch(page);
        const before = await window.boundingBox();
        const write = holdWrite(page);
        const press = window.getByRole("button", { name: "팀 만들기" });
        await press.click();
        await apiError(await await write, 409, "ALREADY_EXISTS");
        await note(page).waitFor();
        expect(await moved()).toEqual([]);
        expect(await window.boundingBox()).toEqual(before);
        expect(
          await press.evaluate((it) => it === document.activeElement),
        ).toBe(true);
        const said = await note(page).boundingBox();
        const box = await field.boundingBox();
        if (!said || !box) throw new Error("nothing to see");
        // Right over it: past its name, not past the window's.
        const gap = box.y - (said.y + said.height);
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThan(box.height);
        expect(said.x).toBeLessThan(box.x + box.width);
        expect(said.x + said.width).toBeGreaterThan(box.x);
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("over the phone's window while the field is scrolled out of sight", async () => {
    const page = await open(linked, "/teams", 390);
    try {
      await page.getByRole("button", { name: "팀 만들기" }).click();
      const window = page.getByRole("dialog");
      await window.getByLabel("팀 이름").fill("결제팀");
      const write = holdWrite(page);
      const press = window.getByRole("button", { name: "팀 만들기" });
      await press.click();
      const route = await await write;
      // As a longer form is by the time its button is reached.
      await window.getByLabel("팀 이름").evaluate((field) => {
        const holder = field.parentElement as HTMLElement;
        holder.style.height = "0";
        holder.style.overflow = "hidden";
      });
      await apiError(route, 409, "ALREADY_EXISTS");
      await note(page).waitFor();
      const said = await note(page).boundingBox();
      const from = await window.boundingBox();
      if (!said || !from) throw new Error("nothing to see");
      const between = from.y - (said.y + said.height);
      expect(between).toBeGreaterThanOrEqual(0);
      expect(between).toBeLessThanOrEqual(16);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

for (const [name, path] of [
  ["in a row of settings", `/agents/${AGENT}?tab=general`],
  [
    "whose words change",
    "/operations/model-calls?call=00000000-0000-4000-8000-001700000006",
  ],
] as const)
  for (const width of [1440, 390])
    test(`a button ${name} is as wide once it has copied, at ${width}`, async () => {
      const page = await open(linked, path, width);
      try {
        await page
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"]);
        const row = page.getByRole("button", { name: /^식별자/ });
        if (name === "in a row of settings" && width === 390) await row.click();
        const copy = page.getByRole("button", { name: /복사$/ }).last();
        await copy.waitFor();
        await page.evaluate(() => document.fonts.ready);
        await copy.scrollIntoViewIfNeeded();
        const moved = await watch(page);
        await copy.click();
        await page.locator("[data-slot=copy-button][data-copied]").waitFor();
        expect(await moved()).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 30_000);

/** The first line read, as many times over. */
const repeated = (route: Route) =>
  route.fetch().then(async (response) => {
    const body = await response.json();
    const items = Array.from({ length: 6 }, (_, at) => ({
      ...body.items[0],
      id: `00000000-0000-4000-8000-0000000000${10 + at}`,
    }));
    return route.fulfill({ response, json: { ...body, items } });
  });

for (const width of [1440, 390])
  for (const [name, path, press, read] of [
    [
      "a service's whole record",
      `/agents/${AGENT}?tab=github`,
      /^모두 보기/,
      "**/github/activity",
    ],
    [
      "a branch's earlier pushes",
      "/sessions/3bb67940-0000-4000-8000-000000000000",
      /^같은 이름의 이전 push/,
      "**/pushes",
    ],
    [
      "the log beside the values",
      `/agents/${AGENT}?tab=secrets`,
      /^요청 기록$/,
      null,
    ],
  ] as const)
    test(`what opens ${name} stays as wide and where it was, at ${width}`, async () => {
      const page = await open(linked, path, width);
      try {
        if (read) {
          await page.route(read, repeated);
          await page.reload();
        }
        if (width === 390 && read === "**/pushes")
          await page.getByRole("tab", { name: /^결과물/ }).click();
        await page.evaluate(() => document.fonts.ready);
        const button = await page
          .locator("a, button")
          .filter({ hasText: press, visible: true })
          .first()
          .elementHandle({ timeout: 10_000 });
        if (!button) throw new Error("nothing to press");
        await button.scrollIntoViewIfNeeded();
        await page.waitForTimeout(AT_WORK);
        const before = await button.boundingBox();
        await button.click();
        await page.waitForTimeout(AT_WORK);
        const after = await button.boundingBox();
        if (!before || !after) throw new Error("nothing to see");
        // The log is a tab: the chosen one's name is heavier, which moves the
        // next by a pixel where letters take whole ones.
        for (const side of ["x", "y", "width", "height"] as const)
          expect(Math.abs(after[side] - before[side])).toBeLessThanOrEqual(1);
      } finally {
        await page.context().close();
      }
    }, 30_000);

test("a window opened leaves the page behind where it was, with scrollbars that take room", async () => {
  const site = await startConsole({
    fixtures: withProposals(true),
    now: () => NOW,
    scrollbars: true,
  });
  try {
    // One page longer than the screen, and one that is not.
    for (const height of [400, 2000]) {
      const page = await openPage(site, {
        height,
        locale: "ko-KR",
        trace: false,
      });
      // Where the system draws them over the page, they take room like this.
      await page.addInitScript(() => {
        addEventListener("DOMContentLoaded", () => {
          const style = document.createElement("style");
          style.textContent = "::-webkit-scrollbar { width: 15px }";
          document.head.append(style);
        });
      });
      await page.goto(`${site.url}/teams`);
      const open = page.getByRole("button", { name: "팀 만들기" });
      await open.waitFor();
      await page.evaluate(() => document.fonts.ready);
      expect(
        await page.evaluate(
          () => innerWidth - document.body.getBoundingClientRect().width,
        ),
      ).toBe(15);
      const moved = await watch(page);
      await open.click();
      await page.getByRole("dialog").waitFor();
      expect(await moved()).toEqual([]);
      await page.context().close();
    }
  } finally {
    await site.close();
  }
}, 30_000);

describe("whoever reads the end of a conversation stays at it until they scroll up", () => {
  for (const width of [1440, 390])
    test(`what is above gets shorter as more is said, just after a turn of the wheel, at ${width}`, async () => {
      const page = await openPage(linked, {
        width,
        height: 700,
        locale: "ko-KR",
        trace: false,
      });
      try {
        await page.goto(
          `${linked.url}/sessions/3ecd8e9d-0000-4000-8000-000000000000`,
        );
        const list = page.locator(".overflow-y-auto.overflow-x-hidden.flex-1");
        await list.waitFor();
        await page.evaluate(() => document.fonts.ready);
        /** Adds a block at the end of what is said, and shortens the first. */
        const say = (height: number, first?: number) =>
          list.evaluate(
            (element, [height, first]) => {
              // Measured before either change: the two are laid out as one.
              const chat = [...element.children].find(
                (child) => child.getBoundingClientRect().height > 200,
              );
              const said = element.querySelector<HTMLElement>("[data-said]");
              if (said && first !== undefined) said.style.height = `${first}px`;
              const block = document.createElement("div");
              block.dataset.said = "";
              block.style.height = `${height}px`;
              (said?.parentElement ?? chat)?.append(block);
            },
            [height, first] as const,
          );
        // Two frames: one to lay out and follow, one for the scroll's event.
        const toEnd = () =>
          list.evaluate(
            (element) =>
              new Promise<number>((resolve) => {
                requestAnimationFrame(() =>
                  requestAnimationFrame(() =>
                    setTimeout(() =>
                      resolve(
                        Math.round(
                          element.scrollHeight -
                            element.scrollTop -
                            element.clientHeight,
                        ),
                      ),
                    ),
                  ),
                );
              }),
          );
        await say(600);
        await say(700);
        expect(await toEnd()).toBe(0);

        const box = await list.boundingBox();
        if (!box) throw new Error("no conversation");
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 300);
        await say(200, 40);
        expect(await toEnd()).toBe(0);
        await say(200);
        expect(await toEnd()).toBe(0);

        await page.mouse.wheel(0, -300);
        await page.waitForFunction(
          (element) =>
            element !== null &&
            element.scrollHeight - element.scrollTop - element.clientHeight >
              200,
          await list.elementHandle(),
        );
        const left = await toEnd();
        await say(200);
        expect(await toEnd()).toBeGreaterThanOrEqual(left + 200);
      } finally {
        await page.context().close();
      }
    }, 30_000);
});

describe("a proposal's [시작] and [넘기기]", () => {
  const PLACES = {
    "in the inbox": `/inbox?request=proposal:${PROPOSAL}`,
    "on its routine": `/agents/${AGENT}/routines/${ROUTINE}`,
  };
  const buttons = (page: Page) =>
    page.locator("[data-window-answers]:visible").first();
  const boxes = async (page: Page) => {
    const place = buttons(page);
    return Promise.all(
      // By place: one at work is read by what it does, not by its label.
      [0, 1].map((at) => place.getByRole("button").nth(at).boundingBox()),
    );
  };
  const said = (result: string, reason?: string) => (route: Route) =>
    route.fulfill({ json: { result, ...(reason ? { reason } : {}) } });
  const failed = (route: Route) => apiError(route, 500, "INTERNAL");
  const forbidden = (route: Route) => apiError(route, 403, "FORBIDDEN");

  for (const [where, path] of Object.entries(PLACES))
    for (const width of [390, 1440])
      for (const [press, what, answer] of [
        ["시작", "started", said("started")],
        ["시작", "expired", said("expired")],
        ["시작", "refused", said("refused", "not_allowed")],
        ["시작", "found unlinked", said("unavailable", "unlinked")],
        ["시작", "failed", failed],
        ["시작", "forbidden", forbidden],
        ["넘기기", "failed", failed],
        ["넘기기", "forbidden", forbidden],
      ] as const)
        test(`${where} at ${width}: ${press} ${what}`, async () => {
          const page = await open(linked, path, width);
          try {
            const place = buttons(page);
            const button = place.getByRole("button", {
              name: press,
              exact: true,
            });
            await button.waitFor();
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(500);
            // Else the press itself would scroll the page to the button.
            await button.scrollIntoViewIfNeeded();
            const write = holdWrite(page);
            const before = await boxes(page);
            await button.click();
            const route = await await write;
            expect(await boxes(page)).toEqual(before);
            await answer(route);
            // A press that can be made again is answered in a note.
            const again = answer === failed || answer === forbidden;
            await (again
              ? note(page)
              : place.locator("[role=status]")
            ).waitFor();
            expect(await boxes(page)).toEqual(before);
          } finally {
            await page.context().close();
          }
        }, 30_000);

  test("a proposal from before titles is within a phone's width, and all of it is there to read", async () => {
    const page = await open(linked, PLACES["on its routine"], 390);
    try {
      const list = page.getByRole("region", { name: /^대기 중인 제안/ });
      const old = list.getByRole("listitem").nth(1);
      await old.waitFor();
      expect(
        await old.evaluate((it) =>
          [...it.querySelectorAll("*")]
            .filter((part) => part.scrollWidth > part.clientWidth)
            .filter((part) => getComputedStyle(part).overflowX !== "visible")
            .map((part) => part.textContent),
        ),
      ).toEqual([]);
      expect(
        await list.evaluate((it) =>
          [...it.querySelectorAll("li, li *")].flatMap((part) => {
            const { right, height } = part.getBoundingClientRect();
            return right > innerWidth - 16 ? [part.textContent, height] : [];
          }),
        ),
      ).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("on a phone they share the window's width, and an account not linked is told before a press without moving them", async () => {
    const shown = [];
    for (const site of [linked, unlinked]) {
      const page = await open(site, PLACES["in the inbox"], 390);
      const start = buttons(page).getByRole("button", { name: "시작" });
      await start.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      shown.push({
        boxes: await boxes(page),
        off: await start.getAttribute("aria-disabled"),
        link: await buttons(page)
          .getByRole("link", { name: "Slack 계정 연결" })
          .count(),
      });
      await page.context().close();
    }
    const [open_, off] = shown;
    const [first, second] = open_?.boxes ?? [];
    expect(first?.width).toBe((390 - 16 * 2 - 8) / 2);
    expect(second).toEqual({
      ...first,
      x: 16 + (first?.width ?? 0) + 8,
    } as typeof second);
    expect(off).toEqual({ boxes: open_?.boxes ?? [], off: "true", link: 1 });
    expect([open_?.off, open_?.link]).toEqual([null, 0]);
  }, 30_000);
});
