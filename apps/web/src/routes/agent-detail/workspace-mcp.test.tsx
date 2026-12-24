import { describe, expect, test } from "bun:test";
import type { AgentWorkspaceMcpServer } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { act, renderAt, screen, waitFor, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=connect`;
const SERVERS = `/v1/agents/${AGENT_ID}/mcp/workspace-servers`;
const id = (n: number) => `3f2b1c4d-0000-4000-8000-00000000000${n}`;

function server(
  n: number,
  over: Partial<AgentWorkspaceMcpServer> = {},
): AgentWorkspaceMcpServer {
  return {
    server_id: id(n),
    name: `srv-${n}`,
    on: false,
    state: "active",
    connected_by: { user_id: USER_ID, display_name: "Owner" },
    tool_count: 0,
    tool_default: "read_only",
    tools: [],
    ...over,
  };
}

const section = async () =>
  (
    await screen.findByRole("heading", { name: "워크스페이스 MCP 서버" })
  ).closest("section") as HTMLElement;

const puts = (api: {
  calls: { method: string; path: string; body: unknown }[];
}) => api.calls.filter((c) => c.method === "PUT" && c.path === SERVERS);

describe("에이전트의 워크스페이스 MCP 서버", () => {
  test("turning one on sends the whole set and keeps the others", async () => {
    const items = [
      server(1, { on: true }),
      server(2),
      server(3, { state: "none", connected_by: null, tool_count: 0 }),
    ];
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`PUT ${SERVERS}`]: () =>
        json(200, {
          servers: {
            items: items.map((item) =>
              item.server_id === id(2) ? { ...item, on: true } : item,
            ),
          },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const mcp = await section();
    const row = (name: string) =>
      within(mcp)
        .getAllByRole("listitem")
        .find((item) => item.textContent?.includes(name)) as HTMLElement;
    await within(mcp).findByRole("switch", { name: "srv-2 켜기" });
    expect(mcp.textContent).not.toContain("등록한 서버가 없습니다");
    expect(row("srv-1").textContent).toContain("Owner의 외부 계정으로 동작");
    expect(row("srv-3").textContent).toContain(
      "연결 전에는 도구가 보이지 않습니다.",
    );
    await user.click(within(mcp).getByRole("switch", { name: "srv-2 켜기" }));
    expect(
      await within(mcp).findByText("켠 서버를 저장했습니다."),
    ).toBeDefined();
    expect(puts(api).map((c) => c.body)).toEqual([
      { server_ids: [id(1), id(2)], seen_server_ids: [id(1), id(2), id(3)] },
    ]);
    expect(
      within(mcp)
        .getByRole("switch", { name: "srv-2 켜기" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("a server on for the agent but left out of its session says why; one that is off or rides says nothing", async () => {
    const items = [
      server(1, { on: true, session_left_out: "session_full" }),
      server(2, { on: false, session_left_out: "session_full" }),
      server(3, { on: true }),
    ];
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items }),
    });
    const mcp = await section();
    await within(mcp).findByRole("switch", { name: "srv-1 켜기" });
    const row = (name: string) =>
      within(mcp)
        .getAllByRole("listitem")
        .find((item) => item.textContent?.includes(name)) as HTMLElement;
    expect(row("srv-1").textContent).toContain(
      "서버를 2 MiB까지 차례대로 싣는데, 이 서버 앞에서 가득 차 이번 세션에는 빠집니다.",
    );
    expect(row("srv-2").textContent).not.toContain("2 MiB");
    expect(row("srv-3").textContent).not.toContain("2 MiB");
  });

  test("every server is on by default; turning one off sends the rest", async () => {
    const items = [1, 2, 3].map((n) => server(n, { on: true }));
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`PUT ${SERVERS}`]: () =>
        json(200, {
          servers: {
            items: items.map((item) =>
              item.server_id === id(2) ? { ...item, on: false } : item,
            ),
          },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const mcp = await section();
    expect(mcp.textContent).toContain(
      "워크스페이스에 등록한 MCP 서버는 기본으로 씁니다.",
    );
    await user.click(
      await within(mcp).findByRole("switch", { name: "srv-2 켜기" }),
    );
    expect(
      await within(mcp).findByText("켠 서버를 저장했습니다."),
    ).toBeDefined();
    expect(puts(api).map((c) => c.body)).toEqual([
      { server_ids: [id(1), id(3)], seen_server_ids: [id(1), id(2), id(3)] },
    ]);
  });

  test("a refused save says why and reads the list again", async () => {
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items: [server(1)] }),
      [`PUT ${SERVERS}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "server_unknown",
        }),
    });
    const user = await setupUser();
    const mcp = await section();
    const reads = () =>
      api.calls.filter((c) => c.method === "GET" && c.path === SERVERS).length;
    await user.click(
      await within(mcp).findByRole("switch", { name: "srv-1 켜기" }),
    );
    expect(
      await within(mcp).findByText(/워크스페이스에 없는 서버입니다/),
    ).toBeDefined();
    // On opening, before the save and after its refusal.
    await waitFor(() => expect(reads()).toBe(3));
    expect(
      within(mcp)
        .getByRole("switch", { name: "srv-1 켜기" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  test("a switch keeps what someone else changed since the page was read", async () => {
    let items = [1, 2, 3].map((n) => server(n, { on: true }));
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`PUT ${SERVERS}`]: () =>
        json(200, { servers: { items }, receipt_id: RECEIPT_ID }),
    });
    const toggle = await within(await section()).findByRole("switch", {
      name: "srv-2 켜기",
    });
    items = [
      server(1, { on: false }),
      server(2, { on: true }),
      server(3, { on: true }),
    ];
    await (await setupUser()).click(toggle);
    await waitFor(() =>
      expect(puts(api).map((c) => c.body)).toEqual([
        { server_ids: [id(3)], seen_server_ids: [id(1), id(2), id(3)] },
      ]),
    );
  });

  test("a save still running when the page is left is kept, and shows on return", async () => {
    let items = [server(1, { on: true })];
    const gate = Promise.withResolvers<void>();
    const { api, history } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`PUT ${SERVERS}`]: async () => {
        await gate.promise;
        items = [server(1, { on: false })];
        return json(200, { servers: { items }, receipt_id: RECEIPT_ID });
      },
    });
    const toggle = async () =>
      within(await section()).findByRole("switch", { name: "srv-1 켜기" });
    await (await setupUser()).click(await toggle());
    await waitFor(() => expect(puts(api)).toHaveLength(1));
    await act(async () => history.push("/"));
    gate.resolve();
    await act(async () => history.push(ACCESS));
    await waitFor(async () =>
      expect((await toggle()).getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("someone who may not read it gets the reason and no switches", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      [`GET ${SERVERS}`]: () => apiError(403, "FORBIDDEN", "forbidden"),
    });
    const mcp = await section();
    await waitFor(() =>
      expect(within(mcp).queryAllByRole("switch")).toHaveLength(0),
    );
    expect(mcp.textContent).toMatch(/권한/);
  });
});
