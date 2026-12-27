import { describe, expect, test } from "bun:test";
import type { AuthMeResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const meAs = (who: AuthMeResponse) => ({
  "GET /v1/auth/me": () => json(200, who),
});
const SINCE = "2026-11-01T00:00:00.000Z";

describe("관리자 없는 에이전트: 목록", () => {
  const base = agentServer().detail().agent;
  const owned = { ...base, name: "결제 봇" };
  const orphan = {
    ...base,
    id: "00000000-0000-4000-8000-000000000002",
    slug: "orphan",
    name: "주인 없는 봇",
    without_manager: true,
    without_manager_since: SINCE,
  };
  const routes = {
    "GET /v1/agents": (request: Request) => {
      const ownerless =
        new URL(request.url).searchParams.get("without_manager") === "true";
      return json(200, {
        items: [owned, orphan].filter((a) => !ownerless || a.without_manager),
        next_cursor: null,
      });
    },
    "GET /v1/assigned-agents": () => json(200, { items: [] }),
  };

  test("워크스페이스 관리자는 알림을 보고, 모아 보기로 관리자 없는 에이전트만 읽는다", async () => {
    const user = await setupUser();
    const { api } = renderAt("/agents", { ...meAs(me()), ...routes });
    // The sidebar's badge has the same words.
    const main = within(await screen.findByRole("main"));
    const alert = await main.findByText("관리자가 없는 에이전트 1개");
    expect(
      within(
        alert.closest("[role=alert], [data-slot=alert]") as HTMLElement,
      ).getByText(
        "관리자가 없다는 이유로 실행이 막히지는 않습니다. 에이전트마다 관리자를 지정하세요.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/막힙니다/)).toBeNull();
    const row = (
      await screen.findByRole("link", { name: "주인 없는 봇" })
    ).closest("tr") as HTMLElement;
    expect(within(row).getByText("관리자 없음")).toBeDefined();
    const ownedRow = screen
      .getByRole("link", { name: "결제 봇" })
      .closest("tr") as HTMLElement;
    expect(within(ownedRow).queryByText("관리자 없음")).toBeNull();

    await user.click(screen.getByRole("button", { name: "모아 보기" }));
    await waitFor(() =>
      expect(
        api.calls.some(
          (c) =>
            c.method === "GET" &&
            c.path === "/v1/agents" &&
            new URLSearchParams(c.search).get("without_manager") === "true",
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "결제 봇" })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: "주인 없는 봇" })).toBeDefined();
    expect(main.queryByText("관리자가 없는 에이전트 1개")).toBeNull();
  });

  test("관리자가 아닌 구성원에게는 알림이 없다", async () => {
    renderAt("/agents", { ...meAs(memberMe()), ...routes });
    await screen.findByRole("link", { name: "주인 없는 봇" });
    expect(screen.queryByText("관리자가 없는 에이전트 1개")).toBeNull();
  });
});

describe("관리자 없는 에이전트: 상세", () => {
  const DETAIL = `/agents/${AGENT_ID}`;

  test("새 세션이 그대로 시작된다고 말하고, 버튼은 관리자 탭을 연다", async () => {
    const user = await setupUser();
    const server = agentServer({ ownerlessSince: SINCE });
    const { history } = renderAt(DETAIL, { ...meAs(me()), ...server.routes });
    expect(
      await screen.findByText("이 에이전트를 관리할 사람이 없습니다"),
    ).toBeDefined();
    expect(
      screen.getByText(/관리자가 없다는 이유로 새 세션이 막히지는 않습니다/),
    ).toBeDefined();
    expect(screen.queryByText(/막힙니다|2026\. 11\. 15\./)).toBeNull();
    await user.click(screen.getByRole("button", { name: "관리자 지정하기" }));
    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: "권한" }).getAttribute("aria-selected"),
      ).toBe("true"),
    );
    expect(history.location.search).toContain("tab=permissions");
  });

  test("아직 표시되지 않았어도 같은 안내를 보이고 날짜는 말하지 않는다", async () => {
    const server = agentServer({ ownerlessSince: null });
    renderAt(DETAIL, { ...meAs(me()), ...server.routes });
    expect(
      await screen.findByText(
        /관리자가 없다는 이유로 새 세션이 막히지는 않습니다/,
      ),
    ).toBeDefined();
    expect(screen.queryByText(/곧 정해집니다/)).toBeNull();
  });

  const DEPARTED = `GET /v1/agents/${AGENT_ID}/departed-requester-sessions`;
  const departedPath = DEPARTED.slice("GET ".length);
  const departed = (total: number) => ({
    [DEPARTED]: () => json(200, { items: [], total }),
  });

  test("요청자가 나간 세션은 수만 보이고, 그 세션만 거른 목록으로 간다", async () => {
    const server = agentServer();
    renderAt(DETAIL, { ...meAs(me()), ...server.routes, ...departed(2) });
    const link = await screen.findByRole("link", {
      name: "요청자가 나간 열린 세션 2개",
    });
    expect(link.getAttribute("href")).toBe(
      `/sessions?agent_id=${AGENT_ID}&left=1`,
    );
  });

  test("에이전트를 관리하지 않으면 묻지도 않는다", async () => {
    const server = agentServer({ ownerlessSince: SINCE, actions: [] });
    const { api } = renderAt(DETAIL, {
      ...meAs(memberMe()),
      ...server.routes,
      // The fake member leads the managing team unless it has no team.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      ...departed(2),
    });
    await screen.findByText("이 에이전트를 관리할 사람이 없습니다");
    expect(screen.queryByText(/요청자가 나간/)).toBeNull();
    expect(api.calls.some((c) => c.path === departedPath)).toBe(false);
  });

  test("읽지 못하면 없는 것으로 치지 않고 다시 시도하게 한다", async () => {
    const server = agentServer();
    renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      [DEPARTED]: () => apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    const failed = await screen.findByText(
      /요청자가 나간 세션을 불러오지 못했습니다/,
    );
    expect(
      within(failed).getByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
  });

  test("없으면 아무것도 보이지 않는다", async () => {
    const server = agentServer();
    const { api } = renderAt(DETAIL, {
      ...meAs(me()),
      ...server.routes,
      ...departed(0),
    });
    await screen.findByRole("tab", { name: "권한" });
    await waitFor(() =>
      expect(api.calls.some((c) => c.path === departedPath)).toBe(true),
    );
    expect(screen.queryByText(/요청자가 나간/)).toBeNull();
  });
});
