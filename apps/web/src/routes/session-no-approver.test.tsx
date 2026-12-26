import { describe, expect, test } from "bun:test";
import type { AuthMeResponse, SessionDetail } from "@werft-ai/contracts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const SESSION_ID = "0a000000-0000-4000-8000-0000000000a7";
const AT = "2026-12-02T00:00:00.000Z";
const LINK_NAME = "관리자 보기";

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

/** A stream that sends the refusal's event once and stays open. */
function refusedStream(place: string) {
  return (request: Request) => {
    const envelope = {
      schema_version: 1,
      session_id: SESSION_ID,
      turn_id: "1",
      attempt_id: null,
      occurred_at: AT,
      data: {
        type: "system",
        subtype: "no_approver",
        request_id: "toolu_1",
        place,
      },
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `id: ev_1\nevent: system\ndata: ${JSON.stringify(envelope)}\n\n`,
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

function routes(who: AuthMeResponse, place = "scheduled") {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, who),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: refusedStream(place),
  };
}

describe("세션 화면: 승인할 사람이 없어 거절된 요청", () => {
  test("안내 한 줄을 보이고, 에이전트를 관리하는 사람에게는 관리자 탭으로 가는 링크를 둔다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, routes(me()));
    expect(
      await screen.findByText(
        /이 요청을 승인할 수 있는 사람이 없어 진행하지 않았습니다\. 에이전트 관리자를 지정해 주세요\./,
      ),
    ).toBeTruthy();
    const link = await screen.findByRole("link", { name: LINK_NAME });
    expect(link.getAttribute("href")).toBe(
      `/agents/${AGENT_ID}?tab=permissions`,
    );
    // Counted, not compared as nodes: a failed matcher on a DOM node makes bun
    // serialise the whole document and exit 133 instead of reporting.
    expect(screen.getAllByRole("link", { name: LINK_NAME }).length).toBe(1);
  });

  test("비공개 채널에서 거절된 요청은 채널 문구로 말한다", async () => {
    renderAt(`/sessions/${SESSION_ID}`, routes(me(), "private_channel"));
    expect(
      await screen.findByText(
        /이 요청을 승인할 수 있는 사람이 이 채널에 없어 진행하지 않았습니다\./,
      ),
    ).toBeTruthy();
  });

  test("에이전트를 읽기만 하는 구성원에게는 글만 있고 링크가 없다", async () => {
    const { api } = renderAt(`/sessions/${SESSION_ID}`, {
      ...routes(memberMe()),
      // Neither named an admin nor in the agent's managing team.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    await screen.findByText(
      /이 요청을 승인할 수 있는 사람이 없어 진행하지 않았습니다/,
    );
    await waitFor(() =>
      expect(
        api.calls.some(
          (call) => call.method === "GET" && call.path === "/v1/my-teams",
        ),
      ).toBe(true),
    );
    expect(screen.queryAllByRole("link", { name: LINK_NAME }).length).toBe(0);
  });
});
