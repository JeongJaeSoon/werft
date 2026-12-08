import { describe, expect, test } from "bun:test";
import {
  type AgentListItem,
  agentListItemSchema,
  type DmMessage,
  type DmTopicItem,
  type DmTurn,
  dmMessageSchema,
  dmTopicItemSchema,
  dmTurnSchema,
  type ListDmTopicsResponse,
  listDmTopicsResponseSchema,
  type ReadDmTopicResponse,
  readDmTopicResponseSchema,
} from "@werft-ai/contracts";
import { dmKo } from "../i18n/dm.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-09T05:00:00.000Z";
const LATER = "2026-12-09T05:00:09.000Z";

function agent(name: string, dm: boolean | null): AgentListItem {
  const item = {
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE_ID,
    slug: `agent-${crypto.randomUUID().slice(0, 8)}`,
    name,
    description: null,
    managing_team_id: crypto.randomUUID(),
    managing_team_name: "플랫폼팀",
    status: "active",
    active_release_id: crypto.randomUUID(),
    activation_revision: 1,
    auto_model_migration: false,
    packages_enabled: false,
    dm_enabled: dm ?? true,
    model_migration_failure: null,
    ownerless: false,
    ownerless_since: null,
    created_by: crypto.randomUUID(),
    created_at: AT,
    updated_at: AT,
    activation: "active",
  } as AgentListItem;
  if (dm === null) {
    // An older server's row, from before the setting.
    const { dm_enabled: _left, ...older } = agentListItemSchema.parse(item);
    return older as AgentListItem;
  }
  return agentListItemSchema.parse(item);
}

function turn(over: Partial<DmTurn> = {}): DmTurn {
  return dmTurnSchema.parse({
    id: crypto.randomUUID(),
    attempt: 1,
    state: "ended",
    waiting: null,
    started_at: AT,
    ended_at: LATER,
    decision: "reply",
    end_reason: "decided",
    answer: "스테이징 배포는 **설정 파일**을 읽습니다.",
    ...over,
  });
}

const ended = (
  end_reason: NonNullable<DmTurn["end_reason"]>,
  over: Partial<DmTurn> = {},
) => turn({ decision: null, end_reason, answer: null, ...over });

const waitingTurn = (since: string, over: Partial<DmTurn> = {}) =>
  turn({
    state: "waiting",
    waiting: { since, reason: "queued" },
    ended_at: null,
    decision: null,
    end_reason: null,
    answer: null,
    ...over,
  });

function message(over: Partial<DmMessage> = {}): DmMessage {
  return dmMessageSchema.parse({
    id: crypto.randomUUID(),
    source: "web",
    sent_at: AT,
    body: "스테이징 배포 설정은 어디서 읽나요?",
    body_state: null,
    slack: null,
    mirror: "not_target",
    not_started: null,
    turns: [turn()],
    ...over,
  });
}

function topicItem(over: Partial<DmTopicItem> = {}): DmTopicItem {
  return dmTopicItemSchema.parse({
    id: crypto.randomUUID(),
    started_at: AT,
    last_activity_at: LATER,
    first_message: {
      source: "web",
      preview: "배포 설정 질문",
      body_state: null,
    },
    open: false,
    last_turn: { state: "ended", decision: "reply", end_reason: "decided" },
    slack_thread: null,
    ...over,
  });
}

function topicList(
  items: DmTopicItem[],
  over: Partial<ListDmTopicsResponse> = {},
): ListDmTopicsResponse {
  return listDmTopicsResponseSchema.parse({
    items,
    next_cursor: null,
    dm_enabled: true,
    ...over,
  });
}

function topicRead(
  id: string,
  messages: DmMessage[],
  over: Partial<ReadDmTopicResponse> = {},
): ReadDmTopicResponse {
  return readDmTopicResponseSchema.parse({
    topic: { id, started_at: AT, open: false, slack_thread: null },
    messages,
    next_cursor: null,
    dm_enabled: true,
    ...over,
  });
}

/** The reads one agent's DM needs; answers are taken as written. */
function dmServer({
  agents,
  topics = {},
  reads = {},
}: {
  agents: AgentListItem[];
  topics?: Record<string, () => Response>;
  reads?: Record<string, () => Response>;
}): Routes {
  const routes: Routes = {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
  };
  for (const [agentId, answer] of Object.entries(topics)) {
    routes[`GET /v1/agents/${agentId}/dm/topics`] = answer;
  }
  for (const [path, answer] of Object.entries(reads)) {
    routes[`GET /v1/agents/${path}`] = answer;
  }
  return routes;
}

const pane = async (name: string) =>
  (await screen.findByRole("heading", { level: 2, name })).closest(
    "section",
  ) as HTMLElement;

describe("웹 DM 화면", () => {
  test("사이드바 작업 묶음에 대화가 있고 /dm으로 간다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const { history } = renderAt("/", {
      ...dmServer({ agents: [reviewer] }),
      "GET /v1/auth/me": () => json(200, me()),
    });
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    const link = await within(nav).findByRole("link", { name: "대화" });
    expect(link.getAttribute("href")).toBe("/dm");
    link.click();
    await waitFor(() => expect(history.location.pathname).toBe("/dm"));
    const agents = await pane("에이전트");
    expect(
      await within(agents).findByRole("link", { name: /리뷰 도우미/ }),
    ).toBeDefined();
  });

  test("에이전트 목록은 dm_enabled가 false인 에이전트만 받지 않는다고 보이고, 칸이 없으면 켜짐으로 읽는다", async () => {
    const on = agent("리뷰 도우미", true);
    const off = agent("결제 에이전트", false);
    const older = agent("문서 도우미", null);
    renderAt("/dm", dmServer({ agents: [on, off, older] }), "ko", "warn");
    const agents = await pane("에이전트");
    const row = async (name: string) =>
      within(agents).findByRole("link", { name: new RegExp(name) });
    expect((await row("결제 에이전트")).textContent).toContain(
      dmKo["dm.agents.off"],
    );
    expect((await row("결제 에이전트")).dataset.dm).toBe("off");
    expect((await row("리뷰 도우미")).textContent).not.toContain(
      dmKo["dm.agents.off"],
    );
    expect((await row("문서 도우미")).dataset.dm).toBe("on");
    expect((await row("문서 도우미")).textContent).not.toContain(
      dmKo["dm.agents.off"],
    );
  });

  test("주제 목록은 웹 첫 줄, Slack에서 시작한 주제, 남지 않은 글과 상태 일곱 가지를 보인다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const items = [
      topicItem({
        open: true,
        last_turn: { state: "waiting", decision: null, end_reason: null },
      }),
      topicItem({
        first_message: {
          source: "slack",
          preview: null,
          body_state: "not_loaded",
        },
      }),
      topicItem({
        first_message: {
          source: "web",
          preview: null,
          body_state: "unavailable",
        },
        last_turn: {
          state: "ended",
          decision: "no_reply",
          end_reason: "decided",
        },
      }),
      topicItem({
        last_turn: {
          state: "ended",
          decision: "spawn_task",
          end_reason: "decided",
        },
      }),
      topicItem({
        last_turn: {
          state: "ended",
          decision: null,
          end_reason: "dm_turned_off",
        },
      }),
      topicItem({
        last_turn: { state: "ended", decision: null, end_reason: "budget" },
      }),
      topicItem({ first_message: null, last_turn: null }),
    ];
    renderAt(
      `/dm/${reviewer.id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList(items)) },
      }),
    );
    const topics = await pane("주제");
    const list = await within(topics).findByRole("list", { name: "주제" });
    const rows = within(list).getAllByRole("link");
    const texts = rows.map((row) => row.textContent ?? "");
    expect(texts[0]).toContain("배포 설정 질문");
    expect(texts[0]).toContain(dmKo["dm.status.answering"]);
    expect(texts[1]).toContain(dmKo["dm.topic.fromSlack"]);
    expect(texts[1]).toContain(dmKo["dm.status.answered"]);
    expect(texts[2]).toContain(dmKo["dm.topic.webUnavailable"]);
    expect(texts[2]).toContain(dmKo["dm.status.noReply"]);
    expect(texts[3]).toContain(dmKo["dm.status.handedToTask"]);
    expect(texts[4]).toContain(dmKo["dm.status.dmTurnedOff"]);
    expect(texts[5]).toContain(dmKo["dm.status.failed"]);
    expect(texts[6]).toContain(dmKo["dm.topic.noMessage"]);
    expect(texts[6]).toContain(dmKo["dm.status.none"]);
    // A turned-off end is a neutral state, a failure is not.
    const dot = (row: HTMLElement) =>
      row.querySelector("[data-slot=status-text]")?.getAttribute("data-status");
    expect(dot(rows[4] as HTMLElement)).toBe("idle");
    expect(dot(rows[5] as HTMLElement)).toBe("failed");
    expect(rows[0]?.getAttribute("href")).toBe(
      `/dm/${reviewer.id}?topic=${items[0]?.id}`,
    );
  });

  test("주제 목록의 꺼짐 안내는 dm_enabled false에만 나오고, 칸이 없으면 나오지 않는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    for (const [answer, shown] of [
      [{ dm_enabled: false }, true],
      [{ dm_enabled: true }, false],
      [{}, false],
    ] as const) {
      const body: Record<string, unknown> = {
        items: [topicItem()],
        next_cursor: null,
        ...answer,
      };
      const view = renderAt(
        `/dm/${reviewer.id}`,
        dmServer({
          agents: [reviewer],
          topics: { [reviewer.id]: () => json(200, body) },
        }),
        "ko",
        "warn",
      );
      const topics = await pane("주제");
      await within(topics).findByRole("list", { name: "주제" });
      expect(within(topics).queryByText(dmKo["dm.topics.off"]) !== null).toBe(
        shown,
      );
      view.container.remove();
      document.body.innerHTML = "";
    }
  });

  test("다음 쪽이 있으면 주제 더 보기로 이어 읽는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const first = topicItem();
    const second = topicItem({
      first_message: {
        source: "web",
        preview: "두 번째 쪽 주제",
        body_state: null,
      },
    });
    const path = `GET /v1/agents/${reviewer.id}/dm/topics`;
    const { api } = renderAt(`/dm/${reviewer.id}`, {
      ...dmServer({ agents: [reviewer] }),
      [path]: () => json(200, topicList([first], { next_cursor: "page-2" })),
      [`${path}?cursor=page-2`]: () => json(200, topicList([second])),
    });
    const topics = await pane("주제");
    (
      await within(topics).findByRole("button", { name: "주제 더 보기" })
    ).click();
    expect(await within(topics).findByText("두 번째 쪽 주제")).toBeDefined();
    expect(api.calls.some((call) => call.search === "?cursor=page-2")).toBe(
      true,
    );
  });

  test("주제를 열면 내 글과 답이 시간순으로 보이고 답은 마크다운으로 그린다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const read = topicRead(id, [
      message(),
      message({
        source: "slack",
        sent_at: LATER,
        body: "Slack에서 이어 쓴 글",
        mirror: null,
        slack: {
          ts: "1765256409.000100",
          url: "https://acme.slack.com/archives/D1/p1765256409000100",
        },
        turns: [turn({ answer: "두 번째 답" })],
      }),
    ]);
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () =>
            json(200, topicList([topicItem({ id: read.topic.id })])),
        },
        reads: { [`${reviewer.id}/dm/topics/${id}`]: () => json(200, read) },
      }),
    );
    const messages = await pane("글");
    const chat = await within(messages).findByRole("list", { name: "글" });
    const articles = within(chat).getAllByRole("article");
    expect(articles.map((a) => a.dataset.side)).toEqual([
      "self",
      "other",
      "self",
      "other",
    ]);
    expect(articles[0]?.textContent).toContain(dmKo["dm.messages.meWeb"]);
    expect(articles[0]?.textContent).toContain("스테이징 배포 설정은");
    expect(articles[1]?.textContent).toContain("리뷰 도우미");
    expect(articles[1]?.querySelector("strong")?.textContent).toBe("설정 파일");
    expect(articles[2]?.textContent).toContain(dmKo["dm.messages.meSlack"]);
    expect(
      within(articles[2] as HTMLElement)
        .getByRole("link", { name: /Slack에서 보기/ })
        .getAttribute("href"),
    ).toBe("https://acme.slack.com/archives/D1/p1765256409000100");
    expect(articles[3]?.textContent).toContain("두 번째 답");
  });

  test("기다림과 끝난 까닭마다 글 아래 안내가 하나씩 붙는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const longAgo = new Date(Date.now() - 20_000).toISOString();
    const justNow = new Date().toISOString();
    const cases: [DmMessage, string, boolean][] = [
      [
        message({ turns: [waitingTurn(justNow)] }),
        dmKo["dm.status.answering"],
        false,
      ],
      [
        message({ turns: [waitingTurn(longAgo)] }),
        dmKo["dm.wait.queued"],
        false,
      ],
      [
        message({
          turns: [ended("not_taken"), waitingTurn(justNow, { attempt: 2 })],
        }),
        dmKo["dm.wait.retrying"],
        false,
      ],
      [message({ turns: [ended("budget")] }), dmKo["dm.ended.budget"], true],
      [
        message({ turns: [ended("dm_turned_off")] }),
        dmKo["dm.ended.dmTurnedOff"],
        false,
      ],
      [
        message({ turns: [ended("not_taken")] }),
        dmKo["dm.ended.notTaken"],
        true,
      ],
      [message({ turns: [ended("failed")] }), dmKo["dm.ended.failed"], true],
      [message({ turns: [ended("time_limit")] }), dmKo["dm.ended.time"], true],
      [
        message({ turns: [turn({ decision: "no_reply", answer: null })] }),
        dmKo["dm.noReply"],
        false,
      ],
      [
        message({ turns: [turn({ decision: "route_to_task", answer: null })] }),
        dmKo["dm.handedToTask"],
        false,
      ],
      [
        message({ turns: [], not_started: { reason: "dm_off" } }),
        dmKo["dm.notStarted.dmOff"],
        true,
      ],
      [
        message({ turns: [], not_started: { reason: "can_start" } }),
        dmKo["dm.notStarted.canStart"],
        false,
      ],
      [
        message({ turns: [], not_started: { reason: "too_long" } }),
        dmKo["dm.notStarted.tooLong"],
        true,
      ],
    ];
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(
              200,
              topicRead(
                id,
                cases.map(([m]) => m),
              ),
            ),
        },
      }),
    );
    const messages = await pane("글");
    const chat = await within(messages).findByRole("list", { name: "글" });
    const notes = [...chat.children].filter(
      (li) => li.querySelector("article") === null,
    );
    expect(notes.length).toBe(cases.length);
    cases.forEach(([, text, failed], index) => {
      const note = notes[index] as HTMLElement;
      expect(note.textContent).toContain(text);
      expect(note.querySelector("[data-failed]") !== null).toBe(failed);
    });
    // Waiting a moment is just "answering"; the queued line waits ten seconds.
    expect(notes[0]?.textContent).not.toContain(dmKo["dm.wait.queued"]);
    // An earlier failed try does not show once a later one runs.
    expect(notes[2]?.textContent).not.toContain(dmKo["dm.ended.notTaken"]);
  });

  test("거울 상태: 보내는 중과 확인하지 못함은 줄이 붙고, 대상 아님은 아무것도 붙지 않는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const url = "https://acme.slack.com/archives/D1/p1765256400000100";
    const read = topicRead(id, [
      message({ mirror: "pending" }),
      message({ mirror: "unconfirmed" }),
      message({ mirror: "posted", slack: { ts: "1765256400.000100", url } }),
      message({ mirror: "not_target" }),
    ]);
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: { [`${reviewer.id}/dm/topics/${id}`]: () => json(200, read) },
      }),
    );
    const messages = await pane("글");
    const chat = await within(messages).findByRole("list", { name: "글" });
    const mine = within(chat)
      .getAllByRole("article")
      .filter((a) => a.dataset.side === "self");
    expect(mine[0]?.textContent).toContain(dmKo["dm.mirror.pending"]);
    expect(mine[1]?.textContent).toContain(dmKo["dm.mirror.unconfirmed"]);
    expect(
      within(mine[2] as HTMLElement)
        .getByRole("link", { name: /Slack에서 보기/ })
        .getAttribute("href"),
    ).toBe(url);
    expect(mine[2]?.querySelector("[data-mirror]")).toBeNull();
    expect(mine[3]?.querySelector("[data-mirror]")).toBeNull();
    expect(within(mine[3] as HTMLElement).queryByRole("link")).toBeNull();
  });

  test("본문이 없는 글은 까닭을 글로 보인다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const slack = (body_state: DmMessage["body_state"]) =>
      message({ source: "slack", body: null, body_state, mirror: null });
    const read = topicRead(id, [
      slack("loading"),
      slack("unavailable"),
      slack("deleted"),
      slack("not_loaded"),
      message({ body: null, body_state: "unavailable" }),
    ]);
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: { [`${reviewer.id}/dm/topics/${id}`]: () => json(200, read) },
      }),
    );
    const messages = await pane("글");
    const chat = await within(messages).findByRole("list", { name: "글" });
    const mine = within(chat)
      .getAllByRole("article")
      .filter((a) => a.dataset.side === "self")
      .map((a) => a.textContent ?? "");
    expect(mine[0]).toContain(dmKo["dm.body.loading"]);
    expect(mine[1]).toContain(dmKo["dm.body.slackUnavailable"]);
    expect(mine[2]).toContain(dmKo["dm.body.deleted"]);
    expect(mine[3]).toContain(dmKo["dm.body.notLoaded"]);
    expect(mine[4]).toContain(dmKo["dm.body.webUnavailable"]);
  });

  test("주제의 dm_enabled가 false면 입력창 자리에 안내가 나오고, true나 칸 없음이면 나오지 않는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    for (const [answer, shown] of [
      [{ dm_enabled: false }, true],
      [{ dm_enabled: true }, false],
      [{}, false],
    ] as const) {
      const id = crypto.randomUUID();
      const body: Record<string, unknown> = {
        topic: { id, started_at: AT, open: false, slack_thread: null },
        messages: [message()],
        next_cursor: null,
        ...answer,
      };
      const view = renderAt(
        `/dm/${reviewer.id}?topic=${id}`,
        dmServer({
          agents: [reviewer],
          topics: { [reviewer.id]: () => json(200, topicList([])) },
          reads: { [`${reviewer.id}/dm/topics/${id}`]: () => json(200, body) },
        }),
        "ko",
        "warn",
      );
      const messages = await pane("글");
      await within(messages).findByRole("list", { name: "글" });
      expect(
        within(messages).queryByText(dmKo["dm.composerOff"]) !== null,
      ).toBe(shown);
      view.container.remove();
      document.body.innerHTML = "";
    }
  });

  // The query's own pace is asked, not waited out: query-core turns interval
  // reads off for good when a file before this one loaded it with no window.
  test("턴이 열려 있는 동안만 주제를 다시 읽고, 끝나면 멈춘다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let reads = 0;
    const { services } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () => {
            reads += 1;
            return reads === 1
              ? json(
                  200,
                  topicRead(
                    id,
                    [
                      message({
                        turns: [waitingTurn(new Date().toISOString())],
                      }),
                    ],
                    {
                      topic: {
                        id: id as never,
                        started_at: AT,
                        open: true,
                        slack_thread: null,
                      },
                    },
                  ),
                )
              : json(200, topicRead(id, [message()]));
          },
        },
      }),
    );
    const messages = await pane("글");
    await within(messages).findByText(dmKo["dm.status.answering"]);
    const pace = () => {
      const query = services.queryClient
        .getQueryCache()
        .findAll({ predicate: (q) => q.queryKey.includes("dm-topic") })[0];
      const interval = query?.observers[0]?.options.refetchInterval;
      if (typeof interval !== "function" || query === undefined) {
        throw new Error("the topic read has no pace");
      }
      return interval(query as never);
    };
    expect(pace()).toBe(3_000);
    await services.queryClient.invalidateQueries({
      predicate: (q) => q.queryKey.includes("dm-topic"),
    });
    expect(await within(messages).findByText("설정 파일")).toBeDefined();
    expect(reads).toBe(2);
    expect(pace()).toBe(false);
  });

  test("읽는 중, 비어 있음, 읽기 실패, 없는 주제와 없는 에이전트를 따로 보인다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderAt(
      `/dm/${reviewer.id}`,
      dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () => json(200, topicList([])),
        },
      }),
    );
    const topics = await pane("주제");
    expect(
      await within(topics).findByText(dmKo["dm.topics.empty"]),
    ).toBeDefined();
    document.body.innerHTML = "";

    const pending = renderAt(`/dm/${reviewer.id}`, {
      ...dmServer({ agents: [reviewer] }),
      [`GET /v1/agents/${reviewer.id}/dm/topics`]: async () => {
        await held;
        return json(200, topicList([]));
      },
    });
    const loading = await pane("주제");
    expect(within(loading).getByRole("status").textContent).toContain(
      "불러오는 중입니다",
    );
    release();
    pending.container.remove();
    document.body.innerHTML = "";

    renderAt(
      `/dm/${reviewer.id}`,
      dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () => apiError(500, "INTERNAL", "boom"),
        },
      }),
    );
    const failed = await pane("주제");
    expect(
      await within(failed).findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    document.body.innerHTML = "";

    const id = crypto.randomUUID();
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            apiError(404, "NOT_FOUND", "no topic"),
        },
      }),
    );
    const missingTopic = await pane("글");
    expect(
      await within(missingTopic).findByText(dmKo["dm.notFound.topicTitle"]),
    ).toBeDefined();
    document.body.innerHTML = "";

    const unknown = crypto.randomUUID();
    renderAt(`/dm/${unknown}`, dmServer({ agents: [reviewer] }));
    const missingAgent = await pane("주제");
    expect(
      await within(missingAgent).findByText(dmKo["dm.notFound.agentTitle"]),
    ).toBeDefined();
  });

  test("좁은 화면에서는 고른 단 하나만 보이고 위 단으로 돌아가는 링크가 있다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(200, topicRead(id, [message()])),
        },
      }),
    );
    const messages = await pane("글");
    const topics = await pane("주제");
    const agents = await pane("에이전트");
    expect(messages.className).not.toContain("hidden");
    expect(topics.className).toContain("hidden lg:flex");
    expect(agents.className).toContain("hidden lg:flex");
    const back = within(messages).getByRole("link", { name: "주제 목록" });
    expect(back.getAttribute("href")).toBe(`/dm/${reviewer.id}`);
    expect(
      within(topics)
        .getByRole("link", { name: "에이전트 목록" })
        .getAttribute("href"),
    ).toBe("/dm");
  });
});
