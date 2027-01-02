import { describe, expect, test } from "bun:test";
import {
  type AgentListItem,
  type ContinueSessionResponse,
  continueSessionResponseSchema,
  listDmThreadsResponseSchema,
  listTeamThreadsResponseSchema,
  type ReadSessionConversationResponse,
  readDmTalkResponseSchema,
  readSessionConversationResponseSchema,
  readTeamTalkResponseSchema,
  type TeamThread,
} from "@werft-ai/contracts";
import { resizeViewport, setupUser } from "@werft-ai/ui/test-support/dom";
import { dmKo } from "../i18n/dm.ts";
import { dmTalkEn, dmTalkJa, dmTalkKo } from "../i18n/dm-talk.ts";
import { agentListItem } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  memberMe,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import {
  workAgent,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { act, cleanup, renderAt, screen, waitFor, within, fireEvent } =
  await appHarness();

/** In the agent's team: the list tells them what the agent is at. */
const INSIDE: AgentListItem = agentListItem({
  name: "배포 지기",
  summary: workAgent("배포 지기").summary,
});
const ID = INSIDE.id;
const TEAM_TALK = crypto.randomUUID();
const MINA = { id: crypto.randomUUID(), name: "김미나" };
const ME = { id: USER_ID, name: "Owner" };
const at = (minute: number) =>
  `2026-12-28T05:${String(minute).padStart(2, "0")}:00.000Z`;

type Item = Record<string, unknown>;
const message = (author: typeof ME, body: string, over: Item = {}): Item => ({
  kind: "message",
  id: crypto.randomUUID(),
  author,
  sent_at: at(1),
  body,
  body_state: null,
  not_started: null,
  threads: [],
  turns: [],
  ...over,
});

const turn = (over: Item): Item => ({
  id: crypto.randomUUID(),
  attempt: 1,
  state: "ended",
  waiting: null,
  started_at: at(1),
  ended_at: at(2),
  decision: null,
  end_reason: "decided",
  answer: null,
  ...over,
});

const thread = (
  title: string,
  over: Partial<Pick<TeamThread, "group" | "place">> = {},
) => ({
  session: {
    id: crypto.randomUUID(),
    title,
    status: "idle",
    admission_state: "active",
    pause_reason: null,
    awaiting: [],
    last_turn_cut_off: false,
    closed_unfinished: false,
  },
  group: "resting",
  started_at: at(0),
  last_activity_at: at(9),
  asked_by: MINA,
  place: { kind: "talk", topic_id: crypto.randomUUID() },
  ...over,
});

const talk = (items: Item[], over: Item = {}) =>
  readTeamTalkResponseSchema.parse({
    team: { id: crypto.randomUUID(), name: "플랫폼팀" },
    topic_id: TEAM_TALK,
    items,
    next_cursor: null,
    open: false,
    rollout_on: true,
    ...over,
  });

function server(
  items: () => Response,
  threads: ReturnType<typeof thread>[] = [],
  agent: AgentListItem = INSIDE,
): Routes {
  return {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () => json(200, { items: [agent], next_cursor: null }),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    [`GET /v1/agents/${ID}/dm/talk`]: () =>
      json(
        200,
        readDmTalkResponseSchema.parse({
          items: [],
          next_cursor: null,
          topic_id: null,
          in_slack: null,
          hidden_topics: [],
          open: false,
          dm_enabled: true,
          rollout_on: true,
        }),
      ),
    [`GET /v1/agents/${ID}/dm/threads`]: () =>
      json(
        200,
        listDmThreadsResponseSchema.parse({ items: [], next_cursor: null }),
      ),
    [`GET /v1/agents/${ID}/team-talk`]: items,
    [`GET /v1/agents/${ID}/team-talk/threads`]: () =>
      json(
        200,
        listTeamThreadsResponseSchema.parse({
          items: threads,
          next_cursor: null,
          counts: { waiting: 0, working: 0, resting: threads.length },
        }),
      ),
  };
}

describe("팀 스레드의 목록", () => {
  test("줄마다 상태와 부탁한 사람의 이름이 있고, 끝난 것은 수만 보이게 접혀 있다가 펴진다", async () => {
    const over = thread("지난달 정리", { group: "ended" });
    over.session.admission_state = "closed";
    renderAt(TEAM, {
      ...server(() => json(200, talk([]))),
      [`GET /v1/agents/${ID}/team-talk/threads`]: () =>
        json(
          200,
          listTeamThreadsResponseSchema.parse({
            items: [thread("결제 테스트 고치기"), over],
            next_cursor: null,
            counts: { waiting: 0, working: 0, resting: 1, ended: 12 },
          }),
        ),
    });
    const list = within(await side());
    const row = await list.findByRole("link", { name: /결제 테스트 고치기/ });
    expect(row.textContent).toContain(" · 김미나");
    expect(row.querySelectorAll("[data-slot=avatar]").length).toBe(0);
    expect(list.queryByText("지난달 정리") === null).toBe(true);
    const ended = list.getByRole("button", { name: /^끝남/ });
    expect(ended.textContent).toBe("끝남12");
    fireEvent.click(ended);
    await list.findByText("지난달 정리");
    fireEvent.click(ended);
  });
});

const conversationOf = (
  over: Partial<ReadSessionConversationResponse> = {},
  conversation: Item | null = {},
): ReadSessionConversationResponse =>
  readSessionConversationResponseSchema.parse({
    conversation: conversation && {
      id: crypto.randomUUID(),
      kind: "team",
      agent_id: ID,
      topic_id: crypto.randomUUID(),
      team: { id: crypto.randomUUID(), name: "플랫폼팀" },
      channel: null,
      ...conversation,
    },
    continues: null,
    continued_by: null,
    going_on: { refused: null, giver_session_id: null, not_carried: null },
    ...over,
  });

/** One session, and the conversation it is a thread of. */
function work(
  id: string,
  title: string,
  around: ReadSessionConversationResponse,
  over: Item = {},
): Routes {
  return {
    [`GET /v1/sessions/${id}`]: () =>
      json(200, {
        ...workSessionDetail(workSession(title, "idle")),
        id,
        agent: { id: ID, name: INSIDE.name },
        ...over,
      }),
    [`GET /v1/sessions/${id}/turns`]: () =>
      json(200, { items: [], next_cursor: null }),
    [`GET /v1/sessions/${id}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${id}/conversation`]: () => json(200, around),
  };
}

const TEAM = `/dm/${ID}?tab=team`;
const tabs = () => screen.findByRole("navigation", { name: "대화 고르기" });
const chat = () => screen.findByRole("list", { name: "글" });
const side = () => screen.findByRole("region", { name: "스레드" });
const box = (within_: HTMLElement) =>
  within(within_).findByRole<HTMLTextAreaElement>("textbox");

describe("팀 대화와 나만의 탭", () => {
  test("팀 안의 사람에게는 탭 둘이 있고, 탭이 없는 주소는 나만을 연다", async () => {
    const { history } = renderAt(
      `/dm/${ID}`,
      server(() => json(200, talk([]))),
    );
    const nav = await tabs();
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("aria-current")]),
    ).toEqual([
      ["팀 대화", null],
      ["나만", "page"],
    ]);
    expect(
      (await screen.findAllByPlaceholderText("나만 보는 대화에 쓰기")).length,
    ).toBe(1);
    fireEvent.click(within(nav).getByRole("link", { name: "팀 대화" }));
    await screen.findByPlaceholderText("팀 대화에 쓰기");
    expect(history.location.search).toBe("?tab=team");
  });

  test("팀 밖의 사람에게는 탭이 없고, 팀 탭의 주소는 나만을 연다", async () => {
    const { api } = renderAt(
      TEAM,
      server(
        () => json(200, talk([])),
        [],
        agentListItem({ ...INSIDE, summary: undefined }),
      ),
    );
    await screen.findByPlaceholderText(/./);
    expect(
      screen.queryByRole("navigation", { name: "대화 고르기" }),
    ).toBeNull();
    expect(api.calls.filter(({ path }) => path.endsWith("/team-talk"))).toEqual(
      [],
    );
  });

  test("서버가 팀 대화를 닫으면 읽던 글이 사라지고 나만이 열린다", async () => {
    let open = true;
    const { services } = renderAt(
      TEAM,
      server(() =>
        open
          ? json(200, talk([message(MINA, "어제 배포 어땠어요?")]))
          : apiError(404, "NOT_FOUND", "gone"),
      ),
    );
    await screen.findByText("어제 배포 어땠어요?");
    open = false;
    await services.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(screen.queryByText("어제 배포 어땠어요?")).toBeNull(),
    );
    expect(
      screen.queryByRole("navigation", { name: "대화 고르기" }),
    ).toBeNull();
  });

  test("서버에 닿지 못하면 읽던 글을 두고 알린다", async () => {
    let up = true;
    const { services } = renderAt(
      TEAM,
      server(() =>
        up
          ? json(200, talk([message(MINA, "어제 배포 어땠어요?")]))
          : apiError(503, "BACKEND_UNAVAILABLE", "down", true),
      ),
    );
    await screen.findByText("어제 배포 어땠어요?");
    up = false;
    await services.queryClient.invalidateQueries();
    await screen.findByText(/앞서 받은 글입니다/);
    expect(screen.queryAllByText("어제 배포 어땠어요?").length).toBe(1);
  });

  test("휴대폰에서 스레드를 열면 탭이 없고, 뒤로 가면 팀 대화로 간다", async () => {
    await resizeViewport(390);
    try {
      const one = thread("결제 테스트 고치기");
      renderAt(`${TEAM}&session=${one.session.id}`, {
        ...server(() => json(200, talk([])), [one]),
        ...work(one.session.id, one.session.title, conversationOf()),
      });
      await side();
      expect(
        screen.queryByRole("navigation", { name: "대화 고르기" }),
      ).toBeNull();
      await waitFor(() =>
        expect(
          [...document.querySelectorAll("[data-slot=phone-header] a")].map(
            (link) => link.getAttribute("href"),
          ),
        ).toContain(TEAM),
      );
    } finally {
      await resizeViewport(1440);
    }
  });
});

describe("팀 대화의 글", () => {
  test("내 글은 오른쪽에, 남의 글은 이름과 함께 왼쪽에 서고 에이전트의 답이 뒤따른다", async () => {
    renderAt(
      TEAM,
      server(() =>
        json(
          200,
          talk([
            message(MINA, "어제 배포 어땠어요?", {
              turns: [turn({ decision: "reply", answer: "잘 끝났습니다." })],
            }),
            message(ME, "고마워요"),
          ]),
        ),
      ),
    );
    const list = await chat();
    const articles = within(list).getAllByRole("article");
    expect(articles.map((one) => one.getAttribute("data-side"))).toEqual([
      "other",
      "other",
      "self",
    ]);
    expect(
      within(articles[0] as HTMLElement).getAllByText("김미나").length,
    ).toBe(1);
    within(articles[1] as HTMLElement).getByText("잘 끝났습니다.");
  });

  test("사람끼리 한 말에 에이전트가 나서지 않은 것은 아무 줄도 남기지 않는다", async () => {
    renderAt(
      TEAM,
      server(() =>
        json(
          200,
          talk([
            message(MINA, "점심 뭐 먹을까요?", {
              turns: [turn({ decision: "no_reply" })],
            }),
          ]),
        ),
      ),
    );
    const list = await chat();
    await within(list).findByText("점심 뭐 먹을까요?");
    expect(list.querySelectorAll("[data-outcome]").length).toBe(0);
  });

  test("한 스레드의 글이 이어지면 스레드의 이름과 상태는 마지막 글 아래에만 있다", async () => {
    const one = thread("결제 테스트 고치기", { group: "working" });
    one.session.status = "running";
    const topic = crypto.randomUUID();
    renderAt(
      TEAM,
      server(
        () =>
          json(
            200,
            talk([
              message(MINA, "결제 테스트를 고쳐 주세요", {
                threads: [{ topic_id: topic, session_id: one.session.id }],
              }),
              {
                kind: "answer",
                id: crypto.randomUUID(),
                topic_id: topic,
                session_id: one.session.id,
                turn_id: "1",
                sent_at: at(5),
                status: "completed",
                text: "고쳤습니다.",
              },
            ]),
          ),
        [one],
      ),
    );
    const lines = await within(await chat()).findAllByRole("link", {
      name: /결제 테스트 고치기/,
    });
    expect(
      lines.map((line) => [
        line.getAttribute("href"),
        line.querySelectorAll("[data-slot=status-dot]").length,
      ]),
    ).toEqual([[`${TEAM}&session=${one.session.id}`, 1]]);
  });

  test("일이 만든 파일은 답의 글 아래에서 받는다", async () => {
    const one = thread("매출 정리");
    const topic = (one.place as { topic_id: string }).topic_id;
    const answer = {
      kind: "answer",
      id: crypto.randomUUID(),
      topic_id: topic,
      session_id: one.session.id,
      turn_id: "1",
      sent_at: at(5),
      status: "completed",
      text: "표로 정리했습니다.",
      sent_files: [
        {
          id: crypto.randomUUID().replaceAll("-", ""),
          path: "out/매출.xlsx",
          bytes: 2048,
          state: "ready",
        },
      ],
    };
    renderAt(
      TEAM,
      server(() => json(200, talk([answer])), [one]),
    );
    const files = await within(await chat()).findByRole("list", {
      name: "만든 파일",
    });
    expect(within(files).getAllByRole("link").length).toBe(1);
    const words = within(await chat()).getByText("표로 정리했습니다.");
    expect(
      words.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  test.each([
    ["맡긴 사람에게만", ME, 2],
    ["다른 사람에게는 없이", MINA, 0],
  ])("초안의 단추는 %s 보인다", async (_name, author, buttons) => {
    renderAt(
      TEAM,
      server(() =>
        json(
          200,
          talk([
            message(author, "그거 해 주세요", {
              turns: [
                turn({
                  decision: "spawn_task",
                  task_draft: {
                    text: "결제 테스트를 고칩니다.",
                    repository: null,
                    state: "open",
                  },
                }),
              ],
            }),
          ]),
        ),
      ),
    );
    const card = await waitFor(() => {
      const found = document.querySelector("[data-slot=dm-task-draft]");
      if (found === null) throw new Error("no draft");
      return found;
    });
    expect(card.textContent).toContain("결제 테스트를 고칩니다.");
    expect(card.querySelectorAll("button").length).toBe(buttons);
  });

  test("쓴 글은 팀 대화로 가고, 나만에 쓰던 글은 그대로 남는다", async () => {
    const { api } = renderAt(TEAM, {
      ...server(() => json(200, talk([]))),
      [`POST /v1/agents/${ID}/team-talk/messages`]: () =>
        json(200, { id: crypto.randomUUID(), not_started: null }),
    });
    fireEvent.click(within(await tabs()).getByRole("link", { name: "나만" }));
    const mine = await screen.findByPlaceholderText<HTMLTextAreaElement>(
      "나만 보는 대화에 쓰기",
    );
    fireEvent.change(mine, { target: { value: "혼자 볼 말" } });
    fireEvent.click(
      within(await tabs()).getByRole("link", { name: "팀 대화" }),
    );
    const team =
      await screen.findByPlaceholderText<HTMLTextAreaElement>("팀 대화에 쓰기");
    expect(team.value).toBe("");
    fireEvent.change(team, { target: { value: "배포해 주세요" } });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(
        api.calls
          .filter(({ method }) => method === "POST")
          .map(({ path, body }) => [path, (body as { body: string }).body]),
      ).toEqual([[`/v1/agents/${ID}/team-talk/messages`, "배포해 주세요"]]),
    );
    fireEvent.click(within(await tabs()).getByRole("link", { name: "나만" }));
    expect(
      (
        await screen.findByPlaceholderText<HTMLTextAreaElement>(
          "나만 보는 대화에 쓰기",
        )
      ).value,
    ).toBe("혼자 볼 말");
  });
});

describe("세션 번호로 온 스레드의 주소", () => {
  const ONE = crypto.randomUUID();
  const TOPIC = crypto.randomUUID();
  test.each([
    [
      "팀 대화의 것은 팀 탭에서 연다",
      INSIDE,
      conversationOf(),
      `/dm/${ID}?tab=team&session=${ONE}`,
    ],
    [
      "Slack 채널의 것도 팀 탭에서 연다",
      INSIDE,
      conversationOf(
        {},
        {
          kind: "channel",
          team: null,
          channel: { id: "C0000000001", name: "배포" },
        },
      ),
      `/dm/${ID}?tab=team&session=${ONE}`,
    ],
    [
      "나만의 것은 그 스레드로 연다",
      INSIDE,
      conversationOf({}, { kind: "dm", team: null, topic_id: TOPIC }),
      `/dm/${ID}?topic=${TOPIC}`,
    ],
    [
      "팀 대화를 볼 수 없는 사람에게는 세션 화면을 연다",
      agentListItem({ ...INSIDE, summary: undefined }),
      conversationOf(
        {},
        {
          kind: "channel",
          team: null,
          channel: { id: "C0000000001", name: "배포" },
        },
      ),
      `/sessions/${ONE}`,
    ],
  ])("%s", async (_name, agent, around, to) => {
    const { history } = renderAt(`/dm/${ID}?session=${ONE}`, {
      ...server(() => json(200, talk([])), [], agent),
      ...work(ONE, "결제 테스트 고치기", around),
    });
    await waitFor(() => expect(history.location.href).toBe(to));
  });

  test("볼 수 없는 것과 없는 번호는 같은 화면이다", async () => {
    const shown: (string | null)[] = [];
    for (const answer of [
      () => json(200, conversationOf({}, null)),
      () => apiError(404, "NOT_FOUND", "no such session"),
    ]) {
      const { container } = renderAt(`${TEAM}&session=${ONE}`, {
        ...server(() => json(200, talk([]))),
        [`GET /v1/sessions/${ONE}/conversation`]: answer,
      });
      await waitFor(() =>
        expect(
          container.querySelectorAll("[data-status=not-found]").length,
        ).toBe(1),
      );
      shown.push(
        container.querySelector("[data-slot=talk-layout] > section")
          ?.textContent ?? null,
      );
    }
    expect(shown[0]).toBe(shown[1] as string);
  });
});

describe("세션의 주소", () => {
  const ONE = crypto.randomUUID();
  const CHANNEL = {
    kind: "channel",
    team: null,
    channel: { id: "C0000000001", name: "배포" },
  };
  const THREAD_AT = `/dm/${ID}?tab=team&session=${ONE}`;
  const open = () => json(200, talk([]));
  const routes = (
    around: ReadSessionConversationResponse,
    { agent = INSIDE, items = open } = {},
  ): Routes => ({
    ...server(items, [], agent),
    ...work(ONE, "결제 테스트 고치기", around),
  });

  test.each([
    ["팀 대화에서 맡긴 일", conversationOf()],
    ["Slack 채널에서 맡긴 일", conversationOf({}, CHANNEL)],
  ])("%s은 팀 대화의 스레드로 열린다", async (_name, around) => {
    const { history } = renderAt(`/sessions/${ONE}`, routes(around));
    await waitFor(() => expect(history.location.href).toBe(THREAD_AT));
    await side();
  });

  test.each([
    [
      "대화 없이 시작한 세션",
      `/sessions/${ONE}`,
      routes(conversationOf({}, null)),
    ],
    [
      "팀 대화를 볼 수 없는 사람이 보는 채널의 일",
      `/sessions/${ONE}`,
      routes(conversationOf({}, CHANNEL), {
        agent: agentListItem({ ...INSIDE, summary: undefined }),
      }),
    ],
    [
      "팀 대화가 닫힌 에이전트의 일",
      `/sessions/${ONE}`,
      routes(conversationOf(), {
        items: () => apiError(404, "NOT_FOUND", "closed"),
      }),
    ],
    [
      "상세를 가리키는 주소",
      `/sessions/${ONE}?tab=activity`,
      routes(conversationOf()),
    ],
  ])("%s은 세션 화면으로 열린다", async (_name, address, served) => {
    const { history } = renderAt(address, served);
    await screen.findByRole("heading", {
      level: 1,
      name: /결제 테스트 고치기/,
    });
    expect(history.location.href).toBe(address);
  });

  describe.each([1440, 390])("너비 %i의 목록에서 누른 줄", (width) => {
    test.each([
      ["/my-sessions", "이름", conversationOf(), THREAD_AT],
      ["/my-sessions", "빈 곳", conversationOf(), THREAD_AT],
      ["/my-sessions", "이름", conversationOf({}, null), `/sessions/${ONE}`],
      ["/sessions", "이름", conversationOf(), THREAD_AT],
      ["/sessions", "빈 곳", conversationOf(), THREAD_AT],
      ["/sessions", "이름", conversationOf({}, null), `/sessions/${ONE}`],
    ])("%s의 %s은 그 일을 바로 연다", async (list, part, around, to) => {
      await resizeViewport(width);
      try {
        const { history } = renderAt(list, {
          ...routes(around),
          "GET /v1/sessions": () =>
            json(200, {
              items: [
                { ...workSession("결제 테스트 고치기", "idle"), id: ONE },
              ],
              next_cursor: null,
            }),
        });
        const link = await waitFor(() => {
          const found = document.querySelector<HTMLElement>(
            `table a[href="/sessions/${ONE}"]`,
          );
          if (found === null) throw new Error("no row yet");
          return found;
        });
        await (await setupUser()).click(
          part === "이름"
            ? link
            : (link.closest("tr")?.lastElementChild as HTMLElement),
        );
        await waitFor(() => expect(history.location.href).toBe(to));
        if (to === THREAD_AT) await side();
        else
          await screen.findByRole("heading", {
            level: 1,
            name: /결제 테스트 고치기/,
          });
        // One press was enough, and nothing opened over the list before it.
        expect(history.length).toBe(2);
        expect(document.querySelectorAll("[role=dialog]").length).toBe(0);
      } finally {
        await resizeViewport(1440);
      }
    });
  });

  test("에이전트를 읽지 못해도 한 번 그린 세션은 그대로 있다", async () => {
    // What tells that an owner stopped it reads the agent again.
    const { api } = renderAt(`/sessions/${ONE}`, {
      ...routes(conversationOf({}, null)),
      ...work(ONE, "결제 테스트 고치기", conversationOf({}, null), {
        admission_state: "closed",
        termination: { at: "2026-12-16T05:00:00.000Z", reason: "잘못 시킨 일" },
      }),
      "GET /v1/agents": () => apiError(403, "FORBIDDEN", "closed"),
    });
    const notice = await screen.findByText(/잘못 시킨 일/);
    const reads = () =>
      api.calls.filter(({ path }) => path === "/v1/agents").length;
    await act(() => Bun.sleep(300));
    const settled = reads();
    await act(() => Bun.sleep(300));
    expect(notice.isConnected).toBe(true);
    expect(reads()).toBe(settled);
  });

  const back = () =>
    waitFor(() => {
      const link = document.querySelector(
        "[data-slot=phone-header] a[aria-label=뒤로]",
      );
      if (link === null) throw new Error("no way back");
      return link.getAttribute("href");
    });

  test("휴대폰에서 목록으로 들어온 스레드는 그 목록으로, 링크로 바로 연 스레드는 그 대화로 돌아간다", async () => {
    await resizeViewport(390);
    try {
      const { history } = renderAt(
        "/my-sessions?status=running",
        routes(conversationOf()),
      );
      await screen.findByRole("heading", { level: 1, name: "내 세션" });
      await act(async () => history.push(`/sessions/${ONE}`));
      await waitFor(() => expect(history.location.href).toBe(THREAD_AT));
      await waitFor(async () =>
        expect(await back()).toStartWith("/my-sessions"),
      );
      cleanup();

      const linked = renderAt(`/sessions/${ONE}`, routes(conversationOf()));
      await waitFor(() => expect(linked.history.location.href).toBe(THREAD_AT));
      await waitFor(async () => expect(await back()).toBe(TEAM));
    } finally {
      await resizeViewport(1440);
    }
  });
});

describe("끝난 스레드의 글 칸", () => {
  const OLD = crypto.randomUUID();
  const NEXT = crypto.randomUUID();
  const ended = (over: Item = {}) => ({
    status: "stopped",
    admission_state: "closed",
    ...over,
  });
  const task = (closed_by: string, closed_reason: string) => ({
    task: {
      closing: { event_rules: true, idle_days: 14, quiet_after_limit_days: 7 },
      limits: null,
      turns: 2,
      worked_ms: 1_000,
      limits_reached: false,
      last_activity_at: at(9),
      estimated_close_at: null,
      estimated_close_rule: null,
      closed_reason,
      closed_by,
    },
  });
  const taken = (
    over: Partial<ContinueSessionResponse> = {},
  ): ContinueSessionResponse =>
    continueSessionResponseSchema.parse({
      session_id: NEXT,
      turn_id: "1",
      receipt_id: RECEIPT_ID,
      created: true,
      not_carried: null,
      ...over,
    });

  const open = (
    around: ReadSessionConversationResponse,
    answer: () => Response = () => json(202, taken()),
    over: Item = {},
    routes: Routes = {},
    agent: AgentListItem = INSIDE,
  ) =>
    renderAt(`${TEAM}&session=${OLD}`, {
      ...server(() => json(200, talk([])), [], agent),
      ...work(OLD, "결제 테스트 고치기", around, ended(over)),
      ...work(
        NEXT,
        "환불 테스트",
        conversationOf({
          continues: { session_id: OLD, not_carried: null } as never,
        }),
      ),
      [`POST /v1/sessions/${OLD}/continue`]: answer,
      ...routes,
    });

  test.each([
    ["사람이 종료했을 때", task("requester", "completed")],
    ["오너가 멈췄을 때", { termination: { at: at(9), reason: "점검" } }],
    ["PR이 병합됐을 때", task("pull_request_event", "completed")],
    ["PR이 닫혔을 때", task("pull_request_event", "cancelled")],
  ])("%s 쓰고 보내면 새 스레드가 열린다", async (_name, over) => {
    const { api, history } = open(conversationOf(), undefined, over);
    const foot = await side();
    await within(foot).findByText(dmTalkKo["dm.talk.ended.opens"]);
    const field = await box(foot);
    expect(field.placeholder).toBe("새 스레드에서 이어 쓰기");
    fireEvent.change(field, { target: { value: "환불도 봐 주세요" } });
    fireEvent.click(within(foot).getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(history.location.href).toBe(`${TEAM}&session=${NEXT}`),
    );
    const sent = api.calls.filter(({ method }) => method === "POST");
    expect(sent.map(({ path, body }) => [path, body])).toEqual([
      [`/v1/sessions/${OLD}/continue`, { message: "환불도 봐 주세요" }],
    ]);
    // The new one leads back to the one it goes on from.
    const line = await within(await side()).findByText("이전 스레드");
    expect(line.parentElement?.querySelector("a")?.getAttribute("href")).toBe(
      `${TEAM}&session=${OLD}`,
    );
  });

  test("다음 스레드가 이미 있으면 그리로 이어진다고 말하고 링크를 보인다", async () => {
    open(conversationOf({ continued_by: NEXT as never }));
    const foot = await side();
    await within(foot).findByText(dmTalkKo["dm.talk.ended.goesOn"]);
    expect((await box(foot)).placeholder).toBe("다음 스레드에서 이어 쓰기");
    const line = await within(foot).findByText("다음 스레드");
    expect(line.parentElement?.querySelector("a")?.getAttribute("href")).toBe(
      `${TEAM}&session=${NEXT}`,
    );
  });

  test("앞의 말이 넘어가지 않을 때는 보내기 전에 그렇다고 말한다", async () => {
    open(
      conversationOf({
        going_on: {
          refused: null,
          giver_session_id: null,
          not_carried: "audience",
        },
      }),
    );
    await within(await side()).findByText(
      new RegExp(dmTalkKo["dm.talk.ended.staysBehind"]),
    );
  });

  test("답을 받지 못해 같은 글을 다시 보내면 같은 번호로 보낸다", async () => {
    let tries = 0;
    const { api, history } = open(conversationOf(), () => {
      tries += 1;
      return tries === 1
        ? apiError(503, "BACKEND_UNAVAILABLE", "down", true)
        : json(202, taken());
    });
    const foot = await side();
    fireEvent.change(await box(foot), { target: { value: "이어서요" } });
    const send = () =>
      fireEvent.click(within(foot).getByRole("button", { name: "보내기" }));
    send();
    await within(foot).findByRole("alert");
    expect((await box(foot)).value).toBe("이어서요");
    send();
    await waitFor(() => expect(history.location.href).toContain(NEXT));
    const keys = api.calls
      .filter(({ method }) => method === "POST")
      .map(({ headers }) => headers.get("idempotency-key"));
    expect(keys.length).toBe(2);
    expect(new Set(keys).size).toBe(1);
  });

  test.each([
    ["source_deleted", "FORBIDDEN", 403],
    ["agent_deleted", "FORBIDDEN", 403],
    ["talk_closed", "FORBIDDEN", 403],
    ["channel_stopped", "FORBIDDEN", 403],
  ] as const)(
    "서버가 %s로 거절하면 까닭이 보이고 쓴 글이 남는다",
    async (reason_code, code, status) => {
      const { history } = open(conversationOf(), () =>
        apiError(status, code, "no", false, { reason_code }),
      );
      const before = history.location.href;
      const foot = await side();
      fireEvent.change(await box(foot), { target: { value: "이어서요" } });
      fireEvent.click(within(foot).getByRole("button", { name: "보내기" }));
      const why = await within(foot).findByRole("alert");
      expect(why.textContent?.length ?? 0).toBeGreaterThan(5);
      expect((await box(foot)).value).toBe("이어서요");
      expect(history.location.href).toBe(before);
    },
  );

  test.each([
    ["no_conversation", dmTalkKo["dm.talk.ended.noConversation"]],
    ["preview", dmTalkKo["dm.talk.ended.preview"]],
    ["slack_thread", dmTalkKo["dm.talk.ended.slack"]],
  ] as const)("%s이면 글 칸 대신 까닭이 있다", async (refused, words) => {
    open(
      conversationOf({
        going_on: { refused, giver_session_id: null, not_carried: null },
      }),
    );
    const foot = await side();
    await within(foot).findByText(words);
    expect(within(foot).queryAllByRole("textbox").length).toBe(0);
  });

  test("긴급 정지된 에이전트의 끝난 스레드에는 쓸 수 없고 까닭이 보인다", async () => {
    open(
      conversationOf(),
      undefined,
      {},
      {},
      agentListItem({
        ...INSIDE,
        emergency_stop: { stopped_at: at(3), stopped_by: null, reason: "점검" },
      }),
    );
    const foot = await side();
    expect((await box(foot)).disabled).toBe(true);
    within(foot).getByText(dmKo["dm.composer.stopped"]);
  });
});

test("새 문구는 세 언어에 모두 있고 서로 다르다", () => {
  for (const key of Object.keys(dmTalkKo).filter((one) =>
    /^dm\.talk\.(team|sides|composer|ended)/.test(one),
  ) as (keyof typeof dmTalkKo)[]) {
    const words = [dmTalkKo[key], dmTalkEn[key], dmTalkJa[key]];
    expect(new Set(words).size).toBe(3);
  }
});
