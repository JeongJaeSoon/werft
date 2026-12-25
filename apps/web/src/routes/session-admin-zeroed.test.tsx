import { describe, expect, test } from "bun:test";
import type {
  AuthMeResponse,
  SessionDetail,
  SessionUsageResponse,
} from "@werft-ai/contracts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const SESSION_ID = "0a000000-0000-4000-8000-0000000000b3";
const AT = "2026-12-12T00:00:00.000Z";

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
} as SessionDetail;

// Asserted, not annotated: a field the contract adds later does not break the
// typecheck of this fixture.
const usage = (admin_zeroed: SessionUsageResponse["admin_zeroed"]) =>
  ({
    session_id: SESSION_ID,
    period: "session_lifetime",
    refreshed_at: AT,
    cost: {
      amount_usd: "3",
      kind: "estimated",
      source: "provider_usage",
      completeness_scope: "turn_reports",
      complete: true,
      reported_turn_count: 1,
      unreported_turn_count: 0,
      open_turn_count: 0,
      estimated_call_count: 0,
    },
    cost_limit_usd: "25",
    token_count: 2_200_000,
    token_limit: null,
    unknown_price: { call_count: 0, token_count: 0 },
    ...(admin_zeroed === undefined ? {} : { admin_zeroed }),
    budget_exceeded: false,
    queued_input_count: 0,
    opening_turn: null,
  }) as SessionUsageResponse;

/** A stream that stays open with nothing on it. */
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

function routes(who: AuthMeResponse, answer: SessionUsageResponse) {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, who),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail),
    [`GET /v1/sessions/${SESSION_ID}/usage`]: () => json(200, answer),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: quietStream,
  };
}

const ZEROED = {
  call_count: 1,
  token_count: 1_100_000,
  models: [{ model: "claude-sonnet-5", call_count: 1, token_count: 1_100_000 }],
};
const LINE =
  "관리자가 0원으로 바꿈: claude-sonnet-5 호출 1건, 토큰 1.1M개는 비용에 들어가지 않습니다";

describe("세션 상세: 관리자가 0원으로 바꾼 모델의 호출", () => {
  for (const [who, signedIn] of [
    ["admin", me()],
    ["member", memberMe()],
  ] as const) {
    test(`${who}: 비용 옆에 모델과 호출·토큰 수를 적는다`, async () => {
      renderAt(`/sessions/${SESSION_ID}`, routes(signedIn, usage(ZEROED)));
      const line = await screen.findByText(LINE);
      expect(line.getAttribute("data-slot")).toBe("session-usage-admin-zeroed");
    });
  }

  test("그런 호출이 없으면 적지 않는다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(me(), usage({ call_count: 0, token_count: 0, models: [] })),
    );
    // The progress line and the details tab both show the cost.
    expect(await screen.findAllByText("$3.00")).toHaveLength(2);
    expect(screen.queryByText(/관리자가 0원으로 바꿈/)).toBeNull();
  });

  test("비용을 볼 수 없는 사람에게는 비용도 오류도 그리지 않는다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...routes(memberMe(), usage(undefined)),
      [`GET /v1/sessions/${SESSION_ID}/usage`]: () =>
        apiError(403, "FORBIDDEN", "refused", false, { reason_code: "role" }),
    });
    await waitFor(() =>
      expect(api.calls.some((one) => one.path.endsWith("/usage"))).toBe(true),
    );
    expect(await screen.findAllByText("결제 봇")).not.toHaveLength(0);
    expect(screen.queryByText("$3.00")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("칸이 없는 옛 API의 답에도 적지 않는다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, routes(me(), usage(undefined)));
    expect(await screen.findAllByText("$3.00")).toHaveLength(2);
    expect(screen.queryByText(/관리자가 0원으로 바꿈/)).toBeNull();
  });
});
