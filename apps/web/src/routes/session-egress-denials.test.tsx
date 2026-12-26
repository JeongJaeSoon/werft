import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const SESSION_ID = "0a000000-0000-4000-8000-0000000000e1";
const AT = "2026-12-08T00:00:00.000Z";
const DENIALS_PATH = `/v1/sessions/${SESSION_ID}/egress-denials`;

function detail(readable: boolean) {
  return {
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
    agent: {
      id: AGENT_ID,
      name: "결제 봇",
      settings_version_no: 1,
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
    egress_denials_readable: readable,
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

function routes(readable: boolean) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail(readable)),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: quietStream,
    [`GET ${DENIALS_PATH}`]: () =>
      json(200, {
        items: [
          { turn_id: "1", host: "api.example.com", port: 443, created_at: AT },
        ],
        next_cursor: null,
      }),
  };
}

describe("세션 화면: 막은 주소", () => {
  test("볼 수 있는 사람에게는 활동 탭의 기록에 막은 주소 한 줄을 보이고, 대화에는 두지 않는다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=activity`, routes(true));
    const line = await screen.findByText(
      /막은 주소: api\.example\.com:443 \(허용 목록에 없음\)/,
    );
    expect(line.closest("[data-slot=session-record]")).toBeTruthy();
    expect(
      screen.getByRole("list", { name: "이벤트" }).textContent,
    ).not.toContain("막은 주소");
  });

  test("볼 수 없는 사람의 화면은 막은 주소를 묻지 않는다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, routes(false));
    // The pending requests are asked beside the detail: once they are, the
    // detail has rendered and a query it enabled would have started.
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) =>
            call.method === "GET" &&
            call.path === `/v1/sessions/${SESSION_ID}/pending-requests`,
        ),
      ).toBe(true),
    );
    // The agent is named in the head line and in the details tab.
    expect(await screen.findAllByText("결제 봇")).toHaveLength(2);
    expect(api.calls.filter((call) => call.path === DENIALS_PATH).length).toBe(
      0,
    );
    expect(
      screen.queryAllByText(/막은 주소: api\.example\.com:443/).length,
    ).toBe(0);
  });
});
