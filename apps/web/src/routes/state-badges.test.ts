import { describe, expect, test } from "bun:test";
import { setupDom } from "@werft-ai/ui/test-support/dom";

await setupDom();
// After the DOM: the route modules pull in the UI.
const { MCP_STATE_BADGE } = await import("./workspace-mcp-servers.tsx");
const { ACHIEVEMENT_STATE_STATUS } = await import("./session-achievements.tsx");

// Each table was two equal copies; these are the colors both screens drew.
describe("두 화면이 같이 쓰는 상태 색", () => {
  test("MCP 연결 상태: 에이전트 화면과 워크스페이스 화면이 쓰는 색", () => {
    expect(MCP_STATE_BADGE).toEqual({
      none: "gray",
      active: "green",
      needs_reauth: "amber",
    });
  });

  test("성과 판정 상태: 세션 화면과 성과 목록이 쓰는 상태 점", () => {
    expect(ACHIEVEMENT_STATE_STATUS).toEqual({
      auto: "done",
      confirmed: "done",
      needs_review: "wait",
      rejected: "idle",
    });
  });
});
