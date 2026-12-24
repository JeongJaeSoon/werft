import { afterEach, describe, expect, test } from "bun:test";
import type { SessionSummary } from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { json, me } from "../test-support/fake-api.ts";
import { workSession } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { mySessionsSearch } from "./my-sessions.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const realResizeObserver = globalThis.ResizeObserver;
afterEach(() => {
  setViewport({ width: 1440, height: 900 });
  globalThis.ResizeObserver = realResizeObserver;
});

/** happy-dom lays nothing out: this tells the layout how wide it is. */
const frameOf = (width: number) =>
  class {
    constructor(private readonly heard: ResizeObserverCallback) {}
    observe(target: Element) {
      if (target.getAttribute("data-slot") !== "detail-layout") return;
      this.heard(
        [{ contentRect: { width } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;

const session = (
  title: string,
  status: SessionSummary["status"],
  over: Partial<SessionSummary> = {},
): SessionSummary => ({ ...workSession(title, status), ...over });

/** Answers the list and its counts as the API does, and keeps what was asked. */
function server(sessions: readonly SessionSummary[]) {
  const asked: string[] = [];
  const matching = (params: URLSearchParams) =>
    sessions.filter((one) => {
      const status = params.get("status")?.split(",");
      const admission = params.get("admission_state")?.split(",");
      return (
        (!status || status.includes(one.status)) &&
        (!admission || admission.includes(one.admission_state))
      );
    });
  const routes: Routes = {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/sessions": (request) => {
      const { searchParams } = new URL(request.url);
      const limit = Number(searchParams.get("limit") ?? 50);
      const from = Number(searchParams.get("cursor") ?? 0);
      // The sidebar's own lists ask for fewer.
      if (limit === 12) asked.push(searchParams.toString());
      const all = matching(searchParams);
      return json(200, {
        items: all.slice(from, from + limit),
        next_cursor: from + limit < all.length ? String(from + limit) : null,
      });
    },
    "GET /v1/sessions/counts": (request) => {
      const all = matching(new URL(request.url).searchParams);
      const of = (status: SessionSummary["status"]) =>
        all.filter((one) => one.status === status).length;
      return json(200, {
        counts: {
          queued: of("queued"),
          running: of("running"),
          needs_input: of("needs_input"),
          idle: of("idle"),
          stopped: of("stopped"),
          failed: of("failed"),
          cut_off: 0,
        },
        total: all.length,
      });
    },
  };
  return { asked, routes };
}

const five = () => [
  session("답을 기다림", "needs_input", { cost_usd: "1.25" }),
  session("일하는 중", "running", { cost_usd: "0.50" }),
  session("줄 서 있음", "queued", { cost_usd: "0" }),
  session("끝낸 일", "idle", { admission_state: "closed", cost_usd: "2.00" }),
  session("멈춘 일", "stopped", {
    admission_state: "stopped",
    cost_usd: "0.25",
  }),
];

const table = () => screen.findByRole("table");
const titles = async () =>
  within(await table())
    .getAllByRole("row")
    .slice(1, -1)
    .map((row) => row.querySelector("a")?.textContent);
const tabs = () =>
  screen
    .getAllByRole("tab")
    .map((tab) => tab.textContent?.replace(/\s+/g, " ").trim());
const panel = () =>
  within(document.querySelector("[data-slot=my-session-panel]") as HTMLElement);

describe("my sessions (/my-sessions)", () => {
  for (const [locale, title, intro] of [
    ["ko", "내 세션", "내가 시작한 세션입니다."],
    ["en", "My sessions", "Sessions you started."],
    ["ja", "自分のセッション", "自分が開始したセッションです。"],
  ] as const) {
    test(`opens on its own address and says what it lists (${locale})`, async () => {
      const { history } = renderAt(
        "/my-sessions",
        server(five()).routes,
        locale,
      );
      await screen.findByRole("heading", { level: 1, name: title });
      expect(history.location.pathname).toBe("/my-sessions");
      expect(document.body.textContent).toContain(intro);
    });
  }

  test("my sessions tab through all, waiting, running, done", async () => {
    const user = await setupUser();
    const { asked, routes } = server(five());
    renderAt("/my-sessions", routes);
    expect(await titles()).toHaveLength(5);
    await waitFor(() =>
      expect(tabs()).toEqual(["전체 5", "답변 대기 1", "진행 중 2", "끝남 2"]),
    );
    await user.click(screen.getByRole("tab", { name: /진행 중/ }));
    await waitFor(async () =>
      expect(await titles()).toEqual(["일하는 중", "줄 서 있음"]),
    );
    await user.click(screen.getByRole("tab", { name: /답변 대기/ }));
    await waitFor(async () => expect(await titles()).toEqual(["답을 기다림"]));
    // Every tab keeps to the sessions the person started.
    expect(asked.every((query) => query.includes("relation=started"))).toBe(
      true,
    );
  });

  test("the done tab loads ended sessions at once", async () => {
    const { asked, routes } = server(five());
    const { history } = renderAt("/my-sessions?tab=ended", routes);
    expect(await titles()).toEqual(["끝낸 일", "멈춘 일"]);
    expect(history.location.search).toBe("?tab=ended");
    expect(
      asked.map((query) => new URLSearchParams(query).get("admission_state")),
    ).toEqual(["closed,stopped"]);
  });

  test("a session its rules closed failed or undecided is failed among the ended, and waits for no one", async () => {
    const closed = { admission_state: "closed" } as const;
    const { routes } = server([
      session("마친 일", "stopped", closed),
      session("실패한 채 닫힌 일", "stopped", {
        ...closed,
        closed_unfinished: true,
      }),
      session("일하는 중", "running"),
    ]);
    renderAt("/my-sessions?tab=ended", routes);
    expect(await titles()).toEqual(["마친 일", "실패한 채 닫힌 일"]);
    const states = within(await table())
      .getAllByRole("row")
      .slice(1, -1)
      .map((row) => row.querySelector("[data-slot=status-text]")?.textContent);
    expect(states).toEqual(["마침", "실패"]);
    await waitFor(() =>
      expect(tabs()).toEqual(["전체 3", "진행 중 1", "끝남 2"]),
    );
  });

  test("a tab with nothing in it is left out, but not the open one", async () => {
    renderAt(
      "/my-sessions?tab=ended",
      server([session("일하는 중", "running")]).routes,
    );
    expect(await screen.findByText("이 상태의 세션이 없습니다.")).toBeTruthy();
    await waitFor(() =>
      expect(tabs()).toEqual(["전체 1", "진행 중 1", "끝남 0"]),
    );
  });

  test("the total line counts sessions and their cost", async () => {
    renderAt("/my-sessions", server(five()).routes);
    const foot = within(await table())
      .getAllByRole("row")
      .at(-1) as HTMLElement;
    expect(foot.textContent).toContain("5개");
    expect(foot.textContent).toContain("비용 합계");
    expect(foot.querySelector("[data-slot=table-sum]")?.textContent).toBe(
      "$4.00",
    );
  });

  test("my sessions page by twelve", async () => {
    const user = await setupUser();
    const { asked, routes } = server(
      Array.from({ length: 15 }, (_, at) => session(`일 ${at + 1}`, "idle")),
    );
    const { history } = renderAt("/my-sessions", routes);
    expect(await titles()).toHaveLength(12);
    expect(await screen.findByText("15개 가운데 1–12")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^2/ }));
    await waitFor(async () =>
      expect(await titles()).toEqual(["일 13", "일 14", "일 15"]),
    );
    expect(history.location.search).toBe("?page=2");
    expect(asked.at(-1)).toContain("cursor=12");
  });

  test("with no session at all it says how one begins", async () => {
    renderAt("/my-sessions", server([]).routes);
    expect(
      await screen.findByText(/^아직 세션이 없습니다\. 에이전트에게/),
    ).toBeTruthy();
    expect(document.querySelectorAll("[data-slot=detail-panel]")).toHaveLength(
      0,
    );
  });

  test("a picked row's details show beside the list and take the keyboard", async () => {
    globalThis.ResizeObserver = frameOf(1400);
    const user = await setupUser();
    const { history } = renderAt("/my-sessions", server(five()).routes);
    // The first row is picked to begin with, and focus stays on the page.
    await waitFor(() =>
      expect(panel().getByRole("heading").textContent).toBe("답을 기다림"),
    );
    expect(document.activeElement?.tagName).toBe("BODY");
    await user.click(
      within(await table()).getByRole("link", { name: "일하는 중" }),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("일하는 중"),
    );
    expect(document.activeElement?.tagName).toBe("H2");
    expect(history.location.pathname).toBe("/my-sessions");
    expect(
      panel().getByRole("link", { name: "대화 열기" }).getAttribute("href"),
    ).toMatch(/^\/sessions\//);
  });

  test("on a phone the picked row opens as a sheet, and closing it gives the row focus back", async () => {
    setViewport({ width: 390, height: 844 });
    globalThis.ResizeObserver = frameOf(358);
    const user = await setupUser();
    renderAt("/my-sessions", server(five()).routes);
    const link = within(await table()).getByRole("link", {
      name: "일하는 중",
    });
    await user.click(link);
    const sheet = await screen.findByRole("dialog", { name: "상세" });
    expect(
      within(sheet).getByRole("heading", { name: "일하는 중" }).tagName,
    ).toBe("H2");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("일하는 중"),
    );
    expect(document.activeElement?.tagName).toBe("A");
  });

  test("each row takes one Tab stop", async () => {
    renderAt("/my-sessions", server(five()).routes);
    for (const row of within(await table())
      .getAllByRole("row")
      .slice(1, -1)) {
      expect(row.querySelectorAll("a, button, [tabindex='0']")).toHaveLength(1);
    }
  });
});

describe("the address", () => {
  test("keeps a known tab and a page past the first, and drops the rest", () => {
    expect(mySessionsSearch({ tab: "ended", page: "3" })).toEqual({
      tab: "ended",
      page: 3,
    });
    expect(mySessionsSearch({ tab: "all", page: 1 })).toEqual({});
    expect(mySessionsSearch({ tab: "watching", page: "x" })).toEqual({});
  });
});
