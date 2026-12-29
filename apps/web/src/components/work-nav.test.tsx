import { afterEach, describe, expect, test } from "bun:test";
import type { SessionSummary } from "@werft-ai/contracts";
import { json, me } from "../test-support/fake-api.ts";
import {
  workAgent,
  workRoutes,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { SIDEBAR_FOLD_STORAGE_KEY } from "./sidebar-fold.ts";
import {
  countFolded,
  isWorkPath,
  rowsShown,
  startsConversations,
  workAgents,
  workSessions,
} from "./work-nav.tsx";

const { fireEvent, renderAt, screen, waitFor, within } = await appHarness();

const signedIn = { "GET /v1/auth/me": () => json(200, me()) };

afterEach(() => localStorage.clear());

describe("which side an address is on", () => {
  for (const [path, work] of [
    ["/inbox", true],
    ["/inbox/", true],
    ["/my-sessions", true],
    ["/dm", true],
    ["/dm/abc", true],
    ["/sessions/abc", true],
    ["/sessions/abc/", true],
    ["/sessions/abc/carry", true],
    ["/sessions", false],
    ["/sessions/", false],
    ["/", false],
    ["/agents", false],
    ["/inboxes", false],
    ["/dms", false],
  ] as const) {
    test(`${path} → ${work ? "work" : "admin"}`, () => {
      expect(isWorkPath(path)).toBe(work);
    });
  }
});

describe("a phone's new-conversation button", () => {
  for (const [path, shown] of [
    ["/inbox", true],
    ["/my-sessions", true],
    ["/dm/abc", true],
    ["/sessions/abc", true],
    ["/account", false],
    ["/settings/linked-accounts", false],
    ["/teams", false],
    ["/teams/abc", false],
    ["/settings", false],
  ] as const) {
    test(`${path} → ${shown ? "shown" : "none"}`, () => {
      expect(startsConversations(path)).toBe(shown);
    });
  }
});

describe("the work side's order", () => {
  test("agents: waiting, then running, then the rest in the list's order; drafts and paused ones are left out, a stopped one stays", () => {
    const listed = workAgents([
      workAgent("쉬는 1"),
      workAgent("진행 1", { running: 2 }),
      workAgent("초안", { activation: "draft" }),
      workAgent("정지됨", { stopped: true }),
      workAgent("대기 1", { waiting: 1, running: 3 }),
      workAgent("꺼짐", { activation: "inactive" }),
      workAgent("쉬는 2"),
      workAgent("대기 2", { waiting: 4 }),
    ]);
    expect(listed.map((agent) => agent.name)).toEqual([
      "대기 1",
      "대기 2",
      "진행 1",
      "쉬는 1",
      "정지됨",
      "쉬는 2",
    ]);
  });

  test("sessions: each once, the first read of it kept; waiting, then running or queued, then the rest", () => {
    const waitingOne = workSession("대기 1", "needs_input");
    const running = workSession("진행 1", "running");
    const ended = workSession("끝남 1", "idle");
    const listed = workSessions([
      [waitingOne],
      [running],
      [
        ended,
        // A later read that saw it before it began waiting.
        { ...waitingOne, status: "running" },
        workSession("줄 선 1", "queued"),
        running,
        workSession("실패 1", "failed"),
      ],
    ]);
    expect(listed.map((session) => [session.title, session.status])).toEqual([
      ["대기 1", "needs_input"],
      ["진행 1", "running"],
      ["줄 선 1", "queued"],
      ["끝남 1", "idle"],
      ["실패 1", "failed"],
    ]);
  });

  const ids = (...names: string[]) => names.map((id) => ({ id }));
  const EIGHT = ids("a", "b", "c", "d", "e", "f", "g", "h");

  for (const [current, expected] of [
    [undefined, ["a", "b", "c", "d", "e", "f"]],
    ["c", ["a", "b", "c", "d", "e", "f"]],
    ["f", ["a", "b", "c", "d", "e", "f"]],
    ["g", ["a", "b", "c", "d", "e", "g"]],
    ["z", ["a", "b", "c", "d", "e", "z"]],
  ] as const) {
    test(`six rows with ${current ?? "nothing"} open: ${expected.join("")}`, () => {
      const open = current === undefined ? undefined : { id: current };
      expect(rowsShown(EIGHT, 6, open).map((row) => row.id)).toEqual([
        ...expected,
      ]);
    });
  }

  test("fewer rows than the room: all of them, the open one once", () => {
    expect(rowsShown(ids("a", "b"), 6, { id: "b" }).map((r) => r.id)).toEqual([
      "a",
      "b",
    ]);
  });

  for (const [total, folded] of [
    [999, undefined],
    [1_000, "1k"],
    [1_001, "1k+"],
  ] as const) {
    test(`folded, ${total} reads ${folded ?? "as it is"}`, () => {
      expect(countFolded(total)).toBe(folded);
    });
  }
});

describe("the work side's rows", () => {
  const AGENT = "결제 담당";
  // Newest first, as GET /v1/sessions answers.
  const sessions = () => [
    workSession("끝남 1", "idle"),
    workSession("진행 1", "running"),
    workSession("끝남 2", "idle"),
    workSession("대기 1", "needs_input"),
    workSession("줄 선 1", "queued"),
    workSession("끝남 3", "idle"),
    workSession("대기 2", "needs_input"),
    workSession("실패 1", "failed"),
  ];
  const group = (name: string) => screen.getByRole("group", { name });
  const sessionRows = () =>
    within(group("세션"))
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/sessions/"))
      .map((link) => link.getAttribute("title"));
  const agentRows = () =>
    within(group("에이전트"))
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/dm/"))
      .map((link) => link.getAttribute("title"));
  const moreOf = (name: string) =>
    within(group(name))
      .queryAllByRole("link")
      .filter((link) => link.textContent?.endsWith("더 보기"))
      .map((link) => [link.textContent, link.getAttribute("href")]);

  test("sessions read waiting first, six of them, the heading's total and the rest's count", async () => {
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({ sessions: sessions() }),
    });
    await waitFor(() => expect(sessionRows()).toHaveLength(6));
    expect(sessionRows()).toEqual([
      `${AGENT} · 대기 1`,
      `${AGENT} · 대기 2`,
      `${AGENT} · 진행 1`,
      `${AGENT} · 줄 선 1`,
      `${AGENT} · 끝남 1`,
      `${AGENT} · 끝남 2`,
    ]);
    expect(moreOf("세션")).toEqual([]);
    const all = within(group("세션")).getByRole("link", {
      name: "전체 8, 세션 모두 보기",
    });
    expect([all.textContent, all.getAttribute("href")]).toEqual([
      "전체 8",
      "/my-sessions",
    ]);
  });

  test("a session of an agent the person may not see says that and hints at no name", async () => {
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({
        sessions: [
          {
            ...workSession("가린 일", "idle"),
            agent: null,
            agent_hidden: true,
          },
        ],
      }),
    });
    await waitFor(() =>
      expect(sessionRows()).toEqual(["볼 수 없는 에이전트 · 가린 일"]),
    );
    const row = within(group("세션")).getByRole("link", { name: /가린 일/ });
    expect(row.querySelector("[data-slot=hidden-agent]") === null).toBe(false);
    expect(row.querySelector("[data-slot=avatar]") === null).toBe(true);
  });

  test("the open session is among the six when it is seventh", async () => {
    const all = sessions();
    const seventh = all[5];
    renderAt(`/sessions/${seventh?.id}`, {
      ...signedIn,
      ...workRoutes({ sessions: all }),
    });
    await waitFor(() =>
      expect(sessionRows()).toEqual([
        `${AGENT} · 대기 1`,
        `${AGENT} · 대기 2`,
        `${AGENT} · 진행 1`,
        `${AGENT} · 줄 선 1`,
        `${AGENT} · 끝남 1`,
        `${AGENT} · 끝남 3`,
      ]),
    );
    expect(moreOf("세션")).toEqual([]);
    expect(
      within(group("세션"))
        .getByRole("link", { current: "page" })
        .getAttribute("title"),
    ).toBe(`${AGENT} · 끝남 3`);
  });

  test("an open session of mine that no list read holds shows last, from its own page's read", async () => {
    const old = workSession("오래된 1", "idle");
    renderAt(`/sessions/${old.id}`, {
      ...signedIn,
      ...workRoutes({ sessions: sessions(), total: 9 }),
      [`GET /v1/sessions/${old.id}`]: () => json(200, workSessionDetail(old)),
    });
    await waitFor(() =>
      expect(sessionRows()).toEqual([
        `${AGENT} · 대기 1`,
        `${AGENT} · 대기 2`,
        `${AGENT} · 진행 1`,
        `${AGENT} · 줄 선 1`,
        `${AGENT} · 끝남 1`,
        `${AGENT} · 오래된 1`,
      ]),
    );
    expect(moreOf("세션")).toEqual([]);
  });

  test("someone else's open session is not put among mine", async () => {
    const theirs = workSession("남의 것", "idle", AGENT, crypto.randomUUID());
    renderAt(`/sessions/${theirs.id}`, {
      ...signedIn,
      ...workRoutes({ sessions: sessions() }),
      [`GET /v1/sessions/${theirs.id}`]: () =>
        json(200, workSessionDetail(theirs)),
    });
    // Its page has read it by the time the title shows.
    await screen.findByRole("heading", { level: 1, name: /남의 것/ });
    expect(sessionRows()).toEqual([
      `${AGENT} · 대기 1`,
      `${AGENT} · 대기 2`,
      `${AGENT} · 진행 1`,
      `${AGENT} · 줄 선 1`,
      `${AGENT} · 끝남 1`,
      `${AGENT} · 끝남 2`,
    ]);
  });

  test("six sessions in all: no row for more", async () => {
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({ sessions: sessions().slice(0, 6) }),
    });
    await waitFor(() => expect(sessionRows()).toHaveLength(6));
    expect(moreOf("세션")).toEqual([]);
  });

  test("past 1,000 the heading's total says it is more", async () => {
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({ sessions: sessions(), total: 1_001 }),
    });
    await waitFor(() => expect(sessionRows()).toHaveLength(6));
    expect(
      within(group("세션")).getByRole("link", {
        name: "전체 1,000+, 세션 모두 보기",
      }).textContent,
    ).toBe("전체 1,000+");
    expect(moreOf("세션")).toEqual([]);
  });

  test("exactly 1,000: the heading's total is a number, not 'more'", async () => {
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({ sessions: sessions(), total: 1_000 }),
    });
    await waitFor(() => expect(sessionRows()).toHaveLength(6));
    expect(
      within(group("세션")).getByRole("link", {
        name: "전체 1000, 세션 모두 보기",
      }).textContent,
    ).toBe("전체 1000");
    expect(moreOf("세션")).toEqual([]);
  });

  test("313 sessions: no 'more' row, and the heading's 전체 313 opens /my-sessions", async () => {
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({ sessions: sessions(), total: 313 }),
    });
    await waitFor(() => expect(sessionRows()).toHaveLength(6));
    const all = within(group("세션")).getByRole("link", {
      name: "전체 313, 세션 모두 보기",
    });
    expect([all.textContent, all.getAttribute("href")]).toEqual([
      "전체 313",
      "/my-sessions",
    ]);
    expect(moreOf("세션")).toEqual([]);
    expect(sessionRows()).toHaveLength(6);
  });

  test("a session an owner stopped, with its agent or on its own, reads as stopped and not as resting", async () => {
    const held = {
      ...workSession("긴급 정지", "idle"),
      admission_state: "paused",
      pause_reason: "emergency_stopped",
    } as SessionSummary;
    const ended = {
      ...workSession("관리자 종료", "idle"),
      admission_state: "stopped",
      termination: { at: held.created_at, reason: "a leak" },
    } as SessionSummary;
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({ sessions: [held, ended] }),
    });
    await waitFor(() => expect(sessionRows()).toHaveLength(2));
    expect(within(group("세션")).getAllByText(", 멈춤")).toHaveLength(2);
    expect(within(group("세션")).queryByText(", 쉬는 중")).toBeNull();
  });

  for (const [awaiting, words] of [
    [["question", "permission"], "승인 대기"],
    // The approval is answered and the question is left.
    [["question"], "답변 대기"],
  ] as const) {
    test(`waiting on ${awaiting.join(" and ")}: the head and the sidebar both say ${words}, and each request has its card`, async () => {
      const waiting = {
        ...workSession("배포 점검", "needs_input"),
        awaiting: [...awaiting],
      } as SessionSummary;
      const at = new Date().toISOString();
      const asked = {
        turn_id: "1",
        attempt_id: "att_1",
        created_at: at,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      };
      const requests = {
        permission: {
          ...asked,
          kind: "permission",
          request_id: "req_p",
          tool: "Bash",
          input: { command: "ls" },
        },
        question: {
          ...asked,
          kind: "question",
          request_id: "req_q",
          questions: [
            {
              question_id: "q1",
              prompt: "어느 브랜치에 올릴까요?",
              options: [{ option_id: "main", label: "main" }],
              multi_select: false,
              allow_free_text: false,
            },
          ],
        },
      };
      renderAt(`/sessions/${waiting.id}`, {
        ...signedIn,
        ...workRoutes({ sessions: [waiting] }),
        [`GET /v1/sessions/${waiting.id}`]: () =>
          json(200, {
            ...workSessionDetail(waiting),
            pending_request_count: awaiting.length,
          }),
        [`GET /v1/sessions/${waiting.id}/pending-requests`]: () =>
          json(200, {
            answerable: true,
            items: awaiting.map((kind) => requests[kind]),
          }),
      });
      const option = await screen.findByRole("button", { name: "main" });
      expect(option.isConnected).toBe(true);
      // Several are gone through one at a time.
      const next = screen.queryByRole("button", { name: "다음 요청" });
      expect(next !== null).toBe(awaiting.length > 1);
      if (next !== null) {
        fireEvent.click(next);
        expect(
          (await screen.findByRole("button", { name: /^허용/ })).isConnected,
        ).toBe(true);
      }
      expect(
        document.querySelector("main header [data-axis=session]")?.textContent,
      ).toBe(`작업 상태: ${words}`);
      expect(within(group("세션")).getByText(`, ${words}`).isConnected).toBe(
        true,
      );
    });
  }

  test("a status this build has not learned reads as unknown; the screen still draws", async () => {
    // The production client only warns on a contract mismatch, so the value
    // reaches the screen as the server sent it.
    const newer = {
      ...workSession("새 상태", "idle"),
      status: "archiving",
    } as unknown as SessionSummary;
    renderAt(
      "/inbox",
      {
        ...signedIn,
        ...workRoutes({ sessions: [newer, ...sessions().slice(0, 2)] }),
      },
      "ko",
      "warn",
    );
    await waitFor(() => expect(sessionRows()).toHaveLength(3));
    expect(sessionRows()).toContain(`${AGENT} · 새 상태`);
    expect(
      within(group("세션")).getByText(", 상태를 알지 못함").isConnected,
    ).toBe(true);
    expect(screen.queryByText("문제가 생겼습니다")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "수신함",
    );
  });

  test("agents: the open one shows when it is eighth, and the heading opens them all", async () => {
    const agents = Array.from({ length: 8 }, (_, n) =>
      workAgent(`에이전트 ${n + 1}`),
    );
    renderAt(`/dm/${agents[7]?.id}`, {
      ...signedIn,
      ...workRoutes({ agents }),
    });
    await waitFor(() =>
      expect(agentRows()).toEqual([
        "에이전트 1",
        "에이전트 2",
        "에이전트 3",
        "에이전트 4",
        "에이전트 5",
        "에이전트 8",
      ]),
    );
    expect(moreOf("에이전트")).toEqual([]);
    expect(
      within(group("에이전트"))
        .getByRole("link", { name: "전체 8, 에이전트 모두 보기" })
        .getAttribute("href"),
    ).toBe("/dm");
  });

  test("an emergency-stopped agent says so beside its name", async () => {
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({
        agents: [
          workAgent("정지됨", { stopped: true }),
          workAgent("대기", { waiting: 1 }),
        ],
      }),
    });
    await waitFor(() => expect(agentRows()).toEqual(["대기", "정지됨"]));
    const stopped = within(group("에이전트")).getByRole("link", {
      name: /정지됨/,
    });
    expect(stopped.textContent?.endsWith(", 긴급 정지됨")).toBe(true);
  });

  const stoppedWait = () => ({
    wait_id: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    session_title: null,
    agent_id: crypto.randomUUID(),
    agent_name: null,
    reason: "budget",
    repository: "acme/api",
    pull_request_number: 1,
    stopped_at: "2026-12-18T01:00:00.000Z",
  });
  const sessionEnding = () => ({
    id: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    session: null,
    agent_name: null,
    asked_as: "requester",
    cause: "closed",
    ended_at: "2026-12-18T01:00:00.000Z",
    work_kinds: [],
    told_at: "2026-12-18T01:00:00.000Z",
  });
  for (const [items, more, shown, name, stopped, endings] of [
    [2, false, "2", "수신함 할 일 2개", undefined, undefined],
    [100, true, "100+", "수신함 할 일 100개 이상", undefined, undefined],
    [
      1,
      false,
      "4",
      "수신함 할 일 4개",
      [stoppedWait(), stoppedWait()],
      [sessionEnding()],
    ],
  ] as const) {
    test(`the inbox's badge: ${shown}`, async () => {
      renderAt("/dm", {
        ...signedIn,
        ...workRoutes({}),
        "GET /v1/pending-requests": () =>
          json(200, {
            items: Array.from({ length: items }, (_, n) => ({
              session_id: crypto.randomUUID(),
              session_title: null,
              agent_name: null,
              request: {
                kind: "permission",
                request_id: `req-${n}`,
                turn_id: "turn-1",
                attempt_id: "attempt-1",
                created_at: "2026-12-18T01:00:00.000Z",
                expires_at: "2026-12-18T01:30:00.000Z",
                tool: "Bash",
                input: { command: "ls" },
                answerable: true,
              },
            })),
            more,
            stopped_waits: stopped,
            session_endings: endings,
          }),
      });
      const inbox = await screen.findByRole("link", { name });
      expect(inbox.getAttribute("href")).toBe("/inbox");
      expect(inbox.querySelector("[data-slot=item-count]")?.textContent).toBe(
        shown,
      );
    });
  }

  test("with nothing waiting the inbox is its name alone, to the eye and to a screen reader", async () => {
    const { api } = renderAt("/dm", {
      ...signedIn,
      ...workRoutes({}),
      "GET /v1/pending-requests": () => json(200, { items: [], more: false }),
    });
    await waitFor(() =>
      expect(
        api.calls.some(({ path }) => path === "/v1/repository-docker-notices"),
      ).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const inbox = screen.getByRole("link", { name: "수신함" });
    expect(inbox.querySelector("[data-slot=item-count]")).toBeNull();
    expect(inbox.textContent).toBe("수신함");
  });

  test("folded, each list is one row whose count past 1,000 reads 1k+", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({ sessions: sessions(), total: 1_001 }),
    });
    const row = await screen.findByRole("link", {
      name: "세션 모두 보기 1,000+",
    });
    expect(row.getAttribute("href")).toBe("/my-sessions");
    expect(row.querySelector("[data-slot=item-count]")?.textContent).toBe(
      "1k+",
    );
  });

  test("/my-sessions opens the sessions the person started", async () => {
    const { history } = renderAt("/my-sessions", {
      ...signedIn,
      ...workRoutes({}),
    });
    await screen.findByRole("heading", { level: 1, name: "내 세션" });
    expect(history.location.pathname).toBe("/my-sessions");
  });
});
