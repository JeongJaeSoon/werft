import { describe, expect, test } from "bun:test";
import { environmentManager } from "@tanstack/react-query";
import type { MemberView } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import type { Wait, Watch } from "../../components/watched-wait.tsx";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
} from "../../test-support/fake-api.ts";
import {
  waitEvent as event,
  followUp,
  PULL_URL,
  watchPage as page,
  SET_AT,
  WATCHED_SESSION_ID,
  wait,
} from "../../test-support/fake-watches.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

type FollowUp = Extract<Watch, { type: "follow_up" }>["follow_up"];

const TAB = `/agents/${AGENT_ID}?tab=routines#watching`;
const LIST = "/v1/watches";
const cancelFollowUp = (id: string) =>
  `/v1/agents/${AGENT_ID}/follow-ups/${id}/cancel`;
const cancelWait = (id: string) => `/v1/waits/${id}/cancel`;
const OTHER_ID = crypto.randomUUID();

const owner: MemberView = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "owner",
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
};
const kim: MemberView = {
  ...owner,
  user_id: OTHER_ID,
  email: "kim@example.com",
  display_name: "Kim",
  role: "member",
};

const FAILED = { failed_count: 1, failed: ["integration"] };

/** The console as a manager of the agent, with these lines in the list. */
const adminRoutes = (list: (request: Request) => Response) => ({
  ...agentServer().routes,
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/members": () =>
    json(200, memberPage({ items: [owner, kim], next_cursor: null })),
  [`GET ${LIST}`]: list,
});

const table = () =>
  screen.findByRole("table", {
    name: "추적 중인 작업",
  }) as Promise<HTMLElement>;

const bodyRows = (list: HTMLElement, count: number) =>
  waitFor(() => {
    const found = within(list).getAllByRole("row").slice(1);
    expect(found.length).toBe(count);
    return found as [HTMLElement, ...HTMLElement[]];
  });

/** Opens the one wait of the list; its details are the row after it. */
async function opened() {
  const [row] = await bodyRows(await table(), 1);
  const user = await setupUser();
  const title = within(row).getByRole("button", { expanded: false });
  await user.click(title);
  const [, details] = await bodyRows(await table(), 2);
  return { row, details: details as HTMLElement, title, user };
}

describe("에이전트 대화 탭의 지켜보는 일", () => {
  test("both kinds of line stand in one table, under named column headers", async () => {
    const { api } = renderAt(
      TAB,
      adminRoutes(() =>
        page([
          wait({ asked_by: { kind: "user", user_id: OTHER_ID } }),
          followUp({ asked_by: { kind: "slack_user" }, slack_thread: null }),
        ]),
      ),
    );
    const list = await table();
    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["추적 대상", "상태", "시각", "요청자", "스레드", "동작"]);
    const [first, second] = await bodyRows(list, 2);
    await waitFor(() => expect(first.textContent).toContain("Kim"));
    expect(first.textContent).toContain("PR #491 · CI가 끝나면");
    expect(first.textContent).toContain("기다리는 중");
    expect(first.textContent).toContain("12월 21일까지");
    expect(second?.textContent).toContain("PR 리뷰가 달렸는지 본다");
    expect(second?.textContent).toContain("지켜보는 중");
    expect(second?.textContent).toContain("다음 리마인드");
    expect(second?.textContent).toContain("Slack 사용자");
    // Only Werft people are looked up by name.
    const names = api.calls.filter(({ search }) => search.includes(OTHER_ID));
    expect(names.length).toBe(1);
    expect(names[0]?.search).not.toContain("undefined");
    // Nothing has ended, so there is no fold to open.
    expect(screen.queryByRole("button", { name: /^끝난 것/ })).toBeNull();
    const [read] = api.calls.filter((call) => call.path === LIST);
    const query = new URLSearchParams(read?.search);
    expect(query.get("agent_id")).toBe(AGENT_ID);
    expect(query.get("state")).toBe("open");
  });

  test("the list is read once more after 3 seconds, and no more, though nothing says a line was left out", async () => {
    const line = wait();
    let reads = 0;
    // Loaded by an earlier file with no page, it takes itself for a server
    // and reads nothing on a timer.
    const server = environmentManager.isServer();
    environmentManager.setIsServer(() => false);
    try {
      renderAt(
        TAB,
        adminRoutes(() => {
          reads += 1;
          return page(reads === 1 ? [] : [line]);
        }),
      );
      await screen.findByText("지켜보는 일이 없습니다");
      const later = { timeout: 4_000 };
      await screen.findByRole("table", { name: "추적 중인 작업" }, later);
      await Bun.sleep(3_500);
      expect(reads).toBe(2);
    } finally {
      environmentManager.setIsServer(() => server);
    }
  }, 15_000);

  test("an opened wait shows the pull request, what it does next and that nothing came in yet", async () => {
    renderAt(
      TAB,
      adminRoutes(() => page([wait()])),
    );
    const { details, title, user } = await opened();
    expect(
      within(details)
        .getByRole("link", { name: "hanbit/payments #491" })
        .getAttribute("href"),
    ).toBe(PULL_URL);
    expect(details.textContent).toContain("실패하면 고쳐서 다시 올리기");
    expect(details.textContent).toContain("아직 들어온 것이 없습니다.");
    expect(details.textContent).toContain(
      "12월 21일까지 소식이 없으면 그만 기다리고 요청한 사람에게 알립니다.",
    );
    await user.click(title);
    await bodyRows(await table(), 1);
  });

  test.each([
    [
      "the same failure three times",
      { state: "held", held_reason: "same_failure" },
      "멈춤 · 같은 실패 세 번",
      "같은 실패가 세 번 이어져 멈췄습니다.",
    ],
    [
      "the budget",
      { state: "held", held_reason: "budget" },
      "멈춤 · 이번 달 예산이 모자람",
      "12월 21일까지 예산이 다시 열리면 저절로 이어서 합니다.",
    ],
    [
      "the session's limit",
      { state: "held", held_reason: "session_limit" },
      "멈춤 · 세션 한도에 닿음",
      "12월 21일까지 세션 한도가 오르면 저절로 이어서 합니다.",
    ],
    [
      "turns refused by the budget",
      { state: "held", held_reason: "same_failure", held_cause: "budget" },
      "멈춤 · 월 예산이 모자라 이어 가지 못함",
      "이번 달 에이전트 예산이 모자라 이어 가지 못해 멈췄습니다. 월 예산을 올린 뒤",
    ],
    [
      "turns refused by the session's limit",
      {
        state: "held",
        held_reason: "same_failure",
        held_cause: "session_limit",
      },
      "멈춤 · 세션 한도에 닿아 이어 가지 못함",
      "세션 한도를 올린 뒤 스레드에서 에이전트를 다시 부르면 이어서 합니다.",
    ],
    [
      "turns refused and failed",
      { state: "held", held_reason: "same_failure", held_cause: "mixed" },
      "멈춤 · 이어 가지 못함",
      "다른 까닭으로 실패한 때도 있습니다.",
    ],
    [
      "a cause a later server names",
      { state: "held", held_reason: "same_failure", held_cause: "later" },
      "멈춤 · 같은 실패 세 번",
      "",
    ],
    [
      "a session that needs a member to write",
      { state: "ended", end_reason: "needs_person", ended_at: SET_AT },
      "12월 14일 · 멤버가 글을 쓰면 이어 감",
      "에이전트가 스스로 이어 가지 않습니다. 멤버가 글을 쓰면 이어서 합니다.",
    ],
    [
      "a stopped session",
      { state: "held", held_reason: "work_stopped" },
      "멈춤 · 세션이 멈춰 있음",
      "12월 21일까지 세션이 다시 움직이면 저절로 이어서 합니다.",
    ],
    [
      "an emergency stop",
      { state: "held", held_reason: "emergency_stopped" },
      "긴급 정지로 멈춤",
      "정지를 풀어도 저절로 이어지지 않습니다. 풀린 뒤 12월 21일까지",
    ],
    [
      "its time running out in an emergency stop",
      {
        state: "ended",
        held_reason: "emergency_stopped",
        end_reason: "expired",
        ended_at: "2026-12-21T03:00:30.000Z",
      },
      "12월 21일 · 기한이 지남",
      "긴급 정지",
    ],
    [
      "a woken turn at work",
      { state: "waking" },
      "이어서 하는 중",
      "들어온 소식으로 에이전트가 이어서 일하고 있습니다.",
    ],
    [
      "its time running out",
      {
        state: "ended",
        end_reason: "expired",
        ended_at: "2026-12-21T03:00:30.000Z",
      },
      "12월 21일 · 기한이 지남",
      "12월 21일까지 기다렸지만 이어서 일할 소식이 없어 끝냈고",
    ],
    [
      "checks that failed too often",
      {
        state: "ended",
        end_reason: "done",
        ended_at: SET_AT,
        events: [
          event({ state: "dropped", drop_reason: "fix_limit", checks: FAILED }),
        ] as Wait["events"],
      },
      "12월 14일 · 세 번 고쳐도 실패해 멈춤",
      "CI가 통과하면 하기로 한 일(병합 등)은 더 기다리지 않습니다.",
    ],
    [
      "the person who asked losing access",
      { state: "ended", end_reason: "asker_gone", ended_at: SET_AT },
      "12월 14일 · 요청한 사람의 권한이 없어짐",
      "요청한 사람이 이 에이전트나 세션을 더 쓸 수 없어 끝냈습니다.",
    ],
  ] as const)(
    "%s reads in the row and in one sentence below it",
    async (_what, over, inRow, below) => {
      renderAt(
        TAB,
        adminRoutes(() => page([wait(over)])),
      );
      const { row, details } = await opened();
      expect(row.textContent).toContain(inRow);
      expect(details.textContent).toContain(below);
    },
  );

  test("a refused connection reads in the row, by what came in and in the sentence below, which no longer says nothing came", async () => {
    renderAt(
      TAB,
      adminRoutes(() =>
        page([
          wait({
            connection_refused: true,
            events: [event({ checks: FAILED })],
          }),
        ]),
      ),
    );
    const { row, details } = await opened();
    expect(row.textContent).toContain("기다리는 중 · 모델 연결 문제");
    expect(details.textContent).toContain("보류 · 모델 연결 문제");
    expect(details.textContent).toContain(
      "소식은 왔지만 모델 연결에 문제가 있어 이어 가지 못하고 있습니다. 12월 21일까지 연결이 다시 되면 저절로 이어서 합니다. 워크스페이스 오너에게 알려 주세요.",
    );
    expect(details.textContent).not.toContain("소식이 없으면");
  });

  test("a line still at work is marked so, and a stopped or ended one is not", async () => {
    const lines: [Watch, string][] = [
      [wait(), "run"],
      [wait({ state: "waking" }), "run"],
      [wait({ state: "held", held_reason: "budget" }), "idle"],
      [followUp(), "run"],
      [followUp({ state: "held", held_at: SET_AT }), "idle"],
    ];
    renderAt(
      TAB,
      adminRoutes(() => page(lines.map(([line]) => line))),
    );
    const rows = await bodyRows(await table(), lines.length);
    expect(
      rows.map((row) =>
        row.querySelector("[data-status]")?.getAttribute("data-status"),
      ),
    ).toEqual(lines.map(([, status]) => status));
  });

  test("a wait that ended while the budget held it reads as ended, not as stopped by it", async () => {
    renderAt(
      TAB,
      adminRoutes(() =>
        page([
          wait({
            state: "ended",
            held_reason: "budget",
            end_reason: "expired",
            ended_at: SET_AT,
          }),
        ]),
      ),
    );
    const { row, details } = await opened();
    expect(row.textContent).not.toContain("이번 달 예산이 모자람");
    expect(
      within(details).queryByRole("link", { name: "예산 바꾸기" }),
    ).toBeNull();
  });

  test("the lines read stay when a later read of them fails", async () => {
    const line = wait();
    let reads = 0;
    renderAt(TAB, {
      ...adminRoutes(() => {
        reads += 1;
        return reads === 1 ? page([line]) : apiError(500, "INTERNAL", "down");
      }),
      [`POST ${cancelWait(line.wait.id)}`]: () =>
        json(200, { wait: line.wait, receipt_id: null }),
    });
    const [row] = await bodyRows(await table(), 1);
    const user = await setupUser();
    await user.click(within(row).getByRole("button", { name: /끄기/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "끄기" }));
    await screen.findByText("이미 끝난 기다리기입니다.");
    expect(reads).toBeGreaterThan(1);
    await bodyRows(await table(), 1);
  });

  test("only work the budget stopped shows the way to raise the budget", async () => {
    for (const [held_reason, links] of [
      ["budget", 1],
      ["same_failure", 0],
    ] as const) {
      renderAt(
        TAB,
        adminRoutes(() => page([wait({ state: "held", held_reason })])),
      );
      const { details } = await opened();
      expect(
        within(details).queryAllByRole("link", { name: "예산 바꾸기" }),
      ).toHaveLength(links);
      cleanup();
    }
  });

  test("a wait on a review that ran out says no review came", async () => {
    const { target } = wait().wait;
    renderAt(
      TAB,
      adminRoutes(() =>
        page([
          wait({
            state: "ended",
            end_reason: "expired",
            ended_at: SET_AT,
            target: target && { ...target, kind: "pr_review" },
          }),
        ]),
      ),
    );
    const { details } = await opened();
    expect(details.textContent).toContain("이어서 일할 리뷰가 없어 끝냈고");
  });

  test.each([
    [
      "while it is being opened",
      {},
      "PR을 여는 중 · CI가 끝나면",
      "12월 21일까지 소식이 없으면",
    ],
    [
      "once its time ran out",
      { state: "ended", end_reason: "expired", ended_at: SET_AT },
      "열리지 않은 PR · CI가 끝나면",
      "12월 21일까지 PR이 열리지 않아 그만 기다렸고",
    ],
    [
      "once the turn pushing it broke off",
      { state: "ended", end_reason: "push_cancelled", ended_at: SET_AT },
      "12월 14일 · PR을 올리지 못함",
      "PR을 올리던 턴이 끝까지 돌지 못해",
    ],
  ] as const)(
    "a pull request with no number yet, %s, is known by its repository and what was asked, with no link",
    async (_when, over, inRow, below) => {
      const { target } = wait().wait;
      renderAt(
        TAB,
        adminRoutes(() =>
          page([
            wait({
              ...over,
              target: target && {
                ...target,
                pull_request_number: null,
                url: null,
              },
              events: [
                event({ push_failure: "head_moved" }),
                event({ push_failure: "server_updated" }),
              ],
            }),
          ]),
        ),
      );
      const { row, details } = await opened();
      expect(row.textContent).toContain(inRow);
      expect(details.textContent).toContain(below);
      expect(within(details).getByText("hanbit/payments")).toBeTruthy();
      expect(details.textContent).toContain("실패하면 고쳐서 다시 올리기");
      expect(details.textContent).toContain(
        "WerftPR을 올리지 못함 (head_moved)",
      );
      expect(details.textContent).toContain("Werftpush가 됐는지 알 수 없음");
      expect(
        within(details).queryAllByRole("link", { name: /hanbit/ }),
      ).toEqual([]);
    },
  );

  test("what came in reads what it was and what became of it, a conversation to open only where it went on", async () => {
    const review = (state: string) => ({ author: "mona", state });
    renderAt(
      TAB,
      adminRoutes(() =>
        page([
          wait({
            state: "held",
            held_reason: "same_failure",
            events: [
              event({ checks: FAILED, state: "delivered", turn_id: "3" }),
              event({ checks: { failed_count: 0, failed: [] } }),
              event({
                kind: "pr_review",
                review: review("CHANGES_REQUESTED"),
                state: "dropped",
                drop_reason: "not_repository_writer",
              }),
              event({
                kind: "pr_review",
                review: review("APPROVED"),
                state: "failed",
              }),
              event({
                kind: "pr_review",
                review: { author: null, state: "DISMISSED" },
                state: "dropped",
                drop_reason: "expired",
              }),
              event({
                kind: "pr_merged",
                merged: true,
                state: "dropped",
                drop_reason: "superseded",
              }),
              event({
                kind: "pr_merged",
                merged: false,
                state: "dropped",
                drop_reason: "target_ended",
              }),
            ],
          }),
        ]),
      ),
    );
    const { details } = await opened();
    const lines = within(
      within(details).getByRole("list", { name: "받은 이벤트" }),
    )
      .getAllByRole("listitem")
      .map((line) => line.textContent);
    const expected = [
      ["CI 끝남: 실패 1 (integration)", "이어서 일함대화 보기"],
      ["CI 끝남: 모두 통과", "보류 · 같은 실패 세 번"],
      ["리뷰가 달림: 수정 요청 (mona)", "넘기지 않음 · 쓰기 권한이 없는 사람"],
      ["리뷰가 달림: 승인 (mona)", "실패 · 까닭을 알 수 없음"],
      ["리뷰가 달림 (알 수 없음)", "넘기지 않음 · 기한이 지남"],
      ["병합됨", "넘기지 않음 · 그 뒤에 새로 바뀜"],
      ["병합되지 않고 닫힘", "넘기지 않음 · 기다리기가 먼저 끝남"],
    ];
    expect(lines.length).toBe(expected.length);
    expect(
      within(details).getByRole("heading", { name: /^받은 이벤트/ })
        .textContent,
    ).toBe("받은 이벤트7");
    expected.forEach(([what, result], index) => {
      expect(lines[index]).toEndWith(`GitHub${what}${result}`);
    });
    expect(
      within(details)
        .getByRole("link", { name: "대화 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/${WATCHED_SESSION_ID}`);
  });

  test("a wait for a reply names no pull request: not in its row, its details, or the question that turns it off", async () => {
    const reply = wait({
      session_id: null,
      target: {
        kind: "slack_reply",
        repository: null,
        pull_request_number: null,
        url: null,
      },
      note: "답을 보고 이어서 하기",
      events: [
        event({
          kind: "slack_reply",
          state: "dropped",
          drop_reason: "not_a_person",
        }),
      ],
    });
    renderAt(
      TAB,
      adminRoutes(() => page([reply])),
    );
    const { row, details, user } = await opened();
    expect(row.textContent).toContain("스레드에 답글이 오면");
    expect(details.textContent).toContain(
      "Slack답글이 옴넘기지 않음 · 멤버가 쓴 것이 아님",
    );
    expect(details.textContent).not.toContain("GitHub");
    await user.click(within(row).getByRole("button", { name: /끄기/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "이 스레드의 답글을 더 기다리지 않습니다",
    );
    for (const { textContent } of [row, details, dialog]) {
      expect(textContent).not.toContain("PR");
    }
  });

  test("a time to look again is named by its time, not by a pull request or its last day", async () => {
    const time = wait({
      target: {
        kind: "time",
        due_at: "2026-12-20T00:00:00.000Z",
        repository: null,
        pull_request_number: null,
        url: null,
      },
      note: "쌓인 문의를 다시 보기",
      events: [event({ kind: "time", state: "received" })],
    });
    renderAt(
      TAB,
      adminRoutes(() => page([time])),
    );
    const { row, details, user } = await opened();
    expect(row.textContent).toContain(
      "한 번 다시 보기 · 쌓인 문의를 다시 보기",
    );
    expect(details.textContent).toContain("쌓인 문의를 다시 보기");
    expect(row.textContent).toContain("다음 확인");
    expect(details.textContent).toContain("이 세션에서 한 번 다시 보고");
    expect(details.textContent).toContain("Werft다시 볼 때가 됨");
    await user.click(within(row).getByRole("button", { name: /끄기/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("그때 다시 보지 않습니다");
    for (const { textContent } of [row, details, dialog]) {
      expect(textContent).not.toContain("PR");
      expect(textContent).not.toContain("12월 21일");
      expect(textContent).not.toContain("GitHub");
    }
  });

  test("a value a later server adds still lists, as unknown", async () => {
    // Production only warns on an answer outside the contract.
    renderAt(
      TAB,
      adminRoutes(() =>
        page([
          followUp({ state: "later" as FollowUp["state"] }),
          wait({ state: "toString" as Wait["state"] }),
        ]),
      ),
      "ko",
      "warn",
    );
    const rows = await bodyRows(await table(), 2);
    for (const row of rows) {
      expect(row.textContent).toContain("알 수 없음");
      // Only an open line is the server's to turn off.
      expect(within(row).queryAllByRole("button", { name: /끄기/ })).toEqual(
        [],
      );
    }
  });

  test("a held follow-up says since when and why, with no next reminder", async () => {
    renderAt(
      TAB,
      adminRoutes(() =>
        page([
          followUp({
            state: "held",
            end_reason: "thread_quiet",
            held_at: SET_AT,
          }),
        ]),
      ),
    );
    const [row] = await bodyRows(await table(), 1);
    expect(row.textContent).toContain(
      "12월 14일부터 · 7일 동안 스레드에 새 글이 없습니다",
    );
    expect(row.textContent).not.toContain("다음 리마인드");
  });

  test("a follow-up whose work was stopped says it goes with the next message, not when it is next", async () => {
    renderAt(
      TAB,
      adminRoutes(() => page([followUp({ work_stopped: true })])),
    );
    const [row] = await bodyRows(await table(), 1);
    expect(row.textContent).toContain("멈춤");
    expect(row.textContent).toContain("다시 말하면 그 말과 함께 전합니다");
    expect(row.textContent).not.toContain("다음 리마인드");
  });

  test("one that ended as its stopped session closed says why, what and when it was to be looked at", async () => {
    renderAt(
      TAB,
      adminRoutes(() =>
        page([
          followUp({
            state: "dropped",
            end_reason: "work_closed",
            ended_at: SET_AT,
          }),
        ]),
      ),
    );
    const [row] = await bodyRows(await table(), 1);
    expect(row.textContent).toContain("PR 리뷰가 달렸는지 본다");
    expect(row.textContent).toContain(
      "12월 14일 · 멈춘 뒤 다시 말하기 전에 세션이 닫혀 끝났습니다 · 다시 보기로 한 때 12월 17일 09:00",
    );
    expect(row.textContent).not.toContain("다시 말하면");
  });

  test("someone who does not manage the agent gets a turn-off only on the lines they asked for", async () => {
    const theirs = { kind: "user", user_id: OTHER_ID } as const;
    renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/members": () => apiError(403, "FORBIDDEN", "forbidden"),
      [`GET ${LIST}`]: () =>
        page([
          wait(),
          followUp(),
          followUp({ asked_by: theirs }),
          followUp({ asked_by: { kind: "slack_user" } }),
        ]),
      [`GET /v1/agents/${AGENT_ID}/conversation-turns`]: () =>
        apiError(403, "FORBIDDEN", "forbidden"),
    });
    const rows = await bodyRows(await table(), 4);
    expect(
      rows.map(
        (row) => within(row).queryAllByRole("button", { name: /끄기/ }).length,
      ),
    ).toEqual([1, 1, 0, 0]);
    expect(rows[2]?.textContent).toContain(`사용자 ${OTHER_ID.slice(0, 8)}`);
  });

  test("the ended ones are folded and unread until opened, then read how each ended and when, with no turn-off", async () => {
    const ended = { ended_at: SET_AT, note: null };
    const { api } = renderAt(
      TAB,
      adminRoutes((request) =>
        new URL(request.url).searchParams.get("state") === "ended"
          ? page(
              [
                wait({
                  ...ended,
                  state: "ended",
                  end_reason: "cancelled_by_person",
                }),
                followUp({
                  ...ended,
                  state: "dropped",
                  end_reason: "budget_refused",
                }),
                followUp({ ...ended, state: "woken" }),
                followUp({
                  ...ended,
                  state: "dropped",
                  end_reason: "provider_refused",
                }),
                followUp({
                  ...ended,
                  state: "dropped",
                  end_reason: "asker_gone",
                }),
              ],
              0,
              5,
            )
          : page([], 0, 5),
      ),
    );
    const reads = () =>
      api.calls
        .filter((call) => call.path === LIST)
        .map((call) => new URLSearchParams(call.search).get("state"));
    expect(await screen.findByText("지켜보는 일이 없습니다")).toBeDefined();
    expect(reads()).toEqual(["open"]);
    const user = await setupUser();
    const fold = screen.getByRole("button", { name: "끝난 것 5" });
    await user.click(fold);
    const list = await screen.findByRole("table", { name: "끝난 것" });
    expect(reads()).toEqual(["open", "ended"]);
    const rows = await bodyRows(list, 5);
    expect(rows[4]?.textContent).toContain(
      "12월 14일 · 요청한 사람이 에이전트를 쓸 수 없게 됐거나, 비공개 채널에 없었습니다",
    );
    expect(rows[3]?.textContent).toContain(
      "모델 연결에 문제가 있어 건너뛰었습니다. 워크스페이스 오너에게 알려 주세요.",
    );
    expect(rows[0].textContent).toContain("끝남");
    expect(rows[0].textContent).toContain("12월 14일 · 사람이 끔");
    expect(rows[1]?.textContent).toContain("다시 보지 못함");
    expect(rows[1]?.textContent).toContain(
      "12월 14일 · 에이전트 예산이 모자랐습니다",
    );
    expect(rows[2]?.textContent).toContain("다시 봄");
    expect(within(list).queryAllByRole("button", { name: /끄기/ })).toEqual([]);
    await user.click(fold);
    expect(screen.queryByRole("table", { name: "끝난 것" })).toBeNull();
  });

  test.each([
    [
      "wait",
      wait(),
      "에이전트가 이 일을 더 기다리지 않습니다. 스레드에서",
      "기다리기를 껐습니다.",
      {},
    ],
    [
      "wait with work under way",
      wait(),
      "에이전트가 이 일을 더 기다리지 않습니다. 스레드에서",
      "기다리기를 껐습니다. 지금 하던 일은 끝까지 합니다.",
      { turn_goes_on: true },
    ],
    [
      "follow-up",
      followUp(),
      "에이전트가 이 스레드를 다시 확인하지 않습니다.",
      "리마인드를 껐습니다.",
      {},
    ],
  ] as const)(
    "turning a %s off asks once, posts it, reads the list again and says so",
    async (_kind, watch, body, said, more) => {
      const path =
        watch.type === "wait"
          ? cancelWait(watch.wait.id)
          : cancelFollowUp(watch.follow_up.id);
      let off = false;
      const { api } = renderAt(TAB, {
        ...adminRoutes(() => page(off ? [] : [watch])),
        [`POST ${path}`]: () => {
          off = true;
          return json(200, {
            ...(watch.type === "wait"
              ? { wait: watch.wait }
              : { follow_up: { ...watch.follow_up, withheld: false } }),
            receipt_id: crypto.randomUUID(),
            ...more,
          });
        },
      });
      const posts = () =>
        api.calls.filter((c) => c.method === "POST").map((c) => c.path);
      const [row] = await bodyRows(await table(), 1);
      const user = await setupUser();
      await user.click(within(row).getByRole("button", { name: /끄기/ }));
      const dialog = await screen.findByRole("dialog", {
        name: "이 일을 더 지켜보지 않을까요?",
      });
      expect(dialog.textContent).toContain(body);
      expect(posts()).toEqual([]);
      await user.click(within(dialog).getByRole("button", { name: "끄기" }));
      expect(await screen.findByText("지켜보는 일이 없습니다")).toBeDefined();
      expect(screen.getByText(said)).toBeDefined();
      expect(posts()).toEqual([path]);
      await waitFor(() =>
        expect(document.activeElement?.textContent).toBe("추적 중인 작업"),
      );
    },
  );

  test("cancelling the question posts nothing and leaves the row", async () => {
    const { api } = renderAt(
      TAB,
      adminRoutes(() => page([wait()])),
    );
    const [row] = await bodyRows(await table(), 1);
    const user = await setupUser();
    await user.click(within(row).getByRole("button", { name: /끄기/ }));
    await user.click(await screen.findByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
    await bodyRows(await table(), 1);
  });

  test.each([
    ["wait", wait(), "이미 끝난 기다리기입니다."],
    ["follow-up", followUp(), "이미 끝난 리마인드입니다."],
  ] as const)(
    "a %s that had ended already says so",
    async (_kind, watch, said) => {
      const [path, body] =
        watch.type === "wait"
          ? [cancelWait(watch.wait.id), { wait: watch.wait }]
          : [
              cancelFollowUp(watch.follow_up.id),
              { follow_up: { ...watch.follow_up, withheld: false } },
            ];
      renderAt(TAB, {
        ...adminRoutes(() => page([watch])),
        [`POST ${path}`]: () => json(200, { ...body, receipt_id: null }),
      });
      const [row] = await bodyRows(await table(), 1);
      const user = await setupUser();
      await user.click(within(row).getByRole("button", { name: /끄기/ }));
      const dialog = await screen.findByRole("dialog");
      await user.click(within(dialog).getByRole("button", { name: "끄기" }));
      expect(await screen.findByText(said)).toBeDefined();
    },
  );

  test("a refused turn-off says why in the question, which stays open", async () => {
    const watch = wait();
    renderAt(TAB, {
      ...adminRoutes(() => page([watch])),
      [`POST ${cancelWait(watch.wait.id)}`]: () =>
        apiError(403, "FORBIDDEN", "forbidden"),
    });
    const [row] = await bodyRows(await table(), 1);
    const user = await setupUser();
    await user.click(within(row).getByRole("button", { name: /끄기/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "끄기" }));
    expect(
      await screen.findByText(
        "에이전트 관리자와 오너만 할 수 있습니다. 지금 역할: 오너.",
      ),
    ).toBeDefined();
  });

  test("an agent the server no longer shows draws no section", async () => {
    renderAt(
      TAB,
      adminRoutes(() => apiError(404, "NOT_FOUND", "not found")),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("tabpanel", { name: "추적 중인 작업" })
          .childElementCount,
      ).toBe(0),
    );
  });
});
