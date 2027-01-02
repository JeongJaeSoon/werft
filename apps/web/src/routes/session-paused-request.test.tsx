import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const SESSION_ID = "0a000000-0000-4000-8000-0000000000b4";
const AT = "2026-12-02T00:00:00.000Z";
const WHY = "멈춘 세션입니다. 다시 시작하면 답할 수 있습니다.";

const detail = (pause_reason: SessionDetail["pause_reason"]) =>
  ({
    id: SESSION_ID,
    revision: 1,
    admission_state: "paused",
    pause_reason,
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
    pending_request_count: 1,
    attention: null,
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

const show = (
  pause_reason: SessionDetail["pause_reason"],
  answerable: boolean,
) =>
  renderAt(`/sessions/${SESSION_ID}`, {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail(pause_reason)),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, {
        answerable: true,
        items: [
          {
            request_id: "req_1",
            turn_id: "1",
            attempt_id: "att_1",
            kind: "permission",
            tool: "Bash",
            state: "parked",
            input: { command: "ls" },
            created_at: AT,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            answerable,
          },
        ],
      }),
  });

const UNTIL = /까지 답하면 이어 갑니다/;

const allows = () =>
  screen.queryAllByRole("button", { name: /^(이번만 )?허용/ });

describe("세션 화면: 일시 정지한 세션의 요청", () => {
  test("요청은 보이고, 다시 시작하면 답할 수 있다고 말하며 누를 것이 없다", async () => {
    show(null, false);
    await waitFor(() => expect(screen.queryAllByText(WHY).length).toBe(1));
    expect(
      allows().filter((button) => !(button as HTMLButtonElement).disabled)
        .length,
    ).toBe(0);
    expect(screen.queryAllByText(UNTIL).length).toBe(0);
  });

  test("답을 기다리느라 멈춘 세션의 요청에는 답할 수 있다", async () => {
    show("awaiting_input", true);
    await waitFor(() => expect(allows().length).toBeGreaterThan(0));
    expect(
      allows().filter((button) => (button as HTMLButtonElement).disabled)
        .length,
    ).toBe(0);
    expect(screen.queryAllByText(WHY).length).toBe(0);
    expect(screen.queryAllByText(UNTIL).length).toBe(1);
  });
});
