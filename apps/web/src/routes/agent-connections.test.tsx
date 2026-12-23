import { describe, expect, test } from "bun:test";
import { json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, within } = await appHarness();

const MODEL = "/settings/workspace/model-connections";
const MCP = "/settings/workspace/mcp-servers";
const OLD = "/settings/workspace/connections";
const MODEL_ROW = "AI 모델";

const owner = { "GET /v1/auth/me": () => json(200, me()) };

// The rows and their order are pinned in settings-areas.test.tsx.
describe("설정 사이드바의 AI 모델과 MCP 서버", () => {
  test.each([
    [MODEL, MODEL_ROW, "MCP 서버"],
    [`${MODEL}/`, MODEL_ROW, "MCP 서버"],
    [MCP, "MCP 서버", MODEL_ROW],
    [`${MCP}/`, "MCP 서버", MODEL_ROW],
  ])("%s에서는 %s 항목만 현재 페이지다", async (path, current, other) => {
    renderAt(path, {
      ...owner,
      "GET /v1/connections": () => json(200, { items: [] }),
    });
    const nav = within(
      await screen.findByRole("navigation", { name: "주요 메뉴" }),
    );
    const currentOf = async (name: string) =>
      (await nav.findByRole("link", { name })).getAttribute("aria-current");
    expect(await currentOf(current)).toBe("page");
    expect(await currentOf(other)).toBe(null);
  });
});

describe("지운 모델 연결 경로", () => {
  test.each([OLD, `${OLD}/`])(
    "%s는 어디로도 보내지 않고 찾을 수 없음 화면이다",
    async (old) => {
      const { history } = renderAt(old, owner);
      expect(await screen.findByText("찾을 수 없는 화면입니다")).toBeTruthy();
      expect(history.location.pathname === old).toBe(true);
      expect(screen.queryByRole("table", { name: MODEL_ROW }) === null).toBe(
        true,
      );
    },
  );
});
