import { beforeEach, describe, expect, test } from "bun:test";
import type { SessionDetail, SessionProgress } from "@werft-ai/contracts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, fireEvent } = await appHarness();

const SESSION_ID = "0a000000-0000-4000-8000-0000000000f1";
const AT = "2026-12-08T00:00:00.000Z";
const SEEN = "ap.session-seen";
const NOW_LINE = "세 번 모두 실패한 웹훅을 버릴지 모아 둘지만 남았어요.";
const PROGRESS: SessionProgress = {
  now: NOW_LINE,
  updated_at: AT,
  waits_for: "question",
  waits_on_name: "김도현",
  slack_url:
    "https://slack.com/archives/C0PAY/p900000200?thread_ts=900.000100&cid=C0PAY",
};
const QUESTION = {
  request_id: "req_1",
  kind: "question",
  created_at: AT,
  expires_at: "2099-01-01T00:00:00.000Z",
  turn_id: "1",
  attempt_id: "attempt-1",
  state: "waiting",
  questions: [
    {
      question_id: "q0",
      prompt: "버릴까요, 모아 둘까요?",
      multi_select: false,
      allow_free_text: true,
      options: [
        { option_id: "o0", label: "버리기" },
        { option_id: "o1", label: "모아 두기" },
      ],
    },
  ],
};

function detail(patch: Partial<SessionDetail>) {
  return {
    id: SESSION_ID,
    revision: 1,
    admission_state: "active",
    status: "needs_input",
    runtime: null,
    repository_id: "demo",
    current_turn_id: "1",
    queued_turn_count: 0,
    model: null,
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 1,
    attention: null,
    agent: {
      id: AGENT_ID,
      name: "배포 지기",
      settings_label: null,
      settings_is_active: true,
    },
    durability: {
      last_transcript_persisted_at: AT,
      checkpoint_committed_at: AT,
      checkpoint_revision: null,
      last_completed_turn_id: null,
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    progress: PROGRESS,
    ...patch,
  } as SessionDetail;
}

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

const open = (
  patch: Partial<SessionDetail> = {},
  { answerable = true, items = [QUESTION] as unknown[], hash = "" } = {},
) =>
  renderAt(`/sessions/${SESSION_ID}${hash}`, {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail(patch)),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable, items }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: quietStream,
  });

const seenAgo = (ms: number) =>
  localStorage.setItem(SEEN, JSON.stringify({ [SESSION_ID]: Date.now() - ms }));
const MINUTE = 60_000;
const panel = () => screen.findByRole("region", { name: "진행 상황" });

describe("세션 화면: 오래 비웠다가 열었을 때", () => {
  beforeEach(() => localStorage.removeItem(SEEN));

  test("입력칸 위에 에이전트의 지금과 누구를 기다리는지 보이고, 내가 답할 질문은 그 아래 요청 상자에 한 번 있다", async () => {
    seenAgo(5 * 60 * MINUTE);
    open();
    const region = await panel();
    const box = within(region);
    expect(box.getByText(NOW_LINE)).toBeTruthy();
    expect(box.getByText("김도현 님 답 기다림")).toBeTruthy();
    expect(
      box.getByRole("link", { name: /진행 글 보기/ }).getAttribute("href"),
    ).toBe(PROGRESS.slack_url);
    const answer = await screen.findByText("모아 두기");
    expect(screen.getAllByText("모아 두기")).toHaveLength(1);
    expect(region.contains(answer)).toBe(false);
    expect(
      region.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("접으면 제목만 남고 요청은 그대로 보이며, 누르면 다시 펼친다", async () => {
    open();
    const region = await panel();
    const box = within(region);
    await screen.findByText("모아 두기");
    const fold = box.getByRole("button", { name: "접기" });
    const id = fold.getAttribute("aria-controls") ?? "";
    const body = () => document.getElementById(id);
    fireEvent.click(fold);
    expect(body()?.className).toBe("hidden");
    expect(screen.getByText("모아 두기")).toBeTruthy();
    fireEvent.click(fold);
    expect(body()?.className).not.toBe("hidden");
  });

  const NONE: [string, number, Partial<SessionDetail>][] = [
    ["방금 본 세션", 30 * MINUTE, {}],
    ["적은 말이 없는 세션", 5 * 60 * MINUTE, { progress: null }],
    [
      "쉬는 세션",
      5 * 60 * MINUTE,
      {
        status: "idle",
        pending_request_count: 0,
        progress: { ...PROGRESS, waits_for: null, waits_on_name: null },
      },
    ],
  ];
  test.each(NONE)("%s에는 칸이 없다", async (_name, ago, patch) => {
    seenAgo(ago);
    open(patch);
    await screen.findByText("모아 두기");
    expect(screen.queryByRole("region", { name: "진행 상황" })).toBeNull();
  });

  test("답할 수 없는 사람에게는 질문을 그 칸에 두지 않는다", async () => {
    open({}, { answerable: false });
    const region = await panel();
    await screen.findByText("모아 두기");
    expect(within(region).queryByText("모아 두기")).toBeNull();
  });

  test("이 브라우저가 본 때를 적어 둔다", async () => {
    open();
    await panel();
    await waitFor(() =>
      expect(localStorage.getItem(SEEN)).toContain(SESSION_ID),
    );
  });
});

describe("세션 화면: 요청 하나로 온 링크", () => {
  const [asked] = QUESTION.questions;
  const items = [
    QUESTION,
    {
      ...QUESTION,
      request_id: "req/2",
      questions: [{ ...asked, prompt: "언제 배포할까요?" }],
    },
  ];

  test("기다리는 요청이 여럿이면 링크가 가리킨 요청이 먼저 보인다", async () => {
    open({}, { items, hash: `#request=${encodeURIComponent("req/2")}` });
    expect(await screen.findByText("언제 배포할까요?")).toBeTruthy();
    expect(screen.queryAllByText("버릴까요, 모아 둘까요?")).toHaveLength(0);
  });

  test("링크가 가리킨 요청이 끝났으면 기다리는 첫 요청이 보인다", async () => {
    open({}, { items, hash: "#request=gone" });
    expect(await screen.findByText("버릴까요, 모아 둘까요?")).toBeTruthy();
    expect(screen.queryAllByText("언제 배포할까요?")).toHaveLength(0);
  });
});
