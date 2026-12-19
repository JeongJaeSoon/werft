import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { AnswerablePendingRequest } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const NOW = new Date("2026-12-07T09:00:00.000Z");
const ago = (minutes: number, seconds = 30) =>
  new Date(NOW.getTime() - (minutes * 60 + seconds) * 1000).toISOString();
const LATER = "2026-12-07T11:30:00.000Z";

const [FIRST, SECOND, THIRD] = [randomUUID(), randomUUID(), randomUUID()];

function permission(
  sessionId: string,
  title: string,
  minutes: number,
  requestId: string,
): AnswerablePendingRequest {
  return {
    session_id: sessionId,
    session_title: title,
    agent_name: "배포 지기",
    request: {
      kind: "permission",
      request_id: requestId,
      turn_id: "1",
      attempt_id: "att_1",
      created_at: ago(minutes),
      expires_at: LATER,
      tool: "Bash",
      input: { command: "bun test" },
    },
  };
}

function question(
  sessionId: string,
  title: string,
  minutes: number,
): AnswerablePendingRequest {
  return {
    session_id: sessionId,
    session_title: title,
    agent_name: "문서 지기",
    request: {
      kind: "question",
      request_id: "req_q",
      turn_id: "1",
      attempt_id: "att_1",
      created_at: ago(minutes),
      expires_at: LATER,
      questions: [
        {
          question_id: "q1",
          prompt: "초안을 어느 말투로 쓸까요?",
          options: [
            { option_id: "plain", label: "담백하게" },
            { option_id: "warm", label: "따뜻하게" },
          ],
          multi_select: false,
          allow_free_text: true,
        },
      ],
    },
  };
}

// The demo's shape: two approvals (1 h 5 min, 12 min) and a question (34 min).
const REQUESTS = [
  permission(SECOND, "온보딩 문서 정리", 12, "req_b"),
  question(THIRD, "12월 릴리스 노트 초안", 34),
  permission(FIRST, "결제 웹훅 재시도 고치기", 65, "req_a"),
];

const noContext = (id: string) => ({
  [`GET /v1/sessions/${id}/events`]: () =>
    apiError(404, "NOT_FOUND", "Resource not found"),
  [`GET /v1/sessions/${id}/turns`]: () =>
    apiError(404, "NOT_FOUND", "Resource not found"),
});

function routes(
  items: readonly AnswerablePendingRequest[] = REQUESTS,
  extra: Record<
    string,
    (request: Request) => Response | Promise<Response>
  > = {},
) {
  return {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/pending-requests": () => json(200, { items, more: false }),
    ...noContext(FIRST),
    ...noContext(SECOND),
    ...noContext(THIRD),
    ...extra,
  };
}

const rowLinks = () =>
  within(screen.getByRole("table"))
    .getAllByRole("link")
    .map((link) => link.textContent);

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

describe("inbox screen", () => {
  test("lists the longest wait first and counts each kind in its tab", async () => {
    renderAt("/inbox", routes());
    await screen.findByRole("table");
    expect(rowLinks()).toEqual([
      "결제 웹훅 재시도 고치기",
      "12월 릴리스 노트 초안",
      "온보딩 문서 정리",
    ]);
    const rows = within(screen.getByRole("table")).getAllByRole("row");
    expect(
      rows
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[2]?.textContent),
    ).toEqual(["1시간 5분", "34분", "12분"]);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["전체 3", "승인 2", "질문 1"]);
  });

  test("a kind with nothing waiting has no tab, and with no requests the list says so", async () => {
    renderAt("/inbox", routes([REQUESTS[0] as AnswerablePendingRequest]));
    await screen.findByRole("table");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "전체 1",
      "승인 1",
    ]);
  });

  test("with no requests the list says so and the all tab stays", async () => {
    renderAt("/inbox", routes([]));
    expect(await screen.findByText("받은 것이 없습니다.")).toBeTruthy();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "전체 0",
    ]);
  });

  test("a wait over an hour is in the attention colour and a shorter one is not", async () => {
    renderAt("/inbox", routes());
    await screen.findByRole("table");
    // The wait column's own cell; the first cell repeats it for a phone's stacked row.
    const cell = (text: string) =>
      within(
        within(screen.getByRole("table"))
          .getAllByRole("row")
          .find(
            (row) => within(row).queryAllByText(text).length > 0,
          ) as HTMLElement,
      ).getAllByRole("cell")[2]?.firstElementChild as HTMLElement;
    expect(cell("1시간 5분").className).toContain("attention");
    expect(cell("12분").className).not.toContain("attention");
  });

  test("picking a row shows its request in the detail and leaves the address", async () => {
    const user = await setupUser();
    const { history } = renderAt("/inbox", routes());
    await screen.findByRole("table");
    await user.click(
      screen.getByRole("link", { name: "12월 릴리스 노트 초안" }),
    );
    const panel = await screen.findByRole("complementary", {
      name: "요청 상세",
    });
    expect(
      within(panel).getByRole("heading", { name: "12월 릴리스 노트 초안" }),
    ).toBeTruthy();
    expect(history.location.pathname).toBe("/inbox");
  });

  test("allow sends one answer, the row leaves, the next row is picked and holds the keyboard", async () => {
    const user = await setupUser();
    let answered = false;
    const { api } = renderAt("/inbox", {
      ...routes(),
      "GET /v1/pending-requests": () =>
        json(200, {
          items: answered
            ? REQUESTS.filter((item) => item.request.request_id !== "req_a")
            : REQUESTS,
          more: false,
        }),
      [`POST /v1/sessions/${FIRST}/answers`]: () => {
        answered = true;
        return json(202, {
          receipt_id: RECEIPT_ID,
          receipt_status: "accepted",
        });
      },
    });
    await screen.findByRole("table");
    const panel = await screen.findByRole("complementary", {
      name: "요청 상세",
    });
    await user.click(within(panel).getByRole("button", { name: "허용" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "결제 웹훅 재시도 고치기" }),
      ).toBeNull(),
    );
    const posts = api.calls.filter((call) => call.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe(`/v1/sessions/${FIRST}/answers`);
    expect(posts[0]?.body).toEqual({
      request_id: "req_a",
      kind: "permission",
      action: "allow",
    });
    const next = screen.getByRole("link", { name: "12월 릴리스 노트 초안" });
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(await screen.findByText("답했습니다.")).toBeTruthy();
  });

  test("a refused answer leaves the row and says why in the detail", async () => {
    const user = await setupUser();
    renderAt("/inbox", {
      ...routes(),
      [`POST /v1/sessions/${FIRST}/answers`]: () =>
        apiError(409, "REQUEST_STALE", "stale"),
    });
    await screen.findByRole("table");
    const panel = await screen.findByRole("complementary", {
      name: "요청 상세",
    });
    await user.click(within(panel).getByRole("button", { name: "허용" }));
    expect(
      await screen.findByText(
        "세션이 그새 다음으로 넘어가 이 요청은 더 이상 유효하지 않습니다.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "결제 웹훅 재시도 고치기" }),
    ).toBeTruthy();
  });

  test("the context is left out when the session cannot be read", async () => {
    renderAt("/inbox", routes());
    await screen.findByRole("table");
    await screen.findByRole("complementary", { name: "요청 상세" });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "대화 맥락" })).toBeNull(),
    );
  });

  test("the context shows the two lines before the request and a link to the session", async () => {
    const turn = {
      turn_id: "1",
      session_id: FIRST,
      status: "completed",
      message: "웹훅 재시도를 고쳐 줘",
      channel: null,
      created_by: null,
      slack_permalink: null,
      terminal_reason: null,
      checkpoint_revision: null,
      created_at: ago(70),
      started_at: ago(70),
      ended_at: ago(66),
    };
    const reply = `id: ev_1\nevent: assistant\ndata: ${JSON.stringify({
      schema_version: 1,
      session_id: FIRST,
      turn_id: "1",
      attempt_id: null,
      occurred_at: ago(66),
      data: { type: "assistant", text: "재시도 횟수를 먼저 확인하겠습니다." },
    })}\n\n`;
    renderAt(
      "/inbox",
      routes(REQUESTS, {
        [`GET /v1/sessions/${FIRST}/events`]: () =>
          new Response(reply, {
            headers: { "content-type": "text/event-stream" },
          }),
        [`GET /v1/sessions/${FIRST}/turns`]: () =>
          json(200, { items: [turn], next_cursor: null }),
      }),
    );
    const context = await screen.findByRole("region", { name: "대화 맥락" });
    expect(within(context).getByText("웹훅 재시도를 고쳐 줘")).toBeTruthy();
    expect(
      within(context).getByText("재시도 횟수를 먼저 확인하겠습니다."),
    ).toBeTruthy();
    expect(
      within(context)
        .getByRole("link", { name: "세션에서 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/${FIRST}`);
  });

  test("?tab=question lists the questions only", async () => {
    renderAt("/inbox?tab=question", routes());
    await screen.findByRole("table");
    expect(rowLinks()).toEqual(["12월 릴리스 노트 초안"]);
  });

  describe("setup an agent waits on", () => {
    const base = agentServer().detail().agent;
    const agents = (action: string | null) => () =>
      json(200, {
        items: [
          {
            ...base,
            summary: {
              version: {
                version_no: 1,
                role: "reviewer",
                instructions: "Review.",
                mcp_servers: [],
                credential_refs: [],
              },
              connection_id: null,
              release_label: null,
              release_model: null,
              bound_credential_refs: [],
              admins: ["Owner"],
              needs_input_count: 0,
              running_count: 0,
              slack_action: action,
              pending_channel_count: 0,
              parked_wait_count: 0,
              engine: null,
              channels: [],
            },
          },
        ],
        next_cursor: null,
      });

    test("an agent manager sees it as its own tab, after what waits on an answer", async () => {
      renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": agents("managing_channel_invite_needed"),
          "GET /v1/administered-agents": () => json(200, { items: [] }),
        }),
      );
      await screen.findByRole("table");
      await waitFor(() =>
        expect(
          screen.getAllByRole("tab").map((tab) => tab.textContent),
        ).toEqual(["전체 4", "승인 2", "질문 1", "설정 할 일 1"]),
      );
      expect(rowLinks().at(-1)).toBe(
        `에이전트 ‘${base.name}’의 Slack 앱을 채널에 초대해 주세요`,
      );
    });

    test("?tab=setup lists it and its detail leads to the agent's Slack tab", async () => {
      renderAt(
        "/inbox?tab=setup",
        routes(REQUESTS, {
          "GET /v1/agents": agents("managing_channel_invite_needed"),
          "GET /v1/administered-agents": () => json(200, { items: [] }),
        }),
      );
      const panel = await screen.findByRole("complementary", {
        name: "요청 상세",
      });
      const open = await within(panel).findByRole("link", {
        name: "Slack 탭에서 설정하기",
      });
      expect(open.getAttribute("href")).toBe(`/agents/${base.id}?tab=slack`);
      expect(rowLinks()).toHaveLength(1);
    });

    test("someone who manages no agent has no setup tab", async () => {
      renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": agents("managing_channel_invite_needed"),
          "GET /v1/administered-agents": () => json(200, { items: [] }),
          "GET /v1/auth/me": () => json(200, memberMe()),
        }),
      );
      await screen.findByRole("table");
      expect(screen.queryByRole("tab", { name: /설정 할 일/ })).toBeNull();
    });
  });
});
