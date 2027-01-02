import { afterEach, describe, expect, test } from "bun:test";
import type {
  AgentDetail,
  ConnectionOption,
  SessionDetail,
} from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  type Recorded,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { sessionCommand, sessionMenu } from "../test-support/session-parts.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

afterEach(() => setViewport({ width: 1440, height: 900 }));

const AT = "2026-12-17T05:00:00.000Z";
const SESSION_ID = crypto.randomUUID();
const OPENED = crypto.randomUUID();
const PATH = `/v1/sessions/${SESSION_ID}`;
const GO = "새 세션에서 이어 하기";
const TO_TEAM = "팀 세션에서 이어 하기";
const WRITE = "이어서 요청할 내용";

const detail = {
  id: SESSION_ID,
  title: "결제 점검",
  revision: 4,
  admission_state: "active",
  status: "idle",
  runtime: null,
  repository_id: "demo",
  current_turn_id: null,
  queued_turn_count: 0,
  model: null,
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
  execution: null,
  checkpoint_revision: 0,
  pending_request_count: 0,
  attention: null,
  channel: "web",
  created_by: { user_id: USER_ID, display_name: "Owner" },
  agent: {
    id: AGENT_ID,
    name: "결제 담당",
    settings_label: null,
    settings_is_active: true,
  },
  controllable: true,
  view_only: false,
  carry_on: { private_refused: null, team_refused: "not_private" },
  durability: {
    last_transcript_persisted_at: AT,
    checkpoint_committed_at: AT,
    checkpoint_revision: 0,
    last_completed_turn_id: "1",
    last_checkpointed_turn_id: "1",
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail;

const viewer = {
  controllable: false,
  view_only: true,
  created_by: { user_id: crypto.randomUUID(), display_name: "김하나" },
};
const onlyMine = { private_refused: null, team_refused: null };

const turn = {
  asked: "배포 전에 무엇을 봐야 해?",
  asked_by: "김하나",
  answered: "대기 시간을 먼저 봅니다.",
  said_at: AT,
  withheld: false,
};

type Routes = Record<
  string,
  (request: Request) => Response | Promise<Response>
>;

async function routes(
  over: Record<string, unknown> = {},
  {
    scope = "workspace",
    paused = false,
    restarted = false,
    answer,
  }: {
    scope?: string;
    paused?: boolean;
    restarted?: boolean;
    answer?: () => Response;
  } = {},
): Promise<Routes> {
  const server = agentServer({ settingsRepository: "sample-app" });
  const agent = server.routes as Routes;
  await agent[`PATCH /v1/agents/${AGENT_ID}`]?.(
    new Request(`http://test/v1/agents/${AGENT_ID}`, {
      method: "PATCH",
      body: JSON.stringify({ connection_id: "anthropic-main" }),
    }),
  );
  const read = agent[`GET /v1/agents/${AGENT_ID}`] as () => Response;
  return {
    ...agent,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/agents/${AGENT_ID}`]: async () => {
      const body = (await read().json()) as { agent: object };
      return json(200, {
        ...body,
        agent: { ...body.agent, ...(paused ? { status: "paused" } : {}) },
      });
    },
    [`GET ${PATH}`]: () => json(200, { ...detail, ...over }),
    [`GET /v1/sessions/${OPENED}`]: () =>
      json(200, { ...detail, id: OPENED, title: "이어 한 세션" }),
    [`GET ${PATH}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET ${PATH}/events`]: (request: Request) =>
      new Promise<Response>((_, reject) =>
        request.signal.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      ),
    [`GET ${PATH}/share`]: () =>
      json(200, {
        session_id: SESSION_ID,
        scope,
        user_ids: [],
        team_ids: [],
        revision: 1,
        updated_by: null,
        updated_at: null,
        audience_limited: false,
      }),
    [`GET ${PATH}/restarts`]: () =>
      json(200, {
        can_rearm: false,
        items: restarted
          ? [
              {
                at: AT,
                by: null,
                through_turn_id: "1",
                closed: false,
                stopped_turn: false,
                requests_cancelled: 0,
                items: [],
              },
            ]
          : [],
      }),
    [`GET ${PATH}/carry`]: () => json(200, { items: [turn] }),
    [`POST ${PATH}/carry`]: () =>
      answer?.() ??
      json(201, {
        session_id: OPENED,
        turn_id: "1",
        receipt_id: crypto.randomUUID(),
        receipt_status: "accepted",
        status: "queued",
      }),
  };
}

const foot = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-slot=carry-on]");
    if (!found) throw new Error("no bar yet");
    return found;
  });

const posts = (api: { calls: readonly Recorded[] }) =>
  api.calls.filter(
    (call) => call.method === "POST" && call.path === `${PATH}/carry`,
  );

describe("공유받은 세션의 글 칸 자리", () => {
  test("읽기만 하는 사람에게는 글 칸 대신 새 세션에서 이어 하기가 있고, 세션을 바꾸는 단추는 없다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, await routes(viewer));
    const bar = await foot();
    expect(bar.textContent).toBe(
      `공유받은 세션이라 읽기만 할 수 있습니다.${GO}`,
    );
    const go = await within(bar).findByRole("link", { name: GO });
    expect(go.getAttribute("href")).toBe(`/sessions/${SESSION_ID}/carry`);
    expect(document.querySelector("[data-slot=composer]")).toBeNull();
    for (const name of ["일시 정지", "새로 시작", "세션 종료"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    // One way on, not two.
    expect(screen.getAllByRole("link", { name: GO })).toHaveLength(1);
  });

  test("시작한 사람이 보기만 하게 됐으면 공유받았다고 하지 않고 까닭을 말한다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, await routes({ view_only: true }));
    expect((await foot()).textContent).toBe(
      `지금 볼 수 없는 기억 폴더를 읽은 세션이라 읽기만 할 수 있습니다.${GO}`,
    );
  });

  test.each([
    [
      "에이전트를 쓸 수 없으면",
      { agent: null, agent_hidden: true },
      {},
      "이 에이전트를 쓸 수 없어 새 세션을 열 수 없습니다.",
    ],
    [
      "에이전트가 멈춰 있으면",
      {},
      { paused: true },
      "에이전트가 멈춰 있어 새 세션을 열 수 없습니다.",
    ],
    [
      "새로 시작한 뒤 나눈 말이 없으면",
      { carry_on: { ...onlyMine, private_refused: "nothing_said" } },
      { restarted: true },
      "새로 시작한 뒤에 나눈 대화가 없어, 새 세션으로 이어 갈 것이 없습니다.",
    ],
    [
      "나눈 말이 아직 없으면",
      { carry_on: { ...onlyMine, private_refused: "nothing_said" } },
      {},
      "아직 나눈 대화가 없어, 새 세션으로 이어 갈 것이 없습니다.",
    ],
  ])("%s 단추가 꺼지고 까닭을 말한다", async (_, over, with_, why) => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      await routes({ ...viewer, ...over }, with_),
    );
    const bar = await foot();
    await waitFor(() => expect(bar.textContent).toContain(why));
    const go = within(bar).getByRole("button", { name: GO });
    expect(go.hasAttribute("disabled")).toBe(true);
    expect(
      document.getElementById(go.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain(why);
    expect(within(bar).queryByRole("link")).toBeNull();
  });

  test.each(["private_channel", "preview", "handed_work"])(
    "이어 갈 수 없는 세션(%s)에는 단추 없이 읽기만 한다고 말한다",
    async (private_refused) => {
      renderAt(
        `/sessions/${SESSION_ID}?tab=info`,
        await routes({
          ...viewer,
          carry_on: { ...onlyMine, private_refused },
        }),
      );
      expect((await foot()).textContent).toBe(
        "공유받은 세션이라 읽기만 할 수 있습니다.",
      );
      expect(screen.queryByRole("link", { name: GO })).toBeNull();
      expect(screen.queryByRole("button", { name: GO })).toBeNull();
    },
  );

  test("이 칸이 없는 서버의 세션에는 글 칸만 있고 이어 하기가 없다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({
        carry_on: undefined,
        view_only: undefined,
        controllable: undefined,
      }),
    );
    await sessionCommand("새로 시작");
    expect(document.querySelector("[data-slot=composer]")).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: GO })).toBeNull();
    expect(screen.queryByRole("link", { name: GO })).toBeNull();
  });

  test("이어 갈 말이 없으면 메뉴의 이어 하기가 꺼지고 까닭을 말한다", async () => {
    const { history } = renderAt(
      `/sessions/${SESSION_ID}`,
      await routes({
        carry_on: { ...onlyMine, private_refused: "nothing_said" },
      }),
    );
    const go = await sessionCommand(GO);
    expect(go.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(go.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("아직 나눈 대화가 없어, 새 세션으로 이어 갈 것이 없습니다.");
    await (await setupUser()).click(go);
    expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}`);
  });
});

describe("나만 보는 세션", () => {
  test("시작한 사람에게 팀 세션과 새 세션 두 길을 둔다", async () => {
    const { history } = renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes({ carry_on: onlyMine }, { scope: "private" }),
    );
    const team = await screen.findByRole("link", { name: TO_TEAM });
    expect(team.getAttribute("href")).toBe(
      `/sessions/${SESSION_ID}/carry?to=workspace`,
    );
    const go = await sessionCommand(GO);
    expect(
      within(await sessionMenu())
        .getAllByRole("menuitem")
        .map((item) => item.textContent)
        .slice(0, 3),
    ).toEqual(["새로 시작", GO, "세션 종료"]);
    await (await setupUser()).click(go);
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${SESSION_ID}/carry`),
    );
  });

  test.each([
    ["담당 팀에 속하지 않으면", "not_in_team"],
    ["1:1 대화에서 연 세션이라 나만 보면", "stays_private"],
  ])("%s 팀 세션으로 가는 길이 없다", async (_, team_refused) => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes(
        { carry_on: { private_refused: null, team_refused } },
        { scope: "private" },
      ),
    );
    await sessionCommand(GO);
    // The way stands beside who sees it, which is read apart.
    await screen.findAllByText("나만 보기");
    expect(screen.queryByRole("link", { name: TO_TEAM })).toBeNull();
    expect(screen.queryByRole("button", { name: TO_TEAM })).toBeNull();
  });

  test("담당 팀이 없으면 단추가 꺼지고 까닭을 말한다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}?tab=info`,
      await routes(
        { carry_on: { private_refused: null, team_refused: "no_team" } },
        { scope: "private" },
      ),
    );
    const team = await screen.findByRole("button", { name: TO_TEAM });
    expect(team.hasAttribute("disabled")).toBe(true);
    expect(
      document.getElementById(team.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("이 에이전트를 맡은 팀이 없거나 보관되어 팀 세션을 열 수 없습니다.");
  });
});

describe("이어 하는 새 세션", () => {
  const box = () => screen.findByRole("textbox", { name: WRITE });

  test("이어받을 대화를 먼저 보이고, 첫 메시지를 보낼 때 세션을 만들어 그리로 간다", async () => {
    const { api, history } = renderAt(
      `/sessions/${SESSION_ID}/carry`,
      await routes(viewer),
    );
    expect(await screen.findByText(turn.asked)).toBeTruthy();
    expect(screen.getByText(turn.answered)).toBeTruthy();
    expect(document.body.textContent).toContain(
      "이 세션에서는 내가 볼 수 있는 기억만 읽습니다.",
    );
    expect(posts(api)).toEqual([]);
    const user = await setupUser();
    await user.type(await box(), "이어서 봐 줘");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${OPENED}`),
    );
    expect(posts(api).map((call) => call.body)).toEqual([
      { message: "이어서 봐 줘", share_scope: "private" },
    ]);
  });

  test("답을 잃은 턴은 그렇게 말하고, 답하지 않은 턴에는 그런 말이 없으며, 메시지로 세지 않는다", async () => {
    const lost = "이 답의 전부나 일부가 들었을 수 있는 파일을 잃었습니다";
    const items = [
      { ...turn, answered: null, answer_lost: true },
      { ...turn, asked: "둘째 부탁", answered: null },
    ];
    renderAt(`/sessions/${SESSION_ID}/carry`, {
      ...(await routes(viewer)),
      [`GET ${PATH}/carry`]: () => json(200, { items }),
    });
    const said = await screen.findByText(new RegExp(lost));
    const lines = [...(said.closest("ol, ul")?.children ?? [])].map(
      ({ textContent }) => textContent ?? "",
    );
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => line.includes(lost))).toEqual([
      false,
      true,
      false,
    ]);
    expect(lines[2]).toContain("둘째 부탁");
    expect(document.body.textContent).toContain("메시지 2개");
  });

  test("에이전트 설정을 볼 수 없는 사람도 화면이 한 번 열린 뒤 그대로 있고, 글을 써서 새 세션을 연다", async () => {
    const { api, history } = renderAt(`/sessions/${SESSION_ID}/carry`, {
      ...(await routes(viewer)),
      [`GET /v1/agents/${AGENT_ID}`]: () => apiError(404, "NOT_FOUND", "x"),
    });
    const reads = (path: string) =>
      api.calls.filter((call) => call.method === "GET" && call.path === path)
        .length;
    const write = await box();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(reads(`/v1/agents/${AGENT_ID}`)).toBeLessThanOrEqual(2);
    expect(reads(`${PATH}/carry`)).toBe(1);
    expect(write.isConnected).toBe(true);
    const user = await setupUser();
    await user.type(write, "이어서 봐 줘");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe(`/sessions/${OPENED}`),
    );
    expect(posts(api).map((call) => call.body)).toEqual([
      { message: "이어서 봐 줘", share_scope: "private" },
    ]);
  });

  test("옆 칸에 새 세션의 에이전트, 이어받은 세션, 공개 범위가 있고, 이어받은 사람의 말에는 이름이 보인다", async () => {
    renderAt(`/sessions/${SESSION_ID}/carry`, await routes(viewer));
    const asked = await screen.findByText(turn.asked);
    const info = within(
      await screen.findByRole("complementary", { name: "세션 정보" }),
    );
    expect(info.getByRole("heading", { name: "상세" })).toBeTruthy();
    const values = info
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(values).toEqual([
      ["에이전트", "결제 담당"],
      ["이어받은 세션", "결제 점검"],
      ["공개 범위", "나만 보기"],
    ]);
    expect(
      asked.closest("ol > li, ul > li")?.querySelector("p[aria-hidden]")
        ?.textContent,
    ).toBe("김하나");
  });

  test("팀 세션으로 가면 누가 보게 되는지 말하고 팀이 보는 세션으로 보낸다", async () => {
    const { api } = renderAt(
      `/sessions/${SESSION_ID}/carry?to=workspace`,
      await routes({ carry_on: onlyMine }, { scope: "private" }),
    );
    await screen.findByText(turn.asked);
    expect(document.body.textContent).toMatch(
      /첫 메시지를 보내면 .+의 사람이 이 대화를 볼 수 있습니다\./,
    );
    const user = await setupUser();
    await user.type(await box(), "팀과 보자");
    await user.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(posts(api).map((call) => call.body)).toEqual([
        { message: "팀과 보자", share_scope: "workspace" },
      ]),
    );
  });

  test("답이 오지 않은 글은 같은 키로 다시 보내고, 거절된 뒤에는 새 키를 쓴다", async () => {
    const answers = [
      () => apiError(503, "UNAVAILABLE", "later"),
      () =>
        apiError(409, "REQUEST_STALE", "x", false, {
          reason_code: "nothing_said",
        }),
      () => apiError(503, "UNAVAILABLE", "later"),
    ];
    const { api } = renderAt(
      `/sessions/${SESSION_ID}/carry`,
      await routes(viewer, {
        answer: () =>
          (answers.shift() ?? (() => apiError(500, "INTERNAL", "x")))(),
      }),
    );
    await screen.findByText(turn.asked);
    const user = await setupUser();
    await user.type(await box(), "이어서");
    for (const sent of [1, 2, 3]) {
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "보내기" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      await user.click(screen.getByRole("button", { name: "보내기" }));
      await waitFor(() => expect(posts(api)).toHaveLength(sent));
      const alert = await screen.findByRole("alert");
      if (sent === 2) {
        await waitFor(() =>
          expect(alert.textContent).toBe(
            "아직 나눈 대화가 없어, 새 세션으로 이어 갈 것이 없습니다.",
          ),
        );
      }
    }
    const keys = posts(api).map((call) => call.headers.get("Idempotency-Key"));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0] as string);
    expect(keys[2]).not.toBe(keys[1] as string);
    expect(((await box()) as HTMLTextAreaElement).value).toBe("이어서");
  });

  test("폰에서는 맨 위 줄이 새 세션이라 말하고 원래 세션으로 돌아가며, 탭 줄이 글 칸을 가리지 않는다", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt(`/sessions/${SESSION_ID}/carry`, await routes(viewer));
    await box();
    const back = screen.getByRole("link", { name: "뒤로" });
    expect(back.getAttribute("href")).toBe(`/sessions/${SESSION_ID}`);
    expect(back.closest("header")?.textContent).toContain("새 세션");
    expect(screen.queryByRole("link", { name: "더보기" })).toBeNull();
  });

  test("막힌 세션이면 글 칸이 꺼지고 까닭이 위에 있다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}/carry`,
      await routes(viewer, { paused: true }),
    );
    expect(((await box()) as HTMLTextAreaElement).disabled).toBe(true);
    expect(
      document.querySelector("[data-slot=carry-refused]")?.textContent,
    ).toContain("에이전트가 멈춰 있어 새 세션을 열 수 없습니다.");
  });

  const CONNECTION_GONE =
    "지금 설정의 모델 연결이 꺼졌거나 그 모델이 연결에서 빠져 세션을 시작할 수 없습니다. 쓸 수 있는 연결과 모델로 바꿔 저장하세요.";
  type Change = (served: {
    agent: AgentDetail;
    connections: ConnectionOption[];
  }) => { agent?: AgentDetail; connections?: ConnectionOption[] };
  const BLOCKED: Record<string, readonly [Change, string]> = {
    "월 예산이 0이다": [
      ({ agent }) => ({
        agent: {
          ...agent,
          agent: {
            ...agent.agent,
            awaiting_budget: { owners: ["정서윤"], more_owners: 0 },
          },
        },
      }),
      "월 예산이 $0이라 누가 불러도 움직이지 않습니다. 예산을 정하면 바로 움직입니다.",
    ],
    "지금 설정을 이 판이 읽을 수 없다": [
      ({ agent }) => ({ agent: { ...agent, active_settings: null } }),
      "을 이 판이 읽을 수 없어 세션을 시작하지 못했습니다.",
    ],
    "연결이 목록에 없다": [
      ({ connections }) => ({
        connections: connections.filter(({ id }) => id !== "anthropic-main"),
      }),
      CONNECTION_GONE,
    ],
    "모델이 연결에서 빠졌다, 연결이 다른 모델을 제공해도": [
      ({ connections }) => ({
        connections: connections.map((listed) =>
          listed.id === "anthropic-main"
            ? { ...listed, models: ["claude-haiku-5"] }
            : listed,
        ),
      }),
      CONNECTION_GONE,
    ],
  };
  /** The routes with the agent and the connections read as changed. */
  async function changed(change: Change): Promise<Routes> {
    const served = await routes(viewer);
    const read = async <T,>(path: string) =>
      (await (await served[path]?.(new Request("http://test/")))?.json()) as T;
    const at = `GET /v1/agents/${AGENT_ID}`;
    const agent = await read<AgentDetail>(at);
    const { items } = await read<{ items: ConnectionOption[] }>(
      "GET /v1/connections",
    );
    const now = change({ agent, connections: items });
    return {
      ...served,
      [at]: () => json(200, now.agent ?? agent),
      "GET /v1/connections": () =>
        json(200, { items: now.connections ?? items }),
    };
  }

  test.each(Object.keys(BLOCKED))(
    "%s: 글 칸이 꺼지고 까닭을 말한다",
    async (name) => {
      const [change, said] = BLOCKED[name] as readonly [Change, string];
      renderAt(
        `/sessions/${SESSION_ID}/carry`,
        await changed(change),
        "ko",
        "warn",
      );
      await waitFor(() =>
        expect(
          document.querySelector("[data-slot=carry-refused]")?.textContent,
        ).toContain(said),
      );
      expect(((await box()) as HTMLTextAreaElement).disabled).toBe(true);
    },
  );

  test("연결 목록을 읽지 못하면 막지 않고 서버의 판단에 맡긴다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}/carry`, {
      ...(await routes(viewer)),
      "GET /v1/connections": () => apiError(500, "INTERNAL_ERROR", "no"),
    });
    await waitFor(() =>
      expect(api.calls.some(({ path }) => path === "/v1/connections")).toBe(
        true,
      ),
    );
    await waitFor(async () =>
      expect(((await box()) as HTMLTextAreaElement).disabled).toBe(false),
    );
  });

  test("볼 수 없는 세션이면 제목도 대화도 없이 그렇다고만 말한다", async () => {
    renderAt(`/sessions/${SESSION_ID}/carry`, {
      ...(await routes()),
      [`GET ${PATH}`]: () => apiError(404, "NOT_FOUND", "x"),
      [`GET ${PATH}/carry`]: () => apiError(404, "NOT_FOUND", "x"),
    });
    expect(
      await screen.findByText(
        "이 세션을 더는 볼 수 없어 새 세션으로 이어 갈 수 없습니다.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("결제 점검");
    expect(screen.queryByRole("textbox", { name: WRITE })).toBeNull();
  });
});

describe("이어받은 세션", () => {
  const from = (readable: boolean) => ({
    carried_from: readable
      ? { session_id: OPENED, title: "먼저 한 세션", readable }
      : { session_id: null, title: null, readable },
  });
  const carriedRoutes = async (readable: boolean) => ({
    ...(await routes(from(readable))),
    [`GET ${PATH}/carried-turns`]: () => json(200, { items: [turn] }),
    [`GET /v1/sessions/${OPENED}/restarts`]: () =>
      json(200, { can_rearm: false, items: [] }),
  });

  test("맨 위 한 줄이 어디서 이어받았는지 말하고, 펴면 그 말과 원래 세션으로 가는 길이 있다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, await carriedRoutes(true));
    const line = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-slot=session-carried]",
      );
      if (!found?.textContent?.includes("먼저 한 세션")) throw new Error("no");
      return found;
    });
    const words = line.querySelector("details");
    expect(words?.open).toBe(false);
    await waitFor(() =>
      expect(line.textContent).toContain("대기 시간을 먼저 봅니다."),
    );
    expect(
      within(line)
        .getByText("원래 세션 보기", { selector: "a" })
        .getAttribute("href"),
    ).toBe(`/sessions/${OPENED}`);
  });

  test("원래 세션을 볼 수 없으면 제목과 길 없이 이어받은 말만 남는다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, await carriedRoutes(false));
    const line = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-slot=session-carried]",
      );
      if (!found?.textContent?.includes(turn.asked)) throw new Error("no");
      return found;
    });
    expect(line.querySelector("a")).toBeNull();
    expect(document.body.textContent).not.toContain("먼저 한 세션");
  });
});
