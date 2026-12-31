import { describe, expect, test } from "bun:test";
import {
  EGRESS_DENIAL_REASONS,
  type SessionDetail,
  type SessionRefusedAddress,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me } from "../test-support/fake-api.ts";
import { pacesOf } from "../test-support/paces.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { refusedTodo } from "./network-access-rules.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
const SESSION_ID = "0a000000-0000-4000-8000-0000000000b7";
const AT = "2026-12-02T00:00:00.000Z";
const ASKS = `/v1/agents/${AGENT_ID}/egress-allow-requests`;
const REFUSED = `/v1/sessions/${SESSION_ID}/refused-addresses`;
const SENTENCE = "허용되지 않아 열지 못했습니다";

const detail = {
  id: SESSION_ID,
  revision: 1,
  admission_state: "active",
  status: "idle",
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
  pending_request_count: 0,
  attention: null,
  egress_denials_readable: false,
  agent: {
    id: AGENT_ID,
    name: "결제 봇",
    settings_label: null,
    settings_is_active: true,
  },
  durability: {
    last_transcript_persisted_at: AT,
    checkpoint_committed_at: AT,
    checkpoint_revision: null,
    last_completed_turn_id: "1",
    last_checkpointed_turn_id: null,
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail;

const line = (
  over: Partial<SessionRefusedAddress> = {},
): SessionRefusedAddress => ({
  turn_id: "1",
  agent_id: AGENT_ID,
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
  action: "request",
  ...over,
});

const asked = (
  state: NonNullable<SessionRefusedAddress["request"]>["state"],
  reason: string | null = null,
) => ({ id: crypto.randomUUID(), state, reason });

/** The session's one turn, ended, with the answer the addresses go under. */
function open(
  items: () => readonly SessionRefusedAddress[],
  role: "member" | "owner" = "member",
) {
  const frames = [
    ["assistant", { type: "assistant", text: "문서를 열지 못했습니다." }],
    ["result", { type: "result", subtype: "success" }],
  ]
    .map(
      ([event, data], index) =>
        `id: ev_${index}\nevent: ${event}\ndata: ${JSON.stringify({
          schema_version: 1,
          session_id: SESSION_ID,
          turn_id: "1",
          attempt_id: null,
          occurred_at: AT,
          data,
        })}\n\n`,
    )
    .join("");
  return renderAt(`/sessions/${SESSION_ID}`, {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me(undefined, role)),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
      json(200, {
        items: [
          ...new Set(["1", ...items().map(({ turn_id }) => turn_id)]),
        ].map((turn_id) => ({
          turn_id,
          session_id: SESSION_ID,
          message: "문서를 읽어 줘",
          status: "completed",
          channel: "web",
          created_by: null,
          slack_permalink: null,
          terminal_reason: null,
          checkpoint_revision: null,
          created_at: AT,
          started_at: AT,
          ended_at: AT,
        })),
        next_cursor: null,
      }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: (request: Request) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(frames));
            request.signal.addEventListener("abort", () =>
              controller.error(new DOMException("aborted", "AbortError")),
            );
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    [`GET ${REFUSED}`]: () =>
      json(200, { items: items(), may_request_any: role === "owner" }),
    [`POST ${ASKS}`]: () =>
      json(200, {
        outcome: "created",
        request: {
          id: crypto.randomUUID(),
          host: "docs.example.com",
          port: 443,
          state: "open",
          agents: [],
          created_at: AT,
          decided_by: null,
          decided_at: null,
          scope: null,
          reason: null,
          last_returned: null,
        },
      }),
  });
}

const section = () => screen.findByRole("region", { name: "막힌 주소" });

describe("세션 화면: 답 아래의 막힌 주소", () => {
  test("시킨 사람은 답 아래에서 요청하고, 보낸 뒤에는 요청함으로 바뀐다", async () => {
    let request: SessionRefusedAddress["request"] = null;
    const { api } = open(() => [
      line(request ? { request, action: null } : {}),
    ]);
    const under = await section();
    expect(within(under).getByText("docs.example.com:443")).toBeTruthy();
    expect(within(under).getByText(SENTENCE)).toBeTruthy();
    const answer = screen.getByText("문서를 열지 못했습니다.");
    expect(
      answer.compareDocumentPosition(under) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const user = await setupUser();
    const button = { name: "docs.example.com:443 허용 요청" };
    await user.click(within(under).getByRole("button", button));
    request = asked("open");
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "요청" }));
    expect(await within(await section()).findByText("요청함")).toBeTruthy();
    expect(screen.queryAllByRole("button", button)).toHaveLength(0);
    expect(
      api.calls.find(({ method, path }) => method === "POST" && path === ASKS)
        ?.body,
    ).toEqual({ host: "docs.example.com", port: 443 });
  });

  test("열린 요청이 있는 동안만 다시 읽어, 오너가 거절하면 새로 읽지 않아도 바뀐다", async () => {
    let request = asked("open");
    const {
      services: { queryClient },
    } = open(() => [line({ request, action: null })]);
    const under = await section();
    expect(within(under).getByText("요청함")).toBeTruthy();
    const paces = () => pacesOf(queryClient, "by-turn");
    expect(paces()).toEqual([10_000]);

    request = asked("returned", "사내 문서로 하세요");
    // As the interval does.
    void queryClient.refetchQueries({
      predicate: ({ queryKey }) => queryKey.includes("by-turn"),
    });
    expect(await within(under).findByText("거절")).toBeTruthy();
    expect(within(under).getByText(/사내 문서로 하세요/)).toBeTruthy();
    expect(paces()).toEqual([false]);
  });

  test("다른 사람이 먼저 요청했으면 메모 없이 함께 요청한다", async () => {
    const { api } = open(() => [line({ request: asked("open") })]);
    const under = await section();
    expect(within(under).getByText("요청함")).toBeTruthy();
    const user = await setupUser();
    await user.click(
      within(under).getByRole("button", {
        name: "docs.example.com:443 허용 요청",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "요청" }));
    await waitFor(() =>
      expect(
        api.calls.some(
          ({ method, path }) => method === "POST" && path === ASKS,
        ),
      ).toBe(true),
    );
  });

  test("오너에게는 허용하기가 보인다", async () => {
    open(() => [line({ action: "allow", request: asked("open") })], "owner");
    const under = await section();
    expect(
      within(under).getByRole("button", {
        name: "docs.example.com:443 허용하기",
      }),
    ).toBeTruthy();
    expect(within(under).getByText("요청함")).toBeTruthy();
  });

  test.each([
    ["허용됨", { allowed: true, action: null }, 0],
    ["허용됨", { request: asked("allowed"), action: null }, 0],
    ["거절", { request: asked("returned", "사내 문서로 하세요") }, 1],
    ["담당 팀이 바뀌어 취소됨", { request: asked("cancelled") }, 1],
  ] as const)("요청의 상태 %s", async (text, over, buttons) => {
    open(() => [line(over)]);
    const under = await section();
    expect(within(under).getByText(text)).toBeTruthy();
    expect(within(under).queryAllByRole("button")).toHaveLength(buttons);
    if (text === "거절")
      expect(within(under).getByText(/사내 문서로 하세요/)).toBeTruthy();
  });

  test("여러 턴에서 막힌 주소의 단추는 단추가 있는 마지막 턴에만 있고, 상태는 모두에 있다", async () => {
    const request = asked("returned");
    open(() => [
      line({ turn_id: "9", request }),
      line({ turn_id: "10", request }),
      line({ turn_id: "11", request, action: null }),
      line({ turn_id: "9", host: "other.example.com" }),
    ]);
    const under = await screen.findAllByRole("region", { name: "막힌 주소" });
    expect(
      under.map((one) => [
        within(one).queryAllByText("거절").length,
        within(one)
          .queryAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ]),
    ).toEqual([
      [1, ["other.example.com:443 허용 요청"]],
      [1, ["docs.example.com:443 허용 요청"]],
      [1, []],
    ]);
  });

  test("[보안] 에이전트를 알리지 않은 줄에는 단추가 없다", async () => {
    open(() => [line({ agent_id: null, action: null })]);
    const under = await section();
    expect(within(under).getByText("docs.example.com:443")).toBeTruthy();
    expect(within(under).queryAllByRole("button")).toHaveLength(0);
  });

  test("서버가 보이지 않은 사람에게는 구역이 없다", async () => {
    const { api } = open(() => []);
    await screen.findByText("문서를 열지 못했습니다.");
    await waitFor(() =>
      expect(api.calls.some(({ path }) => path === REFUSED)).toBe(true),
    );
    expect(screen.queryAllByRole("region", { name: "막힌 주소" })).toHaveLength(
      0,
    );
  });

  test("다섯 개까지 보이고 나머지는 눌러서 본다", async () => {
    open(() =>
      Array.from({ length: 7 }, (_, at) =>
        line({ host: `h${at}.example.com` }),
      ),
    );
    const under = await section();
    expect(within(under).getAllByText(SENTENCE)).toHaveLength(5);
    const user = await setupUser();
    await user.click(
      within(under).getByRole("button", { name: "막힌 주소 2개 더 보기" }),
    );
    expect(within(under).getAllByText(SENTENCE)).toHaveLength(7);
  });

  test("허용해도 풀리지 않는 막힘에는 단추 대신 할 일이 보인다", async () => {
    const lines = [
      ...EGRESS_DENIAL_REASONS.map((reason, at) =>
        line({
          host: `r${at}.example.com`,
          reasons: [reason],
          last_reason: reason,
          secret_levels: reason === "key_rules" ? ["workspace"] : [],
        }),
      ),
      line({ host: "npm.example.com", notice: "packages_route" }),
      line({ host: "git.example.com", notice: "credential_route" }),
      line({ host: "shut.example.com", blocked: true }),
    ].map((one) => ({
      ...one,
      action: refusedTodo(one) === null ? ("request" as const) : null,
    }));
    open(() => lines);
    const user = await setupUser();
    await user.click(
      within(await section()).getByRole("button", { name: /더 보기/ }),
    );
    for (const { host, action } of lines) {
      const row = screen.getByText(`${host}:443`).parentElement?.parentElement;
      if (!row) throw new Error("no row");
      expect([
        host,
        within(row).queryAllByRole("button").length,
        row.textContent?.includes(SENTENCE),
      ]).toEqual([host, action ? 1 : 0, action !== null]);
    }
    expect(lines.filter(({ action }) => action === null)).toHaveLength(19);
  });
});
