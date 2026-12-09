import { describe, expect, test } from "bun:test";
import { setupDom } from "@werft-ai/ui/test-support/dom";

await setupDom();
// After the DOM: the route modules pull in the UI.
const agentMcp = await import("./agent-detail/workspace-mcp.tsx");
const workspaceMcp = await import("./workspace-mcp-servers.tsx");
const sessionAchievements = await import("./session-achievements.tsx");
const achievements = await import("./achievements.tsx");

describe("두 화면이 같이 쓰는 상태 색", () => {
  test("MCP 연결 상태: 에이전트 화면과 워크스페이스 화면의 색이 같다", () => {
    expect(agentMcp.STATE_BADGE).toEqual({
      none: "gray",
      active: "green",
      needs_reauth: "amber",
    });
    expect(workspaceMcp.STATE_BADGE).toEqual(agentMcp.STATE_BADGE);
  });

  test("성과 판정 상태: 세션 화면과 성과 목록의 색이 같다", () => {
    expect(sessionAchievements.STATE_BADGE).toEqual({
      auto: "green",
      confirmed: "green",
      needs_review: "amber",
      rejected: "gray",
    });
    const listColors = Object.fromEntries(
      Object.entries(achievements.STATE_BADGE).map(([state, [color]]) => [
        state,
        color,
      ]),
    );
    expect(listColors).toEqual(sessionAchievements.STATE_BADGE);
  });
});
