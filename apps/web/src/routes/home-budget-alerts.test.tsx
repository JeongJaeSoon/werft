import { describe, expect, test } from "bun:test";
import type { AgentBudgetAlert } from "@werft-ai/contracts";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const harness = await appHarness();
const { act, screen, waitFor, within } = harness;

const agents = { 80: crypto.randomUUID(), 100: crypto.randomUUID() };

const alert = (percent: 80 | 100): AgentBudgetAlert => ({
  agent_id: agents[percent],
  agent_name: "리뷰봇",
  percent,
  period_start: "2026-12-01",
  reached_at: "2026-12-10T00:00:00.000Z",
});

const renderHome = (alerts: () => Response) =>
  harness.renderAt("/", {
    "GET /v1/auth/me": () => json(200, me()),
    "GET /v1/agent-budget-alerts": alerts,
  });

describe("home: agent budget alerts", () => {
  test("each agent is a row with what stopped and a link to its budget", async () => {
    renderHome(() => json(200, { items: [alert(80), alert(100)] }));
    const list = await screen.findByRole("list", {
      name: "에이전트 예산 알림",
    });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("스스로 하는 일 멈춤"),
      expect.stringContaining("사람이 시킨 일도 멈췄습니다"),
    ]);
    const [link] = within(rows[0] as HTMLElement).getAllByRole("link", {
      name: "예산 보기",
    });
    expect(link?.getAttribute("href")).toBe(
      `/agents/${agents[80]}?tab=settings#set-budget`,
    );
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
        screen.queryByRole("list", { name: "에이전트 예산 알림" }) === null,
      ).toBe(true);
      harness.cleanup();
    }
  });
});
