import { describe, expect, test } from "bun:test";
import {
  type DmThread,
  dmThreadSchema,
  listDmThreadsResponseSchema,
  readDmTalkResponseSchema,
  readDmTopicResponseSchema,
  readSessionConversationResponseSchema,
} from "@werft-ai/contracts";
import { refusalNote } from "@werft-ai/ui/test-support/dom";
import { dmTalkKo } from "../i18n/dm-talk.ts";
import { agentListItem } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  memberMe,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import { wait, watchServer } from "../test-support/fake-watches.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, fireEvent } = await appHarness();

const AGENT = agentListItem({ name: "배포 지기", dm_enabled: true });
const TALK = crypto.randomUUID();
const at = (minute: number) =>
  `2026-12-28T05:${String(minute).padStart(2, "0")}:00.000Z`;

type From = DmThread["from_talk"][number];
const from = (turn: number, over: Partial<From> = {}): From => ({
  turn_id: String(turn),
  message_id: crypto.randomUUID() as From["message_id"],
  moved: false,
  undo_turn_id: null,
  ...over,
});

function thread(
  title: string,
  over: { group?: DmThread["group"]; from?: From[] } = {},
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
      status: over.group === "working" ? "running" : "idle",
      admission_state: "active",
      pause_reason: null,
      awaiting: [],
      last_turn_cut_off: false,
      closed_unfinished: false,
    },
    from_talk: over.from ?? [],
  });
}

const sessionOf = (one: DmThread): string => one.session?.id as string;

/** A session's stream: what was recorded, then nothing more. */
const streamOf =
  (session: string, frames: { turn: string; event: string; data: object }[]) =>
  (request: Request) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          request.signal.addEventListener("abort", () =>
            controller.error(request.signal.reason),
          );
          controller.enqueue(
            new TextEncoder().encode(
              `: open\n\n${frames
                .map(
                  ({ turn, event, data }, index) =>
                    `id: ${index + 1}\nevent: ${event}\ndata: ${JSON.stringify({
                      schema_version: 1,
                      session_id: session,
                      turn_id: turn,
                      attempt_id: null,
                      occurred_at: at(5),
                      data,
                    })}\n\n`,
                )
                .join("")}`,
            ),
          );
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

const turnOf = (session: string, turn_id: string, message: string) => ({
  turn_id,
  session_id: session,
  status: "completed",
  message,
  channel: null,
  created_by: { user_id: USER_ID, display_name: "Owner" },
  slack_permalink: null,
  terminal_reason: null,
  checkpoint_revision: null,
  created_at: at(Number(turn_id)),
  started_at: at(Number(turn_id)),
  ended_at: at(Number(turn_id)),
});

const command = (id: string, target: string) => ({
  kind: "permission",
  request_id: id,
  turn_id: "1",
  attempt_id: "att_1",
  created_at: at(5),
  expires_at: "2099-01-01T00:00:00.000Z",
  tool: "Bash",
  input: { command: target },
  summary: {
    verb: { key: "action.tool.runCommand" },
    target,
    excerpt: null,
    details: [],
  },
});

/** The reads of one thread's work. */
function workOf(
  one: DmThread,
  {
    turns = [],
    frames = [],
    asks = [],
    over = {},
    ended = "completed",
  }: {
    turns?: string[];
    frames?: { turn: string; event: string; data: object }[];
    asks?: object[];
    over?: object;
    /** How its last turn came out. */
    ended?: string;
  } = {},
): Routes {
  const id = sessionOf(one);
  const status = asks.length > 0 ? "needs_input" : "idle";
  const detail = {
    ...workSessionDetail(workSession(one.session?.title ?? "", status)),
    id,
    agent: { id: AGENT.id, name: AGENT.name },
    pending_request_count: asks.length,
    ...over,
  };
  return {
    [`GET /v1/sessions/${id}`]: () => json(200, detail),
    [`GET /v1/sessions/${id}/turns`]: () =>
      json(200, {
        items: turns
          .map((text, index) => ({
            ...turnOf(id, String(index + 1), text),
            ...(index === turns.length - 1 && { status: ended }),
          }))
          .reverse(),
        next_cursor: null,
      }),
    [`GET /v1/sessions/${id}/events`]: streamOf(id, frames),
    [`GET /v1/sessions/${id}/pending-requests`]: () =>
      json(200, { answerable: true, items: asks }),
  };
}

const said = (id: string, body: string, to: DmThread) => ({
  kind: "message",
  id,
  topic_id: TALK,
  source: "web",
  sent_at: at(1),
  body,
  body_state: null,
  slack: null,
  mirror: "not_target",
  not_started: null,
  threads: [{ topic_id: to.id, placed_by: "agent" }],
  turns: [],
});

function server(
  threads: DmThread[],
  { items = [], topic = [] }: { items?: object[]; topic?: object[] } = {},
): Routes {
  const page = (of: DmThread[]) =>
    json(
      200,
      listDmThreadsResponseSchema.parse({ items: of, next_cursor: null }),
    );
  const routes: Routes = {
    "GET /v1/auth/me": () => json(200, memberMe()),
    "GET /v1/agents": () => json(200, { items: [AGENT], next_cursor: null }),
    "GET /v1/sessions": () => json(200, { items: [], next_cursor: null }),
    [`GET /v1/agents/${AGENT.id}/dm/talk`]: () =>
      json(
        200,
        readDmTalkResponseSchema.parse({
          items,
          next_cursor: null,
          topic_id: TALK,
          in_slack: null,
          hidden_topics: [],
          open: false,
          dm_enabled: true,
          rollout_on: true,
        }),
      ),
    [`GET /v1/agents/${AGENT.id}/dm/threads`]: () => page(threads),
  };
  for (const one of threads) {
    routes[
      `GET /v1/agents/${AGENT.id}/dm/threads?session_id=${sessionOf(one)}`
    ] = () => page([one]);
    routes[`GET /v1/agents/${AGENT.id}/dm/topics/${one.id}`] = () =>
      json(
        200,
        readDmTopicResponseSchema.parse({
          topic: {
            id: one.id,
            started_at: at(0),
            open: false,
            slack_thread: null,
            task_session_id: sessionOf(one),
          },
          messages: topic,
          next_cursor: null,
          dm_enabled: true,
          rollout_on: true,
        }),
      );
  }
  return routes;
}

const besideTalk = () => screen.findByRole("region", { name: "스레드" });
const talkFoot = () =>
  waitFor(() => {
    const foot = document.querySelector<HTMLElement>(
      "[data-slot=talk-layout] > div [data-slot=chat-foot]",
    );
    if (foot === null) throw new Error("no composer of the talk");
    return foot;
  });

/** The agent's progress note, and that it was taken. */
const noted = (...states: ["done", "done" | "now", "done" | "left"]) => [
  {
    turn: "1",
    event: "tool_use",
    data: {
      type: "assistant",
      tool_call: {
        id: "call-1",
        name: "mcp__werft__update_progress",
        input: {
          steps: [
            { title: "로그 읽기", state: states[0] },
            { title: "시험 고치기", state: states[1] },
            { title: "PR 열기", state: states[2] },
          ],
        },
      },
    },
  },
  {
    turn: "1",
    event: "tool_result",
    data: {
      type: "user",
      tool_result: { tool_call_id: "call-1", is_error: false, text: "" },
    },
  },
];

const NOTED = noted("done", "now", "left");

describe("열린 스레드", () => {
  const ALL = noted("done", "done", "done");
  const STEPS = ["로그 읽기", "시험 고치기", "PR 열기"];
  test.each([
    ["모두 끝내고 마치면", "completed", ALL, "3단계를 모두 끝냄", STEPS],
    [
      "끝냈다고 적지 않은 단계가 있이 마치면",
      "completed",
      NOTED,
      "끝난 단계",
      STEPS.slice(0, 1),
    ],
    [
      "사람이 멈추면",
      "interrupted",
      NOTED,
      "3단계 중 1개 끝냄",
      STEPS.slice(0, 1),
    ],
    ["실패하면", "failed", NOTED, "3단계 중 1개 끝냄", STEPS.slice(0, 1)],
  ])(
    "일을 %s 끝난 단계만 남는다",
    async (_name, ended, frames, title, done) => {
      const work = thread("결제 테스트 고치기");
      renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
        ...server([work]),
        ...workOf(work, { turns: ["고쳐 주세요"], frames, ended }),
      });
      const side = await besideTalk();
      const line = await within(side).findByRole("button", { name: title });
      fireEvent.click(line);
      const list = within(side).getByRole("list", { name: "끝난 단계" });
      expect(
        within(list)
          .getAllByRole("listitem")
          .map((step) => step.textContent),
      ).toEqual(done);
      expect(
        within(side).queryByRole("list", { name: "남은 단계" }),
      ).toBeNull();
    },
  );

  test.each([
    ["승인", { status: "needs_input", awaiting: ["permission"] }, {}],
    ["이어 갈지 정하기", { admission_state: "recovery_required" }, {}],
    ["PR 검사", {}, { "GET /v1/watches": watchServer([wait()]) }],
  ])("%s를 기다리는 일은 끝난 것이 아니다", async (_name, over, watches) => {
    const work = thread("결제 테스트 고치기");
    renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
      ...server([work]),
      ...workOf(work, { turns: ["고쳐 주세요"], frames: NOTED, over }),
      ...watches,
    });
    const side = await besideTalk();
    await within(side).findByRole("list", { name: "남은 단계" });
    within(side).getByRole("button", { name: "끝난 단계 1개" });
  });

  test("턴이 끝나도 배경 작업이 돌면 하고 있는 단계가 그대로 보인다", async () => {
    const work = thread("결제 테스트 고치기");
    renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
      ...server([work]),
      ...workOf(work, {
        turns: ["고쳐 주세요"],
        frames: NOTED,
        over: { background_work: { turn_id: "1", stopping: false } },
      }),
    });
    const side = await besideTalk();
    const left = await within(side).findByRole("list", { name: "남은 단계" });
    const now = within(left).getByText("시험 고치기").closest("li");
    expect(now?.getAttribute("aria-current")).toBe("step");
    expect(
      now?.querySelector("[data-slot=status-dot]")?.getAttribute("data-status"),
    ).toBe("run");
    within(side).getByRole("button", { name: "끝난 단계 1개" });
  });

  test("단계를 모두 끝냈어도 배경 작업이 돌면 모두 끝냈다고 하지 않는다", async () => {
    const work = thread("결제 테스트 고치기");
    renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
      ...server([work]),
      ...workOf(work, {
        turns: ["고쳐 주세요"],
        frames: ALL,
        over: { background_work: { turn_id: "1", stopping: false } },
      }),
    });
    const side = await besideTalk();
    await within(side).findByRole("button", { name: "끝난 단계 3개" });
    expect(within(side).queryByText(/모두 끝냄/)).toBeNull();
  });

  test.each([
    ["모두 끝낸", "completed", ALL, "3단계를 모두 끝냄"],
    ["끝냈다고 적지 않은 단계가 있는", "completed", NOTED, "끝난 단계"],
    ["멈춘", "interrupted", NOTED, "3단계 중 1개 끝냄"],
  ])(
    "%s 일의 세션이 종료되어도 끝난 단계의 말은 같다",
    async (_name, ended, frames, title) => {
      const work = thread("결제 테스트 고치기");
      renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
        ...server([work]),
        ...workOf(work, {
          turns: ["고쳐 주세요"],
          frames,
          ended,
          over: { status: "stopped", admission_state: "closed" },
        }),
      });
      const side = await besideTalk();
      await within(side).findByRole("button", { name: title });
      expect(
        within(side).queryByRole("list", { name: "남은 단계" }),
      ).toBeNull();
    },
  );

  test("하고 있는 단계, 대화에서 전달된 말, 옮겨진 말, 되돌리라고 전한 줄을 보인다", async () => {
    const [passed, moved] = [
      from(2),
      from(3, { moved: true, undo_turn_id: "4" }),
    ];
    const work = thread("결제 테스트 고치기", {
      from: [from(1), passed, moved],
    });
    renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
      ...server([work], {
        items: [said(passed.message_id, "대화에서 덧붙인 말", work)],
      }),
      ...workOf(work, {
        turns: [
          "결제 테스트를 고쳐 주세요",
          "환불도 넣어 주세요",
          "잘못 온 말",
          "<undo the message>",
          "스레드에서 쓴 말",
        ],
        frames: NOTED,
        over: { status: "running" },
      }),
    });
    const side = await besideTalk();
    await within(side).findByText("스레드에서 쓴 말");

    const steps = await within(side).findByRole("list", { name: "남은 단계" });
    expect(
      within(steps)
        .getAllByRole("listitem")
        .map((step) => [step.textContent, step.getAttribute("aria-current")]),
    ).toEqual([
      ["시험 고치기", "step"],
      ["PR 열기", null],
    ]);
    // What is done opens on its own line.
    const past = within(side).getByRole("button", { name: /끝난 단계 1개/ });
    fireEvent.click(past);
    within(side).getByText("로그 읽기");

    const marks = within(side)
      .getAllByRole("button")
      .map((button) => button.textContent)
      .filter((text) => text === "대화에서 전달됨" || text === "옮겨짐");
    expect(marks).toEqual(["대화에서 전달됨", "옮겨짐"]);
    within(side).getByText(/옮긴 말로 한 일을 되돌리도록 전함$/);
    expect(side.textContent).not.toContain("<undo the message>");

    fireEvent.click(
      within(side).getByText("대화에서 전달됨", { selector: "button" }),
    );
    await waitFor(() =>
      expect(document.activeElement?.id).toBe(`talk-${passed.message_id}`),
    );
  });

  test.each([false, true])(
    "스레드를 연 첫 말에는 옮긴 뒤에만(%p) 옮겨졌다고 적는다",
    async (moved) => {
      const first = from(1, { moved });
      const work = thread("결제 테스트 고치기", { from: [first] });
      renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
        ...server([work], {
          items: [said(first.message_id, "잘못 연 말", work)],
        }),
        ...workOf(work, { turns: ["잘못 연 말", "스레드에서 쓴 말"] }),
      });
      const side = await besideTalk();
      await within(side).findByText("스레드에서 쓴 말");
      expect(
        within(side)
          .getAllByRole("button")
          .map((button) => button.textContent)
          .filter((text) => text === "대화에서 전달됨" || text === "옮겨짐"),
      ).toEqual(moved ? ["옮겨짐"] : []);
    },
  );

  test("그 일이 긴급 정지되면 까닭이 스레드에도 보이고 거기서 말을 보낼 수 없다", async () => {
    const work = thread("결제 테스트 고치기");
    renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
      ...server([work]),
      ...workOf(work, {
        turns: ["고쳐 주세요"],
        over: {
          execution_revocation: {
            at: at(6),
            by: "owner",
            reason: "secret_exposed",
            execution_gone: true,
          },
        },
      }),
    });
    const side = await besideTalk();
    await waitFor(() =>
      expect(
        side.querySelectorAll("[data-status=session-emergency-stopped]"),
      ).toHaveLength(1),
    );
    const box = within(side).getByRole("textbox") as HTMLTextAreaElement;
    expect(box.disabled || box.readOnly).toBe(true);
  });

  test("그 일의 답 아래에 막힌 주소가 나오고, 서버가 준 사람에게만 요청 단추가 있다", async () => {
    const work = thread("문서 읽기", { from: [from(1)] });
    const refused = {
      turn_id: "1",
      agent_id: AGENT.id,
      host: "docs.example.com",
      port: 443,
      reasons: ["not_listed"],
      last_reason: "not_listed",
      methods: ["GET"],
      hints: [],
      blocked: false,
      allowed: false,
      secret_levels: [],
      request: null,
      notice: null,
    };
    renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
      ...server([work]),
      ...workOf(work, {
        turns: ["문서를 읽어 주세요"],
        frames: [
          {
            turn: "1",
            event: "assistant",
            data: { type: "assistant", text: "문서를 열지 못했습니다." },
          },
          {
            turn: "1",
            event: "result",
            data: { type: "result", subtype: "success" },
          },
        ],
      }),
      [`GET /v1/sessions/${sessionOf(work)}/refused-addresses`]: () =>
        json(200, {
          items: [
            { ...refused, action: "request" },
            { ...refused, host: "other.example.com", action: null },
          ],
          may_request_any: false,
        }),
    });
    const under = await within(await besideTalk()).findByRole("region", {
      name: "막힌 주소",
    });
    within(under).getByText("docs.example.com:443");
    within(under).getByText("other.example.com:443");
    expect(
      within(under)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["docs.example.com:443 허용 요청"]);
  });

  test("일이 되기 전에 스레드에서 묻고 답한 글은 일의 글 위에 그대로 있고, 일에 넘긴 말은 두 번 보이지 않는다", async () => {
    const work = thread("결제 테스트 고치기", { from: [from(1)] });
    const asked = (body: string, decision: string, answer: string | null) => ({
      id: crypto.randomUUID(),
      source: "web",
      sent_at: at(1),
      body,
      body_state: null,
      slack: null,
      mirror: "not_target",
      not_started: null,
      turns: [
        {
          id: crypto.randomUUID(),
          attempt: 1,
          state: "ended",
          waiting: null,
          started_at: at(1),
          ended_at: at(1),
          decision,
          end_reason: "decided",
          answer,
        },
      ],
    });
    renderAt(`/dm/${AGENT.id}?topic=${work.id}`, {
      ...server([work], {
        topic: [
          asked("왜 실패하나요?", "reply", "시간대 때문입니다."),
          asked("그럼 고쳐 주세요", "spawn_task", null),
        ],
      }),
      ...workOf(work, { turns: ["그럼 고쳐 주세요"] }),
    });
    const side = await besideTalk();
    await within(side).findByText("시간대 때문입니다.");
    within(side).getByText("왜 실패하나요?");
    await waitFor(() =>
      expect(within(side).getAllByText("그럼 고쳐 주세요")).toHaveLength(1),
    );
  });

  test("스레드가 기다리는 요청은 대화의 입력창 위에 스레드 이름과 함께 서서 거기서 답하고, 열린 스레드의 요청은 그 스레드에만 선다", async () => {
    const [one, other] = [
      thread("결제 테스트 고치기", { group: "waiting" }),
      thread("릴리스 노트", { group: "waiting" }),
    ];
    const answer = `POST /v1/sessions/${sessionOf(one)}/answers`;
    const { api } = renderAt(`/dm/${AGENT.id}?topic=${other.id}`, {
      ...server([one, other]),
      ...workOf(one, { asks: [command("req_1", "bun run deploy")] }),
      ...workOf(other, { asks: [command("req_2", "git tag")] }),
      [answer]: () => json(200, {}),
    });
    const foot = await talkFoot();
    await within(foot).findByText(/bun run deploy/);
    expect(
      within(foot)
        .getByRole("link", { name: "스레드 열기: 결제 테스트 고치기" })
        .getAttribute("href"),
    ).toBe(`/dm/${AGENT.id}?topic=${one.id}`);
    const side = await besideTalk();
    await within(side).findByText(/git tag/);
    expect(foot.textContent).not.toContain("git tag");
    expect(side.textContent).not.toContain("bun run deploy");

    fireEvent.click(within(foot).getByRole("button", { name: /^허용/ }));
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "POST")
          .map((call) => call.path),
      ).toEqual([answer.slice("POST ".length)]),
    );
  });
});

describe("여러 스레드가 함께 기다릴 때", () => {
  const cards = (foot: HTMLElement) =>
    [...foot.querySelectorAll("li[data-request]:not([hidden])")].map((card) =>
      card.getAttribute("data-request"),
    );
  const next = (foot: HTMLElement) =>
    within(foot).getByRole("button", { name: "다음 요청" });

  test("요청이 몇이든 카드는 하나이고, 넘겨서 모든 요청에 닿는다", async () => {
    const names = ["하나", "둘", "셋", "넷"];
    const threads = names.map((name) => thread(name, { group: "waiting" }));
    const asks = threads.map((_, index) => [
      command(`req_${index}`, `run ${index}`),
      // One thread asks for two things.
      ...(index === 1 ? [command("req_1b", "run 1b")] : []),
    ]);
    renderAt(`/dm/${AGENT.id}`, {
      ...server(threads),
      ...Object.assign(
        {},
        ...threads.map((one, index) =>
          workOf(one, { asks: asks[index] ?? [] }),
        ),
      ),
    });
    const foot = await talkFoot();
    await within(foot).findByText("기다리는 요청 5개");
    fireEvent.click(within(foot).getByRole("button", { name: "이전 요청" }));
    const seen = new Set<string>();
    for (const _ of [1, 2, 3, 4, 5]) {
      const [card, ...more] = cards(foot);
      expect(more).toEqual([]);
      seen.add(String(card));
      const at = Number(String(card).match(/\d/)?.[0]);
      // Each stands with the thread it is of, and no other.
      expect(
        within(foot)
          .getAllByRole("link", { name: /^스레드 열기/ })
          .map((link) => link.getAttribute("aria-label")),
      ).toEqual([`스레드 열기: ${names[at]}`]);
      fireEvent.click(next(foot));
    }
    expect(seen).toEqual(
      new Set(["req_0", "req_1", "req_1b", "req_2", "req_3"]),
    );
  });

  test("가장 오래 기다린 요청부터 서고, 넘겨서 답해도 남은 것 가운데 가장 오래된 것이 선다", async () => {
    const minutes = [30, 10, 40, 20];
    const threads = minutes.map((_, index) =>
      thread(`일 ${index}`, { group: "waiting" }),
    );
    const waiting = new Set(minutes.map((_, index) => `req_${index}`));
    renderAt(`/dm/${AGENT.id}`, {
      ...server(threads),
      ...Object.assign(
        {},
        ...threads.map((one, index): Routes => {
          const id = `req_${index}`;
          const asked = {
            ...command(id, `run ${index}`),
            created_at: at(minutes[index] ?? 0),
          };
          return {
            ...workOf(one, { asks: [asked] }),
            // The oldest is the last to be read.
            [`GET /v1/sessions/${sessionOf(one)}/pending-requests`]:
              async () => {
                if (index === 1)
                  await new Promise((resolve) => setTimeout(resolve, 60));
                return json(200, {
                  answerable: true,
                  items: waiting.has(id) ? [asked] : [],
                });
              },
            [`POST /v1/sessions/${sessionOf(one)}/answers`]: () => {
              waiting.delete(id);
              return json(202, {
                receipt_id: crypto.randomUUID(),
                receipt_status: "accepted",
              });
            },
          };
        }),
      ),
    });
    const foot = await talkFoot();
    await within(foot).findByText("기다리는 요청 4개");
    expect(cards(foot)).toEqual(["req_1"]);

    // The newest of them, answered out of turn.
    for (const _ of [1, 2, 3]) fireEvent.click(next(foot));
    expect(cards(foot)).toEqual(["req_2"]);
    for (const then of ["req_1", "req_3", "req_0"]) {
      fireEvent.click(within(foot).getByRole("button", { name: /^허용/ }));
      await waitFor(() => expect(cards(foot)).toEqual([then]));
    }
  });

  test("답하면 다른 스레드의 요청이 그 자리에 오고 초점도 거기로 가며, 거절된 답의 요청은 그 까닭과 함께 돌아온다", async () => {
    const [one, other] = [
      thread("하나", { group: "waiting" }),
      thread("둘", { group: "waiting" }),
    ];
    const waiting = new Set(["req_1", "req_2"]);
    const refusing = new Set<string>();
    let settles: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    const work = (of: DmThread, id: string): Routes => ({
      ...workOf(of, { asks: [command(id, `run ${id}`)] }),
      [`GET /v1/sessions/${sessionOf(of)}/pending-requests`]: () =>
        json(200, {
          answerable: true,
          items: waiting.has(id) ? [command(id, `run ${id}`)] : [],
        }),
      [`POST /v1/sessions/${sessionOf(of)}/answers`]: async () => {
        if (refusing.has(id))
          return apiError(409, "REQUEST_STALE", "stale", false);
        waiting.delete(id);
        await settles?.promise;
        return json(202, {
          receipt_id: crypto.randomUUID(),
          receipt_status: "accepted",
        });
      },
    });
    renderAt(`/dm/${AGENT.id}`, {
      ...server([one, other]),
      ...work(one, "req_1"),
      ...work(other, "req_2"),
    });
    const foot = await talkFoot();
    await within(foot).findByText("기다리는 요청 2개");
    const answer = async (id: string) => {
      const allow = within(foot).getByRole("button", { name: /^허용/ });
      expect(cards(foot)).toEqual([id]);
      allow.focus();
      fireEvent.click(allow);
    };
    const first = String(cards(foot)[0]);
    const second = first === "req_1" ? "req_2" : "req_1";

    refusing.add(first);
    await answer(first);
    expect((await refusalNote()).textContent).toContain(
      "이 요청은 더 이상 유효하지 않습니다",
    );
    expect(cards(foot)).toEqual([first]);

    refusing.clear();
    await answer(first);
    await waitFor(() => {
      expect(cards(foot)).toEqual([second]);
      expect(
        document.activeElement
          ?.closest("li[data-request]")
          ?.getAttribute("data-request"),
      ).toBe(second);
    });

    // While an answer is on its way its request stays, whatever the reads say.
    settles = Promise.withResolvers<void>();
    await answer(second);
    await waitFor(() => expect(waiting.has(second)).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cards(foot)).toEqual([second]);
    settles.resolve();
    // With the last one answered nothing is left over the message box.
    await waitFor(() => {
      expect(cards(foot)).toEqual([]);
      expect(document.activeElement?.tagName).toBe("TEXTAREA");
    });
    expect(foot.querySelector("[data-slot=request-pages]") === null).toBe(true);
  });
});

describe("나만의 끝난 스레드", () => {
  const around = (old: DmThread, over: object = {}) => ({
    [`GET /v1/sessions/${sessionOf(old)}/conversation`]: () =>
      json(
        200,
        readSessionConversationResponseSchema.parse({
          conversation: {
            id: crypto.randomUUID(),
            kind: "dm",
            agent_id: AGENT.id,
            topic_id: old.id,
            team: null,
            channel: null,
          },
          continues: null,
          continued_by: null,
          going_on: {
            refused: null,
            giver_session_id: null,
            not_carried: null,
          },
          ...over,
        }),
      ),
  });
  const closed = { status: "stopped", admission_state: "closed" };

  test("이어 쓸 수 있는지 읽지 못하면 그렇다고 말하고, 다시 읽으면 글 칸이 선다", async () => {
    const old = thread("결제 테스트 고치기");
    const path = `GET /v1/sessions/${sessionOf(old)}/conversation`;
    const reads = around(old);
    let down = true;
    renderAt(`/dm/${AGENT.id}?topic=${old.id}`, {
      ...server([old]),
      ...workOf(old, { turns: ["고쳐 주세요"], over: closed }),
      [path]: () =>
        down
          ? apiError(500, "INTERNAL", "down", false)
          : (reads[path] as () => Response)(),
    });
    const foot = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        "section [data-slot=chat-foot], [role=region] [data-slot=chat-foot]",
      );
      if (found === null) throw new Error("no foot of the thread");
      return found;
    });
    const again = await within(foot).findByRole("button", {
      name: "다시 시도",
    });
    expect(within(foot).queryAllByRole("textbox").length).toBe(0);
    down = false;
    fireEvent.click(again);
    await within(foot).findByRole("textbox");
  });

  test("쓰고 보내면 나만의 새 스레드가 열린다", async () => {
    const old = thread("결제 테스트 고치기");
    const next = thread("환불 테스트");
    const { api, history } = renderAt(`/dm/${AGENT.id}?topic=${old.id}`, {
      ...server([old, next]),
      ...workOf(old, { turns: ["고쳐 주세요"], over: closed }),
      ...around(old),
      ...workOf(next, { turns: ["환불도요"] }),
      ...around(next),
      [`POST /v1/sessions/${sessionOf(old)}/continue`]: () =>
        json(202, {
          session_id: sessionOf(next),
          turn_id: "1",
          receipt_id: RECEIPT_ID,
          created: true,
          not_carried: null,
        }),
    });
    const side = await besideTalk();
    await within(side).findByText(dmTalkKo["dm.talk.ended.opens"]);
    fireEvent.change(within(side).getByRole("textbox"), {
      target: { value: "환불도요" },
    });
    fireEvent.click(within(side).getByRole("button", { name: "보내기" }));
    await waitFor(() =>
      expect(history.location.pathname + history.location.search).toBe(
        `/dm/${AGENT.id}?topic=${next.id}`,
      ),
    );
    expect(
      api.calls
        .filter(({ method }) => method === "POST")
        .map(({ body }) => body),
    ).toEqual([{ message: "환불도요" }]);
  });
});

describe("세션의 주소", () => {
  const conversation = { parent_conversation_id: crypto.randomUUID() };

  test("내 대화에서 시작한 일은 그 대화의 스레드로 열리고, 탭을 고른 주소는 세션 화면에 남는다", async () => {
    const work = thread("결제 테스트 고치기");
    const routes = {
      ...server([work]),
      ...workOf(work, { turns: ["고쳐 주세요"], over: conversation }),
    };
    const { history } = renderAt(`/sessions/${sessionOf(work)}`, routes);
    await waitFor(() =>
      expect(history.location.pathname + history.location.search).toBe(
        `/dm/${AGENT.id}?topic=${work.id}`,
      ),
    );
    document.body.innerHTML = "";

    const stays = renderAt(`/sessions/${sessionOf(work)}?tab=activity`, routes);
    await screen.findAllByText("결제 테스트 고치기");
    expect(stays.history.location.pathname).toBe(
      `/sessions/${sessionOf(work)}`,
    );
  });

  test("요청 하나로 온 링크는 스레드로 열려도 그 요청을 먼저 보인다", async () => {
    const work = thread("결제 테스트 고치기", { group: "waiting" });
    renderAt(`/sessions/${sessionOf(work)}#request=req_2`, {
      ...server([work]),
      ...workOf(work, {
        turns: ["고쳐 주세요"],
        asks: [command("req_1", "git tag"), command("req_2", "bun run deploy")],
        over: conversation,
      }),
    });
    const side = await besideTalk();
    await within(side).findByText(/bun run deploy/);
    expect(side.textContent).not.toContain("git tag");
  });

  test("내 대화에 그 스레드가 없으면 세션 화면으로 열린다", async () => {
    const work = thread("채널에서 시작한 일");
    const { api, history } = renderAt(`/sessions/${sessionOf(work)}`, {
      ...server([]),
      ...workOf(work, { turns: ["고쳐 주세요"], over: conversation }),
    });
    await screen.findAllByText("채널에서 시작한 일");
    expect(
      api.calls.some(
        (call) => call.search === `?session_id=${sessionOf(work)}`,
      ),
    ).toBe(true);
    expect(history.location.pathname).toBe(`/sessions/${sessionOf(work)}`);
    expect(
      screen.queryByText(dmTalkKo["dm.talk.notFound.title"]) === null,
    ).toBe(true);
  });
});
