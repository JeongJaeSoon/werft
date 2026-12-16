import { describe, expect, test } from "bun:test";
import type { AgentDetail, SessionDetail } from "@werft-ai/contracts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, USER_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();
const { agentStopOnSession } = await import("./session-agent-stop.tsx");

const SESSION_ID = "0a000000-0000-4000-8000-0000000000b4";
const AT = "2026-12-16T05:20:00.000Z";
const STOPPED: AgentDetail["agent"]["emergency_stop"] = {
  stopped_at: AT,
  stopped_by: { user_id: USER_ID, name: "정서윤" },
  reason: "키 유출 의심",
};

const session = (over: Partial<SessionDetail> = {}) =>
  ({
    id: SESSION_ID,
    revision: 1,
    admission_state: "paused",
    pause_reason: "emergency_stopped",
    emergency_stop_binding_id: null,
    channel: "web",
    status: "idle",
    runtime: null,
    repository_id: "demo",
    current_turn_id: null,
    queued_turn_count: 0,
    model: null,
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
    execution: null,
    checkpoint_revision: 1,
    pending_request_count: 0,
    attention: null,
    agent: {
      id: AGENT_ID,
      name: "결제 담당",
      release_version_no: 1,
      release_label: null,
      release_is_active: true,
    },
    durability: {
      last_transcript_persisted_at: AT,
      checkpoint_committed_at: AT,
      checkpoint_revision: 1,
      last_completed_turn_id: "1",
      last_checkpointed_turn_id: "1",
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
    ...over,
  }) as SessionDetail;

const agent = (stop: AgentDetail["agent"]["emergency_stop"]) =>
  ({
    agent: { status: stop ? "paused" : "active", emergency_stop: stop },
  }) as AgentDetail;

describe("세션이 에이전트 긴급 정지로 멈췄는지", () => {
  test("에이전트가 멈춰 있으면 닫히지 않은 세션은 모두 멈춘 것이다", () => {
    expect(agentStopOnSession(session(), agent(STOPPED))).toBe("held");
    expect(
      agentStopOnSession(
        session({ admission_state: "active", pause_reason: null }),
        agent(STOPPED),
      ),
    ).toBe("held");
    expect(
      agentStopOnSession(
        session({ admission_state: "closed" }),
        agent(STOPPED),
      ),
    ).toBeNull();
  });

  test("채널 정지로 멈춘 세션은 에이전트 정지로 읽지 않는다", () => {
    expect(
      agentStopOnSession(
        session({
          channel: "slack",
          emergency_stop_binding_id: crypto.randomUUID(),
        }),
        agent(null),
      ),
    ).toBeNull();
    // The channel turned on again: still not read as the agent's.
    expect(
      agentStopOnSession(session({ channel: "slack" }), agent(null)),
    ).toBeNull();
  });

  test("다시 켠 뒤: Slack에서 오지 않아 에이전트 정지로만 멈출 수 있는 세션은 다시 켜졌다고 읽는다", () => {
    expect(agentStopOnSession(session(), agent(null))).toBe("lifted");
    expect(
      agentStopOnSession(session({ pause_reason: null }), agent(null)),
    ).toBeNull();
  });
});

/** A stream that stays open and sends nothing. */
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

function routes(
  agentRoutes: Record<
    string,
    (request: Request) => Response | Promise<Response>
  >,
  shown: SessionDetail = session(),
) {
  return {
    ...agentRoutes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, shown),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: quietStream,
  };
}

describe("세션 화면의 긴급 정지 띠", () => {
  test("에이전트가 멈춘 동안: 요청자에게 보이는 글, 누가·언제·왜, 그리고 [다시 시작]이 꺼진다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(agentServer({ emergencyStop: STOPPED }).routes),
    );
    await screen.findByText(
      "관리자가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
    );
    const line = screen.getByText("키 유출 의심").parentElement;
    expect(line?.textContent).toMatch(
      /^긴급 정지 · 정서윤 · .* · 이유: 키 유출 의심$/,
    );
    expect(screen.getByText("정서윤").tagName).toBe("BDI");
    screen.getByText(
      "에이전트가 긴급 정지되어 이 세션이 일시 정지됐습니다. 관리자가 에이전트를 다시 켠 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.",
    );
    const resume = await screen.findByRole("button", { name: /다시 시작/ });
    expect(
      resume.hasAttribute("disabled") ||
        resume.getAttribute("aria-disabled") === "true",
    ).toBe(true);
  });

  test("저장본이 없어 일시 정지되지 않은 세션: 다시 켜면 바로 새 글을 받는다고 한다", async () => {
    renderAt(
      `/sessions/${SESSION_ID}`,
      routes(
        agentServer({ emergencyStop: STOPPED }).routes,
        session({ admission_state: "active", pause_reason: null }),
      ),
    );
    await screen.findByText(
      "에이전트가 긴급 정지되어 이 세션은 새 글을 받지 않습니다. 관리자가 에이전트를 다시 켜면 바로 다시 받습니다.",
    );
    expect(screen.queryByText(/\[다시 시작\]을 누르면/)).toBeNull();
  });

  test("다시 켠 뒤: 저절로 이어지지 않는다는 띠로 바뀐다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, routes(agentServer().routes));
    await screen.findByText(
      "에이전트가 다시 켜졌습니다. 이 세션은 저절로 이어지지 않으니, [다시 시작]을 누르면 이어서 쓸 수 있습니다.",
    );
    expect(
      screen.queryByText(
        "관리자가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
      ),
    ).toBeNull();
  });

  test("에이전트를 읽을 수 없으면(404) 띠가 없다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...routes(agentServer({ emergencyStop: STOPPED }).routes),
      [`GET /v1/agents/${AGENT_ID}`]: () =>
        apiError(404, "NOT_FOUND", "no agent"),
    });
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === `/v1/agents/${AGENT_ID}`),
      ).toBe(true),
    );
    await screen.findByRole("button", { name: /다시 시작/ });
    expect(
      document.querySelector(
        "[data-status=agent-emergency-stopped], [data-status=agent-on-again]",
      ),
    ).toBeNull();
  });
});
