import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createApiClient } from "@werft-ai/client";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";

const { cleanup, render, waitFor } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../provider.tsx");
const { SessionDetail } = await import("./session-detail.tsx");

const ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const AT = "2026-12-23T05:20:00.000Z";
const WHY = "에이전트에 월 예산이 없어 모델을 부르지 않았습니다.";
const REFUSED = {
  code: "BUDGET_EXCEEDED",
  budget_owner: "agent",
} as const;

const api = createApiClient({
  baseUrl: "https://host.test",
  fetch: (async (input: Request | string | URL) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : `${input}`,
    );
    if (pathname === `/v1/sessions/${ID}`)
      return Response.json({
        id: ID,
        revision: 1,
        admission_state: "active",
        status: "idle",
        channel: "web",
        queued_turn_count: 0,
        pending_request_count: 0,
        last_event_at: AT,
        created_at: AT,
        updated_at: AT,
        attention: { ...REFUSED, reason: "refused", budget_zero: true },
        agent: { id: "a", name: "배포 지기", settings_is_active: true },
        durability: { checkpoint_revision: 1 },
      });
    if (pathname === `/v1/sessions/${ID}/events`)
      return new Response(
        `id: 1\nevent: error\ndata: ${JSON.stringify({
          schema_version: 1,
          session_id: ID,
          turn_id: "1",
          attempt_id: null,
          occurred_at: AT,
          data: { ...REFUSED, message: "refused", budget_zero: "true" },
        })}\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch,
});
const client = withQueryScope(api, { actor: "user:u-1", workspace: "w-1" });

test("a host that says nothing about the budget itself gets the reason on the turn and in the box; one that says it gets neither", async () => {
  for (const [props, times] of [
    [{}, 2],
    [{ budgetZeroSaid: true }, 0],
  ] as const) {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <WerftProvider client={client} locale="ko" renderLink={() => null}>
          <SessionDetail
            id={ID}
            loading={null}
            renderError={() => null}
            {...props}
          />
        </WerftProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        container.querySelector("[data-slot=session-turn-failed]"),
      ).not.toBeNull(),
    );
    await waitFor(() =>
      expect((container.textContent ?? "").split(WHY).length - 1).toBe(times),
    );
    cleanup();
  }
});
