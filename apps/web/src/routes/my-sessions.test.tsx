import { afterEach, describe, expect, test } from "bun:test";
import {
  SESSION_STATE_VALUES,
  type SessionSummary,
  sessionStateOf,
} from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { json, me } from "../test-support/fake-api.ts";
import { ASSISTANT_ID, fakeAssistant } from "../test-support/fake-assistant.ts";
import {
  followUp,
  SET_AT,
  wait,
  waitEvent,
  watchServer,
} from "../test-support/fake-watches.ts";
import {
  workAgent,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { rowMenuOf } from "../test-support/session-parts.ts";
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
      const states = params.get("state")?.split(",");
      return !states || states.includes(sessionStateOf(one));
    });
  const routes: Routes = {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/sessions": (request) => {
      const { searchParams } = new URL(request.url);
      const limit = Number(searchParams.get("limit") ?? 50);
      const from = Number(searchParams.get("cursor") ?? 0);
      // The sidebar's own lists ask for fewer.
      if (limit === 50) asked.push(searchParams.toString());
      const all = matching(searchParams);
      return json(200, {
        items: all.slice(from, from + limit),
        next_cursor: from + limit < all.length ? String(from + limit) : null,
      });
    },
    "GET /v1/sessions/counts": () =>
      json(200, {
        // What the screen reads is `states`.
        counts: {
          queued: 0,
          running: 0,
          needs_input: 0,
          idle: 0,
          stopped: 0,
          failed: 0,
          cut_off: 0,
        },
        total: sessions.length,
        states: Object.fromEntries(
          SESSION_STATE_VALUES.map((state) => [
            state,
            sessions.filter((one) => sessionStateOf(one) === state).length,
          ]),
        ),
      }),
  };
  return { asked, routes };
}

const five = () => [
  session("답을 기다림", "needs_input", { cost_usd: "1.25" }),
  session("일하는 중", "running", { cost_usd: "0.50" }),
  session("줄 서 있음", "queued", { cost_usd: "0" }),
  session("끝낸 일", "idle", {
    admission_state: "closed",
    cost_usd: "2.00",
  }),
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
      expect(tabs()).toEqual([
        "전체 5",
        "답변 대기 1",
        "진행 중 2",
        "쉬는 중·멈춤 1",
        "종료됨 1",
      ]),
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

  test("the watching tab lists what is watched with its count, and neither the table nor the panel", async () => {
    const watched = session("웹훅 고치기", "idle");
    const { routes } = server([watched, session("다른 일", "idle")]);
    renderAt("/my-sessions", {
      ...routes,
      "GET /v1/watches": watchServer([
        wait({ session_id: watched.id }),
        followUp(),
      ]),
    });
    // A watched row says it is watched, and no other does.
    await waitFor(async () =>
      expect(
        within(await table())
          .getAllByRole("row")
          .slice(1, -1)
          .map((row) => row.textContent?.includes("지켜보는 중")),
      ).toEqual([true, false]),
    );
    const user = await setupUser();
    await user.click(screen.getByRole("tab", { name: /추적 중인 작업\s*2/ }));
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(document.querySelector("[data-slot=my-session-panel]")).toBeNull();
    const list = within(
      screen.getByRole("region", { name: "추적 중인 작업" }),
    ).getAllByRole("listitem");
    expect(list).toHaveLength(2);
    expect(list[0]?.textContent).toContain("PR #491 · CI가 끝나면");
    expect(list[0]?.textContent).toContain("12월 21일까지");
    expect(list[0]?.textContent).toContain("요청한 사람 Owner");
    expect(list[1]?.textContent).toContain("다음 리마인드 12월 17일 09:00");
    // A line of a thread with no session has nowhere to open.
    expect(
      list.map((item) =>
        within(item)
          .queryByRole("link", { name: /세션에서 보기/ })
          ?.getAttribute("href"),
      ),
    ).toEqual([`/sessions/${watched.id}`, undefined]);
  });

  test("one the reader's assistant set goes by the assistant's name, and one of an agent out of sight by none", async () => {
    renderAt("/my-sessions?tab=watching", {
      ...server(five()).routes,
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/assistant": () =>
        json(200, { assistant: fakeAssistant({ name: "새벽 비서" }) }),
      "GET /v1/watches": watchServer([
        { ...followUp(), agent_id: ASSISTANT_ID },
        followUp(),
      ]),
    });
    await screen.findByText("새벽 비서");
    expect(screen.getAllByText("볼 수 없는 에이전트")).toHaveLength(1);
  });

  test("the open tab is slid into view again once the counts have widened the tabs", async () => {
    const seen: string[] = [];
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement) {
      if (this.getAttribute("role") === "tab") seen.push(String(tabs()));
    };
    try {
      renderAt("/my-sessions?tab=watching", {
        ...server(five()).routes,
        "GET /v1/watches": watchServer([wait()]),
      });
      await waitFor(() =>
        expect(seen.at(-1)).toBe(
          "전체 5,답변 대기 1,진행 중 2,쉬는 중·멈춤 1,종료됨 1,추적 중인 작업 1",
        ),
      );
    } finally {
      Element.prototype.scrollIntoView = scroll;
    }
  });

  test("the place of the follow-ups is held until they are read, and goes where there are none", async () => {
    const read = Promise.withResolvers<void>();
    const answer = watchServer([]);
    renderAt("/my-sessions", {
      ...server(five()).routes,
      "GET /v1/watches": async (request) => {
        await read.promise;
        return answer(request);
      },
    });
    await table();
    const held = () => screen.queryByText("지켜보는 일을 불러오는 중");
    expect(held() === null).toBe(false);
    read.resolve();
    await waitFor(() => expect(held() === null).toBe(true));
  });

  test("the follow-ups section lists open ones, folds the ended, and an opened wait says what came in", async () => {
    renderAt("/my-sessions?tab=watching", {
      ...server(five()).routes,
      "GET /v1/watches": watchServer(
        [wait()],
        [
          wait({
            state: "ended",
            end_reason: "expired",
            ended_at: SET_AT,
            note: null,
          }),
        ],
      ),
    });
    const user = await setupUser();
    const section = within(
      await screen.findByRole("region", { name: "추적 중인 작업" }),
    );
    await user.click(await section.findByRole("button", { name: /자세히/ }));
    expect(section.getByText("아직 들어온 것이 없습니다.")).toBeTruthy();
    await user.click(section.getByRole("button", { name: /끝난 것\s*1/ }));
    expect(await section.findByText(/12월 14일 · 기한이 지남/)).toBeTruthy();
  });

  test("auto-replies turned off have a button to turn them on while their pull request is open, and none once it is over", async () => {
    const off = (number: number) =>
      wait({
        state: "ended",
        follows: true,
        end_reason: "cancelled_by_person",
        ended_at: SET_AT,
        note: null,
        target: {
          kind: "pr_review",
          repository: "acme/api",
          pull_request_number: number,
          url: `https://github.com/acme/api/pull/${number}`,
        },
        ...(number === 491 && { can_turn_on: true }),
      });
    renderAt("/my-sessions?tab=watching", {
      ...server(five()).routes,
      "GET /v1/watches": watchServer([], [off(491), off(492)]),
    });
    const section = within(
      await screen.findByRole("region", { name: "추적 중인 작업" }),
    );
    await (await setupUser()).click(
      await section.findByRole("button", { name: /끝난 것\s*2/ }),
    );
    await section.findByText(/#492/);
    expect(
      section
        .getAllByRole("button", { name: /자동 응답/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["PR #491 자동 응답 켜기"]);
  });

  test("a wait of a newer server, on no pull request and in no session, lists as unknown and links nowhere", async () => {
    const newer = wait({
      state: "held",
      held_reason: "newer_reason" as never,
      session_id: null as never,
      target: {
        kind: "newer_kind" as never,
        repository: null as never,
        pull_request_number: null,
        url: null,
      },
      events: [waitEvent({ state: "delivered" })],
    });
    renderAt(
      "/my-sessions?tab=watching",
      {
        ...server(five()).routes,
        "GET /v1/watches": watchServer([newer]),
      },
      "ko",
      "warn",
    );
    const section = within(
      await screen.findByRole("region", { name: "추적 중인 작업" }),
    );
    await (await setupUser()).click(
      await section.findByRole("button", { name: "자세히: 알 수 없음" }),
    );
    const item = section.getAllByRole("listitem")[0] as HTMLElement;
    expect(item.textContent).toContain("멈춤");
    expect(item.textContent).not.toMatch(/PR|null/);
    expect(
      within(item)
        .queryAllByRole("link")
        .map((link) => link.getAttribute("href"))
        .filter((href) => href?.startsWith("/sessions/")),
    ).toEqual([]);
  });

  test("turning one off asks first", async () => {
    const line = wait();
    const { api } = renderAt("/my-sessions?tab=watching", {
      ...server(five()).routes,
      "GET /v1/watches": watchServer([line]),
      [`POST /v1/waits/${line.wait.id}/cancel`]: () =>
        json(200, { wait: line.wait, receipt_id: crypto.randomUUID() }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: /끄기/ }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 일을 더 지켜보지 않을까요?",
    });
    const posted = () => api.calls.filter((call) => call.method === "POST");
    expect(posted()).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "끄기" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
  });

  test("a wait of mine that stopped marks its session's row with why, out of the waiting count", async () => {
    const stopped = session("고치다 멈춘 일", "idle");
    renderAt("/my-sessions", {
      ...server([stopped, session("다른 일", "idle")]).routes,
      "GET /v1/pending-requests": () =>
        json(200, {
          items: [],
          more: false,
          stopped_waits: [
            {
              wait_id: crypto.randomUUID(),
              session_id: stopped.id,
              session_title: stopped.title,
              agent_id: crypto.randomUUID(),
              agent_name: null,
              reason: "same_failure",
              repository: "hanbit/payments",
              pull_request_number: 491,
              stopped_at: SET_AT,
            },
          ],
        }),
    });
    await waitFor(async () =>
      expect(
        within(await table())
          .getAllByRole("row")
          .slice(1, -1)
          .map((row) =>
            row.textContent?.includes("사람이 볼 일 · 같은 실패 세 번"),
          ),
      ).toEqual([true, false]),
    );
    expect(tabs().some((tab) => tab?.startsWith("답변 대기"))).toBe(false);
    expect(panel().getByRole("link", { name: "세션 열기" })).toBeTruthy();
  });

  test("picking an agent keeps to my sessions with it, in the list and in the tabs' counts, through a change of tab", async () => {
    const user = await setupUser();
    const agent = workAgent("리뷰 도우미");
    const { api, history } = renderAt("/my-sessions", {
      ...server(five()).routes,
      "GET /v1/agents": () => json(200, { items: [agent], next_cursor: null }),
    });
    const select = await screen.findByRole("combobox", { name: "에이전트" });
    await within(select).findByRole("option", { name: "리뷰 도우미" });
    await user.selectOptions(select, agent.id);
    await waitFor(() =>
      expect(history.location.search).toBe(`?agent_id=${agent.id}`),
    );
    const last = (path: string) =>
      new URLSearchParams(
        api.calls
          .filter(
            (call) =>
              call.path === path &&
              /limit=50|by=state/.test(call.search) &&
              call.search.includes("relation=started"),
          )
          .at(-1)?.search,
      );
    await waitFor(() => {
      expect(last("/v1/sessions").get("agent_id")).toBe(agent.id);
      expect(last("/v1/sessions/counts").get("agent_id")).toBe(agent.id);
    });
    await user.click(await screen.findByRole("tab", { name: /^종료/ }));
    await waitFor(() =>
      expect(history.location.search).toBe(`?tab=ended&agent_id=${agent.id}`),
    );
    await user.selectOptions(select, "all");
    await waitFor(() => expect(history.location.search).toBe("?tab=ended"));
  });

  test("a session of an agent out of the viewer's sight says so in place of a name", async () => {
    renderAt(
      "/my-sessions",
      server([session("가린 일", "idle", { agent: null, agent_hidden: true })])
        .routes,
    );
    const row = within(await table()).getAllByRole("row")[1] as HTMLElement;
    expect(row.querySelector("[data-slot=hidden-agent]") === null).toBe(false);
    expect(panel().getByText("볼 수 없는 에이전트")).toBeTruthy();
  });

  test("the done tab loads ended sessions at once", async () => {
    const { asked, routes } = server(five());
    const { history } = renderAt("/my-sessions?tab=ended", routes);
    expect(await titles()).toEqual(["끝낸 일"]);
    expect(history.location.search).toBe("?tab=ended");
    expect(
      asked.map((query) => new URLSearchParams(query).get("state")),
    ).toEqual(["ended"]);
  });

  test("a session its rules closed failed or undecided is ended as any other, and waits for no one", async () => {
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
    expect(states).toEqual(["종료됨", "종료됨"]);
    await waitFor(() =>
      expect(tabs()).toEqual(["전체 3", "진행 중 1", "종료됨 2"]),
    );
  });

  test("a tab with nothing in it is left out, but not the open one", async () => {
    renderAt(
      "/my-sessions?tab=ended",
      server([session("일하는 중", "running")]).routes,
    );
    expect(await screen.findByText("이 상태의 세션이 없습니다.")).toBeTruthy();
    await waitFor(() =>
      expect(tabs()).toEqual(["전체 1", "진행 중 1", "종료됨"]),
    );
  });

  test("the total line sums their cost; the pages under it count them", async () => {
    renderAt("/my-sessions", server(five()).routes);
    const foot = within(await table())
      .getAllByRole("row")
      .at(-1) as HTMLElement;
    expect(foot.textContent).toContain("비용 합계");
    expect(foot.querySelector("[data-slot=table-sum]")?.textContent).toBe(
      "$4.00",
    );
  });

  test("my sessions page by what the window holds", async () => {
    const user = await setupUser();
    const { asked, routes } = server(
      Array.from({ length: 15 }, (_, at) => session(`일 ${at + 1}`, "idle")),
    );
    const { history } = renderAt("/my-sessions", routes);
    expect(await titles()).toHaveLength(10);
    expect(await screen.findByText("15개 가운데 1–10")).toBeTruthy();
    expect(screen.getAllByText("이 쪽 비용 합계").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "다음" }));
    await waitFor(async () =>
      expect(await titles()).toEqual([
        "일 11",
        "일 12",
        "일 13",
        "일 14",
        "일 15",
      ]),
    );
    expect(history.location.search).toBe("?from=11");
    // One read held both pages.
    expect(asked).toHaveLength(1);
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

  test("the panel says who sees the session and what happened, and renames it for who may", async () => {
    globalThis.ResizeObserver = frameOf(1400);
    const mine = session("일하는 중", "running");
    const other = session("남의 일", "running");
    const at = (id: string, renamable: boolean, one: SessionSummary) => ({
      [`GET /v1/sessions/${id}`]: () =>
        json(200, { ...workSessionDetail(one), renamable }),
      [`GET /v1/sessions/${id}/share`]: () =>
        json(200, {
          session_id: id,
          scope: "private",
          user_ids: [],
          team_ids: [],
          revision: 1,
          updated_by: null,
          updated_at: null,
          audience_limited: false,
        }),
      [`GET /v1/sessions/${id}/turns`]: () =>
        json(200, {
          items: [
            {
              turn_id: "1",
              session_id: id,
              status: "running",
              message: "시작해 줘",
              channel: "web",
              created_by: one.created_by,
              slack_permalink: null,
              terminal_reason: null,
              checkpoint_revision: null,
              created_at: one.created_at,
              started_at: one.created_at,
              ended_at: null,
            },
          ],
          next_cursor: null,
        }),
    });
    const user = await setupUser();
    renderAt("/my-sessions", {
      ...server([mine, other]).routes,
      ...at(mine.id, true, mine),
      ...at(other.id, false, other),
    });
    await waitFor(() =>
      expect(
        panel().queryAllByRole("button", { name: /이름 바꾸기/ }),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(panel().queryAllByText("나만 보기")).toHaveLength(1),
    );
    await waitFor(() =>
      expect(panel().queryAllByText("세션 시작")).toHaveLength(1),
    );
    await user.click(
      within(await table()).getByRole("link", { name: "남의 일" }),
    );
    await waitFor(() =>
      expect(panel().queryAllByText("나만 보기")).toHaveLength(1),
    );
    expect(
      panel().queryAllByRole("button", { name: /이름 바꾸기/ }),
    ).toHaveLength(0);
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

  test("each row takes one Tab stop, and its menu beside it", async () => {
    renderAt("/my-sessions", server(five()).routes);
    for (const row of within(await table())
      .getAllByRole("row")
      .slice(1, -1)) {
      expect(
        Array.from(row.querySelectorAll("a, button, [tabindex='0']")).map(
          ({ tagName }) => tagName,
        ),
      ).toEqual(["A", "BUTTON"]);
    }
  });

  test("a row's menu asks what may be done only once opened, hides in place without picking the row, and takes it back", async () => {
    const sessions = [...five()];
    const gone = sessions[2] as SessionSummary;
    const id = crypto.randomUUID();
    const hidden = "/v1/workspace/hidden-conversations";
    let out = false;
    const app = renderAt("/my-sessions", {
      ...server(sessions).routes,
      "GET /v1/sessions": () =>
        json(200, {
          items: sessions.filter((one) => !out || one !== gone),
          next_cursor: null,
        }),
      "GET /v1/conversation-hiding": () =>
        json(200, { may_hide: true, may_delete: false, hidden: null }),
      [`POST ${hidden}`]: () => {
        out = true;
        return json(201, {
          id,
          state: "hidden",
          hidden_at: SET_AT,
          hidden_by_user_id: null,
          delete_reason: null,
          delete_after: null,
          deleted_at: null,
          deletion_released_at: null,
          name_id: gone.id,
          restorable: true,
          conversation: null,
        });
      },
      [`POST ${hidden}/${id}/restore`]: () => {
        out = false;
        return new Response(null, { status: 204 });
      },
    });
    const all = await titles();
    const asks = () =>
      app.api.calls.filter(({ path }) => path === "/v1/conversation-hiding");
    const picked = () =>
      document.querySelector("tr[data-selected] a")?.textContent;
    const before = picked();
    expect(before).toBe("답을 기다림");
    expect(asks()).toHaveLength(0);
    const menu = await rowMenuOf("줄 서 있음");
    expect(asks()).toHaveLength(1);
    const user = await setupUser();
    await user.click(menu);
    await user.click(
      within(menu).getByRole("menuitem", { name: "대화 숨기기" }),
    );
    await waitFor(async () =>
      expect(await titles()).toEqual(all.filter((one) => one !== "줄 서 있음")),
    );
    expect(app.history.location.pathname).toBe("/my-sessions");
    expect(picked()).toBe(before);
    await user.click(await screen.findByRole("button", { name: "되돌리기" }));
    await waitFor(async () => expect(await titles()).toEqual(all));
  });

  test.each([
    ["hidden", null, /^이미 숨긴 대화입니다\.$/],
    [
      "booked for deletion",
      "2027-01-08T05:20:00.000Z",
      /^이미 삭제 예정인 대화입니다\. .*1월 8일.*까지 취소할 수 있습니다\.$/,
    ],
  ])(
    "the menu of a row %s since the list was read says so, not that it is not allowed, and reads the list again",
    async (_, delete_after, words) => {
      const sessions = [...five()];
      const gone = sessions[2] as SessionSummary;
      let out = false;
      renderAt("/my-sessions", {
        ...server(sessions).routes,
        "GET /v1/sessions": () =>
          json(200, {
            items: sessions.filter((one) => !out || one !== gone),
            next_cursor: null,
          }),
        "GET /v1/conversation-hiding": () => {
          out = true;
          return json(200, {
            may_hide: false,
            may_delete: false,
            hidden: {
              id: null,
              hidden_at: SET_AT,
              restored_by: "you",
              delete_after,
              deletion: null,
              in_slack: false,
            },
          });
        },
      });
      const all = await titles();
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "대화 메뉴: 줄 서 있음" }),
      );
      await waitFor(async () =>
        expect(await titles()).toEqual(
          all.filter((one) => one !== "줄 서 있음"),
        ),
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=toast]")?.textContent,
        ).toMatch(words),
      );
      expect(document.body.textContent).not.toContain("권한이 없습니다");
    },
  );
});

describe("the address", () => {
  test("keeps a known tab and drops the rest", () => {
    expect(mySessionsSearch({ tab: "ended" })).toEqual({ tab: "ended" });
    expect(mySessionsSearch({ tab: "all" })).toEqual({});
    expect(mySessionsSearch({ tab: "watching", page: "x" })).toEqual({
      tab: "watching",
    });
    expect(mySessionsSearch({ tab: "nope" })).toEqual({});
  });
});
