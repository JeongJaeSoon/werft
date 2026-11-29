import { describe, expect, test } from "bun:test";
import type { SessionDetail, SessionTask } from "@werft-ai/contracts";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen } = await appHarness();

const SESSION_ID = "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const AT = "2026-11-29T06:00:00.000Z";

const detail = {
  id: SESSION_ID,
  revision: 3,
  admission_state: "closed",
  status: "stopped",
  runtime: null,
  repository_id: null,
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
} as SessionDetail;

function show(session: Partial<SessionDetail>) {
  renderAt(`/sessions/${SESSION_ID}`, {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/connections": () => json(200, { items: [] }),
    [`GET /v1/sessions/${SESSION_ID}`]: () =>
      json(200, { ...detail, ...session }),
    [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
      json(200, { answerable: true, items: [] }),
    [`GET /v1/sessions/${SESSION_ID}/events`]: (request: Request) =>
      new Promise<Response>((_, reject) =>
        request.signal.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      ),
  });
}

describe("a closed session's kept workspace", () => {
  test("shows until when it is kept", async () => {
    const until = new Date(Date.now() + 10 * 86_400_000);
    until.setUTCHours(6, 0, 0, 0);
    show({ workspace_retained_until: until.toISOString() });
    const box = await screen.findByRole("region", { name: "작업 공간 보관" });
    const month = Number(
      new Intl.DateTimeFormat("en", {
        month: "numeric",
        timeZone: "Asia/Seoul",
      }).format(until),
    );
    expect(box.textContent).toContain(`작업 공간은 ${month}월 `);
    expect(box.textContent).toContain("까지 보관합니다");
  });

  test("shows beside why the task closed and who closed it", async () => {
    const task: SessionTask = {
      closing: { event_rules: true, idle_days: 14, quiet_after_limit_days: 7 },
      limits: null,
      turns: 1,
      worked_ms: 60_000,
      limits_reached: false,
      last_activity_at: AT,
      estimated_close_at: null,
      estimated_close_rule: null,
      closed_reason: "abandoned",
      closed_by: "idle_rule",
    };
    show({ task, workspace_retained_until: "2099-01-01T00:00:00.000Z" });
    const kept = await screen.findByRole("region", { name: "작업 공간 보관" });
    const closed = screen.getByRole("region", { name: "닫힌 이유" });
    expect(closed.textContent).toContain("닫는 조건에 따라 저절로 닫혔습니다.");
    expect(closed.contains(kept) || kept.contains(closed)).toBe(false);
    expect(kept.textContent).toContain("까지 보관합니다");
  });

  test.each([
    ["no time was set", { workspace_retained_until: null }],
    [
      "the time has passed",
      { workspace_retained_until: "2026-01-01T00:00:00.000Z" },
    ],
    [
      "the session is not closed",
      {
        admission_state: "active" as const,
        status: "idle" as const,
        workspace_retained_until: "2099-01-01T00:00:00.000Z",
      },
    ],
  ])("shows nothing when %s", async (_, session) => {
    show(session);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "작업 공간 보관" })).toBeNull();
  });
});
