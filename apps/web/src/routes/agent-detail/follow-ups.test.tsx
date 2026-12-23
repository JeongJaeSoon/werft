import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import type { MemberView } from "@werft-ai/contracts";
import { READ_ONCE_MORE_MS } from "@werft-ai/core";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
} from "../../test-support/fake-api.ts";
import { pacesOf } from "../../test-support/paces.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

type FollowUp = components["schemas"]["ListFollowUpsResponse"]["items"][number];

const TAB = `/agents/${AGENT_ID}?tab=conversations`;
const LIST = `/v1/agents/${AGENT_ID}/follow-ups`;
const cancelPath = (id: string) => `${LIST}/${id}/cancel`;
const THREAD_URL = "https://example.slack.com/archives/C01/p1700000000000100";
const DUE = "2026-12-17T00:00:00.000Z";
const OTHER_ID = crypto.randomUUID();

const owner: MemberView = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "admin",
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

function followUp(over: Partial<FollowUp> = {}): FollowUp {
  return {
    id: crypto.randomUUID(),
    state: "pending",
    end_reason: null,
    due_at: DUE,
    created_at: "2026-12-16T00:00:00.000Z",
    ended_at: null,
    held_at: null,
    asked_by: { kind: "user", user_id: USER_ID },
    ended_by_user_id: null,
    armed_turn_id: crypto.randomUUID(),
    woken_turn_id: null,
    slack_thread: {
      team_id: "T01",
      channel_id: "C01",
      thread_ts: "1700000000.000100",
      url: THREAD_URL,
    },
    note: "PR 리뷰가 달렸는지 본다",
    withheld: false,
    ...over,
  };
}

const page = (items: FollowUp[], pending = items.length) =>
  json(200, { items, next_cursor: null, pending_count: pending });

const table = () =>
  screen.findByRole("table", { name: "지켜보는 일" }) as Promise<HTMLElement>;

const bodyRows = (list: HTMLElement, count: number) =>
  waitFor(() => {
    const found = within(list).getAllByRole("row").slice(1);
    expect(found.length).toBe(count);
    return found;
  });

const cancelName = (due: string) =>
  `${new Date(due).toLocaleString("ko")} 리마인드 끄기`;

const memberRoutes = {
  "GET /v1/auth/me": () => json(200, me(undefined, "member")),
  "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
  "GET /v1/members": () => apiError(403, "FORBIDDEN", "forbidden"),
};

describe("에이전트 대화 탭의 지켜보는 일", () => {
  test("an open line reads note, state, next reminder, who asked and the thread, under named column headers", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, kim], next_cursor: null })),
      [`GET ${LIST}`]: () =>
        page([
          followUp({ asked_by: { kind: "user", user_id: OTHER_ID } }),
          followUp({ asked_by: { kind: "slack_user" }, slack_thread: null }),
        ]),
    });
    const list = await table();
    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["메모", "다음 리마인드", "청한 사람", "스레드", "동작"]);
    const [first, second] = (await bodyRows(list, 2)) as [
      HTMLElement,
      HTMLElement,
    ];
    await waitFor(() => expect(first.textContent).toContain("Kim"));
    expect(first.textContent).toContain("PR 리뷰가 달렸는지 본다");
    expect(first.textContent).toContain("지켜보는 중");
    expect(
      within(first)
        .getByRole("link", { name: "Slack 스레드" })
        .getAttribute("href"),
    ).toBe(THREAD_URL);
    expect(second.textContent).toContain("Slack 사용자");
    expect(within(second).queryAllByRole("link").length).toBe(0);
    expect(
      screen
        .getByRole("button", { name: /^열린 것/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: /^열린 것/ }).textContent,
    ).toContain("2");
  });

  test("an admin of the agent gets a turn-off on every open line, whoever asked", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner, kim], next_cursor: null })),
      [`GET ${LIST}`]: () =>
        page([
          followUp({ asked_by: { kind: "user", user_id: OTHER_ID } }),
          followUp({ asked_by: { kind: "slack_user" } }),
        ]),
    });
    const rows = await bodyRows(await table(), 2);
    for (const row of rows) {
      expect(
        within(row).getAllByRole("button", { name: cancelName(DUE) }).length,
      ).toBe(1);
    }
  });

  test("someone who does not manage the agent sees the lines the server gives, a turn-off only on their own", async () => {
    const mine = followUp({ note: "내가 청한 것" });
    const theirs = followUp({
      note: "남이 청한 것",
      asked_by: { kind: "user", user_id: OTHER_ID },
    });
    const slack = followUp({
      note: "Slack에서 청한 것",
      asked_by: { kind: "slack_user" },
    });
    renderAt(TAB, {
      ...agentServer().routes,
      ...memberRoutes,
      [`GET ${LIST}`]: () => page([mine, theirs, slack]),
      [`GET /v1/agents/${AGENT_ID}/conversation-turns`]: () =>
        apiError(403, "FORBIDDEN", "forbidden"),
    });
    const rows = await bodyRows(await table(), 3);
    const turnOffs = rows.map(
      (row) => within(row).queryAllByRole("button", { name: /끄기$/ }).length,
    );
    expect(turnOffs).toEqual([1, 0, 0]);
    expect(rows[0]?.textContent).toContain("Owner");
    expect(rows[1]?.textContent).toContain(`사용자 ${OTHER_ID.slice(0, 8)}`);
    // Whether the turns are theirs to read is the server's to say.
    expect(
      await screen.findByText(
        "대화 기록은 워크스페이스 어드민, 이 에이전트의 관리자와 담당 팀 구성원만 봅니다.",
      ),
    ).toBeDefined();
  });

  test("a held line is open: its note, paused and why, no next reminder, and a turn-off named by when it was set", async () => {
    const held = followUp({
      state: "held",
      end_reason: "thread_quiet",
      due_at: "2026-12-01T00:00:00.000Z",
      created_at: "2026-11-30T00:00:00.000Z",
    });
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      [`GET ${LIST}`]: () => page([held]),
    });
    const [row] = (await bodyRows(await table(), 1)) as [HTMLElement];
    expect(row.textContent).toContain("PR 리뷰가 달렸는지 본다");
    expect(row.textContent).toContain(
      "멈춤 · 7일 동안 스레드에 새 글이 없습니다",
    );
    expect(within(row).queryAllByRole("time").length).toBe(0);
    expect(
      within(row).getAllByRole("button", {
        name: `${new Date(held.created_at).toLocaleString("ko")}에 건 멈춘 리마인드 끄기`,
      }).length,
    ).toBe(1);
  });

  test("a line an older server withholds is not listed, and the list is read once more soon", async () => {
    const { services } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      [`GET ${LIST}`]: () =>
        page([
          followUp(),
          followUp({ id: crypto.randomUUID(), note: null, withheld: true }),
        ]),
    });
    const [row] = await bodyRows(await table(), 1);
    expect(row?.textContent).toContain("PR 리뷰가 달렸는지 본다");
    expect(pacesOf(services.queryClient, "agent-follow-ups")).toEqual([
      READ_ONCE_MORE_MS,
    ]);
  });

  test("a state a later server adds still lists, as unknown", async () => {
    // Production only warns on an answer outside the contract.
    renderAt(
      TAB,
      {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/members": () =>
          json(200, memberPage({ items: [owner], next_cursor: null })),
        [`GET ${LIST}`]: () =>
          page([
            followUp({ state: "later" as FollowUp["state"] }),
            followUp({ state: "toString" as FollowUp["state"] }),
          ]),
      },
      "ko",
      "warn",
    );
    const rows = await bodyRows(await table(), 2);
    for (const row of rows) {
      expect(row.textContent).toContain("알 수 없음");
      // Only a pending line is the server's to turn off.
      expect(within(row).queryAllByRole("button").length).toBe(0);
    }
  });

  test("the ended view reads how each ended and when, with no turn-off", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      [`GET ${LIST}`]: (request: Request) =>
        new URL(request.url).searchParams.get("state") === "ended"
          ? page(
              [
                followUp({
                  state: "cancelled",
                  end_reason: "cancelled_by_person",
                  ended_at: "2026-12-16T03:00:00.000Z",
                  note: null,
                }),
                followUp({
                  state: "dropped",
                  end_reason: "budget_refused",
                  ended_at: "2026-12-16T04:00:00.000Z",
                  note: null,
                }),
                followUp({
                  state: "woken",
                  ended_at: "2026-12-16T05:00:00.000Z",
                  note: null,
                }),
                followUp({
                  state: "dropped",
                  end_reason: "provider_refused",
                  ended_at: "2026-12-16T06:00:00.000Z",
                  note: null,
                }),
              ],
              0,
            )
          : page([], 0),
    });
    expect(await screen.findByText("지켜보는 일이 없습니다")).toBeDefined();
    expect(
      screen.getByText(
        "에이전트가 Slack 스레드에서 다시 보기로 하면 여기에 보입니다.",
      ),
    ).toBeDefined();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: /^끝난 것/ }));
    const list = await table();
    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["어떻게 끝났나", "끝난 때", "청한 사람", "스레드", "동작"]);
    const rows = await bodyRows(list, 4);
    expect(rows[3]?.textContent).toContain(
      "모델 연결에 문제가 있어 건너뛰었습니다. 워크스페이스 어드민에게 알려 주세요.",
    );
    expect(rows[0]?.textContent).toContain("꺼짐");
    expect(rows[0]?.textContent).toContain("사람이 껐습니다");
    expect(rows[1]?.textContent).toContain("다시 보지 못함");
    expect(rows[1]?.textContent).toContain("에이전트 예산이 모자랐습니다");
    expect(rows[2]?.textContent).toContain("다시 봄");
    expect(within(list).queryAllByRole("button").length).toBe(0);
    expect(
      api.calls
        .filter((c) => c.method === "GET" && c.path === LIST)
        .map((c) => new URLSearchParams(c.search).get("state")),
    ).toEqual(["pending", "ended"]);
  });

  test("an empty ended view says so", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${LIST}`]: () => page([], 0),
    });
    await screen.findByText("지켜보는 일이 없습니다");
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: /^끝난 것/ }));
    expect(await screen.findByText("끝난 일이 없습니다")).toBeDefined();
  });

  test("turning one off posts it, reads the list again and says it is off", async () => {
    const line = followUp();
    let ended = false;
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      [`GET ${LIST}`]: () => (ended ? page([], 0) : page([line])),
      [`POST ${cancelPath(line.id)}`]: () => {
        ended = true;
        return json(200, {
          follow_up: {
            ...line,
            state: "cancelled",
            end_reason: "cancelled_by_person",
            ended_at: "2026-12-16T03:00:00.000Z",
            ended_by_user_id: USER_ID,
            note: null,
          },
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const [row] = await bodyRows(await table(), 1);
    const user = await setupUser();
    await user.click(
      within(row as HTMLElement).getByRole("button", {
        name: cancelName(DUE),
      }),
    );
    expect(await screen.findByText("리마인드를 껐습니다.")).toBeDefined();
    expect(await screen.findByText("지켜보는 일이 없습니다")).toBeDefined();
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.path),
    ).toEqual([cancelPath(line.id)]);
    expect(
      api.calls.filter((c) => c.method === "GET" && c.path === LIST).length,
    ).toBe(2);
    expect(document.activeElement?.textContent).toBe("지켜보는 일");
  });

  test("a line that had ended already says so, and a refused turn-off says why", async () => {
    const done = followUp();
    const refused = followUp();
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      "GET /v1/members": () =>
        json(200, memberPage({ items: [owner], next_cursor: null })),
      [`GET ${LIST}`]: () =>
        page([done, { ...refused, due_at: "2026-12-18T00:00:00.000Z" }]),
      [`POST ${cancelPath(done.id)}`]: () =>
        json(200, {
          follow_up: { ...done, state: "woken", note: null },
          receipt_id: null,
        }),
      [`POST ${cancelPath(refused.id)}`]: () =>
        apiError(403, "FORBIDDEN", "forbidden"),
    });
    await bodyRows(await table(), 2);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: cancelName(DUE) }));
    expect(await screen.findByText("이미 끝난 리마인드입니다.")).toBeDefined();
    await user.click(
      screen.getByRole("button", {
        name: cancelName("2026-12-18T00:00:00.000Z"),
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText("이미 끝난 리마인드입니다.")).toBeNull(),
    );
    expect(
      await screen.findByText(
        "에이전트 관리 권한이 있어야 할 수 있습니다. 지금 역할: 어드민.",
      ),
    ).toBeDefined();
  });

  test("an agent the server no longer shows draws no section", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${LIST}`]: () => apiError(404, "NOT_FOUND", "not found"),
    });
    await screen.findByRole("heading", { name: "최근 대화" });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "지켜보는 일" })).toBeNull(),
    );
  });
});
