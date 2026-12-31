import { describe, expect, test } from "bun:test";
import {
  ADDRESS_ASK_EVENT_TOOL,
  type SessionDetail,
  type SessionRefusedAddress,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, waitFor, within } = await appHarness();
const SESSION_ID = "0a000000-0000-4000-8000-0000000000a9";
const AT = "2026-12-02T00:00:00.000Z";
const BEFORE = "2026-12-01T00:00:00.000Z";
const WHY = "릴리스 노트를 읽는 데 필요합니다.";
const ASKS = `/v1/agents/${AGENT_ID}/egress-allow-requests`;
const BUTTON = "api.example.com:443 허용 요청";

const detail = (readable: boolean, state = "active") =>
  ({
    id: SESSION_ID,
    revision: 1,
    admission_state: state,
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
    egress_denials_readable: readable,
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
  }) as SessionDetail;

/** A stream that sends each offer's call and its result once, and stays open. */
function offered(results: readonly unknown[], name: string) {
  return (request: Request) => {
    const frame = (id: string, event: string, nth: number, data: unknown) =>
      `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify({
        schema_version: 1,
        session_id: SESSION_ID,
        turn_id: "1",
        attempt_id: null,
        occurred_at: new Date(Date.parse(AT) + nth * 1_000).toISOString(),
        data,
      })}\n\n`;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            results
              .map(
                (result, nth) =>
                  frame(`ev_${nth}a`, "tool_use", nth, {
                    type: "assistant",
                    tool_call: { id: `call_${nth}`, name, input: {} },
                  }) +
                  frame(`ev_${nth}b`, "tool_result", nth, {
                    tool_result: {
                      tool_call_id: `call_${nth}`,
                      is_error: false,
                      text: JSON.stringify(result),
                    },
                  }),
              )
              .join(""),
          ),
        );
        request.signal.addEventListener("abort", () =>
          controller.error(new DOMException("aborted", "AbortError")),
        );
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  };
}

const card = {
  state: "card_shown",
  address: { host: "api.example.com", port: 443 },
  why: WHY,
};

const requested = (state: "open" | "allowed", decidedAt: string | null) => ({
  id: crypto.randomUUID(),
  host: "api.example.com",
  port: 443,
  state,
  agents: [],
  created_at: BEFORE,
  decided_by: null,
  decided_at: decidedAt,
  scope: null,
  reason: null,
  last_returned: null,
});

/** What the server shows a member of the turns they asked for. */
const refused = (
  over: Partial<SessionRefusedAddress>,
): SessionRefusedAddress => ({
  turn_id: "1",
  agent_id: AGENT_ID,
  host: "api.example.com",
  port: 443,
  reasons: ["not_listed"],
  last_reason: "not_listed",
  methods: [],
  hints: [],
  blocked: false,
  allowed: false,
  secret_levels: [],
  request: null,
  notice: null,
  action: null,
  ...over,
});

function routes({
  readable = true,
  asksAny = undefined as boolean | undefined,
  state = "active",
  result = card as unknown,
  name = ADDRESS_ASK_EVENT_TOOL,
  asked = [] as unknown[],
  own = [] as SessionRefusedAddress[],
  offers = 1,
} = {}) {
  const results = [result, { ...card, why: `${WHY} 2` }].slice(0, offers);
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me(undefined, "member")),
    [`GET /v1/sessions/${SESSION_ID}`]: () =>
      json(200, detail(readable, state)),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
      json(200, {
        items: own.map(({ turn_id }) => ({
          turn_id,
          session_id: SESSION_ID,
          message: "릴리스 노트를 읽어 줘",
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
    [`GET /v1/sessions/${SESSION_ID}/events`]: offered(results, name),
    [`GET /v1/sessions/${SESSION_ID}/refused-addresses`]: () =>
      json(200, { items: own, may_request_any: asksAny ?? readable }),
    [`GET ${ASKS}`]: () => json(200, { items: asked, next_cursor: null }),
    [`POST ${ASKS}`]: () =>
      json(200, { outcome: "created", request: requested("open", null) }),
  };
}

const posts = (api: { calls: { method: string; path: string }[] }) =>
  api.calls.filter(
    ({ method, path }) => method === "POST" && path.startsWith(ASKS),
  );

describe("세션 화면: 막힌 주소의 허용을 요청하는 카드", () => {
  test("까닭을 보이고, 사람이 눌러 보낼 때 그 까닭을 메모로 요청한다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, routes());
    expect(
      await screen.findByText(`에이전트가 적은 까닭: ${WHY}`),
    ).toBeTruthy();
    expect(posts(api)).toEqual([]);
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: BUTTON }));
    expect(posts(api)).toEqual([]);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "요청" }));
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    expect(posts(api)[0]).toMatchObject({
      body: { host: "api.example.com", port: 443, note: WHY },
    });
  });

  test("이미 요청한 주소에는 단추가 없다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes({ asked: [requested("open", null)] }),
    );
    expect(await screen.findByText("요청함")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: BUTTON })).toHaveLength(0);
  });

  test("끝난 세션에서는 요청하지 않은 카드가 없고, 요청한 카드는 단추 없이 남는다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, routes({ state: "closed" }));
    await screen.findAllByText(/offer_address_request/);
    expect(screen.queryAllByText(`에이전트가 적은 까닭: ${WHY}`)).toHaveLength(
      0,
    );
    cleanup();
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes({ state: "closed", asked: [requested("open", null)] }),
    );
    expect(await screen.findByText("요청함")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: BUTTON })).toHaveLength(0);
  });

  test("카드가 나오기 전에 끝난 요청은 그 답으로 세지 않는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes({ asked: [requested("allowed", BEFORE)] }),
    );
    expect(await screen.findByRole("button", { name: BUTTON })).toBeTruthy();
  });

  test.each([
    ["일을 시킨 멤버", { readable: false }],
    ["에이전트 관리자", {}],
  ])(
    "턴이 끝나면 %s에게 단추는 답 아래 한 곳에만 있고, 카드의 까닭이 거기서 메모가 된다",
    async (_name, who) => {
      const { api } = renderAt(
        `/sessions/${SESSION_ID}`,
        routes({ ...who, own: [refused({ action: "request" })] }),
      );
      const under = await screen.findByRole("region", { name: "막힌 주소" });
      await within(under).findByText(`에이전트가 적은 까닭: ${WHY}`);
      expect(
        document.querySelectorAll("[data-slot=session-address-ask]"),
      ).toHaveLength(0);
      const buttons = screen.getAllByRole("button", { name: BUTTON });
      expect(buttons).toHaveLength(1);
      const user = await setupUser();
      await user.click(buttons[0] as HTMLElement);
      const dialog = await screen.findByRole("dialog");
      await user.click(within(dialog).getByRole("button", { name: "요청" }));
      await waitFor(() => expect(posts(api)).toHaveLength(1));
      expect(posts(api)[0]).toMatchObject({ body: { note: WHY } });
    },
  );

  test("이미 요청한 주소는 답 아래에 상태가 단추 없이 남는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes({
        readable: false,
        own: [
          refused({
            request: { id: crypto.randomUUID(), state: "open", reason: null },
          }),
        ],
      }),
    );
    const under = await screen.findByRole("region", { name: "막힌 주소" });
    expect(await within(under).findByText("요청함")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: BUTTON })).toHaveLength(0);
  });

  test("같은 주소를 다시 권하면 마지막 카드에만 단추가 있다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, routes({ offers: 2 }));
    await screen.findByText(`에이전트가 적은 까닭: ${WHY} 2`);
    expect(await screen.findAllByRole("button", { name: BUTTON })).toHaveLength(
      1,
    );
    expect(screen.queryAllByText(`에이전트가 적은 까닭: ${WHY}`)).toHaveLength(
      0,
    );
  });

  test.each([
    ["막힌 주소를 볼 수 없는 사람", { readable: false }],
    ["접속 기록은 보지만 요청할 수 없는 사람", { asksAny: false }],
    [
      "다른 주소만 막힌 멤버",
      {
        readable: false,
        own: [refused({ host: "other.example.com", action: "request" })],
      },
    ],
    ["카드를 내지 못한 호출", { result: { error: { code: "turn_over" } } }],
    [
      "이름이 비슷한 다른 서버의 도구",
      { name: "mcp__werft2__offer_address_request" },
    ],
  ])("[보안] %s에게는 카드가 없다", async (_name, over) => {
    renderAt(`/sessions/${SESSION_ID}`, routes(over));
    await screen.findAllByText(/offer_address_request/);
    expect(screen.queryAllByText(`에이전트가 적은 까닭: ${WHY}`)).toHaveLength(
      0,
    );
  });
});
