import { describe, expect, test } from "bun:test";
import type {
  AgentMcpConnection,
  AgentWorkspaceMcpServer,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { workspaceMcpKo } from "../../i18n/workspace-mcp.ts";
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
import { mcpSignInOf } from "../mcp-sign-in-mark.ts";

const { act, cleanup, renderAt, screen, waitFor, within } = await appHarness();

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

describe("에이전트 계정 연결", () => {
  const ko = (key: keyof typeof workspaceMcpKo, name: string) =>
    workspaceMcpKo[key].replace("{name}", name);
  const USE = workspaceMcpKo["agentMcpConnection.use"];
  const own = (over: Partial<AgentMcpConnection> = {}): AgentMcpConnection => ({
    allowed: true,
    accepted_auth_kinds: ["bearer", "oauth"],
    auth_kind: null,
    bearer_last4: null,
    state: "none",
    reauth_reason: null,
    connected_by: null,
    connected_at: null,
    ...over,
  });
  const rowIn = (mcp: HTMLElement, name: string) =>
    within(mcp)
      .getAllByRole("listitem")
      .find((item) => item.textContent?.includes(name)) as HTMLElement;
  const writes = (api: {
    calls: { method: string; path: string; body: unknown }[];
  }) => api.calls.filter((c) => c.method !== "GET");

  test("a row shows the agent's own account apart: how it signs in, its last four and where it is used; a server before it shows nothing", async () => {
    const items = [
      server(1, {
        agent_connection: own({
          auth_kind: "bearer",
          bearer_last4: "x9k2",
          state: "active",
          connected_by: { user_id: USER_ID, display_name: "Ada" },
          connected_at: "2026-12-01T00:00:00.000Z",
        }),
      }),
      server(2),
    ];
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items }),
    });
    const mcp = await section();
    await within(mcp).findByRole("switch", { name: "srv-1 켜기" });
    const first = rowIn(mcp, "srv-1");
    expect(first.textContent).toContain(
      workspaceMcpKo["agentMcpConnection.title"],
    );
    expect(first.textContent).toContain("Ada이(가) 연결함");
    expect(first.textContent).toContain(
      workspaceMcpKo["workspaceMcp.auth.bearer"],
    );
    expect(first.textContent).toContain(
      `${workspaceMcpKo["workspaceMcp.lastFour"]} x9k2`,
    );
    expect(first.textContent).toContain(USE);
    expect(
      within(first).getByRole("button", {
        name: ko("agentMcpConnection.tokenFor", "srv-1"),
      }),
    ).toBeDefined();
    expect(
      within(first).getByRole("button", {
        name: ko("agentMcpConnection.disconnectFor", "srv-1"),
      }),
    ).toBeDefined();
    expect(rowIn(mcp, "srv-2").textContent).not.toContain(USE);
  });

  test("a server that takes both offers the token before the sign-in; one that takes a token alone offers no sign-in", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            server(1, { agent_connection: own() }),
            server(2, {
              agent_connection: own({ accepted_auth_kinds: ["bearer"] }),
            }),
          ],
        }),
    });
    const mcp = await section();
    const button = (key: keyof typeof workspaceMcpKo, name: string) =>
      within(mcp).queryByRole("button", { name: ko(key, name) });
    await within(mcp).findByRole("button", {
      name: ko("agentMcpConnection.tokenFor", "srv-1"),
    });
    const put = button("agentMcpConnection.tokenFor", "srv-1") as HTMLElement;
    const signIn = button(
      "agentMcpConnection.signInFor",
      "srv-1",
    ) as HTMLElement;
    expect(
      put.compareDocumentPosition(signIn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    // Nothing to end yet.
    expect(button("agentMcpConnection.disconnectFor", "srv-1")).toBe(null);
    expect(button("agentMcpConnection.tokenFor", "srv-2")).not.toBe(null);
    expect(button("agentMcpConnection.signInFor", "srv-2")).toBe(null);
  });

  test("a server that takes no agent account says so and offers no buttons, to someone who manages the agent too", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [server(1, { agent_connection: own({ allowed: false }) })],
        }),
    });
    const mcp = await section();
    expect(
      await within(mcp).findByText(
        workspaceMcpKo["agentMcpConnection.notTaken"],
      ),
    ).toBeDefined();
    for (const key of [
      "agentMcpConnection.tokenFor",
      "agentMcpConnection.signInFor",
      "agentMcpConnection.disconnectFor",
    ] as const)
      expect(
        within(mcp).queryByRole("button", { name: ko(key, "srv-1") }),
      ).toBe(null);
    expect(mcp.textContent).not.toContain(USE);
  });

  describe("why a server shows no tools", () => {
    const YET = workspaceMcpKo["agentMcpConnection.noToolsYet"];
    const OFF = workspaceMcpKo["agentMcpConnection.noToolsWorkspaceOff"];
    const shown = async (over: Partial<AgentWorkspaceMcpServer>) => {
      renderAt(ACCESS, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${SERVERS}`]: () => json(200, { items: [server(1, over)] }),
      });
      const mcp = await section();
      await within(mcp).findByRole("switch", { name: "srv-1 켜기" });
      return rowIn(mcp, "srv-1").textContent ?? "";
    };
    const unread = { state: "none", connected_by: null } as const;

    test("the workspace was never connected: asks for its connection, before and after the agent's own", async () => {
      const before = await shown({
        ...unread,
        agent_connection: own({ workspace_allowed: true }),
      });
      expect(before).toContain(YET);
      expect(before).not.toContain(OFF);
      cleanup();
      const after = await shown({
        ...unread,
        agent_connection: own({
          workspace_allowed: true,
          auth_kind: "bearer",
          state: "active",
        }),
      });
      expect(after).toContain(YET);
    });

    test("the server does not take the workspace's connection: says why and asks for nothing", async () => {
      const text = await shown({
        ...unread,
        agent_connection: own({ workspace_allowed: false }),
      });
      expect(text).toContain(OFF);
      expect(text).not.toContain("요청하세요");
    });

    test("nothing is said when the workspace is connected, when tools read before are still there, or when the server takes no agent account", async () => {
      for (const over of [
        { agent_connection: own({ workspace_allowed: true }) },
        {
          ...unread,
          tool_count: 2,
          agent_connection: own({ workspace_allowed: true }),
        },
        {
          ...unread,
          agent_connection: own({ allowed: false, workspace_allowed: true }),
        },
      ]) {
        const text = await shown(over);
        expect(text).not.toContain(YET);
        expect(text).not.toContain(OFF);
        cleanup();
      }
    });
  });

  test("a manager puts in the agent's token on the agent's path, and the answer shows", async () => {
    const value = crypto.randomUUID();
    const before = [server(1, { agent_connection: own() })];
    const after = [
      server(1, {
        agent_connection: own({
          auth_kind: "bearer",
          state: "active",
          connected_by: { user_id: USER_ID, display_name: "Owner" },
          connected_at: "2026-12-01T00:00:00.000Z",
        }),
      }),
    ];
    const { api, services } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items: before }),
      [`PUT ${SERVERS}/${id(1)}/token`]: () =>
        json(200, { servers: { items: after } }),
    });
    const user = await setupUser();
    const mcp = await section();
    await user.click(
      await within(mcp).findByRole("button", {
        name: ko("agentMcpConnection.tokenFor", "srv-1"),
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(
      dialog.querySelector('input[name="token"]') as HTMLInputElement,
      value,
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await within(mcp).findByText(
        ko("agentMcpConnection.tokenSaved", "srv-1"),
      ),
    ).toBeDefined();
    expect(writes(api).map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", `${SERVERS}/${id(1)}/token`, { token: value }],
    ]);
    expect(rowIn(mcp, "srv-1").textContent).toContain("Owner이(가) 연결함");
    await waitFor(() =>
      expect(services.queryClient.getMutationCache().getAll()).toEqual([]),
    );
  });

  test("a sign-in asks first, then leaves for the authorization server marked as this agent's", async () => {
    const authorization = "https://auth.example.com/authorize?state=s1";
    sessionStorage.clear();
    const { api, left } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, { items: [server(1, { agent_connection: own() })] }),
      [`POST ${SERVERS}/${id(1)}/oauth/start`]: () =>
        json(200, {
          authorization_url: authorization,
          expires_at: "2026-12-01T00:10:00.000Z",
        }),
    });
    const user = await setupUser();
    const mcp = await section();
    await user.click(
      await within(mcp).findByRole("button", {
        name: ko("agentMcpConnection.signInFor", "srv-1"),
      }),
    );
    const confirm = await screen.findByRole("dialog");
    expect(confirm.textContent).toContain(
      workspaceMcpKo["agentMcpConnection.signInConsequence"],
    );
    expect(writes(api)).toEqual([]);
    await user.click(
      within(confirm).getByRole("button", {
        name: workspaceMcpKo["agentMcpConnection.signIn"],
      }),
    );
    await waitFor(() => expect(left).toEqual([authorization]));
    expect(writes(api).map((c) => c.path)).toEqual([
      `${SERVERS}/${id(1)}/oauth/start`,
    ]);
    expect(mcpSignInOf(id(1))).toEqual({ kind: "agent", id: AGENT_ID });
    sessionStorage.clear();
  });

  test("disconnect asks first and says when revocation was not accepted", async () => {
    const connected = own({
      state: "active",
      connected_by: { user_id: USER_ID, display_name: "Owner" },
      connected_at: "2026-12-01T00:00:00.000Z",
    });
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, { items: [server(1, { agent_connection: connected })] }),
      [`POST ${SERVERS}/${id(1)}/disconnect`]: () =>
        json(200, {
          servers: { items: [server(1, { agent_connection: own() })] },
          revoked: false,
        }),
    });
    const user = await setupUser();
    const mcp = await section();
    await user.click(
      await within(mcp).findByRole("button", {
        name: ko("agentMcpConnection.disconnectFor", "srv-1"),
      }),
    );
    const confirm = await screen.findByRole("dialog");
    expect(confirm.textContent).toContain(
      workspaceMcpKo["agentMcpConnection.disconnectConsequence"],
    );
    expect(writes(api)).toEqual([]);
    await user.click(
      within(confirm).getByRole("button", {
        name: workspaceMcpKo["agentMcpConnection.disconnect"],
      }),
    );
    expect(
      await within(mcp).findByText(
        ko("agentMcpConnection.disconnectedNotRevoked", "srv-1"),
      ),
    ).toBeDefined();
    expect(writes(api).map((c) => c.path)).toEqual([
      `${SERVERS}/${id(1)}/disconnect`,
    ]);
  });

  test("disconnecting a token says it is deleted here, not that anyone is asked to revoke it", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            server(1, {
              agent_connection: own({ auth_kind: "bearer", state: "active" }),
            }),
          ],
        }),
    });
    const user = await setupUser();
    await user.click(
      await within(await section()).findByRole("button", {
        name: ko("agentMcpConnection.disconnectFor", "srv-1"),
      }),
    );
    const said = (await screen.findByRole("dialog")).textContent;
    expect(said).toContain(
      workspaceMcpKo["agentMcpConnection.disconnectTokenConsequence"],
    );
    expect(said).not.toContain("인가 서버");
  });

  test("someone who reads the tab but does not manage the agent sees the account and no buttons for it", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      // In no team of the agent's, so not one of its admins.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            server(1, {
              agent_connection: own({ auth_kind: "bearer", state: "active" }),
            }),
          ],
        }),
    });
    const mcp = await section();
    expect(await within(mcp).findByText(USE)).toBeDefined();
    expect(
      within(mcp).queryByRole("button", {
        name: ko("agentMcpConnection.tokenFor", "srv-1"),
      }),
    ).toBe(null);
    expect(
      within(mcp).queryByRole("button", {
        name: ko("agentMcpConnection.disconnectFor", "srv-1"),
      }),
    ).toBe(null);
  });
});
