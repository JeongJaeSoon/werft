import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  HandoffMessageView,
  HandoffView,
  ListSessionHandoffsResponse,
  SessionDetail,
  SessionUsageResponse,
  TurnSummary,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { sessionCommand } from "../test-support/session-parts.ts";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();

const SESSION_ID = randomUUID();
const GIVER_ID = randomUUID();
const REVIEW_ID = randomUUID();
const DOCS_ID = randomUUID();
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 17, 5, minute)).toISOString();

function detail(id: string, extra: Partial<SessionDetail> = {}) {
  return {
    id,
    title: "3.21 릴리스 준비",
    revision: 4,
    admission_state: "active",
    status: "idle",
    runtime: null,
    repository_id: "demo",
    current_turn_id: null,
    queued_turn_count: 0,
    model: null,
    last_event_at: at(0),
    created_at: at(0),
    updated_at: at(0),
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 0,
    attention: null,
    available_actions: ["pause", "terminate"],
    agent: {
      id: AGENT_ID,
      name: "배포 도우미",
      settings_label: null,
      settings_is_active: true,
    },
    durability: {
      last_transcript_persisted_at: at(0),
      checkpoint_committed_at: null,
      checkpoint_revision: null,
      last_completed_turn_id: null,
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    ...extra,
  } as SessionDetail;
}

const message = (
  kind: HandoffMessageView["kind"],
  minute: number,
  text: string | null,
): HandoffMessageView => ({
  id: randomUUID(),
  kind,
  text,
  created_at: at(minute),
});

function handoff(extra: Partial<HandoffView> = {}): HandoffView {
  const messages = [message("request", 1, "PR 1234를 리뷰해 주세요.")];
  return {
    id: randomUUID(),
    state: "working",
    end_reason: null,
    readable: true,
    title: "PR 1234 리뷰",
    giver: {
      agent_id: AGENT_ID,
      name: "배포 도우미",
      session_id: SESSION_ID,
      session_title: "3.21 릴리스 준비",
      turn_id: "1",
    },
    receiver: {
      agent_id: randomUUID(),
      name: "리뷰 도우미",
      session: { id: REVIEW_ID, status: "running", cost_usd: "0.410000" },
    },
    created_at: at(1),
    ended_at: null,
    message_count: (extra.messages ?? messages)?.length ?? 1,
    messages,
    ...extra,
  } as HandoffView;
}

const done = () =>
  handoff({
    state: "ended",
    end_reason: "done",
    ended_at: at(8),
    receiver: {
      agent_id: randomUUID(),
      name: "리뷰 도우미",
      session: { id: REVIEW_ID, status: "stopped", cost_usd: "0.410000" },
    } as HandoffView["receiver"],
    messages: [
      message("request", 1, "PR 1234를 리뷰해 주세요."),
      message("result", 8, "고칠 곳이 **2건**입니다."),
    ],
  });

const docs = (extra: Partial<HandoffView> = {}) =>
  handoff({
    title: "릴리스 노트 초안",
    receiver: {
      agent_id: randomUUID(),
      name: "문서 지기",
      session: { id: DOCS_ID, status: "running", cost_usd: "0.370000" },
    } as HandoffView["receiver"],
    messages: [message("request", 2, "초안을 써 주세요.")],
    ...extra,
  });

const turn = (
  id: string,
  minute: number,
  words: string,
  byAgent = false,
): TurnSummary =>
  ({
    turn_id: id,
    message: words,
    session_id: SESSION_ID,
    status: "completed",
    checkpoint_revision: null,
    created_at: at(minute),
    started_at: at(minute),
    ended_at: at(minute),
    created_by: { user_id: randomUUID(), display_name: "정서윤" },
    requester: {
      kind: "user",
      id: "u",
      auth_method: null,
      carried: false,
      ...(byAgent ? { by_agent: true } : {}),
    },
    routine: null,
    terminal_reason: null,
  }) as unknown as TurnSummary;

/** A stream that sends nothing and stays open. */
function quietStream(request: Request) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      request.signal.addEventListener("abort", () =>
        controller.error(new DOMException("aborted", "AbortError")),
      );
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

function open(
  handoffs: Partial<ListSessionHandoffsResponse> | null,
  {
    session = {},
    turns = [turn("1", 0, "릴리스를 준비해 주세요")],
    path = "",
    routes = {},
    locale = "ko",
  }: {
    locale?: "ko" | "en" | "ja";
    session?: Partial<SessionDetail>;
    turns?: TurnSummary[];
    path?: string;
    routes?: Record<string, (request: Request) => Response | Promise<Response>>;
  } = {},
) {
  const own = `/v1/sessions/${SESSION_ID}`;
  const answers = {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${own}`]: () => json(200, detail(SESSION_ID, session)),
    [`GET ${own}/turns`]: () => json(200, { items: turns, next_cursor: null }),
    [`GET ${own}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET ${own}/events`]: quietStream,
    ...(handoffs === null
      ? {}
      : {
          [`GET ${own}/handoffs`]: () =>
            json(200, {
              session_id: SESSION_ID,
              received: null,
              given: [],
              ...handoffs,
            }),
        }),
    ...routes,
  };
  return renderAt(`/sessions/${SESSION_ID}${path}`, answers, locale);
}

const line = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      "[data-slot=session-handed]",
    );
    if (!found) throw new Error("no line of what was handed on");
    return found;
  });

const tabs = () =>
  within(screen.getByRole("tablist", { name: "세션 정보" })).getAllByRole(
    "tab",
  );

const selected = () =>
  tabs().find((tab) => tab.getAttribute("aria-selected") === "true");

describe("the session that handed work on", () => {
  test("one line names who is still awaited and opens to what was said", async () => {
    open({ given: [done(), docs()] });
    const handed = await line();
    expect(handed.dataset.standing).toBe("waiting");
    const summary = handed.querySelector("summary");
    expect(summary?.textContent).toBe(
      "문서 지기의 답을 기다리는 중 · 메시지 3개",
    );
    expect(handed.textContent).not.toContain("PR 1234를");
    if (summary) await (await setupUser()).click(summary);
    await waitFor(() =>
      expect(handed.textContent).toContain("PR 1234를 리뷰해 주세요."),
    );
    const said = [...handed.querySelectorAll<HTMLElement>("[data-side]")];
    expect(said.map((one) => one.dataset.side)).toEqual([
      "other",
      "other",
      "other",
    ]);
    // Among several agents, a request names whom it asks.
    expect(said[0]?.textContent).toContain("배포 도우미 → 리뷰 도우미");
    expect(said[2]?.querySelector("strong")?.textContent).toBe("2건");
    expect(
      within(handed)
        .getByRole("link", { name: "리뷰 도우미 세션 보기" })
        .getAttribute("href"),
    ).toBe(`/sessions/${REVIEW_ID}`);
  });

  test("says it is done once all are, and how many there were", async () => {
    open({
      given: [
        done(),
        docs({ state: "ended", end_reason: "done", ended_at: at(9) }),
      ],
    });
    const handed = await line();
    expect(handed.dataset.standing).toBe("done");
    expect(handed.querySelector("summary")?.textContent).toBe(
      "에이전트 둘에게 맡긴 일 끝남 · 메시지 3개",
    );
  });

  test.each([
    ["ko", "에이전트 둘에게 맡긴 일 끝남 · 1개는 하지 못함 · 메시지 3개"],
    ["en", "Work handed to 2 agents is over · 1 not done · 3 messages"],
    ["ja", "2つのエージェントへの依頼が終了 · 1件は未完了 · メッセージ 3件"],
  ] as const)(
    "says how many of several were not done: %s",
    async (locale, words) => {
      const refused = docs({
        state: "ended",
        end_reason: "stopped",
        ended_at: at(9),
      });
      open({ given: [done(), refused] }, { locale });
      expect((await line()).querySelector("summary")?.textContent).toBe(words);
    },
  );

  test.each([
    ["ko", "문서 지기에게 맡긴 일이 사람의 답을 기다리는 중 · 메시지 2개"],
    ["en", "Work handed to 문서 지기 waits for a person · 2 messages"],
    ["ja", "문서 지기に依頼した作業が人の回答を待っています · メッセージ 2件"],
  ] as const)(
    "names the work that waits for a person, also to one who may not see its session: %s",
    async (locale, words) => {
      const waits = docs({
        waits_for_person: true,
        readable: false,
        title: null,
        messages: null,
        message_count: 1,
        receiver: {
          agent_id: randomUUID(),
          name: "문서 지기",
          session: null,
        } as HandoffView["receiver"],
      });
      open({ given: [handoff(), waits] }, { locale });
      expect((await line()).querySelector("summary")?.textContent).toBe(words);
      const row = document.querySelectorAll(
        "[data-slot=session-handoffs] li [data-slot=handoff-standing]",
      )[1];
      expect(row?.textContent).toBe(
        { ko: "답변 대기", en: "Waiting for an answer", ja: "回答待ち" }[
          locale
        ],
      );
    },
  );

  test.each([
    ["no_budget", "남은 예산이 없어"],
    ["budget_too_small", "한 번 부르기에는 모자라"],
    ["budget_held", "다른 일이 남은 예산을 잡아 두고"],
    ["session_limit", "정해진 한도에 닿아"],
    ["unknown_price", "모델의 단가를 알 수 없어"],
  ] as const)("says why one was not done: %s", async (end_reason, words) => {
    open({
      given: [
        handoff({
          state: "ended",
          end_reason,
          ended_at: at(1),
          receiver: {
            agent_id: randomUUID(),
            name: "리뷰 도우미",
            session: null,
          } as HandoffView["receiver"],
        }),
      ],
    });
    const handed = await line();
    const summary = handed.querySelector("summary");
    expect(summary?.textContent).toContain(
      "리뷰 도우미에게 맡긴 일을 하지 못함",
    );
    if (summary) await (await setupUser()).click(summary);
    await waitFor(() => expect(handed.textContent).toContain(words));
  });

  test.each([
    [
      "ko",
      "다섯으로 나눠서 하는 중 · 1개 마침, 1개 실패, 1개 멈춤, 1개 진행 중, 1개 차례를 기다림",
    ],
    [
      "en",
      "Doing the work in five pieces · 1 done, 1 failed, 1 stopped, 1 in progress, 1 waiting in line",
    ],
    [
      "ja",
      "5つに分けて進めています · 1件完了、1件失敗、1件停止、1件進行中、1件は順番待ち",
    ],
  ] as const)(
    "counts the pieces of work it split, as the thread's line does: %s",
    async (locale, words) => {
      const piece = (title: string, extra: Partial<HandoffView> = {}) =>
        handoff({ title, piece: { queued: false }, ...extra });
      const over = (end_reason: HandoffView["end_reason"]) => ({
        state: "ended" as const,
        end_reason,
        ended_at: at(9),
      });
      open(
        {
          given: [
            piece("결제 서버", over("done")),
            piece("웹", over("failed")),
            piece("모바일 앱", over("stopped")),
            piece("관리 화면"),
            piece("문서", { piece: { queued: true } }),
          ],
        },
        { locale },
      );
      const handed = await line();
      const summary = handed.querySelector("summary");
      expect(summary?.textContent).toBe(words);
      if (summary) await (await setupUser()).click(summary);
      await waitFor(() => expect(handed.textContent).toContain("모바일 앱"));
    },
  );

  test("tells whoever may not see the other session only who and how often", async () => {
    open({
      given: [
        handoff({
          readable: false,
          title: null,
          messages: null,
          message_count: 4,
          receiver: {
            agent_id: randomUUID(),
            name: "리뷰 도우미",
            session: null,
          } as HandoffView["receiver"],
        }),
      ],
    });
    const handed = await line();
    const summary = handed.querySelector("summary");
    expect(summary?.textContent).toBe(
      "리뷰 도우미의 답을 기다리는 중 · 메시지 4개",
    );
    if (summary) await (await setupUser()).click(summary);
    await waitFor(() =>
      expect(handed.textContent).toContain(
        "리뷰 도우미의 세션을 볼 수 있는 사람만",
      ),
    );
    expect(handed.querySelectorAll("[data-side]")).toHaveLength(0);
    const row = document.querySelector("[data-slot=session-handoffs] li");
    expect(row?.textContent).toContain("볼 수 없는 세션");
    expect(row?.querySelector("a")).toBeNull();
  });

  test("counts each agent the reader is not told of, and names none", async () => {
    const hidden = () =>
      handoff({
        readable: false,
        title: null,
        messages: null,
        message_count: 1,
        receiver: {
          agent_id: null,
          name: null,
          agent_hidden: true,
          session: null,
        },
      });
    open({ given: [hidden(), hidden()] });
    const handed = await line();
    const summary = handed.querySelector("summary");
    expect(summary?.textContent).toBe(
      "에이전트 둘의 답을 기다리는 중 · 메시지 2개",
    );
    if (summary) await (await setupUser()).click(summary);
    await waitFor(() =>
      expect(handed.textContent).toContain(
        "에이전트의 세션을 볼 수 있는 사람만",
      ),
    );
  });

  test("lists it in the first tab, open at first, with what it cost beside the session's own", async () => {
    open(
      { given: [done(), docs()] },
      {
        routes: {
          [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
            json(200, {
              session_id: SESSION_ID,
              period: "session_lifetime",
              refreshed_at: at(9),
              cost: {
                amount_usd: "0.32",
                kind: "estimated",
                source: "provider_usage",
                completeness_scope: "turn_reports",
                complete: true,
                reported_turn_count: 1,
                unreported_turn_count: 0,
                open_turn_count: 0,
                estimated_call_count: 0,
              },
              cost_limit_usd: null,
              token_count: 10,
              token_limit: null,
              unknown_price: { call_count: 0, token_count: 0 },
              budget_exceeded: false,
              queued_input_count: 0,
              opening_turn: null,
            } satisfies SessionUsageResponse),
        },
      },
    );
    await line();
    expect(tabs()[0]?.textContent).toContain("맡긴 일");
    expect(selected()).toBe(tabs()[0]);
    const rows = [
      ...document.querySelectorAll("[data-slot=session-handoffs] li"),
    ];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("PR 1234 리뷰");
    expect(rows[0]?.textContent).toContain("리뷰 도우미 · 7분 · $0.41");
    expect(rows[0]?.textContent).toContain("마침");
    expect(rows[0]?.querySelector("a")?.getAttribute("href")).toBe(
      `/sessions/${REVIEW_ID}`,
    );
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=session-progress]")?.textContent,
      ).toContain("$0.32 · 맡긴 일 $0.78"),
    );
  });

  test("reads as every list says it, and its line tells what is awaited", async () => {
    for (const [given, standing] of [
      [docs(), "waiting"],
      [docs({ state: "held" }), "held"],
    ] as const) {
      open({ given: [given] });
      expect((await line()).dataset.standing).toBe(standing);
      const title = await screen.findByRole("heading", { level: 1 });
      const head = title.closest("header")?.textContent;
      expect(head).toContain("쉬는 중");
      cleanup();
    }
  });

  test("the outputs stay a press away, and the address opens on them", async () => {
    const { history } = open({ given: [docs()] });
    await line();
    const outputs = tabs()[1];
    if (outputs) await (await setupUser()).click(outputs);
    await waitFor(() => expect(selected()?.textContent).toContain("결과물"));
    expect(history.location.search).toBe("?tab=outputs");
  });

  test("work handed on while it is read does not turn the tab", async () => {
    let reads = 0;
    open(null, {
      routes: {
        [`GET /v1/sessions/${SESSION_ID}/handoffs`]: () =>
          json(200, {
            session_id: SESSION_ID,
            received: null,
            given: ++reads === 1 ? [] : [docs()],
          }),
      },
    });
    await waitFor(() => expect(reads).toBe(1));
    await screen.findAllByText("릴리스를 준비해 주세요");
    // The window coming back into view reads again.
    window.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(tabs()).toHaveLength(4));
    expect(selected()?.textContent).toContain("결과물");
  });

  test("stops only the work that goes on, each at the revision it stands at", async () => {
    const stopped: unknown[] = [];
    open(
      { given: [done(), docs()] },
      {
        routes: {
          [`GET /v1/sessions/${DOCS_ID}`]: () =>
            json(200, detail(DOCS_ID, { revision: 12 })),
          [`POST /v1/sessions/${DOCS_ID}/terminate`]: async (request) => {
            stopped.push(await request.json());
            return json(202, {
              receipt_id: randomUUID(),
              receipt_status: "accepted",
              external_effects_reverted: false,
            });
          },
        },
      },
    );
    await line();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "맡긴 일만 멈추기" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      within(dialog).getByRole("button", { name: "맡긴 일만 멈추기" }),
    );
    await screen.findByText("맡긴 일을 멈추도록 요청했습니다.");
    expect(stopped).toEqual([
      { expected_revision: 12, expected_admission_state: "active" },
    ]);
  });

  test("offers no stop to one who may not stop the session, nor once all ended", async () => {
    open({ given: [docs()] }, { session: { available_actions: [] } });
    await line();
    expect(
      screen.queryByRole("button", { name: "맡긴 일만 멈추기" }),
    ).toBeNull();
  });

  test("ending the session says that the work it handed on stops too", async () => {
    open({ given: [docs()] });
    await line();
    await (await setupUser()).click(await sessionCommand("세션 종료"));
    expect((await screen.findByRole("alertdialog")).textContent).toContain(
      "맡긴 일도 함께 멈춥니다.",
    );
  });

  test("without any, the screen is as it was", async () => {
    open({}, { path: "?tab=handoffs" });
    await screen.findAllByText("릴리스를 준비해 주세요");
    expect(document.querySelector("[data-slot=session-handed]")).toBeNull();
    expect(tabs()).toHaveLength(3);
    expect(selected()?.textContent).toContain("결과물");
  });
});

describe("the session that was handed work", () => {
  const received = handoff({
    giver: {
      agent_id: randomUUID(),
      name: "배포 도우미",
      session_id: GIVER_ID,
      session_title: "3.21 릴리스 준비",
      turn_id: "1",
    } as HandoffView["giver"],
    messages: [
      message("request", 1, "PR 1234를 리뷰해 주세요."),
      message("question", 3, "어느 브랜치인가요?"),
    ],
  });
  const byAgent = [turn("1", 1, "<handoff>전달용 글</handoff>", true)];

  test("draws the request on the left as its giver's and takes no message from a person", async () => {
    open({ received }, { turns: byAgent });
    const asked = await screen.findByText("PR 1234를 리뷰해 주세요.");
    const bubble = asked.closest<HTMLElement>("[data-side]");
    expect(bubble?.dataset.side).toBe("other");
    expect(bubble?.textContent).toContain("배포 도우미");
    expect(
      screen.getByText("어느 브랜치인가요?").closest<HTMLElement>("[data-side]")
        ?.dataset.side,
    ).toBe("other");
    // What the platform wrote around the request is for the agent.
    expect(document.body.textContent).not.toContain("전달용 글");

    const closed = document.querySelector<HTMLElement>(
      "[data-slot=session-handed-over]",
    );
    expect(closed?.textContent).toBe(
      "다른 에이전트가 맡긴 일입니다. 더 부탁할 것은 배포 도우미에게 말해 주세요.",
    );
    expect(closed?.querySelector("a")?.getAttribute("href")).toBe(
      `/sessions/${GIVER_ID}`,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("says who handed it over, where, and that those who see that see it", async () => {
    open({ received }, { turns: byAgent, path: "?tab=info" });
    await screen.findByText("PR 1234를 리뷰해 주세요.");
    expect(
      document.querySelector("[data-slot=session-meta]")?.textContent,
    ).toContain("맡긴 에이전트 배포 도우미");
    const info = document.querySelector<HTMLElement>(
      "[data-slot=session-info]",
    );
    expect(info?.textContent).toContain("맡긴 세션을 볼 수 있는 사람");
    expect(
      info
        ? within(info)
            .getByRole("link", { name: "3.21 릴리스 준비" })
            .getAttribute("href")
        : null,
    ).toBe(`/sessions/${GIVER_ID}`);
  });

  test.each([
    [
      "ko",
      "원래 세션 3.21 릴리스 준비",
      "나눠서 하는 일의 하나입니다. 더 부탁할 것은 3.21 릴리스 준비에 말해 주세요.",
    ],
    [
      "en",
      "Original session 3.21 릴리스 준비",
      "This is one piece of a larger job. Ask for anything more in 3.21 릴리스 준비.",
    ],
    [
      "ja",
      "元のセッション 3.21 릴리스 준비",
      "分けて進めている作業の一つです。追加の依頼は3.21 릴리스 준비に書いてください。",
    ],
  ] as const)(
    "a piece of split work leads to the session it came from: %s",
    async (locale, head, words) => {
      open(
        { received: { ...received, piece: { queued: false } } },
        { turns: byAgent, locale },
      );
      await screen.findByText("PR 1234를 리뷰해 주세요.");
      expect(
        document.querySelector("[data-slot=session-meta]")?.textContent,
      ).toContain(head);
      const closed = document.querySelector("[data-slot=session-handed-over]");
      expect(closed?.textContent).toBe(words);
      expect(closed?.querySelector("a")?.getAttribute("href")).toBe(
        `/sessions/${GIVER_ID}`,
      );
    },
  );

  test("a piece names no session to whoever may not see the one it came from", async () => {
    const giver = {
      ...received.giver,
      session_id: null,
      session_title: null,
      turn_id: null,
    };
    open(
      { received: { ...received, giver, piece: { queued: false } } },
      { turns: byAgent, path: "?tab=info" },
    );
    await screen.findByText("PR 1234를 리뷰해 주세요.");
    const closed = document.querySelector("[data-slot=session-handed-over]");
    expect(closed?.textContent).toBe("나눠서 하는 일의 하나입니다.");
    expect(document.body.textContent).not.toContain("원래 세션");
  });

  test("cut off, names what nobody could confirm and does not say that a message takes it on", async () => {
    const cut = { ...byAgent[0], status: "failed" } as TurnSummary;
    open(
      { received },
      {
        turns: [{ ...cut, terminal_reason: "worker_gone" }],
        session: {
          admission_state: "recovery_required",
          status: "idle",
          continues_from_save: {
            saved_at: at(1),
            waits: true,
            unconfirmed_work: [
              { kind: "tool", server: "tracker", tool: "create_issue" },
            ],
          },
        },
      },
    );
    const note = await waitFor(() => {
      const found = document.querySelector("[data-slot=session-from-save]");
      if (!found) throw new Error("nothing says it was cut off");
      return found;
    });
    await waitFor(() =>
      expect(note.textContent).toBe(
        "tracker의 create_issue 도구를 쓰던 중에 끊겼고, 그 일이 됐는지 확인하지 못했습니다.",
      ),
    );
  });

  test("cut off and gone back to its save, says no more than that it was cut off", async () => {
    const cut = { ...byAgent[0], status: "failed" } as TurnSummary;
    open(
      { received },
      {
        turns: [{ ...cut, terminal_reason: "worker_gone" }],
        session: {
          status: "idle",
          continues_from_save: {
            saved_at: at(1),
            waits: false,
            unconfirmed_work: [],
          },
        },
      },
    );
    await screen.findByText("PR 1234를 리뷰해 주세요.");
    await waitFor(() => expect(document.body.textContent).toContain("끊겼"));
    expect(document.querySelector("[data-slot=session-from-save]")).toBeNull();
  });

  test("before the handoff is read, names no person as its writer", async () => {
    open(null, { turns: byAgent });
    await waitFor(() =>
      expect(
        document.querySelector("[data-slot=session-inserted]"),
      ).not.toBeNull(),
    );
    expect(document.querySelector("[data-side=self]")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
