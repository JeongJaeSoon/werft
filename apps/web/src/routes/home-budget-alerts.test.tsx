import { describe, expect, test } from "bun:test";
import type { AgentBudgetAlert } from "@werft-ai/contracts";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const harness = await appHarness();
const { act, screen, waitFor, within } = harness;

const AGENT = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b0a";

const alert = (line: 80 | 100): AgentBudgetAlert => ({
  agent_id: AGENT,
  agent_name: "리뷰봇",
  line,
  period_start: "2026-12-01",
  created_at: "2026-12-10T00:00:00.000Z",
});

const renderHome = (alerts: () => Response) =>
  harness.renderAt("/", {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/agent-budget-alerts": alerts,
  });

describe("home: agent budget alerts", () => {
  test("each line is a row with what stopped and a link to the agent's budget", async () => {
    renderHome(() => json(200, { items: [alert(80), alert(100)] }));
    const list = await screen.findByRole("list", {
      name: "에이전트 예산 알림",
    });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("스스로 하는 일 멈춤"),
      expect.stringContaining("사람이 시킨 일도 다음 모델 호출부터 멈췄습니다"),
    ]);
    const [link] = within(rows[0] as HTMLElement).getAllByRole("link", {
      name: "예산 보기",
    });
    expect(link?.getAttribute("href")).toBe(`/agents/${AGENT}?tab=card`);
  });

  test("no line, or a read that failed, shows no section", async () => {
    for (const alerts of [
      () => json(200, { items: [] }),
      () => apiError(503, "UNAVAILABLE", "down"),
    ]) {
      const { api } = renderHome(alerts);
      await waitFor(() =>
        expect(
          api.calls.some((c) => c.path === "/v1/agent-budget-alerts"),
        ).toBe(true),
      );
      // The answer lands a few ticks after the request.
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(
        screen.queryByRole("list", { name: "에이전트 예산 알림" }),
      ).toBeNull();
      harness.cleanup();
    }
  });
});
