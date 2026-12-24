import { beforeEach, describe, expect, test } from "bun:test";
import type { ApiError } from "@werft-ai/client";
import type { AgentCard, AgentDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { permissionReason } from "../auth/guard.tsx";
import type { Locale } from "../i18n/i18n.tsx";
import {
  AGENT_ID,
  agentServer,
  CARD,
  CONNECTIONS,
  seedRelease as releaseFixture,
  TEAM,
  TEAM_ID,
} from "../test-support/fake-agents.ts";

const DESCRIPTION = "결제 문의 담당";
/** What an earlier card held: never applied, shown to be copied in. */
const EARLIER = "결제 문의에 답한다.";

import {
  apiError,
  json,
  keys,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { act, render, renderAt, screen, waitFor, within } = await appHarness();
// After the DOM exists: Radix picks a no-op layout effect when loaded before
// it, and its dialogs then never reach the page.
const { agentRefusal } = await import("../components/agent-refusal.ts");
const { translate } = await import("../i18n/i18n.tsx");
const { formatSettingLabel } = await import("@werft-ai/ui");
const { createBrowserHistory } = await import("@tanstack/react-router");
const { App } = await import("../app.tsx");
const { createServices } = await import("../services.tsx");
const { fakeApi } = await import("../test-support/fake-api.ts");
const { WAITING_SESSIONS } = await import("../test-support/render-app.tsx");

/**
 * The app on a browser history over the window's own history, so back is a
 * popstate and history.state survives; a reload is a new app reading it.
 */
function openInBrowser(path: string, routes: Parameters<typeof fakeApi>[0]) {
  window.history.replaceState(null, "", path);
  const api = fakeApi({
    [WAITING_SESSIONS]: () => json(200, { items: [], next_cursor: null }),
    ...routes,
  });
  const services = createServices({
    baseUrl: "https://console.test",
    fetch: api.fetch,
    validate: "strict",
    leave: () => {},
  });
  const open = () => {
    const history = createBrowserHistory();
    const view = render(
      <App services={services} history={history} locale="ko" />,
    );
    return () => {
      view.unmount();
      history.destroy();
    };
  };
  let close = open();
  return {
    api,
    reload: () => {
      close();
      close = open();
    },
  };
}

const stepsInState = () =>
  (
    (window.history.state as Record<string, unknown> | null)?.[
      "new-agent.histories"
    ] as { step: string }[] | undefined
  )?.map(({ step }) => step);
type User = Awaited<ReturnType<typeof setupUser>>;
type Api = ReturnType<typeof renderAt>["api"];

const currentStep = () =>
  screen
    .getByRole("navigation", { name: "에이전트 만들기 단계" })
    .querySelector('[aria-current="step"]')?.textContent;
const STEP_NO = {
  이름: 1,
  "하는 일": 2,
  시험: 3,
  "채널 연결": 4,
} as const;
const atStep = (label: keyof typeof STEP_NO) =>
  waitFor(() => expect(currentStep()).toBe(`${STEP_NO[label]}${label}`));
const posted = (api: Api, path: string) =>
  api.calls.find((c) => c.method === "POST" && c.path === path)?.body;
const publishButton = (dialog: ReturnType<typeof within>) =>
  dialog.getByRole("button", { name: "게시" }) as HTMLButtonElement;
// The publish dialog's [게시] waits until the team's managing channel is read.
async function publishIn(dialog: ReturnType<typeof within>) {
  const button = publishButton(dialog);
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

async function toJobStep(user: User) {
  await user.type(await screen.findByLabelText("이름"), "결제 담당");
  await user.type(screen.getByLabelText("식별자"), "billing");
  await user.click(screen.getByRole("button", { name: "다음" }));
  await atStep("하는 일");
}

const pickModel = async (user: User) =>
  user.selectOptions(await screen.findByLabelText("모델"), CARD.model);

async function fillJob(user: User) {
  await pickModel(user);
  await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
}

const connectionSelect = async () =>
  (await screen.findByLabelText("모델 연결")) as HTMLSelectElement;

const meOk = { "GET /v1/auth/me": () => json(200, me()) };

const PREVIEW_SESSION = "0a000000-0000-4000-8000-000000000001";

/** A preview session the first message starts; its stream never opens. */
function previewSession() {
  const at = "2026-11-02T00:00:00.000Z";
  const detail = {
    id: PREVIEW_SESSION,
    revision: 1,
    admission_state: "active",
    status: "idle",
    runtime: null,
    repository_id: null,
    current_turn_id: "1",
    queued_turn_count: 0,
    model: null,
    last_event_at: at,
    created_at: at,
    updated_at: at,
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 0,
    attention: null,
    preview: true,
    agent: {
      id: AGENT_ID,
      name: "결제 담당",
      release_version_no: 1,
      release_label: null,
      release_is_active: false,
    },
    durability: {
      last_transcript_persisted_at: at,
      checkpoint_committed_at: at,
      checkpoint_revision: null,
      last_completed_turn_id: "1",
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
  };
  return {
    "POST /v1/sessions": () =>
      json(201, {
        session_id: PREVIEW_SESSION,
        turn_id: "1",
        receipt_id: crypto.randomUUID(),
        receipt_status: "accepted",
        status: "queued",
      }),
    [`GET /v1/sessions/${PREVIEW_SESSION}`]: () => json(200, detail),
    [`GET /v1/sessions/${PREVIEW_SESSION}/turns`]: () =>
      json(200, { items: [], next_cursor: null }),
    [`GET /v1/sessions/${PREVIEW_SESSION}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${PREVIEW_SESSION}/events`]: (request: Request) =>
      new Promise<Response>((_, reject) =>
        request.signal.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      ),
    [`POST /v1/sessions/${PREVIEW_SESSION}/messages`]: () =>
      json(202, {
        turn_id: "2",
        receipt_id: crypto.randomUUID(),
        receipt_status: "accepted",
      }),
  };
}
const DETAIL = `/agents/${AGENT_ID}`;
const CARD_TAB = `${DETAIL}?tab=card`;

// The card tab reads first; its form opens behind this button.
async function openCardEditor(user: User) {
  await user.click(
    await screen.findByRole("button", {
      name: "상세 설정 편집",
      hidden: true,
    }),
  );
}
const RELEASE_TAB = `${DETAIL}?tab=release`;

const CONNECTION = "anthropic-main";
/** The change history, a section of the settings tab. */
const findReleaseSection = async () => {
  await screen.findByRole("tabpanel");
  return document.getElementById("set-release") as HTMLElement;
};
const showList = async (user: User, name: string) =>
  user.click(await screen.findByRole("button", { name }));
// The state (a dot and a word) of the row an agent's name links from, in its
// own column (the first cell repeats it in the phone line).
const stateOf = (link: HTMLElement) =>
  link
    .closest("tr")
    ?.querySelector("td:nth-child(3) [data-slot=status-text][data-state]");

const SECOND_VERSION = "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f";

async function releasedTwice(server: ReturnType<typeof agentServer>) {
  await seedRelease(server);
  const first = server.versions[0] as (typeof server.versions)[number];
  server.versions.push({
    ...first,
    id: SECOND_VERSION,
    version_no: 2,
    content_sha256: "f".repeat(64),
    card: { ...CARD, instructions: "환불도 맡는다." },
  });
  await seedRelease(server);
}

async function seedRelease(
  server: ReturnType<typeof agentServer>,
  options: { card?: typeof CARD; connection?: string } = {},
) {
  await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
    new Request("https://console.test/", {
      method: "PATCH",
      body: JSON.stringify({
        card: options.card ?? server.versions.at(-1)?.card,
        connection_id: options.connection ?? CONNECTION,
      }),
    }),
  );
}

/** A save whose answer waits until `release()`; the request is recorded as soon as it is sent. */
function heldSave(server: ReturnType<typeof agentServer>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    route: async (request: Request) => {
      await held;
      return server.routes[`PATCH /v1/agents/${AGENT_ID}`](request);
    },
  };
}
const patchesOf = (api: Api) => api.calls.filter((c) => c.method === "PATCH");

const FORBIDDEN_ISSUE = (code: string) => ({
  issues: [
    {
      path: "card.capabilities.forbidden",
      message: "capabilities.forbidden was removed and blocked nothing",
      code,
    },
  ],
});

describe("agentRefusal", () => {
  const refusal = (
    locale: Locale,
    code: string,
    message: string,
    details: unknown = null,
  ) =>
    agentRefusal(
      (key, vars) => translate(locale, key, vars),
      { code, message, status: 422, details } as ApiError,
      "owner",
    );

  test("카드의 금지 목록에 든 MCP 도구는 도구별 차단으로 가라는 문구를 세 언어로 보인다", () => {
    const mcp = FORBIDDEN_ISSUE("card_forbidden_mcp");
    expect(refusal("ko", "BAD_REQUEST", "Request body is invalid", mcp)).toBe(
      "MCP 도구는 카드에서 막을 수 없습니다. 설정 > MCP 서버에서 서버를 열고 '도구 권한'에서 도구마다 차단하세요.",
    );
    expect(refusal("en", "BAD_REQUEST", "Request body is invalid", mcp)).toBe(
      "A card cannot block MCP tools. In Settings > MCP servers, open the server and block each tool under Tool access.",
    );
    expect(refusal("ja", "BAD_REQUEST", "Request body is invalid", mcp)).toBe(
      "カードでは MCP ツールをブロックできません。設定 > MCP サーバーでサーバーを開き、「ツールの権限」でツールごとにブロックしてください。",
    );
  });

  test("어드민이 막은 일은 모자란 역할이 아니라 그 제한을 세 언어로 말한다", () => {
    const restricted = { reason_code: "restricted_by_admin" };
    for (const [locale, said] of [
      ["ko", "어드민이 이 일을 할 권한을 제한했습니다"],
      ["en", "A workspace admin restricted"],
      ["ja", "管理者がこの操作の権限を制限しています"],
    ] as const) {
      expect(refusal(locale, "FORBIDDEN", "", restricted)).toContain(said);
      expect(refusal(locale, "FORBIDDEN", "", { reason_code: "role" })).toBe(
        permissionReason(
          (key, vars) => translate(locale, key, vars),
          "agent.manage",
          "owner",
        ),
      );
    }
  });

  test("형식 오류 code나 code 없는 400은 MCP 안내가 아니라 일반 문구를 보인다", () => {
    for (const details of [
      FORBIDDEN_ISSUE("card_forbidden_shape"),
      { issues: [{ path: "card.model", message: "required" }] },
      null,
    ])
      expect(
        refusal("ko", "BAD_REQUEST", "Request body is invalid", details),
      ).toBe(`${translate("ko", "error.BAD_REQUEST")} Request body is invalid`);
  });

  test("모델 불일치는 공백이 든 모델 이름도 원문 없이 옮긴다", () => {
    const message =
      "card.model: model custom model is not a model of connection anthropic-main";
    expect(refusal("ko", "UNSUPPORTED_CAPABILITY", message)).toBe(
      "카드 모델 custom model을(를) 연결 anthropic-main이(가) 제공하지 않아 이 설정을 쓸 수 없습니다. 이 모델을 제공하는 연결을 고르거나 모델을 바꾸세요.",
    );
    expect(refusal("en", "UNSUPPORTED_CAPABILITY", message)).toBe(
      "Connection anthropic-main does not offer the card's model custom model, so these settings cannot be used. Choose a connection that offers it, or change the model.",
    );
  });

  test("다른 거부는 지금처럼 이유 뒤에 서버 설명을 붙인다", () => {
    const tools = "card.capabilities.tools: WebFetch is not a known tool";
    expect(refusal("ko", "UNSUPPORTED_CAPABILITY", tools)).toBe(
      `${translate("ko", "agentCard.unsupportedCapability")} ${tools}`,
    );
    expect(refusal("ko", "BAD_REQUEST", "card.model: required")).toBe(
      `${translate("ko", "error.BAD_REQUEST")} card.model: required`,
    );
  });
});

/** The row an agent's name links from. */
const rowOf = (name: string) =>
  screen.getByRole("link", { name }).closest("tr") as HTMLElement;
/** Each cell's text; the first holds the avatar and the phone line too. */
const cellsOf = (name: string) =>
  [...rowOf(name).querySelectorAll("td")].map((cell) => cell.textContent);

/**
 * Four agents as the list sends them, with what the cost read answers: two on
 * with a cost, a draft that spent nothing, and one whose cost the reader may
 * not see, left out of the answer.
 */
function costedAgents() {
  const base = agentServer().detail().agent;
  const summary = {
    version: {
      version_no: 9,
      role: null,
      instructions: null,
      mcp_servers: [],
    },
    connection_id: CONNECTION,
    release_label: "2026-12-02_09:30:00",
    release_model: "claude-sonnet-5-5",
    admins: [],
    needs_input_count: 1,
    running_count: 2,
    parked_wait_count: 0,
    slack_action: null,
    pending_channel_count: 0,
    engine: "claude_agent_sdk",
    channels: [],
  };
  const agent = (
    slug: string,
    name: string,
    description: string | null,
    team: string,
  ) => ({
    ...base,
    id: crypto.randomUUID(),
    slug,
    name,
    description,
    managing_team_id: crypto.randomUUID(),
    managing_team_name: team,
    status: "active" as const,
    active_release_id: crypto.randomUUID(),
    activation_revision: 0,
    activation: "active" as const,
    updated_at: "2026-12-02T00:30:00.000Z",
    summary,
  });
  const on = agent(
    "deploy",
    "배포 지기",
    "PR을 읽고 리뷰 의견을 답니다",
    "플랫폼 팀",
  );
  const draft = {
    ...agent("ledger", "정산 도우미", null, "고객지원 팀"),
    active_release_id: null,
    activation_revision: -1,
    activation: "draft" as const,
    summary: {
      ...summary,
      version: { ...summary.version, version_no: 1 },
      connection_id: null,
      release_label: null,
      release_model: null,
      draft_model: "claude-opus-5-6",
      needs_input_count: 0,
      running_count: 0,
      engine: null,
    },
  };
  const hidden = agent(
    "triage",
    "문의 분류",
    "들어온 문의를 나누고 요약합니다",
    "고객지원 팀",
  );
  const review = agent("review", "리뷰 도우미", "문서를 고칩니다", "문서 팀");
  const known = new Map<string, number>([
    [on.id, 96_400_000],
    [draft.id, 0],
    [review.id, 36_350_000],
  ]);
  const costs = (request: Request) => {
    const ids = new URL(request.url).searchParams.get("ids")?.split(",") ?? [];
    return json(200, {
      since: "2026-11-18T00:00:00.000Z",
      items: ids.flatMap((id) => {
        const cost = known.get(id);
        return cost === undefined ? [] : [{ agent_id: id, cost_micros: cost }];
      }),
    });
  };
  return { agents: [on, draft, hidden, review], costs };
}

describe("에이전트 목록", () => {
  beforeEach(() => localStorage.clear());

  test("표는 에이전트·설명·상태·지금·담당 팀·모델·릴리스·30일 비용 여덟 칸이고, 비용은 마지막 칸에 끝을 맞춘다", async () => {
    const { agents, costs } = costedAgents();
    const { api } = renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": costs,
    });
    const table = await screen.findByRole("table");
    expect(
      screen.getByRole("region", { name: "에이전트 관리" }).contains(table),
    ).toBe(true);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => [
          head.textContent,
          head.dataset.variant,
          head.dataset.ratio,
        ]),
    ).toEqual([
      ["에이전트", "default", "2"],
      // Not the kit's "text" column: its w-full outweighs the fitted widths.
      ["소개", "default", "3"],
      ["상태", "nowrap", "0.6"],
      ["지금", "nowrap", undefined],
      ["담당 팀", "default", "0.8"],
      ["모델", "nowrap", "0.8"],
      ["마지막 변경", "nowrap", "0.8"],
      ["30일 비용", "numeric", undefined],
    ]);
    await waitFor(() => expect(cellsOf("배포 지기")[7]).toBe("$96.40"));
    expect(cellsOf("배포 지기").slice(1)).toEqual([
      "PR을 읽고 리뷰 의견을 답니다",
      "켜짐",
      "진행 중 2 · 답변 대기 1",
      "플랫폼 팀",
      "claude-sonnet-5-5",
      "12월 2일",
      "$96.40",
    ]);
    // The model is a mono tag; the avatar beside the name is decoration.
    const on = rowOf("배포 지기");
    expect(on.querySelector("[data-slot=badge]")?.textContent).toBe(
      "claude-sonnet-5-5",
    );
    expect(
      on.querySelector("[data-slot=avatar]")?.getAttribute("aria-hidden"),
    ).toBe("true");
    // As designed: a 6px avatar corner, a plus on the new-agent button, a
    // search that says "이름으로 찾기", a phone toolbar with the search on top
    // and a phone sum row that keeps the header row's height.
    expect(on.querySelector("[data-slot=avatar]")?.className).toContain(
      "rounded-[var(--werft-radius-sm)]",
    );
    const add = screen.getByRole("button", { name: "새 에이전트" });
    expect(add.querySelector("svg.lucide-plus")).not.toBeNull();
    expect(screen.getByRole("searchbox").getAttribute("placeholder")).toBe(
      "이름으로 찾기",
    );
    expect(table.querySelector("tfoot")?.className).toContain(
      "max-md:group-data-[stack]/table:[&>tr>td]:min-h-(--werft-row-head-min-height)",
    );
    // A draft knows no sessions or release: each a dash read as "없음". Its
    // model is the one it names. Its cost is 0, not withheld: the design's
    // dash, read as the amount.
    expect(cellsOf("정산 도우미").slice(1)).toEqual([
      "—없음",
      "게시 전",
      "—없음",
      "고객지원 팀",
      "claude-opus-5-6",
      "—없음",
      "—$0.00",
    ]);
    // The costs are read once for the page's agents.
    const asked = api.calls.filter(
      (call) => call.path === "/v1/usage/agent-costs",
    );
    expect(asked).toHaveLength(1);
    expect(
      new URLSearchParams(asked[0]?.search).get("ids")?.split(",").sort(),
    ).toEqual(agents.map((agent) => agent.id).sort());
  });

  test("맨 아래 줄은 이 쪽의 개수와 비용 합계이고, 볼 수 없는 비용은 대시로 두고 합계에 넣지 않는다", async () => {
    const { agents, costs } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": costs,
    });
    const table = await screen.findByRole("table");
    await waitFor(() => expect(cellsOf("문의 분류")[7]).toBe("—볼 수 없음"));
    const foot = table.querySelector("tfoot tr") as HTMLElement;
    const cells = [...foot.querySelectorAll("td")];
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "4개",
      "",
      "",
      "",
      "",
      "",
      "비용 합계",
      "비용 합계 $132.75",
    ]);
    // 96.40 + 0 + 36.35; the withheld one adds nothing.
    expect(foot.querySelector("[data-slot=table-sum]")?.textContent).toBe(
      "$132.75",
    );
    expect(cells[7]?.dataset.variant).toBe("numeric");
    expect(cells[7]?.dataset.keep).toBe("true");
  });

  test("the agents list keeps search and team on the left", async () => {
    const { agents, costs } = costedAgents();
    const user = await setupUser();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/teams": () => json(200, { items: [TEAM], next_cursor: null }),
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": costs,
    });
    const search = await screen.findByRole("searchbox");
    const team = await screen.findByRole("combobox", { name: "팀" });
    expect(
      search.compareDocumentPosition(team) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    search.focus();
    await user.tab();
    expect(document.activeElement === team).toBe(true);
    // One row from the left: search, team, then the tabs, which wrap under the
    // search on a phone, where it takes the whole first row.
    const classes = (node: Element | null | undefined) =>
      node?.className.split(" ") ?? [];
    const bar = document.querySelector("[data-slot=agents-toolbar]");
    expect(classes(bar)).toEqual(["flex", "flex-wrap", "gap-2"]);
    const wrapper = search.parentElement;
    const parts = [...(bar?.children ?? [])];
    expect(parts[0] === wrapper).toBe(true);
    expect(
      parts.at(-1)?.contains(screen.getByRole("button", { name: /^전체/ })),
    ).toBe(true);
    expect(classes(wrapper)).toEqual(
      expect.arrayContaining(["max-sm:w-full", "sm:w-60"]),
    );
    // The picker keeps the design's 10px start and 28px end padding.
    expect(classes(team)).toEqual(expect.arrayContaining(["px-2.5", "pr-7"]));
  });

  test("아바타는 24px이고 모든 에이전트가 같은 색이다", async () => {
    const { agents, costs } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": costs,
    });
    await screen.findByRole("table");
    const avatars = ["배포 지기", "정산 도우미", "리뷰 도우미"].map(
      (name) => rowOf(name).querySelector("[data-slot=avatar]") as HTMLElement,
    );
    for (const avatar of avatars) {
      expect(avatar.className.split(" ")).toContain("size-6");
      expect(avatar.className.split(" ")).not.toContain("size-8");
    }
    expect(new Set(avatars.map((avatar) => avatar.className)).size).toBe(1);
    // The design's colour is the first tone, not just one shared colour.
    for (const avatar of avatars) {
      const classes = avatar.className.split(" ");
      expect(classes).toContain("bg-(color:--werft-avatar-1-bg)");
      expect(classes).toContain("text-(color:--werft-avatar-1-fg)");
      expect(avatar.className).not.toContain("--werft-avatar-2-");
    }
  });

  test("새 에이전트 단추는 아이콘과 글 사이가 6px(gap-1.5)이다", async () => {
    const { agents, costs } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": costs,
    });
    await screen.findByRole("table");
    const classes = screen
      .getByRole("button", { name: "새 에이전트" })
      .className.split(" ");
    expect(classes).toContain("gap-1.5");
    expect(classes).not.toContain("gap-2");
  });

  test("비용 대시는 정확히 0일 때만이고, 1달러보다 적은 비용은 금액으로 보인다", async () => {
    const { agents } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": (request: Request) =>
        json(200, {
          since: "2026-11-18T00:00:00.000Z",
          items: (
            new URL(request.url).searchParams.get("ids")?.split(",") ?? []
          ).map((id) => ({
            agent_id: id,
            cost_micros: id === agents[1]?.id ? 0 : 500_000,
          })),
        }),
    });
    const table = await screen.findByRole("table");
    await waitFor(() =>
      expect(
        [...table.querySelectorAll("tbody tr")].map(
          (row) => row.querySelector("td:last-child")?.textContent,
        ),
      ).toEqual(["$0.50", "—$0.00", "$0.50", "$0.50"]),
    );
  });

  test("비용을 하나도 볼 수 없으면 칸과 합계가 모두 '볼 수 없음' 대시다", async () => {
    const { agents } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": () =>
        json(200, { since: "2026-11-18T00:00:00.000Z", items: [] }),
    });
    await screen.findByRole("table");
    await waitFor(() => expect(cellsOf("배포 지기")[7]).toBe("—볼 수 없음"));
    expect(
      document.querySelector("tfoot [data-slot=table-sum]")?.textContent,
    ).toBe("—볼 수 없음");
  });

  test("비용을 읽지 못하면 칸과 합계는 '불러오지 못함' 대시이고, 표는 그대로 보인다", async () => {
    const { agents } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": () =>
        apiError(503, "UNAVAILABLE", "usage is down"),
    });
    await screen.findByRole("table");
    // A failed read is not a refusal: it says it could not load.
    await waitFor(() => expect(cellsOf("배포 지기")[7]).toBe("—불러오지 못함"));
    expect(
      document.querySelector("tfoot [data-slot=table-sum]")?.textContent,
    ).toBe("—불러오지 못함");
  });

  test("폰에서는 행마다 이름 아래 상태 · 담당 팀 · 지금 한 줄과 비용 합계만 남는다", async () => {
    const { agents, costs } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": costs,
    });
    const table = await screen.findByRole("table");
    expect(table.dataset.stack).toBe("true");
    const line = (name: string) =>
      rowOf(name).querySelector("[data-slot=table-summary]")?.textContent;
    await waitFor(() =>
      expect(line("배포 지기")).toBe("켜짐·플랫폼 팀·진행 중 2 · 답변 대기 1"),
    );
    // Not on: no sessions to tell.
    expect(line("정산 도우미")).toBe("게시 전·고객지원 팀");
    // Only the name cell and the sum stay on a phone.
    expect(
      [...rowOf("배포 지기").querySelectorAll("td[data-keep]")].length,
    ).toBe(0);
    expect(table.querySelectorAll("tfoot td[data-keep]")).toHaveLength(1);
  });

  test("폰 요약 줄의 '·'는 따로 된 칸이고 양쪽 간격이 6px(mx-1.5)이다", async () => {
    const { agents, costs } = costedAgents();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
      "GET /v1/usage/agent-costs": costs,
    });
    await screen.findByRole("table");
    const dots = (name: string) =>
      [
        ...(rowOf(name).querySelector("[data-slot=table-summary]")?.children ??
          []),
      ].filter((part) => part.textContent === "·");
    // Three parts after the state, so the "·" between them is two.
    await waitFor(() => expect(dots("배포 지기")).toHaveLength(2));
    for (const dot of dots("배포 지기")) {
      expect(dot.className).toBe("mx-1.5");
    }
    // Not on: only the team follows the state.
    expect(dots("정산 도우미")).toHaveLength(1);
    expect(dots("정산 도우미")[0]?.className).toBe("mx-1.5");
  });

  test.each([
    [
      "en",
      ["Agent", "About", "Status", "Now", "Managing team"],
      ["On", "In progress 2 · Waiting for an answer 1", "Dec 2"],
      ["4 items", "Total cost"],
    ],
    [
      "ja",
      ["エージェント", "紹介", "状態", "現在", "担当チーム"],
      ["オン", "進行中 2 · 回答待ち 1", "12月2日"],
      ["4件", "費用合計"],
    ],
  ] as const)(
    "%s 표도 같은 칸과 말로 보인다",
    async (locale, heads, on, money) => {
      const { agents, costs } = costedAgents();
      renderAt(
        "/agents",
        {
          ...meOk,
          "GET /v1/agents": () =>
            json(200, { items: agents, next_cursor: null }),
          "GET /v1/usage/agent-costs": costs,
        },
        locale as Locale,
      );
      const table = await screen.findByRole("table");
      expect(
        within(table)
          .getAllByRole("columnheader")
          .slice(0, 5)
          .map((head) => head.textContent),
      ).toEqual([...heads]);
      await waitFor(() => expect(cellsOf("배포 지기")[7]).toBe("$96.40"));
      const cells = cellsOf("배포 지기");
      expect([cells[2], cells[3], cells[6]]).toEqual([...on]);
      const foot = [...table.querySelectorAll("tfoot td")].map(
        (cell) => cell.textContent,
      );
      expect([foot[0], foot[6]]).toEqual([...money]);
    },
  );

  test("긴 이름은 한 줄에서 말줄임으로 자르고, 전체는 title에 두며 식별자 줄은 없다", async () => {
    const long = "결제와 환불과 정산 문의를 모두 맡는 아주 긴 이름의 에이전트";
    const slug = "billing-refunds-settlements-and-everything-else-agent";
    const base = agentServer().detail().agent;
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () =>
        json(200, {
          items: [{ ...base, name: long, slug }],
          next_cursor: null,
        }),
    });
    const link = await screen.findByRole("link", { name: long });
    expect(link.getAttribute("title")).toBe(long);
    expect(link.className).toContain("truncate");
    expect(link.className).toContain("min-w-0");
    expect(rowOf(long).textContent).not.toContain(slug);
  });

  test("목록은 보기 전환 없이 표로 보이고, 행 전체가 상세로 잇는다", async () => {
    const server = agentServer();
    renderAt("/agents", { ...meOk, ...server.routes });
    const link = await screen.findByRole("link", { name: "결제 담당" });
    expect(screen.queryByRole("button", { name: "카드" }) === null).toBe(true);
    expect(screen.queryByRole("button", { name: "표" }) === null).toBe(true);
    expect(link.getAttribute("href")).toBe(DETAIL);
    const row = rowOf("결제 담당");
    expect(within(row).getAllByRole("link")).toHaveLength(1);
    expect(row.className).toContain("cursor-pointer");
    expect(row.className).toContain("relative");
    expect(link.className).toContain("after:inset-0");
    expect(stateOf(link)?.textContent).toBe("게시 전");
  });

  test("상태는 게시 전·켜짐·일시 정지·보관됨을 이름만으로 서로 다르게 보인다", async () => {
    const base = agentServer().detail().agent;
    const agent = (
      name: string,
      status: "active" | "paused" | "archived",
      released: boolean,
    ) => ({
      ...base,
      id: crypto.randomUUID(),
      slug: name,
      name,
      status,
      active_release_id: released ? crypto.randomUUID() : null,
      activation_revision: released ? 0 : -1,
    });
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () =>
        json(200, {
          items: [
            agent("draft", "active", false),
            agent("live", "active", true),
            agent("held", "paused", true),
            agent("old", "archived", false),
          ],
          next_cursor: null,
        }),
    });
    const states = () =>
      ["draft", "live", "held", "old"].map((name) => {
        const state = stateOf(screen.getByRole("link", { name }));
        return [state?.textContent, state?.getAttribute("data-state")];
      });
    await screen.findByRole("link", { name: "draft" });
    // A row says a released agent that runs is "켜짐".
    await waitFor(() =>
      expect(states()).toEqual([
        ["게시 전", "draft"],
        ["켜짐", "active"],
        ["일시 정지", "paused"],
        ["보관됨", "archived"],
      ]),
    );
    // A dot beside each word: idle, done, idle, idle.
    expect(
      ["draft", "live", "held", "old"].map((name) =>
        stateOf(screen.getByRole("link", { name }))
          ?.querySelector("[data-slot=status-dot]")
          ?.getAttribute("data-status"),
      ),
    ).toEqual(["idle", "done", "idle", "idle"]);
    // Only the archived row takes the inactive tone; its word still says so.
    expect(
      ["draft", "live", "held", "old"].map((name) =>
        rowOf(name).hasAttribute("data-inactive"),
      ),
    ).toEqual([false, false, false, true]);
  });

  test("켜졌는지는 status가 아니라 activation으로 읽는다", async () => {
    const base = agentServer().detail().agent;
    const row = (
      name: string,
      activation: "inactive" | "draft" | "active",
    ) => ({
      ...base,
      id: crypto.randomUUID(),
      slug: name,
      name,
      status: "active" as const,
      // Set either way, so only activation tells the two apart.
      active_release_id: crypto.randomUUID(),
      activation_revision: 0,
      activation,
    });
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () =>
        json(200, {
          items: [
            row("held", "inactive"),
            row("off", "draft"),
            row("on", "active"),
          ],
          next_cursor: null,
        }),
    });
    await screen.findByRole("link", { name: "off" });
    await waitFor(() =>
      expect(
        ["held", "off", "on"].map(
          (name) =>
            stateOf(screen.getByRole("link", { name }))?.getAttribute(
              "data-state",
            ) ?? null,
        ),
      ).toEqual(["paused", "draft", "active"]),
    );
  });

  test("긴급 정지 줄의 상태도 다른 줄과 같은 점·글 간격(gap-1.5)이다", async () => {
    const base = agentServer().detail().agent;
    const row = (name: string, stopped: boolean) => ({
      ...base,
      id: crypto.randomUUID(),
      slug: name,
      name,
      status: "active" as const,
      activation: "active" as const,
      emergency_stop: stopped
        ? {
            stopped_at: "2026-12-17T09:00:00.000Z",
            stopped_by: null,
            reason: "사고 대응",
          }
        : null,
    });
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () =>
        json(200, {
          items: [row("normal", false), row("stopped", true)],
          next_cursor: null,
        }),
    });
    await screen.findByRole("link", { name: "stopped" });
    await waitFor(() =>
      expect(
        ["normal", "stopped"].map((name) => [
          stateOf(screen.getByRole("link", { name }))?.getAttribute(
            "data-state",
          ),
          stateOf(screen.getByRole("link", { name }))?.classList.contains(
            "gap-1.5",
          ),
        ]),
      ).toEqual([
        ["active", true],
        ["emergencyStopped", true],
      ]),
    );
    const stopped = stateOf(screen.getByRole("link", { name: "stopped" }));
    expect(stopped?.textContent).toBe("긴급 정지됨");
    expect(
      stopped
        ?.querySelector("[data-slot=status-dot]")
        ?.getAttribute("data-status"),
    ).toBe("failed");
  });

  test("구성원은 전체 목록 대신 안내를 보고, 새 에이전트는 만들 수 있다", async () => {
    const { history } = renderAt("/agents", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/agents": () =>
        apiError(403, "FORBIDDEN", "This principal does not hold agent.manage"),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
    });
    expect(
      await screen.findByText(/전체 에이전트 목록은 어드민만 봅니다/),
    ).toBeDefined();
    // Whoever may create is offered it once, at the head of the list.
    const [button, ...others] = screen.getAllByRole("button", {
      name: "새 에이전트",
    });
    expect(others).toEqual([]);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toContain("agent.manage");
    expect(document.body.textContent).not.toContain("does not hold");
    const user = await setupUser();
    await user.click(button as HTMLElement);
    await waitFor(() => expect(history.location.pathname).toBe("/agents/new"));
  });

  test.each([
    [
      "역할에",
      {},
      "에이전트 만들기 권한이 있어야 할 수 있습니다. 지금 역할: 구성원.",
    ],
    [
      "어드민이 막아",
      { restricted: ["agent.create" as const] },
      "워크스페이스 어드민이 이 일을 할 권한을 제한했습니다. 필요하면 어드민에게 문의하세요.",
    ],
  ])(
    "%s agent.create가 없으면 새 에이전트 버튼을 끈 채 말로 된 이유를 적는다",
    async (_why, denied, reason) => {
      const none = { ...memberMe(), permissions: [], ...denied };
      const { history } = renderAt("/agents", {
        "GET /v1/auth/me": () => json(200, none),
        "GET /v1/agents": () =>
          apiError(
            403,
            "FORBIDDEN",
            "This principal does not hold agent.manage",
          ),
        "GET /v1/administered-agents": () => json(200, { items: [] }),
      });
      const user = await setupUser();
      const button = await screen.findByRole("button", { name: "새 에이전트" });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.click(button);
      expect(history.location.pathname).toBe("/agents");
      expect(
        document.getElementById(button.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBe(reason);
    },
  );

  test("영어 화면도 권한 식별자와 서버 문구 없이 안내한다", async () => {
    renderAt(
      "/agents",
      {
        "GET /v1/auth/me": () => json(200, memberMe()),
        "GET /v1/agents": () =>
          apiError(
            403,
            "FORBIDDEN",
            "This principal does not hold agent.manage",
          ),
        "GET /v1/administered-agents": () => json(200, { items: [] }),
      },
      "en",
    );
    expect(
      await screen.findByText(/Only admins can see the full agent list/),
    ).toBeDefined();
    expect(document.body.textContent).not.toContain("agent.manage");
    expect(document.body.textContent).not.toContain("does not hold");
  });

  test("목록 위에 세션 요약 줄을 두지 않고, 개수는 상태 탭에만 둔다", async () => {
    const server = agentServer();
    const { api } = renderAt("/agents", {
      ...meOk,
      ...server.routes,
      "GET /v1/agents/counts": () =>
        json(200, {
          counts: {
            all: 7,
            administered: 2,
            active: 0,
            draft: 7,
            inactive: 0,
            ownerless: 0,
          },
        }),
    });
    await screen.findByRole("table");
    const tabs = screen.getByRole("group", { name: "보여 줄 에이전트" });
    expect(
      within(tabs)
        .getAllByRole("button")
        .map((tab) => tab.textContent),
    ).toEqual(["전체 7", "관리하는 에이전트 2"]);
    expect(screen.queryByRole("list", { name: "세션 요약" })).toBeNull();
    expect(document.body.textContent).not.toContain("예상 비용");
    // Nothing on this screen reads the sessions' counts any more.
    expect(api.calls.some((call) => call.path === "/v1/sessions/counts")).toBe(
      false,
    );
  });
});

describe("에이전트 목록 탭과 검색", () => {
  beforeEach(() => localStorage.clear());

  test("에이전트가 없어도 탭은 남고 전체 탭이 비었다고 알린다", async () => {
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
    });
    expect(await screen.findByRole("button", { name: "전체 0" })).toBeDefined();
    expect(
      await screen.findByRole("button", { name: "관리하는 에이전트 0" }),
    ).toBeDefined();
    expect(screen.getByText("아직 에이전트가 없습니다.")).toBeDefined();
  });

  test("관리하는 에이전트 탭은 개수와 그 목록만 보인다", async () => {
    const server = agentServer();
    const other = {
      ...server.detail().agent,
      id: crypto.randomUUID(),
      slug: "other",
      name: "다른 에이전트",
    };
    renderAt("/agents", {
      ...meOk,
      ...server.routes,
      "GET /v1/agents": () =>
        json(200, { items: [server.detail().agent, other], next_cursor: null }),
      "GET /v1/administered-agents": () =>
        json(200, { items: [server.detail().agent] }),
    });
    expect(
      (await screen.findByRole("button", { name: "전체 2" })).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    const user = await setupUser();
    await showList(user, "관리하는 에이전트 1");
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "다른 에이전트" })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: "결제 담당" })).toBeDefined();
  });

  test("검색은 이름·식별자로 목록만 좁히고 개수는 서버 값 그대로 둔다", async () => {
    // The page has other live regions (the waiting bell); this one is the
    // list's own.
    const results = () =>
      document.querySelector("main output") as HTMLOutputElement;
    const server = agentServer();
    const other = {
      ...server.detail().agent,
      id: crypto.randomUUID(),
      slug: "refund-desk",
      name: "다른 에이전트",
    };
    // The server matches q; the screen only sends it.
    const { api } = renderAt("/agents", {
      ...meOk,
      ...server.routes,
      "GET /v1/agents": (request) => {
        const q = new URL(request.url).searchParams.get("q")?.toLowerCase();
        const items = [server.detail().agent, other].filter(
          (agent) =>
            !q ||
            agent.name.toLowerCase().includes(q) ||
            agent.slug.includes(q),
        );
        return json(200, { items, next_cursor: null });
      },
      "GET /v1/administered-agents": () => json(200, { items: [other] }),
    });
    const all = await screen.findByRole("button", { name: "전체 2" });
    const search = screen.getByRole("searchbox", {
      name: "이름으로 찾기",
    });
    // Search, then the tabs: the toolbar's reading order.
    expect(
      search.compareDocumentPosition(all) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const user = await setupUser();
    // Empty until someone types, then the match count for a screen reader.
    expect(results().textContent).toBe("");
    await user.type(search, "  REFUND ");
    // Typing pauses, then the server answers: longer than waitFor's default.
    await waitFor(() => expect(results().textContent).toBe("1개 표시"), {
      timeout: 3000,
    });
    expect(screen.queryByRole("link", { name: "결제 담당" }) === null).toBe(
      true,
    );
    expect(screen.getByRole("link", { name: "다른 에이전트" })).toBeDefined();
    expect(screen.getByRole("button", { name: "전체 2" })).toBeDefined();
    expect(
      api.calls
        .filter((c) => c.path === "/v1/agents")
        .map((c) => new URLSearchParams(c.search).get("q")),
    ).toEqual([null, "REFUND"]);

    const region = results();
    await showList(user, "관리하는 에이전트 1");
    expect(
      await screen.findByRole("link", { name: "다른 에이전트" }),
    ).toBeDefined();
    // The same live region across categories, so the new count is heard.
    expect(results() === region).toBe(true);
    expect(results().textContent).toBe("1개 표시");

    await user.clear(search);
    await user.type(search, "없는 이름");
    expect(
      await screen.findByText("검색어에 맞는 에이전트가 없습니다"),
    ).toBeDefined();
    expect(results().textContent).toBe("0개 표시");
    await user.click(screen.getByRole("button", { name: "검색어 지우기" }));
    expect(
      await screen.findByRole("link", { name: "다른 에이전트" }),
    ).toBeDefined();
    expect((search as HTMLInputElement).value).toBe("");
    expect(document.activeElement === search).toBe(true);
  });

  /** 재무 manages the fake agent; 고객지원 manages one more. */
  function twoTeams() {
    const base = agentServer().detail().agent;
    const support = { ...TEAM, id: crypto.randomUUID(), name: "고객지원" };
    const other = {
      ...base,
      id: crypto.randomUUID(),
      slug: "support",
      name: "지원 담당",
      managing_team_id: support.id,
      managing_team_name: support.name,
    };
    return {
      support,
      routes: {
        ...meOk,
        "GET /v1/teams": () =>
          json(200, { items: [TEAM, support], next_cursor: null }),
        "GET /v1/agents": (request: Request) => {
          const team = new URL(request.url).searchParams.get(
            "managing_team_id",
          );
          return json(200, {
            items: [base, other].filter(
              (agent) => !team || agent.managing_team_id === team,
            ),
            next_cursor: null,
          });
        },
        "GET /v1/administered-agents": () =>
          json(200, { items: [base, other] }),
      },
    };
  }

  test("담당 팀을 고르면 그 팀이 맡은 에이전트만 서버에서 읽고, 관리하는 에이전트 탭도 그 팀으로 좁힌다", async () => {
    const { support, routes } = twoTeams();
    const { api } = renderAt("/agents", routes);
    const picker = (await screen.findByRole("combobox", {
      name: "팀",
    })) as HTMLSelectElement;
    expect([...picker.options].map((option) => option.textContent)).toEqual([
      "모든 팀",
      "재무",
      "고객지원",
    ]);
    await screen.findByRole("link", { name: "결제 담당" });
    const user = await setupUser();
    await user.selectOptions(picker, support.id);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "결제 담당" })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: "지원 담당" })).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.path === "/v1/agents")
        .map((call) =>
          new URLSearchParams(call.search).get("managing_team_id"),
        ),
    ).toEqual([null, support.id]);
    // The tab counts stay the server's, which know no team.
    expect(screen.getByRole("button", { name: "전체 2" })).toBeDefined();

    await showList(user, "관리하는 에이전트 2");
    await screen.findByRole("link", { name: "지원 담당" });
    expect(screen.queryByRole("link", { name: "결제 담당" })).toBeNull();
  });

  test("고른 팀이 맡은 에이전트가 없으면 비었다고 하고, 지우기는 팀도 모든 팀으로 돌린다", async () => {
    const { routes } = twoTeams();
    const empty = { ...TEAM, id: crypto.randomUUID(), name: "빈 팀" };
    renderAt("/agents", {
      ...routes,
      "GET /v1/teams": () =>
        json(200, { items: [TEAM, empty], next_cursor: null }),
    });
    const picker = (await screen.findByRole("combobox", {
      name: "팀",
    })) as HTMLSelectElement;
    await screen.findByRole("link", { name: "결제 담당" });
    const user = await setupUser();
    await user.selectOptions(picker, empty.id);
    // No search was typed, so the words are the team's, not a search's.
    expect(
      await screen.findByText("이 팀이 담당하는 에이전트가 없습니다"),
    ).toBeDefined();
    expect(screen.queryByText("검색어에 맞는 에이전트가 없습니다")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    // A screen reader hears the narrowed count, as it does for a search.
    expect(document.querySelector("output")?.textContent).toBe("0개 표시");
    await user.click(screen.getByRole("button", { name: "모든 팀 보기" }));
    await screen.findByRole("link", { name: "결제 담당" });
    expect(picker.value).toBe("");
    expect(document.querySelector("output")?.textContent).toBe("");
  });

  test("팀과 검색어를 함께 고른 빈 결과는 검색어 안내를 보이고, 지우기는 둘 다 돌린다", async () => {
    const { support, routes } = twoTeams();
    renderAt("/agents", {
      ...routes,
      // No agent's name has the term.
      "GET /v1/agents": (request: Request) =>
        new URL(request.url).searchParams.get("q")
          ? json(200, { items: [], next_cursor: null })
          : routes["GET /v1/agents"](request),
    });
    const picker = (await screen.findByRole("combobox", {
      name: "팀",
    })) as HTMLSelectElement;
    await screen.findByRole("link", { name: "결제 담당" });
    const user = await setupUser();
    await user.selectOptions(picker, support.id);
    await screen.findByRole("link", { name: "지원 담당" });
    expect(document.querySelector("output")?.textContent).toBe("1개 표시");
    await user.type(
      screen.getByRole("searchbox", { name: "이름으로 찾기" }),
      "없는 이름",
    );
    expect(
      await screen.findByText("검색어에 맞는 에이전트가 없습니다"),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "검색어 지우기" }));
    await screen.findByRole("link", { name: "결제 담당" });
    expect(picker.value).toBe("");
  });

  test("팀 목록을 읽지 못하면 팀 고르기 없이 목록만 보인다", async () => {
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () =>
        json(200, {
          items: [agentServer().detail().agent],
          next_cursor: null,
        }),
    });
    await screen.findByRole("link", { name: "결제 담당" });
    expect(screen.queryByRole("combobox", { name: "팀" })).toBeNull();
  });

  /** The agent, switched on, as GET /v1/agents?include=summary lists it. */
  function withSummary(
    agent: ReturnType<ReturnType<typeof agentServer>["detail"]>["agent"],
    { running_count = 3, model = "claude-sonnet-5-5" } = {},
  ) {
    return {
      ...agent,
      active_release_id: crypto.randomUUID(),
      activation_revision: 0,
      activation: "active" as const,
      updated_at: "2026-12-02T00:30:00.000Z",
      summary: {
        version: {
          version_no: 1,
          role: null,
          instructions: null,
          mcp_servers: [],
        },
        connection_id: CONNECTION,
        release_label: "2026-12-02_09:30:00",
        release_model: model,
        admins: [],
        needs_input_count: 0,
        parked_wait_count: 0,
        slack_action: null,
        pending_channel_count: 0,
        running_count,
        engine: "claude_agent_sdk" as const,
        channels: [],
      },
    };
  }

  test("일시 정지·보관된 에이전트도 아직 도는 세션 수를 보이고, 초안만 대시다", async () => {
    const base = agentServer().detail().agent;
    const named = (name: string) => ({
      ...base,
      id: crypto.randomUUID(),
      slug: name,
      name,
    });
    const held = {
      ...withSummary(named("held"), { running_count: 2 }),
      status: "paused" as const,
      activation: "inactive" as const,
    };
    const old = {
      ...withSummary(named("old"), { running_count: 1 }),
      status: "archived" as const,
      activation: "inactive" as const,
    };
    const draft = {
      ...withSummary(named("draft")),
      active_release_id: null,
      activation_revision: -1,
      activation: "draft" as const,
    };
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () =>
        json(200, { items: [held, old, draft], next_cursor: null }),
    });
    await screen.findByRole("link", { name: "held" });
    expect(cellsOf("held")[3]).toBe("진행 중 2 · 답변 대기 0");
    expect(cellsOf("old")[3]).toBe("진행 중 1 · 답변 대기 0");
    expect(cellsOf("draft")[3]).toBe("—없음");
  });

  test("관리하는 에이전트 탭도 전체 탭과 같은 지금·모델·릴리스를 보인다", async () => {
    const base = agentServer().detail().agent;
    const second = {
      ...base,
      id: crypto.randomUUID(),
      slug: "second",
      name: "두 번째",
    };
    const { api } = renderAt("/agents", {
      ...meOk,
      // The list API's order differs from the administered list's.
      "GET /v1/agents": () =>
        json(200, {
          // Different summaries, so a merge by position instead of id shows.
          items: [
            withSummary(second, {
              running_count: 1,
              model: "claude-haiku-5-5",
            }),
            withSummary(base),
          ],
          next_cursor: null,
        }),
      // As the server answers it: the agents alone, no summary.
      "GET /v1/administered-agents": () => json(200, { items: [base, second] }),
    });
    const names = () =>
      [
        ...screen
          .getByRole("table")
          .querySelectorAll("tbody tr a[href^='/agents/']"),
      ].map((link) => link.textContent);
    const columns = async (name = "결제 담당") => {
      await screen.findByRole("link", { name });
      const cells = cellsOf(name);
      return [cells[3], cells[5], cells[6]];
    };
    const all = await columns();
    expect(all).toEqual([
      "진행 중 3 · 답변 대기 0",
      "claude-sonnet-5-5",
      "12월 2일",
    ]);
    const allSecond = await columns("두 번째");
    expect(allSecond).toEqual([
      "진행 중 1 · 답변 대기 0",
      "claude-haiku-5-5",
      "12월 2일",
    ]);
    await showList(await setupUser(), "관리하는 에이전트 2");
    await waitFor(async () => expect(await columns()).toEqual(all));
    expect(await columns("두 번째")).toEqual(allSecond);
    // In the administered list's order, whatever order the summaries came in.
    expect(names()).toEqual(["결제 담당", "두 번째"]);
    // Read by id with summaries, as the all tab's items carry them.
    const byId = api.calls.find(
      (call) =>
        call.path === "/v1/agents" &&
        new URLSearchParams(call.search).has("ids"),
    );
    const sent = new URLSearchParams(byId?.search);
    expect(sent.get("ids")?.split(",").sort()).toEqual(
      [base.id, second.id].sort(),
    );
    expect(sent.get("include")).toBe("summary");
  });

  test("관리하는 에이전트의 요약을 읽지 못하면 빈 값 대신 실패와 다시 시도를 보인다", async () => {
    const base = agentServer().detail().agent;
    let failing = true;
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": (request) =>
        new URL(request.url).searchParams.has("ids") && failing
          ? apiError(500, "INTERNAL", "down")
          : json(200, { items: [withSummary(base)], next_cursor: null }),
      "GET /v1/administered-agents": () => json(200, { items: [base] }),
    });
    const user = await setupUser();
    await showList(user, "관리하는 에이전트 1");
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByRole("link", { name: "결제 담당" }) === null).toBe(
      true,
    );
    failing = false;
    await user.click(retry);
    await screen.findByRole("link", { name: "결제 담당" });
    // Recovered with the summary, not dashes.
    expect(cellsOf("결제 담당")[5]).toBe("claude-sonnet-5-5");
  });

  test("관리하는 에이전트가 서버 상한만큼 오면 일부만 보인다고 알리고, 개수는 서버가 센 값이다", async () => {
    const base = agentServer().detail().agent;
    const items = Array.from({ length: 200 }, (_, n) => ({
      ...base,
      id: crypto.randomUUID(),
      slug: `agent-${n}`,
      name: `에이전트 ${n}`,
    }));
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: [base], next_cursor: null }),
      "GET /v1/administered-agents": () => json(200, { items }),
      "GET /v1/agents/counts": () =>
        json(200, {
          counts: {
            all: 1,
            administered: 250,
            active: 0,
            draft: 1,
            inactive: 0,
            ownerless: 0,
          },
        }),
    });
    await showList(await setupUser(), "관리하는 에이전트 250");
    expect(await screen.findByText("처음 200개만 보입니다.")).toBeDefined();
  });
});

describe("에이전트 목록 페이지", () => {
  beforeEach(() => localStorage.clear());

  const base = agentServer().detail().agent;
  /** Agents named "에이전트 1".."에이전트 count", as the list API holds them. */
  const many = (count: number) =>
    Array.from({ length: count }, (_, n) => ({
      ...base,
      id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
      slug: `agent-${n + 1}`,
      name: `에이전트 ${n + 1}`,
    }));
  /** GET /v1/agents over `agents`: q, ids, limit (default 50) and cursor. */
  const agentsRoute =
    (agents: ReturnType<typeof many>) => (request: Request) => {
      const params = new URL(request.url).searchParams;
      const ids = params.get("ids")?.split(",");
      const q = params.get("q");
      const matched = agents.filter(
        (agent) =>
          (!ids || ids.includes(agent.id)) && (!q || agent.name.includes(q)),
      );
      const limit = Number(params.get("limit") ?? 50);
      const from = Number(params.get("cursor")?.slice(1) ?? 0);
      const to = from + limit;
      return json(200, {
        items: matched.slice(from, to),
        next_cursor: to < matched.length ? `c${to}` : null,
      });
    };
  const counted = (all: number, administered = 0, ownerless = 0) => ({
    "GET /v1/agents/counts": () =>
      json(200, {
        counts: {
          all,
          administered,
          active: 0,
          draft: all,
          inactive: 0,
          ownerless,
        },
      }),
  });
  const listedNames = () =>
    [
      ...screen
        .getByRole("table")
        .querySelectorAll("tbody tr a[href^='/agents/']"),
    ].map((link) => link.textContent);
  const nav = () => screen.queryByRole("navigation", { name: "페이지 이동" });
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, n) => `에이전트 ${from + n}`);

  test("전체 탭은 한 페이지에 15개씩 읽어 보이고, 이전·다음과 주소의 page로 오간다", async () => {
    const user = await setupUser();
    const { api, history } = renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": agentsRoute(many(40)),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
      ...counted(40),
    });
    await screen.findByRole("link", { name: "에이전트 15" });
    expect(listedNames()).toEqual(range(1, 15));
    expect(screen.getByText("40개 가운데 1–15")).toBeDefined();
    expect(
      screen
        .getByRole("button", { name: "1페이지" })
        .getAttribute("aria-current"),
    ).toBe("page");

    await user.click(screen.getByRole("button", { name: "다음 페이지" }));
    await screen.findByRole("link", { name: "에이전트 30" });
    expect(listedNames()).toEqual(range(16, 30));
    expect(history.location.search).toBe("?page=2");
    expect(screen.getByText("40개 가운데 16–30")).toBeDefined();

    await user.click(screen.getByRole("button", { name: "3페이지" }));
    await screen.findByRole("link", { name: "에이전트 40" });
    expect(listedNames()).toEqual(range(31, 40));
    expect(history.location.search).toBe("?page=3");

    await user.click(screen.getByRole("button", { name: "이전 페이지" }));
    await screen.findByRole("link", { name: "에이전트 16" });
    expect(history.location.search).toBe("?page=2");
    // Each page is its own history entry.
    act(() => history.back());
    await screen.findByRole("link", { name: "에이전트 31" });
    expect(history.location.search).toBe("?page=3");

    const reads = api.calls.filter((call) => call.path === "/v1/agents");
    expect(
      reads.every(
        (call) => new URLSearchParams(call.search).get("limit") === "15",
      ),
    ).toBe(true);
    expect(
      reads.map((call) => new URLSearchParams(call.search).get("cursor")),
    ).toEqual([null, "c15", "c30"]);
  });

  test("한 페이지에 다 들어가면 페이지 이동을 보이지 않는다", async () => {
    const { api } = renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": agentsRoute(many(15)),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
      ...counted(15),
    });
    await screen.findByRole("link", { name: "에이전트 15" });
    expect(listedNames()).toHaveLength(15);
    expect(nav()).toBeNull();
    // Read at the page size: fifteen rows, and nothing past them.
    expect(
      api.calls
        .filter((call) => call.path === "/v1/agents")
        .map((call) => call.search),
    ).toEqual(["?include=summary&limit=15"]);
  });

  test("주소의 page가 끝을 넘으면 마지막 페이지로 옮긴다", async () => {
    const { history } = renderAt("/agents?page=9", {
      ...meOk,
      "GET /v1/agents": agentsRoute(many(20)),
      "GET /v1/administered-agents": () => json(200, { items: [] }),
      ...counted(20),
    });
    await screen.findByRole("link", { name: "에이전트 20" });
    expect(listedNames()).toEqual(range(16, 20));
    await waitFor(() => expect(history.location.search).toBe("?page=2"));
  });

  test("검색이나 탭을 바꾸면 첫 페이지로 돌아간다", async () => {
    const user = await setupUser();
    const agents = many(40);
    const { history } = renderAt("/agents?page=2", {
      ...meOk,
      "GET /v1/agents": agentsRoute(agents),
      "GET /v1/administered-agents": () =>
        json(200, { items: agents.slice(0, 20) }),
      ...counted(40, 20),
    });
    await screen.findByRole("link", { name: "에이전트 16" });
    await user.type(
      screen.getByRole("searchbox", { name: "이름으로 찾기" }),
      "에이전트 1",
    );
    await waitFor(() => expect(history.location.search).toBe(""));
    // "에이전트 1" and 10–19: eleven, so one page and no page links.
    await waitFor(
      () => expect(listedNames()).toEqual(["에이전트 1", ...range(10, 19)]),
      { timeout: 3000 },
    );
    expect(nav()).toBeNull();

    await user.clear(screen.getByRole("searchbox", { name: "이름으로 찾기" }));
    await screen.findByRole("link", { name: "에이전트 15" }, { timeout: 3000 });
    await user.click(screen.getByRole("button", { name: "다음 페이지" }));
    await screen.findByRole("link", { name: "에이전트 30" });
    expect(history.location.search).toBe("?page=2");
    await showList(user, "관리하는 에이전트 20");
    await waitFor(() => expect(history.location.search).toBe(""));
    await waitFor(() => expect(listedNames()).toEqual(range(1, 15)));
  });

  test("관리하는 에이전트 탭은 받은 목록을 15개씩 나눠 보인다", async () => {
    const user = await setupUser();
    const agents = many(20);
    const { history } = renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": agentsRoute(agents),
      "GET /v1/administered-agents": () => json(200, { items: agents }),
      ...counted(20, 20),
    });
    await showList(user, "관리하는 에이전트 20");
    await waitFor(() => expect(listedNames()).toEqual(range(1, 15)));
    expect(screen.getByText("20개 가운데 1–15")).toBeDefined();
    await user.click(screen.getByRole("button", { name: "다음 페이지" }));
    await waitFor(() => expect(listedNames()).toEqual(range(16, 20)));
    expect(history.location.search).toBe("?page=2");
    expect(screen.getByText("20개 가운데 16–20")).toBeDefined();
  });
});

describe("Slack 조치 링크", () => {
  beforeEach(() => localStorage.clear());

  // Each step, then channels waiting for the reader's approval, apart from a
  // step or alone.
  const ACTIONS = [
    ["events_failed", 0, "이벤트 주소 등록 실패"],
    ["events_unverified", 0, "이벤트 주소 확인 대기"],
    ["install", 0, "앱 설치 대기"],
    ["reinstall", 0, "다시 설치 필요"],
    ["home_unset", 0, "홈 채널 지정 필요"],
    [null, 0, null],
    ["home_unset", 2, "홈 채널 지정 필요, 채널 승인 대기"],
    [null, 1, "채널 승인 대기"],
    ["managing_channel_unset", 0, "관리 채널 지정 필요"],
    ["managing_channel_invite_needed", 0, "관리 채널에 앱 초대 필요"],
  ] as const;

  function listed() {
    const base = agentServer().detail().agent;
    return ACTIONS.map(([action, pending], n) => ({
      ...base,
      id: `5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8${n}`,
      slug: `agent-${n}`,
      name: `에이전트 ${n}`,
      summary: {
        version: {
          version_no: 1,
          role: null,
          instructions: null,
          mcp_servers: [],
        },
        connection_id: null,
        release_label: null,
        release_model: null,
        admins: [],
        needs_input_count: 0,
        running_count: 0,
        parked_wait_count: 0,
        slack_action: action,
        pending_channel_count: pending,
        engine: null,
        channels: [],
      },
    }));
  }

  // The link in the row's state cell, if any: a phone, which has no such cell,
  // gets it in the line under the name.
  const slackLinkOf = (name: string) =>
    rowOf(name)
      .querySelectorAll("td")[2]
      ?.querySelector<HTMLAnchorElement>("a[data-slot='slack-action']") ?? null;

  test("경고 표시는 이름 옆이 아니라 상태 칸에 있고, 폰에서는 이름 아래 줄의 상태 옆에 있다", async () => {
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: listed(), next_cursor: null }),
    });
    await screen.findByRole("link", { name: "에이전트 0" });
    const marks = rowOf("에이전트 0").querySelectorAll(
      "a[data-slot='slack-action']",
    );
    expect(marks).toHaveLength(2);
    expect(marks[0]?.closest("[data-slot=table-summary]") === null).toBe(false);
    expect(marks[1] === slackLinkOf("에이전트 0")).toBe(true);
    for (const mark of marks)
      expect(mark.previousElementSibling?.getAttribute("data-slot")).toBe(
        "status-text",
      );
  });

  test("조치가 필요한 행에만 경고 표시를 이유와 함께 단다: 관리 채널은 담당 팀 화면으로, 나머지는 에이전트의 Slack 탭으로 간다", async () => {
    const agents = listed();
    renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
    });
    await screen.findByRole("link", { name: "에이전트 0" });
    // The warning mark's note holds the reason in words.
    ACTIONS.forEach(([action, , reason], n) => {
      const link = slackLinkOf(`에이전트 ${n}`);
      if (reason === null) {
        expect(link === null).toBe(true);
        return;
      }
      expect(link?.getAttribute("aria-label")).toBe("Slack 조치 필요");
      expect(link?.dataset.slot).toBe("slack-action");
      expect(
        document.getElementById(link?.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBe(`Slack 조치 필요: ${reason}`);
      expect(link?.getAttribute("href")).toBe(
        action === "managing_channel_unset"
          ? `/members/teams/${agents[n]?.managing_team_id}`
          : `/agents/${agents[n]?.id}?tab=slack`,
      );
    });
  });

  test("옛 화면이 모르는 새 Slack 조치 값의 행도 깨지지 않고 일반 문구로 이유를 적는다", async () => {
    const [known] = listed();
    const agent = {
      ...known,
      summary: { ...known?.summary, slack_action: "some_future_action" },
    };
    // Production only warns on an answer outside the contract; strict mode
    // would refuse the value before the page ever saw it.
    renderAt(
      "/agents",
      {
        ...meOk,
        "GET /v1/agents": () =>
          json(200, { items: [agent], next_cursor: null }),
      },
      "ko",
      "warn",
    );
    await screen.findByRole("link", { name: "에이전트 0" });
    const link = slackLinkOf("에이전트 0");
    expect(
      document.getElementById(link?.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("Slack 조치 필요: 설정 확인 필요");
  });

  test("행의 Slack 경고 표시는 Tab으로 닿으면 이유를 열고, 누르면 Slack 탭으로 간다", async () => {
    const user = await setupUser();
    const agents = listed();
    const { history } = renderAt("/agents", {
      ...meOk,
      "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
    });
    await screen.findByRole("link", { name: "에이전트 0" });
    const mark = slackLinkOf("에이전트 0") as HTMLAnchorElement;
    // The row's name link comes first, then its mark; no CSS here, so the
    // phone's own mark is a stop between them.
    screen.getByRole("link", { name: "에이전트 0" }).focus();
    await user.tab();
    await user.tab();
    expect(document.activeElement === mark).toBe(true);
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="popover-content"]')?.textContent,
      ).toBe("Slack 조치 필요: 이벤트 주소 등록 실패"),
    );
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(history.location.href).toBe(`/agents/${agents[0]?.id}?tab=slack`),
    );
  });
});

describe("목록을 볼 수 없는 구성원", () => {
  const member = {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () =>
      apiError(403, "FORBIDDEN", "This principal does not hold agent.manage"),
  };

  test("관리자로 지정된 에이전트는 목록 안내 아래에서 상세로 잇는다", async () => {
    const agent = agentServer().detail().agent;
    renderAt("/agents", {
      ...member,
      "GET /v1/administered-agents": () => json(200, { items: [agent] }),
    });
    const section = (
      await screen.findByRole("heading", { name: "내가 관리하는 에이전트" })
    ).closest("section") as HTMLElement;
    expect(
      within(section)
        .getByRole("link", { name: "결제 담당" })
        .getAttribute("href"),
    ).toBe(DETAIL);
    expect(
      screen.getByText(/전체 에이전트 목록은 어드민만 봅니다/),
    ).toBeDefined();
  });

  test("관리하는 에이전트가 없으면 없다고 적는다", async () => {
    renderAt("/agents", {
      ...member,
      "GET /v1/administered-agents": () => json(200, { items: [] }),
    });
    expect(
      await screen.findByText("아직 관리자로 지정된 에이전트가 없습니다."),
    ).toBeDefined();
  });
});

describe("찾을 수 없는 에이전트", () => {
  test.each([
    ["없는 id(404)", me(), 404, "NOT_FOUND", "Agent not found"],
    [
      "볼 수 없는 구성원(403)",
      memberMe(),
      403,
      "FORBIDDEN",
      "This principal does not hold agent.manage",
    ],
  ] as const)(
    "%s는 제목과 목록 링크가 있는 찾을 수 없음 화면이다",
    async (_label, who, status, code, message) => {
      renderAt("/agents/missing", {
        "GET /v1/auth/me": () => json(200, who),
        "GET /v1/agents/missing": () => apiError(status, code, message),
        "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
      });
      expect(
        await screen.findByRole("heading", {
          name: "에이전트를 찾을 수 없습니다",
        }),
      ).toBeDefined();
      expect(
        screen
          .getByRole("link", { name: "에이전트 목록으로" })
          .getAttribute("href"),
      ).toBe("/agents");
      expect(document.body.textContent).not.toContain(message);
      expect(screen.queryByText("이 화면을 볼 권한이 없습니다")).toBeNull();
      // The screen's own link is the way back; no trail doubles it.
      expect(screen.queryByRole("navigation", { name: "위치" })).toBeNull();
    },
  );
});

describe("새 에이전트", () => {
  test("이름부터 채널 연결까지 만들고 Slack 연결은 나중에 할 수 있다", async () => {
    const server = agentServer();
    const { api } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
      ...previewSession(),
      [`GET /v1/agents/${AGENT_ID}/slack/app`]: () =>
        json(200, {
          slack_app: null,
          event_url: null,
          events: { state: "pending", checked_at: null, url: null },
          manifest_sync: null,
          reauthorization: null,
          missing_features: [],
          warnings: [],
          config_token: "active",
        }),
      [`GET /v1/agents/${AGENT_ID}/identities`]: () => json(200, { items: [] }),
    });
    const user = await setupUser();
    await atStep("이름");
    await user.type(await screen.findByLabelText("이름"), "결제 담당");
    await user.type(screen.getByLabelText("식별자"), "billing");
    expect(
      screen.getByText(
        "목록과 상세 화면에 보입니다. 모델에게는 전해지지 않습니다.",
      ),
    ).toBeDefined();
    await user.type(screen.getByLabelText("설명 (선택)"), ` ${DESCRIPTION} `);
    await user.click(screen.getByRole("button", { name: "다음" }));

    await atStep("하는 일");
    expect(
      screen.getByRole("button", { name: /^이름\s*, 완료$/ }),
    ).toBeDefined();
    // How the agent works is written later, in its settings tab.
    expect(screen.queryByLabelText("역할")).toBeNull();
    expect(screen.queryByLabelText("에이전트 지시문")).toBeNull();
    const model = screen.getByLabelText("모델") as HTMLSelectElement;
    expect(model.getAttribute("data-slot")).toBe("native-select");
    expect(model.value).toBe("");
    expect([...model.options].map((option) => option.textContent)).toEqual([
      "모델을 고르세요",
      "claude-haiku-5",
      "claude-sonnet-5",
    ]);
    await user.selectOptions(model, CARD.model);
    expect(screen.queryByRole("textbox", { name: /도구/ })).toBeNull();
    // The first connection listed until another is picked.
    expect(
      (screen.getByLabelText("모델 연결") as HTMLSelectElement).value,
    ).toBe(CONNECTION);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "릴리스 만들기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "에이전트 켜기" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));

    await atStep("시험");
    expect(posted(api, "/v1/agents")).toEqual({
      slug: "billing",
      name: "결제 담당",
      description: DESCRIPTION,
      managing_team_id: TEAM_ID,
      card: {
        ...CARD,
        // A new card follows the person's language until a language is chosen.
        language: "follow-user",
        capabilities: { mcp: null },
      },
      // Left as it was: an agent starts with a budget of 0.
      monthly_budget_usd: 0,
      connection_id: CONNECTION,
      activate: false,
    });
    expect(server.releases).toHaveLength(1);
    expect(server.detail().agent.active_release_id).toBeNull();
    expect(
      api.calls.some(
        (c) => c.path.endsWith("/releases") || c.path.endsWith("/activate"),
      ),
    ).toBe(false);
    expect(
      screen.getByText(
        "아직 게시하지 않았습니다. 이 에이전트의 관리자와 워크스페이스 관리자만 이 에이전트를 봅니다.",
      ),
    ).toBeDefined();
    // Channels open once the agent is published.
    expect(
      (screen.getByRole("button", { name: /^채널 연결/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await user.type(
      screen.getByLabelText("보낼 메시지"),
      "환불 문의에 답해 봐",
    );
    await user.click(screen.getByRole("button", { name: "보내기" }));
    const session = await screen.findByRole("link", { name: "세션 열기" });
    expect(session.getAttribute("href")).toBe(`/sessions/${PREVIEW_SESSION}`);
    expect(posted(api, "/v1/sessions")).toEqual({
      agent_release_id: server.releases[0]?.id ?? "missing",
      message: "환불 문의에 답해 봐",
      preview: true,
    });
    // The next message goes to the same session.
    await user.type(screen.getByLabelText("보낼 메시지"), "한 번 더");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(
        posted(api, `/v1/sessions/${PREVIEW_SESSION}/messages`),
      ).toMatchObject({ message: "한 번 더" }),
    );
    expect(
      api.calls.filter((c) => c.method === "POST" && c.path === "/v1/sessions"),
    ).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "게시" }));
    const confirm = await screen.findByRole("dialog");
    expect(
      within(confirm).getByText(
        "게시하면 담당 팀 재무이(가) 이 에이전트를 쓸 수 있습니다.",
      ),
    ).toBeDefined();
    await user.click(await publishIn(within(confirm)));
    await atStep("채널 연결");
    expect(posted(api, `/v1/agents/${AGENT_ID}/activate`)).toEqual({
      release_id: server.releases[0]?.id ?? "missing",
      expected_revision: -1,
    });
    expect(server.detail().agent.active_release_id).toBe(
      server.releases[0]?.id ?? "missing",
    );
    expect(
      await screen.findByText(
        "결제 담당을(를) 게시했습니다. 이제 담당 팀 재무이(가) 이 에이전트를 씁니다.",
      ),
    ).toBeDefined();
    expect(
      await screen.findByRole("button", { name: "Slack 앱 만들고 설치" }),
    ).toBeDefined();
    expect(
      screen.getByRole("link", { name: "나중에 하기" }).getAttribute("href"),
    ).toBe(DETAIL);
  });

  test("고른 연결이 카드 모델을 제공하지 않으면 이유를 알리고 저장하지 못한다", async () => {
    const server = agentServer();
    const { api } = renderAt("/agents/new", { ...meOk, ...server.routes });
    const user = await setupUser();
    await toJobStep(user);
    await pickModel(user);
    await user.selectOptions(await connectionSelect(), "anthropic-fast");
    expect(
      await screen.findByText("고른 연결은 이 모델을 제공하지 않습니다"),
    ).toBeDefined();
    const save = screen.getByRole("button", {
      name: "저장하고 시험하기",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(posted(api, "/v1/agents")).toBeUndefined();
  });

  test("다른 연결을 골라 저장하면 그 연결로 릴리스한다", async () => {
    const server = agentServer();
    const { api } = renderAt("/agents/new", { ...meOk, ...server.routes });
    const user = await setupUser();
    await toJobStep(user);
    await user.selectOptions(await connectionSelect(), "anthropic-fast");
    await user.selectOptions(
      await screen.findByLabelText("모델"),
      "claude-haiku-5",
    );
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      (posted(api, "/v1/agents") as { connection_id: string }).connection_id,
    ).toBe("anthropic-fast");
    expect(server.releases[0]?.connection_id).toBe("anthropic-fast");
  });

  test("이 탭에서 다른 사람이 로그인하면 앞사람이 적던 흐름을 이어 보이지 않고 처음부터 연다", async () => {
    const MATE_ID = "7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b";
    const mate = {
      ...me(),
      principal: { ...me().principal, id: MATE_ID },
      user: {
        id: MATE_ID,
        email: "mate@example.com",
        display_name: "Mate",
        locale: null,
      },
    };
    let who: "owner" | "mate" = "owner";
    const { services } = renderAt("/agents/new", {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, who === "owner" ? me() : mate),
    });
    const user = await setupUser();
    await toJobStep(user);
    who = "mate";
    await services.queryClient.refetchQueries({ queryKey: ["me"] });
    await screen.findByRole("button", { name: /^Mate · / });
    const name = (await screen.findByLabelText("이름")) as HTMLInputElement;
    expect(currentStep()).toBe("1이름");
    expect(name.value).toBe("");
    expect((screen.getByLabelText("식별자") as HTMLInputElement).value).toBe(
      "",
    );
  });

  test("식별자는 이름에서 채워지고, 고친 뒤에는 이름을 따라가지 않는다", async () => {
    renderAt("/agents/new", { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    const name = (await screen.findByLabelText("이름")) as HTMLInputElement;
    const slug = screen.getByLabelText("식별자") as HTMLInputElement;
    await user.type(name, "Refund Desk 2");
    expect(slug.value).toBe("refund-desk-2");
    await user.clear(slug);
    await user.type(slug, "refunds");
    await user.type(name, "b");
    expect(slug.value).toBe("refunds");
  });

  test("영문이 없는 이름은 식별자를 비워 두고, 빈 칸은 다음으로 넘기지 않는다", async () => {
    renderAt("/agents/new", { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    await user.type(await screen.findByLabelText("이름"), "결제 담당");
    const slug = screen.getByLabelText("식별자") as HTMLInputElement;
    expect(slug.value).toBe("");
    await user.click(screen.getByRole("button", { name: "다음" }));
    await waitFor(() => expect(slug.getAttribute("aria-invalid")).toBe("true"));
    expect(currentStep()).toBe("1이름");
  });

  test("시험 대화에서 내가 보낸 말은 오른쪽에 그린다", async () => {
    const at = "2026-11-02T00:00:00.000Z";
    const preview = previewSession();
    renderAt("/agents/new", {
      ...meOk,
      ...agentServer().routes,
      ...preview,
      [`GET /v1/sessions/${PREVIEW_SESSION}/turns`]: () =>
        json(200, {
          items: [
            {
              turn_id: "1",
              session_id: PREVIEW_SESSION,
              status: "completed",
              message: "환불 문의에 답해 봐",
              channel: "web",
              created_by: { user_id: USER_ID, display_name: "Owner" },
              slack_permalink: null,
              terminal_reason: null,
              checkpoint_revision: null,
              created_at: at,
              started_at: at,
              ended_at: at,
            },
          ],
          next_cursor: null,
        }),
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");
    await user.type(
      screen.getByLabelText("보낼 메시지"),
      "환불 문의에 답해 봐",
    );
    await user.click(screen.getByRole("button", { name: "보내기" }));
    const said = (await screen.findByText("환불 문의에 답해 봐")).closest(
      "[data-slot='chat-message']",
    );
    expect(said?.getAttribute("data-side")).toBe("self");
  });

  test("하는 일 칸이 비면 칸마다 이유를 보이고 아무것도 저장하지 않는다", async () => {
    const { api } = renderAt("/agents/new", {
      ...meOk,
      ...agentServer().routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await waitFor(() =>
      expect(screen.getByLabelText("모델").getAttribute("aria-invalid")).toBe(
        "true",
      ),
    );
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
    expect(currentStep()).toBe("2하는 일");
  });

  test("하는 일까지 마치고 나가면 에이전트는 목록에 초안으로 남는다", async () => {
    const server = agentServer();
    let saved = false;
    const { history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
      "GET /v1/agents": () =>
        json(200, {
          items: saved ? [server.detail().agent] : [],
          next_cursor: null,
        }),
      "POST /v1/agents": (request: Request) => {
        saved = true;
        return server.routes["POST /v1/agents"](request);
      },
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");

    await user.click(screen.getByRole("link", { name: "나중에 게시" }));
    await waitFor(() => expect(history.location.pathname).toBe(DETAIL));
    act(() => history.push("/agents"));
    const link = await screen.findByRole("link", { name: "결제 담당" });
    expect(stateOf(link)?.getAttribute("data-state")).toBe("draft");
    expect(stateOf(link)?.textContent).toBe("게시 전");
  });

  test("초안을 다시 저장해도 다른 곳에서 넣은 규칙은 그대로 남는다", async () => {
    const server = agentServer();
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");
    const first = server.versions[0] as (typeof server.versions)[number];
    const rules = [
      { id: "r1", text: " 환불은 사람에게 넘긴다 ", source: "user" as const },
    ];
    server.versions.push({
      ...first,
      id: "7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b",
      version_no: 2,
      card: { ...first.card, rules },
    });

    act(() => history.back());
    await atStep("하는 일");
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    const patch = api.calls.find((c) => c.method === "PATCH");
    const card = (patch?.body as { card: { rules?: unknown } }).card;
    expect(card.rules).toEqual(rules);
  });

  test("어드민은 만들 때 월 예산을 정하고, 저장한 초안의 예산만 고치면 예산만 바꿔 보낸다", async () => {
    const server = agentServer();
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
      [`PUT /v1/agents/${AGENT_ID}/budget-limit`]: () =>
        json(200, {
          agent_id: AGENT_ID,
          limit: { cost_usd: 70 },
          revision: "2",
          receipt_id: crypto.randomUUID(),
        }),
    });
    const user = await setupUser();
    await toJobStep(user);
    const field = () =>
      screen.getByLabelText<HTMLInputElement>("월 예산 (USD)");
    expect(field().value).toBe("0");
    screen.getByText(
      "0이면 누가 불러도 움직이지 않습니다. 나중에 설정에서 정해도 됩니다.",
    );
    await user.clear(field());
    await user.type(field(), "많이");
    await fillJob(user);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(posted(api, "/v1/agents")).toBeUndefined();

    await user.clear(field());
    await user.type(field(), "50");
    screen.getByText(
      "80%를 쓰면 스스로 하는 일이, 다 쓰면 모두 다음 달 1일까지 멈춥니다.",
    );
    await fillJob(user);
    await atStep("시험");
    expect(posted(api, "/v1/agents")).toMatchObject({ monthly_budget_usd: 50 });

    act(() => history.back());
    await atStep("하는 일");
    expect(field().value).toBe("50");
    await user.clear(field());
    await user.type(field(), "70");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      api.calls.filter((c) => c.method === "PUT").map((c) => c.body),
    ).toEqual([{ cost_usd: 70 }]);
  });

  test("어드민이 아니면 예산 칸 없이 0으로 시작한다고 알리고 예산을 보내지 않으며, 만든 뒤 누가 정하는지 보인다", async () => {
    const { api } = renderAt("/agents/new", {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...agentServer({
        awaitingBudget: () => ({ admins: ["정서윤"], more_admins: 0 }),
      }).routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    expect(screen.queryByLabelText("월 예산 (USD)") === null).toBe(true);
    screen.getByText(
      "예산은 워크스페이스 어드민만 정합니다. 만든 뒤 어드민이 예산을 정해야 움직입니다.",
    );
    await fillJob(user);
    await atStep("시험");
    expect(posted(api, "/v1/agents")).not.toHaveProperty("monthly_budget_usd");
    await waitFor(() =>
      expect(
        document.querySelector("[data-status=budget-zero]")?.textContent,
      ).toContain("워크스페이스 어드민(정서윤)이 예산을 정하면"),
    );
    // A preview calls the model too.
    expect(screen.queryByLabelText("보낼 메시지") === null).toBe(true);
  });

  test("초안을 저장한 뒤 뒤로 가서 고치면 새로 만들지 않고 그 초안을 고친다", async () => {
    const server = agentServer();
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");
    // Until it is published the saved agent can still be changed.
    expect(
      (
        screen.getByRole("button", {
          name: /^하는 일\s*, 완료$/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);

    act(() => history.back());
    await atStep("하는 일");
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      api.calls.filter((c) => c.method === "POST" && c.path === "/v1/agents"),
    ).toHaveLength(1);
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect((patch?.body as { card: { language: string } }).card.language).toBe(
      "en",
    );
    expect(patch?.body).toMatchObject({
      connection_id: CONNECTION,
      activate: false,
    });
    expect(server.detail().agent.active_release_id).toBeNull();
    expect(server.releases.at(-1)?.version_id).toBe(
      server.versions[1]?.id ?? "missing",
    );

    act(() => history.go(-2));
    await atStep("이름");
    expect((screen.getByLabelText("식별자") as HTMLInputElement).readOnly).toBe(
      true,
    );
  });

  test("나갔다가 뒤로 돌아와도 그 초안을 이어서 고치고 새로 만들지 않는다", async () => {
    const server = agentServer();
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");

    // Leaving unmounts the flow; coming back mounts a new one.
    await user.click(screen.getByRole("link", { name: "나중에 게시" }));
    await waitFor(() => expect(history.location.pathname).toBe(DETAIL));
    act(() => history.back());
    await atStep("시험");
    act(() => history.back());
    await atStep("하는 일");
    expect((screen.getByLabelText("모델") as HTMLSelectElement).value).toBe(
      CARD.model,
    );
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      api.calls.filter((c) => c.method === "POST" && c.path === "/v1/agents"),
    ).toHaveLength(1);
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(true);
    // The release goes to the version that save made, not the first one.
    expect(server.releases.at(-1)?.version_id).toBe(
      server.versions[1]?.id ?? "missing",
    );
  });

  test("고른 연결은 단계를 오가도 남고, 저장은 그 연결로 릴리스한다", async () => {
    const server = agentServer();
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await user.selectOptions(await connectionSelect(), "anthropic-fast");
    await user.selectOptions(
      await screen.findByLabelText("모델"),
      "claude-haiku-5",
    );
    act(() => history.back());
    await atStep("이름");
    await user.click(screen.getByRole("button", { name: "다음" }));
    await atStep("하는 일");
    expect((await connectionSelect()).value).toBe("anthropic-fast");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      (posted(api, "/v1/agents") as { connection_id: string }).connection_id,
    ).toBe("anthropic-fast");
  });

  test("첫 단계에서 나갔다 돌아와도 그 초안의 이름·식별자를 이어 간다", async () => {
    const server = agentServer();
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");

    act(() => history.go(-2));
    await atStep("이름");
    act(() => history.push("/agents"));
    await screen.findByRole("link", { name: "결제 담당" });
    act(() => history.back());
    await atStep("이름");
    const slug = screen.getByLabelText("식별자") as HTMLInputElement;
    expect(slug.value).toBe("billing");
    expect(slug.readOnly).toBe(true);
    expect((screen.getByLabelText("이름") as HTMLInputElement).value).toBe(
      "결제 담당",
    );
    await user.click(screen.getByRole("button", { name: "다음" }));
    await atStep("하는 일");
    expect((screen.getByLabelText("모델") as HTMLSelectElement).value).toBe(
      CARD.model,
    );
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      api.calls.filter((c) => c.method === "POST" && c.path === "/v1/agents"),
    ).toHaveLength(1);
  });

  test("저장한 초안의 설명을 이름 단계에서 고치면 그 초안의 설명만 바꾼다", async () => {
    const server = agentServer();
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await user.type(await screen.findByLabelText("이름"), "결제 담당");
    await user.type(screen.getByLabelText("식별자"), "billing");
    await user.type(screen.getByLabelText("설명 (선택)"), DESCRIPTION);
    await user.click(screen.getByRole("button", { name: "다음" }));
    await atStep("하는 일");
    await fillJob(user);
    await atStep("시험");
    expect(
      (posted(api, "/v1/agents") as { description?: string }).description,
    ).toBe(DESCRIPTION);

    act(() => history.go(-2));
    await atStep("이름");
    const description = screen.getByLabelText(
      "설명 (선택)",
    ) as HTMLTextAreaElement;
    expect(description.value).toBe(DESCRIPTION);
    await user.clear(description);
    await user.click(screen.getByRole("button", { name: "다음" }));
    await atStep("하는 일");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    const patch = api.calls.find((c) => c.method === "PATCH")?.body as {
      name?: string;
      description?: string;
    };
    expect(patch.description).toBe("");
    expect("name" in patch).toBe(false);
    expect(server.detail().agent.description).toBe("");
  });

  test("Stepper로 앞 단계에 돌아가면 그 단계 제목이 포커스를 받는다", async () => {
    renderAt("/agents/new", { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    await toJobStep(user);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("하는 일"),
    );
    await user.click(screen.getByRole("button", { name: /^이름\s*, 완료$/ }));
    await atStep("이름");
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
    expect(document.activeElement?.textContent).toBe("이름");
  });

  test("이름 단계 카드는 칸 이름과 겹치는 제목을 보이지 않고, 제목은 읽는 이에게 남는다", async () => {
    renderAt("/agents/new", { ...meOk, ...agentServer().routes });
    await atStep("이름");
    const field = await screen.findByLabelText("이름");
    const heading = screen.getByRole("heading", { name: "이름" });
    expect(heading.classList.contains("sr-only")).toBe(true);
    expect(heading.closest("form") === field.closest("form")).toBe(true);
    // The next step's heading has no field saying the same, so it shows.
    const user = await setupUser();
    await toJobStep(user);
    const job = await screen.findByRole("heading", { name: "하는 일" });
    expect(job.classList.contains("sr-only")).toBe(false);
  });

  test("거부된 초안 저장은 서버 이유를 한 줄로 보이고 그 단계에 머문다", async () => {
    renderAt("/agents/new", {
      ...meOk,
      ...agentServer().routes,
      "POST /v1/agents": () =>
        apiError(409, "ALREADY_EXISTS", "slug billing is taken"),
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 식별자는 다른 에이전트가 이미 씁니다. '이름' 단계로 돌아가 식별자를 바꾸세요.",
    );
    expect(currentStep()).toBe("2하는 일");
  });

  test("카드의 금지 목록에 든 MCP 도구로 거절되면 도구별 차단으로 가라는 문구를 보인다", async () => {
    renderAt("/agents/new", {
      ...meOk,
      ...agentServer().routes,
      "POST /v1/agents": () =>
        apiError(
          400,
          "BAD_REQUEST",
          "Request body is invalid",
          false,
          FORBIDDEN_ISSUE("card_forbidden_mcp"),
        ),
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "MCP 도구는 카드에서 막을 수 없습니다. 설정 > MCP 서버에서 서버를 열고 '도구 권한'에서 도구마다 차단하세요.",
    );
    expect(currentStep()).toBe("2하는 일");
  });

  test("모델 목록을 읽는 동안과 못 읽었을 때는 이유를 보이고 만들지 못하게 한다", async () => {
    let fail: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      fail = resolve;
    });
    renderAt("/agents/new", {
      ...meOk,
      ...agentServer().routes,
      "GET /v1/connections": async () => {
        await gate;
        return apiError(
          503,
          "BACKEND_UNAVAILABLE",
          "The catalog cannot be read",
        );
      },
    });
    await toJobStep(await setupUser());
    const create = () =>
      screen.getByRole("button", {
        name: "저장하고 시험하기",
      }) as HTMLButtonElement;
    // The model select's slot waits as a skeleton that names what it waits for.
    expect(
      (await screen.findByText(/모델 목록을 불러오는 중/)).closest(
        "output[aria-busy=true]",
      ),
    ).not.toBeNull();
    expect(create().disabled).toBe(true);
    fail();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "모델 목록을 불러오지 못해 저장할 수 없습니다",
    );
    expect(screen.queryByLabelText("모델")).toBeNull();
    expect(create().disabled).toBe(true);
  });
});

describe("새 에이전트: 첫 릴리스", () => {
  test("첫 릴리스가 거절되면 저장한 에이전트에 이유를 보이고, 다시 저장하면 같은 에이전트를 고쳐 릴리스한다", async () => {
    const server = agentServer();
    const create = server.routes["POST /v1/agents"];
    const { api } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
      "POST /v1/agents": async (request: Request) => {
        const body = (await request.json()) as Record<string, unknown>;
        return create(
          new Request("https://console.test/", {
            method: "POST",
            body: JSON.stringify({
              ...body,
              connection_id: "connection_gone",
            }),
          }),
        );
      },
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "에이전트는 저장했지만 첫 설정을 만들지 못했습니다: 켜진 연결이 아닙니다. 저장을 다시 누르면 같은 에이전트를 고쳐 다시 시도합니다.",
    );
    expect(currentStep()).toBe("2하는 일");
    expect(server.detail().agent.active_release_id).toBeNull();

    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      api.calls.filter((c) => c.method === "POST" && c.path === "/v1/agents"),
    ).toHaveLength(1);
    const patches = api.calls.filter((c) => c.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0]?.body).toMatchObject({
      connection_id: CONNECTION,
      activate: false,
    });
    expect(server.releases).toHaveLength(1);
    expect(server.detail().agent.active_release_id).toBeNull();
  });

  test("연결 칸은 하나이고 연결마다 id와 종류로 보인다", async () => {
    const server = agentServer();
    renderAt("/agents/new", { ...meOk, ...server.routes });
    const user = await setupUser();
    await toJobStep(user);
    await pickModel(user);
    const select = await connectionSelect();
    expect(screen.getAllByLabelText("모델 연결")).toHaveLength(1);
    expect([...select.options].map((option) => option.textContent)).toEqual(
      CONNECTIONS.map((connection) => `${connection.id} · anthropic`),
    );
    expect(screen.queryByLabelText("저장소")).toBeNull();
  });
});

describe("게시 전 에이전트", () => {
  const slackRoutes = {
    [`GET /v1/agents/${AGENT_ID}/slack/app`]: () =>
      json(200, {
        slack_app: null,
        event_url: null,
        events: { state: "pending", checked_at: null, url: null },
        manifest_sync: null,
        reauthorization: null,
        missing_features: [],
        warnings: [],
        config_token: null,
      }),
    [`GET /v1/agents/${AGENT_ID}/identities`]: () => json(200, { items: [] }),
  };

  /** Tab until `target` holds focus; fails if the tab order never reaches it. */
  async function tabTo(user: User, target: HTMLElement) {
    for (let i = 0; i < 120 && document.activeElement !== target; i++)
      await user.tab();
    expect(document.activeElement === target).toBe(true);
  }

  /** A saved release the agent has not turned on. */
  async function saveOnly(
    server: ReturnType<typeof agentServer>,
    card: typeof CARD,
  ) {
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card,
          connection_id: CONNECTION,
          activate: false,
        }),
      }),
    );
  }

  test("새 에이전트는 키보드만으로 저장·시험·게시까지 간다", async () => {
    const server = agentServer();
    const { api } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
      ...previewSession(),
      ...slackRoutes,
    });
    const user = await setupUser();
    await atStep("이름");
    await tabTo(user, await screen.findByLabelText("이름"));
    await user.keyboard("Billing Desk");
    await tabTo(user, screen.getByLabelText("식별자"));
    expect((document.activeElement as HTMLInputElement).value).toBe(
      "billing-desk",
    );
    await tabTo(user, screen.getByRole("button", { name: "다음" }));
    await user.keyboard("{Enter}");

    await atStep("하는 일");
    // The step's heading takes the keyboard, not the page top.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("하는 일"),
    );
    const model = screen.getByLabelText("모델") as HTMLSelectElement;
    await tabTo(user, model);
    // happy-dom's select has no arrow-key list; the focused select is picked.
    await user.selectOptions(model, CARD.model);
    await tabTo(
      user,
      screen.getByRole("button", { name: "저장하고 시험하기" }),
    );
    await user.keyboard("{Enter}");

    await atStep("시험");
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain("시험"),
    );
    await tabTo(user, screen.getByLabelText("보낼 메시지"));
    await user.keyboard("안녕");
    await tabTo(user, screen.getByRole("button", { name: "보내기" }));
    await user.keyboard("{Enter}");
    await screen.findByRole("link", { name: "세션 열기" });
    expect(posted(api, "/v1/sessions")).toMatchObject({ preview: true });

    await tabTo(user, screen.getByRole("button", { name: "게시" }));
    await user.keyboard("{Enter}");
    const confirm = await screen.findByRole("dialog");
    await tabTo(user, await publishIn(within(confirm)));
    await user.keyboard("{Enter}");
    await atStep("채널 연결");
    expect(server.detail().agent.active_release_id).toBe(
      server.releases[0]?.id ?? "missing",
    );
  });

  const unchangedAt = (
    server: ReturnType<typeof agentServer>,
    versionId: string,
  ) =>
    json(200, {
      ...server.detail(),
      release: {
        status: "unchanged",
        reason: null,
        release_id: null,
        version_id: versionId,
      },
    });

  test("다시 저장해 바뀐 것이 없다고 하면 그 버전의 릴리스를 미리 써 본다", async () => {
    const server = agentServer();
    const patch = server.routes[`PATCH /v1/agents/${AGENT_ID}`];
    let unchanged = false;
    const { api, history } = renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
      ...previewSession(),
      [`PATCH /v1/agents/${AGENT_ID}`]: (request: Request) =>
        unchanged ? unchangedAt(server, SECOND_VERSION) : patch(request),
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");
    // Another admin saved, as a release of its own, what this screen saves.
    const first = server.versions[0] as (typeof server.versions)[number];
    server.versions.push({
      ...first,
      id: SECOND_VERSION,
      version_no: 2,
      content_sha256: "f".repeat(64),
    });
    server.releases.push(
      releaseFixture(5, { id: "rel-other", versionId: SECOND_VERSION }),
    );
    unchanged = true;
    act(() => history.back());
    await atStep("하는 일");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    await user.type(screen.getByLabelText("보낼 메시지"), "안녕");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await screen.findByRole("link", { name: "세션 열기" });
    expect(
      (posted(api, "/v1/sessions") as { agent_release_id: string })
        .agent_release_id,
    ).toBe("rel-other");
  });

  test("마지막 저장의 릴리스를 만들지 못했으면 상세는 이전 릴리스 대신 이유를 보인다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: CARD,
          connection_id: "connection_gone",
          activate: false,
        }),
      }),
    );
    renderAt(DETAIL, { ...meOk, ...server.routes });
    const notice = (
      await screen.findByText("아직 게시하지 않았습니다")
    ).closest("[data-status=unpublished]") as HTMLElement;
    expect(notice.textContent).toContain(
      "마지막으로 저장한 설정으로는 시험할 수 없습니다",
    );
    expect(within(notice).queryByRole("button")).toBeNull();
  });

  test("같은 설정을 다시 저장했다가 거절되면 예전 릴리스로 미리 써 보게 하지 않는다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    const refused = () => {
      const detail = server.detail();
      return json(200, {
        ...detail,
        draft: detail.draft && { ...detail.draft, failure: "release_refused" },
      });
    };
    renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}`]: refused,
    });
    const notice = (
      await screen.findByText("아직 게시하지 않았습니다")
    ).closest("[data-status=unpublished]") as HTMLElement;
    expect(notice.textContent).toContain(
      "마지막으로 저장한 설정으로는 시험할 수 없습니다",
    );
    expect(within(notice).queryByRole("button")).toBeNull();
  });

  test("모델 목록을 읽지 못하면 이름만 고쳐도 저장하고 시험하기는 막힌다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      "GET /v1/connections": () =>
        apiError(503, "BACKEND_UNAVAILABLE", "The catalog cannot be read"),
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.type(await screen.findByLabelText("이름"), " 2");
    const saveOnlyButton = (await screen.findByRole("button", {
      name: "저장하고 시험하기",
    })) as HTMLButtonElement;
    await waitFor(() => expect(saveOnlyButton.disabled).toBe(true));
    // The name alone sends no card, so the plain save still goes.
    expect(
      (screen.getByRole("button", { name: "저장" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  test("답을 받지 못한 다음 메시지는 다시 보내도 같은 키로 간다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    const session = previewSession();
    const answers = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      session[`POST /v1/sessions/${PREVIEW_SESSION}/messages`],
    ];
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      ...session,
      [`POST /v1/sessions/${PREVIEW_SESSION}/messages`]: () =>
        (answers.shift() as () => Response | Promise<Response>)(),
    });
    const user = await setupUser();
    const notice = (
      await screen.findByText("아직 게시하지 않았습니다")
    ).closest("[data-status=unpublished]") as HTMLElement;
    await user.click(within(notice).getByRole("button", { name: "시험" }));
    const preview = await screen.findByRole("dialog");
    const field = within(preview).getByLabelText("보낼 메시지");
    const sendButton = within(preview).getByRole("button", { name: "보내기" });
    await user.type(field, "처음");
    await user.click(sendButton);
    await within(preview).findByRole("link", { name: "세션 열기" });
    await user.type(field, "다음");
    await user.click(sendButton);
    await within(preview).findByRole("alert");
    await user.click(sendButton);
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(""));
    const keys = api.calls
      .filter((c) => c.path === `/v1/sessions/${PREVIEW_SESSION}/messages`)
      .map((c) => c.headers.get("idempotency-key"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1] ?? "missing");
  });

  test("미리보기의 실시간 연결이 쉬면 쉼 표시와 이어 받기 버튼이 나오고, 누르면 다시 잇는다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    const opened: Request[] = [];
    renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      ...previewSession(),
      [`GET /v1/sessions/${PREVIEW_SESSION}/events`]: (request: Request) => {
        opened.push(request);
        if (opened.length === 1)
          return new Response(": rested\n\n", {
            headers: { "content-type": "text/event-stream" },
          });
        return new Promise<Response>((_, reject) =>
          request.signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        );
      },
    });
    const user = await setupUser();
    const notice = (
      await screen.findByText("아직 게시하지 않았습니다")
    ).closest("[data-status=unpublished]") as HTMLElement;
    await user.click(within(notice).getByRole("button", { name: "시험" }));
    const preview = await screen.findByRole("dialog");
    await user.type(within(preview).getByLabelText("보낼 메시지"), "처음");
    await user.click(within(preview).getByRole("button", { name: "보내기" }));
    expect(await within(preview).findByText("실시간 쉬는 중")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(opened).toHaveLength(1);

    await user.click(
      within(preview).getByRole("button", { name: "이어 받기" }),
    );
    await waitFor(() => expect(opened).toHaveLength(2));
    expect(await within(preview).findByText("이어 받는 중")).toBeTruthy();
  });

  test("게시 전 에이전트의 거절된 저장을 다시 시도해도 게시하지 않는다", async () => {
    const server = agentServer();
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({
          card: CARD,
          connection_id: "connection_gone",
          activate: false,
        }),
      }),
    );
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    await waitFor(() =>
      expect(api.calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    expect(api.calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      activate: false,
    });
    expect(server.detail().agent.active_release_id).toBeNull();
  });

  test("게시 전 에이전트에 실패 없이 저장만 한 설정은 게시를 기다린다고만 하고 다시 시도는 없다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    expect(server.detail().draft?.failure).toBeNull();
    renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const card = await screen.findByRole("tabpanel", { name: "설정" });
    const alert = (
      await within(card).findByText("아직 쓰지 않는 설정")
    ).closest('[data-slot="alert"]') as HTMLElement;
    expect(alert.textContent).toContain(
      "저장했지만 아직 쓰지 않는 내용입니다. 게시하기 전에는 저장만 하니, 시험해 본 뒤 게시하세요.",
    );
    expect(within(alert).queryAllByRole("button")).toEqual([]);
  });

  test("게시 전 에이전트의 변경 이력은 저장만 한 설정을 찾으라고 하지 않고 비어 있다고만 한다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const tab = await findReleaseSection();
    expect(
      await within(tab).findByText("아직 쓴 설정이 없습니다."),
    ).toBeDefined();
    expect(
      within(tab).queryByText("아직 쓰지 않는 변경이 있습니다"),
    ).toBeNull();
  });

  test("에이전트를 관리하지 않는 구성원의 변경 이력은 저장만 한 설정을 상세 설정에서 다루라고 하지 않는다", async () => {
    const server = agentServer();
    await seedRelease(server);
    await saveOnly(server, { ...CARD, language: "en" });
    expect(server.detail().draft?.failure).toBeNull();
    renderAt(RELEASE_TAB, {
      ...server.routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByText(/설정을 볼 수만 있습니다/);
    const tab = await findReleaseSection();
    expect(await within(tab).findAllByRole("row")).not.toHaveLength(0);
    expect(
      within(tab).queryByText("아직 쓰지 않는 변경이 있습니다"),
    ).toBeNull();
  });

  test("게시한 에이전트의 실패한 저장을 다시 시도하면 바로 지금 설정이 된다", async () => {
    const server = agentServer();
    await seedRelease(server);
    const active = server.detail().agent.active_release_id;
    // A card saved with no release made: the save failed, and a retry can
    // make it.
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({ card: { ...CARD, language: "en" } }),
      }),
    );
    expect(server.detail().draft?.failure).toBe("release_refused");
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    const card = await screen.findByRole("tabpanel", { name: "설정" });
    // The basics' retry; a section that failed to read has its own.
    const basics = document.getElementById("set-basic") as HTMLElement;
    await user.click(
      await within(basics).findByRole("button", { name: "다시 시도" }),
    );
    const done = await within(card).findByText("이제 이 설정을 씁니다.");
    // The alert and its button are gone; the keyboard lands on the result.
    await waitFor(() => expect(document.activeElement === done).toBe(true));
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toMatchObject({ card: { ...CARD, language: "en" } });
    expect(patch?.body).not.toHaveProperty("activate");
    const now = server.detail().agent.active_release_id;
    expect(now).not.toBe(active);
    expect(server.releases.find((r) => r.id === now)?.version_id).toBe(
      server.versions.at(-1)?.id ?? "missing",
    );
    expect(server.detail().draft).toBeNull();
    // Nothing is left to try or turn on from here.
    expect(within(card).queryByRole("button", { name: "시험" })).toBeNull();
    expect(
      within(card).queryByRole("button", { name: "변경 이력으로" }),
    ).toBeNull();
  });

  test.each(["ko", "en", "ja"] as const)(
    "게시한 에이전트에 앞서 저장만 해 둔 설정이 있어도 제출 단추는 저장 하나이고 알림에는 버리기만 있다 (%s)",
    async (locale) => {
      const word = (key: Parameters<typeof translate>[1]) =>
        translate(locale, key);
      const server = agentServer();
      await seedRelease(server);
      await saveOnly(server, { ...CARD, language: "en" });
      renderAt(CARD_TAB, { ...meOk, ...server.routes }, locale);
      const user = await setupUser();
      const card = await screen.findByRole("tabpanel", {
        name: word("agent.tabs.settings"),
      });
      const alert = (
        await within(card).findByText(word("agent.draftPending.title"))
      ).closest("[data-status=saved]") as HTMLElement;
      // Told once in the tab: the change history below does not repeat it.
      await within(await findReleaseSection()).findAllByRole("row");
      expect(
        within(card).getAllByText(word("agent.draftPending.title")),
      ).toHaveLength(1);
      expect(within(alert).getByText(word("agent.draft.saved"))).toBeDefined();
      expect(
        within(alert)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual([word("agent.draft.discard")]);
      await user.click(
        within(card).getByRole("button", { name: word("agent.card.edit") }),
      );
      const form = (
        await within(card).findByLabelText(word("agents.name"))
      ).closest("form") as HTMLElement;
      expect(
        [
          ...form.querySelectorAll<HTMLButtonElement>("button[type=submit]"),
        ].map((button) => button.textContent),
      ).toEqual([word("agent.card.save")]);
      expect(
        within(card).getAllByRole("button", { name: word("agent.card.save") }),
      ).toHaveLength(1);
    },
  );

  test("게시한 에이전트에 앞서 저장만 해 둔 설정은 편집 폼의 저장으로 지금 설정이 된다", async () => {
    const server = agentServer();
    await seedRelease(server);
    const active = server.detail().agent.active_release_id;
    await saveOnly(server, { ...CARD, language: "en" });
    const kept = server.releases.find((r) => r.id !== active);
    expect(kept?.activated_at).toBeNull();
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    const card = await screen.findByRole("tabpanel", { name: "설정" });
    expect(
      await within(card).findByText(
        "앞서 저장만 해 둔 설정이라 아직 쓰지 않습니다. 아래 상세 설정 편집에서 저장하면 지금 설정이 됩니다.",
      ),
    ).toBeDefined();
    await user.click(
      within(card).getByRole("button", { name: "상세 설정 편집" }),
    );
    await user.click(await within(card).findByRole("button", { name: "저장" }));
    await within(card).findByText(/이 설정을 씁니다/);
    expect(
      api.calls.find((c) => c.method === "PATCH")?.body,
    ).not.toHaveProperty("activate");
    expect(server.detail().agent.active_release_id).toBe(kept?.id ?? "");
    expect(server.detail().draft).toBeNull();
  });

  test("다시 시도의 답을 기다리는 사이 다른 곳으로 옮긴 포커스는 그대로 둔다", async () => {
    const server = agentServer();
    await seedRelease(server);
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({ card: { ...CARD, language: "en" } }),
      }),
    );
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
        await answered;
        return server.routes[`PATCH /v1/agents/${AGENT_ID}`](request);
      },
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    const edit = screen.getByRole("button", { name: "상세 설정 편집" });
    edit.focus();
    expect(document.activeElement === edit).toBe(true);
    answer();
    const card = screen.getByRole("tabpanel", { name: "설정" });
    await within(card).findByText("이제 이 설정을 씁니다.");
    expect(document.activeElement === edit).toBe(true);
  });

  test("알림의 다시 시도는 답을 기다리는 동안 꺼져 있어 두 번 눌러도 저장은 한 번만 보낸다", async () => {
    const server = agentServer();
    await seedRelease(server);
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({ card: { ...CARD, language: "en" } }),
      }),
    );
    expect(server.detail().draft?.failure).toBe("release_refused");
    const held = heldSave(server);
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: held.route,
    });
    const user = await setupUser();
    const retry = (await screen.findByRole("button", {
      name: "다시 시도",
    })) as HTMLButtonElement;
    await user.dblClick(retry);
    await waitFor(() => expect(retry.disabled).toBe(true));
    expect(
      (screen.getByRole("button", { name: "버리기" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await user.click(retry);
    expect(patchesOf(api)).toHaveLength(1);
    held.release();
    await screen.findByText("이제 이 설정을 씁니다.");
    expect(patchesOf(api)).toHaveLength(1);
  });

  test("알림의 버리기는 답을 기다리는 동안 꺼져 있어 두 번 눌러도 저장은 한 번만 보내고, 답이 오면 알림이 사라진다", async () => {
    const server = agentServer();
    await seedRelease(server);
    const active = server.detail().agent.active_release_id;
    await saveOnly(server, { ...CARD, language: "en" });
    const held = heldSave(server);
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: held.route,
    });
    const user = await setupUser();
    const card = await screen.findByRole("tabpanel", { name: "설정" });
    const alert = (
      await within(card).findByText("아직 쓰지 않는 변경이 있습니다")
    ).closest("[data-status=saved]") as HTMLElement;
    const discard = within(alert).getByRole("button", {
      name: "버리기",
    }) as HTMLButtonElement;
    await user.dblClick(discard);
    await waitFor(() => expect(discard.disabled).toBe(true));
    await user.click(discard);
    expect(patchesOf(api)).toHaveLength(1);
    held.release();
    await waitFor(() => expect(server.detail().draft).toBeNull());
    expect(patchesOf(api)).toHaveLength(1);
    // What runs now stays; the kept save is dropped.
    expect(server.detail().agent.active_release_id).toBe(active ?? "");
    await waitFor(() =>
      expect(
        within(card).queryByText("아직 쓰지 않는 변경이 있습니다") === null,
      ).toBe(true),
    );
  });

  test.each(["ko", "en", "ja"] as const)(
    "알림의 버리기에 서버가 바뀐 것 없음(unchanged)으로 답하면 지금 설정을 쓴다고 말한다 (%s)",
    async (locale) => {
      const server = agentServer();
      await seedRelease(server);
      await saveOnly(server, { ...CARD, language: "en" });
      const answers: string[] = [];
      const patch = server.routes[`PATCH /v1/agents/${AGENT_ID}`];
      renderAt(
        CARD_TAB,
        {
          ...meOk,
          ...server.routes,
          [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
            const answered = await patch(request);
            const body = (await answered.clone().json()) as {
              release: { status: string };
            };
            answers.push(body.release.status);
            return answered;
          },
        },
        locale,
      );
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", {
          name: translate(locale, "agent.draft.discard"),
        }),
      );
      expect(
        await screen.findByText(translate(locale, "agent.draft.done")),
      ).toBeDefined();
      // The server answers a discard as it does in production.
      expect(answers).toEqual(["unchanged"]);
    },
  );

  test("알림에서 다시 저장하는 동안에는 지금 설정을 쓴다는 말을 하지 않고, 답이 와야 말한다", async () => {
    const server = agentServer();
    await seedRelease(server);
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({ card: { ...CARD, language: "en" } }),
      }),
    );
    const held = heldSave(server);
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: held.route,
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(patchesOf(api)).toHaveLength(1));
    // The server has not answered: nothing says the settings are in use yet.
    expect(screen.queryByText("이제 이 설정을 씁니다.")).toBeNull();
    expect(screen.queryByText(/이 설정을 씁니다/)).toBeNull();
    held.release();
    expect(await screen.findByText("이제 이 설정을 씁니다.")).toBeDefined();
  });

  test("알림에서 다시 저장한 답의 상태를 모르면 지금 설정을 쓴다고 말하지 않고 쓰지 못했다고 한다", async () => {
    const server = agentServer();
    await seedRelease(server);
    await server.routes[`PATCH /v1/agents/${AGENT_ID}`](
      new Request("https://console.test/", {
        method: "PATCH",
        body: JSON.stringify({ card: { ...CARD, language: "en" } }),
      }),
    );
    renderAt(
      CARD_TAB,
      {
        ...meOk,
        ...server.routes,
        // A status a newer server sends; production only warns on it.
        [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
          const answered =
            await server.routes[`PATCH /v1/agents/${AGENT_ID}`](request);
          const body = (await answered.json()) as { release: object };
          return json(200, {
            ...body,
            release: { ...body.release, status: "paused" },
          });
        },
      },
      "ko",
      "warn",
    );
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    expect(
      await screen.findByText(
        "저장했지만 지금 설정으로 쓰지 못했습니다: 이유를 알 수 없습니다",
      ),
    ).toBeDefined();
    expect(screen.queryByText("이제 이 설정을 씁니다.")).toBeNull();
  });

  test("편집 폼의 저장은 답을 기다리는 동안 꺼져 있고 지금 설정을 쓴다는 말도 하지 않는다", async () => {
    const server = agentServer();
    await seedRelease(server);
    const held = heldSave(server);
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: held.route,
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    const form = screen
      .getByLabelText("답변 언어")
      .closest("form") as HTMLElement;
    const submit = within(form).getByRole("button", {
      name: "저장",
    }) as HTMLButtonElement;
    await user.dblClick(submit);
    await waitFor(() => expect(submit.disabled).toBe(true));
    await user.click(submit);
    expect(patchesOf(api)).toHaveLength(1);
    expect(screen.queryByText(/이 설정을 씁니다/)).toBeNull();
    held.release();
    expect(await screen.findByText(/이 설정을 씁니다/)).toBeDefined();
    expect(patchesOf(api)).toHaveLength(1);
  });

  test("저장하고 시험하기가 더 새 저장에 밀리면 미리보기를 열지 않는다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: () =>
        json(200, {
          ...server.detail(),
          release: {
            status: "superseded",
            reason: null,
            release_id: server.releases[0]?.id ?? null,
            version_id: server.versions[0]?.id ?? null,
          },
        }),
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.click(
      await screen.findByRole("button", { name: "저장하고 시험하기" }),
    );
    expect(
      await screen.findByText(/더 나중의 저장이 먼저 지금 설정이 되어/),
    ).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("저장소에 쓰지 못해도 게시한 뒤 채널 연결로 간다", async () => {
    const server = agentServer();
    renderAt("/agents/new", {
      ...meOk,
      ...server.routes,
      ...slackRoutes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");
    const write = sessionStorage.setItem;
    sessionStorage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    try {
      await user.click(screen.getByRole("button", { name: "게시" }));
      const confirm = await screen.findByRole("dialog");
      await user.click(await publishIn(within(confirm)));
      await atStep("채널 연결");
    } finally {
      sessionStorage.setItem = write;
    }
  });

  test("카드 저장이 금지 목록의 MCP 도구로 거절되면 도구별 차단으로 가라는 문구를 보인다", async () => {
    const server = agentServer();
    await seedRelease(server);
    renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: () =>
        apiError(
          400,
          "BAD_REQUEST",
          "Request body is invalid",
          false,
          FORBIDDEN_ISSUE("card_forbidden_mcp"),
        ),
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.click(await screen.findByRole("button", { name: "저장" }));
    const basics = document.getElementById("set-basic") as HTMLElement;
    expect((await within(basics).findByRole("alert")).textContent).toBe(
      "MCP 도구는 카드에서 막을 수 없습니다. 설정 > MCP 서버에서 서버를 열고 '도구 권한'에서 도구마다 차단하세요.",
    );
  });

  test("저장하고 시험하기도 폼 검사를 거친다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    const name = await screen.findByLabelText("이름");
    await user.clear(name);
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("상세는 게시 전이라고 알리고, 거기서 미리 써 보고 게시한다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    const { api } = renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      ...previewSession(),
    });
    const user = await setupUser();
    const notice = (
      await screen.findByText("아직 게시하지 않았습니다")
    ).closest("[data-status=unpublished]") as HTMLElement;
    expect(notice).not.toBeNull();

    await user.click(within(notice).getByRole("button", { name: "시험" }));
    const preview = await screen.findByRole("dialog");
    expect(
      within(preview).getByRole("heading", { name: /^시험: / }),
    ).toBeDefined();
    const field = within(preview).getByLabelText("보낼 메시지");
    await user.type(field, "안녕");
    await user.click(within(preview).getByRole("button", { name: "보내기" }));
    await within(preview).findByRole("link", { name: "세션 열기" });
    // The send button is disabled while pending; focus comes back to the field.
    await waitFor(() => expect(document.activeElement === field).toBe(true));
    expect(posted(api, "/v1/sessions")).toEqual({
      agent_release_id: server.releases[0]?.id ?? "missing",
      message: "안녕",
      preview: true,
    });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(within(notice).getByRole("button", { name: "게시" }));
    const confirm = await screen.findByRole("dialog");
    await user.click(await publishIn(within(confirm)));
    expect(
      await screen.findByText(
        "게시했습니다. 이제 담당 팀 재무이(가) 이 에이전트를 씁니다.",
      ),
    ).toBeDefined();
    expect(posted(api, `/v1/agents/${AGENT_ID}/activate`)).toEqual({
      release_id: server.releases[0]?.id ?? "missing",
      expected_revision: -1,
    });
    await waitFor(() =>
      expect(screen.queryByText("아직 게시하지 않았습니다")).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("에이전트를 맡지 않은 구성원에게는 변경 기록에 되돌리기가 없다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    renderAt(RELEASE_TAB, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...server.routes,
      // The fake's own team manages the agent; this member is in none.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const tab = await findReleaseSection();
    await screen.findByText(/볼 수만 있습니다/);
    await within(tab).findAllByRole("row");
    expect(tab.querySelectorAll("tr[data-active]")).toHaveLength(2);
    expect(within(tab).queryByRole("button", { name: /되돌리기/ })).toBeNull();
  });

  test("같은 분에 저장한 설정 둘은 되돌리기 줄과 창에서 초까지 말해 가른다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const labels = ["2026-11-12_03:04:23", "2026-11-12_03:04:50"];
    server.releases.forEach((release, i) => {
      release.label = labels[i] ?? "";
    });
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    const tab = await findReleaseSection();
    const older = formatSettingLabel(labels[0] ?? "", "ko", labels);
    expect(older).toEndWith(":23");
    await user.click(
      await within(tab).findByRole("button", {
        name: `${older} · ${CONNECTION}의 설정으로 되돌리기`,
      }),
    );
    expect((await screen.findByRole("dialog")).textContent).toContain(older);
  });

  test("변경 기록에는 쓴 적 있는 설정만 보이고, 지금 설정이 아닌 줄의 단추는 [이 설정으로 되돌리기] 하나다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const [first, second] = server.releases;
    // Back to the first: the second, newer than it, is still gone back to.
    await server.routes[`POST /v1/agents/${AGENT_ID}/activate`](
      new Request("https://console.test/", {
        method: "POST",
        body: JSON.stringify({
          release_id: first?.id,
          expected_revision: server.detail().agent.activation_revision,
        }),
      }),
    );
    await saveOnly(server, { ...CARD, language: "en" });
    const unused = server.releases.at(-1);
    expect(server.releases).toHaveLength(3);
    expect(unused?.activated_at).toBeNull();
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    const tab = await findReleaseSection();
    await within(tab).findAllByRole("row");
    // The pending save is told once, above in the basics, not again here.
    expect(
      within(tab).queryByText("아직 쓰지 않는 변경이 있습니다"),
    ).toBeNull();
    const rows = [...tab.querySelectorAll("tr[data-active]")];
    expect(rows.map((row) => row.getAttribute("data-active"))).toEqual([
      "false",
      "true",
    ]);
    const savedAt = formatSettingLabel(second?.label ?? "missing");
    // Named by when it was saved, never by the server's name for it.
    expect(rows[0]?.textContent).toContain(savedAt);
    expect(tab.textContent).not.toContain(second?.label ?? "missing");
    expect(tab.textContent).not.toContain(
      formatSettingLabel(unused?.label ?? "missing"),
    );
    expect(
      within(tab).getByRole("columnheader", { name: "저장 시각" }),
    ).toBeDefined();
    expect(tab.textContent).not.toMatch(/버전|v\d|이 설정 쓰기|쓴 적 없음/);
    const actions = (row: Element | undefined) =>
      within(row?.querySelector("td:last-child") as HTMLElement)
        .queryAllByRole("button")
        .map((button) => button.textContent);
    expect(actions(rows[0])).toEqual(["이 설정으로 되돌리기"]);
    expect(actions(rows[1])).toEqual([]);
    await user.click(
      within(rows[0] as HTMLElement).getByRole("button", {
        name: `${savedAt} · ${CONNECTION}의 설정으로 되돌리기`,
      }),
    );
    const confirm = await screen.findByRole("dialog");
    expect(
      within(confirm).getByRole("heading", {
        name: `${savedAt}의 설정으로 되돌릴까요?`,
      }),
    ).toBeDefined();
    expect(
      within(confirm).getByRole("button", { name: "이 설정으로 되돌리기" }),
    ).toBeDefined();
  });

  test("게시한 에이전트의 상세 설정은 저장 하나로 지금 설정을 바꾼다", async () => {
    const server = agentServer();
    await seedRelease(server);
    const on = server.detail().agent.active_release_id;
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    const form = screen
      .getByLabelText("답변 언어")
      .closest("form") as HTMLElement;
    expect(
      [...form.querySelectorAll("button[type=submit]")].map(
        (button) => button.textContent,
      ),
    ).toEqual(["저장"]);
    await user.click(within(form).getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText(
        "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다.",
      ),
    ).toBeDefined();
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({
      card: { ...CARD, language: "en" },
      connection_id: CONNECTION,
    });
    expect(server.detail().agent.active_release_id).not.toBe(on);
    expect(screen.queryByRole("dialog")).toBeNull();
    // The saved settings are in use; the history has nothing to do for it.
    expect(screen.queryByRole("button", { name: "변경 이력으로" })).toBeNull();
  });

  test("게시 전 에이전트의 저장하고 시험하기는 켜지 않고 저장해 그 릴리스로 미리보기를 연다", async () => {
    const server = agentServer();
    await saveOnly(server, CARD);
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      ...previewSession(),
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    const preview = await screen.findByRole("dialog");
    expect(
      within(preview).getByRole("heading", { name: /^시험: / }),
    ).toBeDefined();
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toMatchObject({ activate: false });
    expect(server.detail().agent.active_release_id).toBeNull();
    await user.type(within(preview).getByLabelText("보낼 메시지"), "확인");
    await user.click(within(preview).getByRole("button", { name: "보내기" }));
    await within(preview).findByRole("link", { name: "세션 열기" });
    expect(
      (posted(api, "/v1/sessions") as { agent_release_id: string })
        .agent_release_id,
    ).toBe(server.releases.at(-1)?.id ?? "missing");
    // The save closed the form and its button: focus goes to the edit button.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("상세 설정 편집"),
    );
  });

  describe("게시 확인창의 관리 채널", () => {
    // The team as the server holds it: the channel it has now.
    // `publicChannels`: the public channels of the installed Slack app; null
    // when no app is installed.
    function withTeam(
      channel: string | null,
      put?: () => Response,
      publicChannels: Readonly<Record<string, string>> | null = null,
    ) {
      const server = agentServer();
      let held = channel;
      const team = () => ({
        ...TEAM,
        managing_slack_channel_id: held,
      });
      const routes = {
        ...server.routes,
        ...slackRoutes,
        [`GET /v1/teams/${TEAM_ID}`]: () =>
          json(200, {
            ...team(),
            members: [
              {
                user_id: USER_ID,
                email: "owner@example.com",
                display_name: "Owner",
                role: "lead",
                added_by: USER_ID,
                added_at: "2026-10-01T00:00:00.000Z",
                disabled_at: null,
              },
            ],
          }),
        [`GET /v1/teams/${TEAM_ID}/slack-channels`]: (request: Request) => {
          if (publicChannels === null)
            return apiError(409, "SLACK_NOT_INSTALLED", "No Slack app");
          const q = new URL(request.url).searchParams.get("q") ?? "";
          return json(200, {
            items: Object.entries(publicChannels)
              .filter(([, name]) => name.includes(q.replace(/^#/, "")))
              .map(([id, name]) => ({
                id,
                name,
                is_private: false,
                is_member: true,
              })),
            next_cursor: null,
            truncated: false,
            stale: false,
          });
        },
        [`PUT /v1/teams/${TEAM_ID}/managing-slack-channel`]: async (
          request: Request,
        ) => {
          if (put) return put();
          held = ((await request.json()) as { channel_id: string }).channel_id;
          return json(200, { team: team(), receipt_id: RECEIPT_ID });
        },
      };
      return { server, routes };
    }

    async function openPublish(routes: ReturnType<typeof withTeam>["routes"]) {
      const { api } = renderAt("/agents/new", { ...meOk, ...routes });
      const user = await setupUser();
      await toJobStep(user);
      await fillJob(user);
      await atStep("시험");
      await user.click(screen.getByRole("button", { name: "게시" }));
      return { api, user, confirm: within(await screen.findByRole("dialog")) };
    }

    const calls = (api: Api) => api.calls.map((c) => `${c.method} ${c.path}`);
    const putOf = (api: Api) =>
      api.calls.find(
        (c) =>
          c.method === "PUT" &&
          c.path === `/v1/teams/${TEAM_ID}/managing-slack-channel`,
      )?.body;

    test("앱이 없으면 채널 ID나 링크를 붙여 넣을 때까지 게시할 수 없고, 정하면 팀에 저장한 뒤 게시한다", async () => {
      const { server, routes } = withTeam(null);
      const { api, user, confirm } = await openPublish(routes);
      await confirm.findByLabelText("관리 Slack 채널");
      const publish = publishButton(confirm);
      expect(publish.disabled).toBe(true);
      // Until the app turns out to be missing, the dialog offers the search.
      expect(
        confirm.getByText("공개 채널은 이름 일부를 입력해 찾아 고릅니다."),
      ).toBeDefined();
      // A name, a direct message and a half id are no channel.
      for (const wrong of ["general", "#general", "D0123ABCD", "C01"]) {
        await user.clear(confirm.getByLabelText("관리 Slack 채널"));
        await user.type(confirm.getByLabelText("관리 Slack 채널"), wrong);
        expect(publish.disabled).toBe(true);
        expect(
          await confirm.findByText(
            "이 워크스페이스에 설치된 Slack 앱이 없어 이름으로 찾을 수 없습니다. 채널 ID나 채널 링크를 붙여 넣으세요.",
          ),
        ).toBeDefined();
      }
      // With no app there is nothing to search: the search guidance is gone.
      expect(
        confirm.queryByText("공개 채널은 이름 일부를 입력해 찾아 고릅니다."),
      ).toBeNull();
      // A link Slack's "Copy link" gives holds the id.
      await user.clear(confirm.getByLabelText("관리 Slack 채널"));
      await user.type(
        confirm.getByLabelText("관리 Slack 채널"),
        "https://acme.slack.com/archives/C0123ABCD",
      );
      await waitFor(() => expect(publish.disabled).toBe(false));
      expect(calls(api)).not.toContain(
        `PUT /v1/teams/${TEAM_ID}/managing-slack-channel`,
      );
      await user.click(publish);
      await atStep("채널 연결");
      expect(putOf(api)).toEqual({ channel_id: "C0123ABCD" });
      const order = calls(api);
      expect(
        order.indexOf(`PUT /v1/teams/${TEAM_ID}/managing-slack-channel`),
      ).toBeLessThan(order.indexOf(`POST /v1/agents/${AGENT_ID}/activate`));
      expect(server.detail().agent.active_release_id).not.toBeNull();
    });

    test("설치된 Slack 앱이 있으면 공개 채널을 이름으로 찾아 골라야 게시할 수 있다", async () => {
      const { server, routes } = withTeam(null, undefined, {
        C0PAY0001: "payments",
        C0PAY0002: "payments-alerts",
      });
      const { api, user, confirm } = await openPublish(routes);
      const input = await confirm.findByLabelText("관리 Slack 채널");
      const publish = publishButton(confirm);
      await user.type(input, "pay");
      const results = within(
        await confirm.findByRole("list", { name: "찾은 공개 채널" }),
      );
      // Typed text that is only a name is no pick yet.
      expect(publish.disabled).toBe(true);
      await user.click(results.getByRole("button", { name: "#payments" }));
      await waitFor(() => expect(publish.disabled).toBe(false));
      await user.click(publish);
      await atStep("채널 연결");
      expect(putOf(api)).toEqual({ channel_id: "C0PAY0001" });
      expect(server.detail().agent.active_release_id).not.toBeNull();
    });

    test("찾는 공개 채널이 없으면 까닭을 알리고 게시하지 않는다", async () => {
      const { routes } = withTeam(null, undefined, { C0PAY0001: "payments" });
      const { api, user, confirm } = await openPublish(routes);
      await user.type(
        await confirm.findByLabelText("관리 Slack 채널"),
        "nowhere",
      );
      expect(
        await confirm.findByText(
          "찾은 공개 채널이 없고, 채널 ID나 채널 링크도 아닙니다. 비공개 채널은 이름으로 찾을 수 없으니 ID나 링크를 붙여 넣으세요.",
        ),
      ).toBeDefined();
      expect(publishButton(confirm).disabled).toBe(true);
      expect(calls(api)).not.toContain(`POST /v1/agents/${AGENT_ID}/activate`);
    });

    test("관리 채널을 저장하지 못하면 게시하지 않고 까닭을 보인다", async () => {
      const { server, routes } = withTeam(null, () =>
        apiError(403, "FORBIDDEN", "no"),
      );
      const { api, user, confirm } = await openPublish(routes);
      await user.type(
        await confirm.findByLabelText("관리 Slack 채널"),
        "C0123ABCD",
      );
      await user.click(publishButton(confirm));
      await confirm.findByRole("alert");
      expect(calls(api)).not.toContain(`POST /v1/agents/${AGENT_ID}/activate`);
      expect(server.detail().agent.active_release_id).toBeNull();
      expect(publishButton(confirm).disabled).toBe(false);
    });

    test("담당 팀에 관리 채널이 있으면 묻지 않고 바로 게시한다", async () => {
      const { routes } = withTeam("C0TEAM000");
      const { api, user, confirm } = await openPublish(routes);
      await user.click(await publishIn(confirm));
      await atStep("채널 연결");
      expect(confirm.queryByLabelText("관리 Slack 채널")).toBeNull();
      expect(putOf(api)).toBeUndefined();
    });

    test.each([
      ["채널을 고르는 중이든", null],
      ["이미 채널이 있든", "C0TEAM000"],
    ])(
      "게시 확인창은 %s 비공개 채널이면 앱이 만들어진 뒤 /invite가 필요하고 그때까지 안내가 보류된다고 알린다",
      async (_label, channel) => {
        const { routes } = withTeam(channel);
        const { confirm } = await openPublish(routes);
        expect(
          await confirm.findByText(
            /비공개 채널이거나 사람이 앱을 내보낸 공개 채널이면 앱이 만들어진 뒤 그 채널에서 \/invite @결제 담당을 해야 올라가고, 그때까지 안내는 보류됩니다/,
          ),
        ).toBeDefined();
      },
    );

    test("상세에서 여는 게시 확인창도 /invite에 이 에이전트의 이름을 붙인다", async () => {
      const { server, routes } = withTeam("C0TEAM000");
      await saveOnly(server, CARD);
      renderAt(DETAIL, { ...meOk, ...routes });
      const user = await setupUser();
      const notice = (
        await screen.findByText("아직 게시하지 않았습니다")
      ).closest("[data-status=unpublished]") as HTMLElement;
      await user.click(within(notice).getByRole("button", { name: "게시" }));
      const confirm = within(await screen.findByRole("dialog"));
      expect(
        await confirm.findByText(/그 채널에서 \/invite @결제 담당을 해야/),
      ).toBeDefined();
    });

    test("영어 화면의 /invite에는 이름에 조사를 붙이지 않는다", async () => {
      const { server, routes } = withTeam("C0TEAM000");
      await saveOnly(server, CARD);
      renderAt(DETAIL, { ...meOk, ...routes }, "en");
      const user = await setupUser();
      const notice = (await screen.findByText("Not published yet")).closest(
        "[data-status=unpublished]",
      ) as HTMLElement;
      await user.click(within(notice).getByRole("button", { name: "Publish" }));
      const confirm = within(await screen.findByRole("dialog"));
      expect(
        await confirm.findByText(/run \/invite @결제 담당 there after the app/),
      ).toBeDefined();
    });

    test("일본어 화면의 /invite에는 이름에 조사를 붙이지 않는다", async () => {
      const { server, routes } = withTeam("C0TEAM000");
      await saveOnly(server, CARD);
      renderAt(DETAIL, { ...meOk, ...routes }, "ja");
      const user = await setupUser();
      const notice = (await screen.findByText("まだ公開していません")).closest(
        "[data-status=unpublished]",
      ) as HTMLElement;
      await user.click(within(notice).getByRole("button", { name: "公開" }));
      const confirm = within(await screen.findByRole("dialog"));
      expect(
        await confirm.findByText(/\/invite @결제 담당 を実行してください/),
      ).toBeDefined();
    });

    test("채널을 읽지 못하면 게시 단추는 눌리지 않고 다시 읽을 수 있다", async () => {
      const { routes } = withTeam(null);
      let reads = 0;
      const { confirm } = await openPublish({
        ...routes,
        [`GET /v1/teams/${TEAM_ID}`]: () => {
          reads += 1;
          return apiError(503, "BACKEND_UNAVAILABLE", "down");
        },
      });
      await confirm.findByRole("button", { name: "다시 시도" });
      expect(publishButton(confirm).disabled).toBe(true);
      expect(reads).toBeGreaterThan(0);
      expect(confirm.queryByText(/\/invite/)).toBeNull();
    });
  });
});

describe("에이전트 상세", () => {
  test("게시 전 에이전트의 카드를 고치면 저장했다고 하고 버전 번호는 말하지 않는다", async () => {
    const server = agentServer();
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText(/^저장했지만 이 설정으로는 시험할 수 없습니다/),
    ).toBeDefined();
    expect(
      screen.queryByText(/다른 곳에서 카드를 먼저 저장했습니다/),
    ).toBeNull();
    // The save closes the form; the card it shows is the one just saved.
    expect(screen.queryByLabelText("답변 언어")).toBeNull();
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.headers.get("idempotency-key")).toBeNull();
    expect((patch?.body as { card: unknown }).card).toEqual({
      ...CARD,
      language: "en",
    });
    // Only the card changed: name and description stay off the request, and
    // a save never publishes an agent that is not yet published.
    expect(patch?.body).toEqual({
      card: { ...CARD, language: "en" },
      activate: false,
    });
    // The card tab no longer lists versions or compares two of them.
    expect(screen.queryByText("버전 1 → 버전 2")).toBeNull();
  });

  test("이미 있는 version과 같은 카드로 저장하면 그 version을 저장 결과로 본다", async () => {
    const server = agentServer();
    renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/^저장했지만 이 설정으로는 시험할 수 없습니다/);
    await openCardEditor(user);
    // Set back, the card is version 1's card again.
    await user.selectOptions(screen.getByLabelText("답변 언어"), "ko");
    await user.click(screen.getByRole("button", { name: "저장" }));
    // Not yet published, so the save keeps the release without turning it on.
    expect(
      await screen.findByText("저장했습니다. 아직 이 설정을 쓰지 않습니다."),
    ).toBeDefined();
    expect(server.detail().agent.active_release_id).toBeNull();
    expect(screen.queryByLabelText("답변 언어")).toBeNull();
    expect(
      screen.queryByText(/다른 곳에서 카드를 먼저 저장했습니다/),
    ).toBeNull();
    expect(server.releases).toHaveLength(1);
    expect(server.releases.at(-1)?.version_id).toBe(
      server.versions[0]?.id ?? "missing",
    );
  });

  test("저장 결과는 보낸 카드 전체(rules 포함)로 찾는다", async () => {
    const server = agentServer();
    const rule = (id: string) => ({
      id,
      text: `규칙 ${id}`,
      source: "user" as const,
    });
    const base = server.versions[0] as (typeof server.versions)[number];
    server.versions.splice(
      0,
      1,
      { ...base, card: { ...CARD, rules: [rule("x")] } },
      {
        ...base,
        id: "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
        version_no: 2,
        card: { ...CARD, rules: [rule("y")] },
        content_sha256: "2".repeat(64),
      },
      {
        ...base,
        id: "8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a",
        version_no: 3,
        card: { ...CARD, language: "en", rules: [rule("x")] },
        content_sha256: "3".repeat(64),
      },
    );
    renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    // The latest version (3) is English; setting Korean makes it version 1's
    // card again.
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "ko");
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText(
        "저장했습니다. 이미 저장한 설정과 같아 바뀐 것은 없습니다.",
      ),
    ).toBeDefined();
  });

  test("이름·설명만 고치면 카드 없이 행만 저장하고, 바로 반영된다고 말한다", async () => {
    const server = agentServer();
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    const identity = screen.getByRole("group", { name: "이름과 설명" });
    expect(
      within(identity).getByText(
        "저장하면 바로 바뀝니다. 이름과 설명은 사람이 보는 값이고 모델에게는 전해지지 않습니다. 맡을 일과 행동 방식은 저장소의 CLAUDE.md나 AGENTS.md에 적으세요.",
      ),
    ).toBeDefined();
    await user.type(within(identity).getByLabelText("설명"), ` ${DESCRIPTION}`);
    await user.click(screen.getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText("이름과 설명을 저장했습니다. 바로 반영됩니다."),
    ).toBeDefined();
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({ description: DESCRIPTION });
    expect(server.versions).toHaveLength(1);
    const summary = screen.getByRole("region", { name: "에이전트 카드" });
    expect(within(summary).getByText(DESCRIPTION)).toBeDefined();
  });

  test("옛 카드의 역할·지시 사항은 화면에 없고, 저장해도 그대로 남는다", async () => {
    const server = agentServer();
    const first = server.versions[0] as (typeof server.versions)[number];
    server.versions.splice(0, 1, {
      ...first,
      card: { ...CARD, role: "결제 문의 담당", instructions: EARLIER },
    });
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    const summary = await screen.findByRole("region", {
      name: "에이전트 카드",
    });
    // The raw card below still prints what the version stored; the summary
    // does not show it as a setting.
    expect(
      [...summary.querySelectorAll("dt")].map((term) => term.textContent),
    ).not.toContain("이전 지시 사항 (적용된 적 없음)");
    await openCardEditor(user);
    expect(screen.queryByLabelText("에이전트 지시문")).toBeNull();
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/^저장했지만 이 설정으로는 시험할 수 없습니다/);
    const card = (
      api.calls.find((c) => c.method === "PATCH")?.body as {
        card: Record<string, unknown>;
      }
    ).card;
    expect(card.instructions).toBe(EARLIER);
    expect(card.role).toBe("결제 문의 담당");
  });

  test("바뀐 것 없이 저장하면 바뀐 것이 없다고 말한다", async () => {
    const server = agentServer();
    renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    await user.click(await screen.findByRole("button", { name: "저장" }));
    expect(
      await screen.findByText(
        "저장했습니다. 설정 내용이 같아 바뀐 것은 없습니다.",
      ),
    ).toBeDefined();
  });

  test("릴리스 탭은 기록과 되돌리기만 둔다: 만드는 폼도 연결·저장소·메모 칸도 없다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["저장 시각", "상태", "쓴 기간", "만든 사람", "동작"]);
    expect(screen.queryByRole("button", { name: "새 릴리스" })).toBeNull();
    for (const label of ["모델 연결", "저장소", "메모", "버전"])
      expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    const [newer, older] = within(table).getAllByRole("row").slice(1) as [
      HTMLElement,
      HTMLElement,
    ];
    expect(within(newer).getAllByText("지금 설정").length).toBeGreaterThan(0);
    expect(within(older).getAllByText("이전").length).toBeGreaterThan(0);
    expect(
      within(newer).queryByRole("button", { name: /되돌리기$/ }),
    ).toBeNull();
    expect(
      within(older).getByRole("button", { name: /되돌리기$/ }),
    ).toBeDefined();
  });

  test("지금 설정이 된 적 없는 릴리스는 변경 기록에 줄로 보이지 않는다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    server.releases.push(releaseFixture(5, { id: "rel-never" }));
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(table.textContent).not.toContain("10월 11일 10:05");
    expect(table.textContent).not.toContain("쓴 적 없음");
  });

  test("지침 파일이 40,000자를 넘는 릴리스에만 비용 경고 하나가 보이고, 읽지 못하거나 거절된 파일은 그 이유가 보인다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    // Each was the current settings once; the history lists only those.
    const used = {
      activated_at: "2026-10-11T02:30:00.000Z",
      deactivated_at: "2026-10-11T02:31:00.000Z",
    };
    const text = (length: number | null) => ({
      ...used,
      instructions_snapshot: {
        kind: "text" as const,
        repository_id: "sample-app",
        commit: "a".repeat(40),
        file: "AGENTS.md",
        text: "앞부분",
        bytes: 120_000,
        // Past the judgment's 4 KB: the release screen no longer says so.
        truncated: true,
      },
      instructions_length: length,
    });
    server.releases.push(
      { ...releaseFixture(5, { id: "rel-exact" }), ...text(40_000) },
      { ...releaseFixture(6, { id: "rel-over" }), ...text(40_001) },
      { ...releaseFixture(7, { id: "rel-before" }), ...text(null) },
      {
        ...releaseFixture(8, { id: "rel-refused" }),
        ...used,
        instructions_snapshot: {
          kind: "refused",
          repository_id: "sample-app",
          commit: "a".repeat(40),
          reason: "it is larger than 262144 bytes",
        },
      },
      {
        ...releaseFixture(9, { id: "rel-unread" }),
        ...used,
        instructions_snapshot: {
          kind: "read_failed",
          repository_id: "sample-app",
          reason: "github_failed",
        },
      },
    );
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    const [unread, refused, before, over, exact, ...rest] = within(table)
      .getAllByRole("row")
      .slice(1) as HTMLElement[];
    expect(
      within(unread as HTMLElement).getByText(
        "저장소의 지침 파일을 읽지 못해 대화 판단은 고정 기준만 씁니다. 설정을 바꿔 저장하면 다시 읽습니다.",
      ),
    ).toBeDefined();
    expect(
      within(refused as HTMLElement).getByText(
        "저장소의 지침 파일을 쓸 수 없습니다(256 KiB를 넘는 파일, 저장소 밖을 가리키는 링크 등). 대화 판단은 고정 기준만 쓰고, 파일이 그대로면 세션도 시작하지 않습니다.",
      ),
    ).toBeDefined();
    expect(
      within(over as HTMLElement).getByText(
        "지침 파일이 40,001자로 40,000자를 넘습니다. 지침은 실행마다 모델에 들어가므로, 길면 실행마다 비용이 늘고 성능에 영향이 있습니다. 이 설정과 세션은 막지 않습니다.",
      ),
    ).toBeDefined();
    // The warning replaces the 4 KB note: one line, never both.
    expect(within(over as HTMLElement).queryByText(/4KB/)).toBeNull();
    // Exactly 40,000 is not over; a release made before the length was kept has none.
    for (const row of [exact, before, ...rest] as HTMLElement[]) {
      expect(within(row).queryByText(/지침/)).toBeNull();
    }
  });

  test("지침 파일에 비밀처럼 보이는 줄이 있는 릴리스에는 파일 이름과 줄 번호만 있는 경고가 보이고, 없는 릴리스에는 없다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const text = (secret_lines?: number[]) => ({
      activated_at: "2026-10-11T02:30:00.000Z",
      deactivated_at: "2026-10-11T02:31:00.000Z",
      instructions_snapshot: {
        kind: "text" as const,
        repository_id: "sample-app",
        commit: "a".repeat(40),
        file: "AGENTS.md",
        text: "앞부분",
        bytes: 120,
        truncated: false,
        secret_lines,
      },
      instructions_length: 120,
    });
    server.releases.push(
      { ...releaseFixture(5, { id: "rel-clean" }), ...text() },
      { ...releaseFixture(6, { id: "rel-secret" }), ...text([3, 7]) },
      { ...releaseFixture(7, { id: "rel-empty" }), ...text([]) },
    );
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    const [empty, secret, clean] = within(table).getAllByRole("row").slice(1);
    expect(within(empty as HTMLElement).queryByText(/비밀/)).toBeNull();
    expect(
      within(secret as HTMLElement).getByText(
        "비밀처럼 보이는 줄이 있습니다(AGENTS.md 3, 7번째 줄). 비밀은 연결 설정에 넣으세요.",
      ),
    ).toBeDefined();
    expect(within(clean as HTMLElement).queryByText(/비밀/)).toBeNull();
  });

  test("긴 지침 파일에 비밀처럼 보이는 줄도 있으면 두 경고가 함께 보인다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    server.releases.push({
      ...releaseFixture(5, { id: "rel-both" }),
      activated_at: "2026-10-11T02:30:00.000Z",
      deactivated_at: "2026-10-11T02:31:00.000Z",
      instructions_snapshot: {
        kind: "text" as const,
        repository_id: "sample-app",
        commit: "a".repeat(40),
        file: "AGENTS.md",
        text: "앞부분",
        bytes: 120_000,
        truncated: false,
        secret_lines: [4],
      },
      instructions_length: 40_001,
    });
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    const [both] = within(table).getAllByRole("row").slice(1) as HTMLElement[];
    expect(
      within(both as HTMLElement).getByText(/40,001자로 40,000자를 넘습니다/),
    ).toBeDefined();
    expect(
      within(both as HTMLElement).getByText(
        "비밀처럼 보이는 줄이 있습니다(AGENTS.md 4번째 줄). 비밀은 연결 설정에 넣으세요.",
      ),
    ).toBeDefined();
  });

  test("접근 변경은 릴리스 사이에 줄로 보이고 되돌리기가 없다", async () => {
    const server = agentServer({
      activity: [
        {
          id: "00000000-0000-4000-8000-0000000000d2",
          operation: "set_agent_github",
          target_ref: {
            resource: { kind: "agent", id: AGENT_ID },
            workspace_id: null,
          },
          status: "succeeded",
          result: { change: "settings", enabled: true },
          error: null,
          created_at: "2026-10-11T01:00:30.000Z",
          updated_at: "2026-10-11T01:00:30.000Z",
        },
        {
          id: "00000000-0000-4000-8000-0000000000d3",
          operation: "set_agent_github",
          target_ref: {
            resource: { kind: "agent", id: AGENT_ID },
            workspace_id: null,
          },
          status: "failed",
          result: { change: "settings" },
          error: { code: "REVISION_CONFLICT", message: "not saved" },
          created_at: "2026-10-11T01:00:40.000Z",
          updated_at: "2026-10-11T01:00:40.000Z",
        },
      ],
    });
    await releasedTwice(server);
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    // The access line comes with the activity read, after the releases.
    await waitFor(() =>
      expect(within(table).getAllByRole("row").slice(1)).toHaveLength(3),
    );
    const rows = within(table).getAllByRole("row").slice(1) as HTMLElement[];
    const access = rows[1] as HTMLElement;
    expect(access.getAttribute("data-kind")).toBe("access");
    expect(access.textContent).toContain("접근 변경");
    expect(access.textContent).toContain("GitHub 설정 저장");
    expect(access.textContent).toContain(
      "저장소와 GitHub 설정 변경입니다. 바로 반영되며, 설정을 되돌려도 바뀌지 않습니다.",
    );
    expect(within(access).queryByRole("button")).toBeNull();
  });

  test("MCP 설정 저장은 접근 변경 줄에 이전·이후 이름만 싣고, 저장하지 못한 것은 싣지 않는다", async () => {
    const receipt = (
      n: number,
      status: "succeeded" | "failed",
      result: unknown,
    ) => ({
      id: `00000000-0000-4000-8000-0000000000e${n}`,
      operation: "set_agent_mcp",
      target_ref: {
        resource: { kind: "agent", id: AGENT_ID },
        workspace_id: null,
      },
      status,
      result,
      error:
        status === "failed"
          ? { code: "REVISION_CONFLICT", message: "not saved" }
          : null,
      created_at: `2026-10-11T01:00:${10 + n}.000Z`,
      updated_at: `2026-10-11T01:00:${10 + n}.000Z`,
    });
    const server = agentServer({
      activity: [
        receipt(1, "succeeded", {
          before: null,
          after: {
            server: "docs",
            allowed_tools: ["mcp__docs__read"],
            credential_refs: ["docs-key"],
            token: "sk-LEAKED-VALUE",
          },
        }),
        receipt(2, "succeeded", {
          before: {
            server: "docs",
            allowed_tools: ["mcp__docs__read"],
            credential_refs: ["docs-key"],
          },
          after: { server: null, allowed_tools: [], credential_refs: [] },
        }),
        receipt(3, "failed", {}),
      ],
    });
    await releasedTwice(server);
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    const rows = () =>
      [
        ...screen.getByRole("table").querySelectorAll('[data-kind="access"]'),
      ] as HTMLElement[];
    await waitFor(() => expect(rows()).toHaveLength(2));
    const [second, first] = rows();
    expect(first?.textContent).toContain("MCP 설정 저장");
    expect(first?.textContent).toContain(
      "바로 반영되며, 설정을 되돌려도 바뀌지 않습니다.",
    );
    expect(first?.textContent).not.toContain("저장소와 GitHub");
    expect(first?.textContent).toContain("처음 저장");
    expect(first?.textContent).toContain(
      "이후: 서버 docs · 도구 mcp__docs__read · 자격 증명 docs-key",
    );
    expect(second?.textContent).toContain(
      "이전: 서버 docs · 도구 mcp__docs__read · 자격 증명 docs-key",
    );
    expect(second?.textContent).toContain(
      "이후: 서버 없음 · 도구 없음 · 자격 증명 없음",
    );
    expect(table.textContent).not.toContain("sk-LEAKED-VALUE");
    expect(within(first as HTMLElement).queryByRole("button")).toBeNull();
  });

  test("GitHub 기록을 못 읽어도 릴리스 기록은 그대로 보인다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}/github/activity`]: () =>
        apiError(403, "FORBIDDEN", "No access"),
    });
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(table.querySelector('[data-kind="access"]')).toBeNull();
  });
  test("릴리스마다 직전 릴리스 대비 바뀐 것을 보이고, 자격 증명은 값 없이 변경됨으로만 보인다", async () => {
    const user = await setupUser();
    const server = agentServer();
    await seedRelease(server);
    const first = server.versions[0] as (typeof server.versions)[number];
    server.versions.push({
      ...first,
      id: "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
      version_no: 2,
      content_sha256: "f".repeat(64),
      // A field no release change shows, so the second save makes a release.
      card: { ...first.card, instructions: "환불도 맡는다." },
    });
    await seedRelease(server);
    const [older, newer] = server.releases as [
      (typeof server.releases)[number],
      (typeof server.releases)[number],
    ];
    const github = {
      push_approval: true,
      features: {
        workflows: false,
        actions: false,
        checks: false,
        issues: false,
        review: true,
      },
      actions_allow: [],
    };
    Object.assign(older, {
      runtime_config_snapshot: { env_ref: "env:OLD_SECRET_NAME" },
      policy_pins: { github: { ...github, repositories: ["sample-app"] } },
    });
    Object.assign(newer, {
      runtime_config_snapshot: { env_ref: "env:NEW_SECRET_NAME" },
      policy_pins: {
        github: { ...github, repositories: ["sample-app", "agent-skills"] },
      },
    });
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const table = await screen.findByRole("table");
    const [newRow, oldRow] = within(table).getAllByRole("row").slice(1) as [
      HTMLElement,
      HTMLElement,
    ];
    expect(within(oldRow).getByText("첫 설정")).toBeTruthy();
    await user.click(
      within(newRow).getByRole("button", {
        name: "바뀐 것: 허용 저장소 · 자격 증명",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: `${formatSettingLabel(newer.label)}에서 바뀐 것`,
    });
    const repositories = within(dialog).getByRole("region", {
      name: "허용 저장소",
    });
    expect(within(repositories).getByText("+ agent-skills")).toBeTruthy();
    const secrets = within(dialog).getByRole("region", { name: "자격 증명" });
    expect(within(secrets).getAllByText("변경됨")).toHaveLength(1);
    for (const value of ["OLD_SECRET_NAME", "NEW_SECRET_NAME"])
      expect(dialog.textContent).not.toContain(value);
    expect(dialog.textContent).toContain(
      `직전 설정 ${formatSettingLabel(older.label)}와 비교`,
    );
    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      document.activeElement ===
        within(newRow).getByRole("button", {
          name: "바뀐 것: 허용 저장소 · 자격 증명",
        }),
    ).toBe(true);
  });
  test("카드를 저장하면 릴리스 탭의 기록이 새 릴리스를 보인다", async () => {
    const server = agentServer();
    await seedRelease(server);
    renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(
      "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다.",
    );
    const table = await within(await findReleaseSection()).findByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(server.releases).toHaveLength(2);
  });
  test.each([
    [
      "이름이 하나라도 있으면 더는 쓰이지 않는다고 알린다",
      [{ name: "DEPLOY_ENV" }],
      "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다. 이 카드의 capabilities.env는 더는 쓰이지 않습니다. 그대로 저장되지만 새 세션에 변수는 전달되지 않습니다.",
    ],
    [
      "이름이 없으면 알리지 않는다",
      [],
      "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다.",
    ],
  ])("capabilities.env가 든 카드를 저장할 때 %s", async (_case, env, shown) => {
    const server = agentServer();
    const first = server.versions[0] as (typeof server.versions)[number];
    server.versions[0] = {
      ...first,
      card: {
        ...first.card,
        capabilities: { ...first.card.capabilities, env },
      },
    };
    await seedRelease(server);
    renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(shown);
    expect(server.versions.at(-1)?.card.capabilities.env).toEqual(env);
  });
});

describe("두 탭 동시 되돌리기", () => {
  const confirmRollback = async (user: User) =>
    user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "이 설정으로 되돌리기",
      }),
    );

  test("늦은 탭은 덮어쓰지 않고(409) 재조회와 차이를 안내한 뒤에야 다시 되돌린다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const [first, second] = server.releases;
    // The fake server makes its releases a minute apart from 10:00 in Seoul.
    const label = (no: number) => `10월 11일 10:0${no - 1} · ${CONNECTION}`;
    const rollbackTo = (no: number) => ({
      name: `${label(no)}의 설정으로 되돌리기`,
    });

    const tabA = renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const tabB = renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const a = within(tabA.container);
    const b = within(tabB.container);
    const user = await setupUser();
    const rollbackB = await b.findByRole("button", rollbackTo(1));
    await user.click(await a.findByRole("button", rollbackTo(1)));
    await confirmRollback(user);
    expect(await a.findByText(/되돌렸습니다/)).toBeDefined();

    await user.click(rollbackB);
    await confirmRollback(user);
    const conflict = await b.findByText(
      "다른 곳에서 지금 설정을 먼저 바꿨습니다",
    );
    const panel = conflict.closest("section") as HTMLElement;
    expect(panel.textContent).toContain("덮어쓰지 않고 멈췄습니다");
    // The refusal shows by the button that caused it and takes focus.
    expect(
      b
        .getByRole("heading", { name: "변경 이력", level: 2 })
        .closest("section")
        ?.contains(panel),
    ).toBe(true);
    expect(document.activeElement?.contains(panel)).toBe(true);
    expect(b.queryByText(/되돌렸습니다/)).toBeNull();
    const fromB = tabB.api.calls.filter((c) => c.path.endsWith("/activate"));
    expect(fromB).toHaveLength(1);
    expect(fromB[0]?.body).toEqual({
      release_id: first?.id,
      expected_revision: 1,
    });

    await user.click(
      within(panel).getByRole("button", { name: "최신 상태 불러오기" }),
    );
    expect(
      await b.findByText(
        `보던 화면의 설정: ${label(2)}. 지금 설정: ${label(1)}. 아래 차이를 확인하고 필요하면 다시 그 설정을 쓰세요.`,
      ),
    ).toBeDefined();
    expect(b.getByText(`${label(2)} → ${label(1)}`)).toBeDefined();

    // Release 2 is now newer than the active one, and still gone back to.
    await user.click(await b.findByRole("button", rollbackTo(2)));
    await confirmRollback(user);
    expect(
      await b.findByText(new RegExp(`${label(2)}의 설정으로 되돌렸습니다`)),
    ).toBeDefined();
    const retry = tabB.api.calls.filter((c) => c.path.endsWith("/activate"));
    expect(retry.at(-1)?.body).toEqual({
      release_id: second?.id,
      expected_revision: 2,
    });
    expect(server.detail().agent.active_release_id).toBe(second?.id ?? "");
  });
});

describe("릴리스 되돌리기", () => {
  const rollbackButton = async () =>
    (
      await screen.findAllByRole("button", { name: /의 설정으로 되돌리기$/ })
    )[0] as HTMLElement;

  async function openConfirm(user: User) {
    await user.click(await rollbackButton());
    return within(await screen.findByRole("dialog"));
  }

  test("확인 창은 되돌릴 릴리스의 모델 연결을 보이고, 저장소 설정은 되돌리지 않는다고 알린다", async () => {
    const server = agentServer();
    await seedRelease(server);
    const first = server.versions[0] as (typeof server.versions)[number];
    server.versions.push({
      ...first,
      id: SECOND_VERSION,
      version_no: 2,
      content_sha256: "f".repeat(64),
      card: { ...CARD, model: "claude-haiku-5" },
    });
    await seedRelease(server, { connection: "anthropic-fast" });
    renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    const dialog = await openConfirm(user);
    expect(dialog.getByText("모델 연결: anthropic-main")).toBeDefined();
    expect(
      dialog.getByText("저장소와 GitHub 설정은 지금 그대로입니다."),
    ).toBeDefined();
    expect(dialog.getByText(/연결이 꺼졌거나/)).toBeDefined();
  });

  test("결과 줄은 되돌린 뒤 서버에서 다시 읽고 저장소 설정은 그대로라고 알린다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const { api } = renderAt(RELEASE_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await user.click(await rollbackButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "이 설정으로 되돌리기",
      }),
    );
    const line = await screen.findByText(/되돌렸습니다/);
    expect(line.textContent).toContain(
      "저장소와 GitHub 설정은 지금 그대로입니다.",
    );
    const order = api.calls.map((c) => `${c.method} ${c.path}`);
    const at = order.indexOf(`POST /v1/agents/${AGENT_ID}/activate`);
    expect(order.slice(at + 1)).toContain(`GET /v1/agents/${AGENT_ID}`);
  });

  const ACTIVATE = `POST /v1/agents/${AGENT_ID}/activate`;
  const DETAIL_READ = `GET /v1/agents/${AGENT_ID}`;
  type Answer = (request: Request) => Response | Promise<Response>;

  async function confirmRollback(user: User) {
    await user.click(await rollbackButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "이 설정으로 되돌리기",
      }),
    );
  }

  test("진행 중이던 상세 읽기가 있어도 결과 줄은 되돌린 뒤 새로 읽은 값으로 만든다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const read = server.routes[DETAIL_READ] as Answer;
    let hold = false;
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { services } = renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      // The held read answers with the state from before the rollback.
      [DETAIL_READ]: async (request) => {
        const answer = await read(request);
        if (hold) {
          hold = false;
          await gate;
        }
        return answer;
      },
    });
    const user = await setupUser();
    await rollbackButton();
    // The agent detail is the cached query whose answer lists releases.
    const detail = services.queryClient
      .getQueryCache()
      .findAll()
      .find((query) =>
        Array.isArray((query.state.data as AgentDetail)?.releases),
      );
    if (!detail) throw new Error("the agent detail is not cached");
    hold = true;
    void services.queryClient.refetchQueries({
      queryKey: detail.queryKey,
      exact: true,
    });
    await confirmRollback(user);
    const line = await screen.findByText(/되돌렸습니다/);
    expect(line.textContent).toContain("저장소와 GitHub 설정은");
    open();
  });

  test("응답이 사라져도 서버가 되돌렸으면 다시 읽어 되돌렸다고 말한다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const activate = server.routes[ACTIVATE] as Answer;
    renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [ACTIVATE]: async (request) => {
        await activate(request);
        throw new TypeError("Failed to fetch");
      },
    });
    await confirmRollback(await setupUser());
    const line = await screen.findByText(/되돌렸습니다/);
    expect(line.textContent).toContain("저장소와 GitHub 설정은");
    expect(screen.queryByText(/되돌리지 않았습니다/) === null).toBe(true);
  });

  test("응답이 사라지고 서버도 되돌리지 않았으면 되돌리지 않았다고 말한다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [ACTIVATE]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await confirmRollback(await setupUser());
    expect(await screen.findByText(/되돌리지 않았습니다/)).toBeDefined();
    expect(screen.queryByText(/되돌렸습니다/) === null).toBe(true);
  });

  test("응답이 사라진 사이 다른 릴리스로 또 바뀌었으면 유지됐다고 단정하지 않는다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const activate = server.routes[ACTIVATE] as Answer;
    const read = server.routes[DETAIL_READ] as Answer;
    const detailOf = async () =>
      (await (await read(new Request("https://console.test/"))).json()) as {
        agent: AgentDetail["agent"];
      };
    renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [ACTIVATE]: async (request) => {
        const was = (await detailOf()).agent;
        await activate(request);
        // Another admin re-activates the old release before the page re-reads.
        await activate(
          new Request("https://console.test/", {
            method: "POST",
            body: JSON.stringify({
              release_id: was.active_release_id,
              expected_revision: was.activation_revision + 1,
            }),
          }),
        );
        throw new TypeError("Failed to fetch");
      },
    });
    await confirmRollback(await setupUser());
    expect(await screen.findByText(/그 사이 지금 설정이/)).toBeDefined();
    expect(screen.queryByText(/되돌리지 않았습니다/) === null).toBe(true);
    expect(screen.queryByText(/되돌렸습니다/) === null).toBe(true);
  });

  test("응답이 사라진 뒤 상세 읽기가 계속 실패해도 확인하지 못했다는 안내는 화면에 남는다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const activate = server.routes[ACTIVATE] as Answer;
    const read = server.routes[DETAIL_READ] as Answer;
    let lost = false;
    renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [ACTIVATE]: async (request) => {
        await activate(request);
        lost = true;
        throw new TypeError("Failed to fetch");
      },
      [DETAIL_READ]: (request) => {
        if (!lost) return read(request);
        throw new TypeError("Failed to fetch");
      },
    });
    await confirmRollback(await setupUser());
    expect(
      await screen.findByText(/되돌렸는지 확인하지 못했습니다/),
    ).toBeDefined();
    expect(screen.queryByText(/되돌렸습니다/) === null).toBe(true);
  });

  test("응답이 사라지고 상태도 다시 읽지 못하면 되돌렸는지 확인하지 못했다고 말한다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const activate = server.routes[ACTIVATE] as Answer;
    const read = server.routes[DETAIL_READ] as Answer;
    let failNextRead = false;
    renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [ACTIVATE]: async (request) => {
        await activate(request);
        failNextRead = true;
        throw new TypeError("Failed to fetch");
      },
      [DETAIL_READ]: (request) => {
        if (!failNextRead) return read(request);
        failNextRead = false;
        throw new TypeError("Failed to fetch");
      },
    });
    await confirmRollback(await setupUser());
    expect(await screen.findByText(/확인하지 못했습니다/)).toBeDefined();
    expect(screen.queryByText(/되돌리지 않았습니다/) === null).toBe(true);
    expect(screen.queryByText(/되돌렸습니다/) === null).toBe(true);
  });

  test("되돌린 뒤 다시 읽지 못하면 확인하지 못했다고 하고 값을 지어내지 않는다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const read = server.routes[`GET /v1/agents/${AGENT_ID}`];
    let activated = false;
    renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [`POST /v1/agents/${AGENT_ID}/activate`]: async (request: Request) => {
        const answer =
          await server.routes[`POST /v1/agents/${AGENT_ID}/activate`](request);
        activated = true;
        return answer;
      },
      [`GET /v1/agents/${AGENT_ID}`]: () => {
        if (!activated) return read();
        activated = false;
        return apiError(503, "BACKEND_UNAVAILABLE", "unreachable");
      },
    });
    const user = await setupUser();
    await user.click(await rollbackButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "이 설정으로 되돌리기",
      }),
    );
    const line = await screen.findByText(/되돌렸습니다/);
    expect(line.textContent).toContain("결과는 확인하지 못했습니다");
  });

  test("거절되면 이유와 함께 지금 설정이 유지된다고 알린다", async () => {
    const server = agentServer();
    await releasedTwice(server);
    const { api } = renderAt(RELEASE_TAB, {
      ...meOk,
      ...server.routes,
      [`POST /v1/agents/${AGENT_ID}/activate`]: () =>
        apiError(
          422,
          "UNSUPPORTED_CAPABILITY",
          "card.model: model claude-sonnet-5 is not a model of connection anthropic-fast",
        ),
    });
    const user = await setupUser();
    await user.click(await rollbackButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "이 설정으로 되돌리기",
      }),
    );
    const refusal = await within(await findReleaseSection()).findByRole(
      "alert",
    );
    expect(refusal.textContent).toContain(
      "카드 모델 claude-sonnet-5을(를) 연결 anthropic-fast이(가) 제공하지 않아",
    );
    expect(refusal.textContent).toContain(
      "되돌리지 않았습니다. 지금 설정이 유지됩니다.",
    );
    expect(document.body.textContent).not.toContain("is not a model of");
    expect(server.detail().agent.active_release_id).toBe(
      server.releases[1]?.id ?? "missing",
    );
    expect(api.calls.filter((c) => c.path.endsWith("/activate"))).toHaveLength(
      1,
    );
  });
});

describe("편집 중 다른 곳의 저장", () => {
  function otherTabSaves(
    server: ReturnType<typeof agentServer>,
    saved: Partial<AgentCard> = { role: "다른 탭이 고친 역할" },
  ) {
    server.versions.push({
      ...(server.versions[0] as (typeof server.versions)[number]),
      id: "7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
      version_no: 2,
      card: { ...CARD, ...saved },
      content_sha256: "e".repeat(64),
    });
  }

  test("고치던 내용은 재조회로 사라지지 않고, 최신이 생겼다고 알린 뒤 원할 때만 불러온다", async () => {
    const server = agentServer();
    const { services } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    otherTabSaves(server);
    await services.queryClient.invalidateQueries({
      queryKey: keys.agent(AGENT_ID),
    });
    expect(
      await screen.findByText(
        "다른 곳에서 카드를 먼저 저장했습니다. 고치던 내용은 그대로 두었습니다. 이대로 저장하면 이 내용으로 바뀝니다.",
      ),
    ).toBeDefined();
    expect(
      (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
    ).toBe("en");
    await user.click(
      screen.getByRole("button", { name: "최신 카드 불러오기" }),
    );
    expect(
      (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
    ).toBe(CARD.language);
    expect(
      screen.queryByText(/다른 곳에서 카드를 먼저 저장했습니다/),
    ).toBeNull();
  });

  test("카드 편집에서 고른 연결로 저장하면 그 연결로 릴리스한다", async () => {
    const server = agentServer();
    await seedRelease(server);
    const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    const card = screen.getByRole("tabpanel", { name: "설정" });
    const cardConnection = (await within(card).findByLabelText(
      "모델 연결",
    )) as HTMLSelectElement;
    expect(cardConnection.value).toBe(CONNECTION);
    await user.selectOptions(cardConnection, "anthropic-fast");
    await user.selectOptions(
      within(card).getByLabelText("모델"),
      "claude-haiku-5",
    );
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(
      "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다.",
    );
    expect(
      (api.calls.find((c) => c.method === "PATCH")?.body as object) ?? {},
    ).toMatchObject({ connection_id: "anthropic-fast" });
    expect(server.releases.at(-1)?.connection_id).toBe("anthropic-fast");
  });

  describe("연결을 고른 저장", () => {
    test("이름과 함께 연결만 바꿔도 연결이 요청에 실린다", async () => {
      const server = agentServer();
      const { api } = renderAt(CARD_TAB, { ...meOk, ...server.routes });
      const user = await setupUser();
      await openCardEditor(user);
      const card = screen.getByRole("tabpanel", { name: "설정" });
      await user.selectOptions(
        await within(card).findByLabelText("모델 연결"),
        "anthropic-fast",
      );
      const name = within(card).getByLabelText("이름");
      await user.clear(name);
      await user.type(name, "새 이름");
      await user.click(screen.getByRole("button", { name: "저장" }));
      await waitFor(() =>
        expect(api.calls.some((c) => c.method === "PATCH")).toBe(true),
      );
      const body = api.calls.find((c) => c.method === "PATCH")?.body as {
        name?: string;
        connection_id?: string;
      };
      expect(body.name).toBe("새 이름");
      expect(body.connection_id).toBe("anthropic-fast");
    });

    test("적용하지 못한 저장을 고치면 그 저장의 연결로 보낸다", async () => {
      const server = agentServer();
      const waiting = () => {
        const body = server.detail();
        return {
          ...body,
          draft: {
            version_id: body.versions[0]?.id as string,
            connection_id: "anthropic-fast",
            failure: "release_refused",
          },
        };
      };
      const { api } = renderAt(CARD_TAB, {
        ...meOk,
        ...server.routes,
        [`GET /v1/agents/${AGENT_ID}`]: () => json(200, waiting()),
      });
      const user = await setupUser();
      await openCardEditor(user);
      await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
      await user.click(screen.getByRole("button", { name: "저장" }));
      await waitFor(() =>
        expect(api.calls.some((c) => c.method === "PATCH")).toBe(true),
      );
      const body = api.calls.find((c) => c.method === "PATCH")?.body as {
        connection_id?: string;
      };
      expect(body.connection_id).toBe("anthropic-fast");
    });

    test("버리기는 활성 릴리스의 연결로 지금 카드를 다시 저장한다", async () => {
      const server = agentServer();
      await seedRelease(server);
      const withDraft = () => {
        const body = server.detail();
        return {
          ...body,
          draft: {
            version_id: body.versions[0]?.id as string,
            connection_id: "anthropic-fast",
            failure: "release_refused",
          },
        };
      };
      const { api } = renderAt(CARD_TAB, {
        ...meOk,
        ...server.routes,
        [`GET /v1/agents/${AGENT_ID}`]: () => json(200, withDraft()),
      });
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: "버리기" }));
      await waitFor(() =>
        expect(api.calls.some((c) => c.method === "PATCH")).toBe(true),
      );
      expect(
        (
          api.calls.find((c) => c.method === "PATCH")?.body as {
            connection_id?: string;
          }
        ).connection_id,
      ).toBe(CONNECTION);
    });
  });

  test("모델 안내는 고른 연결이 제공하는 모델만 고를 수 있다고 말하고 내부 파일 이름을 보이지 않는다", async () => {
    const server = agentServer();
    renderAt(DETAIL, { ...meOk, ...server.routes });
    const user = await setupUser();
    await openCardEditor(user);
    const describedBy = (field: HTMLElement) =>
      (field.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(describedBy(await screen.findByLabelText("모델"))).toContain(
      "고른 연결이 제공하는 모델 중에서 고릅니다",
    );
    expect(describedBy(await screen.findByLabelText("모델"))).not.toContain(
      "릴리스",
    );
  });

  test("연결이 제공하지 않는 모델로 거부된 저장은 영어 원문 없이 한국어로 알린다", async () => {
    const server = agentServer();
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: () =>
        json(200, {
          ...server.detail(),
          release: {
            status: "failed",
            reason: "model_not_in_connection",
            release_id: null,
            version_id: null,
          },
        }),
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    const refusal = await screen.findByText(/이 설정으로는 시험할 수 없습니다/);
    expect(refusal.textContent).toContain("연결이 제공하지 않는 모델입니다");
    expect(document.body.textContent).not.toContain("model_not_in_connection");
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(true);
  });

  test("연결 목록을 못 읽으면 이유를 보이고 저장하지 못하게 한다", async () => {
    const server = agentServer();
    renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      "GET /v1/connections": () =>
        apiError(503, "BACKEND_UNAVAILABLE", "The catalog cannot be read"),
    });
    const user = await setupUser();
    await openCardEditor(user);
    expect(
      (await screen.findAllByRole("alert")).map((a) => a.textContent),
    ).toContainEqual(
      expect.stringContaining("모델 목록을 불러오지 못해 저장할 수 없습니다"),
    );
    expect(
      (screen.getByRole("button", { name: "저장" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.queryByLabelText("모델 연결")).toBeNull();
    expect(screen.queryByLabelText("모델")).toBeNull();
  });

  test("카탈로그에 없는 카드 모델은 '카탈로그에 없음'으로 남고, 손대지 않으면 그대로 저장한다", async () => {
    const server = agentServer();
    const legacy = (body: ReturnType<typeof server.detail>) => ({
      ...body,
      versions: body.versions.map((v) => ({
        ...v,
        card: { ...v.card, model: "claude-legacy-4" },
      })),
    });
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}`]: () => json(200, legacy(server.detail())),
      [`PATCH /v1/agents/${AGENT_ID}`]: () =>
        json(200, {
          ...legacy(server.detail()),
          release: {
            status: "unchanged",
            reason: null,
            release_id: null,
            version_id: null,
          },
        }),
    });
    const user = await setupUser();
    await openCardEditor(user);
    const model = (await screen.findByLabelText("모델")) as HTMLSelectElement;
    expect(model.getAttribute("data-slot")).toBe("native-select");
    expect(model.value).toBe("claude-legacy-4");
    expect(model.selectedOptions[0]?.textContent).toBe(
      "claude-legacy-4 · 카탈로그에 없음",
    );
    const described = (model.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(described).toContain("카탈로그에 없어");
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/저장했습니다/);
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect((patch?.body as { card: { model: string } }).card.model).toBe(
      "claude-legacy-4",
    );
  });

  test("저장 응답을 기다리는 동안 이어서 쓴 내용은 응답이 와도 남는다", async () => {
    const server = agentServer();
    const patch = server.routes[`PATCH /v1/agents/${AGENT_ID}`];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
        await gate;
        return patch ? patch(request) : json(500, {});
      },
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    // Changed again while the save is in flight.
    await user.selectOptions(screen.getByLabelText("답변 언어"), "ko");
    release();
    expect(
      await screen.findByText(/^저장했지만 이 설정으로는 시험할 수 없습니다/),
    ).toBeDefined();
    expect(
      (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
    ).toBe("ko");
    expect(
      screen.queryByText(/다른 곳에서 카드를 먼저 저장했습니다/),
    ).toBeNull();
  });

  test("저장 중 다른 곳에서 바꾼 이름은 손대지 않은 칸에 들어오고, 다음 저장이 되돌리지 않는다", async () => {
    const server = agentServer();
    const patch = server.routes[`PATCH /v1/agents/${AGENT_ID}`];
    if (!patch) throw new Error("no PATCH route");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = true;
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
        if (held) {
          held = false;
          await gate;
        }
        return patch(request);
      },
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await user.selectOptions(screen.getByLabelText("답변 언어"), "ko");
    // Another tab renames the agent while the save is in flight.
    await patch(
      new Request("http://test/", {
        method: "PATCH",
        body: JSON.stringify({ name: "다른 곳 이름" }),
      }),
    );
    release();
    await screen.findByText(/^저장했지만 이 설정으로는 시험할 수 없습니다/);
    expect((screen.getByLabelText("이름") as HTMLInputElement).value).toBe(
      "다른 곳 이름",
    );
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(2),
    );
    const last = api.calls.filter((c) => c.method === "PATCH").at(-1);
    expect(last?.body).not.toHaveProperty("name");
    // The language chosen while the first save was in flight is what goes.
    expect((last?.body as { card: { language: string } }).card.language).toBe(
      "ko",
    );
  });

  test("저장 중 원래 이름으로 되돌린 입력은 응답이 와도 남고, 다음 저장이 그 이름을 보낸다", async () => {
    const server = agentServer();
    const patch = server.routes[`PATCH /v1/agents/${AGENT_ID}`];
    if (!patch) throw new Error("no PATCH route");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = true;
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`PATCH /v1/agents/${AGENT_ID}`]: async (request: Request) => {
        if (held) {
          held = false;
          await gate;
        }
        return patch(request);
      },
    });
    const user = await setupUser();
    await openCardEditor(user);
    const name = screen.getByLabelText("이름") as HTMLInputElement;
    await user.clear(name);
    await user.type(name, "새 이름");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await user.clear(name);
    await user.type(name, "결제 담당");
    release();
    await screen.findByText("이름과 설명을 저장했습니다. 바로 반영됩니다.");
    expect((screen.getByLabelText("이름") as HTMLInputElement).value).toBe(
      "결제 담당",
    );
    await user.click(await screen.findByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(2),
    );
    expect(api.calls.filter((c) => c.method === "PATCH").at(-1)?.body).toEqual({
      name: "결제 담당",
    });
  });

  test("모델 목록을 못 불러와도 이름·설명만 고친 저장은 막지 않는다", async () => {
    const server = agentServer();
    const { api } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      "GET /v1/connections": () =>
        apiError(503, "BACKEND_UNAVAILABLE", "The catalog cannot be read"),
    });
    const user = await setupUser();
    await openCardEditor(user);
    const save = screen.getByRole("button", {
      name: "저장",
    }) as HTMLButtonElement;
    await user.type(screen.getByLabelText("설명"), DESCRIPTION);
    expect(save.disabled).toBe(false);
    await user.click(save);
    await screen.findByText("이름과 설명을 저장했습니다. 바로 반영됩니다.");
    expect(api.calls.find((c) => c.method === "PATCH")?.body).toEqual({
      description: DESCRIPTION,
    });
  });

  test("다른 에이전트로 옮기면 이전 에이전트의 편집을 들고 가지 않는다", async () => {
    const server = agentServer();
    const OTHER = "9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b";
    const other = server.detail();
    const otherDetail = {
      ...other,
      agent: { ...other.agent, id: OTHER, slug: "refund", name: "환불 담당" },
      versions: other.versions.map((v) => ({
        ...v,
        agent_id: OTHER,
        card: { ...CARD, role: "환불 문의 담당" },
      })),
    };
    const { api, history } = renderAt(`/agents/${OTHER}?tab=card`, {
      ...meOk,
      ...server.routes,
      [`GET /v1/agents/${OTHER}`]: () => json(200, otherDetail),
      [`PATCH /v1/agents/${OTHER}`]: () =>
        json(200, {
          ...otherDetail,
          release: {
            status: "unchanged",
            reason: null,
            release_id: null,
            version_id: null,
          },
        }),
    });
    // Visit the other agent first so it is cached when we come back to it.
    await screen.findByRole("heading", { name: "환불 담당" });
    history.push(CARD_TAB);
    await screen.findByRole("heading", { name: "결제 담당" });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    history.push(`/agents/${OTHER}?tab=card`);
    await screen.findByRole("heading", { name: "환불 담당" });
    await openCardEditor(user);
    expect(
      (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
    ).toBe("ko");
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/저장했습니다/);
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.path).toBe(`/v1/agents/${OTHER}`);
    expect(JSON.stringify(patch?.body)).not.toContain('"language":"en"');
  });

  test("카드만 고쳤으면 다른 곳의 이름 변경을 되돌리지 않는다", async () => {
    const server = agentServer();
    let renamed = false;
    const get = () => {
      const detail = server.detail();
      return json(200, {
        ...detail,
        agent: { ...detail.agent, name: renamed ? "청구 담당" : "결제 담당" },
      });
    };
    const { api, services } = renderAt(CARD_TAB, {
      ...meOk,
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}`]: get,
    });
    const user = await setupUser();
    await openCardEditor(user);
    await user.selectOptions(await screen.findByLabelText("답변 언어"), "en");
    renamed = true;
    await services.queryClient.invalidateQueries({
      queryKey: keys.agent(AGENT_ID),
    });
    await screen.findByRole("heading", { name: "청구 담당" });
    await user.click(screen.getByRole("button", { name: "저장" }));
    await screen.findByText(/^저장했지만 이 설정으로는 시험할 수 없습니다/);
    const patch = api.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).not.toHaveProperty("name");
  });

  test("고친 것이 없으면 최신 카드를 그대로 받아들인다", async () => {
    const server = agentServer();
    const { services } = renderAt(DETAIL, { ...meOk, ...server.routes });
    await openCardEditor(await setupUser());
    await screen.findByLabelText("답변 언어");
    otherTabSaves(server, { language: "en" });
    await services.queryClient.invalidateQueries({
      queryKey: keys.agent(AGENT_ID),
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
      ).toBe("en"),
    );
    expect(screen.queryByText(/다른 곳에서 카드를 저장해/)).toBeNull();
  });
});

describe("식별자와 상태 문구", () => {
  test("slug는 이름을 따라 채워지다가 직접 고치면 멈춘다", async () => {
    renderAt("/agents/new", { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    const slug = (await screen.findByLabelText("식별자")) as HTMLInputElement;
    expect(
      document.getElementById(slug.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("워크스페이스에서 겹칠 수 없고");
    await user.type(screen.getByLabelText("이름"), "Billing Bot 2");
    expect(slug.value).toBe("billing-bot-2");
    // What the name gives stays in sight beside the label.
    expect(screen.getByText("이름에서: billing-bot-2")).toBeDefined();
    await user.clear(slug);
    await user.type(slug, "pay");
    await user.type(screen.getByLabelText("이름"), "!");
    expect(slug.value).toBe("pay");
  });

  const describedAs = (
    server: ReturnType<typeof agentServer>,
    description: string | null,
    role?: string,
  ) => {
    const detail = server.detail();
    return {
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        json(200, {
          ...detail,
          agent: { ...detail.agent, description },
          versions: detail.versions.map((v) => ({
            ...v,
            card: role === undefined ? v.card : { ...v.card, role },
          })),
        }),
    };
  };

  test("상세 머리는 상태 배지와 설명만 두고 식별자는 상세 설정 탭에 둔다", async () => {
    renderAt(DETAIL, { ...meOk, ...describedAs(agentServer(), DESCRIPTION) });
    const heading = await screen.findByRole("heading", { level: 1 });
    const head = heading.closest("[data-slot=page-header]") as HTMLElement;
    expect(within(head).getByText("게시 전")).toBeDefined();
    expect(within(head).getByText(DESCRIPTION)).toBeDefined();
    expect(within(head).queryByText(/billing/)).toBeNull();
    const card = screen.getByRole("region", {
      name: "에이전트 카드",
      hidden: true,
    });
    expect(within(card).getByText("billing")).toBeDefined();
    expect(screen.queryByText(/000000000001/)).toBeNull();
  });

  const pageHead = async () =>
    (await screen.findByRole("heading", { level: 1 })).closest(
      "[data-slot=page-header]",
    ) as HTMLElement;

  test("설명이 없으면 카드의 이전 역할이 대신한다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...describedAs(agentServer(), null, "옛 역할"),
    });
    expect(within(await pageHead()).getByText("옛 역할")).toBeDefined();
  });

  test("비운 설명은 이전 역할도 보이지 않는다", async () => {
    renderAt(DETAIL, {
      ...meOk,
      ...describedAs(agentServer(), "", "옛 역할"),
    });
    expect(within(await pageHead()).queryByText("옛 역할")).toBeNull();
  });
});

describe("새 에이전트: 브라우저 history", () => {
  const LEAVE_TITLE = "저장하지 않고 나갈까요?";
  const back = async () => {
    act(() => window.history.back());
    // happy-dom delivers popstate on a timer.
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  test("초안 저장 뒤 뒤로 가면 하는 일 → 이름 → 목록이고, 새로고침 뒤에도 같은 길이다", async () => {
    const server = agentServer();
    const { api, reload } = openInBrowser("/agents", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "새 에이전트" }),
    );
    await toJobStep(user);
    await fillJob(user);
    await atStep("시험");
    expect(stepsInState()).toEqual(["name", "job", "preview"]);

    reload();
    await atStep("시험");
    expect(stepsInState()).toEqual(["name", "job", "preview"]);
    await back();
    await atStep("하는 일");
    expect(stepsInState()).toEqual(["name", "job"]);
    await back();
    await atStep("이름");
    expect(stepsInState()).toEqual(["name"]);
    await back();
    await waitFor(() => expect(window.location.pathname).toBe("/agents"));
    await screen.findByRole("link", { name: "결제 담당" });
    expect(screen.queryByText(LEAVE_TITLE)).toBeNull();
    expect(
      api.calls.filter((c) => c.method === "POST" && c.path === "/v1/agents"),
    ).toHaveLength(1);
  });

  test("하는 일 입력은 저장하지 않아도 새로고침 뒤에 남는다", async () => {
    const { reload } = openInBrowser("/agents/new", {
      ...meOk,
      ...agentServer().routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await user.selectOptions(await screen.findByLabelText("모델"), CARD.model);
    await waitFor(() =>
      expect(JSON.stringify(window.history.state)).toContain(CARD.model),
    );

    reload();
    await atStep("하는 일");
    expect(
      ((await screen.findByLabelText("모델")) as HTMLSelectElement).value,
    ).toBe(CARD.model);
  });

  test("월 예산만 고쳐도 새로고침 뒤에 남고 나갈 때 묻으며, 저장한 뒤에는 묻지 않는다", async () => {
    const { reload } = openInBrowser("/agents/new", {
      ...meOk,
      ...agentServer().routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    const field = () =>
      screen.findByLabelText<HTMLInputElement>("월 예산 (USD)");
    await user.clear(await field());
    await user.type(await field(), "50");
    await waitFor(() =>
      expect(JSON.stringify(window.history.state)).toContain('"budget":"50"'),
    );

    reload();
    await atStep("하는 일");
    expect((await field()).value).toBe("50");
    expect(unloadBlocked()).toBe(true);
    await fillJob(user);
    await atStep("시험");
    expect(unloadBlocked()).toBe(false);

    reload();
    await atStep("시험");
    expect(unloadBlocked()).toBe(false);
    await back();
    await atStep("하는 일");
    expect((await field()).value).toBe("50");
    await user.clear(await field());
    await user.type(await field(), "70");
    expect(unloadBlocked()).toBe(true);
  });

  test("담당 팀을 묻기 전에 남겨 둔 하는 일 단계는 새로고침 뒤 처음부터 연다", async () => {
    const { api, reload } = openInBrowser("/agents/new", {
      ...meOk,
      ...agentServer().routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await waitFor(() => expect(stepsInState()).toContain("job"));
    const state = window.history.state as Record<string, unknown>;
    const histories = state["new-agent.histories"] as {
      context: Record<string, unknown>;
    }[];
    window.history.replaceState(
      {
        ...state,
        "new-agent.histories": histories.map(
          ({ context: { managing_team_id: _, ...context }, ...entry }) => ({
            ...entry,
            context,
          }),
        ),
      },
      "",
    );

    reload();
    await atStep("이름");
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("저장하지 않은 입력이 있으면 흐름을 떠나기 전에 묻고, 단계 사이 이동은 묻지 않는다", async () => {
    openInBrowser("/agents", { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "새 에이전트" }),
    );
    await toJobStep(user);
    await user.selectOptions(await screen.findByLabelText("모델"), CARD.model);
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(true);

    await back();
    await atStep("이름");
    expect(screen.queryByText(LEAVE_TITLE)).toBeNull();
    await back();
    const dialog = await screen.findByRole("dialog", { name: LEAVE_TITLE });
    await user.click(within(dialog).getByRole("button", { name: "계속 쓰기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.pathname).toBe("/agents/new");
    await atStep("이름");

    await user.click(screen.getByRole("button", { name: "다음" }));
    await atStep("하는 일");
    expect((screen.getByLabelText("모델") as HTMLSelectElement).value).toBe(
      CARD.model,
    );
    await user.click(
      within(screen.getByRole("navigation", { name: "주요 메뉴" })).getByRole(
        "link",
        { name: "에이전트 관리" },
      ),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", { name: LEAVE_TITLE }),
      ).getByRole("button", { name: "나가기" }),
    );
    await waitFor(() => expect(window.location.pathname).toBe("/agents"));
  });

  const unloadBlocked = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  test("저장한 뒤에는 묻지 않고 나간다: 앞뒤 공백을 다듬은 이름도 저장한 것으로 본다", async () => {
    openInBrowser("/agents/new", { ...meOk, ...agentServer().routes });
    const user = await setupUser();
    await user.type(await screen.findByLabelText("이름"), "  결제 담당 ");
    await user.type(screen.getByLabelText("식별자"), "billing");
    await user.click(screen.getByRole("button", { name: "다음" }));
    await atStep("하는 일");
    await fillJob(user);
    await atStep("시험");
    expect(unloadBlocked()).toBe(false);
    await user.click(screen.getByRole("link", { name: "나중에 게시" }));
    await waitFor(() => expect(window.location.pathname).toBe(DETAIL));
    expect(screen.queryByText(LEAVE_TITLE)).toBeNull();
  });

  test("남겨 둔 입력을 고친 직후 저장해도 새로고침 뒤에는 저장한 입력이 남는다", async () => {
    const { api, reload } = openInBrowser("/agents/new", {
      ...meOk,
      ...agentServer().routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await user.selectOptions(await screen.findByLabelText("모델"), CARD.model);
    await waitFor(() =>
      expect(JSON.stringify(window.history.state)).toContain(CARD.model),
    );
    await user.selectOptions(screen.getByLabelText("답변 언어"), "en");
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    const sent = (posted(api, "/v1/agents") as { card: { language: string } })
      .card.language;
    expect(sent).toBe("en");

    reload();
    await atStep("시험");
    expect(unloadBlocked()).toBe(false);
    await back();
    await atStep("하는 일");
    expect(
      (screen.getByLabelText("답변 언어") as HTMLSelectElement).value,
    ).toBe(sent);
  });
});

describe("새 에이전트: 고른 연결", () => {
  test("저장한 연결은 새로고침 뒤 하는 일 단계로 돌아와도 그대로 골라져 있다", async () => {
    const server = agentServer();
    const { api, reload } = openInBrowser("/agents/new", {
      ...meOk,
      ...server.routes,
    });
    const user = await setupUser();
    await toJobStep(user);
    await user.selectOptions(await connectionSelect(), "anthropic-fast");
    await user.selectOptions(
      await screen.findByLabelText("모델"),
      "claude-haiku-5",
    );
    await user.click(screen.getByRole("button", { name: "저장하고 시험하기" }));
    await atStep("시험");
    expect(
      (posted(api, "/v1/agents") as { connection_id: string }).connection_id,
    ).toBe("anthropic-fast");

    reload();
    await atStep("시험");
    act(() => window.history.back());
    await atStep("하는 일");
    expect((await connectionSelect()).value).toBe("anthropic-fast");
  });
});

describe("에이전트 머리 경로", () => {
  // The line above the title; the name itself is only in the title.
  const trailAbove = async (title: string) => {
    const heading = await screen.findByRole("heading", {
      level: 1,
      name: title,
    });
    const trail = await screen.findByRole("navigation", { name: "위치" });
    // The title's line: the heading, with its state tag when it has one.
    expect(trail.nextElementSibling?.contains(heading)).toBe(true);
    return trail;
  };

  test("상세는 제목 위에 에이전트 목록으로 가는 링크 하나가 있다", async () => {
    renderAt(DETAIL, { ...meOk, ...agentServer().routes });
    const trail = await trailAbove("결제 담당");
    expect(trail.textContent).toBe("에이전트 관리");
    expect(
      within(trail)
        .getByRole("link", { name: "에이전트 관리" })
        .getAttribute("href"),
    ).toBe("/agents");
  });

  test("새 에이전트는 주소 끝에 /가 붙어도 목록으로 가는 링크를 보인다", async () => {
    renderAt("/agents/new/", { ...meOk, ...agentServer().routes });
    const trail = await trailAbove("새 에이전트");
    expect(
      within(trail)
        .getByRole("link", { name: "에이전트 관리" })
        .getAttribute("href"),
    ).toBe("/agents");
  });

  test("열어 둔 에이전트를 다시 불러오다 실패하면 경로도 함께 지운다", async () => {
    const server = agentServer();
    let visible = true;
    const { services } = renderAt(DETAIL, {
      ...meOk,
      ...server.routes,
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        visible
          ? json(200, server.detail())
          : apiError(404, "NOT_FOUND", "Agent not found"),
    });
    await trailAbove("결제 담당");

    visible = false;
    await act(() =>
      services.queryClient.refetchQueries({
        queryKey: keys.agent(AGENT_ID),
        exact: true,
      }),
    );
    await screen.findByRole("heading", { name: "에이전트를 찾을 수 없습니다" });
    // The not-found screen's own link is the way back.
    expect(screen.queryByRole("navigation", { name: "위치" })).toBeNull();
  });
});
