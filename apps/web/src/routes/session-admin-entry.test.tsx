import { describe, expect, test } from "bun:test";
import type {
  ListPendingRequestsResponse,
  SessionDetail,
  SessionSummary,
  SessionUsageResponse,
} from "@werft-ai/contracts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const SESSION_ID = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const AT = "2026-10-11T08:14:02.000Z";

const detail = {
  id: SESSION_ID,
  revision: 3,
  admission_state: "active",
  status: "running",
  title: "결제 오류 고치기",
  runtime: {
    kind: "claude_agent_sdk",
    version: "1.0.0",
    connection_id: "default",
    model: "model-default",
    permission_mode: "default",
  },
  repository_id: "demo",
  current_turn_id: "1",
  queued_turn_count: 0,
  turn_time_ms: 0,
  model: "model-default",
  last_event_at: AT,
  created_at: AT,
  updated_at: AT,
  execution: null,
  checkpoint_revision: null,
  pending_request_count: 0,
  attention: null,
  durability: {
    last_transcript_persisted_at: null,
    checkpoint_committed_at: null,
    checkpoint_revision: null,
    last_completed_turn_id: null,
    last_checkpointed_turn_id: null,
    checkpoint_pending_reason: null,
    checkpoint_fallback_revision: null,
    context_reset_turn_id: null,
  },
} as SessionDetail satisfies SessionSummary;

const usage: SessionUsageResponse = {
  session_id: SESSION_ID,
  period: "session_lifetime",
  refreshed_at: AT,
  cost: {
    amount_usd: "0.000042",
    kind: "estimated",
    source: "provider_usage",
    completeness_scope: "turn_reports",
    complete: false,
    reported_turn_count: 1,
    unreported_turn_count: 0,
    open_turn_count: 1,
    estimated_call_count: 0,
  },
  cost_limit_usd: "25",
  token_count: 1234,
  token_limit: null,
  unknown_price: { call_count: 0, token_count: 0 },
  budget_exceeded: false,
  queued_input_count: 0,
  opening_turn: null,
};

const noPending: ListPendingRequestsResponse = {
  answerable: true,
  items: [],
};

const routes = (auth: () => Response) => ({
  "GET /v1/auth/me": auth,
  [`GET /v1/sessions/${SESSION_ID}`]: () => json(200, detail),
  [`GET /v1/sessions/${SESSION_ID}/usage`]: () => json(200, usage),
  [`GET /v1/sessions/${SESSION_ID}/pending-requests`]: () =>
    json(200, noPending),
  [`GET /v1/sessions/${SESSION_ID}/turns`]: () =>
    json(200, { items: [], next_cursor: null }),
  // A stream that stays open and says nothing.
  [`GET /v1/sessions/${SESSION_ID}/events`]: () =>
    new Response(new ReadableStream(), {
      headers: { "content-type": "text/event-stream" },
    }),
});

const asAdmin = () => json(200, me());
const asMember = () => json(200, memberMe());

describe("세션 상세 탭의 관리 화면 링크", () => {
  const LINK = "관리 화면에서 보기";

  test("관리자가 ?tab=info로 열면 링크가 하나 있고 세션 관리 목록 /sessions로 간다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asAdmin));
    const link = await screen.findByRole("link", { name: LINK });
    expect(link.getAttribute("href")).toBe("/sessions");
    expect(screen.getAllByRole("link", { name: LINK })).toHaveLength(1);
  });

  test("링크는 상세 탭 안에만 있고 결과물·활동 탭에는 없다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asAdmin));
    const link = await screen.findByRole("link", { name: LINK });
    const panels = [...document.querySelectorAll('[role="tabpanel"]')];
    const holding = panels.filter((panel) => panel.contains(link));
    expect(holding).toHaveLength(1);
    expect(
      holding[0]?.querySelector('[data-slot="session-info"]'),
    ).not.toBeNull();
  });

  test("링크는 값 목록 뒤, 일시 정지·세션 끝내기 단추 줄 앞에 온다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asAdmin));
    const link = await screen.findByRole("link", { name: LINK });
    const values = document.querySelector('[data-slot="session-info"]');
    if (!values) throw new Error("no session info");
    const end = await screen.findByRole("button", { name: "세션 끝내기" });
    const pause = screen.getByRole("button", { name: "일시 정지" });
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(values.compareDocumentPosition(link) & follows).toBeTruthy();
    expect(link.compareDocumentPosition(pause) & follows).toBeTruthy();
    expect(link.compareDocumentPosition(end) & follows).toBeTruthy();
  });

  test("관리자가 아닌 구성원에게는 링크를 그리지 않는다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asMember));
    await screen.findByRole("button", { name: "세션 끝내기" });
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="session-info"]'),
      ).not.toBeNull(),
    );
    expect(screen.queryByRole("link", { name: LINK })).toBeNull();
  });

  test("링크를 누르면 문서를 다시 읽지 않고 라우터가 같은 탭에서 옮긴다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asAdmin));
    const link = await screen.findByRole("link", { name: LINK });
    const click = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    link.dispatchEvent(click);
    // A plain anchor leaves the click to the browser, which reloads the page.
    expect(click.defaultPrevented).toBe(true);
    expect(link.getAttribute("target")).toBeNull();
  });

  test("링크는 13px 본문 글에 굵기 400, 쉴 때 밑줄 없이 값 목록에 12px만 띄워 붙는다", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asAdmin));
    const link = await screen.findByRole("link", { name: LINK });
    const line = link.closest('[data-slot="session-admin-view"]');
    expect(line?.getAttribute("data-variant")).toBe("body");
    expect(line?.classList.contains("-mt-3")).toBe(true);
    expect(link.classList.contains("font-normal")).toBe(true);
    expect(link.classList.contains("underline")).toBe(false);
  });

  test("en 로캘에서 글이 Open in Admin", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asAdmin), "en");
    const link = await screen.findByRole("link", { name: "Open in Admin" });
    expect(link.getAttribute("href")).toBe("/sessions");
  });

  test("ja 로캘에서 글이 管理画面で開く", async () => {
    renderAt(`/sessions/${SESSION_ID}?tab=info`, routes(asAdmin), "ja");
    const link = await screen.findByRole("link", { name: "管理画面で開く" });
    expect(link.getAttribute("href")).toBe("/sessions");
  });
});
