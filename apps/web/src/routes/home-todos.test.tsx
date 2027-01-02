import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type {
  LinkedAccount,
  OverviewResponse,
  SlackAppApproval,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  SLACK_APPROVALS,
  slackApprovals,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import {
  budgetList,
  MODEL_CONNECTION,
  modelConnections,
  monthOf,
  overview,
  overviewAgent,
  settledAdmin,
} from "../test-support/fake-overview.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

const OTHER = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c81";
const PEOPLE = [
  "1b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f51",
  "1b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f52",
  "1b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f53",
  "1b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f54",
] as const;
const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000 + 60_000).toISOString();
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000 - 1_000).toISOString();
const down = () => apiError(500, "INTERNAL", "boom");
const never = () => new Promise<Response>(() => {});

const answering = (own?: Parameters<typeof overview>[0]) => ({
  "GET /v1/overview": () => json(200, overview(own)),
});
const routes = (): Routes => ({
  ...settledAdmin,
  ...answering(),
});
/** Signed in as the manager of one agent, not of the workspace. */
const agentAdmin = (): Routes => ({
  ...routes(),
  "GET /v1/auth/me": () => json(200, memberMe()),
  "GET /v1/assigned-agents": () =>
    assignedAgents([agentServer().detail().agent]),
});

const waits = (
  sessions: number,
  people: readonly (readonly [string | null, number])[] = [["김하늘", 1]],
): OverviewResponse["long_waits"] => ({
  sessions,
  oldest_at: ago(125),
  people: people.map(([display_name, count], index) => ({
    user_id: PEOPLE[index] as never,
    display_name,
    sessions: count,
  })),
});

const listed = (
  actions: readonly (string | null)[],
  pendingChannels: readonly number[] = [],
  next_cursor: string | null = null,
) => {
  const base = agentServer().detail().agent;
  return (request: Request) =>
    json(200, {
      items: actions.map((action, n) => ({
        ...base,
        id: `5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8${n}`,
        name: `에이전트 ${n}`,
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
          pending_channel_count: pendingChannels[n] ?? 0,
          parked_wait_count: 0,
          engine: null,
          channels: [],
        },
      })),
      // The shell reads the list to its end.
      next_cursor: request.url.includes("cursor=") ? null : next_cursor,
    });
};
const FIRST_LISTED = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c80";

const expiringKey = {
  id: "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  kind: "agent",
  name: "배포 키",
  workspace_id: WORKSPACE_ID,
  agent_id: AGENT_ID,
  created_by: USER_ID,
  created_by_user: null,
  scopes: ["sessions:read"],
  created_at: "2026-10-01T00:00:00.000Z",
  expires_at: inDays(3),
  revoked_at: null,
  last_used_at: null,
  lifetime_applied_at: null,
};
const apiKeys = (...items: readonly object[]) => ({
  "GET /v1/api-keys": () => json(200, { items, next_cursor: null }),
});
const budgetAlert =
  (percent: 80 | 100, short?: true, id: string = AGENT_ID) =>
  () =>
    json(200, {
      items: [
        {
          agent_id: id,
          agent_name: "배포 지기",
          percent,
          ...(short ? { short } : {}),
          period_start: "2026-12-01",
          reached_at: "2026-12-10T00:00:00.000Z",
        },
      ],
    });
const routine = (
  name: string,
  paused_reason: OverviewResponse["stopped_routines"][number]["paused_reason"],
  id: string = AGENT_ID,
): OverviewResponse["stopped_routines"][number] => ({
  id: crypto.randomUUID() as never,
  name,
  agent: { id: id as never, name: id === AGENT_ID ? "배포 지기" : "문서 지기" },
  paused_reason,
});

const region = () => screen.findByRole("region", { name: "할 일" });
/** Each row: whether it stopped or waits, what it says, and where it leads. */
const rowsOf = (todo: HTMLElement) =>
  within(within(todo).getByRole("list", { name: "할 일" }))
    .getAllByRole("listitem")
    .map((row) => {
      const [title, note] = [...(row.querySelector("a")?.children ?? [])];
      return [
        title?.textContent,
        note?.textContent,
        row.querySelector("a")?.getAttribute("href"),
      ];
    });
const rows = async () => {
  await screen.findByRole("list", { name: "할 일" });
  return rowsOf(await region());
};
const nothing = async () =>
  waitFor(async () =>
    expect((await region()).textContent).toContain("지금 볼 일이 없습니다."),
  );

afterEach(() => {
  setSystemTime();
});

describe("what waits on a person", () => {
  test("a long wait names whom it waits for and opens those sessions", async () => {
    renderAt("/", {
      ...routes(),
      ...answering({
        long_waits: waits(6, [
          ["김하늘", 2],
          [null, 2],
          ["Mika", 1],
          ["Noa", 1],
        ]),
      }),
    });
    expect(await rows()).toEqual([
      [
        "기다림 답을 30분 넘게 기다리는 세션 6개",
        "김하늘 2 · — 2 · Mika 1 · 외 1명 · 가장 오래 2시간",
        "/sessions?pick=waiting",
      ],
    ]);
  });

  test("what stopped comes before what waits, four of them, then the rest at once", async () => {
    const user = await setupUser();
    renderAt("/", {
      ...routes(),
      ...answering({
        long_waits: waits(1),
        stopped_routines: [routine("아침 요약", "misses")],
      }),
      "GET /v1/agents": listed(
        ["install", "events_failed", "home_unset"],
        [0, 2],
      ),
      ...apiKeys(expiringKey),
    });
    const titles = async () => (await rows()).map(([title]) => title);
    await waitFor(async () =>
      expect(await titles()).toEqual([
        "멈춤 멈춘 루틴 1개",
        "멈춤 Slack 이벤트 주소 등록 실패",
        "기다림 답을 30분 넘게 기다리는 세션 1개",
        "기다림 Slack 앱 설치 대기",
      ]),
    );
    const todo = await region();
    // The count is of all of them, not of the four drawn.
    expect(todo.querySelector("h2")?.parentElement?.textContent).toContain("7");
    await user.click(within(todo).getByRole("button", { name: "3개 더 보기" }));
    expect(await titles()).toHaveLength(7);
    // Whoever opened it by keyboard goes on from the first new row.
    expect(document.activeElement).toBe(
      within(todo).getAllByRole("listitem")[4]?.querySelector("a") ?? null,
    );
    expect(within(todo).queryAllByRole("button")).toEqual([]);
  });

  test("a fifth to-do is drawn, not put behind a button", async () => {
    renderAt("/", {
      ...routes(),
      ...answering({
        long_waits: waits(1),
        stopped_routines: [routine("아침 요약", "misses")],
      }),
      "GET /v1/agents": listed(["install", "home_unset"]),
      ...apiKeys(expiringKey),
    });
    expect(await rows()).toHaveLength(5);
    expect(within(await region()).queryAllByRole("button")).toEqual([]);
  });

  test("routines that stopped by themselves are a row for each agent, with the reason", async () => {
    renderAt("/", {
      ...routes(),
      ...answering({
        stopped_routines: [
          routine("아침 요약", "misses"),
          routine("주간 보고", "misses"),
          routine("문서 점검", "ignored", OTHER),
        ],
      }),
    });
    expect(await rows()).toEqual([
      [
        "멈춤 멈춘 루틴 2개",
        "아침 요약 · 주간 보고 · 배포 지기 · 회차가 이어서 돌지 못함",
        `/agents/${AGENT_ID}?tab=routines`,
      ],
      [
        "멈춤 멈춘 루틴 1개",
        "문서 점검 · 문서 지기 · 제안이 세 번 이어서 시작되지 않음",
        `/agents/${OTHER}?tab=routines`,
      ],
    ]);
  });

  test("no response server, and an agent's first day, are a row each", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/conversation-runtime-tokens": () =>
        json(200, {
          tokens: [],
          unanswered: {
            since: null,
            agents: [{ id: AGENT_ID, name: "배포 지기" }],
          },
        }),
      "GET /v1/agents/shadow-day-results": () =>
        json(200, {
          items: [
            {
              agent_id: OTHER,
              name: "문서 지기",
              started_at: "2026-12-18T00:00:00.000Z",
              ended_at: "2026-12-19T00:00:00.000Z",
              judged: 40,
              would_speak: 3,
              quiet: 37,
              examples: [],
            },
          ],
        }),
    });
    expect(await rows()).toEqual([
      [
        "멈춤 응답 서버가 없어 답하지 못하는 에이전트",
        "배포 지기",
        "/settings/workspace/conversation-runtimes",
      ],
      [
        "기다림 문서 지기의 첫날 결과",
        "들은 글 40개 · 나서려던 글 3개",
        `/agents/${OTHER}?tab=slack`,
      ],
    ]);
  });

  test("apps waiting for Slack's approval are one row", async () => {
    const app = (
      name: string,
      state: SlackAppApproval["state"],
    ): SlackAppApproval => ({
      slack_app_id: crypto.randomUUID(),
      agent: { id: crypto.randomUUID() as never, name },
      team_name: "결제팀",
      state,
      missing_features: [],
      last_started: null,
      last_approved: null,
    });
    renderAt("/", {
      ...routes(),
      [`GET ${SLACK_APPROVALS}`]: () =>
        json(
          200,
          slackApprovals([
            app("배포 지기", "needs_approval"),
            app("리뷰 도우미", "approved"),
            app("문서 지기", "unfinished"),
          ]),
        ),
    });
    expect(await rows()).toEqual([
      [
        "기다림 Slack에서 승인할 앱 2개",
        "배포 지기 · 문서 지기",
        "/agents/slack-approvals",
      ],
    ]);
  });

  test("nobody is named where there is nothing to do", async () => {
    renderAt("/", routes());
    await nothing();
    expect(within(await region()).queryAllByRole("listitem")).toEqual([]);
  });
});

// One line per install past its deadline, for owners alone, at both places.
describe("an overdue Slack deletion", () => {
  const OVERDUE = `GET /v1/workspaces/${WORKSPACE_ID}/slack/overdue-purges`;
  const overdue = () =>
    json(200, {
      items: [
        {
          installation_id: "019a0000-0000-7000-8000-0000000000d1",
          team_id: "T0GONE",
          agent_name: "배포 지기",
          due_at: "2026-12-01T03:00:00.000Z",
        },
        {
          installation_id: "019a0000-0000-7000-8000-0000000000d2",
          team_id: "T0OTHER",
          agent_name: null,
          due_at: "2026-12-02T03:00:00.000Z",
        },
      ],
    });
  const NOTES = [
    "배포 지기 앱 · Slack 워크스페이스 T0GONE · 기한 2026년 12월 1일. Werft가 자동으로 다시 시도합니다.",
    "Slack 워크스페이스 T0OTHER · 기한 2026년 12월 2일.",
  ];

  test("is one to-do per install", async () => {
    renderAt("/", { ...routes(), [OVERDUE]: overdue });
    const title = "멈춤 Slack 기록 삭제가 기한을 지났습니다";
    const link = "/settings/workspace/integrations/slack";
    expect((await rows()).map(([said, , href]) => [said, href])).toEqual([
      [title, link],
      [title, link],
    ]);
    const todo = await region();
    for (const note of NOTES) expect(todo.textContent).toContain(note);
  });

  test("stands on the Slack screen too, with nothing to close it", async () => {
    renderAt("/settings/workspace/integrations/slack", {
      ...routes(),
      [OVERDUE]: overdue,
    });
    const lines = await screen.findByRole("list", {
      name: "Slack 기록 삭제가 기한을 지났습니다",
    });
    for (const note of NOTES) expect(lines.textContent).toContain(note);
    expect(within(lines).queryAllByRole("button")).toEqual([]);
  });

  test("is not told to an agent manager, who does not ask either", async () => {
    const { api } = renderAt("/", { ...agentAdmin(), [OVERDUE]: overdue });
    await nothing();
    expect((await region()).textContent).not.toContain("T0GONE");
    expect(api.calls.some((call) => call.path.includes("overdue"))).toBe(false);
  });
});

describe("a budget", () => {
  test.each([
    [85, false, "기다림 배포 지기의 예산 85% 사용", /^이 속도면 .+에 다 씀$/],
    [
      100,
      true,
      "멈춤 배포 지기의 이번 달 예산을 다 씀",
      /^다음 달 1일까지 새 호출을 시작하지 않음$/,
    ],
  ])(
    "at %d of 100 is a to-do that opens the budgets",
    async (spent, stopped, title, note) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/agent-budgets": budgetList([
          "배포 지기",
          monthOf(AGENT_ID, spent, { stopped }),
        ]),
      });
      expect(await rows()).toEqual([
        [title, expect.stringMatching(note) as never, "/operations/limits"],
      ]);
    },
  );

  test.each([
    [
      "with some left",
      monthOf(AGENT_ID, 60, { stopped: true }),
      "멈춤 배포 지기의 남은 예산이 모자람",
      "모델을 한 번 부르기에 모자라 멈춤 · 월 예산을 올리거나 다음 달 1일이 되면 풀림",
    ],
    [
      "and is used up since",
      monthOf(AGENT_ID, 100, { stopped: true }),
      "멈춤 배포 지기의 이번 달 예산을 다 씀",
      "다음 달 1일까지 새 호출을 시작하지 않음",
    ],
  ] as const)(
    "that stopped the agent %s says so, and is told as used up only when it is",
    async (_what, month, title, note) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/agent-budgets": budgetList(["배포 지기", month]),
        "GET /v1/agent-budget-alerts": budgetAlert(100, true),
      });
      expect(await rows()).toEqual([[title, note, "/operations/limits"]]);
    },
  );

  test.each([
    ["a stop its calls have passed since", monthOf(AGENT_ID, 20)],
    ["a budget of 0", monthOf(AGENT_ID, 20, { limit: 0, stopped: true })],
  ] as const)("%s is no to-do", async (_what, month) => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agent-budgets": budgetList(["배포 지기", month]),
      "GET /v1/agent-budget-alerts": budgetAlert(100),
    });
    await nothing();
  });

  test("under 80% of it is no to-do", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agent-budgets": budgetList(["배포 지기", monthOf(AGENT_ID, 79)]),
    });
    await nothing();
  });

  // The agents the overview shows worked last; one past its line may not have.
  test.each([
    ["shown", true],
    ["not among those shown", false],
  ])(
    "is told to the manager of an agent %s, and read once",
    async (_what, shown) => {
      const { api } = renderAt("/", {
        ...agentAdmin(),
        ...answering(
          shown ? { agents: [overviewAgent(AGENT_ID, "배포 지기")] } : {},
        ),
        "GET /v1/agent-budget-alerts": budgetAlert(80),
        [`GET /v1/agents/${AGENT_ID}/budget-limit`]: () =>
          json(200, monthOf(AGENT_ID, 85)),
      });
      expect((await rows()).map(([title, , href]) => [title, href])).toEqual([
        ["기다림 배포 지기의 예산 85% 사용", `/agents/${AGENT_ID}?tab=budget`],
      ]);
      expect(
        api.calls
          .map((call) => call.path)
          .filter((path) => path.includes("/budget-limit")),
      ).toEqual([`/v1/agents/${AGENT_ID}/budget-limit`]);
    },
  );
});

describe("a model connection", () => {
  // The words name the day once it is another one: midday, so it never is.
  const midday = new Date(2026, 11, 19, 12);
  const beforeMidday = (hours: number) =>
    new Date(midday.getTime() - hours * 3_600_000).toISOString();

  test.each([
    [
      "its key",
      [
        { model: "claude-sonnet-5", since: beforeMidday(5) },
        { model: null, since: beforeMidday(3) },
      ],
      "멈춤 모델 연결의 키가 거절됨",
      "anthropic-main · 3시간 전부터 거절되고 있습니다.",
    ],
    [
      "two models",
      [
        { model: "claude-sonnet-5", since: beforeMidday(2) },
        { model: "claude-opus-5", since: beforeMidday(3) },
      ],
      "멈춤 모델 연결에서 모델이 거절됨",
      "anthropic-main · claude-sonnet-5, claude-opus-5 · 3시간 전부터 거절되고 있습니다.",
    ],
  ])(
    "refused %s is one to-do, since when, that opens the connections",
    async (_what, refusals, title, note) => {
      setSystemTime(midday);
      renderAt("/", {
        ...routes(),
        "GET /v1/installation/settings/connections": modelConnections(
          { ...MODEL_CONNECTION, refusals },
          { ...MODEL_CONNECTION, id: "fine", refusals: [] },
          { ...MODEL_CONNECTION, id: "off", state: "disabled", refusals },
          { ...MODEL_CONNECTION, id: "older-api" },
        ),
      });
      expect(await rows()).toEqual([
        [title, note, "/settings/workspace/model-connections"],
      ]);
    },
  );

  const keyTrouble = () => ({
    "GET /v1/installation-status": () =>
      json(200, {
        profile: "production",
        no_disk_quota: false,
        key_service_trouble: {
          reason: "key_disabled",
          since: beforeMidday(3),
        },
      }),
  });

  test.each([
    [
      "ko",
      "할 일",
      "멈춤 저장한 비밀 값을 여는 AWS KMS 키를 쓸 수 없습니다",
      "3시간 전부터 쓸 수 없습니다.",
    ],
    [
      "en",
      "To do",
      "Stopped The AWS KMS key that opens stored credentials cannot be used",
      "First seen 3 hr ago.",
    ],
    [
      "ja",
      "やること",
      "停止 保存した認証情報を開く AWS KMS のキーを使えません",
      "3 時間前から使えません。",
    ],
  ] as const)(
    "[보안] a key service that cannot be used stands above the refused keys, in %s",
    async (locale, name, title, note) => {
      setSystemTime(midday);
      renderAt(
        "/",
        {
          ...routes(),
          "GET /v1/installation/settings/connections": modelConnections({
            ...MODEL_CONNECTION,
            refusals: [{ model: null, since: beforeMidday(5) }],
          }),
          ...keyTrouble(),
        },
        locale,
      );
      const list = await screen.findByRole("list", { name });
      await waitFor(() =>
        expect(within(list).getAllByRole("listitem")).toHaveLength(2),
      );
      const [first] = within(list).getAllByRole("link");
      expect(
        [...(first?.children ?? [])].map((part) => part.textContent),
      ).toEqual([title, note, ""]);
      expect(first?.getAttribute("href")).toBe(
        "/settings/workspace/model-connections",
      );
    },
  );

  test.each([
    ["ko", "할 일", "디스크가 얼마 남지 않았습니다", "전체 60GB 중 8.5GB 남음"],
    ["en", "To do", "Little disk space is left", "8.5 GB of 60 GB left"],
    [
      "ja",
      "やること",
      "ディスクの残りが少なくなっています",
      "全体 60 GB のうち残り 8.5 GB",
    ],
  ] as const)(
    "a disk with little left is a to-do that opens the session rules, in %s",
    async (locale, name, title, note) => {
      let state: "low" | "enough" = "low";
      const { services } = renderAt(
        "/",
        {
          ...routes(),
          "GET /v1/installation-status": () =>
            json(200, {
              profile: "production",
              no_disk_quota: false,
              workspace_disk: {
                state,
                free_bytes: 8.5 * 1024 ** 3,
                total_bytes: 60 * 1024 ** 3,
                low_below_bytes: 9 * 1024 ** 3,
              },
            }),
        },
        locale,
      );
      const list = await screen.findByRole("list", { name });
      const link = await within(list).findByRole("link");
      const [said, sizes] = [...link.children].map((part) => part.textContent);
      expect(said).toEndWith(` ${title}`);
      expect(sizes).toBe(note);
      expect(link.getAttribute("href")).toBe("/settings/workspace/limits");
      state = "enough";
      await act(() => services.queryClient.invalidateQueries());
      await waitFor(() =>
        expect(document.body.textContent).not.toContain(title),
      );
    },
  );

  test("[보안] an owner who becomes a member is no longer told of the key service", async () => {
    let signedIn = me(undefined, "owner");
    const { services } = renderAt("/", {
      ...routes(),
      "GET /v1/auth/me": () => json(200, signedIn),
      ...keyTrouble(),
    });
    await screen.findByText(
      "저장한 비밀 값을 여는 AWS KMS 키를 쓸 수 없습니다",
    );
    signedIn = memberMe();
    await act(() => services.queryClient.invalidateQueries());
    await waitFor(() => expect(document.body.textContent).not.toContain("KMS"));
  });

  test("[보안] an agent manager is not told of the key service, and the status is not asked for", async () => {
    const { api } = renderAt("/", { ...agentAdmin(), ...keyTrouble() });
    await nothing();
    expect(document.body.textContent).not.toContain("KMS");
    expect(
      api.calls.some((call) => call.path === "/v1/installation-status"),
    ).toBe(false);
  });
});

describe("the reader's own accounts and keys", () => {
  const linkedTo = (
    provider: LinkedAccount["provider"],
    status: LinkedAccount["status"] = "active",
  ): LinkedAccount => ({
    id: crypto.randomUUID(),
    user_id: USER_ID as LinkedAccount["user_id"],
    provider,
    external_tenant: "T0HANBIT",
    external_user_id: "U0SEOYUN",
    external_tenant_name: null,
    external_user_name: null,
    status,
    verified_at: "2026-12-01T03:00:00.000Z",
    revision: 1,
    expires_at: null,
  });

  test.each([
    ["neither", [], ["slack", "github"], "Slack, GitHub"],
    [
      "one, the other unlinked again",
      [linkedTo("slack"), linkedTo("github", "revoked")],
      ["slack", "github"],
      "GitHub",
    ],
    [
      "both",
      [linkedTo("slack"), linkedTo("github")],
      ["slack", "github"],
      null,
    ],
    ["neither, with nothing set up to link", [], [], null],
  ])(
    "accounts to link are one to-do: %s",
    async (_what, items, linkable_providers, services) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/linked-accounts": () =>
          json(200, { items, linkable_providers }),
      });
      if (services === null) return nothing();
      expect((await rows()).map(([title, , href]) => [title, href])).toEqual([
        [
          `기다림 연결하지 않은 내 ${services} 계정`,
          "/account#linked-accounts",
        ],
      ]);
    },
  );

  test.each([
    ["a key far from expiry", { ...expiringKey, expires_at: inDays(60) }, null],
    [
      "a far expiry an owner applied",
      {
        ...expiringKey,
        expires_at: inDays(60),
        lifetime_applied_at: "2026-10-23T09:00:00.000Z",
      },
      /^배포 키 최대 수명 적용, /,
    ],
    [
      "a revoked key",
      { ...expiringKey, revoked_at: "2026-10-23T09:00:00.000Z" },
      null,
    ],
  ])("the key to-do for %s", async (_, key, note) => {
    renderAt("/", { ...routes(), ...apiKeys(key) });
    if (note === null) return nothing();
    expect(await rows()).toEqual([
      [
        "기다림 곧 만료되는 API 키 1개",
        expect.stringMatching(note) as never,
        "/account#agent-keys",
      ],
    ]);
  });

  test("unnamed keys read as their agent's name or their kind", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed([null]),
      ...apiKeys(
        { ...expiringKey, name: null, agent_id: FIRST_LISTED },
        {
          ...expiringKey,
          id: "8c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
          kind: "personal",
          name: null,
          agent_id: null,
        },
      ),
    });
    const [row] = await rows();
    expect(row?.[1]).toMatch(/^에이전트 0 .+ · 개인 키 .+$/);
    expect(row?.[2]).toBe("/account#api-keys");
  });

  test("an agent manager looks no key's agent up by id", async () => {
    const { api } = renderAt("/", {
      ...agentAdmin(),
      ...apiKeys({ ...expiringKey, name: null }),
    });
    expect((await rows())[0]?.[1]).toMatch(/^에이전트 API 키 /);
    expect(
      api.calls.some(
        (call) => call.path === "/v1/agents" && call.search.includes("ids="),
      ),
    ).toBe(false);
  });
});

describe("what an agent's Slack tab asks", () => {
  test("is one row per kind, which opens the one agent or the list", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed(
        ["install", "install", "install", "install"],
        [2],
      ),
    });
    await waitFor(async () =>
      expect(await rows()).toEqual([
        [
          "기다림 Slack 앱 설치 대기 · 4곳",
          "에이전트 0 · 에이전트 1 · 에이전트 2 · 외 1개 · 설치해야 Slack에서 쓸 수 있습니다",
          "/agents",
        ],
        [
          "기다림 승인할 비공개 채널 2개",
          "에이전트 0 · 승인 전에는 그 채널에서 답하지 않습니다.",
          `/agents/${FIRST_LISTED}?tab=slack`,
        ],
      ]),
    );
  });

  test.each([
    ["events_failed", "멈춤"],
    ["events_unverified", "기다림"],
    ["install", "기다림"],
    ["reinstall", "멈춤"],
    ["home_unset", "기다림"],
    ["channel_pending", "기다림"],
    ["managing_channel_invite_needed", "기다림"],
    // A value from a newer server than this page.
    ["some_future_action", "기다림"],
  ])("%s opens the agent's Slack tab", async (action, state) => {
    renderAt(
      "/",
      { ...routes(), "GET /v1/agents": listed([action]) },
      "ko",
      "warn",
    );
    const [row] = await rows();
    expect(row?.[0]?.startsWith(`${state} `)).toBe(true);
    expect(row?.[2]).toBe(`/agents/${FIRST_LISTED}?tab=slack`);
  });

  test("a missing managing channel is fixed on the team's page", async () => {
    renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed(["managing_channel_unset"]),
    });
    expect((await rows())[0]?.[2]).toBe(
      `/teams/${agentServer().detail().agent.managing_team_id}`,
    );
  });

  test.each([
    ["ko", /\/invite @에이전트 0 명령을 쓰면/],
    ["en", /Run \/invite @에이전트 0 there and the/],
    ["ja", /\/invite @에이전트 0 を実行すると/],
  ] as const)("the %s invite line reads around the name", async (...row) => {
    const [locale, text] = row;
    renderAt(
      "/",
      {
        ...routes(),
        "GET /v1/agents": listed(["managing_channel_invite_needed"]),
      },
      locale,
    );
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe("a list that is not whole", () => {
  test.each([
    ["the overview", { "GET /v1/overview": down }],
    ["the agents", { "GET /v1/agents": down }],
    ["the budgets", { "GET /v1/agent-budgets": down }],
    ["the API keys", { "GET /v1/api-keys": down }],
    ["the skills", { "GET /v1/workspace/skills": down }],
    ["the linked accounts", { "GET /v1/linked-accounts": down }],
    ["the response servers", { "GET /v1/conversation-runtime-tokens": down }],
    [
      "the egress requests",
      { "GET /v1/workspace/egress-allow-requests?state=open&limit=1": down },
    ],
  ])("with %s unread says so and offers a retry", async (_, failing) => {
    renderAt("/", { ...routes(), ...failing });
    const todo = await region();
    await waitFor(() =>
      expect(todo.textContent).toContain("읽지 못한 볼 일이 있을 수 있습니다."),
    );
    expect(
      within(todo).getByRole("button", { name: "다시 시도" }),
    ).toBeTruthy();
    expect(todo.textContent).not.toContain("지금 볼 일이 없습니다.");
  });

  test("asks again for what failed, beside what was found", async () => {
    let fail = true;
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/agents": listed(["install"]),
      "GET /v1/api-keys": () =>
        fail ? down() : json(200, { items: [], next_cursor: null }),
    });
    expect(await rows()).toHaveLength(1);
    const todo = await region();
    await within(todo).findByText("읽지 못한 볼 일이 있을 수 있습니다.");
    // How many there are is not known, only that there is one or more.
    expect(todo.textContent).toContain("1+");
    fail = false;
    const asked = () =>
      api.calls.filter((call) => call.path === "/v1/api-keys").length;
    const before = asked();
    act(() => within(todo).getByRole("button", { name: "다시 시도" }).click());
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
    await waitFor(() =>
      expect(todo.textContent).not.toContain("읽지 못한 볼 일"),
    );
  });

  test("draws nothing until every read has answered", async () => {
    const { api } = renderAt("/", {
      ...routes(),
      "GET /v1/workspace/skills": never,
    });
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/v1/overview")).toBe(true),
    );
    await Bun.sleep(50);
    expect(screen.queryByRole("region", { name: "할 일" }) === null).toBe(true);
  });

  test.each([
    ["with one found", ["install"], 1],
    ["with none found", [null], 0],
  ])(
    "%s says there are more agents than it read",
    async (_, actions, found) => {
      renderAt("/", {
        ...routes(),
        "GET /v1/agents": listed(actions, [], "next"),
      });
      const todo = await region();
      const line = await within(todo).findByText(
        "에이전트가 더 있어 다 확인하지 못했습니다.",
      );
      expect(line.parentElement?.querySelector("a")?.getAttribute("href")).toBe(
        "/agents",
      );
      expect(within(todo).queryAllByRole("listitem")).toHaveLength(found);
      expect(todo.textContent).not.toContain("지금 볼 일이 없습니다.");
    },
  );
});
