import { afterEach, describe, expect, test } from "bun:test";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  type DmTalkItem,
  type DmThread,
  dmThreadSchema,
  listDmThreadsResponseSchema,
  postDmMessageResponseSchema,
  type ReadDmTalkResponse,
  readDmTalkResponseSchema,
  readDmTopicResponseSchema,
} from "@werft-ai/contracts";
import { READ_ONCE_MORE_MS } from "@werft-ai/core";
import { setViewport } from "@werft-ai/ui/test-support/dom";
import { dmTalkKo } from "../i18n/dm-talk.ts";
import { agentListItem } from "../test-support/fake-agents.ts";
import { apiError, json, memberMe } from "../test-support/fake-api.ts";
import {
  workAgent,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, fireEvent } = await appHarness();
const { CONSOLE_COVER_MS } = await import("@werft-ai/react");
const { DM_FAILED_REFETCH_MS, DM_REFETCH_MS } = await import("./dm-state.ts");

const AGENT = agentListItem({ name: "배포 지기", dm_enabled: true });
const TALK = crypto.randomUUID();
const at = (minute: number) =>
  `2026-12-28T05:${String(minute).padStart(2, "0")}:00.000Z`;

function thread(
  title: string,
  over: {
    group?: DmThread["group"];
    status?: "running" | "idle";
    state?: string;
    from?: string[];
  } = {},
): DmThread {
  return dmThreadSchema.parse({
    id: crypto.randomUUID(),
    started_at: at(0),
    last_activity_at: at(9),
    first_message: { source: "web", preview: title, body_state: null },
    open: false,
    slack_thread: null,
    group: over.group ?? "resting",
    session: {
      id: crypto.randomUUID(),
      title,
      status: over.status ?? "idle",
      admission_state: "active",
      pause_reason: null,
      awaiting: [],
      last_turn_cut_off: false,
      closed_unfinished: false,
      ...(over.state && { state: over.state }),
    },
    from_talk: (over.from ?? []).map((message_id, index) => ({
      turn_id: String(index + 1),
      message_id,
      moved: false,
      undo_turn_id: null,
    })),
  });
}

type Said = Extract<DmTalkItem, { kind: "message" }>;

function said(
  body: string,
  minute: number,
  to: DmThread | null,
  over: { answer?: string; slack_late?: true } = {},
): Said {
  const talk = readDmTalkResponseSchema.parse({
    ...EMPTY,
    items: [
      {
        kind: "message",
        id: crypto.randomUUID(),
        topic_id: TALK,
        source: "web",
        sent_at: at(minute),
        body,
        body_state: null,
        slack: null,
        mirror: "not_target",
        not_started: null,
        threads: to === null ? [] : [{ topic_id: to.id, placed_by: "agent" }],
        turns: [
          {
            id: crypto.randomUUID(),
            attempt: 1,
            state: "ended",
            waiting: null,
            started_at: at(minute),
            ended_at: at(minute),
            decision: to === null ? "reply" : "spawn_task",
            end_reason: "decided",
            answer: null,
            ...over,
          },
        ],
      },
    ],
  });
  return talk.items[0] as Said;
}

type Answered = Extract<DmTalkItem, { kind: "answer" }>;

const answered = (
  from: DmThread,
  minute: number,
  text: string | null,
  sent_files?: Answered["sent_files"],
  over: Partial<
    Pick<Answered, "status" | "denied" | "slack_late" | "files_withheld">
  > = {},
): DmTalkItem =>
  readDmTalkResponseSchema.parse({
    ...EMPTY,
    items: [
      {
        kind: "answer",
        id: crypto.randomUUID(),
        topic_id: from.id,
        session_id: from.session?.id,
        turn_id: "1",
        sent_at: at(minute),
        status: "completed",
        text,
        ...(sent_files && { sent_files }),
        ...over,
      },
    ],
  }).items[0] as DmTalkItem;

const EMPTY = {
  items: [],
  next_cursor: null,
  topic_id: TALK,
  in_slack: null,
  hidden_topics: [],
  open: false,
  dm_enabled: true,
  rollout_on: true,
};

function talkServer(
  items: DmTalkItem[],
  threads: DmThread[],
  over: Partial<ReadDmTalkResponse> = {},
): Routes {
  const page = (of: DmThread[]) =>
    json(
      200,
      listDmThreadsResponseSchema.parse({ items: of, next_cursor: null }),
    );
  return {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () => json(200, { items: [AGENT], next_cursor: null }),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    [`GET /v1/agents/${AGENT.id}/dm/talk`]: () =>
      json(200, readDmTalkResponseSchema.parse({ ...EMPTY, items, ...over })),
    [`GET /v1/agents/${AGENT.id}/dm/threads`]: () => page(threads),
  };
}

const feed = () => screen.findByRole("list", { name: "글" });
const lines = (of: HTMLElement, name: string) =>
  within(of).getAllByRole("link", { name: `스레드 열기: ${name}` });

describe("나와 에이전트의 대화", () => {
  test("이어진 한 스레드의 말에는 줄이 마지막 아래에만 있고, 사이에 다른 말이 끼면 앞에도 상태 없이 있다", async () => {
    const work = thread("결제 테스트 고치기", {
      group: "working",
      status: "running",
    });
    renderAt(
      `/dm/${AGENT.id}`,
      talkServer(
        [
          said("결제 테스트를 고쳐 주세요", 1, work),
          said("안녕하세요", 2, null, { answer: "네, 안녕하세요." }),
          answered(work, 5, "세 개가 시간대 때문에 실패합니다."),
          answered(work, 6, "하나를 고쳤습니다."),
        ],
        [work],
      ),
    );
    const list = await feed();
    await waitFor(() =>
      expect(lines(list, "결제 테스트 고치기")).toHaveLength(2),
    );
    const [mine, theirs] = lines(list, "결제 테스트 고치기");
    expect(mine?.getAttribute("href")).toBe(`/dm/${AGENT.id}?topic=${work.id}`);
    expect(mine?.textContent).not.toContain("진행 중");
    expect(theirs?.textContent).toContain("진행 중");
    // "네, 할게요" stays in the thread.
    expect(list.textContent).not.toContain("작업으로 넘겼습니다");
  });

  test.each(["failed", "interrupted", "cancelled", "outcome_unknown"] as const)(
    "끝나지 않은 답(%s)은 말이 없든, 글이나 파일이 있든, 뒤에 새 줄이 있든 그 줄에 그렇다고 적는다",
    async (status) => {
      const work = thread("매출 정리");
      const file = {
        id: crypto.randomUUID().replaceAll("-", ""),
        path: "매출.xlsx",
        bytes: 2048,
        state: "ready" as const,
      };
      const unfinished = [
        answered(work, 3, null, undefined, { status }),
        answered(work, 4, null, [file], { status }),
        answered(work, 5, "여기까지 했습니다.", undefined, { status }),
      ];
      const done = answered(work, 6, "다 했습니다.");
      renderAt(
        `/dm/${AGENT.id}`,
        talkServer(
          [said("매출을 정리해 주세요", 1, work), ...unfinished, done],
          [work],
        ),
      );
      await feed();
      await screen.findByText("다 했습니다.");
      const lineOf = ({ id }: DmTalkItem) =>
        document.getElementById(`talk-${id}`)?.textContent;
      const words = dmTalkKo[`dm.talk.ended.${status}`];
      for (const answer of unfinished) expect(lineOf(answer)).toContain(words);
      expect(lineOf(done)).not.toContain(words);
    },
  );

  test("도구 사용을 거절해 멈춘 일은 거절로 멈췄다고 적는다", async () => {
    const work = thread("매출 정리");
    const over = { status: "interrupted", denied: true } as const;
    renderAt(
      `/dm/${AGENT.id}`,
      talkServer([answered(work, 3, null, undefined, over)], [work]),
    );
    const list = await feed();
    await within(list).findByText(dmTalkKo["dm.talk.ended.denied"]);
    expect(list.textContent).not.toContain(
      dmTalkKo["dm.talk.ended.interrupted"],
    );
  });

  test("하루가 지나 Slack에 올리지 않은 답은 그대로 있고, 그 답에만 그렇다고 적는다", async () => {
    const work = thread("매출 정리");
    renderAt(
      `/dm/${AGENT.id}`,
      talkServer(
        [
          said("안녕하세요", 1, null, { answer: "네.", slack_late: true }),
          said("또 왔어요", 2, null, { answer: "반갑습니다." }),
          answered(work, 3, "다 했습니다.", undefined, { slack_late: true }),
        ],
        [work],
      ),
    );
    const list = await feed();
    await within(list).findByText("다 했습니다.");
    const late = dmTalkKo["dm.talk.slackLate"];
    expect(
      ["네.", "반갑습니다.", "다 했습니다."].map((text) =>
        within(list)
          .getByText(text)
          .closest("article")
          ?.textContent?.includes(late),
      ),
    ).toEqual([true, false, true]);
  });

  test("루틴 카드는 그것을 낸 답 바로 아래에만 있다", async () => {
    const asked = said("아침 요약을 멈춰 줘", 1, null, { answer: "카드요." });
    const words = {
      name: "아침 요약",
      instructions: "밤사이 올라온 글을 적어 줘.",
      schedule: { kind: "daily", time: "09:00" },
      time_zone: "Asia/Seoul",
    };
    const { api } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer(
        [asked, said("또 왔어요", 2, null, { answer: "반갑습니다." })],
        [],
      ),
      "GET /v1/routine-cards": () =>
        json(200, {
          items: [
            {
              id: crypto.randomUUID(),
              agent_id: AGENT.id,
              act: "stop",
              routine_id: crypto.randomUUID(),
              version: 1,
              state: "open",
              before: words,
              after: words,
              channel_id: null,
              channel_name: null,
              in_thread: false,
              turn_id: asked.turns[0]?.id,
              decided_by_user_id: null,
              decided_at: null,
            },
          ],
        }),
    });
    const list = await feed();
    await within(list).findByRole("button", { name: "멈추기" });
    const text = list.textContent ?? "";
    expect(
      ["카드요.", "루틴 멈추기", "또 왔어요"].map((part) => text.indexOf(part)),
    ).toEqual(
      ["카드요.", "루틴 멈추기", "또 왔어요"]
        .map((part) => text.indexOf(part))
        .sort((a, b) => a - b),
    );
    expect(text.split("루틴 멈추기")).toHaveLength(2);
    // One read for the talk, however many answers stand in it.
    expect(
      api.calls.filter(({ path }) => path.startsWith("/v1/routine-cards")),
    ).toHaveLength(1);
  });

  test("답의 파일을 가렸으면 말이 없는 답에도 그 까닭을 적는다", async () => {
    const work = thread("매출 정리");
    const withheld = answered(work, 3, null, undefined, {
      files_withheld: "session_request",
    });
    const plain = answered(work, 4, "다 했습니다.");
    renderAt(
      `/dm/${AGENT.id}`,
      talkServer(
        [said("매출을 정리해 주세요", 1, work), withheld, plain],
        [work],
      ),
    );
    await feed();
    await screen.findByText("다 했습니다.");
    const told = ({ id }: DmTalkItem) =>
      document
        .getElementById(`talk-${id}`)
        ?.textContent?.includes("Slack에서 삭제되어");
    expect([told(withheld), told(plain)]).toEqual([true, false]);
  });

  test("일이 만든 파일은 스레드를 열지 않아도 답 아래에서 받고, 준비하는 동안은 다시 읽는다", async () => {
    const work = thread("매출 정리");
    const file = (path: string, state: "ready" | "preparing") => ({
      id: crypto.randomUUID().replaceAll("-", ""),
      path,
      bytes: state === "ready" ? 2048 : null,
      state,
    });
    let state: "ready" | "preparing" = "preparing";
    const { services } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer([], [work]),
      [`GET /v1/agents/${AGENT.id}/dm/talk`]: () =>
        json(200, {
          ...EMPTY,
          items: [
            said("매출을 정리해 주세요", 1, work),
            answered(work, 4, "표로 정리했습니다.", [
              file("out/매출.xlsx", "ready"),
            ]),
            answered(work, 5, null, [file("그림.png", state)]),
          ],
        }),
    });
    const list = await feed();
    const made = () =>
      within(list)
        .getAllByRole("list", { name: "만든 파일" })
        .map((files) => ({
          text: files.textContent,
          downloads: within(files).queryAllByRole("link").length,
        }));
    await waitFor(() =>
      expect(made()).toEqual([
        { text: expect.stringContaining("매출.xlsx"), downloads: 1 },
        { text: expect.stringContaining("준비하는 중"), downloads: 0 },
      ]),
    );
    const paced = () => {
      const query = services.queryClient
        .getQueryCache()
        .findAll()
        .find(({ queryKey }) => queryKey.includes("dm-messages"));
      const interval = query?.observers[0]?.options.refetchInterval;
      if (typeof interval !== "function" || query === undefined)
        throw new Error("the talk has no pace");
      return interval(query as never);
    };
    expect(paced()).toBe(DM_REFETCH_MS);
    state = "ready";
    await services.queryClient.refetchQueries();
    await waitFor(() => expect(made()[1]?.downloads).toBe(1));
    expect(paced()).toBe(CONSOLE_COVER_MS);
  });

  test("새 글은 언제나 대화로 가고, 대화에 남지 않은 스레드의 말로 이어지지 않는다", async () => {
    const work = thread("결제 테스트 고치기");
    const { api } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer([said("고쳐 주세요", 2, work)], [work]),
      [`POST /v1/agents/${AGENT.id}/dm/messages`]: () =>
        json(
          201,
          postDmMessageResponseSchema.parse({
            id: crypto.randomUUID(),
            topic_id: TALK,
            seq: 2,
            mirror: "not_target",
            not_started: null,
          }),
        ),
    });
    await feed();
    const field = screen.getByRole("textbox", {
      name: "에이전트에게 보낼 메시지",
    });
    fireEvent.change(field, { target: { value: "그건 어떻게 됐어요?" } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(""));
    const sent = api.calls.find((call) => call.method === "POST");
    expect(sent?.body).toMatchObject({ topic_id: null });
    // The talk is read again: what was sent shows without another answer.
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.path.endsWith("/dm/talk")).length,
      ).toBeGreaterThan(1),
    );
  });

  test("내 말을 다른 스레드로 옮기고, 이미 옮겨졌으면 그 까닭을 말한다", async () => {
    const wrong = thread("환불 화면 문구");
    const right = thread("릴리스 노트");
    const message = said("0.8 노트에 환불도 넣어 주세요", 3, wrong);
    let refused = false;
    const { api } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer([message], [wrong, right]),
      [`POST /v1/agents/${AGENT.id}/dm/messages/${message.id}/move`]: () => {
        if (refused)
          return apiError(409, "REVISION_CONFLICT", "moved", false, {
            reason_code: "message_moved",
          });
        refused = true;
        return json(200, { topic_id: right.id });
      },
    });
    const moveTo = async (name: string) => {
      const menu = await within(await feed()).findByRole("button", {
        name: "다른 스레드로 옮기기",
      });
      fireEvent.click(menu);
      fireEvent.click(
        await screen.findByRole("menuitemradio", { name: new RegExp(name) }),
      );
    };
    await moveTo("릴리스 노트");
    const moves = () => api.calls.filter((call) => call.method === "POST");
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(moves()[0]?.body).toEqual({
      from_topic_id: wrong.id,
      to: { kind: "thread", topic_id: right.id },
    });
    await moveTo("릴리스 노트");
    // Beside the button, which is still there.
    const why = await screen.findByText(dmTalkKo["dm.talk.move.moved"]);
    expect(why.closest("[data-refusal-note]")).not.toBeNull();
  });

  test("말을 옮기면 초점이 그 말에 남고, 되돌려 달라고 전하지 못했으면 그렇다고 알린다", async () => {
    const work = thread("환불 화면 문구");
    const message = said("0.8 노트에 환불도 넣어 주세요", 3, work);
    let moved = false;
    renderAt(`/dm/${AGENT.id}`, {
      ...talkServer([], [work]),
      [`GET /v1/agents/${AGENT.id}/dm/talk`]: () =>
        json(200, {
          ...EMPTY,
          items: [moved ? { ...message, threads: [] } : message],
        }),
      [`POST /v1/agents/${AGENT.id}/dm/messages/${message.id}/move`]: () => {
        moved = true;
        return json(200, { topic_id: null, undo_not_asked: true });
      },
    });
    const menu = await within(await feed()).findByRole("button", {
      name: "다른 스레드로 옮기기",
    });
    menu.focus();
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: /빼기/ }));
    await screen.findByText(dmTalkKo["dm.talk.move.undoNotAsked"]);
    await waitFor(() =>
      expect(document.activeElement?.id).toBe(`talk-${message.id}`),
    );
  });

  test("스레드를 열면 초점이 그 머리로 가고, 닫으면 다시 여는 줄로 간다", async () => {
    const work = thread("결제 테스트 고치기");
    renderAt(
      `/dm/${AGENT.id}`,
      talkServer([said("고쳐 주세요", 2, work)], [work]),
    );
    await feed();
    const row = await waitFor(() => {
      const found = screen
        .getAllByRole("link", { name: /결제 테스트 고치기/ })
        .find((link) => link.getAttribute("href")?.includes("threads=true"));
      if (found === undefined) throw new Error("not listed yet");
      return found;
    });
    row.focus();
    fireEvent.click(row);
    await waitFor(() =>
      expect([
        document.activeElement?.tagName,
        document.activeElement?.textContent,
      ]).toEqual(["H2", "결제 테스트 고치기"]),
    );
    const back = screen.getByRole("link", { name: "스레드 목록으로" });
    back.focus();
    fireEvent.click(back);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("href")).toContain(
        `topic=${work.id}`,
      ),
    );
  });

  test("Slack에 있는 대화만 Slack으로 가는 길을 둔다", async () => {
    const url = "https://slack.com/archives/D0MINE";
    const view = renderAt(
      `/dm/${AGENT.id}`,
      talkServer([said("안녕", 1, null)], [], { in_slack: { url } }),
    );
    const link = await screen.findByRole("link", { name: /Slack에서 보기/ });
    expect(link.getAttribute("href")).toBe(url);
    view.container.remove();
    document.body.innerHTML = "";

    renderAt(`/dm/${AGENT.id}`, talkServer([said("안녕", 1, null)], []));
    await feed();
    expect(
      screen.queryByRole("link", { name: /Slack에서 보기/ }) === null,
    ).toBe(true);
  });

  test("없는 스레드를 열면 찾을 수 없다고 하고, 목록으로 돌아갈 수 있으며, 대화는 그대로 있다", async () => {
    renderAt(`/dm/${AGENT.id}?topic=${crypto.randomUUID()}`, {
      ...talkServer([said("안녕", 1, null)], []),
    });
    await screen.findByText(dmTalkKo["dm.talk.notFound.title"]);
    expect((await feed()).textContent).toContain("안녕");
    const back = screen.getByRole("link", { name: "스레드 목록으로" });
    expect(back.getAttribute("href")).toBe(`/dm/${AGENT.id}`);
  });

  test("목록에서 연 스레드는 목록으로, 대화의 줄에서 연 스레드는 대화로 돌아간다", async () => {
    const work = thread("결제 테스트 고치기");
    renderAt(
      `/dm/${AGENT.id}`,
      talkServer([said("고쳐 주세요", 2, work)], [work]),
    );
    const line = await within(await feed()).findByRole("link", {
      name: "스레드 열기: 결제 테스트 고치기",
    });
    expect(line.getAttribute("href")).toBe(`/dm/${AGENT.id}?topic=${work.id}`);
    const row = screen
      .getAllByRole("link", { name: /결제 테스트 고치기/ })
      .find((link) => link.getAttribute("href")?.includes("threads=true"));
    fireEvent.click(row as HTMLElement);
    const back = await screen.findByRole("link", { name: "스레드 목록으로" });
    expect(back.getAttribute("href")).toBe(`/dm/${AGENT.id}?threads=true`);
  });
});

describe("이름 옆의 상태", () => {
  const busy = { waiting: 1, running: 1 };
  const waiting = thread("묻기", { group: "waiting" });
  const running = thread("돌기", { group: "working", state: "running" });
  const background = thread("지켜보기", {
    group: "working",
    state: "background",
  });
  const resting = thread("쉬기");
  test.each([
    [
      "다른 곳에서 바빠도 스레드가 모두 쉬면 쉬는 중",
      "idle",
      busy,
      [[resting]],
    ],
    ["스레드가 없어도 쉬는 중", "idle", busy, [[]]],
    ["답을 기다리는 스레드가 먼저", "wait", {}, [[waiting, running, resting]]],
    ["도는 스레드", "run", {}, [[background, running], [resting]]],
    ["배경 작업뿐이면 배경 작업", "background", {}, [[background], [resting]]],
    [
      "배경 작업 뒤에 아직 읽지 않은 도는 스레드",
      "run",
      {},
      [[background], [running, resting]],
    ],
    [
      "긴급 정지가 먼저",
      "stop",
      { stopped: true },
      [[waiting, running, resting]],
    ],
    ["예산이 없는 것이 먼저", "budget", {}, [[waiting, running, resting]]],
  ] as const)("%s", async (_, state, agent, pages) => {
    const { summary, emergency_stop } = workAgent(AGENT.name, agent);
    renderAt(`/dm/${AGENT.id}`, {
      ...talkServer([], []),
      "GET /v1/agents": () =>
        json(200, {
          items: [
            {
              ...AGENT,
              summary,
              emergency_stop,
              ...(state === "budget" && {
                awaiting_budget: { owners: ["민지"], more_owners: 0 },
              }),
            },
          ],
          next_cursor: null,
        }),
      [`GET /v1/agents/${AGENT.id}/dm/threads`]: (request: Request) => {
        const at = Number(new URL(request.url).searchParams.get("cursor") ?? 0);
        return json(200, {
          items: pages[at],
          next_cursor: at + 1 < pages.length ? String(at + 1) : null,
        });
      },
    });
    await waitFor(() =>
      expect(
        document
          .querySelector("[data-slot=status-text][data-state]")
          ?.getAttribute("data-state"),
      ).toBe(state),
    );
  });
});

describe("화면을 연 채로", () => {
  const WAIT = { timeout: DM_REFETCH_MS * 2 };
  const talkPath = `/v1/agents/${AGENT.id}/dm/talk`;

  /** A thread at work, its message's turn over and its answer not yet in. */
  function atWork() {
    const work = thread("매출 정리", { group: "working", status: "running" });
    const items: DmTalkItem[] = [said("매출을 정리해 주세요", 1, work)];
    const threads = [work];
    return {
      work,
      items,
      threads,
      rest: () => {
        threads[0] = { ...work, group: "resting" };
      },
    };
  }
  const times = async (words: string) =>
    ((await feed()).textContent ?? "").split(words).length - 1;
  /** Pages as the server cuts them: the newest `limit`, before a cursor. */
  const pagesOf = (all: () => DmTalkItem[]) => (request: Request) => {
    const query = new URL(request.url).searchParams;
    const before = query.get("cursor");
    const upto = all().filter(
      ({ sent_at }) => before === null || sent_at < before,
    );
    const items = upto.slice(-Number(query.get("limit") ?? 50));
    return json(200, {
      ...EMPTY,
      items,
      next_cursor: items.length < upto.length ? items[0]?.sent_at : null,
    });
  };
  const paces = (
    services: ReturnType<typeof renderAt>["services"],
    reads = ["dm-messages", "dm-topics"],
  ) =>
    reads.map((read) => {
      const query = services.queryClient
        .getQueryCache()
        .findAll()
        .find(
          ({ queryKey }) =>
            queryKey.includes(read) && !queryKey.includes("routine-cards"),
        );
      const interval = query?.observers[0]?.options.refetchInterval;
      if (typeof interval !== "function") throw new Error(`no pace: ${read}`);
      return interval(query as never);
    });

  test.each([
    ["completed", "다 했습니다."],
    ["failed", dmTalkKo["dm.talk.ended.failed"]],
    ["interrupted", dmTalkKo["dm.talk.ended.interrupted"]],
  ] as const)(
    "일이 끝나면(%s) 그 답이 한 번 나오고, 더는 읽지 않는다",
    async (status, words) => {
      const { work, items, threads, rest } = atWork();
      const { api, services } = renderAt(
        `/dm/${AGENT.id}`,
        talkServer(items, threads),
      );
      await feed();
      items.push(
        answered(work, 4, status === "completed" ? words : null, undefined, {
          status,
        }),
      );
      rest();
      await waitFor(async () => expect(await times(words)).toBe(1), WAIT);
      await waitFor(() =>
        expect(paces(services)).toEqual([CONSOLE_COVER_MS, false]),
      );
      const asked = () =>
        api.calls.filter(({ path }) => path.includes("/dm/")).length;
      const before = asked();
      await Bun.sleep(DM_REFETCH_MS + 500);
      expect(asked()).toBe(before);
    },
    15_000,
  );

  test("답이 일보다 먼저 저장되어도 나온다", async () => {
    const { work, items, threads, rest } = atWork();
    renderAt(`/dm/${AGENT.id}`, talkServer(items, threads));
    await feed();
    items.push(answered(work, 4, "다 했습니다."));
    // The work is over only after the list was read again with it going on.
    await Bun.sleep(DM_REFETCH_MS + 500);
    rest();
    await waitFor(
      async () => expect(await times("다 했습니다.")).toBe(1),
      WAIT,
    );
  }, 15_000);

  test("일이 끝난 것보다 먼저 읽기 시작한 대화가 늦게 와도 답이 나온다", async () => {
    const { work, items, threads, rest } = atWork();
    rest();
    const late = Promise.withResolvers<void>();
    let reads = 0;
    const { api } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer(items, threads),
      [`GET ${talkPath}`]: async () => {
        const seen = { ...EMPTY, items: [...items] };
        reads += 1;
        if (reads === 1) await late.promise;
        return json(200, seen);
      },
    });
    await waitFor(() =>
      expect(api.calls.some(({ path }) => path.endsWith("/dm/threads"))).toBe(
        true,
      ),
    );
    await Bun.sleep(50);
    items.push(answered(work, 4, "다 했습니다."));
    late.resolve();
    await waitFor(
      async () => expect(await times("다 했습니다.")).toBe(1),
      WAIT,
    );
  });

  test("말이 일이 되면 새 스레드의 기다리는 요청이 나온다", async () => {
    const work = thread("매출 정리", { group: "waiting" });
    const asked = said("매출을 정리해 주세요", 1, null);
    const items: DmTalkItem[] = [asked];
    const threads: DmThread[] = [];
    const over = { open: true };
    const request = crypto.randomUUID();
    renderAt(`/dm/${AGENT.id}`, {
      ...talkServer(items, threads, over),
      [`GET /v1/sessions/${work.session?.id}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: [
            {
              kind: "permission",
              request_id: request,
              turn_id: "1",
              attempt_id: "att_1",
              created_at: at(2),
              expires_at: "2099-01-01T00:00:00.000Z",
              tool: "Bash",
              input: { command: "make report" },
              summary: {
                verb: { key: "action.tool.runCommand" },
                target: "make report",
                excerpt: null,
                details: [],
              },
            },
          ],
        }),
    });
    await feed();
    over.open = false;
    threads.push(work);
    await waitFor(
      () =>
        expect(
          document.querySelector(`li[data-request="${request}"]`) === null,
        ).toBe(false),
      WAIT,
    );
  }, 15_000);

  test("끊겨 못 읽은 답은 느리게 다시 읽고, 이어지면 한 번 나온다", async () => {
    const { work, items, threads, rest } = atWork();
    let down = false;
    const routes = talkServer(items, threads);
    const talk = routes[`GET ${talkPath}`] as Routes[string];
    const { services } = renderAt(`/dm/${AGENT.id}`, {
      ...routes,
      [`GET ${talkPath}`]: (...request) =>
        down ? apiError(503, "INTERNAL", "down", true) : talk(...request),
    });
    await feed();
    down = true;
    items.push(answered(work, 4, "다 했습니다."));
    rest();
    await waitFor(
      () => expect(paces(services)).toEqual([DM_FAILED_REFETCH_MS, false]),
      WAIT,
    );
    down = false;
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await waitFor(async () => expect(await times("다 했습니다.")).toBe(1));
  }, 15_000);

  /** The console stream as the server holds it open; `drop` ends this one. */
  function consoleStream() {
    let open: ReadableStreamDefaultController<Uint8Array> | undefined;
    const write = (text: string) =>
      open?.enqueue(new TextEncoder().encode(text));
    return {
      route: (request: Request) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              open = controller;
              request.signal.addEventListener("abort", () =>
                controller.error(request.signal.reason),
              );
              write(": connected\n\n");
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      isOpen: () => open !== undefined,
      told: (session_id: string) =>
        write(
          `event: sessions\ndata: ${JSON.stringify({
            items: [{ session_id, status: "idle", open_request_ids: [] }],
          })}\n\n`,
        ),
      talked: (agent_id: string) =>
        write(`event: talk\ndata: ${JSON.stringify({ agent_id })}\n\n`),
      resync: () => write("event: resync\ndata: {}\n\n"),
      drop: () => open?.close(),
    };
  }
  const pending = (request: string) => () =>
    json(200, {
      answerable: true,
      items: [
        {
          kind: "permission",
          request_id: request,
          turn_id: "2",
          attempt_id: "att_1",
          created_at: at(8),
          expires_at: "2099-01-01T00:00:00.000Z",
          tool: "Bash",
          input: { command: "make report" },
          summary: {
            verb: { key: "action.tool.runCommand" },
            target: "make report",
            excerpt: null,
            details: [],
          },
        },
      ],
    });
  const asking = (request: string) =>
    document.querySelector(`li[data-request="${request}"]`) !== null;

  test("쉬던 스레드의 세션이 혼자 다시 움직이면 그 답과 요청이 나오고, 알림이 없으면 읽지 않는다", async () => {
    const work = thread("매출 정리");
    const items: DmTalkItem[] = [said("매출을 정리해 주세요", 1, work)];
    const threads = [work];
    const stream = consoleStream();
    const request = crypto.randomUUID();
    const { api } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer(items, threads),
      "GET /v1/console/stream": stream.route,
      [`GET /v1/sessions/${work.session?.id}/pending-requests`]:
        pending(request),
    });
    await feed();
    await waitFor(() => expect(stream.isOpen()).toBe(true));
    const asked = () =>
      api.calls.filter(({ path }) => path.includes("/dm/")).length;
    await Bun.sleep(300);
    const before = asked();
    await Bun.sleep(DM_REFETCH_MS + 500);
    expect(asked()).toBe(before);

    items.push(answered(work, 6, "다시 한 답입니다."));
    threads[0] = { ...work, last_activity_at: at(20) };
    stream.told(work.session?.id as string);
    await waitFor(
      async () => expect(await times("다시 한 답입니다.")).toBe(1),
      WAIT,
    );
    // Word that comes within the pace of the last is read at its end.
    threads[0] = { ...work, group: "waiting", last_activity_at: at(21) };
    stream.told(work.session?.id as string);
    await waitFor(() => expect(asking(request)).toBe(true), WAIT);
  }, 20_000);

  test("Slack에서 나눈 말과 답은 이 대화의 알림에 한 번 나오고, 지워지면 사라지며, 다른 에이전트의 알림에는 읽지 않는다", async () => {
    const items: DmTalkItem[] = [
      said("안녕하세요", 1, null, { answer: "네." }),
    ];
    const stream = consoleStream();
    const { api } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer(items, []),
      "GET /v1/console/stream": stream.route,
    });
    await feed();
    await waitFor(() => expect(stream.isOpen()).toBe(true));
    await Bun.sleep(300);
    const asked = () =>
      api.calls.filter(({ path }) => path.includes("/dm/")).length;
    const before = asked();
    stream.talked(crypto.randomUUID());
    await Bun.sleep(300);
    expect(asked()).toBe(before);

    items.push(
      said("Slack에서 묻습니다", 2, null, { answer: "Slack에서 답합니다." }),
    );
    stream.talked(AGENT.id);
    await waitFor(async () =>
      expect([
        await times("Slack에서 묻습니다"),
        await times("Slack에서 답합니다."),
      ]).toEqual([1, 1]),
    );
    items.pop();
    stream.talked(AGENT.id);
    await waitFor(
      async () => expect(await times("Slack에서 묻습니다")).toBe(0),
      WAIT,
    );
  }, 15_000);

  test.each(
    (["일이 없는", "일이 있는", "닫힌 세션의"] as const).flatMap((of) =>
      (["talk", "resync"] as const).map((frame) => [of, frame] as const),
    ),
  )(
    "열어 둔 %s 스레드에서도 %s 알림에 지운 글은 사라지고 새 글은 나오며, 알림이 없어도 대화와 같은 간격으로 읽는다",
    async (of, frame) => {
      const one = thread("배포 물음");
      const { session } = one;
      if (!session) throw new Error("no session");
      const closed = of === "닫힌 세션의";
      if (of === "일이 없는") one.session = null;
      else if (closed) session.admission_state = "closed";
      const inSlack = (body: string, answer: string) => {
        const { kind, topic_id, threads, ...message } = said(body, 2, null, {
          answer,
        });
        return message;
      };
      const first = inSlack("지울 말", "첫 답입니다.");
      let messages: object[] = [first];
      const stream = consoleStream();
      const sessionPath = `GET /v1/sessions/${session.id}`;
      const { services } = renderAt(`/dm/${AGENT.id}?topic=${one.id}`, {
        ...talkServer([said("안녕하세요", 1, null)], [one]),
        [`GET /v1/agents/${AGENT.id}/dm/topics/${one.id}`]: () =>
          json(
            200,
            readDmTopicResponseSchema.parse({
              topic: {
                id: one.id,
                started_at: at(0),
                open: false,
                slack_thread: null,
                task_session_id: one.session?.id ?? null,
              },
              messages,
              next_cursor: null,
              dm_enabled: true,
              rollout_on: true,
            }),
          ),
        "GET /v1/console/stream": stream.route,
        [sessionPath]: () =>
          json(200, {
            ...workSessionDetail(workSession("배포 물음", "idle")),
            id: session.id,
            agent: { id: AGENT.id, name: AGENT.name },
            admission_state: session.admission_state,
          }),
        [`${sessionPath}/turns`]: () =>
          json(200, { items: [], next_cursor: null }),
        [`${sessionPath}/pending-requests`]: () =>
          json(200, { answerable: true, items: [] }),
      });
      await screen.findByText("지울 말");
      await waitFor(() => expect(stream.isOpen()).toBe(true));
      await Bun.sleep(300);
      expect(paces(services, ["dm-messages", "dm-topic"])).toEqual([
        CONSOLE_COVER_MS,
        CONSOLE_COVER_MS,
      ]);

      messages = [
        { ...first, body: null, body_state: "deleted" },
        inSlack("더 묻습니다", "둘째 답입니다."),
      ];
      if (frame === "talk") stream.talked(AGENT.id);
      else stream.resync();
      await waitFor(
        () =>
          expect(
            ["지울 말", "더 묻습니다"].map(
              (text) => screen.queryAllByText(text).length,
            ),
          ).toEqual([0, 1]),
        WAIT,
      );
    },
    15_000,
  );

  test("이전 글이 더 있는 대화의 첫 글이 사라졌다가 돌아오면 제자리에 한 번 나온다", async () => {
    const all = Array.from({ length: 80 }, (_, index) => ({
      ...said(`말 ${index}.`, 1, null),
      sent_at: new Date(Date.UTC(2026, 11, 28, 5, index)).toISOString(),
    }));
    const [first] = all.slice(30);
    if (!first) throw new Error("no first message");
    let gone = false;
    const stream = consoleStream();
    renderAt(`/dm/${AGENT.id}`, {
      ...talkServer([], []),
      [`GET ${talkPath}`]: pagesOf(() =>
        all.filter((item) => !gone || item !== first),
      ),
      "GET /v1/console/stream": stream.route,
    });
    await feed();
    await waitFor(async () => expect(await times("말 30.")).toBe(1));
    await waitFor(() => expect(stream.isOpen()).toBe(true));
    await Bun.sleep(300);
    gone = true;
    stream.talked(AGENT.id);
    await waitFor(async () => expect(await times("말 30.")).toBe(0), WAIT);
    gone = false;
    stream.talked(AGENT.id);
    await waitFor(async () => expect(await times("말 30.")).toBe(1), WAIT);
    expect(await times("말 29.")).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "이전 글 보기" }));
    await waitFor(async () => expect(await times("말 29.")).toBe(1));
    expect(await times("말 30.")).toBe(1);
  }, 15_000);

  test("쉬던 스레드가 백그라운드에서 끝난 일을 말하면 목록이 그대로여도 스레드 이름과 함께 한 번 나온다", async () => {
    const work = thread("매출 정리");
    const items: DmTalkItem[] = [
      said("매출을 정리해 주세요", 1, work),
      answered(work, 2, "돌려 두었습니다."),
    ];
    const stream = consoleStream();
    renderAt(`/dm/${AGENT.id}`, {
      ...talkServer(items, [work]),
      "GET /v1/console/stream": stream.route,
    });
    await feed();
    await waitFor(() => expect(stream.isOpen()).toBe(true));
    await Bun.sleep(300);
    items.push(answered(work, 6, "다 돌았습니다."));
    stream.told(work.session?.id as string);
    const line = await screen.findByText("다 돌았습니다.");
    expect(lines(line.closest("li") as HTMLElement, "매출 정리")).toHaveLength(
      1,
    );
    expect(await times("다 돌았습니다.")).toBe(1);
  });

  test("일이 기다리다 돌고 끝나는 대로 머리의 상태도 바뀐다", async () => {
    const work = thread("매출 정리", { group: "waiting" });
    const threads = [work];
    const agent = (waiting: number) => ({
      ...AGENT,
      summary: workAgent(AGENT.name, { waiting }).summary,
    });
    let listed = agent(1);
    const { api } = renderAt(`/dm/${AGENT.id}`, {
      ...talkServer([said("매출을 정리해 주세요", 1, work)], threads),
      "GET /v1/agents": () => json(200, { items: [listed], next_cursor: null }),
    });
    await feed();
    const head = () =>
      document
        .querySelector("[data-slot=status-text][data-state]")
        ?.getAttribute("data-state");
    await waitFor(() => expect(head()).toBe("wait"));
    // Past the one time the list is read again soon after it opened.
    await waitFor(
      () =>
        expect(
          api.calls.filter(({ path }) => path === "/v1/agents"),
        ).toHaveLength(2),
      { timeout: READ_ONCE_MORE_MS * 2 },
    );
    listed = agent(0);
    threads[0] = { ...work, group: "resting" };
    await waitFor(() => expect(head()).toBe("idle"), WAIT);
  }, 15_000);

  test.each([
    [1440, 900],
    [390, 844],
  ])(
    "새 글이 와도(%d) 읽던 글은 [이전 글 보기] 뒤로 가지 않고 제자리에 있으며, 맨 아래에서는 새 글을 따라간다",
    async (width, height) => {
      setViewport({ width, height });
      const all = Array.from({ length: 80 }, (_, index) =>
        said(`말 ${index}.`, index % 60, null),
      ).map((item, index) => ({
        ...item,
        sent_at: new Date(Date.UTC(2026, 11, 28, 5, index)).toISOString(),
      }));
      const stream = consoleStream();
      renderAt(`/dm/${AGENT.id}`, {
        ...talkServer([], []),
        [`GET ${talkPath}`]: pagesOf(() => all),
        "GET /v1/console/stream": stream.route,
      });
      const list = (await feed()).closest("section") as HTMLElement;
      // Ten a message, in a window of a hundred.
      let top = 0;
      const tall = () =>
        all.filter(({ id }) => document.getElementById(`talk-${id}`)).length *
        10;
      Object.defineProperties(list, {
        clientHeight: { get: () => 100 },
        scrollHeight: { get: tall },
        scrollTop: {
          get: () => top,
          set: (to: number) => {
            top = Math.max(0, Math.min(to, tall() - 100));
          },
        },
      });
      const say = async (text: string) => {
        all.push({
          ...said(text, 1, null),
          sent_at: new Date(
            Date.UTC(2026, 11, 28, 5, all.length),
          ).toISOString(),
        });
        stream.talked(AGENT.id);
        await waitFor(async () => expect(await times(text)).toBe(1), WAIT);
      };
      await waitFor(() => expect(stream.isOpen()).toBe(true));
      await say("따라갈 말");
      expect([tall(), top]).toEqual([510, 410]);

      fireEvent.wheel(list);
      list.scrollTop = 0;
      fireEvent.scroll(list);
      for (let index = 0; index < 60; index += 1)
        all.push({
          ...said(`쌓인 글 ${index}.`, 1, null),
          sent_at: new Date(
            Date.UTC(2026, 11, 28, 5, all.length),
          ).toISOString(),
        });
      await say("새 말");
      expect([await times("말 30."), await times("말 29.")]).toEqual([1, 0]);
      expect([tall(), top]).toEqual([1120, 0]);

      fireEvent.click(screen.getByRole("button", { name: "이전 글 보기" }));
      await waitFor(async () =>
        expect(await times("말 0.")).toBeGreaterThan(0),
      );
      expect(await times("말 29.")).toBe(1);
      expect([tall(), top]).toEqual([1420, 300]);
      setViewport({ width: 1440, height: 900 });
    },
    20_000,
  );

  test("알림 연결이 끊긴 사이 다시 답한 것은 이어진 뒤에 나온다", async () => {
    const work = thread("매출 정리");
    const items: DmTalkItem[] = [said("매출을 정리해 주세요", 1, work)];
    const threads = [work];
    const stream = consoleStream();
    renderAt(`/dm/${AGENT.id}`, {
      ...talkServer(items, threads),
      "GET /v1/console/stream": stream.route,
    });
    await feed();
    await waitFor(() => expect(stream.isOpen()).toBe(true));
    await Bun.sleep(300);
    stream.drop();
    items.push(answered(work, 6, "다시 한 답입니다."));
    threads[0] = { ...work, last_activity_at: at(20) };
    await waitFor(
      async () => expect(await times("다시 한 답입니다.")).toBe(1),
      WAIT,
    );
  }, 15_000);

  test.each(["답", "이전 글"] as const)(
    "이전 글과 새 답을 함께 읽으면 %s을 먼저 읽기 시작해도 둘 다 나온다",
    async (first) => {
      const { work, items, threads, rest } = atWork();
      const older = said("아주 옛날 말", 0, null);
      const slow = Promise.withResolvers<void>();
      let holdNewest = false;
      let olderReads = 0;
      const { api } = renderAt(`/dm/${AGENT.id}`, {
        ...talkServer(items, threads),
        [`GET ${talkPath}`]: async (request: Request) => {
          const earlier = request.url.includes("cursor=");
          const seen = readDmTalkResponseSchema.parse({
            ...EMPTY,
            items: earlier ? [older] : [...items],
            next_cursor: earlier ? null : "before",
          });
          if (earlier) olderReads += 1;
          if (earlier ? first === "이전 글" : holdNewest) await slow.promise;
          return json(200, seen);
        },
      });
      const button = await screen.findByRole("button", {
        name: "이전 글 보기",
      });
      // The threads' first answer reads the talk once more; let that pass.
      await Bun.sleep(300);
      const answerIn = () => {
        items.push(answered(work, 4, "다 했습니다."));
        rest();
      };
      if (first === "답") {
        holdNewest = true;
        answerIn();
        const reads = () =>
          api.calls.filter(({ path }) => path === talkPath).length;
        const before = reads();
        await waitFor(() => expect(reads()).toBeGreaterThan(before), WAIT);
        holdNewest = false;
        fireEvent.click(button);
      } else {
        fireEvent.click(button);
        await waitFor(() => expect(olderReads).toBe(1));
        answerIn();
        await waitFor(
          async () => expect(await times("다 했습니다.")).toBe(1),
          WAIT,
        );
      }
      await Bun.sleep(100);
      slow.resolve();
      await waitFor(async () => {
        expect(await times("아주 옛날 말")).toBe(1);
        expect(await times("다 했습니다.")).toBe(1);
      }, WAIT);
    },
    15_000,
  );

  test("다른 탭에 있다가 돌아오면 그사이의 답이 한 번 나온다", async () => {
    const { work, items, threads, rest } = atWork();
    renderAt(`/dm/${AGENT.id}`, talkServer(items, threads));
    await feed();
    focusManager.setFocused(false);
    items.push(answered(work, 4, "다 했습니다."));
    rest();
    focusManager.setFocused(true);
    await waitFor(async () => expect(await times("다 했습니다.")).toBe(1));
    focusManager.setFocused(undefined);
  });
});

describe("휴대폰의 머리글", () => {
  afterEach(() => setViewport({ width: 1440, height: 900 }));

  const line = () =>
    waitFor(() => {
      const header = document.querySelector<HTMLElement>(
        "[data-slot=phone-header]",
      );
      if (!header) throw new Error("no phone header");
      return header;
    });
  const title = async () =>
    (await line()).querySelector("[data-slot=phone-header-title]")?.textContent;

  test("열어 둔 스레드의 이름을 말하고, 목록에서 열었으면 목록을 거쳐 대화로 돌아간다", async () => {
    setViewport({ width: 390, height: 844 });
    const work = thread("결제 테스트 고치기");
    const { history } = renderAt(
      `/dm/${AGENT.id}?topic=${work.id}&threads=true`,
      talkServer([said("고쳐 주세요", 2, work)], [work]),
    );
    await waitFor(async () => expect(await title()).toBe("결제 테스트 고치기"));
    const [menu, ...rest] = within(await line()).getAllByRole("button");
    expect(menu?.getAttribute("aria-label")).toBe("대화 메뉴");
    expect(rest).toHaveLength(0);

    const back = async () =>
      fireEvent.click(within(await line()).getByRole("link", { name: "뒤로" }));
    await back();
    await waitFor(async () => expect(await title()).toBe("스레드"));
    expect(history.location.search).toBe("?threads=true");
    await back();
    await waitFor(async () => expect(await title()).toBe(AGENT.name));
    expect(history.location.search).toBe("");
  });

  test("대화의 줄에서 연 스레드는 바로 대화로 돌아가고, 메뉴의 첫 줄이 그 세션을 연다", async () => {
    setViewport({ width: 390, height: 844 });
    const work = thread("결제 테스트 고치기");
    const { history } = renderAt(
      `/dm/${AGENT.id}?topic=${work.id}`,
      talkServer([said("고쳐 주세요", 2, work)], [work]),
    );
    await waitFor(async () => expect(await title()).toBe("결제 테스트 고치기"));
    expect(
      within(await line())
        .getByRole("link", { name: "뒤로" })
        .getAttribute("href"),
    ).toBe(`/dm/${AGENT.id}`);
    fireEvent.click(
      within(await line()).getByRole("button", { name: "대화 메뉴" }),
    );
    const [details] = await screen.findAllByRole("menuitem");
    expect(details?.textContent).toBe(dmTalkKo["dm.talk.session"]);
    fireEvent.click(details as HTMLElement);
    await waitFor(() =>
      expect(history.location.pathname + history.location.search).toBe(
        `/sessions/${work.session?.id}?tab=activity`,
      ),
    );
  });
});
