import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  AgentListItem,
  AuthMeResponse,
  SessionSummary,
} from "@werft-ai/contracts";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { type Locale, type MessageKey, translate } from "../i18n/i18n.tsx";
import {
  changeOf,
  FORMER_SETTING_NAMES,
  NO_ROW,
  PLACED_SETTINGS,
} from "../menu/setting-places.ts";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { coAdminMe, json, me, memberMe } from "../test-support/fake-api.ts";
import {
  workAgent,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { SEARCH_SETTLE_MS } from "./search-term.ts";

const { renderAt, render, screen, waitFor, within, fireEvent } =
  await appHarness();

const signedIn = { "GET /v1/auth/me": () => json(200, me()) };

const searchRow = () => screen.getByRole("button", { name: "검색" });
const input = () =>
  document.querySelector<HTMLInputElement>(
    '[data-slot="command-search"] [role="combobox"]',
  );
// Each row's label and the quiet words after it, if any.
const found = () =>
  Array.from(
    document.querySelectorAll('[data-slot="command-search-label"]'),
  ).map((span) => [
    span.firstChild?.textContent,
    span.querySelector("span")?.textContent ?? null,
  ]);

async function ready() {
  const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
  await waitFor(() =>
    expect(within(nav).getAllByRole("link").length).toBeGreaterThan(0),
  );
  return nav;
}

async function openByRow() {
  const user = await setupUser();
  await user.click(searchRow());
  await waitFor(() => expect(document.activeElement).toBe(input()));
  return user;
}

// The keys depend on the platform, read when a key is pressed.
const platform = (name: string) =>
  Object.defineProperty(navigator, "platform", {
    value: name,
    configurable: true,
  });

const BAEPO = "%EB%B0%B0%ED%8F%AC"; // 배포, as the address carries it
const keeper = {
  ...workAgent("배포 지기"),
  description: "릴리스와 배포를 돕습니다",
};
const quiet = { ...workAgent("배포 알림"), dm_enabled: false };
const rest = ["리뷰 도우미", "문서 지기", "문의 분류"].map((n) => workAgent(n));
const fix = workSession("결제 웹훅 재시도 고치기", "needs_input", "배포 지기");
const olds = [1, 2, 3, 4, 5].map((n) => workSession(`끝남 ${n}`, "idle"));

// What the server answers: the first rows at rest, its own rows for a word.
function searchRoutes({
  account = me(),
  administered = [],
  sessionsAnswer,
}: {
  account?: ReturnType<typeof me>;
  administered?: readonly AgentListItem[];
  sessionsAnswer?: () => Response;
} = {}) {
  const asked: string[] = [];
  const read = { assigned: false };
  const answer = (rows: readonly unknown[], request: Request) => {
    const url = new URL(request.url);
    if (url.searchParams.has("q")) asked.push(`${url.pathname}${url.search}`);
    return url.searchParams.has("q")
      ? rows.slice(0, 2)
      : rows.slice(0, Number(url.searchParams.get("limit") ?? 50));
  };
  return {
    asked,
    read,
    routes: {
      "GET /v1/auth/me": () => json(200, account),
      "GET /v1/assigned-agents": () => {
        read.assigned = true;
        // The administered list is plain agents: no list-only `activation` or `summary`.
        const items = administered.map(
          ({ activation: _, summary: __, ...agent }) => agent,
        );
        return assignedAgents(items);
      },
      [`GET /v1/sessions/${fix.id}`]: () => json(200, workSessionDetail(fix)),
      "GET /v1/agents": (request: Request) =>
        json(200, {
          items: answer([keeper, quiet, ...rest], request),
          next_cursor: null,
        }),
      "GET /v1/sessions": (request: Request) => {
        if (sessionsAnswer) return sessionsAnswer();
        const url = new URL(request.url);
        const rows = url.searchParams.has("q") ? [fix] : olds;
        return json(200, {
          items: answer(rows, request),
          next_cursor: null,
        });
      },
    },
  };
}

// Each group's heading with the labels listed under it.
const grouped = () =>
  Array.from(
    document.querySelectorAll('[data-slot="command-search"] [role="group"]'),
  ).map((group) => [
    group.querySelector('[data-slot="command-search-group"]')?.textContent,
    Array.from(
      group.querySelectorAll('[data-slot="command-search-label"]'),
    ).map((label) => label.firstChild?.textContent),
  ]);

// A server that answers as the real one does: agents by name or slug, sessions
// by title or id, every row without a `limit` (the server's own 50).
function liveRoutes({
  agents = [keeper, quiet, ...rest],
  sessions = olds,
  failAgents = false,
}: {
  agents?: readonly AgentListItem[];
  sessions?: readonly SessionSummary[];
  failAgents?: boolean;
} = {}) {
  const rowsFor = <Row,>(
    request: Request,
    all: readonly Row[],
    has: (row: Row, q: string) => boolean,
  ) => {
    const url = new URL(request.url);
    const q = url.searchParams.get("q");
    return q
      ? all.filter((row) => has(row, q))
      : all.slice(0, Number(url.searchParams.get("limit") ?? 50));
  };
  return {
    routes: {
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
      "GET /v1/agents": (request: Request) =>
        failAgents
          ? json(500, { error: { code: "INTERNAL", message: "x" } })
          : json(200, {
              items: rowsFor(
                request,
                agents,
                (a, q) => a.name.includes(q) || a.slug.includes(q),
              ),
              next_cursor: null,
            }),
      "GET /v1/sessions": (request: Request) =>
        json(200, {
          items: rowsFor(
            request,
            sessions,
            (s, q) => (s.title ?? "").includes(q) || s.id.includes(q),
          ),
          next_cursor: null,
        }),
    },
  };
}

/** What "성과" finds for an owner: the two screens, then the rules' parts, sections and settings. */
const AWARD_SCREENS = [
  "성과",
  "성과 규칙",
  "AI 판정",
  "구분과 종류",
  "구분",
  "성과 종류",
  "규칙",
  "AI 판정 설정",
];
const labelsNow = () => found().map(([label]) => label);
const activeLabel = () =>
  document.querySelector(
    '[data-slot="command-search"] [data-active] [data-slot="command-search-label"]',
  )?.firstChild?.textContent;
const NONE = "찾은 것이 없습니다";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A route that answers a search by words only once released.
function hold(route: (request: Request) => Response) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release: () => release(),
    route: async (request: Request) => {
      if (new URL(request.url).searchParams.has("q")) await gate;
      return route(request);
    },
  };
}

describe("menu search: agents and sessions", () => {
  beforeEach(() => platform("MacIntel"));
  afterEach(() => Reflect.deleteProperty(navigator, "platform"));

  test("opened empty, it lists agents, sessions, then every screen, four of each of the first two", async () => {
    renderAt("/", searchRoutes().routes);
    await ready();
    await openByRow();
    await waitFor(() =>
      expect(grouped().map(([head]) => head)).toEqual([
        "에이전트",
        "세션",
        "화면",
      ]),
    );
    const [agents, sessions] = grouped();
    expect(agents?.[1]).toEqual([
      "배포 지기",
      "배포 알림",
      "리뷰 도우미",
      "문서 지기",
    ]);
    expect(sessions?.[1]).toEqual(["끝남 1", "끝남 2", "끝남 3", "끝남 4"]);
    expect(grouped()[2]?.[1]).toEqual(["수신함", "내 세션", "팀", "현황"]);
  });

  test("a draft, paused or archived agent shows only when searched", async () => {
    const off = [
      workAgent("초안 도우미", { activation: "draft" }),
      workAgent("멈춘 도우미", { activation: "inactive" }),
    ];
    renderAt("/", liveRoutes({ agents: [...off, keeper] }).routes);
    await ready();
    const user = await openByRow();
    await waitFor(() => expect(grouped()[0]?.[1]).toEqual(["배포 지기"]));
    await user.type(input() as HTMLInputElement, "도우미");
    await waitFor(() =>
      expect(labelsNow()).toEqual(["초안 도우미", "멈춘 도우미"]),
    );
  });

  test('"배포" asks both lists by that word and lists the server\'s rows, a session whose title lacks it too', async () => {
    const { routes, asked } = searchRoutes();
    renderAt("/", routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "배포");
    await waitFor(() =>
      expect(found().map(([label]) => label)).toEqual([
        "배포 지기",
        "배포 알림",
        "결제 웹훅 재시도 고치기",
      ]),
    );
    expect([...asked].sort()).toEqual([
      `/v1/agents?q=${BAEPO}`,
      `/v1/sessions?q=${BAEPO}`,
    ]);
  });

  test("a session the server found by a part of its id stays listed, though neither its title nor its words hold it", async () => {
    renderAt("/", searchRoutes().routes);
    await ready();
    const user = await openByRow();
    const part = fix.id.slice(9, 13);
    await user.type(input() as HTMLInputElement, part);
    await waitFor(() =>
      expect(found().map(([label]) => label)).toContain(
        "결제 웹훅 재시도 고치기",
      ),
    );
  });

  test("a session row names its agent and short id, ends in one status dot, and opens the session", async () => {
    const { history } = renderAt("/", searchRoutes().routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "배포");
    const row = await screen.findByRole("option", {
      name: /결제 웹훅 재시도 고치기/,
    });
    expect(row.querySelectorAll('[data-slot="status-dot"]')).toHaveLength(1);
    expect(
      row.querySelector('[data-slot="command-search-label"] span')?.textContent,
    ).toBe(`배포 지기 · ${fix.id.slice(0, 8)}`);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${fix.id}`),
    );
  });

  test("an agent with conversations on opens its conversation", async () => {
    const { history } = renderAt("/", searchRoutes().routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "배포");
    // The session of "배포 지기" is listed too: name the agent's own row.
    await screen.findByRole("option", { name: /^배포 지기 릴리스/ });
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/dm/${keeper.id}`),
    );
  });

  test("an agent with conversations off opens its page for a workspace owner", async () => {
    const { history } = renderAt("/", searchRoutes().routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "배포");
    await screen.findByRole("option", { name: /배포 알림/ });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/agents/${quiet.id}`),
    );
  });

  test("an agent with conversations off opens its page for a member who administers it", async () => {
    const served = searchRoutes({ account: memberMe(), administered: [quiet] });
    const { history } = renderAt("/", served.routes);
    await ready();
    const user = await openByRow();
    await waitFor(() => expect(served.read.assigned).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await user.type(input() as HTMLInputElement, "배포");
    await screen.findByRole("option", { name: /배포 알림/ });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/agents/${quiet.id}`),
    );
  });

  test("an agent with conversations off still lists for a member who does not administer it, and opens its conversation", async () => {
    const { history } = renderAt(
      "/",
      searchRoutes({ account: memberMe() }).routes,
    );
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "배포");
    await screen.findByRole("option", { name: /배포 알림/ });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/dm/${quiet.id}`),
    );
  });

  test("when the sessions cannot be read, the group is gone and the screens are still found", async () => {
    renderAt(
      "/",
      searchRoutes({
        sessionsAnswer: () =>
          json(500, { error: { code: "INTERNAL", message: "x" } }),
      }).routes,
    );
    await ready();
    const user = await openByRow();
    await waitFor(() =>
      expect(grouped().map(([head]) => head)).toEqual(["에이전트", "화면"]),
    );
    await user.type(input() as HTMLInputElement, "성과");
    await waitFor(() => expect(labelsNow()).toEqual(AWARD_SCREENS));
  });

  test("the count read out adds the three groups", async () => {
    renderAt("/", searchRoutes().routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "배포");
    await waitFor(() =>
      expect(
        screen
          .getByRole("dialog", { name: "검색" })
          .querySelector('[role="status"]')?.textContent,
      ).toBe("3개 찾음"),
    );
  });
});

describe("menu search: a server that answers as the real one", () => {
  beforeEach(() => platform("MacIntel"));
  afterEach(() => Reflect.deleteProperty(navigator, "platform"));

  test("a screen's name and Enter typed at once open the screen, not an agent shown at rest", async () => {
    const { history } = renderAt("/", liveRoutes().routes);
    await ready();
    const user = await openByRow();
    await waitFor(() => expect(labelsNow()).toContain("배포 지기"));
    await user.type(input() as HTMLInputElement, "성과");
    // The words are not sent yet: nothing of the rows at rest stays listed.
    expect(labelsNow()).toEqual(AWARD_SCREENS);
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe("/achievements"),
    );
  });

  test("the page already shown, typed and Enter at once, stays the page, not an agent shown at rest", async () => {
    const { history } = renderAt("/agents", liveRoutes().routes);
    await ready();
    const user = await openByRow();
    await waitFor(() => expect(labelsNow()).toContain("배포 지기"));
    await user.type(input() as HTMLInputElement, "에이전트{Enter}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe("main"));
    expect(history.location.pathname).toBe("/agents");
  });

  test("an agent the server found by its slug stays listed, though its name and intro lack the words", async () => {
    const billing = { ...workAgent("결제 도우미"), slug: "billing-helper" };
    renderAt("/", liveRoutes({ agents: [billing] }).routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "billing");
    await waitFor(() => expect(labelsNow()).toEqual(["결제 도우미"]));
  });

  test("typed, each group lists four rows at most, in the server's order, though it answers six", async () => {
    const agents = [1, 2, 3, 4, 5, 6].map((n) => workAgent(`zz 에이전트 ${n}`));
    const sessions = [1, 2, 3, 4, 5, 6].map((n) =>
      workSession(`zz 세션 ${n}`, "idle"),
    );
    renderAt("/", liveRoutes({ agents, sessions }).routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "zz");
    await waitFor(() =>
      expect(grouped()).toEqual([
        [
          "에이전트",
          ["zz 에이전트 1", "zz 에이전트 2", "zz 에이전트 3", "zz 에이전트 4"],
        ],
        ["세션", ["zz 세션 1", "zz 세션 2", "zz 세션 3", "zz 세션 4"]],
      ]),
    );
  });

  test("a session row's dot colour and its read-out name follow the session's status", async () => {
    const sessions = [
      workSession("작업 세션", "running"),
      workSession("답변 세션", "needs_input"),
      workSession("쉬는 세션", "idle"),
    ];
    renderAt("/", liveRoutes({ sessions }).routes);
    await ready();
    await openByRow();
    const dotOf = async (title: RegExp) => {
      const row = await screen.findByRole("option", { name: title });
      return [
        row
          .querySelector('[data-slot="status-dot"]')
          ?.getAttribute("data-status"),
        row.querySelector(".sr-only")?.textContent,
      ];
    };
    expect(await dotOf(/작업 세션/)).toEqual(["run", ", 진행 중"]);
    expect(await dotOf(/답변 세션/)).toEqual(["wait", ", 답변 대기"]);
    expect(await dotOf(/쉬는 세션/)).toEqual(["idle", ", 쉬는 중"]);
  });

  test("a session without a title says why or shows its short id; without an agent its quiet words are the short id", async () => {
    const deleted = {
      ...workSession("-", "idle"),
      title: null,
      title_deleted_at: "2026-12-18T01:00:00.000Z",
    };
    const bare = { ...workSession("-", "idle"), title: null, agent: null };
    renderAt("/", liveRoutes({ sessions: [deleted, bare] }).routes);
    await ready();
    await openByRow();
    const short = (session: SessionSummary) => session.id.slice(0, 8);
    await waitFor(() =>
      expect(found().slice(4, 6)).toEqual([
        ["Slack에서 삭제됨", `결제 담당 · ${short(deleted)}`],
        [short(bare), short(bare)],
      ]),
    );
  });

  test("an agent row has its tile and its intro, a session row its agent's tile", async () => {
    renderAt("/", liveRoutes().routes);
    await ready();
    await openByRow();
    const agentRow = await screen.findByRole("option", { name: /배포 지기/ });
    const sessionRow = await screen.findByRole("option", { name: /끝남 1/ });
    const tile = (row: HTMLElement) =>
      row.querySelector('[data-slot="avatar"]')?.textContent;
    expect(tile(agentRow)).toBe("배지");
    expect(
      agentRow.querySelector('[data-slot="command-search-label"] span')
        ?.textContent,
    ).toBe("릴리스와 배포를 돕습니다");
    expect(tile(sessionRow)).toBe("결담");
  });

  test("when the agents cannot be read, only their group is gone", async () => {
    renderAt("/", liveRoutes({ failAgents: true }).routes);
    await ready();
    const user = await openByRow();
    await waitFor(() =>
      expect(grouped().map(([head]) => head)).toEqual(["세션", "화면"]),
    );
    await user.type(input() as HTMLInputElement, "끝남");
    await waitFor(() =>
      expect(labelsNow()).toEqual(["끝남 1", "끝남 2", "끝남 3", "끝남 4"]),
    );
  });

  test("opened again, the empty box lists the rows at rest, not those of the words typed last", async () => {
    renderAt("/", liveRoutes().routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "배포");
    await waitFor(() =>
      expect(labelsNow()).toEqual(["배포 지기", "배포 알림"]),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(input()).toBeNull());
    await openByRow();
    await waitFor(() => expect(input()?.value).toBe(""));
    await waitFor(() => expect(labelsNow()).toContain("리뷰 도우미"));
  });

  test("while the dialog is closed it reads neither agents nor sessions; opened, it does", async () => {
    const { api } = renderAt("/inbox", liveRoutes().routes);
    // By the calls: the fake API reads its own routes to count the agents.
    const asked = () =>
      api.calls
        .map(({ path, search }) => path + search)
        .filter((call) =>
          /^\/v1\/(agents|assigned-agents|sessions\?limit=4)$/.test(call),
        )
        .sort();
    await ready();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked()).toEqual([]);
    await openByRow();
    // An owner manages every agent: there is no list of some to read.
    await waitFor(() =>
      expect(asked()).toEqual(["/v1/agents", "/v1/sessions?limit=4"]),
    );
  });

  test("words typed after others were answered list no agent of the older words: a screen's name and Enter open the screen", async () => {
    const sincere = workAgent("성실 도우미");
    const { history } = renderAt(
      "/inbox",
      liveRoutes({ agents: [keeper, sincere] }).routes,
    );
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "성");
    await waitFor(() => expect(labelsNow()).toContain("성실 도우미"));
    await user.type(input() as HTMLInputElement, "과{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe("/achievements"),
    );
  });

  test("the page already shown, typed after other words were answered, stays the page, not an agent of the older words", async () => {
    const ace = workAgent("에이스 도우미");
    const { history } = renderAt(
      "/inbox",
      liveRoutes({ agents: [keeper, ace] }).routes,
    );
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "에이");
    await waitFor(() => expect(labelsNow()).toContain("에이스 도우미"));
    await user.type(input() as HTMLInputElement, "전트{Enter}");
    await waitFor(() => expect(history.location.pathname).toBe("/agents"));
  });

  test("only blanks typed list the rows at rest, as an empty box does", async () => {
    renderAt("/inbox", liveRoutes().routes);
    await ready();
    const user = await openByRow();
    await waitFor(() => expect(labelsNow()).toContain("배포 지기"));
    await user.type(input() as HTMLInputElement, "  ");
    await sleep(SEARCH_SETTLE_MS + 100);
    expect(labelsNow()).toContain("배포 지기");
    expect(labelsNow()).toContain("끝남 1");
  });

  test("words with a blank at either end list the server's rows for them, and say none when it finds none", async () => {
    const found = workAgent("에이전트 갑");
    renderAt("/inbox", liveRoutes({ agents: [keeper, found] }).routes);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, " 에이전트 ");
    await waitFor(() => expect(labelsNow()).toContain("에이전트 갑"));
    await user.clear(input() as HTMLInputElement);
    await user.type(input() as HTMLInputElement, " 없는말 ");
    await waitFor(() =>
      expect(screen.queryByText(NONE, { selector: "p" })).not.toBeNull(),
    );
  });

  test("the count of what was found is read out once, though the two lists answer apart", async () => {
    const { routes } = liveRoutes({
      agents: [keeper, workAgent("에이전트 갑")],
      sessions: [workSession("에이전트 세션", "idle")],
    });
    const sessions = hold(routes["GET /v1/sessions"]);
    renderAt("/inbox", { ...routes, "GET /v1/sessions": sessions.route });
    await ready();
    const user = await openByRow();
    const spoken: string[] = [];
    const status = document.querySelector(
      '[data-slot="command-search"] [role="status"]',
    ) as HTMLElement;
    new MutationObserver(() => {
      if (status.textContent) spoken.push(status.textContent);
    }).observe(status, { childList: true, characterData: true, subtree: true });
    await user.type(input() as HTMLInputElement, "에이전트");
    await waitFor(() => expect(labelsNow()).toContain("에이전트 갑"));
    sessions.release();
    await waitFor(() => expect(labelsNow()).toContain("에이전트 세션"));
    await sleep(100);
    expect(spoken).toHaveLength(1);
  });

  for (const first of ["agents", "sessions"] as const) {
    test(`while the server is waited for or has answered one list (${first}), nothing found is neither shown nor read out; once both answered it is`, async () => {
      const { routes } = liveRoutes();
      const gates = {
        agents: hold(routes["GET /v1/agents"]),
        sessions: hold(routes["GET /v1/sessions"]),
      };
      renderAt("/inbox", {
        ...routes,
        "GET /v1/agents": gates.agents.route,
        "GET /v1/sessions": gates.sessions.route,
      });
      await ready();
      const user = await openByRow();
      const said = () => [
        screen.queryByText(NONE, { selector: "p" }) !== null,
        document.querySelector('[data-slot="command-search"] [role="status"]')
          ?.textContent,
      ];
      await user.type(input() as HTMLInputElement, "없는말");
      // The words are not sent yet.
      expect(said()).toEqual([false, ""]);
      // Sent, and not answered.
      await sleep(SEARCH_SETTLE_MS + 100);
      expect(said()).toEqual([false, ""]);
      const second = first === "agents" ? "sessions" : "agents";
      gates[first].release();
      await sleep(100);
      expect(said()).toEqual([false, ""]);
      gates[second].release();
      await waitFor(() => expect(said()).toEqual([true, NONE]));
    });
  }

  test("the row pointed at with the arrows stays the one when the server's rows are listed above it", async () => {
    const award = workAgent("성과 봇");
    const { routes } = liveRoutes({ agents: [keeper, award] });
    const answer = hold(routes["GET /v1/agents"]);
    const { history } = renderAt("/inbox", {
      ...routes,
      "GET /v1/agents": answer.route,
    });
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "성과{ArrowDown}");
    expect(labelsNow()).toEqual(AWARD_SCREENS);
    expect(activeLabel()).toBe("성과 규칙");
    await sleep(SEARCH_SETTLE_MS + 100);
    answer.release();
    await waitFor(() =>
      expect(labelsNow()).toEqual(["성과 봇", ...AWARD_SCREENS]),
    );
    expect(activeLabel()).toBe("성과 규칙");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe("/achievements/rules"),
    );
  });
});

describe("menu search", () => {
  beforeEach(() => platform("MacIntel"));
  afterEach(() => Reflect.deleteProperty(navigator, "platform"));

  test("the search row sits right under the workspace's name, over the list, keys shown at its end", async () => {
    renderAt("/", signedIn);
    const nav = await ready();
    const row = searchRow();
    expect(row.getAttribute("data-slot")).toBe("app-nav-item");
    expect(row.getAttribute("aria-haspopup")).toBe("dialog");
    expect(row.previousElementSibling?.getAttribute("data-slot")).toBe(
      "app-nav-head",
    );
    expect(row.nextElementSibling).toBe(nav);
    expect(row.querySelector('[data-slot="app-nav-key"]')?.textContent).toMatch(
      /^(⌘K|Ctrl K)$/,
    );
  });

  test("the row opens the dialog with focus in its input, listing four screens", async () => {
    renderAt("/", signedIn);
    await ready();
    await openByRow();
    expect(input()?.getAttribute("placeholder")).toBe(
      "에이전트, 세션, 화면, 설정 찾기",
    );
    expect(
      screen.getByRole("dialog", { name: "검색" }).getAttribute("data-slot"),
    ).toBe("command-search");
    expect(
      Array.from(
        document.querySelectorAll('[data-slot="command-search-group"]'),
      ).map((head) => head.textContent),
    ).toEqual(["화면"]);
    expect(found().map(([label]) => label)).toEqual([
      "수신함",
      "내 세션",
      "팀",
      "현황",
    ]);
  });

  test("a member finds only the rows the sidebar gives a member", async () => {
    renderAt("/agents", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await ready();
    const user = await openByRow();
    expect(found().map(([label]) => label)).toEqual([
      "수신함",
      "내 세션",
      "팀",
    ]);
    for (const [word, rows] of [
      // No settings screen: my account, by its name from before, and a section
      // of the rules everyone reads.
      [
        "설정",
        [
          ["내 계정", null],
          ["AI 판정 설정", "성과 규칙 › AI 판정"],
        ],
      ],
      [
        "성과",
        [
          ["성과", null],
          ["성과 규칙", "성과"],
          ["AI 판정", "성과 규칙"],
          ["AI 판정 설정", "성과 규칙 › AI 판정"],
          ["구분과 종류", "성과 규칙"],
          ["구분", "성과 규칙 › 구분과 종류"],
          ["성과 종류", "성과 규칙 › 구분과 종류"],
          ["규칙", "성과 규칙"],
        ],
      ],
      [
        "계정",
        [
          ["내 계정", null],
          ["언어·테마", "내 계정"],
          ["연동 계정", "내 계정"],
          ["로그인 방법", "내 계정"],
          ["로그인한 기기", "내 계정"],
          ["개인 API 키", "내 계정"],
          ["내 정보", "내 계정"],
          ["로그인", "내 계정"],
          ["API 키", "내 계정"],
        ],
      ],
    ] as const) {
      await user.clear(input() as HTMLInputElement);
      await user.type(input() as HTMLInputElement, word);
      expect(found()).toEqual(rows as unknown as ReturnType<typeof found>);
    }
  });

  test("a word finds every settings screen of an owner, under its group's name", async () => {
    renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    for (const [word, rows] of [
      ["기본", ["일반", "AI 모델", "스킬"]],
      ["연결", ["Slack", "GitHub", "MCP 서버", "비밀 값", "모니터링"]],
      [
        "실행 환경",
        ["외부 사이트 접속", "세션 규칙", "응답 서버", "패키지 보안"],
      ],
      ["관리", ["멤버", "팀", "역할과 권한", "로그인", "API 키", "감사 기록"]],
    ] as const) {
      await user.clear(input() as HTMLInputElement);
      await user.type(input() as HTMLInputElement, word);
      expect(found().filter(([, under]) => under === word)).toEqual(
        rows.map((row) => [row, word]),
      );
    }
    for (const [name, under] of [
      ["관리자 없는 에이전트", "에이전트"],
      ["설치된 프로그램", "세션 규칙"],
      ["설정 내보내기·가져오기", "일반"],
    ] as const) {
      await user.clear(input() as HTMLInputElement);
      await user.type(input() as HTMLInputElement, name);
      expect(found()).toEqual([[name, under]]);
    }
  });

  test("a section of my account opens at that section", async () => {
    const { history } = renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "개인 API 키");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(history.location.href).toBe("/account#api-keys"),
    );
  });

  describe("the rows of the settings", () => {
    const rows = PLACED_SETTINGS.filter(({ id }) => !NO_ROW[id]);
    const open = async (
      permissions: AuthMeResponse["permissions"],
      locale: Locale = "ko",
    ) => {
      const app = renderAt(
        "/",
        { "GET /v1/auth/me": () => json(200, { ...me(), permissions }) },
        locale,
      );
      const user = await setupUser();
      await screen.findAllByRole("navigation");
      await user.keyboard("{Meta>}k{/Meta}");
      await waitFor(() => expect(input() === null).toBe(false));
      return { ...app, user };
    };
    const typed = (word: string) => {
      fireEvent.change(input() as HTMLInputElement, {
        target: { value: word },
      });
      return found().map(([label]) => label);
    };
    const nameOf = (id: string, locale: Locale = "ko") =>
      translate(locale, `setting.${id}.name` as MessageKey);
    const everything: AuthMeResponse["permissions"] = [
      ...me().permissions,
      "installation.settings.manage",
      "audit_slack_text.manage",
      "workspace.emergency_stop",
    ];

    test.each(["ko", "en", "ja"] as const)(
      "in %s each is found by its name and by every name it had",
      async (locale) => {
        await open(everything, locale);
        const lost = rows.flatMap(({ id }) =>
          [
            nameOf(id, locale),
            ...(FORMER_SETTING_NAMES[id]?.split(" / ") ?? []),
          ].flatMap((word) =>
            typed(word).includes(nameOf(id, locale)) ? [] : [`${id}: ${word}`],
          ),
        );
        expect(lost).toEqual([]);
      },
    );

    test.each([
      ["ko", "안 쓰는 세션 삭제", "미사용 세션 삭제"],
      ["ja", "使っていないセッションの削除", "未使用セッションの削除"],
    ] as const)(
      "in %s the deletion of unused sessions is found by %s and by %s, and shown by the first alone",
      async (locale, name, former) => {
        await open(everything, locale);
        expect(typed(name)).toContain(name);
        const byFormer = typed(former);
        expect(byFormer).toContain(name);
        expect(byFormer).not.toContain(former);
      },
    );

    // What the reader may not change is not offered, whoever they are.
    test.each([
      ["an owner who is not the primary owner", coAdminMe().permissions],
      ["a member", memberMe().permissions],
      [
        "a member who may change the achievement rules",
        [...memberMe().permissions, "achievement_rule.manage" as const],
      ],
    ])("%s finds only the ones they may change", async (_who, permissions) => {
      await open(permissions);
      const wrong = rows.flatMap(({ id, section }) => {
        // Names alike in two sections are told apart by what stands under them.
        typed(nameOf(id));
        const shown = found().some(
          ([label, under]) =>
            label === nameOf(id) &&
            under?.endsWith(`› ${translate("ko", section.title)}`),
        );
        return shown === permissions.includes(changeOf(id)) ? [] : [id];
      });
      expect(wrong).toEqual([]);
    });

    test("one opens its row, in the tab it stands under", async () => {
      const { history, user } = await open(everything);
      typed("도메인 사전 확인");
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(history.location.href).toBe(
          "/settings/workspace/network-access?tab=web#web_fetch_preflight",
        ),
      );
    });
  });

  // The names each renamed screen had before still find it, in every language.
  test.each([
    [
      "ko",
      [
        ["조직 관리 키", "API 키"],
        ["모델 프로바이더", "AI 모델"],
        ["실행 설정", "세션 규칙"],
        ["패키지", "설치된 프로그램"],
        ["외부 접속 주소", "외부 사이트 접속"],
        ["개인 설정", "내 계정"],
        ["로그인 세션", "로그인한 기기"],
        ["오래된 세션 정리", "숨긴 대화"],
        ["대화 런타임", "응답 서버"],
        ["앱 연동", "Slack"],
        ["앱 연동", "GitHub"],
        ["스킬 라이브러리", "스킬"],
        ["모니터링 연동", "모니터링"],
        ["조직 API 키", "API 키"],
        ["멤버·팀", "멤버"],
        ["멤버·팀", "팀"],
        ["관리자 지정 필요", "관리자 없는 에이전트"],
        ["로그인 수단", "로그인 방법"],
      ],
    ],
    [
      "en",
      [
        ["Organization admin keys", "API keys"],
        ["Model providers", "AI models"],
        ["Execution settings", "Session rules"],
        ["Packages", "Installed software"],
        ["External addresses", "Website access"],
        ["Personal settings", "My account"],
        ["Sign-in sessions", "Signed-in devices"],
        ["Inactive session cleanup", "Hidden conversations"],
        ["Conversation runtime", "Response servers"],
        ["App integrations", "Slack"],
        ["App integrations", "GitHub"],
        ["Skill library", "Skills"],
        ["Organization API keys", "API keys"],
        ["Members & teams", "Members"],
        ["Members & teams", "Teams"],
        ["Needs a manager", "Agents without a manager"],
        ["Login", "Sign-in"],
      ],
    ],
    [
      "ja",
      [
        ["組織管理キー", "API キー"],
        ["モデルプロバイダー", "AI モデル"],
        ["実行の設定", "セッションルール"],
        ["パッケージ", "インストール済みソフトウェア"],
        ["外部接続先", "外部サイトへのアクセス"],
        ["個人設定", "アカウント"],
        ["ログインセッション", "ログイン中の端末"],
        ["古いセッションの整理", "非表示の会話"],
        ["会話ランタイム", "応答サーバー"],
        ["アプリ連携", "Slack"],
        ["アプリ連携", "GitHub"],
        ["スキルライブラリ", "スキル"],
        ["モニタリング連携", "モニタリング"],
        ["組織 API キー", "API キー"],
        ["メンバー・チーム", "メンバー"],
        ["メンバー・チーム", "チーム"],
        ["管理者未設定", "管理者がいないエージェント"],
      ],
    ],
  ] as const)(
    "in %s the names from before find the screens",
    async (locale, names) => {
      const self = me();
      const admin: AuthMeResponse = {
        ...self,
        permissions: [...self.permissions, "session.workspace_list"],
      };
      renderAt("/", { "GET /v1/auth/me": () => json(200, admin) }, locale);
      const user = await setupUser();
      await screen.findAllByRole("navigation");
      await user.keyboard("{Meta>}k{/Meta}");
      await waitFor(() => expect(input() === null).toBe(false));
      for (const [before, now] of names) {
        await user.clear(input() as HTMLInputElement);
        await user.type(input() as HTMLInputElement, before);
        expect(found().map(([label]) => label)).toContain(now);
      }
    },
  );

  test("typing narrows the rows, by a settings group's name as well", async () => {
    renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "실행 환경");
    expect(found().map(([label]) => label)).toEqual([
      "외부 사이트 접속",
      "세션 규칙",
      "응답 서버",
      "패키지 보안",
    ]);
    await user.clear(input() as HTMLInputElement);
    await user.type(input() as HTMLInputElement, "없는 화면");
    expect(found()).toEqual([]);
    // Said once the server has had its turn, not while it is waited for.
    expect(
      await within(screen.getByRole("dialog", { name: "검색" })).findByText(
        NONE,
        { selector: "p" },
      ),
    ).toBeTruthy();
  });

  test("⌘K opens it from anywhere on a Mac; K alone or with Shift does not", async () => {
    renderAt("/", signedIn);
    await ready();
    fireEvent.keyDown(document.body, { key: "k" });
    fireEvent.keyDown(document.body, {
      key: "K",
      metaKey: true,
      shiftKey: true,
    });
    expect(input()).toBeNull();
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  test("off a Mac, Ctrl+K opens it and ⌘K does not", async () => {
    platform("Win32");
    renderAt("/", signedIn);
    await ready();
    expect(searchRow().textContent).toContain("Ctrl K");
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  test("on a Mac, Ctrl+K does not open the menu", async () => {
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(stroke.defaultPrevented).toBe(false);
  });

  test("⌘K pressed while composing is ignored", async () => {
    renderAt("/", signedIn);
    await ready();
    const composing = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(composing);
    const legacy = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(legacy);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(composing.defaultPrevented).toBe(false);
    expect(legacy.defaultPrevented).toBe(false);
  });

  test("Esc closes it and hands focus back to the search row", async () => {
    renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(searchRow()));
  });

  test("opened with ⌘K, Esc hands focus back to where it was", async () => {
    renderAt("/", signedIn);
    const nav = await ready();
    const inbox = within(nav).getByRole("link", { name: /^수신함/ });
    inbox.focus();
    fireEvent.keyDown(inbox, { key: "k", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
    const user = await setupUser();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(inbox));
  });

  test("the arrows and Enter go to the row's address, with focus on its title", async () => {
    const { history } = renderAt("/", signedIn);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "성과");
    expect(found().map(([label]) => label)).toEqual(AWARD_SCREENS);
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() =>
      expect(history.location.pathname).toBe("/achievements/rules"),
    );
    expect(input()).toBeNull();
    const title = await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  test("choosing the page already shown leaves focus on the page, not lost", async () => {
    const { history } = renderAt("/agents", signedIn);
    await ready();
    const user = await openByRow();
    await user.type(input() as HTMLInputElement, "에이전트{Enter}");
    await waitFor(() => expect(input()).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe("main"));
    expect(history.location.pathname).toBe("/agents");
  });

  test("⌘K does nothing while another dialog is open", async () => {
    renderAt("/", signedIn);
    await ready();
    const other = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>다른 창</DialogTitle>
          <DialogDescription>다른 창입니다</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    await screen.findByRole("dialog", { name: "다른 창" });
    document.body.dispatchEvent(stroke);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(stroke.defaultPrevented).toBe(false);
    other.unmount();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
  });

  test("⌘K does nothing while a confirm dialog (alertdialog) is open", async () => {
    renderAt("/", signedIn);
    await ready();
    const other = render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        role="alertdialog"
        title="에이전트를 보관할까요?"
        consequence="끝나지 않은 세션은 종료됩니다."
        onConfirm={() => {}}
      />,
    );
    await screen.findByRole("alertdialog", { name: "에이전트를 보관할까요?" });
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(stroke.defaultPrevented).toBe(false);
    other.unmount();
  });

  test("a dialog element left in the page closed does not stop ⌘K", async () => {
    renderAt("/", signedIn);
    await ready();
    const closed = render(
      <>
        <div role="dialog" data-state="closed" />
        <div role="alertdialog" data-state="closed" />
      </>,
    );
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(input()));
    closed.unmount();
  });

  test("⌘K pressed again while the search is open keeps it open and stays the app's", async () => {
    renderAt("/", signedIn);
    await ready();
    await openByRow();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    expect(stroke.defaultPrevented).toBe(true);
    expect(input()).not.toBeNull();
  });

  test("Alt+⌘K does not open it and is left to the browser", async () => {
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(input()).toBeNull();
    expect(stroke.defaultPrevented).toBe(false);
  });

  test("⌘K is taken from the browser when it opens the menu", async () => {
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    expect(stroke.defaultPrevented).toBe(true);
    await waitFor(() => expect(input()).not.toBeNull());
  });

  test("off a Mac, Ctrl+K is taken from the browser when it opens the menu", async () => {
    platform("Win32");
    renderAt("/", signedIn);
    await ready();
    const stroke = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(stroke);
    expect(stroke.defaultPrevented).toBe(true);
    await waitFor(() => expect(input()).not.toBeNull());
  });
});
