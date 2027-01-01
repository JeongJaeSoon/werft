import { describe, expect, test } from "bun:test";
import type { ConversationTurnItem, NamedPerson } from "@werft-ai/contracts";
import { READ_ONCE_MORE_MS } from "@werft-ai/core";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  TEAM_ID,
} from "../../test-support/fake-agents.ts";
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

const TAB = `/agents/${AGENT_ID}?tab=conversations`;
const TURNS = `/v1/agents/${AGENT_ID}/conversation-turns`;
const SESSION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const id = (n: number) => `4c5d6e7f-0000-4000-8000-00000000000${n}`;

const owner: NamedPerson = {
  user_id: USER_ID,
  display_name: "Owner",
  active: true,
};

function turn(
  n: number,
  over: Partial<ConversationTurnItem> = {},
): ConversationTurnItem {
  return {
    id: id(n) as ConversationTurnItem["id"],
    started_at: "2026-11-25T10:00:00.000Z",
    ended_at: "2026-11-25T10:00:09.000Z",
    state: "decided",
    limit: null,
    refusal: null,
    end_reason: null,
    end_detail: null,
    requester: { kind: "slack_user" },
    decision: "reply",
    models: ["claude-sonnet-5"],
    input_tokens: 1200,
    output_tokens: 300,
    cost_usd: "0.0123",
    unpriced_calls: 0,
    slack_thread: null,
    thread_task_session_id: null,
    place: "channel",
    asked: { body: "배포는 언제 하나요?", body_state: null },
    decision_reason: null,
    read_tools: [],
    withheld: false,
    ...over,
  };
}

const reads = (api: {
  calls: { method: string; path: string; search: string }[];
}) => api.calls.filter((c) => c.method === "GET" && c.path === TURNS);

const table = () =>
  screen.findByRole("table", { name: "최근 대화" }) as Promise<HTMLElement>;

/** The table's rows that are turns: a day's heading is none. */
const turnRows = (list: HTMLElement) =>
  within(list)
    .getAllByRole("row")
    .filter((row) => row.dataset.state !== undefined);

describe("에이전트 상세의 대화 목록", () => {
  test("recent conversations are grouped by day without the model's reasoning text", async () => {
    const REASONING = "The user asks about deploys, so I should answer.";
    const said = (n: number, started_at: string) =>
      turn(n, {
        started_at,
        asked: { body: `부탁 ${n}`, body_state: null },
        // An older server sends it with the list.
        decision_reason: REASONING,
      });
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () =>
        json(200, {
          items: [
            // Either side of midnight in Seoul.
            said(1, "2026-11-25T15:01:00.000Z"),
            said(2, "2026-11-25T14:59:00.000Z"),
            said(3, "2026-11-25T00:00:00.000Z"),
          ],
          next_cursor: null,
        }),
    });
    const list = await table();
    await waitFor(() => expect(turnRows(list)).toHaveLength(3));
    const days = within(list)
      .getAllByRole("rowgroup")
      .slice(1)
      .map((day) => [
        within(day).getByRole("rowheader").textContent,
        ...turnRows(day).map((row) =>
          within(row)
            .getAllByRole("cell")
            .slice(0, 3)
            .map(
              (cell) =>
                cell.querySelector("time")?.textContent ?? cell.textContent,
            )
            .at(-1),
        ),
      ]);
    expect(days).toEqual([
      ["11월 26일", "00:01"],
      ["11월 25일", "23:59", "09:00"],
    ]);
    expect(turnRows(list).map((row) => row.textContent)).toEqual([
      expect.stringContaining("부탁 1"),
      expect.stringContaining("부탁 2"),
      expect.stringContaining("부탁 3"),
    ]);
    expect(document.body.textContent).not.toContain(REASONING);
  });

  test("a row whose message has no text says why; an older server's says nothing of it", async () => {
    const why = (body_state: "withheld" | "loading" | "not_loaded") => ({
      body: null,
      body_state,
    });
    const { asked: _asked, ...older } = turn(7);
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () =>
        json(200, {
          items: [
            turn(1, { asked: why("withheld") }),
            turn(2, { asked: why("loading") }),
            turn(3, { asked: why("not_loaded") }),
            turn(4, { asked: { body: null, body_state: "unavailable" } }),
            turn(5, { asked: { body: null, body_state: "deleted" } }),
            turn(6, { asked: null }),
            older,
            turn(8, { asked: why("withheld"), slack_channel: null }),
            turn(9, {
              asked: why("withheld"),
              slack_channel: { name: null, is_private: true },
            }),
          ],
          next_cursor: null,
        }),
    });
    const list = await table();
    await waitFor(() => expect(turnRows(list)).toHaveLength(9));
    expect(
      turnRows(list).map(
        (row) =>
          within(row).getAllByRole("cell")[0]?.firstChild?.textContent ?? "",
      ),
    ).toEqual([
      "이 대화의 내용은 참여한 사람만 볼 수 있습니다",
      "Slack에서 불러오는 중",
      "[자세히]를 누르면 보입니다",
      "글을 불러오지 못했습니다",
      "Slack에서 지워진 글입니다",
      "남아 있는 글이 없습니다",
      "—",
      "이 채널을 볼 수 있는지 확인하지 못해 내용을 가렸습니다",
      "이 대화의 내용은 참여한 사람만 볼 수 있습니다",
    ]);
  });

  test("rows say who asked, how each ended and where, to a reader who does not manage the agent too", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${TURNS}`]: () =>
        json(200, {
          items: [
            turn(1, {
              requester: { kind: "user", user_id: USER_ID },
              decision: "route_to_task",
              slack_thread: {
                team_id: "T01",
                channel_id: "C01",
                thread_ts: "1700000000.000100",
                url: "https://example.slack.com/archives/C01/p1700000000000100",
              },
              thread_task_session_id: SESSION,
            }),
            turn(2, {
              state: "no_decision",
              decision: null,
              ended_at: null,
              limit: { reached: "model_call_limit", by: "server" },
              requester: { kind: "slack_bot" },
              place: "dm",
            }),
          ],
          next_cursor: null,
          people: [owner],
        }),
    });
    const list = await table();
    const rows = await waitFor(() => {
      const found = turnRows(list);
      expect(found.length).toBe(2);
      expect(found[0]?.textContent).toContain("Owner");
      return found;
    });
    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["메시지", "요청자", "시각", "채널", "결과", "자세히"]);
    const [first, second] = rows as [HTMLElement, HTMLElement];
    expect(first.textContent).toContain("작업 세션으로 넘김");
    expect(first.textContent).toContain("Slack 채널");
    expect(
      within(first)
        .getByRole("link", { name: "Slack 스레드" })
        .getAttribute("href"),
    ).toBe("https://example.slack.com/archives/C01/p1700000000000100");
    expect(
      within(first)
        .getByRole("link", { name: "스레드의 작업 세션" })
        .getAttribute("href"),
    ).toBe(`/sessions/${SESSION}`);
    expect(second.textContent).toContain("Slack 봇");
    expect(second.textContent).toContain("결정 없이 끝남");
    expect(second.textContent).toContain("모델 호출 한도에 닿음 (서버)");
    expect(second.textContent).toContain("개인 대화");
    expect(within(second).queryAllByRole("link")).toEqual([]);
  });

  test.each([
    ["ko", "Slack 채널", "비공개 채널", "개인 대화"],
    ["en", "Slack channel", "Private channel", "One-to-one conversations"],
    ["ja", "Slackチャンネル", "非公開チャンネル", "1対1の会話"],
  ] as const)(
    "in %s a row says its channel by name, a private one the reader is not in as that alone, and one with no name as a channel",
    async (locale, unnamed, shut, dm) => {
      const open = { name: "deploys", is_private: false };
      renderAt(
        TAB,
        {
          ...agentServer().routes,
          "GET /v1/auth/me": () => json(200, me()),
          [`GET ${TURNS}`]: () =>
            json(200, {
              items: [
                turn(1, { slack_channel: open }),
                turn(2, { slack_channel: { name: null, is_private: true } }),
                turn(3, { slack_channel: null }),
                turn(4, { place: "dm" }),
                // What it says may not be shown: nor is where it was.
                turn(5, {
                  slack_channel: { name: "secret-ops", is_private: true },
                  withheld: true,
                }),
              ],
              next_cursor: null,
            }),
        },
        locale,
      );
      const places = await waitFor(() => {
        const rows = document.querySelectorAll("tr[data-state]");
        expect(rows.length).toBe(4);
        return [...rows].map((row) => {
          const cells = within(row as HTMLElement).getAllByRole("cell");
          const place = cells[3]?.textContent ?? "";
          // The phone's line under the message says it too.
          expect(cells[0]?.textContent).toContain(` · ${place}`);
          return place;
        });
      });
      expect(places).toEqual(["Slack #deploys", shut, unnamed, dm]);
      expect(document.body.textContent).not.toContain("secret-ops");
    },
  );

  describe("요청자 이름", () => {
    const KIM = crypto.randomUUID();
    const LEFT = crypto.randomUUID();
    const UNNAMED = crypto.randomUUID();
    const UNKNOWN = crypto.randomUUID();
    const asked = [USER_ID, KIM, LEFT, UNNAMED, UNKNOWN];

    test.each([
      ["a member", "member", false],
      ["one of the team the agent belongs to", "member", true],
      ["an owner", "owner", false],
    ] as const)(
      "%s sees each requester's name as the list gives it, and the member list is not read",
      async (_, role, ofTeam) => {
        const { api } = renderAt(TAB, {
          ...agentServer().routes,
          "GET /v1/auth/me": () => json(200, me(undefined, role)),
          "GET /v1/my-teams": () =>
            json(200, {
              items: ofTeam
                ? [{ id: TEAM_ID, name: "결제팀", role: "member" }]
                : [],
              next_cursor: null,
            }),
          [`GET ${TURNS}`]: () =>
            json(200, {
              items: asked.map((user_id, i) =>
                turn(i + 1, { requester: { kind: "user", user_id } }),
              ),
              next_cursor: null,
              people: [
                owner,
                { user_id: KIM, display_name: "Kim", active: true },
                { user_id: LEFT, display_name: "Lee", active: false },
                { user_id: UNNAMED, display_name: null, active: true },
              ],
            }),
        });
        const list = await table();
        const names = await waitFor(() => {
          const found = turnRows(list);
          expect(found.length).toBe(asked.length);
          return found.map(
            (row) =>
              within(row).getAllByRole("cell")[1]?.querySelector(".truncate")
                ?.textContent,
          );
        });
        expect(names).toEqual([
          "Owner",
          "Kim",
          "Lee (비활성)",
          "이름 없는 멤버",
          `사용자 ${UNKNOWN.slice(0, 8)}`,
        ]);
        expect(api.calls.some((c) => c.path === "/v1/members")).toBe(false);
      },
    );
  });

  test("a turn its budget refused says why in one line", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () =>
        json(200, {
          items: [
            turn(1, {
              state: "no_decision",
              decision: null,
              refusal: "unknown_price_tokens",
              models: [],
            }),
            turn(2, {
              state: "no_decision",
              decision: null,
              refusal: "budget",
              models: [],
            }),
            turn(3, { state: "no_decision", decision: null, models: [] }),
            turn(4, {
              state: "no_decision",
              decision: null,
              limit: { reached: "time_limit", by: "server" },
              refusal: "unknown_price_tokens",
              models: [],
            }),
          ],
          next_cursor: null,
        }),
    });
    const list = await table();
    const rows = await waitFor(() => {
      const found = turnRows(list);
      expect(found.length).toBe(4);
      return found;
    });
    const [unknown, budget, plain, both] = rows as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    // A refused call the runner did not end in time: the limit that ended
    // the turn and the refusal behind it both show.
    expect(both.textContent).toContain("시간 한도에 닿음 (서버)");
    expect(both.textContent).toContain(
      "단가 미상 모델이라(또는 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어서) 비용을 셀 수 없어 모델을 부르지 않음",
    );
    expect(unknown.textContent).toContain(
      "단가 미상 모델이라(또는 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어서) 비용을 셀 수 없어 모델을 부르지 않음",
    );
    expect(budget.textContent).toContain(
      "이번 달 예산 한도에 닿아 모델을 부르지 못함",
    );
    expect(plain.textContent).toContain("결정 없이 끝남");
    expect(plain.textContent).not.toContain("모델을 부르지 못함");
  });

  test("a turn only its call's reserve refused names that cost and what was left, with no amount where only the cost was kept; an older api's row keeps the limit's line", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () =>
        json(200, {
          items: [
            turn(1, {
              state: "no_decision",
              decision: null,
              refusal: "budget",
              refusal_reserve_cost_usd: "2.867200",
              budget_left_usd: "0.994000",
              models: [],
            }),
            turn(4, {
              state: "no_decision",
              decision: null,
              refusal: "budget",
              refusal_reserve_cost_usd: "2.867200",
              budget_left_usd: null,
              models: [],
            }),
            turn(2, {
              state: "no_decision",
              decision: null,
              refusal: "budget",
              refusal_reserve_cost_usd: null,
              models: [],
            }),
            // An api from before the field: it is not there at all.
            turn(3, {
              state: "no_decision",
              decision: null,
              refusal: "budget",
              models: [],
            }),
            turn(5, {
              state: "no_decision",
              decision: null,
              refusal: "budget",
              refusal_reserve_cost_usd: "2.867200",
              budget_left_usd: "0.994000",
              budget_held: true,
              models: [],
            }),
            ...([100, 80] as const).map((budget_line_percent, index) =>
              turn(6 + index, {
                state: "no_decision",
                decision: null,
                refusal: "budget",
                refusal_reserve_cost_usd: "2.867200",
                budget_left_usd: "0.994000",
                budget_line_percent,
                models: [],
              }),
            ),
          ],
          next_cursor: null,
        }),
    });
    const list = await table();
    const rows = await waitFor(() => {
      const found = turnRows(list);
      expect(found.length).toBe(7);
      return found;
    });
    expect(rows[5]?.textContent).toContain(
      "이번 달 예산에서 쓴 금액과 진행 중인 호출이 잡아 둔 금액을 빼면 $0.99 남았는데",
    );
    expect(rows[6]?.textContent).toContain(
      "에이전트가 스스로 하는 일에 쓰는 월 예산의 80%에서",
    );
    const [reserve, costOnly, spent, older, held] = rows as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(reserve.textContent).toContain(
      "이번 호출의 최대 예상 비용($2.87)이 남은 예산($0.99)보다 커서 모델을 부르지 않음",
    );
    expect(costOnly.textContent).toContain(
      "이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않음",
    );
    expect(held.textContent).toContain(
      "에이전트의 다른 일이 이번 달 남은 예산을 잡아 두어 모델을 부르지 못함",
    );
    expect(held.textContent).not.toContain("최대 예상 비용");
    expect(reserve.textContent).not.toContain("예산 한도에 닿아");
    for (const row of [spent, older]) {
      expect(row.textContent).toContain(
        "이번 달 예산 한도에 닿아 모델을 부르지 못함",
      );
      expect(row.textContent).not.toContain("최대 예상 비용");
    }
  });

  test("a requester kind this release does not know keeps its row, the requester unknown", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () =>
        json(200, {
          items: [
            turn(1, {
              requester: { kind: "robot" },
            } as Partial<ConversationTurnItem>),
            turn(2, {
              requester: { kind: "toString" },
            } as Partial<ConversationTurnItem>),
            turn(3, { requester: { kind: "operator" } }),
            turn(4, {
              requester: { kind: "" },
            } as Partial<ConversationTurnItem>),
          ],
          next_cursor: null,
        }),
    });
    const list = await table();
    const rows = await waitFor(() => {
      const found = turnRows(list);
      expect(found.length).toBe(4);
      return found;
    });
    const [later, inherited, known, empty] = rows as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(empty.textContent).toContain("알 수 없음");
    expect(later.textContent).toContain("알 수 없음");
    // A name the label table inherits is no label of its own.
    expect(inherited.textContent).toContain("알 수 없음");
    expect(later.textContent).toContain("답하기");
    expect(later.textContent).not.toContain("robot");
    expect(known.textContent).toContain("운영자");
  });

  test("the initiator filter asks the server for one side", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () =>
        json(200, { items: [turn(1)], next_cursor: null }),
    });
    const user = await setupUser();
    await table();
    await user.click(screen.getByRole("button", { name: /^전체/ }));
    await user.click(await screen.findByRole("button", { name: "사람" }));
    await waitFor(() =>
      expect(
        reads(api).map((c) => new URLSearchParams(c.search).get("initiator")),
      ).toEqual([null, "person"]),
    );
  });

  test("the next page reads on with the cursor", async () => {
    const { api, history } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: (request) =>
        new URL(request.url).searchParams.get("cursor") === "next"
          ? json(200, {
              items: [turn(2, { decision: "no_reply" })],
              next_cursor: null,
            })
          : json(200, {
              items: Array.from({ length: 50 }, (_, n) => ({
                ...turn(1),
                id: `4c5d6e7f-0000-4000-8000-${String(n).padStart(12, "0")}` as ConversationTurnItem["id"],
              })),
              next_cursor: "next",
            }),
    });
    const user = await setupUser();
    await table();
    for (let page = 2; page <= 6; page++)
      await user.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("답하지 않음")).toBeDefined();
    expect(history.location.search).toContain("from=51");
    expect(
      reads(api).map((c) => new URLSearchParams(c.search).get("cursor")),
    ).toEqual([null, "next"]);
  });

  test("an empty list says so", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () => json(200, { items: [], next_cursor: null }),
    });
    expect(await screen.findByText("아직 대화가 없습니다")).toBeDefined();
  });

  test("a refused read says who may see it", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () => apiError(403, "FORBIDDEN", "forbidden"),
    });
    expect(
      await screen.findByText(
        "대화 기록은 워크스페이스 오너, 이 에이전트의 관리자와 담당 팀의 사람만 봅니다.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("table", { name: "최근 대화" })).toBeNull();
  });

  test("a new filter starts again from the first page, without the cursor", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: (request) => {
        const params = new URL(request.url).searchParams;
        if (params.get("initiator") === "person")
          return json(200, {
            items: [turn(3, { decision: "spawn_task" })],
            next_cursor: null,
          });
        return params.get("cursor") === "next"
          ? json(200, {
              items: [turn(2, { decision: "no_reply" })],
              next_cursor: null,
            })
          : json(200, {
              items: Array.from({ length: 50 }, (_, n) => ({
                ...turn(1),
                id: `4c5d6e7f-0000-4000-8000-${String(n).padStart(12, "0")}` as ConversationTurnItem["id"],
              })),
              next_cursor: "next",
            });
      },
    });
    const user = await setupUser();
    await table();
    for (let page = 2; page <= 6; page++)
      await user.click(screen.getByRole("button", { name: "다음" }));
    expect(await screen.findByText("답하지 않음")).toBeDefined();
    await user.click(screen.getByRole("button", { name: /^전체/ }));
    await user.click(await screen.findByRole("button", { name: "사람" }));
    expect(await screen.findByText("새 작업 세션 시작")).toBeDefined();
    const last = new URLSearchParams(reads(api).at(-1)?.search);
    expect([last.get("initiator"), last.get("cursor")]).toEqual([
      "person",
      null,
    ]);
    expect(screen.queryByRole("navigation", { name: /페이지/ })).toBeNull();
  });

  test("an agent gone since the page read it says so instead of a retry", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () => apiError(404, "NOT_FOUND", "not found"),
    });
    expect(
      await screen.findByText("에이전트를 찾을 수 없습니다"),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("nothing is read before the tab opens", async () => {
    const { api } = renderAt(`/agents/${AGENT_ID}`, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByRole("link", { name: "대화 기록" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads(api)).toEqual([]);
  });

  test("a failed read offers a retry", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: () => apiError(500, "INTERNAL", "boom", true),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
  });
});

describe("대화 턴의 판단 까닭과 상세", () => {
  const HOSTILE = '<img src=x onerror="alert(1)">';
  const detail = (n: number, over: Record<string, unknown> = {}) => ({
    turn: turn(n, {
      decision_reason: "배포 절차를 물어 답함",
      read_tools: ["read_thread"],
    }),
    messages: [
      {
        id: "5d6e7f80-0000-4000-8000-000000000001",
        source: "slack",
        sent_at: "2026-11-25T10:00:00.000Z",
        body: HOSTILE,
        body_state: null,
        slack: {
          ts: "1700000000.000100",
          url: "https://example.slack.com/archives/C01/p1700000000000100",
        },
      },
    ],
    answer: { body: `답 ${HOSTILE}`, body_state: null },
    ...over,
  });

  function serve(
    items: ConversationTurnItem[],
    read: unknown,
    validate: "strict" | "warn" = "strict",
    more: Record<string, () => Response> = {},
  ) {
    return renderAt(
      TAB,
      {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        "GET /v1/members": () =>
          json(200, memberPage({ items: [], next_cursor: null })),
        [`GET ${TURNS}`]: () => json(200, { items, next_cursor: null }),
        [`GET ${TURNS}/${id(1)}`]: () => json(200, read),
        ...more,
      },
      "ko",
      validate,
    );
  }

  test.each([
    ["retrying", "다시 시도하는 중"],
    ["late", "답이 늦어지는 중"],
  ] as const)(
    "a %s turn says so on its row and in its detail",
    async (waiting, label) => {
      const running = turn(1, { state: "running", ended_at: null, waiting });
      serve([running], detail(1, { turn: running }));
      const user = await setupUser();
      const list = await table();
      await waitFor(() => expect(list.textContent).toContain(label));
      await user.click(
        within(list).getByRole("button", { name: /대화 턴 자세히 보기/ }),
      );
      const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
      await within(dialog).findByText(label);
    },
  );

  test("a turn an older server withholds is not listed, and the list is read once more soon", async () => {
    const { services } = serve(
      [turn(1), turn(2, { place: "dm", withheld: true })],
      detail(1),
    );
    const list = await table();
    const rows = await waitFor(() => {
      const found = turnRows(list);
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    expect(rows.length).toBe(1);
    const pace = () =>
      pacesOf(services.queryClient, "agent-conversation-turns");
    expect(pace()).toEqual([READ_ONCE_MORE_MS]);
    await services.queryClient.refetchQueries({
      predicate: (query) => query.queryKey.includes("agent-conversation-turns"),
    });
    expect(pace()).toEqual([false]);
  });

  test("its button opens the turn: a person's text and the answer as text, never markup; Escape gives focus back", async () => {
    const { api } = serve([turn(1)], detail(1));
    const user = await setupUser();
    const list = await table();
    const button = await within(list).findByRole("button", {
      name: /대화 턴 자세히 보기/,
    });
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
    await within(dialog).findByText("배포 절차를 물어 답함");
    expect(dialog.textContent).toContain(HOSTILE);
    expect(dialog.textContent).toContain(`답 ${HOSTILE}`);
    expect(dialog.querySelectorAll("img")).toHaveLength(0);
    expect(dialog.textContent).toContain("Slack 스레드");
    expect(
      within(dialog)
        .getByRole("link", { name: "Slack에서 보기" })
        .getAttribute("href"),
    ).toBe("https://example.slack.com/archives/C01/p1700000000000100");
    expect(
      api.calls.filter((c) => c.path === `${TURNS}/${id(1)}`),
    ).toHaveLength(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(button);
  });

  test.each([
    ["provider_refused", "모델 연결에 문제가 있어 모델을 부르지 못함"],
    [
      "requester_not_allowed",
      "답하기 전에 확인했을 때 시킨 사람이 이 에이전트를 쓸 수 없어 답하지 않음",
    ],
    [
      "requester_unconfirmed",
      "답하기 전에 시킨 사람을 확인하지 못해 답하지 않음",
    ],
    [
      "agent_inactive",
      "답하기 전에 확인했을 때 에이전트가 일시 정지되어 있어 답하지 않음",
    ],
    [
      "channel_stopped",
      "답하기 전에 확인했을 때 에이전트를 쓸 수 없는 채널이어서 답하지 않음",
    ],
    [
      "rollout_off",
      "답하기 전에 확인했을 때 에이전트의 대화가 꺼져 있어 답하지 않음",
    ],
    [
      "turn_unread",
      "이 메시지를 읽을 수 있는 새 버전의 서버가 없어 답하지 못함",
    ],
    ["api_error", "남긴 까닭이 없습니다"],
    [null, "남긴 까닭이 없습니다"],
  ] as const)(
    "a turn that ended with the detail %s says %s where its reason goes, and names no connection or key",
    async (end_detail, said) => {
      const failed = turn(1, {
        state: "no_decision",
        decision: null,
        end_reason: "engine_failed",
        end_detail,
      });
      serve([failed], detail(1, { turn: failed, answer: null }));
      const user = await setupUser();
      await user.click(
        await within(await table()).findByRole("button", {
          name: /대화 턴 자세히 보기/,
        }),
      );
      const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
      const reason = (
        await within(dialog).findByRole("heading", { name: "판단 이유" })
      ).closest("section");
      expect(reason?.textContent).toBe(`판단 이유${said}`);
    },
  );

  test("a click on the row itself opens it too", async () => {
    serve([turn(1)], detail(1));
    const user = await setupUser();
    const list = await table();
    const row = await waitFor(() => {
      const found = turnRows(list)[0];
      expect(found).toBeDefined();
      return found as HTMLElement;
    });
    await user.click(within(row).getByText("배포는 언제 하나요?"));
    expect(
      await screen.findByRole("dialog", { name: "대화 자세히" }),
    ).toBeDefined();
  });

  test.each([
    [
      "names what it read, the models, tokens and cost, and the calls not counted yet",
      {
        read_tools: ["read_thread", "read_turns", "later_tool"],
        unpriced_calls: 2,
      },
      "Slack 스레드, 지난 대화, later_tool",
      "claude-sonnet-5 · 입력 1.2K · 출력 300 · $0.01집계 전 호출 2건",
    ],
    [
      "says so where it read nothing and called no model",
      { models: [], input_tokens: 0, output_tokens: 0, cost_usd: "0" },
      "읽은 것이 없습니다",
      "없음 · 입력 0 · 출력 0 · $0.00",
    ],
  ])("an opened turn %s", async (_case, over, read, usage) => {
    serve([turn(1)], detail(1, { turn: turn(1, over) }));
    const user = await setupUser();
    await user.click(
      await within(await table()).findByRole("button", {
        name: /대화 턴 자세히 보기/,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
    await within(dialog).findByText(read);
    expect(
      within(dialog)
        .getByRole("heading", { name: "모델과 비용" })
        .closest("section")?.textContent,
    ).toBe(`모델과 비용${usage}`);
  });

  describe("the repository places a turn read", () => {
    const COMMIT = Array.from(
      crypto.getRandomValues(new Uint8Array(20)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const PLACES = [
      {
        kind: "file",
        repository: "web",
        path: "src/retry.ts",
        number: null,
        commit: COMMIT,
        read_at: "2026-11-25T10:00:04.000Z",
      },
      {
        kind: "tree",
        repository: "web",
        path: "",
        number: null,
        commit: COMMIT,
        read_at: "2026-11-25T10:00:05.000Z",
      },
      {
        kind: "pull_request",
        repository: "api",
        path: null,
        number: 42,
        commit: null,
        read_at: "2026-11-25T10:00:06.000Z",
      },
      {
        kind: "later_kind",
        repository: "api",
        path: null,
        number: 7,
        commit: null,
        read_at: "2026-11-25T10:00:07.000Z",
      },
    ];

    async function opened(repositoryReads: unknown) {
      serve(
        [turn(1)],
        repositoryReads === undefined
          ? detail(1)
          : detail(1, { repository_reads: repositoryReads }),
      );
      const user = await setupUser();
      await user.click(
        await within(await table()).findByRole("button", {
          name: /대화 턴 자세히 보기/,
        }),
      );
      const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
      await within(dialog).findByText("배포 절차를 물어 답함");
      return dialog;
    }

    test("each place as one line: repository, kind, where; a kind a later release added as named", async () => {
      expect(
        within(section(await opened(PLACES)))
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual([
        `web · 파일 · src/retry.ts · @${COMMIT.slice(0, 7)}`,
        `web · 폴더 · / · @${COMMIT.slice(0, 7)}`,
        "api · 풀 리퀘스트 · #42",
        "api · later_kind · #7",
      ]);
    });

    const section = (dialog: HTMLElement) =>
      within(dialog)
        .getByRole("heading", { name: "읽은 저장소 위치" })
        .closest("section") as HTMLElement;

    test("a turn that read none says so, with no line", async () => {
      const shown = section(await opened([]));
      expect(shown.textContent).toContain("이 턴은 저장소를 읽지 않았습니다");
      expect(within(shown).queryAllByRole("listitem")).toHaveLength(0);
    });

    test("withheld (null) says whose it is, not that none was read", async () => {
      const shown = section(await opened(null));
      expect(shown.textContent).toContain(
        "이 대화의 내용은 참여한 사람만 볼 수 있습니다",
      );
      expect(shown.textContent).not.toContain(
        "이 턴은 저장소를 읽지 않았습니다",
      );
      expect(within(shown).queryAllByRole("listitem")).toHaveLength(0);
    });

    test("an older server's turn, with no field, shows no section", async () => {
      const dialog = await opened(undefined);
      expect(dialog.textContent).not.toContain("읽은 저장소 위치");
    });
  });

  describe("the other channels a turn read", () => {
    async function opened(channelReads: unknown) {
      serve([turn(1)], detail(1, { channel_reads: channelReads }));
      const user = await setupUser();
      await user.click(
        await within(await table()).findByRole("button", {
          name: /대화 턴 자세히 보기/,
        }),
      );
      const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
      await within(dialog).findByText("배포 절차를 물어 답함");
      return dialog;
    }
    const read = {
      channel: { id: "C1", name: "고객문의" },
      method: "history",
      since: "2026-11-18T10:00:00.000Z",
      until: "2026-11-25T10:00:00.000Z",
      posts: 12,
      refused: null,
      read_at: "2026-11-25T10:00:00.000Z",
    };
    const none = { since: null, until: null, posts: 0 };

    test("each as one line, with how many posts or why it was not read, and how many are not shown", async () => {
      const dialog = await opened({
        items: [
          read,
          { ...read, ...none, method: "search", posts: 3 },
          { ...read, ...none, channel: null, refused: "private_elsewhere" },
          {
            ...read,
            ...none,
            channel: { id: "C2", name: null },
            refused: "a_later_reason",
          },
        ],
        hidden: 2,
      });
      const section = within(dialog)
        .getByRole("heading", { name: "읽은 채널" })
        .closest("section") as HTMLElement;
      const lines = within(section)
        .getAllByRole("listitem")
        .map((item) => item.textContent ?? "");
      // The days it read, from and to, then the count.
      expect(lines[0]).toMatch(/^#고객문의 · .+ – .+ · 글 12개$/);
      expect(lines.slice(1)).toEqual([
        "#고객문의 · 검색 · 글 3개",
        "이름을 밝히지 않은 채널 · 채널에서는 다른 비공개 채널을 읽지 않음",
        "C2 · Slack에서 읽지 못함",
      ]);
      expect(section.textContent).toContain(
        "볼 수 없는 채널을 읽은 기록이 2건 더 있습니다",
      );
    });

    test("with none hidden, the ones read alone", async () => {
      const dialog = await opened({ items: [read], hidden: 0 });
      expect(dialog.textContent).toContain("#고객문의");
      expect(dialog.textContent).not.toContain("볼 수 없는 채널을 읽은 기록");
    });

    test("with every one hidden, how many", async () => {
      const dialog = await opened({ items: [], hidden: 1 });
      expect(dialog.textContent).toContain(
        "볼 수 없는 채널을 읽은 기록이 1건 더 있습니다",
      );
    });

    test("a turn that read none, and an older server's, show no section", async () => {
      const dialog = await opened({ items: [], hidden: 0 });
      expect(dialog.textContent).not.toContain("읽은 채널");
    });
  });

  test.each([
    [
      "in a DM, whose it is",
      { place: "dm", slack_channel: null },
      "이 대화의 내용은 참여한 사람만 볼 수 있습니다",
    ],
    [
      "in a channel not confirmed, that it was not",
      { place: "channel", slack_channel: null },
      "이 채널을 볼 수 있는지 확인하지 못해 내용을 가렸습니다",
    ],
  ] as const)(
    "a turn whose words are withheld when opened says, %s, and shows no text",
    async (_where, where, why) => {
      serve(
        [turn(1, where)],
        detail(1, {
          turn: turn(1, { ...where, withheld: true, read_tools: null }),
          messages: [
            {
              id: "5d6e7f80-0000-4000-8000-000000000001",
              source: "web",
              sent_at: "2026-11-25T10:00:00.000Z",
              body: null,
              body_state: "withheld",
              slack: null,
            },
          ],
          answer: { body: null, body_state: "withheld" },
        }),
      );
      const user = await setupUser();
      await user.click(
        await within(await table()).findByRole("button", {
          name: /대화 턴 자세히 보기/,
        }),
      );
      const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
      await within(dialog).findByText(why);
      expect(dialog.textContent).not.toContain("판단 이유");
      expect(dialog.textContent).not.toContain("에이전트 답");
      expect(dialog.textContent).toContain(
        "읽은 것을 기록하기 전의 턴이라 알 수 없습니다",
      );
    },
  );

  test("a proposing turn shows its proposal's result and its words under the proposal's title", async () => {
    const proposing = turn(1, { decision: "propose_task" });
    serve(
      [proposing],
      detail(1, {
        turn: proposing,
        answer: { body: "이 오류를 고치는 작업을 열까요?", body_state: null },
        proposal: { effect: "proposed", state: "expired", result: "expired" },
      }),
    );
    const user = await setupUser();
    await user.click(
      await within(await table()).findByRole("button", {
        name: /대화 턴 자세히 보기/,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
    const part = (
      await within(dialog).findByRole("heading", {
        name: "작업 제안",
      })
    ).closest("section");
    expect(part?.textContent).toBe("작업 제안만료됨");
    const words = within(dialog)
      .getByRole("heading", { name: "제안 내용" })
      .closest("section");
    expect(words?.textContent).toContain("이 오류를 고치는 작업을 열까요?");
    expect(dialog.textContent).not.toContain("에이전트 답");
  });

  test("a routine draft's turn shows its words under the proposal's title, not as an answer", async () => {
    const drafting = turn(1, { decision: "propose_routine" });
    serve(
      [drafting],
      detail(1, {
        turn: drafting,
        answer: { body: "매일 아침 9시에 올릴게요.", body_state: null },
      }),
    );
    const user = await setupUser();
    await user.click(
      await within(await table()).findByRole("button", {
        name: /대화 턴 자세히 보기/,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
    const words = (
      await within(dialog).findByRole("heading", { name: "제안 내용" })
    ).closest("section");
    expect(words?.textContent).toContain("매일 아침 9시에 올릴게요.");
    expect(dialog.textContent).not.toContain("에이전트 답");
  });

  describe("a proposal's [Start]", () => {
    const proposing = turn(1, { decision: "propose_task" });
    const proposalId = crypto.randomUUID();
    const START = `POST /v1/agents/${AGENT_ID}/task-proposals/${proposalId}/start`;
    const withProposal = (
      proposal: Record<string, unknown>,
      over: Record<string, unknown> = {},
    ) => detail(1, { turn: proposing, proposal, ...over });
    const open = {
      id: proposalId,
      effect: "proposed",
      state: "open",
      result: null,
    };

    async function openDetail() {
      const user = await setupUser();
      await user.click(
        await within(await table()).findByRole("button", {
          name: /대화 턴 자세히 보기/,
        }),
      );
      const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
      const part = (
        await within(dialog).findByRole("heading", { name: "작업 제안" })
      ).closest("section") as HTMLElement;
      return { user, part };
    }

    test("an open one's [Start] presses it, says it started, and reads the turn again, the button left in its place and held", async () => {
      let reads = 0;
      const { api } = serve([proposing], null, "strict", {
        [`GET ${TURNS}/${id(1)}`]: () => {
          reads += 1;
          return json(
            200,
            withProposal(
              reads === 1
                ? open
                : { ...open, state: "started", result: "started" },
            ),
          );
        },
        [START]: () => json(200, { result: "started", reason: null }),
      });
      const { user, part } = await openDetail();
      await user.click(within(part).getByRole("button", { name: "시작" }));

      await within(part).findByText("작업을 시작했습니다.");
      await waitFor(() => expect(part.textContent).toContain("시작됨"));
      expect(
        within(part)
          .getByRole("button", { name: "시작" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(
        api.calls.filter((c) => `${c.method} ${c.path}` === START),
      ).toHaveLength(1);
      expect(reads).toBe(2);
    });

    test.each([
      [{ result: "already_started", reason: null }, "이미 시작되었습니다."],
      [
        { result: "expired", reason: null },
        "만료됨: 기한이 지나 시작하지 않았습니다.",
      ],
      [
        { result: "refused", reason: null },
        "시작하지 않았습니다. 까닭은 Slack에서 알려 드립니다.",
      ],
      [{ result: "unavailable", reason: null }, "지금은 시작할 수 없습니다."],
    ])("a press that did not start says why: %o", async (answer, line) => {
      serve([proposing], withProposal(open), "strict", {
        [START]: () => json(200, answer),
      });
      const { user, part } = await openDetail();
      await user.click(within(part).getByRole("button", { name: "시작" }));
      expect((await within(part).findByRole("status")).textContent).toBe(line);
    });

    test("a result a later server release added shows as named and does not take the dialog down", async () => {
      serve(
        [proposing],
        withProposal(open),
        // Production only warns on a value a later release added.
        "warn",
        { [START]: () => json(200, { result: "paused", reason: null }) },
      );
      const { user, part } = await openDetail();
      await user.click(within(part).getByRole("button", { name: "시작" }));
      expect((await within(part).findByRole("status")).textContent).toBe(
        "paused",
      );
      expect(screen.getByRole("dialog", { name: "대화 자세히" })).toBeDefined();
    });

    test("a press refused because the conversation is withheld says only its viewers may start it", async () => {
      serve([proposing], withProposal(open), "strict", {
        [START]: () =>
          apiError(403, "FORBIDDEN", "forbidden", false, {
            reason_code: "conversation_withheld",
          }),
      });
      const { user, part } = await openDetail();
      await user.click(within(part).getByRole("button", { name: "시작" }));
      expect((await screen.findByRole("alert")).textContent).toBe(
        "이 대화를 볼 수 있는 사람만 시작할 수 있습니다.",
      );
    });

    test("a person with no Slack link is told to link it, with the way there", async () => {
      serve([proposing], withProposal(open), "strict", {
        [START]: () => json(200, { result: "refused", reason: "unlinked" }),
      });
      const { user, part } = await openDetail();
      await user.click(within(part).getByRole("button", { name: "시작" }));
      const status = await within(part).findByRole("status");
      expect(status.textContent).toContain(
        "Slack 계정을 연결해야 시작할 수 있습니다.",
      );
      expect(within(status).getByRole("link").getAttribute("href")).toBe(
        "/account#linked-accounts",
      );
    });

    test.each([
      ["started", "started", "시작됨"],
      ["expired", "expired", "만료됨"],
    ])(
      "a %s one shows no [Start], only where it stands",
      async (state, result, label) => {
        serve([proposing], withProposal({ ...open, state, result }));
        const { part } = await openDetail();
        expect(part.textContent).toBe(`작업 제안${label}`);
        expect(within(part).queryByRole("button")).toBeNull();
      },
    );

    test("a withheld turn's open proposal shows no [Start]", async () => {
      const listed = turn(1, { decision: "propose_task" });
      serve(
        [listed],
        detail(1, {
          turn: { ...listed, withheld: true },
          proposal: open,
          answer: { body: null, body_state: "withheld" },
        }),
      );
      const { part } = await openDetail();
      expect(part.textContent).toBe("작업 제안열려 있음");
      expect(within(part).queryByRole("button")).toBeNull();
    });
  });

  test("a proposal whose effect this screen does not know still shows under the proposal's title, as named", async () => {
    const proposing = turn(1, { decision: "propose_task" });
    serve(
      [proposing],
      detail(1, {
        turn: proposing,
        proposal: { effect: "some_new_skip", state: null, result: null },
      }),
      // Production only warns on a value a later release added.
      "warn",
    );
    const user = await setupUser();
    await user.click(
      await within(await table()).findByRole("button", {
        name: /대화 턴 자세히 보기/,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
    const part = (
      await within(dialog).findByRole("heading", { name: "작업 제안" })
    ).closest("section");
    expect(part?.textContent).toBe("작업 제안some_new_skip");
  });

  test.each([
    ["unavailable", "글을 불러오지 못했습니다"],
    [
      "not_loaded",
      "스레드가 길어 이 글까지 읽지 못했습니다. Slack에서 봅니다.",
    ],
  ])(
    "a Slack message it could not read (%s) says so and links to Slack",
    async (state, notice) => {
      serve(
        [turn(1)],
        detail(1, {
          messages: [
            {
              id: "5d6e7f80-0000-4000-8000-000000000001",
              source: "slack",
              sent_at: "2026-11-25T10:00:00.000Z",
              body: null,
              body_state: state,
              slack: {
                ts: "1700000000.000100",
                url: "https://example.slack.com/archives/C01/p1700000000000100",
              },
            },
          ],
        }),
      );
      const user = await setupUser();
      await user.click(
        await within(await table()).findByRole("button", {
          name: /대화 턴 자세히 보기/,
        }),
      );
      const dialog = await screen.findByRole("dialog", { name: "대화 자세히" });
      await within(dialog).findByText(notice);
      expect(
        within(dialog).getByRole("link", { name: "Slack에서 보기" }),
      ).toBeDefined();
    },
  );

  async function openMessage(read: unknown) {
    serve([turn(1)], read);
    const user = await setupUser();
    await user.click(
      await within(await table()).findByRole("button", {
        name: /대화 턴 자세히 보기/,
      }),
    );
    return screen.findByRole("dialog", { name: "대화 자세히" });
  }

  test("a Slack message Werft let go of says its text is in Slack and links to it", async () => {
    const dialog = await openMessage(
      detail(1, {
        messages: [],
        slack_only: {
          slack: {
            ts: "1700000000.000300",
            url: "https://slack.com/archives/C01/p1700000000000300",
          },
        },
      }),
    );
    await within(dialog).findByText(
      "Slack에서 받은 글입니다. 본문은 Slack에서 봅니다.",
    );
    expect(dialog.textContent).not.toContain("글로 받은 요청이 아닙니다");
    expect(
      within(dialog)
        .getByRole("link", { name: "Slack에서 보기" })
        .getAttribute("href"),
    ).toBe("https://slack.com/archives/C01/p1700000000000300");
  });

  test("one whose place the turn did not keep says so with no link", async () => {
    const dialog = await openMessage(
      detail(1, { messages: [], slack_only: { slack: null } }),
    );
    await within(dialog).findByText(
      "Slack에서 받은 글입니다. 본문은 Slack에서 봅니다.",
    );
    expect(
      within(dialog).queryByRole("link", { name: "Slack에서 보기" }),
    ).toBeNull();
  });

  test.each([
    ["null", { slack_only: null }],
    ["left out by an older server", {}],
  ])(
    "a turn whose request was no message (%s) still says so",
    async (_, over) => {
      const dialog = await openMessage(detail(1, { messages: [], ...over }));
      await within(dialog).findByText("글로 받은 요청이 아닙니다");
      expect(dialog.textContent).not.toContain("본문은 Slack에서 봅니다");
    },
  );

  test("a message whose row is kept shows its text as before", async () => {
    const dialog = await openMessage(detail(1, { slack_only: null }));
    await within(dialog).findByText("배포 절차를 물어 답함");
    expect(dialog.textContent).toContain(HOSTILE);
    expect(dialog.textContent).not.toContain("본문은 Slack에서 봅니다");
    expect(dialog.textContent).not.toContain("글로 받은 요청이 아닙니다");
  });
});

describe("일반 쪽의 개인 대화 설정", () => {
  const TAB = `/agents/${AGENT_ID}?tab=settings`;
  const DM = `/v1/agents/${AGENT_ID}/dm/settings`;
  const empty = () => json(200, { items: [], next_cursor: null });
  const setting = async () =>
    (await screen.findByText("개인 대화")).closest("li") as HTMLElement;

  test("an agent's manager turns it off and on again, each save sending only dm_enabled", async () => {
    const server = agentServer();
    const sent: unknown[] = [];
    const gate = Promise.withResolvers<void>();
    renderAt(TAB, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: empty,
      [`PUT ${DM}`]: async (request: Request) => {
        sent.push(await request.clone().json());
        await gate.promise;
        return server.routes[`PUT ${DM}`]?.(request) ?? json(500, {});
      },
    });
    const row = await setting();
    const toggle = await within(row).findByRole("switch", {
      name: "개인 대화",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.getAttribute("aria-disabled") === null).toBe(true);
    // The switch says it: no word beside it.
    expect(within(row).queryByText("켜짐")).toBeNull();
    expect(row.textContent).toContain("웹과 Slack DM에 함께 적용됩니다.");
    const user = await setupUser();
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-disabled")).toBe("true"),
    );
    gate.resolve();
    await waitFor(() =>
      expect(
        within(row)
          .getByRole("switch", { name: "개인 대화" })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
    expect(
      await screen.findByText("개인 대화 설정을 저장했습니다."),
    ).toBeDefined();
    await user.click(within(row).getByRole("switch", { name: "개인 대화" }));
    await waitFor(() =>
      expect(
        within(row)
          .getByRole("switch", { name: "개인 대화" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(sent).toEqual([{ dm_enabled: false }, { dm_enabled: true }]);
  });

  test("someone who does not manage the agent reads the setting but gets no switch", async () => {
    const { api } = renderAt(TAB, {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${TURNS}`]: () =>
        json(200, { items: [turn(1)], next_cursor: null }),
    });
    const row = await setting();
    const value = await within(row).findByText("켜짐");
    // Below sm the status column is display:none; with no switch to read,
    // the value must sit outside it.
    expect(value.closest(".hidden") === null).toBe(true);
    // Booleans, not elements: a failing match prints a DOM node in full.
    expect(screen.queryAllByRole("switch", { name: "개인 대화" }).length).toBe(
      0,
    );
    expect(row.querySelector("[role=switch]") === null).toBe(true);
    expect(api.calls.filter((c) => c.path === DM)).toEqual([]);
  });

  test("a save whose agent cannot be read back claims nothing until a read shows the saved value", async () => {
    const server = agentServer();
    const read = server.routes[`GET /v1/agents/${AGENT_ID}`];
    let failNext = false;
    renderAt(TAB, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: empty,
      [`GET /v1/agents/${AGENT_ID}`]: () => {
        if (!failNext) return read();
        failNext = false;
        return apiError(500, "INTERNAL", "down");
      },
      [`PUT ${DM}`]: (request: Request) => {
        failNext = true;
        return server.routes[`PUT ${DM}`](request);
      },
    });
    const row = await setting();
    const user = await setupUser();
    await user.click(
      await within(row).findByRole("switch", { name: "개인 대화" }),
    );
    // The old switch never stands beside a saved notice.
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    const reread = await setting();
    await waitFor(() =>
      expect(
        within(reread)
          .getByRole("switch", { name: "개인 대화" })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });

  test("an older server that leaves the setting out reads as on", async () => {
    const server = agentServer();
    renderAt(
      TAB,
      {
        ...server.routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${TURNS}`]: empty,
        [`GET /v1/agents/${AGENT_ID}`]: () => {
          const { dm_enabled: _, ...agent } = server.detail().agent;
          return json(200, { ...server.detail(), agent });
        },
      },
      "ko",
      "warn",
    );
    const row = await setting();
    const toggle = await within(row).findByRole("switch", {
      name: "개인 대화",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  test("a second press while a save is in flight sends nothing more", async () => {
    const server = agentServer();
    const sent: unknown[] = [];
    let answer = () => {};
    renderAt(TAB, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: empty,
      [`PUT ${DM}`]: async (request: Request) => {
        sent.push(await request.clone().json());
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
        return server.routes[`PUT ${DM}`](request);
      },
    });
    const row = await setting();
    const user = await setupUser();
    const toggle = await within(row).findByRole("switch", {
      name: "개인 대화",
    });
    await user.click(toggle);
    await waitFor(() => expect(sent).toHaveLength(1));
    await user.click(within(row).getByRole("switch", { name: "개인 대화" }));
    answer();
    expect(
      await screen.findByText("개인 대화 설정을 저장했습니다."),
    ).toBeDefined();
    expect(sent).toEqual([{ dm_enabled: false }]);
  });

  test("a save the server refuses keeps the setting and says why", async () => {
    renderAt(TAB, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${TURNS}`]: empty,
      [`PUT ${DM}`]: () => apiError(403, "FORBIDDEN", "forbidden"),
    });
    const row = await setting();
    const user = await setupUser();
    await user.click(
      await within(row).findByRole("switch", { name: "개인 대화" }),
    );
    expect(
      await screen.findByText(
        "에이전트 관리자와 오너만 할 수 있습니다. 지금 역할: 오너.",
      ),
    ).toBeDefined();
    expect(
      within(row)
        .getByRole("switch", { name: "개인 대화" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(row.textContent).not.toContain("개인 대화 설정을 저장했습니다.");
  });
});
