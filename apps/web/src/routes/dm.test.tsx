import { describe, expect, jest, setSystemTime, test } from "bun:test";
import {
  type AgentListItem,
  type DmConversationMessage,
  type DmMessage,
  type DmTopicItem,
  type DmTurn,
  dmConversationMessageSchema,
  dmMessageSchema,
  dmTopicItemSchema,
  dmTurnSchema,
  type ListDmMessagesResponse,
  type ListDmTopicsResponse,
  linkedAccountSchema,
  listDmMessagesResponseSchema,
  listDmTopicsResponseSchema,
  postDmMessageResponseSchema,
  type ReadDmTopicResponse,
  readDmTopicResponseSchema,
} from "@werft-ai/contracts";
import {
  refusalNote,
  refusedFrom,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import { dmEn, dmJa, dmKo } from "../i18n/dm.ts";
import { agentListItem } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  keys,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { DM_REFETCH_MS } from "./dm-state.ts";

const { act, cleanup, renderAt, screen, waitFor, within, fireEvent } =
  await appHarness();

// Not toBeNull: bun 1.3.14 can die (exit 133) printing a React element in a
// failure message, which hides the test that failed.
const absent = (found: Element | null | undefined) =>
  expect(found != null).toBe(false);

const AT = "2026-12-09T05:00:00.000Z";
const LATER = "2026-12-09T05:00:09.000Z";

function agent(name: string, dm: boolean | null): AgentListItem {
  const item = agentListItem({ name, dm_enabled: dm ?? true });
  if (dm !== null) return item;
  // An older server's row, from before the setting.
  const { dm_enabled: _left, ...older } = item;
  return older as AgentListItem;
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
    task_session_id: null,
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
    topic: {
      id,
      started_at: AT,
      open: false,
      slack_thread: null,
      task_session_id: null,
    },
    messages,
    next_cursor: null,
    dm_enabled: true,
    ...over,
  });
}

/** One message as the whole conversation carries it. */
const inTopic = (
  topicId: string,
  over: Partial<DmMessage> & { session_ids?: string[] } = {},
): DmConversationMessage => {
  const { session_ids = [], ...rest } = over;
  return dmConversationMessageSchema.parse({
    ...message(rest),
    topic_id: topicId,
    session_ids,
  });
};

const conversation = (
  messages: DmConversationMessage[],
  over: Partial<ListDmMessagesResponse> = {},
): ListDmMessagesResponse =>
  listDmMessagesResponseSchema.parse({
    messages,
    next_cursor: null,
    open: false,
    dm_enabled: true,
    ...over,
  });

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
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
  };
  for (const { id } of agents) {
    routes[`GET /v1/agents/${id}/dm/messages`] = () =>
      json(200, conversation([]));
    routes[`GET /v1/agents/${id}/dm/topics`] = () => json(200, topicList([]));
  }
  for (const [agentId, answer] of Object.entries(topics)) {
    routes[`GET /v1/agents/${agentId}/dm/topics`] = answer;
  }
  for (const [path, answer] of Object.entries(reads)) {
    routes[`GET /v1/agents/${path}`] = answer;
  }
  return routes;
}

/** The conversation once it is read, or the topics behind their tab. */
const pane = async (name: "글" | "주제"): Promise<HTMLElement> => {
  if (name === "글") {
    return waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "[data-slot=dm-conversation], [data-status=not-found]",
      );
      if (found === null) throw new Error("no conversation on screen");
      return found;
    });
  }
  // The tab's count joins its name once the list is read.
  const named = { name: new RegExp(`^${name}`) };
  const tab = await screen.findByRole("tab", named);
  fireEvent.mouseDown(tab, { button: 0 });
  return screen.findByRole("tabpanel", named);
};

describe("웹 DM 화면", () => {
  test("주제 목록은 웹 첫 줄, Slack에서 시작한 주제, 남지 않은 글을 보이고 줄마다 그 주제로 간다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const items = [
      topicItem(),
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
    expect(texts[1]).toContain(dmKo["dm.topic.fromSlack"]);
    expect(texts[2]).toContain(dmKo["dm.topic.webUnavailable"]);
    expect(texts[3]).toContain(dmKo["dm.topic.noMessage"]);
    expect(rows.map((row) => row.getAttribute("href"))).toEqual(
      items.map((item) => `/dm/${reviewer.id}?topic=${item.id}`),
    );
  });

  test("the conversation reads on across topics: a line where the topic changes, a card for each session it opened, earlier messages above", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    const opened = workSession("배포 설정 옮기기", "running");
    const url = "https://acme.slack.com/archives/D1/p1765256400000100";
    const path = `GET /v1/agents/${reviewer.id}/dm/messages`;
    const { api } = renderAt(`/dm/${reviewer.id}`, {
      ...dmServer({ agents: [reviewer] }),
      [path]: () =>
        json(
          200,
          conversation(
            [
              inTopic(first, { body: "앞 주제의 둘째 글" }),
              inTopic(second, {
                body: "뒤 주제의 글",
                slack: { ts: "1765256400.000100", url },
                session_ids: [opened.id],
              }),
            ],
            { next_cursor: "older-1" },
          ),
        ),
      [`${path}?limit=20&cursor=older-1`]: () =>
        json(200, conversation([inTopic(first, { body: "맨 앞 글" })])),
      [`GET /v1/sessions/${opened.id}`]: () =>
        json(200, workSessionDetail(opened)),
    });
    const messages = await pane("글");
    const starts = () => [
      ...messages.querySelectorAll<HTMLElement>("[data-slot=dm-topic-start]"),
    ];
    expect(
      starts().map((line) => line.textContent?.includes("다른 주제")),
    ).toEqual([false, true]);
    expect(
      within(starts()[1] as HTMLElement)
        .getByRole("link", { name: /Slack에서 보기/ })
        .getAttribute("href"),
    ).toBe(url);
    const card = messages.querySelector("[data-slot=dm-session]");
    await waitFor(() =>
      expect(card?.textContent).toContain("배포 설정 옮기기"),
    );
    expect(card?.textContent).toContain("진행 중");
    expect(
      within(card as HTMLElement)
        .getByRole("link", { name: dmKo["dm.session.open"] })
        .getAttribute("href"),
    ).toBe(`/sessions/${opened.id}`);

    within(messages)
      .getByRole("button", { name: dmKo["dm.messages.earlier"] })
      .click();
    await within(messages).findByText("맨 앞 글");
    expect(
      [...messages.querySelectorAll("article[data-side=self] [dir=auto]")].map(
        (body) => body.textContent,
      ),
    ).toEqual(["맨 앞 글", "앞 주제의 둘째 글", "뒤 주제의 글"]);
    // The earlier page goes on the same topic: one line for it, not two.
    expect(starts()).toHaveLength(2);
    absent(
      within(messages).queryByRole("button", {
        name: dmKo["dm.messages.earlier"],
      }),
    );
    expect(
      api.calls.filter((call) => call.path.endsWith("/dm/messages")),
    ).toHaveLength(2);
  });

  test("a message's files stand with it; the work it opened tells when it is over and what it made, and work not opened says why", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const topic = crypto.randomUUID();
    const opened = workSession("매출 정리", "running");
    let status: "running" | "idle" = "running";
    const spawned = (over: Partial<DmTurn> = {}) => [
      turn({ decision: "spawn_task", answer: null, ...over }),
    ];
    const files = [{ id: "f1", name: "매출.csv", bytes: 2048 }];
    const { services } = renderAt(`/dm/${reviewer.id}`, {
      ...dmServer({ agents: [reviewer] }),
      [`GET /v1/agents/${reviewer.id}/dm/messages`]: () =>
        json(
          200,
          conversation([
            inTopic(topic, {
              body: "정리해 주세요\n\n📎 매출.csv",
              files,
              turns: spawned(),
              session_ids: [opened.id],
            }),
            inTopic(topic, {
              body: "📎 매출.csv",
              files,
              turns: spawned({ task_refused: "budget" }),
            }),
          ]),
        ),
      [`GET /v1/sessions/${opened.id}`]: () =>
        json(200, workSessionDetail({ ...opened, status })),
      [`GET /v1/sessions/${opened.id}/turns`]: () =>
        json(200, {
          items: [
            {
              turn_id: "1",
              session_id: opened.id,
              status: "completed",
              message: "정리해 주세요",
              channel: "web",
              created_by: null,
              slack_permalink: null,
              terminal_reason: null,
              checkpoint_revision: null,
              created_at: AT,
              started_at: AT,
              ended_at: LATER,
              sent_files: [
                { id: "h1", path: "out/a.pdf", bytes: 1, state: "ready" },
                { id: "h2", path: "b.xlsx", bytes: null, state: "preparing" },
                { id: "h3", path: "c.zip", bytes: null, state: "missing" },
              ],
            },
          ],
          next_cursor: null,
        }),
    });
    const messages = await pane("글");
    const card = await waitFor(() => {
      const found = messages.querySelector("[data-slot=dm-session]");
      if (!found?.textContent?.includes("진행 중")) throw new Error("not yet");
      return found;
    });
    expect(card.textContent).not.toContain("만든 파일");
    expect(messages.textContent).not.toContain("📎");
    const attached = within(messages).getAllByRole("list", {
      name: "붙인 파일",
    });
    expect(attached.map((list) => list.textContent)).toEqual([
      expect.stringContaining("매출.csv"),
      expect.stringContaining("매출.csv"),
    ]);
    expect(
      [
        ...messages.querySelectorAll("[data-outcome=taskRefused][data-failed]"),
      ].map((line) => line.textContent),
    ).toEqual([dmKo["dm.taskRefused.budget"]]);

    // Read again by itself until the work is over.
    const pace = () => {
      const query = services.queryClient
        .getQueryCache()
        .find({ queryKey: keys.session(opened.id) });
      const interval = query?.observers[0]?.options.refetchInterval;
      if (typeof interval !== "function" || query === undefined) {
        throw new Error("the session has no pace");
      }
      return interval(query as never);
    };
    expect(pace()).toBe(DM_REFETCH_MS);
    status = "idle";
    await services.queryClient.refetchQueries({
      queryKey: keys.session(opened.id),
      exact: true,
    });
    await waitFor(() => expect(card.textContent).toContain("만든 파일 2개"));
    expect(card.textContent).not.toContain("진행 중");
    expect(pace()).toBe(false);
  });

  test("a conversation with no message says so, and one that cannot be read offers a retry", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const view = renderAt(
      `/dm/${reviewer.id}`,
      dmServer({ agents: [reviewer] }),
    );
    await within(await pane("글")).findByText(dmKo["dm.messages.none"]);
    view.container.remove();
    document.body.innerHTML = "";

    renderAt(`/dm/${reviewer.id}`, {
      ...dmServer({ agents: [reviewer] }),
      [`GET /v1/agents/${reviewer.id}/dm/messages`]: () =>
        apiError(500, "INTERNAL", "boom"),
    });
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
  });

  test("the panel lists the sessions the person started with this agent, unfinished before finished", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const running = workSession("설정 옮기기", "running");
    const closed = {
      ...workSession("낡은 문서 지우기", "idle"),
      admission_state: "closed" as const,
    };
    const { api } = renderAt(`/dm/${reviewer.id}`, {
      ...dmServer({ agents: [reviewer] }),
      "GET /v1/sessions": () =>
        json(200, { items: [closed, running], next_cursor: null }),
    });
    const open = await screen.findByRole("region", {
      name: /^끝나지 않은 세션/,
    });
    const ended = screen.getByRole("region", { name: /^끝난 세션/ });
    expect(
      [open, ended].map((group) =>
        within(group)
          .getAllByRole("link")
          .map((link) => link.getAttribute("href")),
      ),
    ).toEqual([[`/sessions/${running.id}`], [`/sessions/${closed.id}`]]);
    const asked = api.calls
      .filter((call) => call.path === "/v1/sessions")
      .map((call) => new URLSearchParams(call.search))
      .filter((query) => query.has("agent_id"));
    expect(
      asked.map((query) => [query.get("relation"), query.get("agent_id")]),
    ).toEqual([["started", reviewer.id]]);
    screen.getByRole("tab", { name: "세션 2" });
    await screen.findByRole("tab", { name: "주제 0" });
  });

  test("a tab names no count while its list goes on", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const { api } = renderAt(`/dm/${reviewer.id}`, {
      ...dmServer({ agents: [reviewer] }),
      "GET /v1/sessions": () =>
        json(200, {
          items: [workSession("설정 옮기기", "running")],
          next_cursor: "page-2",
        }),
      [`GET /v1/agents/${reviewer.id}/dm/topics`]: () =>
        json(200, topicList([topicItem()], { next_cursor: "page-2" })),
    });
    await screen.findByRole("region", { name: /^끝나지 않은 세션/ });
    await waitFor(() =>
      expect(api.calls.some((call) => call.path.endsWith("/dm/topics"))).toBe(
        true,
      ),
    );
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "세션",
      "주제",
    ]);
  });

  test("the phone panel opens as a sheet", async () => {
    setViewport({ width: 390, height: 844 });
    try {
      const reviewer = agent("리뷰 도우미", true);
      const { history } = renderAt(
        `/dm/${reviewer.id}`,
        dmServer({
          agents: [reviewer],
          topics: { [reviewer.id]: () => json(200, topicList([topicItem()])) },
        }),
      );
      await pane("글");
      absent(screen.queryByRole("dialog"));
      const [button] = await screen.findAllByRole("button", {
        name: dmKo["dm.panel.open"],
      });
      button?.click();
      const sheet = await screen.findByRole("dialog", {
        name: dmKo["dm.panel.label"],
      });
      for (const name of ["끝나지 않은 세션", "끝난 세션"]) {
        await within(sheet).findByRole("region", {
          name: new RegExp(`^${name}`),
        });
      }
      const start = within(sheet).getByRole("button", {
        name: dmKo["dm.newSession"],
      });
      expect(start.hasAttribute("disabled")).toBe(false);
      // Picking a topic closes the sheet over the conversation it opens.
      fireEvent.mouseDown(within(sheet).getByRole("tab", { name: /^주제/ }), {
        button: 0,
      });
      (
        await within(sheet).findByRole("link", { name: /배포 설정 질문/ })
      ).click();
      await waitFor(() => absent(screen.queryByRole("dialog")));
      expect(history.location.search).toContain("topic=");
    } finally {
      setViewport({ width: 1440, height: 900 });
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
    // Theirs by name, wherever each was written; the day has its own line.
    const me = memberMe().user?.display_name ?? "?";
    expect(articles[0]?.querySelector("header")?.textContent).toMatch(
      new RegExp(`^${me}\\d{2}:\\d{2}$`),
    );
    expect(
      chat.querySelector("[data-slot=chat-day]")?.textContent?.trim(),
    ).toMatch(/^\d{1,2}월 \d{1,2}일$/);
    expect(articles[0]?.textContent).toContain("스테이징 배포 설정은");
    expect(articles[1]?.textContent).toContain("리뷰 도우미");
    expect(articles[1]?.querySelector("strong")?.textContent).toBe("설정 파일");
    expect(articles[2]?.textContent).toContain(me);
    // One topic, one way to its thread.
    expect(
      within(chat)
        .getByRole("link", { name: /Slack에서 보기/ })
        .getAttribute("href"),
    ).toBe("https://acme.slack.com/archives/D1/p1765256409000100");
    expect(articles[3]?.textContent).toContain("두 번째 답");
  });

  test("예산이 모자라 끝난 글에서 오너에게만 예산을 바꾸는 링크를 보인다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const refused = message({
      turns: [
        ended("budget", {
          budget_short: true,
          refusal_reserve_cost_usd: "2.871234",
          budget_left_usd: "0.990000",
        }),
      ],
    });
    renderAt(`/dm/${reviewer.id}?topic=${id}`, {
      ...dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(200, topicRead(id, [refused])),
        },
      }),
      "GET /v1/auth/me": () => json(200, me()),
    });
    const link = await screen.findByRole("link", { name: "예산 바꾸기" });
    expect(link.getAttribute("href")?.endsWith("#set-budget")).toBe(true);
    expect(link.closest("[data-outcome]")?.textContent).toBe(
      "이번 호출의 최대 예상 비용($2.87)이 남은 예산($0.99)보다 커서 모델을 부르지 않았습니다. 이 에이전트의 월 예산을 올리면 이어서 쓸 수 있습니다. 예산 바꾸기",
    );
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
        message({
          turns: [
            ended("budget", {
              budget_short: true,
              refusal_reserve_cost_usd: "2.871234",
              budget_left_usd: "0.990000",
            }),
          ],
        }),
        "이번 호출의 최대 예상 비용($2.87)이 남은 예산($0.99)보다 커서 모델을 부르지 않았습니다. 워크스페이스 오너에게 월 예산을 올려 달라고 하세요. 예산 보기",
        true,
      ],
      [
        message({
          turns: [ended("budget", { refusal_reserve_cost_usd: "2.871234" })],
        }),
        "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았습니다. 다음 달 1일에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀립니다. 예산 보기",
        true,
      ],
      [
        message({
          turns: [
            ended("budget", {
              budget_short: true,
              budget_held: true,
              refusal_reserve_cost_usd: "2.871234",
              budget_left_usd: "0.990000",
            }),
          ],
        }),
        "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 모델을 부르지 못했습니다. 그 일이 끝난 뒤 다시 시도하세요.",
        true,
      ],
      [
        message({
          turns: [
            ended("budget", {
              budget_short: true,
              refusal_reserve_cost_usd: null,
              budget_left_usd: null,
            }),
          ],
        }),
        "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았습니다. 다음 달 1일에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀립니다.",
        true,
      ],
      [
        message({
          turns: [ended("budget", { refusal_reserve_cost_usd: null })],
        }),
        dmKo["dm.ended.budget"],
        true,
      ],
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
      (li) =>
        li.querySelector("article, [data-slot=chat-day]") === null &&
        !li.matches("[data-slot=dm-topic-start]"),
    );
    expect(notes.length).toBe(cases.length);
    cases.forEach(([, text, failed], index) => {
      const note = notes[index] as HTMLElement;
      expect(note.textContent).toContain(text);
      expect(note.querySelector("[data-failed]") !== null).toBe(failed);
      expect(note.querySelector("a[href$='#set-budget']") !== null).toBe(
        text.endsWith("예산 보기"),
      );
    });
    // Waiting a moment is just "answering"; the queued line waits ten seconds.
    expect(notes[0]?.textContent).not.toContain(dmKo["dm.wait.queued"]);
    // An earlier failed try does not show once a later one runs.
    expect(notes[2]?.textContent).not.toContain(dmKo["dm.ended.notTaken"]);
    // Blocked by the reserve does not also say the budget is used up.
    expect(notes[4]?.textContent).not.toContain(dmKo["dm.ended.budget"]);
  });

  for (const [locale, dmOff, canStart] of [
    [
      "ko",
      "개인 대화가 꺼져 이 글은 처리되지 않았습니다.",
      "아직 처리되지 않았습니다.",
    ],
    [
      "en",
      "Not handled: one-to-one conversations are off.",
      "Not handled yet.",
    ],
    [
      "ja",
      "1対1の会話がオフのため、このメッセージは処理されませんでした。",
      "まだ処理されていません。",
    ],
  ] as const) {
    test(`개인 대화가 다시 켜진 주제에서 서버가 dm_off로 남긴 글은 dm_off 줄을, 정말 처리 전인 글은 처리 전 줄을 보인다 (${locale})`, async () => {
      const reviewer = agent("리뷰 도우미", true);
      const id = crypto.randomUUID();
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
                  [
                    message({ turns: [], not_started: { reason: "dm_off" } }),
                    message({
                      turns: [],
                      not_started: { reason: "can_start" },
                    }),
                  ],
                  { dm_enabled: true },
                ),
              ),
          },
        }),
        locale,
      );
      const off = await screen.findByText(dmOff);
      expect(off.closest("[data-outcome]")?.hasAttribute("data-failed")).toBe(
        true,
      );
      const pending = screen.getByText(canStart);
      expect(
        pending.closest("[data-outcome]")?.hasAttribute("data-failed"),
      ).toBe(false);
    });
  }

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
    absent(mine[2]?.querySelector("[data-mirror]"));
    absent(mine[3]?.querySelector("[data-mirror]"));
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
                        task_session_id: null,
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
    expect(
      await screen.findByText(dmKo["dm.notFound.agentTitle"]),
    ).toBeDefined();
  });

  test("새 서버가 보낸 모르는 끝난 까닭과 처리되지 않은 까닭은 일반 문구로 그리고 화면은 깨지지 않는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const raw = (over: Record<string, unknown>) => ({ ...message(), ...over });
    const body = {
      topic: { id, started_at: AT, open: false, slack_thread: null },
      messages: [
        raw({
          turns: [{ ...ended("budget"), end_reason: "a_newer_reason" }],
        }),
        raw({ turns: [], not_started: { reason: "a_newer_reason" } }),
      ],
      next_cursor: null,
      dm_enabled: true,
    };
    renderAt(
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
    const chat = await within(messages).findByRole("list", { name: "글" });
    const notes = [...chat.querySelectorAll<HTMLElement>("[data-outcome]")];
    expect(
      notes.map((note) => [note.textContent, note.dataset.failed]),
    ).toEqual([
      [dmKo["dm.ended.failed"], "true"],
      [dmKo["dm.notStarted.unknown"], "true"],
    ]);
  });

  test("화면을 연 뒤 들어온 대기 글도 기다린 지 10초에 앞선 요청 줄이 나온다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const opened = Date.now();
    let since = "";
    let reads = 0;
    // A frozen clock, moved by hand: the minute the topic stays open is not waited out.
    setSystemTime(new Date(opened));
    try {
      const { services } = renderAt(
        `/dm/${reviewer.id}?topic=${id}`,
        dmServer({
          agents: [reviewer],
          topics: { [reviewer.id]: () => json(200, topicList([])) },
          reads: {
            [`${reviewer.id}/dm/topics/${id}`]: () => {
              reads += 1;
              return json(
                200,
                reads === 1
                  ? topicRead(id, [message()])
                  : topicRead(
                      id,
                      [
                        message(),
                        message({
                          body: "나중에 보낸 글",
                          turns: [waitingTurn(since)],
                        }),
                      ],
                      {
                        topic: {
                          id: id as never,
                          started_at: AT,
                          open: true,
                          slack_thread: null,
                          task_session_id: null,
                        },
                      },
                    ),
              );
            },
          },
        }),
      );
      const messages = await pane("글");
      await within(messages).findByText("설정 파일");
      const arrived = opened + 60_000;
      setSystemTime(new Date(arrived));
      since = new Date(arrived - 9_800).toISOString();
      await services.queryClient.refetchQueries({
        predicate: (q) => q.queryKey.includes("dm-topic"),
      });
      await within(messages).findByText("나중에 보낸 글");
      absent(within(messages).queryByText(dmKo["dm.wait.queued"]));
      setSystemTime(new Date(arrived + 300));
      expect(
        await within(messages).findByText(
          dmKo["dm.wait.queued"],
          {},
          { timeout: 2_000 },
        ),
      ).toBeDefined();
    } finally {
      setSystemTime();
    }
  });

  test("다시 읽기가 실패해도 앞서 받은 글과 주제는 남고, 실패를 알리며 늦게 다시 읽는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let topicReads = 0;
    let listReads = 0;
    const openTopic = topicRead(id, [message({ turns: [waitingTurn(AT)] })], {
      topic: {
        id: id as never,
        started_at: AT,
        open: true,
        slack_thread: null,
        task_session_id: null,
      },
    });
    const { services } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () => {
            listReads += 1;
            return listReads === 1
              ? json(
                  200,
                  topicList([topicItem({ id: id as never, open: true })]),
                )
              : new Response(
                  JSON.stringify({
                    error: { code: "RATE_LIMITED", message: "slow down" },
                  }),
                  {
                    status: 429,
                    headers: {
                      "content-type": "application/json",
                      "retry-after": "60",
                    },
                  },
                );
          },
        },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () => {
            topicReads += 1;
            return topicReads === 1
              ? json(200, openTopic)
              : apiError(500, "INTERNAL", "boom");
          },
        },
      }),
    );
    const messages = await pane("글");
    const topics = await pane("주제");
    await within(messages).findByText(dmKo["dm.status.answering"]);
    await within(topics).findByText("배포 설정 질문");
    await services.queryClient
      .refetchQueries({ predicate: (q) => q.queryKey.includes(reviewer.id) })
      .catch(() => {});
    expect(
      await within(messages).findByText(dmKo["dm.messages.stale"]),
    ).toBeDefined();
    expect(within(messages).getByText("스테이징 배포 설정은 어디서 읽나요?"));
    expect(
      within(messages).getByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    expect(
      await within(topics).findByText(dmKo["dm.topics.stale"]),
    ).toBeDefined();
    expect(within(topics).getByText("배포 설정 질문")).toBeDefined();
    const query = services.queryClient
      .getQueryCache()
      .findAll({ predicate: (q) => q.queryKey.includes("dm-topic") })[0];
    const interval = query?.observers[0]?.options.refetchInterval;
    if (typeof interval !== "function" || query === undefined) {
      throw new Error("the topic has no pace");
    }
    expect(interval(query as never)).toBe(30_000);
  });

  test("열린 턴 없이 보낸 글의 거울이 pending이면 주제를 다시 읽어 posted가 된 줄로 바꾸고, 끝에 닿으면 다시 읽기를 멈춘다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const sent = message({
      turns: [],
      not_started: { reason: "rollout_not_on" },
      mirror: "pending",
    });
    const url = "https://acme.slack.com/archives/D0001/p1765256400000100";
    let reads = 0;
    const { services } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () => {
            reads += 1;
            return json(
              200,
              topicRead(id, [
                reads === 1
                  ? sent
                  : {
                      ...sent,
                      mirror: "posted",
                      slack: { ts: "1765256400.000100", url },
                    },
              ]),
            );
          },
        },
      }),
    );
    const messages = await pane("글");
    expect(
      await within(messages).findByText("Slack에 보내는 중"),
    ).toBeDefined();
    const pace = () => {
      const query = services.queryClient
        .getQueryCache()
        .findAll({ predicate: (q) => q.queryKey.includes("dm-topic") })[0];
      const interval = query?.observers[0]?.options.refetchInterval;
      if (typeof interval !== "function" || query === undefined) {
        throw new Error("the topic has no pace");
      }
      return interval(query as never);
    };
    // The topic is not open: only the pending mirror keeps it read again.
    expect(pace()).toBe(3_000);
    await services.queryClient.refetchQueries({
      predicate: (q) => q.queryKey.includes("dm-topic"),
    });
    await waitFor(() => expect(reads).toBe(2));
    const link = await within(messages).findByRole("link", {
      name: /Slack에서 보기/,
    });
    expect(link.getAttribute("href")).toBe(url);
    absent(within(messages).queryByText("Slack에 보내는 중"));
    await waitFor(() => expect(pace()).toBe(false));
  });

  test("이전 글 보기는 앞 쪽의 글을 읽어 위에 붙인다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const path = `${reviewer.id}/dm/topics/${id}`;
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [path]: () =>
            json(
              200,
              topicRead(id, [message({ sent_at: LATER, body: "최근 글" })], {
                next_cursor: "older-1",
              }),
            ),
          [`${path}?cursor=older-1`]: () =>
            json(200, topicRead(id, [message({ body: "앞선 글" })])),
        },
      }),
    );
    const messages = await pane("글");
    await within(messages).findByText("최근 글");
    (
      await within(messages).findByRole("button", { name: "이전 글 보기" })
    ).click();
    await within(messages).findByText("앞선 글");
    expect(api.calls.some((call) => call.search === "?cursor=older-1")).toBe(
      true,
    );
    const chat = within(messages).getByRole("list", { name: "글" });
    const mine = within(chat)
      .getAllByRole("article")
      .filter((a) => a.dataset.side === "self")
      .map((a) => a.textContent ?? "");
    expect(mine[0]).toContain("앞선 글");
    expect(mine[1]).toContain("최근 글");
    absent(within(messages).queryByRole("button", { name: "이전 글 보기" }));
  });

  test("a topic alone: the way back to the whole conversation, its Slack thread, and the session it went on in under its last message", async () => {
    const reviewer = agent("리뷰 도우미", false);
    const id = crypto.randomUUID();
    const session = crypto.randomUUID();
    const url = "https://acme.slack.com/archives/D1/p1765256400000100";
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(
              200,
              topicRead(
                id,
                [
                  message({
                    source: "slack",
                    body: "Slack에서 쓴 첫 글",
                    mirror: null,
                    slack: { ts: "1765256400.000100", url },
                    turns: [],
                  }),
                ],
                {
                  topic: {
                    id: id as never,
                    started_at: AT,
                    open: false,
                    slack_thread: { url },
                    task_session_id: session,
                  },
                  dm_enabled: false,
                },
              ),
            ),
        },
      }),
    );
    const messages = await pane("글");
    await within(messages).findByText("Slack에서 쓴 첫 글");
    const href = (name: string | RegExp) =>
      within(messages).getByRole("link", { name }).getAttribute("href");
    expect(href(dmKo["dm.topic.whole"])).toBe(`/dm/${reviewer.id}`);
    expect(href(/Slack에서 보기/)).toBe(url);
    expect(href(dmKo["dm.session.open"])).toBe(`/sessions/${session}`);
  });

  test("다른 채널을 읽은 답 아래에 읽은 곳이 한 줄로 붙고, 읽지 않은 답에는 없다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const channel = (name: string | null) => ({ id: "C0OPS", name });
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () =>
            json(200, topicList([topicItem({ id: id as never })])),
        },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(
              200,
              topicRead(id, [
                message({
                  turns: [
                    turn({
                      answer: "읽고 한 답",
                      channels_read: {
                        history: [
                          { ...channel("고객문의"), days: 7 },
                          { ...channel(null), days: 1 },
                          { ...channel(null), is_private: true, days: 2 },
                        ],
                        search: ["제품", "공지", "배포", "장애"].map(channel),
                        found_at: "2026-12-03T04:12:00.000Z",
                      },
                    }),
                  ],
                }),
                message({
                  turns: [turn({ answer: "그냥 한 답", channels_read: null })],
                }),
              ]),
            ),
        },
      }),
    );
    const messages = await pane("글");
    const articleOf = async (text: string) =>
      (await within(messages).findByText(text)).closest("article");
    expect((await articleOf("읽고 한 답"))?.textContent).toEndWith(
      "읽은 곳: #고객문의(지난 7일), C0OPS(지난 1일), 비공개 채널 C0OPS(지난 2일) · 검색으로 찾음: #제품, #공지, #배포 외 1곳 (12월 3일)",
    );
    const plain = (await articleOf("그냥 한 답"))?.textContent;
    expect(plain).toContain("그냥 한 답");
    expect(plain).not.toContain("읽은 곳");
  });

  test("답마다 표 이름이 다르고, 글과 답과 주제 첫 줄은 글자 방향을 스스로 정한다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const table = "| 값 | 뜻 |\n| --- | --- |\n| a | b |";
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () =>
            json(200, topicList([topicItem({ id: id as never })])),
        },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(
              200,
              topicRead(id, [
                message({ turns: [turn({ answer: table })] }),
                message({ body: "مرحبا", turns: [turn({ answer: table })] }),
              ]),
            ),
        },
      }),
    );
    const messages = await pane("글");
    const chat = await within(messages).findByRole("list", { name: "글" });
    await waitFor(() =>
      expect(within(chat).getAllByRole("region")).toHaveLength(2),
    );
    expect(
      within(chat)
        .getAllByRole("region")
        .map((region) => region.getAttribute("aria-label")),
    ).toEqual(["1번째 답에 든 표", "2번째 답에 든 표"]);
    expect(within(chat).getByText("مرحبا").getAttribute("dir")).toBe("auto");
    expect(
      within(chat).getAllByRole("table")[0]?.closest('[dir="auto"]') != null,
    ).toBe(true);
    const topics = await pane("주제");
    const first = await within(topics).findByText("배포 설정 질문");
    expect(first.getAttribute("dir")).toBe("auto");
  });
});

function sentAnswer(topicId: string, over: Record<string, unknown> = {}) {
  return postDmMessageResponseSchema.parse({
    id: crypto.randomUUID(),
    topic_id: topicId,
    seq: 2,
    mirror: "pending",
    not_started: null,
    ...over,
  });
}

function linkedSlack(status: "active" | "revoked") {
  return linkedAccountSchema.parse({
    id: crypto.randomUUID(),
    user_id: USER_ID,
    provider: "slack",
    external_tenant: "T0001",
    external_user_id: "U0001",
    external_tenant_name: null,
    external_user_name: null,
    status,
    verified_at: AT,
    revision: 1,
    expires_at: null,
  });
}

const FIELD = "에이전트에게 보낼 글";

function write(field: HTMLElement, text: string) {
  fireEvent.change(field, { target: { value: text } });
  fireEvent.submit(field.closest("form") as HTMLFormElement);
}

describe("웹 DM 입력창", () => {
  /** One open topic of one agent; `posted` says what the read shows after a send. */
  function composerServer(
    reviewer: AgentListItem,
    id: string,
    post: () => Response | Promise<Response>,
    after: () => DmMessage[] = () => [message()],
  ): Routes {
    return {
      ...dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(200, topicRead(id, after())),
        },
      }),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${reviewer.id}/dm/messages`]: post,
    };
  }

  const posts = (
    calls: readonly { method: string; path: string; body: unknown }[],
  ) =>
    calls
      .filter(
        (call) => call.method === "POST" && call.path.endsWith("/dm/messages"),
      )
      .map((call) => call.body as Record<string, unknown>);

  test("입력창으로 보내면 보내는 중을 거쳐 보냈습니다가 되고, 주제를 다시 읽어 내 글이 보인다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let posted = false;
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(
        reviewer,
        id,
        async () => {
          await held;
          posted = true;
          return json(201, sentAnswer(id));
        },
        () =>
          posted
            ? [
                message(),
                message({
                  body: "새로 보낸 글",
                  turns: [waitingTurn(new Date().toISOString())],
                }),
              ]
            : [message()],
      ),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "  새로 보낸 글  ");
    expect(await screen.findByText(dmKo["dm.composer.sending"])).toBeDefined();
    release();
    expect(await screen.findByText(dmKo["dm.composer.sent"])).toBeDefined();
    expect(await within(messages).findByText("새로 보낸 글")).toBeDefined();
    expect((field as HTMLTextAreaElement).value).toBe("");
    const [body] = posts(api.calls);
    expect(body?.topic_id).toBe(id);
    expect(body?.body).toBe("새로 보낸 글");
    expect(String(body?.client_message_id)).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    // Said of the message before: the next one is not sent yet.
    fireEvent.change(field, { target: { value: "아직 안 보낸 글" } });
    expect(within(messages).queryByText(dmKo["dm.composer.sent"])).toBeNull();
  });

  test("연결이 끊겨 보내지 못하면 글을 지키고, 다시 보내기는 같은 client_message_id와 같은 글로 보낸다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let attempts = 0;
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError("connection reset");
        return json(201, sentAnswer(id));
      }),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "끊겨도 남을 글");
    expect(await screen.findByText(dmKo["dm.composer.failed"])).toBeDefined();
    expect((field as HTMLTextAreaElement).value).toBe("끊겨도 남을 글");
    (
      within(messages).getByRole("button", {
        name: dmKo["dm.composer.resend"],
      }) as HTMLButtonElement
    ).click();
    expect(await screen.findByText(dmKo["dm.composer.sent"])).toBeDefined();
    const [first, second] = posts(api.calls);
    expect(second).toEqual(first as Record<string, unknown>);
    expect(first?.body).toBe("끊겨도 남을 글");
    expect((field as HTMLTextAreaElement).value).toBe("");
    absent(
      within(messages).queryByRole("button", {
        name: dmKo["dm.composer.resend"],
      }),
    );
  });

  test("시간 초과나 서버 오류 뒤 글을 고치지 않고 다시 보내면 같은 키로, 고쳐 보내면 새 키로 보낸다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const answers = [
      () => apiError(503, "BACKEND_UNAVAILABLE", "down", true),
      () => apiError(408, "REQUEST_TIMEOUT", "slow body"),
      () => json(201, sentAnswer(id)),
    ];
    let attempt = 0;
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => {
        const answer = answers[attempt] ?? answers[2];
        attempt += 1;
        return (answer as () => Response)();
      }),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "첫 글");
    await screen.findByText(dmKo["dm.composer.failed"]);
    await waitFor(() => expect(posts(api.calls)).toHaveLength(1));
    write(field, "첫 글");
    await waitFor(() => expect(posts(api.calls)).toHaveLength(2));
    await screen.findByText(dmKo["dm.composer.failed"]);
    write(field, "고친 글");
    expect(await screen.findByText(dmKo["dm.composer.sent"])).toBeDefined();
    const [first, again, edited] = posts(api.calls);
    expect(again).toEqual(first as Record<string, unknown>);
    expect(edited?.body).toBe("고친 글");
    expect(edited?.client_message_id).not.toBe(first?.client_message_id);
  });

  test("키 서비스를 쓸 수 없어 보내지 못한 글은 그 까닭을 보인다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => keyServiceError()),
    );
    const messages = await pane("글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "첫 글",
    );
    expect(await screen.findByText(KEY_SERVICE_SAID)).toBeDefined();
  });

  test("409 dm_off, 400, 409 IDEMPOTENCY_CONFLICT는 까닭을 보이고 다시 보내기를 두지 않는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    for (const [answer, shown] of [
      [
        () =>
          apiError(409, "AGENT_NOT_RUNNABLE", "off", false, {
            reason_code: "dm_off",
          }),
        dmKo["dm.notStarted.dmOff"],
      ],
      [
        () => apiError(400, "BAD_REQUEST", "too long"),
        dmKo["dm.composer.invalid"],
      ],
      [
        () => apiError(409, "IDEMPOTENCY_CONFLICT", "other body"),
        dmKo["dm.composer.conflict"],
      ],
    ] as const) {
      const id = crypto.randomUUID();
      let refused = false;
      const routes = composerServer(reviewer, id, () => {
        refused = true;
        return answer();
      });
      // The server turned one-to-one conversations off before the send.
      routes[`GET /v1/agents/${reviewer.id}/dm/topics/${id}`] = () =>
        json(
          200,
          topicRead(id, [message()], {
            dm_enabled: !(refused && shown === dmKo["dm.notStarted.dmOff"]),
          }),
        );
      renderAt(`/dm/${reviewer.id}?topic=${id}`, routes);
      const messages = await pane("글");
      const field = await within(messages).findByRole("textbox", {
        name: FIELD,
      });
      write(field, "거절될 글");
      expect(await screen.findByText(shown)).toBeDefined();
      expect((field as HTMLTextAreaElement).value).toBe("거절될 글");
      absent(
        within(messages).queryByRole("button", {
          name: dmKo["dm.composer.resend"],
        }),
      );
      if (shown === dmKo["dm.notStarted.dmOff"]) {
        expect(await screen.findByText(dmKo["dm.composerOff"])).toBeDefined();
        expect((field as HTMLTextAreaElement).disabled).toBe(true);
      }
      cleanup();
    }
  });

  test("IDEMPOTENCY_CONFLICT 뒤 다시 보내면 새 키로 보낸다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let attempt = 0;
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => {
        attempt += 1;
        return attempt === 1
          ? apiError(409, "IDEMPOTENCY_CONFLICT", "other body")
          : json(201, sentAnswer(id));
      }),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "같은 글");
    await screen.findByText(dmKo["dm.composer.conflict"]);
    write(field, "같은 글");
    await screen.findByText(dmKo["dm.composer.sent"]);
    const [first, second] = posts(api.calls);
    expect(second?.client_message_id).not.toBe(first?.client_message_id);
  });

  /** The whole conversation of one agent: `stream` answers each read of it. */
  function streamServer(
    reviewer: AgentListItem,
    stream: () => ListDmMessagesResponse,
    post: () => Response,
  ): Routes {
    return {
      ...dmServer({ agents: [reviewer] }),
      [`GET /v1/agents/${reviewer.id}/dm/messages`]: () => json(200, stream()),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${reviewer.id}/dm/messages`]: post,
    };
  }

  test("the first message of all opens a topic", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const { api } = renderAt(
      `/dm/${reviewer.id}`,
      streamServer(
        reviewer,
        () => conversation([]),
        () => json(201, sentAnswer(crypto.randomUUID())),
      ),
    );
    const messages = await pane("글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "처음 쓰는 글",
    );
    await screen.findByText(dmKo["dm.composer.sent"]);
    expect(posts(api.calls).map((body) => body.topic_id)).toEqual([null]);
  });

  test("a message goes into the topic that was newest when its writing began, whatever opens meanwhile", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const [before, meanwhile] = [crypto.randomUUID(), crypto.randomUUID()];
    // Started in Slack: the conversation goes on in it all the same.
    const older = inTopic(before, {
      source: "slack",
      mirror: null,
      body: "Slack에서 시작한 주제의 글",
    });
    let opened = false;
    const { api, services } = renderAt(
      `/dm/${reviewer.id}`,
      streamServer(
        reviewer,
        () =>
          conversation(
            opened
              ? [older, inTopic(meanwhile, { body: "다른 창에서 쓴 글" })]
              : [older],
          ),
        () =>
          json(
            201,
            sentAnswer(posts(api.calls).length === 1 ? before : meanwhile),
          ),
      ),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    fireEvent.change(field, { target: { value: "쓰던 글" } });
    opened = true;
    await services.queryClient.invalidateQueries();
    await within(messages).findByText("다른 창에서 쓴 글");
    write(field, "쓰던 글을 마친 글");
    await screen.findByText(dmKo["dm.composer.sent"]);
    // Writing that begins now goes on in what stands last now.
    write(field, "그다음 글");
    await waitFor(() => expect(posts(api.calls)).toHaveLength(2));
    expect(posts(api.calls).map((body) => body.topic_id)).toEqual([
      before,
      meanwhile,
    ]);
  });

  test("new topic: the field says so and can be cancelled before sending; once sent the conversation ends in the new topic", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const [before, made] = [crypto.randomUUID(), crypto.randomUUID()];
    let sent = false;
    const { api, history } = renderAt(
      `/dm/${reviewer.id}`,
      streamServer(
        reviewer,
        () =>
          conversation([
            inTopic(before, { body: "앞 주제의 글" }),
            ...(sent ? [inTopic(made, { body: "새 주제의 첫 글" })] : []),
          ]),
        () => {
          sent = true;
          return json(201, sentAnswer(made, { seq: 1 }));
        },
      ),
    );
    const messages = await pane("글");
    const start = async () => {
      const topics = await pane("주제");
      within(topics).getByRole("link", { name: dmKo["dm.topics.new"] }).click();
      await screen.findByText(dmKo["dm.composer.newTopic"]);
    };
    await start();
    // What was there stays on screen while the new topic is written.
    within(messages).getByText("앞 주제의 글");
    within(messages)
      .getByRole("link", { name: dmKo["dm.composer.newTopicCancel"] })
      .click();
    await waitFor(() =>
      absent(within(messages).queryByText(dmKo["dm.composer.newTopic"])),
    );
    expect(posts(api.calls)).toEqual([]);

    await start();
    const field = () =>
      within(messages).getByRole("textbox", { name: FIELD }) as HTMLElement;
    write(field(), "새 주제의 첫 글");
    await waitFor(() => expect(history.location.search).toBe(""));
    await within(messages).findByText("새 주제의 첫 글");
    write(field(), "이어 쓴 글");
    await waitFor(() => expect(posts(api.calls)).toHaveLength(2));
    expect(posts(api.calls).map((body) => body.topic_id)).toEqual([null, made]);
  });

  test("a stopped agent blocks the composer", async () => {
    const reviewer = {
      ...agent("리뷰 도우미", true),
      activation: "inactive" as const,
      emergency_stop: { stopped_at: AT, stopped_by: null, reason: "점검" },
    };
    const { api } = renderAt(
      `/dm/${reviewer.id}`,
      streamServer(
        reviewer,
        () => conversation([inTopic(crypto.randomUUID())]),
        () => json(500, {}),
      ),
    );
    const messages = await pane("글");
    const field = within(messages).getByRole("textbox", {
      name: FIELD,
    }) as HTMLTextAreaElement;
    expect(field.disabled).toBe(true);
    expect(messages.querySelector("[data-dm=stopped]")?.textContent).toBe(
      dmKo["dm.composer.stopped"],
    );
    expect(
      document.querySelector("[data-slot=stop-line]")?.textContent,
    ).toContain("점검");
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    expect(posts(api.calls)).toEqual([]);
    // Nor does the panel start a session of it.
    expect(
      (
        screen.getByRole("button", {
          name: dmKo["dm.newSession"],
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test("꺼진 에이전트에는 새 주제 버튼과 입력창이 없다", async () => {
    const reviewer = agent("결제 에이전트", false);
    const id = crypto.randomUUID();
    renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () =>
            json(
              200,
              topicList([topicItem({ id: id as never })], {
                dm_enabled: false,
              }),
            ),
        },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(200, topicRead(id, [message()], { dm_enabled: false })),
        },
      }),
    );
    const topics = await pane("주제");
    await within(topics).findByRole("list", { name: "주제" });
    absent(within(topics).queryByRole("link", { name: dmKo["dm.topics.new"] }));
    const messages = await pane("글");
    await screen.findByText(dmKo["dm.composerOff"]);
    absent(within(messages).queryByRole("textbox"));
  });

  describe("할 일의 초안", () => {
    const TEXT = "주문 자료를 만든다\n\n자료가 있다";

    /** A conversation whose last message waits for its draft to be started. */
    async function drafted(answer: () => Response) {
      const reviewer = agent("리뷰 도우미", true);
      const spawn = turn({ decision: "spawn_task", answer: null });
      const asked = inTopic(crypto.randomUUID(), {
        body: "그럼 그대로 진행해 줘",
      });
      let started: string | null = null;
      const start = `/v1/agents/${reviewer.id}/dm/task-drafts/${spawn.id}/start`;
      const { api } = renderAt(`/dm/${reviewer.id}`, {
        ...dmServer({ agents: [reviewer] }),
        [`GET /v1/agents/${reviewer.id}/dm/messages`]: () =>
          json(
            200,
            conversation([
              {
                ...asked,
                turns: [
                  {
                    ...spawn,
                    task_draft: {
                      text: started ?? TEXT,
                      repository: "acme/shop",
                      state: started === null ? "open" : "accepted",
                    },
                  },
                ],
              },
            ]),
          ),
        [`POST ${start}`]: () => {
          const response = answer();
          if (response.ok) started = sent().at(-1)?.text ?? null;
          return response;
        },
      });
      const sent = () =>
        api.calls
          .filter(({ path }) => path === start)
          .map(({ body }) => body as { draft: string; text: string });
      const messages = await pane("글");
      const card = await waitFor(() => {
        const found = messages.querySelector("[data-slot=dm-task-draft]");
        if (found === null) throw new Error("no draft yet");
        return found as HTMLElement;
      });
      const press = (key: "dm.draft.start" | "dm.draft.edit") =>
        fireEvent.click(within(card).getByRole("button", { name: dmKo[key] }));
      return { card, press, sent };
    }
    const accepted = () => json(202, { state: "accepted" });

    test("본 글을 다시 치지 않고 시작하면, 본 글이 그대로 간다", async () => {
      const { card, press, sent } = await drafted(accepted);
      expect(card.textContent).toContain(dmKo["dm.draft.title"]);
      expect(card.textContent).toContain(TEXT);
      expect(card.textContent).toContain("acme/shop");
      expect(sent()).toEqual([]);
      press("dm.draft.start");
      await within(card).findByText(dmKo["dm.draft.starting"]);
      expect(sent()).toEqual([{ draft: TEXT, text: TEXT }]);
      absent(within(card).queryByRole("button"));
    });

    test("고친 글은 고친 대로 가고, 비우면 시작할 수 없다", async () => {
      const { card, press, sent } = await drafted(accepted);
      press("dm.draft.edit");
      const field = within(card).getByRole("textbox", {
        name: dmKo["dm.draft.text"],
      }) as HTMLTextAreaElement;
      expect(field.value).toBe(TEXT);
      const start = within(card).getByRole("button", {
        name: dmKo["dm.draft.start"],
      }) as HTMLButtonElement;
      fireEvent.change(field, { target: { value: "  " } });
      expect(start.disabled).toBe(true);
      const mine = "배송 자료를 만든다 \n";
      fireEvent.change(field, { target: { value: mine } });
      press("dm.draft.start");
      await within(card).findByText(dmKo["dm.draft.starting"]);
      expect(sent()).toEqual([{ draft: TEXT, text: mine }]);
      expect(card.textContent).toContain(mine);
    });

    test("그사이 바뀌었으면 시작하지 않았다고 말하고, 고친 글은 남는다", async () => {
      const { card, press } = await drafted(() =>
        apiError(409, "REVISION_CONFLICT", "changed", false, {
          reason_code: "task_draft_changed",
        }),
      );
      press("dm.draft.edit");
      const field = within(card).getByRole("textbox") as HTMLTextAreaElement;
      fireEvent.change(field, { target: { value: "고친 글" } });
      press("dm.draft.start");
      expect((await refusalNote()).textContent).toBe(dmKo["dm.draft.changed"]);
      expect(
        (within(card).getByRole("textbox") as HTMLTextAreaElement).value,
      ).toBe("고친 글");
    });

    test("초안을 보일 수 없으면 한 문장으로 적어 달라고 하고, 실패로 보이지 않는다", async () => {
      const reviewer = agent("리뷰 도우미", true);
      renderAt(`/dm/${reviewer.id}`, {
        ...dmServer({ agents: [reviewer] }),
        [`GET /v1/agents/${reviewer.id}/dm/messages`]: () =>
          json(
            200,
            conversation([
              inTopic(crypto.randomUUID(), {
                turns: [
                  turn({
                    decision: "spawn_task",
                    answer: null,
                    task_refused: "unclear",
                  }),
                ],
              }),
            ]),
          ),
      });
      const messages = await pane("글");
      const line = (
        await within(messages).findByText(dmKo["dm.taskRefused.unclear"])
      ).closest("[data-outcome]");
      expect(line?.hasAttribute("data-failed")).toBe(false);
    });
  });

  test("거울 다시 보내기가 늦게 거절되면 그 사이 누른 것이 아니라 [다시 보내기] 곁에서 말한다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const lines = message({ mirror: "unconfirmed" });
    const answer = Promise.withResolvers<Response>();
    renderAt(`/dm/${reviewer.id}?topic=${id}`, {
      ...dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(200, topicRead(id, [lines])),
        },
      }),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${reviewer.id}/dm/messages/${lines.id}/mirror`]: () =>
        answer.promise,
    });
    const messages = await pane("글");
    const resend = (await within(messages).findByRole("button", {
      name: dmKo["dm.mirror.resend"],
    })) as HTMLButtonElement;
    resend.click();
    within(messages).getByRole("textbox", { name: FIELD }).click();
    answer.resolve(apiError(500, "INTERNAL", "x"));
    await refusalNote();
    expect(refusedFrom() === resend).toBe(true);
  });

  test("확인하지 못한 거울은 다시 보내기로 거울 route를 부르고 주제를 다시 읽는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const sent = message({ mirror: "unconfirmed" });
    let resent = false;
    const { api } = renderAt(`/dm/${reviewer.id}?topic=${id}`, {
      ...dmServer({
        agents: [reviewer],
        topics: { [reviewer.id]: () => json(200, topicList([])) },
        reads: {
          [`${reviewer.id}/dm/topics/${id}`]: () =>
            json(
              200,
              topicRead(id, [
                { ...sent, mirror: resent ? "pending" : "unconfirmed" },
              ]),
            ),
        },
      }),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${reviewer.id}/dm/messages/${sent.id}/mirror`]: () => {
        resent = true;
        return json(202, { mirror: "pending" });
      },
    });
    const messages = await pane("글");
    const line = await waitFor(() => {
      const found = messages.querySelector('[data-mirror="unconfirmed"]');
      expect(found?.textContent).toContain(dmKo["dm.mirror.unconfirmed"]);
      return found as HTMLElement;
    });
    (
      within(line).getByRole("button", {
        name: dmKo["dm.mirror.resend"],
      }) as HTMLButtonElement
    ).click();
    expect(
      await within(messages).findByText(dmKo["dm.mirror.pending"]),
    ).toBeDefined();
    expect(
      api.calls.some(
        (call) =>
          call.method === "POST" &&
          call.path ===
            `/v1/agents/${reviewer.id}/dm/messages/${sent.id}/mirror`,
      ),
    ).toBe(true);
    absent(
      within(messages).queryByRole("button", {
        name: dmKo["dm.mirror.resend"],
      }),
    );
  });

  test("그린 주제를 다시 읽다 404가 나면 찾을 수 없습니다 판으로 바뀐다", async () => {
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
              ? json(200, topicRead(id, [message()]))
              : apiError(404, "NOT_FOUND", "gone");
          },
        },
      }),
    );
    const messages = await pane("글");
    await within(messages).findByText("설정 파일");
    await services.queryClient
      .refetchQueries({ predicate: (q) => q.queryKey.includes("dm-topic") })
      .catch(() => {});
    expect(
      await screen.findByText(dmKo["dm.notFound.topicTitle"]),
    ).toBeDefined();
    absent(screen.queryByText(dmKo["dm.messages.stale"]));
    absent(screen.queryByText("설정 파일"));
  });

  test("Slack 계정이 없거나 끊겼으면 입력창 위에 연결로 가는 띠가 있다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    for (const items of [[], [linkedSlack("revoked")]]) {
      const id = crypto.randomUUID();
      const routes = composerServer(reviewer, id, () =>
        json(201, sentAnswer(id)),
      );
      routes["GET /v1/linked-accounts"] = () => json(200, { items });
      const view = renderAt(`/dm/${reviewer.id}?topic=${id}`, routes);
      const messages = await pane("글");
      await within(messages).findByRole("textbox", { name: FIELD });
      const band = await within(messages).findByText(
        dmKo["dm.composer.slackUnlinked"],
      );
      expect(
        within(band)
          .getByRole("link", { name: dmKo["dm.composer.slackLink"] })
          .getAttribute("href"),
      ).toBe("/account#linked-accounts");
      view.container.remove();
      document.body.innerHTML = "";
    }
  });

  test("Slack 계정이 연결돼 있거나 연결을 읽지 못하면 띠가 없다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    for (const [accounts, settled] of [
      [() => json(200, { items: [linkedSlack("active")] }), "success"],
      [() => apiError(500, "INTERNAL", "boom"), "error"],
    ] as const) {
      const id = crypto.randomUUID();
      const routes = composerServer(reviewer, id, () =>
        json(201, sentAnswer(id)),
      );
      routes["GET /v1/linked-accounts"] = accounts;
      const view = renderAt(`/dm/${reviewer.id}?topic=${id}`, routes);
      const messages = await pane("글");
      await within(messages).findByRole("textbox", { name: FIELD });
      await waitFor(() => {
        const [read] = view.services.queryClient.getQueryCache().findAll({
          predicate: (query) => query.queryKey.includes("linked-accounts"),
        });
        expect(read?.state.status).toBe(settled);
      });
      absent(within(messages).queryByText(dmKo["dm.composer.slackUnlinked"]));
      view.container.remove();
      document.body.innerHTML = "";
    }
  });

  /** Two readable topics of one agent. */
  function twoTopics(post: () => Response | Promise<Response>) {
    const reviewer = agent("리뷰 도우미", true);
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    const item = (id: string, preview: string) =>
      topicItem({
        id: id as never,
        first_message: { source: "web", preview, body_state: null },
      });
    const routes: Routes = {
      ...dmServer({
        agents: [reviewer],
        topics: {
          [reviewer.id]: () =>
            json(200, topicList([item(a, "주제 가"), item(b, "주제 나")])),
        },
        reads: {
          [`${reviewer.id}/dm/topics/${a}`]: () =>
            json(200, topicRead(a, [message({ body: "가의 글" })])),
          [`${reviewer.id}/dm/topics/${b}`]: () =>
            json(200, topicRead(b, [message({ body: "나의 글" })])),
        },
      }),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${reviewer.id}/dm/messages`]: post,
    };
    return { reviewer, a, b, routes };
  }

  const openTopic = async (preview: string, body: string) => {
    const topics = await pane("주제");
    (
      await within(topics).findByRole("link", { name: new RegExp(preview) })
    ).click();
    await screen.findByText(body);
    return pane("글");
  };

  test("주제를 바꾸면 앞 주제에서 쓴 글이 따라오지 않는다", async () => {
    const { reviewer, a, routes } = twoTopics(() => json(201, sentAnswer("x")));
    renderAt(`/dm/${reviewer.id}?topic=${a}`, routes);
    // Both topics read once, so going back draws from the cache at once.
    await openTopic("주제 나", "나의 글");
    let messages = await openTopic("주제 가", "가의 글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    fireEvent.change(field, { target: { value: "가에 쓰던 글" } });
    messages = await openTopic("주제 나", "나의 글");
    const there = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    expect(there.value).toBe("");
  });

  test("가에서 실패한 글을 나 주제에서 보내면 다시 보내기 없이 새 키로 나에 보낸다", async () => {
    let attempt = 0;
    const { reviewer, a, b, routes } = twoTopics(() => {
      attempt += 1;
      if (attempt === 1) throw new TypeError("connection reset");
      return json(201, sentAnswer(b));
    });
    const { api } = renderAt(`/dm/${reviewer.id}?topic=${a}`, routes);
    await openTopic("주제 나", "나의 글");
    let messages = await openTopic("주제 가", "가의 글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "가에 보낼 글",
    );
    await screen.findByText(dmKo["dm.composer.failed"]);
    messages = await openTopic("주제 나", "나의 글");
    absent(
      within(messages).queryByRole("button", {
        name: dmKo["dm.composer.resend"],
      }),
    );
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "가에 보낼 글",
    );
    await screen.findByText(dmKo["dm.composer.sent"]);
    const [first, second] = posts(api.calls);
    expect(first?.topic_id).toBe(a);
    expect(second?.topic_id).toBe(b);
    expect(second?.client_message_id).not.toBe(first?.client_message_id);
  });

  test("같은 글을 두 번 연달아 보내면 키가 달라 입력이 둘이다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => json(201, sentAnswer(id))),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "네");
    await screen.findByText(dmKo["dm.composer.sent"]);
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(""));
    write(field, "네");
    await waitFor(() => expect(posts(api.calls)).toHaveLength(2));
    const [first, second] = posts(api.calls);
    expect(second?.body).toBe("네");
    expect(second?.client_message_id).not.toBe(first?.client_message_id);
  });

  test("글자 수를 넘기면 보내기만 막고 까닭을 말하며, 입력칸은 줄일 수 있게 열려 있다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => apiError(400, "BAD_REQUEST", "no")),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "가".repeat(16_001));
    const send = within(messages).getByRole("button", {
      name: dmKo["dm.composer.send"],
    });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    act(() => send.focus());
    expect(
      (
        await screen.findAllByText(
          "글은 16,000자까지 보낼 수 있습니다. 글을 줄이세요.",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect((field as HTMLTextAreaElement).disabled).toBe(false);
    expect(posts(api.calls)).toEqual([]);
    fireEvent.change(field, { target: { value: "가".repeat(16_000) } });
    expect(send.getAttribute("aria-disabled")).toBeNull();
  });

  test("보내기가 429를 받으면 기다리는 동안 보내기를 막고 까닭을 보이며 글은 남는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () =>
        apiError(429, "RATE_LIMITED", "slow down", true),
      ),
    );
    const messages = await pane("글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "기다릴 글");
    expect(await screen.findByText(dmKo["dm.composer.wait"])).toBeDefined();
    expect((field as HTMLTextAreaElement).value).toBe("기다릴 글");
    expect(
      (
        within(messages).getByRole("button", {
          name: dmKo["dm.composer.send"],
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    absent(
      within(messages).queryByRole("button", {
        name: dmKo["dm.composer.resend"],
      }),
    );
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    expect(posts(api.calls)).toHaveLength(1);
  });

  const isDisabled = (messages: HTMLElement, name: string) =>
    (within(messages).getByRole("button", { name }) as HTMLButtonElement)
      .disabled;

  test("429 기다림이 끝나면 입력과 보내기가 풀리고 같은 키로 다시 보낸다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let attempt = 0;
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => {
        attempt += 1;
        return attempt === 1
          ? apiError(429, "RATE_LIMITED", "slow down", true)
          : json(201, sentAnswer(id));
      }),
    );
    const messages = await pane("글");
    const field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    jest.useFakeTimers({ now: new Date() });
    try {
      write(field, "기다릴 글");
      await act(async () => {
        while (posts(api.calls).length === 0) await Promise.resolve();
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
      });
      expect(screen.getByText(dmKo["dm.composer.wait"])).toBeDefined();
      expect(field.disabled).toBe(true);
      act(() => jest.advanceTimersByTime(29_000));
      expect(field.disabled).toBe(true);
      act(() => jest.advanceTimersByTime(1_000));
      expect(field.disabled).toBe(false);
      expect(isDisabled(messages, dmKo["dm.composer.send"])).toBe(false);
      absent(within(messages).queryByText(dmKo["dm.composer.wait"]));
      expect(field.value).toBe("기다릴 글");
    } finally {
      jest.useRealTimers();
    }
    (
      within(messages).getByRole("button", {
        name: dmKo["dm.composer.resend"],
      }) as HTMLButtonElement
    ).click();
    await screen.findByText(dmKo["dm.composer.sent"]);
    const [first, again] = posts(api.calls);
    expect(again).toEqual(first as Record<string, unknown>);
  });

  test("가에서 429로 기다리다 나에 갔다 돌아오면 쓰던 글과 남은 기다림이 그대로고, 끝나면 같은 키로 다시 보낸다", async () => {
    let attempt = 0;
    const { reviewer, a, routes } = twoTopics(() => {
      attempt += 1;
      return attempt === 1
        ? apiError(429, "RATE_LIMITED", "slow down", true)
        : json(201, sentAnswer(a));
    });
    const { api } = renderAt(`/dm/${reviewer.id}?topic=${a}`, routes);
    await openTopic("주제 나", "나의 글");
    let messages = await openTopic("주제 가", "가의 글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "가에 보낼 글",
    );
    await screen.findByText(dmKo["dm.composer.wait"]);
    messages = await openTopic("주제 나", "나의 글");
    let field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    expect(field.value).toBe("");
    expect(field.disabled).toBe(false);
    absent(within(messages).queryByText(dmKo["dm.composer.wait"]));
    messages = await openTopic("주제 가", "가의 글");
    field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    expect(field.value).toBe("가에 보낼 글");
    expect(field.disabled).toBe(true);
    expect(screen.getByText(dmKo["dm.composer.wait"])).toBeDefined();
    expect(isDisabled(messages, dmKo["dm.composer.send"])).toBe(true);
    // Coming back again once the wait is over: no wait, the same key.
    messages = await openTopic("주제 나", "나의 글");
    setSystemTime(new Date(Date.now() + 30_000));
    try {
      messages = await openTopic("주제 가", "가의 글");
      field = (await within(messages).findByRole("textbox", {
        name: FIELD,
      })) as HTMLTextAreaElement;
      expect(field.value).toBe("가에 보낼 글");
      expect(field.disabled).toBe(false);
      (
        (await within(messages).findByRole("button", {
          name: dmKo["dm.composer.resend"],
        })) as HTMLButtonElement
      ).click();
      await screen.findByText(dmKo["dm.composer.sent"]);
    } finally {
      setSystemTime();
    }
    const [first, again] = posts(api.calls);
    expect(again).toEqual(first as Record<string, unknown>);
    expect(first?.topic_id).toBe(a);
    expect(field.value).toBe("");
  });

  test("보내기에 성공한 주제는 다시 와도 글·키·기다림이 남지 않는다", async () => {
    let attempt = 0;
    const { reviewer, a, routes } = twoTopics(() => {
      attempt += 1;
      return attempt === 1
        ? apiError(503, "BACKEND_UNAVAILABLE", "down", true)
        : json(201, sentAnswer(a));
    });
    const { api } = renderAt(`/dm/${reviewer.id}?topic=${a}`, routes);
    await openTopic("주제 나", "나의 글");
    let messages = await openTopic("주제 가", "가의 글");
    const field = await within(messages).findByRole("textbox", { name: FIELD });
    write(field, "같은 글");
    await screen.findByText(dmKo["dm.composer.failed"]);
    write(field, "같은 글");
    await screen.findByText(dmKo["dm.composer.sent"]);
    messages = await openTopic("주제 나", "나의 글");
    messages = await openTopic("주제 가", "가의 글");
    const back = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    expect(back.value).toBe("");
    absent(within(messages).queryByText(dmKo["dm.composer.sent"]));
    write(back, "같은 글");
    await waitFor(() => expect(posts(api.calls)).toHaveLength(3));
    const [first, second, third] = posts(api.calls);
    expect(second?.client_message_id).toBe(first?.client_message_id);
    expect(third?.client_message_id).not.toBe(first?.client_message_id);
  });

  test("한 에이전트의 새 주제에서 보내는 중이어도 다른 에이전트의 새 주제 입력창은 막히지 않는다", async () => {
    const one = agent("리뷰 도우미", true);
    const two = agent("배포 도우미", true);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { history } = renderAt(`/dm/${one.id}?new=1`, {
      ...dmServer({
        agents: [one, two],
        topics: {
          [one.id]: () => json(200, topicList([])),
          [two.id]: () => json(200, topicList([])),
        },
      }),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${one.id}/dm/messages`]: async () => {
        await held;
        return apiError(503, "BACKEND_UNAVAILABLE", "down", true);
      },
    });
    let messages = await pane("글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "하나의 첫 글",
    );
    await screen.findByText(dmKo["dm.composer.sending"]);
    await act(() => history.push(`/dm/${two.id}?new=1`));
    messages = await pane("글");
    const field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    expect(field.value).toBe("");
    fireEvent.change(field, { target: { value: "둘의 글" } });
    try {
      expect(isDisabled(messages, dmKo["dm.composer.send"])).toBe(false);
      absent(within(messages).queryByText(dmKo["dm.composer.sending"]));
    } finally {
      release();
    }
  });

  /** A new-topic send for `one` that answers 201 with `made` once released. */
  function slowNewTopic(one: AgentListItem, two: AgentListItem, made: string) {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let answered: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      answered = resolve;
    });
    const routes = {
      ...dmServer({ agents: [one, two] }),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${one.id}/dm/messages`]: async () => {
        await held;
        answered();
        return json(201, sentAnswer(made, { seq: 1, mirror: "not_target" }));
      },
    };
    // Lets the answer through and waits until the composer has handled it.
    const answer = () =>
      act(async () => {
        release();
        await done;
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    return { routes, answer };
  }

  test("새 주제를 보내는 중에 다른 에이전트로 가면 성공해도 그 화면과 기록에 머문다", async () => {
    const one = agent("리뷰 도우미", true);
    const two = agent("배포 도우미", true);
    const made = crypto.randomUUID();
    const { routes, answer } = slowNewTopic(one, two, made);
    const { history } = renderAt(`/dm/${one.id}?new=1`, routes);
    let messages = await pane("글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "하나의 첫 글",
    );
    await screen.findByText(dmKo["dm.composer.sending"]);
    await act(() => history.push(`/dm/${two.id}?new=1`));
    messages = await pane("글");
    await within(messages).findByRole("textbox", { name: FIELD });
    const entries = history.length;
    await answer();
    expect(history.location.pathname).toBe(`/dm/${two.id}`);
    expect(history.location.search).toContain("new=");
    expect(history.length).toBe(entries);
    await act(() => history.back());
    expect(history.location.pathname).toBe(`/dm/${one.id}`);
    expect(history.location.search).toContain("new=");
  });

  test("새 주제를 보내는 동안 그 화면에 그대로 있으면 성공한 뒤 전체 대화로 바뀐다", async () => {
    const one = agent("리뷰 도우미", true);
    const two = agent("배포 도우미", true);
    const made = crypto.randomUUID();
    const { routes, answer } = slowNewTopic(one, two, made);
    const { history } = renderAt(`/dm/${one.id}?new=1`, routes);
    const messages = await pane("글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "하나의 첫 글",
    );
    await screen.findByText(dmKo["dm.composer.sending"]);
    const entries = history.length;
    await answer();
    await waitFor(() => expect(history.location.search).toBe(""));
    expect(history.location.pathname).toBe(`/dm/${one.id}`);
    expect(history.length).toBe(entries);
  });

  test("한 에이전트의 주제와 새 주제에서 쓴 글과 기다림은 다른 에이전트로 가지 않는다", async () => {
    const one = agent("리뷰 도우미", true);
    const two = agent("배포 도우미", true);
    const topic = crypto.randomUUID();
    const other = crypto.randomUUID();
    const item = (id: string, preview: string) =>
      topicItem({
        id: id as never,
        first_message: { source: "web", preview, body_state: null },
      });
    const { api, history } = renderAt(`/dm/${one.id}?topic=${topic}`, {
      ...dmServer({
        agents: [one, two],
        topics: {
          [one.id]: () => json(200, topicList([item(topic, "주제 가")])),
          [two.id]: () => json(200, topicList([item(other, "주제 다")])),
        },
        reads: {
          [`${one.id}/dm/topics/${topic}`]: () =>
            json(200, topicRead(topic, [message({ body: "가의 글" })])),
          [`${two.id}/dm/topics/${other}`]: () =>
            json(200, topicRead(other, [message({ body: "다의 글" })])),
        },
      }),
      "GET /v1/linked-accounts": () =>
        json(200, { items: [linkedSlack("active")] }),
      [`POST /v1/agents/${one.id}/dm/messages`]: () =>
        apiError(429, "RATE_LIMITED", "slow down", true),
      [`POST /v1/agents/${two.id}/dm/messages`]: () =>
        json(201, sentAnswer(other)),
    });
    let messages = await pane("글");
    write(
      await within(messages).findByRole("textbox", { name: FIELD }),
      "하나에 보낼 글",
    );
    await screen.findByText(dmKo["dm.composer.wait"]);
    const go = async (search: string, agentId: string) => {
      await act(() => history.push(`/dm/${agentId}${search}`));
      messages = await pane("글");
      return (await within(messages).findByRole("textbox", {
        name: FIELD,
      })) as HTMLTextAreaElement;
    };
    let field = await go(`?topic=${other}`, two.id);
    await within(messages).findByText("다의 글");
    expect(field.value).toBe("");
    expect(field.disabled).toBe(false);
    absent(within(messages).queryByText(dmKo["dm.composer.wait"]));
    // The new topic of each agent keeps its own draft.
    field = await go("?new=1", one.id);
    fireEvent.change(field, { target: { value: "하나의 새 주제 글" } });
    field = await go("?new=1", two.id);
    expect(field.value).toBe("");
    field = await go("?new=1", one.id);
    expect(field.value).toBe("하나의 새 주제 글");
    field = await go(`?topic=${topic}`, one.id);
    await within(messages).findByText("가의 글");
    expect(field.value).toBe("하나에 보낼 글");
    expect(field.disabled).toBe(true);
    field = await go(`?topic=${other}`, two.id);
    write(field, "둘에 보낼 글");
    await screen.findByText(dmKo["dm.composer.sent"]);
    const [first, second] = posts(api.calls);
    expect(second?.topic_id).toBe(other);
    expect(second?.client_message_id).not.toBe(first?.client_message_id);
  });

  test("dm_off로 거절된 뒤 다시 켜진 것을 읽으면 꺼짐 문구를 거두고 글을 남긴다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let enabled = true;
    const routes = composerServer(reviewer, id, () => {
      enabled = false;
      return apiError(409, "AGENT_NOT_RUNNABLE", "off", false, {
        reason_code: "dm_off",
      });
    });
    routes[`GET /v1/agents/${reviewer.id}/dm/topics/${id}`] = () =>
      json(200, topicRead(id, [message()], { dm_enabled: enabled }));
    const { api, services } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      routes,
    );
    const messages = await pane("글");
    const field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    const listReads = () =>
      api.calls.filter((call) => call.path === "/v1/agents").length;
    const before = listReads();
    write(field, "꺼졌던 글");
    await screen.findByText(dmKo["dm.composerOff"]);
    expect(field.disabled).toBe(true);
    // The roster beside it learns of the switch too.
    await waitFor(() => expect(listReads()).toBeGreaterThan(before));
    expect(screen.getByText(dmKo["dm.notStarted.dmOff"])).toBeDefined();
    enabled = true;
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(field.disabled).toBe(false));
    absent(within(messages).queryByText(dmKo["dm.notStarted.dmOff"]));
    expect(field.value).toBe("꺼졌던 글");
  });

  test("월 예산이 0인 에이전트의 주제는 보내기 전에 까닭을 보이고 입력창을 닫는다", async () => {
    const reviewer = {
      ...agent("리뷰 도우미", true),
      awaiting_budget: { owners: ["정서윤", "박민수"], more_owners: 2 },
    };
    const id = crypto.randomUUID();
    const { api } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      composerServer(reviewer, id, () => json(200, sentAnswer(id))),
    );
    const messages = await pane("글");
    const field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    expect(field.disabled).toBe(true);
    // Said once it is read whether the reader is the agent's manager.
    await waitFor(() =>
      expect(
        document.querySelector("[data-status=budget-zero]")?.textContent,
      ).toBe(
        "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너(정서윤, 박민수 외 2명)가 예산을 정하면 쓸 수 있습니다.",
      ),
    );
    expect(messages.querySelector("[data-dm=budget-zero]")?.textContent).toBe(
      "예산이 정해지면 글을 보낼 수 있습니다.",
    );
    expect(posts(api.calls)).toEqual([]);
  });

  test("창을 연 뒤 예산이 0이 되어 거절되면 쓴 글을 남기고, 예산이 정해지면 다시 보낼 수 있다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let zero = false;
    const { services } = renderAt(`/dm/${reviewer.id}?topic=${id}`, {
      ...composerServer(reviewer, id, () => {
        zero = true;
        return apiError(409, "AGENT_NOT_RUNNABLE", "no budget", false, {
          reason_code: "agent_budget_zero",
        });
      }),
      "GET /v1/agents": () =>
        json(200, {
          items: [
            {
              ...reviewer,
              awaiting_budget: zero ? { owners: [], more_owners: 0 } : null,
            },
          ],
          next_cursor: null,
        }),
    });
    const messages = await pane("글");
    const field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    write(field, "보내려던 글");
    await waitFor(() =>
      expect(messages.querySelector("[data-dm=budget-zero]") === null).toBe(
        false,
      ),
    );
    expect(field.disabled).toBe(true);
    expect(field.value).toBe("보내려던 글");
    expect(screen.getByText(dmKo["dm.ended.budgetZero"])).toBeDefined();
    zero = false;
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(field.disabled).toBe(false));
    expect(field.value).toBe("보내려던 글");
    absent(within(messages).queryByText(dmKo["dm.ended.budgetZero"]));
  });

  test("rollout이 on이 아닌 에이전트의 주제는 보내기 전에 입력창 위에 받지 않는다는 문구를 보이고 보내기를 막는다; on이면 그대로다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    let on = false;
    const routes = composerServer(reviewer, id, () =>
      json(201, sentAnswer(id)),
    );
    routes[`GET /v1/agents/${reviewer.id}/dm/topics/${id}`] = () =>
      json(200, topicRead(id, [message()], { rollout_on: on }));
    const { api, services } = renderAt(
      `/dm/${reviewer.id}?topic=${id}`,
      routes,
    );
    const messages = await pane("글");
    const notice = await within(messages).findByText(
      "이 에이전트는 아직 대화를 받지 않습니다. 여기서 보낸 글은 처리되지 않습니다.",
    );
    expect(notice.dataset.dm).toBe("not-on");
    const field = within(messages).getByRole("textbox", {
      name: FIELD,
    }) as HTMLTextAreaElement;
    // Above the field, not under a message.
    expect(
      notice.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(field.disabled).toBe(true);
    expect(isDisabled(messages, dmKo["dm.composer.send"])).toBe(true);
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    expect(posts(api.calls)).toEqual([]);

    on = true;
    await services.queryClient.invalidateQueries();
    await waitFor(() => expect(field.disabled).toBe(false));
    absent(
      within(messages).queryByText(
        "이 에이전트는 아직 대화를 받지 않습니다. 여기서 보낸 글은 처리되지 않습니다.",
      ),
    );
    write(field, "켜진 뒤 글");
    await screen.findByText(dmKo["dm.composer.sent"]);
    expect(posts(api.calls)).toHaveLength(1);
  });

  test("받지 않은 글이 있는 주제는 글 아래 과거형 줄과 입력창 위 안내가 각각 한 번씩이고 같은 문구가 두 번 보이지 않는다", async () => {
    const reviewer = agent("리뷰 도우미", true);
    const id = crypto.randomUUID();
    const routes = composerServer(reviewer, id, () =>
      json(201, sentAnswer(id)),
    );
    routes[`GET /v1/agents/${reviewer.id}/dm/topics/${id}`] = () =>
      json(
        200,
        topicRead(
          id,
          [message({ turns: [], not_started: { reason: "rollout_not_on" } })],
          { rollout_on: false },
        ),
      );
    renderAt(`/dm/${reviewer.id}?topic=${id}`, routes);
    const messages = await pane("글");
    const notice = await within(messages).findByText(
      "이 에이전트는 아직 대화를 받지 않습니다. 여기서 보낸 글은 처리되지 않습니다.",
    );
    expect(notice.dataset.dm).toBe("not-on");
    expect(
      within(messages).getAllByText(
        "에이전트가 아직 대화를 받지 않아 처리되지 않았습니다.",
      ),
    ).toHaveLength(1);
    expect(
      within(messages).getAllByText(
        "이 에이전트는 아직 대화를 받지 않습니다. 여기서 보낸 글은 처리되지 않습니다.",
      ),
    ).toHaveLength(1);
  });

  test("새 주제도 대화의 rollout_on이 false면 같은 문구를 보이고 막는다", async () => {
    const off = agent("리뷰 도우미", true);
    renderAt(
      `/dm/${off.id}?new=true`,
      streamServer(
        off,
        () => conversation([], { rollout_on: false }),
        () => json(500, {}),
      ),
    );
    const messages = await pane("글");
    expect(
      await within(messages).findByText(
        "이 에이전트는 아직 대화를 받지 않습니다. 여기서 보낸 글은 처리되지 않습니다.",
      ),
    ).toBeDefined();
    expect(
      (
        within(messages).getByRole("textbox", {
          name: FIELD,
        }) as HTMLTextAreaElement
      ).disabled,
    ).toBe(true);
  });

  test("옛 서버의 새 주제 화면은 rollout 문구 없이 보낼 수 있다", async () => {
    const older = agent("문서 도우미", true);
    renderAt(
      `/dm/${older.id}?new=true`,
      streamServer(
        older,
        () => conversation([]),
        () => json(500, {}),
      ),
    );
    const messages = await pane("글");
    const field = (await within(messages).findByRole("textbox", {
      name: FIELD,
    })) as HTMLTextAreaElement;
    await waitFor(() => expect(field.disabled).toBe(false));
    absent(messages.querySelector('[data-dm="not-on"]'));
  });

  test("보내기 전 rollout 문구는 세 언어 모두 앞을 말하고, 보낸 뒤 글 아래 줄은 과거형 그대로다", () => {
    expect(dmKo["dm.composer.notOn"]).toBe(
      "이 에이전트는 아직 대화를 받지 않습니다. 여기서 보낸 글은 처리되지 않습니다.",
    );
    expect(dmEn["dm.composer.notOn"]).toBe(
      "This agent is not taking conversations yet. Messages sent here are not handled.",
    );
    expect(dmJa["dm.composer.notOn"]).toBe(
      "このエージェントはまだ会話を受け付けていません。ここで送ったメッセージは処理されません。",
    );
    expect(dmKo["dm.notStarted.notOn"]).toBe(
      "에이전트가 아직 대화를 받지 않아 처리되지 않았습니다.",
    );
    expect(dmEn["dm.notStarted.notOn"]).toBe(
      "Not handled: the agent is not taking conversations yet.",
    );
    expect(dmJa["dm.notStarted.notOn"]).toBe(
      "エージェントがまだ会話を受け付けていないため、処理されませんでした。",
    );
  });

  test("끄기 경합으로 처리되지 않은 글 아래 줄은 세 언어 모두 보냄 실패가 아니라 처리되지 않음을 말하고 rollout 줄과 같은 꼴이다", () => {
    expect(dmKo["dm.notStarted.dmOff"]).toBe(
      "개인 대화가 꺼져 이 글은 처리되지 않았습니다.",
    );
    expect(dmEn["dm.notStarted.dmOff"]).toBe(
      "Not handled: one-to-one conversations are off.",
    );
    expect(dmJa["dm.notStarted.dmOff"]).toBe(
      "1対1の会話がオフのため、このメッセージは処理されませんでした。",
    );
  });

  test("입력창과 거울의 다시 보내기는 세 언어 모두 이름이 다르다", () => {
    for (const words of [dmKo, dmEn, dmJa]) {
      expect(words["dm.mirror.resend"]).not.toBe(words["dm.composer.resend"]);
    }
  });
});
