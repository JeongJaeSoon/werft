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
  rowsShown,
  startsConversations,
  workAgents,
} from "./work-nav.tsx";

const { fireEvent, renderAt, screen, waitFor, within } = await appHarness();

const signedIn = { "GET /v1/auth/me": () => json(200, me()) };

afterEach(() => localStorage.clear());

describe("a phone's new-conversation button", () => {
  for (const [path, shown] of [
    ["/inbox", true],
    ["/my-sessions", true],
    ["/dm/abc", true],
    ["/sessions/abc", true],
    ["/sessions/abc/carry", true],
    ["/agents", false],
    ["/sessions", false],
    ["/inboxes", false],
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

describe("the menu's order", () => {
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

describe("the menu's rows", () => {
  const group = (name: string) => screen.getByRole("group", { name });
  const agentRows = () =>
    within(group("에이전트"))
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/dm/"))
      .map((link) => link.getAttribute("title"));

  test("no session has a row of its own", async () => {
    const agent = workAgent("결제 담당");
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({
        agents: [agent],
        sessions: [workSession("대기 1", "needs_input")],
      }),
    });
    await waitFor(() => expect(agentRows()).toEqual(["결제 담당"]));
    const nav = screen.getByRole("navigation", { name: "주요 메뉴" });
    expect(
      within(nav)
        .getAllByRole("link")
        .filter((link) => link.getAttribute("href")?.startsWith("/sessions/")),
    ).toHaveLength(0);
  });

  for (const [awaiting, words] of [
    [["question", "permission"], "승인 대기"],
    // The approval is answered and the question is left.
    [["question"], "답변 대기"],
  ] as const) {
    test(`waiting on ${awaiting.join(" and ")}: the head says ${words}, and each request has its card`, async () => {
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
      ).toBe(`상태: ${words}`);
    });
  }

  test("agents: more than twenty show twenty, the open one among them, and the heading opens them all", async () => {
    const agents = Array.from({ length: 24 }, (_, n) =>
      workAgent(`에이전트 ${n + 1}`),
    );
    renderAt(`/dm/${agents[23]?.id}`, {
      ...signedIn,
      ...workRoutes({ agents }),
    });
    await waitFor(() => expect(agentRows()).toHaveLength(20));
    expect(agentRows().slice(-2)).toEqual(["에이전트 19", "에이전트 24"]);
    expect(
      within(group("에이전트"))
        .getByRole("link", { name: "전체, 에이전트 모두 보기" })
        .getAttribute("href"),
    ).toBe("/agents");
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
      renderAt("/my-sessions", {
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
    const { api } = renderAt("/my-sessions", {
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
    expect(inbox.querySelector("[data-slot=item-count]") === null).toBe(true);
    expect(inbox.textContent).toBe("수신함");
  });

  test("folded, the agents are one row with their number", async () => {
    localStorage.setItem(SIDEBAR_FOLD_STORAGE_KEY, "folded");
    renderAt("/inbox", {
      ...signedIn,
      ...workRoutes({
        agents: [workAgent("결제 담당"), workAgent("문의 분류")],
      }),
    });
    const row = await screen.findByRole("link", {
      name: "에이전트 모두 보기 2",
    });
    expect(row.getAttribute("href")).toBe("/agents");
  });

  test("/my-sessions opens the sessions the person started", async () => {
    const { history } = renderAt("/my-sessions", {
      ...signedIn,
      ...workRoutes({}),
    });
    await screen.findByRole("heading", { level: 1, name: "내 세션" });
    expect(history.location.pathname).toBe("/my-sessions");
  });

  test("the address the agents' list had before opens the list", async () => {
    const { history } = renderAt("/dm?tab=wait", {
      ...signedIn,
      ...workRoutes({}),
    });
    await waitFor(() => expect(history.location.pathname).toBe("/agents"));
  });

  test("the address of a talk with one agent stays its own", async () => {
    const agent = workAgent("결제 담당");
    const { history } = renderAt(`/dm/${agent.id}`, {
      ...signedIn,
      ...workRoutes({ agents: [agent] }),
    });
    await screen.findByRole("heading", { level: 1, name: "결제 담당" });
    expect(history.location.pathname).toBe(`/dm/${agent.id}`);
  });
});
