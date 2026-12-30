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
import { DOCKER_ON_NOT_YET } from "@werft-ai/react/components";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { inTimeZone } from "@werft-ai/ui/test-support/time-zone";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const NOW = new Date("2026-12-07T09:00:00.000Z");
const ago = (minutes: number, seconds = 30) =>
  new Date(NOW.getTime() - (minutes * 60 + seconds) * 1000).toISOString();
const LATER = "2026-12-07T11:30:00.000Z";

const [FIRST, SECOND, THIRD] = [randomUUID(), randomUUID(), randomUUID()];

const STALE =
  "세션이 그새 다음으로 넘어가 이 요청은 더 이상 유효하지 않습니다.";
const EXPIRED = "이미 답했거나 만료되었거나 닫힌 요청입니다.";

/** A command for `title`, which names its row, in a session of another name. */
function permission(
  sessionId: string,
  title: string,
  minutes: number,
  requestId: string,
): AnswerablePendingRequest {
  return {
    session_id: sessionId,
    session_title: `${title} 세션`,
    agent_name: "배포 지기",
    request: {
      kind: "permission",
      request_id: requestId,
      turn_id: "1",
      attempt_id: "att_1",
      created_at: ago(minutes),
      expires_at: LATER,
      tool: "Bash",
      input: { command: "bun test", description: title },
      summary: {
        verb: { key: "action.tool.runCommand" },
        target: title,
        excerpt: null,
        details: [],
      },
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

const base = agentServer().detail().agent;

/** An agent as the list reads it, its Slack tab asking for `action`. */
function agentItem(action: string | null, own: Partial<typeof base> = {}) {
  return {
    ...base,
    ...own,
    summary: {
      version: {
        version_no: 1,
        role: "reviewer",
        instructions: "Review.",
        mcp_servers: [],
      },
      connection_id: null,
      settings_label: null,
      settings_model: null,
      managers: ["Owner"],
      needs_input_count: 0,
      running_count: 0,
      slack_action: action,
      pending_channel_count: 0,
      parked_wait_count: 0,
      engine: null,
      channels: [],
    },
  };
}

const agentList =
  (...items: readonly ReturnType<typeof agentItem>[]) =>
  () =>
    json(200, { items, next_cursor: null });

const LIST = { name: /^(답할 요청|Requests to answer|回答する依頼)$/ };
const list = () => screen.getByRole("list", LIST);
const findList = () => screen.findByRole("list", LIST);
const rows = () => within(list()).getAllByRole("listitem");
/** How long each row says it waited: the end of its second line. */
const waits = () =>
  rows().map(
    (row) =>
      row.querySelector('[data-slot="row-facts"]')
        ?.lastElementChild as HTMLElement,
  );
const rowLinks = () =>
  within(list())
    .getAllByRole("link")
    .map((link) => link.textContent);

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

describe("inbox screen", () => {
  test("lists the longest wait first and counts each kind in its tab", async () => {
    renderAt("/inbox", routes());
    await findList();
    expect(rowLinks()).toEqual([
      "결제 웹훅 재시도 고치기",
      "12월 릴리스 노트 초안",
      "온보딩 문서 정리",
    ]);
    expect(waits().map((wait) => wait.textContent)).toEqual([
      "1시간 5분",
      "34분",
      "12분",
    ]);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["전체 3", "승인 2", "질문 1"]);
  });

  test("a kind with nothing waiting has no tab, and with no requests the list says so", async () => {
    renderAt("/inbox", routes([REQUESTS[0] as AnswerablePendingRequest]));
    await findList();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "전체 1",
      "승인 1",
    ]);
  });

  test("with no requests both the list and the detail say nothing waits", async () => {
    renderAt("/inbox", routes([]));
    const panel = await screen.findByRole("complementary", {
      name: "상세",
    });
    expect(await within(panel).findByText("받은 것이 없습니다.")).toBeTruthy();
    const [list, detail, ...rest] = screen
      .getAllByText("받은 것이 없습니다.")
      .map((words) => words.className.split(" "));
    expect(rest).toEqual([]);
    const look = ["py-8", "text-description", "text-muted-foreground"];
    expect(list).toEqual(expect.arrayContaining(look));
    expect(detail).toEqual(expect.arrayContaining(look));
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "전체 0",
    ]);
  });

  test("while the requests cannot be read the detail claims nothing", async () => {
    renderAt("/inbox", {
      ...routes([]),
      "GET /v1/pending-requests": () =>
        apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    await screen.findByRole("alert");
    expect(
      screen.getByRole("complementary", { name: "상세" }).textContent,
    ).toBe("");
  });

  test("a wait over an hour is in the attention colour and a shorter one is not", async () => {
    renderAt("/inbox", routes());
    await findList();
    expect(waits().map((wait) => wait.className.includes("attention"))).toEqual(
      [true, false, false],
    );
  });

  test("picking a row shows its request in the detail and leaves the address", async () => {
    const user = await setupUser();
    const { history } = renderAt("/inbox", routes());
    await findList();
    await user.click(
      screen.getByRole("link", { name: "12월 릴리스 노트 초안" }),
    );
    const panel = await screen.findByRole("complementary", {
      name: "상세",
    });
    expect(
      within(panel).getByRole("heading", { name: "12월 릴리스 노트 초안" }),
    ).toBeTruthy();
    expect(history.location.pathname).toBe("/inbox");
  });

  test("the input stands open with nothing folded: the whole command, then its other values by name", async () => {
    const old = permission(FIRST, "결제 웹훅 재시도 고치기", 65, "req_a");
    const command = "gh pr merge 214 --squash\ngit push origin main";
    renderAt(
      "/inbox",
      routes([
        {
          ...old,
          request: {
            ...old.request,
            input: { command, timeout_ms: 30000 },
          } as typeof old.request,
        },
      ]),
    );
    const panel = await detail();
    expect(panel.querySelector("details")).toBeNull();
    expect(panel.querySelector('[data-slot="command-text"]')?.textContent).toBe(
      command,
    );
    expect(
      within(panel).getByText("timeout_ms").closest("dl")?.textContent,
    ).toContain("timeout_ms30000");
  });

  test("a command's row is denied or allowed where it stands", async () => {
    renderAt("/inbox", routes());
    await findList();
    const [command] = rows();
    expect(
      within(command as HTMLElement)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["거절", "허용"]);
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
    await findList();
    const panel = await screen.findByRole("complementary", {
      name: "상세",
    });
    await user.click(within(panel).getByRole("button", { name: "허용" }));
    await waitFor(() =>
      expect(
        screen.queryAllByRole("link", { name: "결제 웹훅 재시도 고치기" })
          .length,
      ).toBe(0),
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
    // One notice, seen and politely announced: no second hidden copy.
    const notice = await screen.findByText("답했습니다.");
    expect(screen.getAllByText("답했습니다.")).toHaveLength(1);
    expect(notice.closest("[aria-live=polite]")).toBeTruthy();
    expect(notice.closest("[aria-hidden=true], .sr-only")).toBeNull();
  });

  test("a refused answer leaves the row and says why in the detail", async () => {
    const user = await setupUser();
    renderAt("/inbox", {
      ...routes(),
      [`POST /v1/sessions/${FIRST}/answers`]: () =>
        apiError(409, "REQUEST_STALE", "stale"),
    });
    await findList();
    const panel = await screen.findByRole("complementary", {
      name: "상세",
    });
    await user.click(within(panel).getByRole("button", { name: "허용" }));
    expect(await screen.findByText(STALE)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "결제 웹훅 재시도 고치기" }),
    ).toBeTruthy();
  });

  test("the context is left out when the session cannot be read", async () => {
    renderAt("/inbox", routes());
    await findList();
    await screen.findByRole("complementary", { name: "상세" });
    await waitFor(() =>
      expect(
        screen.queryAllByRole("heading", { name: "대화 맥락" }).length,
      ).toBe(0),
    );
  });

  /** The first request's session with an instruction and a reply before it. */
  async function withContext() {
    const turn = {
      turn_id: "1",
      session_id: FIRST,
      status: "completed",
      message: "웹훅 재시도를 고쳐 줘",
      channel: null,
      created_by: { user_id: randomUUID(), display_name: "정서윤" },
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
    await waitFor(() =>
      expect(within(context).getAllByRole("listitem")).toHaveLength(2),
    );
    return context;
  }

  test("the context shows the two lines before the request and a link to the session", async () => {
    const context = await withContext();
    // Each line says what, then who said it and when (the console's zone).
    expect(
      within(context)
        .getAllByRole("listitem")
        .map((line) => line.textContent),
    ).toEqual([
      "웹훅 재시도를 고쳐 줘정서윤 · 오늘 16:49",
      "재시도 횟수를 먼저 확인하겠습니다.배포 지기 · 오늘 16:53",
    ]);
    expect(
      within(context)
        .getByRole("link", { name: "세션에서 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/${FIRST}`);
  });

  // happy-dom reads no CSS: the design's measured values are held by the
  // classes that make them.
  describe("the design's values, held by the classes that make them", () => {
    const tokens = (element: Element | null | undefined) =>
      (element?.getAttribute("class") ?? "").split(/\s+/);
    const expectTokens = (
      element: Element | null | undefined,
      expected: readonly string[],
    ) => {
      const have = tokens(element);
      for (const token of expected) expect(have).toContain(token);
    };

    test("the context: rule, heading, lines, icons and the session link", async () => {
      const context = await withContext();
      expectTokens(context, ["mt-1", "border-t", "pt-3"]);
      expectTokens(within(context).getByRole("heading"), [
        "my-1",
        "font-medium",
        "text-control",
        "leading-5",
        "in-data-[slot=sheet]:mt-4",
      ]);
      for (const line of within(context).getAllByRole("listitem")) {
        expectTokens(line, [
          "grid",
          "grid-cols-[auto_minmax(0,1fr)]",
          "gap-x-2",
          "py-1.5",
        ]);
        const [mark, said, meta] = [...line.children];
        expectTokens(mark, ["flex", "w-4"]);
        const bubble = mark?.querySelector("svg");
        expect(bubble).toBeTruthy();
        expectTokens(bubble, ["mt-0.75", "size-3.5", "text-muted-foreground"]);
        expect(bubble?.getAttribute("stroke-width")).toBe("1.5");
        expectTokens(said, [
          "line-clamp-2",
          "text-control",
          "leading-5",
          "min-w-0",
        ]);
        expectTokens(meta, [
          "col-start-2",
          "text-caption",
          "text-subtle-foreground",
          "leading-4",
        ]);
      }
      const link = within(context).getByRole("link", { name: "세션에서 보기" });
      expectTokens(link.parentElement, ["mt-2", "flex"]);
      expectTokens(link, [
        "inline-flex",
        "items-center",
        "gap-0.5",
        "text-control",
        "text-link",
        "leading-5",
        "hover:underline",
      ]);
      expect(tokens(link)).not.toContain("underline");
      const chevron = link.querySelector("svg");
      expect(chevron).toBeTruthy();
      expectTokens(chevron, ["size-3.5"]);
      expect(chevron?.getAttribute("stroke-width")).toBe("1.5");
    });

    test("the tab row, the tabs, a row's title and a late wait", async () => {
      renderAt("/inbox", routes());
      await findList();
      const tabs = screen.getByRole("tablist");
      expectTokens(tabs, [
        "w-auto",
        "justify-start",
        "gap-4.5",
        "border-b",
        "max-md:-mx-4",
        "max-md:px-4",
        "md:w-full",
      ]);
      expect(tabs.parentElement?.className).not.toContain("max-md:-mt-2");
      for (const tab of screen.getAllByRole("tab"))
        expectTokens(tab, [
          "group-data-[variant=line]/tabs-list:h-9.25",
          "group-data-[variant=line]/tabs-list:px-0.5",
          "group-data-[variant=line]/tabs-list:pb-2",
          "group-data-[variant=line]/tabs-list:leading-5",
          "group-data-[orientation=horizontal]/tabs:after:inset-x-0",
        ]);
      expectTokens(screen.getByRole("link", { name: "온보딩 문서 정리" }), [
        "line-clamp-2",
        "font-medium",
        "text-foreground",
        "hover:underline",
        "focus-visible:underline",
      ]);
      const late = document.querySelector("[data-late]");
      expect(late?.textContent).toBe("1시간 5분");
      expectTokens(late, ["text-(color:--werft-tone-attention-fg)"]);
    });

    test("the detail: title, the line under it and the answer buttons", async () => {
      renderAt("/inbox", routes());
      const panel = await detail();
      expectTokens(within(panel).getByRole("heading", { level: 2 }), [
        "m-0",
        "font-semibold",
        "text-part",
      ]);
      const agent = within(panel).getByText("배포 지기", { selector: "span" });
      expectTokens(agent, ["inline-flex", "items-center", "gap-1.5"]);
      expectTokens(agent.parentElement, [
        "gap-x-1.5",
        "text-caption",
        "text-subtle-foreground",
      ]);
      const late = within(panel).getByText("1시간 5분 기다림");
      expect(late.className).toBe("text-(color:--werft-tone-attention-fg)");
      expectTokens(allow(panel), ["h-9", "px-3", "bg-primary"]);
      expectTokens(within(panel).getByRole("button", { name: "거절" }), [
        "h-9",
        "px-3",
        "border",
      ]);
    });
  });

  test("?tab=question lists the questions only", async () => {
    renderAt("/inbox?tab=question", routes());
    await findList();
    expect(rowLinks()).toEqual(["12월 릴리스 노트 초안"]);
  });

  describe("setup an agent waits on", () => {
    const agents = (action: string | null) => agentList(agentItem(action));

    test("an agent manager sees it as its own tab, after what waits on an answer", async () => {
      renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": agents("managing_channel_invite_needed"),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
        }),
      );
      await findList();
      await waitFor(() =>
        expect(
          screen.getAllByRole("tab").map((tab) => tab.textContent),
        ).toEqual(["전체 4", "승인 2", "질문 1", "설정 할 일 1"]),
      );
      expect(rowLinks().at(-1)).toBe(
        `에이전트 ‘${base.name}’의 Slack 앱을 채널에 초대해 주세요`,
      );
    });

    test("?tab=setup lists it and its detail leads to the agent's Slack page", async () => {
      renderAt(
        "/inbox?tab=setup",
        routes(REQUESTS, {
          "GET /v1/agents": agents("managing_channel_invite_needed"),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
        }),
      );
      const panel = await screen.findByRole("complementary", {
        name: "상세",
      });
      const open = await within(panel).findByRole("link", {
        name: "Slack 화면에서 설정하기",
      });
      expect(open.getAttribute("href")).toBe(`/agents/${base.id}?tab=slack`);
      expect(rowLinks()).toHaveLength(1);
    });

    test("a repository that turned docker on is a setup line leading to the agent's settings", async () => {
      renderAt(
        "/inbox?tab=setup",
        routes(REQUESTS, {
          "GET /v1/agents": agents(null),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
          "GET /v1/repository-docker-notices": () =>
            json(200, {
              items: [
                {
                  agent_id: base.id,
                  agent_name: base.name,
                  repository_id: "acme/billing",
                  notified_at: "2026-12-01T00:00:00.000Z",
                },
              ],
            }),
        }),
      );
      const panel = await screen.findByRole("complementary", {
        name: "상세",
      });
      const open = await within(panel).findByRole("link", {
        name: "설정 열기",
      });
      expect(open.getAttribute("href")).toBe(`/agents/${base.id}?tab=runtime`);
      expect(rowLinks()).toEqual([
        `에이전트 ‘${base.name}’의 저장소가 Docker를 요청했습니다: acme/billing`,
      ]);
      expect(panel.textContent).toContain(
        "그 세션의 도구는 세션 자격을 읽을 수 있습니다.",
      );
      // Told before what to do about it.
      expect(panel.textContent).toContain(
        `Docker를 요청했습니다. ${DOCKER_ON_NOT_YET.ko} 막으려면`,
      );
    });

    test("someone who manages no agent has no setup tab", async () => {
      renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": agents("managing_channel_invite_needed"),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
          "GET /v1/auth/me": () => json(200, memberMe()),
        }),
      );
      await findList();
      expect(screen.queryAllByRole("tab", { name: /설정 할 일/ }).length).toBe(
        0,
      );
    });

    const asMember = (...managed: readonly ReturnType<typeof agentItem>[]) => ({
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () =>
        assignedAgents(
          managed.map((agent) => ({
            ...base,
            id: agent.id,
            name: agent.name,
          })),
        ),
    });

    test("an agent's manager sees the setup of the agents they manage and no one else's", async () => {
      const mine = agentItem("managing_channel_invite_needed", {
        id: randomUUID(),
        name: "내 에이전트",
      });
      const theirs = agentItem("install", {
        id: randomUUID(),
        name: "남의 에이전트",
      });
      renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": agentList(mine, theirs),
          ...asMember(mine),
        }),
      );
      await findList();
      await waitFor(() =>
        expect(
          screen.getAllByRole("tab").map((tab) => tab.textContent),
        ).toEqual(["전체 4", "승인 2", "질문 1", "설정 할 일 1"]),
      );
      expect(rowLinks().at(-1)).toBe(
        "에이전트 ‘내 에이전트’의 Slack 앱을 채널에 초대해 주세요",
      );
      expect(rowLinks().join("|")).not.toContain("남의 에이전트");
    });

    test("the inbox's badge counts the same lines the list shows, setup too", async () => {
      const mine = agentItem("managing_channel_invite_needed", {
        id: randomUUID(),
        name: "내 에이전트",
      });
      const theirs = agentItem("install", {
        id: randomUUID(),
        name: "남의 에이전트",
      });
      const badge = () =>
        screen.findByRole("link", { name: "수신함 할 일 4개" });
      renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": agentList(mine, theirs),
          ...asMember(mine),
        }),
      );
      await badge();
      expect(rowLinks()).toHaveLength(4);
      cleanup();
      renderAt(
        "/inbox",
        routes(REQUESTS.slice(1), {
          "GET /v1/agents": agentList(mine, theirs),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
        }),
      );
      await badge();
      expect(rowLinks()).toHaveLength(4);
    });

    test("with the requests unread, neither the badge nor the list shows the setup", async () => {
      renderAt(
        "/inbox",
        routes([], {
          "GET /v1/pending-requests": () =>
            apiError(403, "FORBIDDEN", "Forbidden"),
          "GET /v1/agents": agentList(
            agentItem("install", { id: randomUUID(), name: "하나" }),
            agentItem("install", { id: randomUUID(), name: "둘" }),
          ),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
        }),
      );
      const inbox = await screen.findByRole("link", { name: "수신함" });
      await waitFor(() =>
        expect(screen.queryByText(/에이전트 ‘하나’/)).toBeNull(),
      );
      expect(screen.queryAllByRole("row")).toHaveLength(0);
      expect(inbox.querySelector("[data-slot=item-count]")).toBeNull();
    });

    test("someone who manages no agent does not read the setup list", async () => {
      const { api } = renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": agents("install"),
          ...asMember(),
        }),
      );
      await findList();
      await waitFor(() =>
        expect(
          api.calls.some((call) => call.path === "/v1/assigned-agents"),
        ).toBe(true),
      );
      // The sidebar reads the same list for everyone; a second read would be the setup's own.
      expect(
        api.calls.filter(
          (call) =>
            call.path === "/v1/agents" && call.search.includes("limit=100"),
        ),
      ).toHaveLength(1);
    });

    test("an address naming a kind nobody waits on opens the all tab", async () => {
      renderAt(
        "/inbox?tab=setup",
        routes(REQUESTS, {
          "GET /v1/agents": agents("install"),
          ...asMember(),
        }),
      );
      await findList();
      expect(screen.getByRole("tab", { selected: true }).textContent).toBe(
        "전체 3",
      );
      expect(rowLinks()).toHaveLength(3);
    });

    test("a setup read that fails on the next reading takes its rows down", async () => {
      let failing = false;
      let failed = 0;
      const { services } = renderAt(
        "/inbox",
        routes(REQUESTS, {
          "GET /v1/agents": () => {
            if (!failing) return agents("managing_channel_invite_needed")();
            failed += 1;
            return apiError(503, "BACKEND_UNAVAILABLE", "down");
          },
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
        }),
      );
      await waitFor(() =>
        expect(screen.getByRole("tab", { name: /설정 할 일/ })).toBeTruthy(),
      );
      failing = true;
      void services.queryClient.invalidateQueries();
      await waitFor(() => expect(failed).toBeGreaterThan(0));
      await waitFor(() =>
        expect(
          screen
            .queryAllByRole("tab")
            .some((tab) => (tab.textContent ?? "").includes("설정 할 일")),
        ).toBe(false),
      );
    });

    test("an agent with no managing channel names its team page and leads there, not to its Slack tab", async () => {
      const team = randomUUID();
      renderAt(
        "/inbox?tab=setup",
        routes(REQUESTS, {
          "GET /v1/agents": agentList(
            agentItem("managing_channel_unset", { managing_team_id: team }),
          ),
          "GET /v1/assigned-agents": () => json(200, { items: [] }),
        }),
      );
      const panel = await screen.findByRole("complementary", {
        name: "상세",
      });
      const open = await within(panel).findByRole("link", {
        name: "담당 팀 화면에서 설정하기",
      });
      expect(open.getAttribute("href")).toBe(`/members/teams/${team}`);
      expect(within(list()).getByRole("link").getAttribute("href")).toBe(
        `/members/teams/${team}`,
      );
    });
  });
});

/** `count` permissions, each its own session, the first the longest waiting. */
function lineup(count: number): AnswerablePendingRequest[] {
  return Array.from({ length: count }, (_, index) =>
    permission(
      randomUUID(),
      `요청 ${index + 1}`,
      50 - index * 10,
      `req_${index + 1}`,
    ),
  );
}

/** Past the half second in which what just came up takes no press. */
const cameUp = () => Bun.sleep(520);

/**
 * A fake API that holds `items`: an answer (after `gate`, if given) takes its
 * request off the list the next read gives.
 */
function holding(
  items: readonly AnswerablePendingRequest[],
  gate: Promise<unknown> = Promise.resolve(),
) {
  const gone = new Set<string>();
  const handlers: Record<
    string,
    (request: Request) => Response | Promise<Response>
  > = {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/pending-requests": () =>
      json(200, {
        items: items.filter((item) => !gone.has(item.session_id)),
        more: false,
      }),
  };
  for (const item of items) {
    Object.assign(handlers, noContext(item.session_id));
    handlers[`POST /v1/sessions/${item.session_id}/answers`] = async () => {
      await gate;
      // As the API: a request already answered is stale.
      if (gone.has(item.session_id))
        return apiError(409, "REQUEST_STALE", "stale");
      gone.add(item.session_id);
      return json(202, {
        receipt_id: RECEIPT_ID,
        receipt_status: "accepted",
      });
    };
  }
  return { routes: handlers, gone };
}

/** Who holds the keyboard, as words: an element dumped on a failure fills the log, and the page's own text is as long. */
const focused = () =>
  document.activeElement === document.body
    ? "body"
    : document.activeElement?.textContent || document.activeElement?.tagName;

/** The detail panel, once the list it follows has been drawn. */
async function detail(): Promise<HTMLElement> {
  await findList();
  return await screen.findByRole("complementary", { name: "상세" });
}

const allow = (panel: HTMLElement) =>
  within(panel).getByRole("button", { name: "허용" });

describe("the wait", () => {
  test("an hour on the dot is not late and a time still ahead reads as under a minute", async () => {
    const [onTheHour, ahead] = lineup(2) as [
      AnswerablePendingRequest,
      AnswerablePendingRequest,
    ];
    renderAt(
      "/inbox",
      routes(
        [
          {
            ...onTheHour,
            request: { ...onTheHour.request, created_at: ago(60, 0) },
          },
          { ...ahead, request: { ...ahead.request, created_at: ago(-5, 0) } },
        ],
        {
          ...noContext(onTheHour.session_id),
          ...noContext(ahead.session_id),
        },
      ),
    );
    await findList();
    expect(waits().map((wait) => wait.textContent)).toEqual([
      "1시간",
      "1분 미만",
    ]);
    expect(waits()[0]?.className).not.toContain("attention");
  });

  test("the deadline reads in the reader's zone", async () => {
    // LATER is 20:30 in Seoul and 06:30 in New York, both on the 7th.
    renderAt("/inbox", routes());
    expect(
      within(await detail()).getByText("오늘 20:30까지 답할 수 있습니다"),
    ).toBeTruthy();
    cleanup();
    await inTimeZone("America/New_York", async () => {
      renderAt("/inbox", routes());
      expect(
        within(await detail()).getByText("오늘 06:30까지 답할 수 있습니다"),
      ).toBeTruthy();
      cleanup();
    });
  });

  // 10:00 on the 8th in Seoul.
  const TOMORROW = "2026-12-08T01:00:00.000Z";
  const until = (expires_at: string, title = "결제 웹훅 재시도 고치기") => {
    const item = permission(FIRST, title, 65, "req_a");
    return { ...item, request: { ...item.request, expires_at } };
  };

  test("a deadline on another day than today carries its date", async () => {
    const user = await setupUser();
    renderAt(
      "/inbox",
      routes([
        until(TOMORROW, "내일까지"),
        // 23:59 on the 7th in Seoul.
        {
          ...until("2026-12-07T14:59:00.000Z", "오늘까지"),
          session_id: SECOND,
        },
      ]),
    );
    expect(
      within(await detail()).getByText("12월 8일 10:00까지 답할 수 있습니다"),
    ).toBeTruthy();
    await user.click(screen.getByRole("link", { name: /오늘까지/ }));
    expect(
      within(await detail()).getByText("오늘 23:59까지 답할 수 있습니다"),
    ).toBeTruthy();
  });

  for (const [locale, today, tomorrow] of [
    [
      "en",
      "today 20:30 is the deadline to answer",
      "Dec 8, 10:00 is the deadline to answer",
    ],
    ["ja", "今日 20:30まで回答できます", "12月8日 10:00まで回答できます"],
  ] as const) {
    test(`the deadline reads in ${locale}'s own form`, async () => {
      renderAt("/inbox", routes([until(LATER)]), locale);
      expect(await screen.findByText(today)).toBeTruthy();
      cleanup();
      renderAt("/inbox", routes([until(TOMORROW)]), locale);
      expect(await screen.findByText(tomorrow)).toBeTruthy();
    });
  }

  test("a list cut at the server's page says so", async () => {
    renderAt("/inbox", {
      ...routes(),
      "GET /v1/pending-requests": () =>
        json(200, { items: REQUESTS, more: true }),
    });
    expect(
      await screen.findByText(
        "오래 기다린 3건만 보입니다. 답하면 나머지가 나옵니다.",
      ),
    ).toBeTruthy();
  });
});

/** A question that keeps its form: two options, any number of them picked. */
function multiChoice(): AnswerablePendingRequest {
  const only = question(randomUUID(), "고를 것 정하기", 5);
  const first = only.request.kind === "question" ? only.request : null;
  return {
    ...only,
    request: {
      ...(first as NonNullable<typeof first>),
      questions: [
        {
          question_id: "q1",
          prompt: "무엇을 넣을까요?",
          options: [
            { option_id: "a", label: "표" },
            { option_id: "b", label: "그림" },
          ],
          multi_select: true,
          allow_free_text: false,
        },
      ],
    },
  };
}

describe("answering", () => {
  test("while a denial is on its way the spinner is on the deny button only", async () => {
    const user = await setupUser();
    const [only] = lineup(1) as [AnswerablePendingRequest];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt("/inbox", holding([only], gate).routes);
    const panel = await detail();
    await user.click(within(panel).getByRole("button", { name: "거절" }));
    await waitFor(() =>
      expect(
        within(panel)
          .getByRole("button", { name: "거절" })
          .querySelector("[data-slot=busy]"),
      ).toBeTruthy(),
    );
    expect(allow(panel).querySelector("[data-slot=busy]")).toBeNull();
    release();
    await screen.findByText("답했습니다.");
  });

  test("while an allow is on its way the spinner is on the allow button only", async () => {
    const user = await setupUser();
    const [only] = lineup(1) as [AnswerablePendingRequest];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt("/inbox", holding([only], gate).routes);
    const panel = await detail();
    await user.click(allow(panel));
    await waitFor(() =>
      expect(allow(panel).querySelector("[data-slot=busy]")).toBeTruthy(),
    );
    expect(
      within(panel)
        .getByRole("button", { name: "거절" })
        .querySelector("[data-slot=busy]"),
    ).toBeNull();
    release();
    await screen.findByText("답했습니다.");
  });

  test("a denial goes at one press, with nowhere to write why", async () => {
    const user = await setupUser();
    const [only] = lineup(1) as [AnswerablePendingRequest];
    const { api } = renderAt("/inbox", holding([only]).routes);
    const panel = await detail();
    expect(within(panel).queryByRole("textbox")).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "거절" }));
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
        1,
      ),
    );
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      request_id: "req_1",
      kind: "permission",
      action: "deny",
    });
  });

  // A refresh can take the request out of the reader's hands while a form is
  // open; its send button turns disabled, a script can still submit it.
  describe("a form left open when the request stops being the reader's sends nothing", () => {
    async function sendsNothing(
      item: AnswerablePendingRequest,
      open: (
        panel: HTMLElement,
        user: Awaited<ReturnType<typeof setupUser>>,
      ) => Promise<void>,
    ) {
      const user = await setupUser();
      let yours = true;
      const { api, services } = renderAt("/inbox", {
        ...holding([item]).routes,
        "GET /v1/pending-requests": () =>
          json(200, {
            items: [
              yours
                ? item
                : { ...item, request: { ...item.request, answerable: false } },
            ],
            more: false,
          }),
      });
      const panel = await detail();
      await open(panel, user);
      yours = false;
      void services.queryClient.invalidateQueries();
      await within(panel).findByText(/만 답할 수 있습니다/);
      (panel.querySelector("form") as HTMLFormElement).requestSubmit();
      await Bun.sleep(50);
      expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
    }

    test("a typed answer", async () => {
      await sendsNothing(
        question(randomUUID(), "말투", 5),
        async (panel, user) => {
          await user.click(
            within(panel).getByRole("button", { name: "직접 답하기" }),
          );
          await user.type(within(panel).getByRole("textbox"), "짧게");
        },
      );
    });

    test("a question's form", async () => {
      await sendsNothing(multiChoice(), async (panel, user) => {
        await user.click(within(panel).getByRole("checkbox", { name: "표" }));
      });
    });
  });

  test("a choice on a question goes with the option picked", async () => {
    const user = await setupUser();
    const asked = question(randomUUID(), "말투 정하기", 5);
    const { api } = renderAt("/inbox", holding([asked]).routes);
    const panel = await detail();
    await user.click(within(panel).getByRole("button", { name: "따뜻하게" }));
    await waitFor(() =>
      expect(api.calls.find((call) => call.method === "POST")).toBeTruthy(),
    );
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      request_id: "req_q",
      kind: "question",
      answers: [{ question_id: "q1", selected_option_ids: ["warm"] }],
    });
  });

  test("a multiple choice waits for its send and goes with every option picked", async () => {
    const user = await setupUser();
    const { api } = renderAt("/inbox", holding([multiChoice()]).routes);
    const panel = await detail();
    await user.click(within(panel).getByRole("checkbox", { name: "표" }));
    await user.click(within(panel).getByRole("checkbox", { name: "그림" }));
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
    await user.click(within(panel).getByRole("button", { name: "답 보내기" }));
    await waitFor(() =>
      expect(api.calls.find((call) => call.method === "POST")).toBeTruthy(),
    );
    expect(api.calls.find((call) => call.method === "POST")?.body).toEqual({
      request_id: "req_q",
      kind: "question",
      answers: [{ question_id: "q1", selected_option_ids: ["a", "b"] }],
    });
  });

  test("a refused answer can be sent again", async () => {
    const user = await setupUser();
    const { api } = renderAt("/inbox", {
      ...routes(),
      [`POST /v1/sessions/${FIRST}/answers`]: () =>
        apiError(409, "REQUEST_STALE", "stale"),
    });
    const panel = await detail();
    await user.click(allow(panel));
    expect(await screen.findByText(STALE)).toBeTruthy();
    await user.click(allow(panel));
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
        2,
      ),
    );
  });

  // Sent twice in one tick (a script, a double form submit) and once more
  // after the answer shows as on its way: one answer goes, the second would
  // be refused as stale and hide that the first was taken.
  describe("sent again before the answer lands, only one answer goes", () => {
    async function sendsOnce(
      item: AnswerablePendingRequest,
      open: (
        panel: HTMLElement,
        user: Awaited<ReturnType<typeof setupUser>>,
      ) => Promise<() => void>,
    ) {
      const user = await setupUser();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { api } = renderAt("/inbox", holding([item], gate).routes);
      const panel = await detail();
      const fire = await open(panel, user);
      fire();
      fire();
      await waitFor(() =>
        expect(
          panel.querySelector("[data-slot=inbox-request][aria-busy=true]"),
        ).toBeTruthy(),
      );
      fire();
      release();
      expect(await screen.findByText("답했습니다.")).toBeTruthy();
      expect(screen.queryAllByText(STALE)).toHaveLength(0);
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
        1,
      );
    }
    const submitter = (panel: HTMLElement) => () =>
      (panel.querySelector("form") as HTMLFormElement).requestSubmit();

    test("allow", async () => {
      await sendsOnce(
        lineup(1)[0] as AnswerablePendingRequest,
        async (panel) => {
          const press = allow(panel);
          return () => press.click();
        },
      );
    });

    test("an option", async () => {
      await sendsOnce(question(randomUUID(), "말투", 5), async (panel) => {
        const press = within(panel).getByRole("button", { name: "따뜻하게" });
        return () => press.click();
      });
    });

    test("a typed answer", async () => {
      await sendsOnce(
        question(randomUUID(), "말투", 5),
        async (panel, user) => {
          await user.click(
            within(panel).getByRole("button", { name: "직접 답하기" }),
          );
          await user.type(within(panel).getByRole("textbox"), "짧게");
          return submitter(panel);
        },
      );
    });

    test("a question's form", async () => {
      await sendsOnce(multiChoice(), async (panel, user) => {
        await user.click(within(panel).getByRole("checkbox", { name: "표" }));
        return submitter(panel);
      });
    });

    test("a denial", async () => {
      await sendsOnce(
        lineup(1)[0] as AnswerablePendingRequest,
        async (panel) => {
          const press = within(panel).getByRole("button", { name: "거절" });
          return () => press.click();
        },
      );
    });
  });

  // The in-flight mark is let go as the answer settles, before the screen is
  // drawn again: a send in that gap meets only what the last drawing holds.
  describe("sent again as the answer settles, before the screen is drawn again, nothing more goes", () => {
    async function inTheGap(
      outcome: "success" | "error",
      item: AnswerablePendingRequest,
      open: (
        panel: HTMLElement,
        user: Awaited<ReturnType<typeof setupUser>>,
      ) => Promise<() => void>,
    ) {
      const user = await setupUser();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { routes: held } = holding([item], gate);
      const { api, services } = renderAt("/inbox", {
        ...held,
        ...(outcome === "error"
          ? {
              [`POST /v1/sessions/${item.session_id}/answers`]: async () => {
                await gate;
                return apiError(500, "INTERNAL", "boom");
              },
            }
          : {}),
      });
      const panel = await detail();
      const fire = await open(panel, user);
      let fired = 0;
      // A mutation-cache listener runs after the mutate callbacks and before
      // React draws the settled state.
      const stop = services.queryClient
        .getMutationCache()
        .subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === outcome &&
            fired === 0
          ) {
            fired += 1;
            fire();
          }
        });
      fire();
      await waitFor(() =>
        expect(
          panel.querySelector("[data-slot=inbox-request][aria-busy=true]"),
        ).toBeTruthy(),
      );
      release();
      await waitFor(() => expect(fired).toBe(1));
      await Bun.sleep(50);
      stop();
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
        1,
      );
    }
    const submitter = (panel: HTMLElement) => () =>
      (panel.querySelector("form") as HTMLFormElement).requestSubmit();

    for (const outcome of ["success", "error"] as const) {
      describe(`on ${outcome}`, () => {
        test("allow", async () => {
          await inTheGap(
            outcome,
            lineup(1)[0] as AnswerablePendingRequest,
            async (panel) => {
              const press = allow(panel);
              return () => press.click();
            },
          );
        });

        test("an option", async () => {
          await inTheGap(
            outcome,
            question(randomUUID(), "말투", 5),
            async (panel) => {
              const press = within(panel).getByRole("button", {
                name: "따뜻하게",
              });
              return () => press.click();
            },
          );
        });

        test("a typed answer", async () => {
          await inTheGap(
            outcome,
            question(randomUUID(), "말투", 5),
            async (panel, user) => {
              await user.click(
                within(panel).getByRole("button", { name: "직접 답하기" }),
              );
              await user.type(within(panel).getByRole("textbox"), "짧게");
              return submitter(panel);
            },
          );
        });

        test("a question's form", async () => {
          await inTheGap(outcome, multiChoice(), async (panel, user) => {
            await user.click(
              within(panel).getByRole("checkbox", { name: "표" }),
            );
            return submitter(panel);
          });
        });

        test("a denial", async () => {
          await inTheGap(
            outcome,
            lineup(1)[0] as AnswerablePendingRequest,
            async (panel) => {
              const press = within(panel).getByRole("button", { name: "거절" });
              return () => press.click();
            },
          );
        });
      });
    }
  });

  // The live list read can land while an answer is on its way and put the
  // request back. As the list's only row the pick has nowhere else to go once
  // the answer is taken, so the same request stays drawn until the next read:
  // sending again there goes out, and the refusal says why.
  describe("the only request, put back by a list read while its answer was on its way, sends again once that answer is taken", () => {
    async function sendsAgain(
      item: AnswerablePendingRequest,
      open: (
        panel: HTMLElement,
        user: Awaited<ReturnType<typeof setupUser>>,
      ) => Promise<() => Promise<void>>,
      readAfter: "waits" | "fails" = "waits",
    ) {
      const user = await setupUser();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let read!: () => void;
      const late = new Promise<void>((resolve) => {
        read = resolve;
      });
      let recorded = false;
      let answers = 0;
      const { api, services } = renderAt("/inbox", {
        "GET /v1/auth/me": () => json(200, me()),
        ...noContext(item.session_id),
        // Until the answer is recorded the server still lists the request.
        "GET /v1/pending-requests": async () => {
          if (!recorded) return json(200, { items: [item], more: false });
          if (readAfter === "fails") return apiError(500, "INTERNAL", "boom");
          await late;
          return json(200, { items: [], more: false });
        },
        [`POST /v1/sessions/${item.session_id}/answers`]: async () => {
          answers += 1;
          if (answers > 1) return apiError(409, "REQUEST_EXPIRED", "expired");
          await gate;
          recorded = true;
          return json(202, {
            receipt_id: RECEIPT_ID,
            receipt_status: "accepted",
          });
        },
      });
      const panel = await detail();
      const drawn = panel.querySelector("[data-slot=inbox-request]");
      const send = await open(panel, user);
      // The answer counts at once; its row stays, and is listed once.
      const all = () => screen.getByRole("tab", { name: /^전체/ }).textContent;
      const rows = () =>
        within(screen.getByRole("list", LIST)).getAllByRole("listitem");
      try {
        await send();
        await waitFor(() => expect(all()).toBe("전체 0"));
        expect(rows()).toHaveLength(1);
        await services.queryClient.refetchQueries({ type: "active" });
        await waitFor(() => expect(all()).toBe("전체 1"));
        expect(rows()).toHaveLength(1);
        release();
        expect(await screen.findByText("답했습니다.")).toBeTruthy();
        await waitFor(() =>
          expect(
            panel.querySelector("[data-slot=inbox-request][aria-busy=true]"),
          ).toBeNull(),
        );
        // Compared as a boolean: a failing toBe would print both DOM trees.
        expect(panel.querySelector("[data-slot=inbox-request]") === drawn).toBe(
          true,
        );
        await send();
        expect(await screen.findByText(EXPIRED)).toBeTruthy();
        expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
          2,
        );
      } finally {
        release();
        read();
      }
    }
    const allowing = async (
      panel: HTMLElement,
      user: Awaited<ReturnType<typeof setupUser>>,
    ) => {
      return () => user.click(allow(panel));
    };

    test("allow", async () => {
      await sendsAgain(lineup(1)[0] as AnswerablePendingRequest, allowing);
    });

    test("allow, when the list read after the answer fails", async () => {
      await sendsAgain(
        lineup(1)[0] as AnswerablePendingRequest,
        allowing,
        "fails",
      );
    });

    test("a question's form", async () => {
      await sendsAgain(multiChoice(), async (panel, user) => {
        await user.click(within(panel).getByRole("checkbox", { name: "표" }));
        return () =>
          user.click(within(panel).getByRole("button", { name: "답 보내기" }));
      });
    });

    test("a denial", async () => {
      await sendsAgain(
        lineup(1)[0] as AnswerablePendingRequest,
        async (panel, user) => {
          return () =>
            user.click(within(panel).getByRole("button", { name: "거절" }));
        },
      );
    });
  });

  test("an answer on its way holds only its own request: another picked meanwhile sends at once", async () => {
    const user = await setupUser();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { api } = renderAt("/inbox", holding(lineup(2), gate).routes);
    const panel = await detail();
    await user.click(allow(panel));
    await waitFor(() =>
      expect(
        panel.querySelector("[data-slot=inbox-request][aria-busy=true]"),
      ).toBeTruthy(),
    );
    await user.click(screen.getByRole("link", { name: "요청 2" }));
    await waitFor(() =>
      expect(
        within(panel).getByRole("heading", { name: "요청 2" }),
      ).toBeTruthy(),
    );
    await user.click(allow(panel));
    try {
      await waitFor(() =>
        expect(
          api.calls
            .filter((call) => call.method === "POST")
            .map((call) => (call.body as { request_id: string }).request_id),
        ).toEqual(["req_1", "req_2"]),
      );
    } finally {
      release();
    }
  });

  test("the row and the detail stay on the request being answered until the answer lands", async () => {
    const user = await setupUser();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt("/inbox", holding(lineup(2), gate).routes);
    const panel = await detail();
    await user.click(allow(panel));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /^전체/ }).textContent).toBe(
        "전체 1",
      ),
    );
    expect(screen.queryAllByRole("link", { name: "요청 1" }).length).toBe(1);
    expect(within(panel).getByRole("heading", { name: "요청 1" })).toBeTruthy();
    release();
    await waitFor(() =>
      expect(
        within(panel).getByRole("heading", { name: "요청 2" }),
      ).toBeTruthy(),
    );
    expect(screen.queryAllByRole("link", { name: "요청 1" }).length).toBe(0);
  });

  test("answered in the list, a row stays where it was until its answer lands, and the one that comes up drops a press meant for it", async () => {
    const user = await setupUser();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { api } = renderAt("/inbox", holding(lineup(3), gate).routes);
    const list = await findList();
    const names = () =>
      within(list)
        .getAllByRole("link")
        .map((link) => link.textContent);
    const allowIn = (row: string) =>
      within(
        within(list)
          .getByRole("link", { name: row })
          .closest("li") as HTMLElement,
      ).getByRole("button", { name: /^허용: / });
    const posts = () =>
      api.calls.filter((call) => call.method === "POST").length;
    const before = names();
    const pressed = allowIn("요청 2");
    await user.click(pressed);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /^전체/ }).textContent).toBe(
        "전체 2",
      ),
    );
    expect(names()).toEqual(before);
    expect(document.activeElement === pressed).toBe(true);
    release();
    await waitFor(() => expect(names()).toEqual(["요청 1", "요청 3"]));
    // The row leaves in one commit and an effect after it moves the keyboard.
    await waitFor(() => expect(focused()).toBe("요청 3"));
    await user.click(allowIn("요청 3"));
    expect(posts()).toBe(1);
    await cameUp();
    await user.click(allowIn("요청 3"));
    await waitFor(() => expect(posts()).toBe(2));
  });

  test("refused in the list, a row stays, says why beside its button and can be pressed again", async () => {
    const user = await setupUser();
    const items = lineup(2);
    const { api } = renderAt("/inbox", {
      ...holding(items).routes,
      [`POST /v1/sessions/${items[1]?.session_id}/answers`]: () =>
        apiError(403, "FORBIDDEN", "no", false, { reason_code: "role" }),
    });
    const list = await findList();
    const press = within(list).getByRole("button", { name: "거절: 요청 2" });
    await user.click(press);
    // In a DM the owner may not answer either, so it does not point there.
    expect((await refusalNote()).textContent).toBe(
      "이 요청을 시킨 사람, 에이전트 관리자, 이 에이전트를 맡은 팀의 팀 멤버, 워크스페이스 오너만 답할 수 있습니다. 비공개 채널에서는 그 채널에 있는 사람만, DM에서는 시킨 사람만 답합니다.",
    );
    expect(press.isConnected).toBe(true);
    expect(document.activeElement === press).toBe(true);
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    await user.click(press);
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(
        2,
      ),
    );
  });
});

describe("where the keyboard goes after an answer", () => {
  const rowLink = (name: string) => screen.getByRole("link", { name });

  test("to the row after, and from the last row to the one before", async () => {
    const user = await setupUser();
    renderAt("/inbox", holding(lineup(3)).routes);
    await findList();
    await user.click(rowLink("요청 2"));
    const panel = await detail();
    expect(within(panel).getByRole("heading", { name: "요청 2" })).toBeTruthy();
    await user.click(allow(panel));
    await waitFor(() => expect(focused()).toBe("요청 3"));
    await waitFor(() =>
      expect(
        within(panel).getByRole("heading", { name: "요청 3" }),
      ).toBeTruthy(),
    );
    await cameUp();
    await user.click(allow(panel));
    await waitFor(() => expect(focused()).toBe("요청 1"));
  });

  test("to the empty list's words when the last request is answered", async () => {
    const user = await setupUser();
    renderAt("/inbox", holding(lineup(1)).routes);
    const panel = await detail();
    await user.click(allow(panel));
    await waitFor(() => expect(focused()).toBe("받은 것이 없습니다."));
  });

  describe("when the last request of a tab is answered", () => {
    const waiting = () => {
      const [first, second] = [
        question(randomUUID(), "첫째 질문", 30),
        question(randomUUID(), "둘째 질문", 20),
      ] as [AnswerablePendingRequest, AnswerablePendingRequest];
      const approval = permission(randomUUID(), "승인할 일", 50, "req_a");
      return holding([approval, first, second]);
    };

    async function answerBoth(user: Awaited<ReturnType<typeof setupUser>>) {
      const panel = await detail();
      await user.click(within(panel).getByRole("button", { name: "담백하게" }));
      await waitFor(() =>
        expect(
          within(panel).getByRole("heading", { name: "둘째 질문" }),
        ).toBeTruthy(),
      );
      await waitFor(() =>
        expect(
          screen.queryAllByRole("link", { name: "첫째 질문" }).length,
        ).toBe(0),
      );
      await cameUp();
      return panel;
    }

    test("the keyboard goes on to a row of the all tab, which takes the tab's place", async () => {
      const user = await setupUser();
      renderAt("/inbox?tab=question", waiting().routes);
      const panel = await answerBoth(user);
      await user.click(within(panel).getByRole("button", { name: "담백하게" }));
      await waitFor(() => expect(focused()).toBe("승인할 일"));
      expect(screen.getByRole("tab", { selected: true }).textContent).toBe(
        "전체 1",
      );
    });

    test("the address stops naming the tab", async () => {
      const user = await setupUser();
      const { history } = renderAt("/inbox?tab=question", waiting().routes);
      const panel = await answerBoth(user);
      expect(history.location.search).toBe("?tab=question");
      await user.click(within(panel).getByRole("button", { name: "담백하게" }));
      await waitFor(() => expect(history.location.search).toBe(""));
    });
  });

  test("to the row that took its place when someone else answered the one it stood on", async () => {
    const items = lineup(3);
    const { routes: api, gone } = holding(items);
    const { services } = renderAt("/inbox", api);
    await findList();
    rowLink("요청 2").focus();
    expect(focused()).toBe("요청 2");
    gone.add((items[1] as AnswerablePendingRequest).session_id);
    void services.queryClient.invalidateQueries();
    await waitFor(() => expect(focused()).toBe("요청 3"));
  });

  test("in a kind's tab the keyboard goes to the next row of that tab, not of all", async () => {
    const user = await setupUser();
    const q1 = question(randomUUID(), "첫째 질문", 40);
    const between = permission(randomUUID(), "사이 승인", 35, "req_x");
    const q2 = question(randomUUID(), "둘째 질문", 30);
    const { history } = renderAt(
      "/inbox?tab=question",
      holding([q1, between, q2]).routes,
    );
    const panel = await detail();
    expect(
      within(panel).getByRole("heading", { name: "첫째 질문" }),
    ).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "담백하게" }));
    await waitFor(() => expect(focused()).toBe("둘째 질문"));
    expect(history.location.search).toBe("?tab=question");
  });

  describe("when someone else answered the row it stood on", () => {
    const stoodOn = async (
      items: readonly AnswerablePendingRequest[],
      name: string,
      path = "/inbox",
    ) => {
      const { routes: api, gone } = holding(items);
      const view = renderAt(path, api);
      await findList();
      rowLink(name).focus();
      const leave = (item: AnswerablePendingRequest) => {
        gone.add(item.session_id);
        void view.services.queryClient.invalidateQueries();
      };
      return { ...view, leave };
    };

    test("the last row: the keyboard goes to the one before", async () => {
      const items = lineup(3);
      const { leave } = await stoodOn(items, "요청 3");
      leave(items[2] as AnswerablePendingRequest);
      await waitFor(() => expect(focused()).toBe("요청 2"));
    });

    test("the last question of a tab: to the first row of the all tab that takes its place, and the address lets go", async () => {
      const first = question(randomUUID(), "첫째 질문", 30);
      const approval = permission(randomUUID(), "승인할 일", 50, "req_a");
      const { leave, history } = await stoodOn(
        [approval, first],
        "첫째 질문",
        "/inbox?tab=question",
      );
      leave(first);
      await waitFor(() => expect(focused()).toBe("승인할 일"));
      await waitFor(() => expect(history.location.search).toBe(""));
    });

    test("the only row: to the empty list's words", async () => {
      const items = lineup(1);
      const { leave } = await stoodOn(items, "요청 1");
      leave(items[0] as AnswerablePendingRequest);
      await waitFor(() => expect(focused()).toBe("받은 것이 없습니다."));
    });
  });
});

describe("the address of a tab", () => {
  test("one naming another kind nobody waits on is left as it is", async () => {
    const q1 = question(randomUUID(), "첫째 질문", 40);
    const a1 = permission(randomUUID(), "승인할 일", 35, "req_x");
    const { history } = renderAt(
      "/inbox?tab=question",
      holding([q1, a1]).routes,
    );
    await detail();
    history.push("/inbox?tab=setup");
    await waitFor(() =>
      expect(screen.getByRole("tab", { selected: true }).textContent).toBe(
        "전체 2",
      ),
    );
    // Nothing to wait for: the address is left alone, so give a wrong rewrite time to land.
    await Bun.sleep(100);
    expect(history.location.search).toBe("?tab=setup");
  });

  test("coming back to a tab with the list already read keeps the tab", async () => {
    const q1 = question(randomUUID(), "첫째 질문", 40);
    const a1 = permission(randomUUID(), "승인할 일", 35, "req_x");
    const { history } = renderAt("/inbox", holding([q1, a1]).routes);
    await detail();
    history.push("/settings");
    await waitFor(() =>
      expect(screen.queryAllByRole("list", LIST)).toHaveLength(0),
    );
    history.push("/inbox?tab=question");
    await findList();
    // Nothing to wait for: the tab stays, so give a wrong reset time to land.
    await Bun.sleep(100);
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe(
      "질문 1",
    );
    expect(history.location.search).toBe("?tab=question");
  });

  test("a typed ?tab=all is left as it is", async () => {
    const { history } = renderAt("/inbox?tab=all", holding(lineup(2)).routes);
    await detail();
    await Bun.sleep(100);
    expect(history.location.search).toBe("?tab=all");
  });
});

describe("the picked row", () => {
  test("only the picked row is marked, and the mark follows a pick", async () => {
    const user = await setupUser();
    renderAt("/inbox", holding(lineup(3)).routes);
    await detail();
    const marked = () => rows().map((row) => row.hasAttribute("data-selected"));
    expect(marked()).toEqual([true, false, false]);
    await user.click(screen.getByRole("link", { name: "요청 2" }));
    expect(marked()).toEqual([false, true, false]);
  });
});

describe("the lines said before a request", () => {
  const asked = (own: Partial<AnswerablePendingRequest> = {}) => ({
    ...permission(randomUUID(), "맥락 확인", 60, "req_c"),
    ...own,
  });
  const turn = (
    n: number,
    minutes: number,
    message: string,
    own: Record<string, unknown> = {},
  ) => ({
    turn_id: String(n),
    status: "completed",
    message,
    channel: null,
    created_by: null,
    slack_permalink: null,
    terminal_reason: null,
    checkpoint_revision: null,
    created_at: ago(minutes),
    started_at: ago(minutes),
    ended_at: ago(minutes - 1),
    ...own,
  });
  type Frame = {
    n: number;
    turn?: number;
    at: string;
    event?: string;
    data: unknown;
  };
  const said = (n: number, minutes: number, text: string, turnNo = 1) => ({
    n,
    turn: turnNo,
    at: ago(minutes),
    data: { type: "assistant", text },
  });

  /** The context drawn for `item` once `last` shows, as each line's text. */
  async function linesOf(
    item: AnswerablePendingRequest,
    turns: readonly ReturnType<typeof turn>[],
    frames: readonly Frame[],
    last: string,
  ) {
    const id = item.session_id;
    const body = frames
      .map(
        ({ n, turn: turnNo = 1, at, event = "assistant", data }) =>
          `id: ev_${n}\nevent: ${event}\ndata: ${JSON.stringify({
            schema_version: 1,
            session_id: id,
            turn_id: String(turnNo),
            attempt_id: null,
            occurred_at: at,
            data,
          })}\n\n`,
      )
      .join("");
    renderAt(
      "/inbox",
      routes([item], {
        [`GET /v1/sessions/${id}/events`]: () =>
          new Response(body, {
            headers: { "content-type": "text/event-stream" },
          }),
        [`GET /v1/sessions/${id}/turns`]: () =>
          json(200, {
            items: turns.map((one) => ({ ...one, session_id: id })),
            next_cursor: null,
          }),
      }),
    );
    const context = await screen.findByRole("region", { name: "대화 맥락" });
    await waitFor(() => expect(within(context).getByText(last)).toBeTruthy());
    return within(context)
      .getAllByRole("listitem")
      .map((line) => line.textContent);
  }

  test("only the two before it, left out what it followed with, and no error line", async () => {
    expect(
      await linesOf(
        asked(),
        [turn(1, 80, "첫째 지시"), turn(2, 78, "둘째 지시")],
        [
          said(1, 79, "첫째 답"),
          said(2, 77, "둘째 답"),
          {
            n: 3,
            at: ago(76),
            event: "error",
            data: { message: "엔진이 멈췄습니다", code: "X" },
          },
          said(4, 50, "요청 뒤의 말"),
        ],
        "둘째 답",
      ),
    ).toEqual(["둘째 지시나 · 오늘 16:41", "둘째 답배포 지기 · 오늘 16:42"]);
  });

  test("a line said at the very instant of the request is not before it", async () => {
    const item = asked();
    expect(
      await linesOf(
        item,
        [turn(1, 80, "첫째 지시")],
        [
          said(1, 79, "첫째 답"),
          { ...said(2, 0, "같은 시각의 말"), at: item.request.created_at },
        ],
        "첫째 답",
      ),
    ).toEqual(["첫째 지시나 · 오늘 16:39", "첫째 답배포 지기 · 오늘 16:40"]);
  });

  test("a withheld turn leaves no empty line in the two", async () => {
    expect(
      await linesOf(
        asked(),
        [
          turn(1, 80, "첫째 지시"),
          // The API sends a withheld turn's instruction empty.
          turn(2, 78, "", { source_deleted_at: ago(70) }),
        ],
        [said(1, 79, "첫째 답"), said(2, 77, "지운 답", 2)],
        "첫째 답",
      ),
    ).toEqual(["첫째 지시나 · 오늘 16:39", "첫째 답배포 지기 · 오늘 16:40"]);
  });

  test("a person with an empty name reads as you", async () => {
    expect(
      await linesOf(
        asked(),
        [
          turn(1, 80, "첫째 지시", {
            created_by: { user_id: randomUUID(), display_name: "" },
          }),
        ],
        [],
        "첫째 지시",
      ),
    ).toEqual(["첫째 지시나 · 오늘 16:39"]);
  });

  test("an agent the list does not name reads as the agent", async () => {
    expect(
      await linesOf(
        asked({ agent_name: null }),
        [],
        [said(1, 79, "첫째 답")],
        "첫째 답",
      ),
    ).toEqual(["첫째 답에이전트 · 오늘 16:40"]);
  });
});

describe("on a screen too narrow for the panel", () => {
  // happy-dom lays nothing out: every frame is told it is 400px wide.
  class NarrowFrame {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe() {
      this.callback(
        [{ contentRect: { width: 400 } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  }
  const real = globalThis.ResizeObserver;
  beforeEach(() => {
    globalThis.ResizeObserver = NarrowFrame as unknown as typeof ResizeObserver;
  });
  afterEach(() => {
    globalThis.ResizeObserver = real;
  });

  const openRow = async (user: Awaited<ReturnType<typeof setupUser>>) => {
    await findList();
    // The row's own cell, so the pointer leaves the keyboard where it was.
    await user.click(waits()[0] as HTMLElement);
    return await screen.findByRole("dialog", { name: "상세" });
  };

  test("the phone request opens as a bottom sheet", async () => {
    const user = await setupUser();
    renderAt("/inbox", holding(lineup(2)).routes);
    const sheet = await openRow(user);
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(allow(sheet)).toBeTruthy();
  });

  test("closing the sheet puts the keyboard back on the row", async () => {
    const user = await setupUser();
    renderAt("/inbox", holding(lineup(2)).routes);
    await openRow(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryAllByRole("dialog").length).toBe(0));
    await waitFor(() => expect(focused()).toBe("요청 1"));
  });

  test("an answer closes the sheet and the keyboard goes to the next row", async () => {
    const user = await setupUser();
    renderAt("/inbox", holding(lineup(2)).routes);
    const sheet = await openRow(user);
    await user.click(allow(sheet));
    await waitFor(() => expect(screen.queryAllByRole("dialog").length).toBe(0));
    await waitFor(() => expect(focused()).toBe("요청 2"));
  });
});
