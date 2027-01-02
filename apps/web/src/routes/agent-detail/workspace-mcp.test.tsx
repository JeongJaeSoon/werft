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

const LIST = `/agents/${AGENT_ID}?tab=mcp`;
const pageOf = (name: string) => `${LIST}&server=${name}`;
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
    tools: [],
    ...over,
  };
}

const tool = (
  name: string,
  over: Partial<AgentWorkspaceMcpServer["tools"][number]> = {},
): AgentWorkspaceMcpServer["tools"][number] => ({
  name,
  description: null,
  read_only: true,
  permission: "allow",
  workspace_permission: "allow",
  ...over,
});

const routes = (
  items: readonly AgentWorkspaceMcpServer[],
  signedIn = me(),
) => ({
  ...agentServer().routes,
  "GET /v1/auth/me": () => json(200, signedIn),
  [`GET ${SERVERS}`]: () => json(200, { items }),
});

const section = async () =>
  (await screen.findByRole("heading", { level: 2, name: "서버" })).closest(
    "section",
  ) as HTMLElement;
const switchOf = (within_: HTMLElement, name: string) =>
  within(within_).findByRole("switch", { name: `${name} 켜기` });

/** What the list says of a server under its name: its state and its tools. */
const factsOf = async (mcp: HTMLElement, name: string) =>
  (await switchOf(mcp, name))
    .closest("li")
    ?.querySelector('[data-slot="server-facts"]')?.textContent;

const puts = (api: {
  calls: { method: string; path: string; body: unknown }[];
}) => api.calls.filter((c) => c.method === "PUT" && c.path === SERVERS);

describe("에이전트의 워크스페이스 MCP 서버", () => {
  test("turning one on sends that one", async () => {
    const items = [
      server(1, { on: true }),
      server(2),
      server(3, { state: "none", connected_by: null, tool_count: 0 }),
    ];
    const { api } = renderAt(LIST, {
      ...routes(items),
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
    const toggle = await switchOf(mcp, "srv-2");
    expect(mcp.textContent).not.toContain("등록한 서버가 없습니다");
    expect(await factsOf(mcp, "srv-3")).toContain(
      "연결 전에는 도구가 보이지 않습니다.",
    );
    await user.click(toggle);
    expect(await screen.findByText("켠 서버를 저장했습니다.")).toBeDefined();
    expect(puts(api).map((c) => c.body)).toEqual([{ add_server_ids: [id(2)] }]);
    expect((await switchOf(mcp, "srv-2")).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  test("a server on for the agent but left out of its session says so, and its page says why; one that is off or rides says nothing", async () => {
    const items = [
      server(1, { on: true, session_left_out: "session_full" }),
      server(2, { on: false, session_left_out: "session_full" }),
      server(3, { on: true }),
    ];
    const short = workspaceMcpKo["workspaceMcp.leftOut.short"];
    const why =
      "서버를 2 MiB까지 차례대로 싣는데, 이 서버 앞에서 가득 차 이번 세션에는 빠집니다.";
    renderAt(LIST, routes(items));
    const mcp = await section();
    const says = async (name: string) =>
      (await switchOf(mcp, name)).closest("li")?.textContent?.includes(short);
    expect(await says("srv-1")).toBe(true);
    expect(await says("srv-2")).toBe(false);
    expect(await says("srv-3")).toBe(false);
    cleanup();
    for (const [name, told] of [
      ["srv-1", true],
      ["srv-2", false],
    ] as const) {
      renderAt(pageOf(name), routes(items));
      const main = await screen.findByRole("main");
      await switchOf(main, name);
      expect(main.textContent?.includes(why)).toBe(told);
      cleanup();
    }
  });

  test("turning one off sends that one", async () => {
    const items = [1, 2, 3].map((n) => server(n, { on: true }));
    const { api } = renderAt(LIST, {
      ...routes(items),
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
    await user.click(await switchOf(mcp, "srv-2"));
    expect(await screen.findByText("켠 서버를 저장했습니다.")).toBeDefined();
    await screen.findByRole("heading", {
      level: 1,
      description:
        /^워크스페이스에 등록한 서버입니다\. 쓰지 않을 것은 끕니다\./,
    });
    expect(puts(api).map((c) => c.body)).toEqual([
      { remove_server_ids: [id(2)] },
    ]);
  });

  test("a refused save says why and reads the list again", async () => {
    const { api } = renderAt(LIST, {
      ...routes([server(1)]),
      [`PUT ${SERVERS}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "server_unknown",
        }),
    });
    const user = await setupUser();
    const mcp = await section();
    const reads = () =>
      api.calls.filter((c) => c.method === "GET" && c.path === SERVERS).length;
    await user.click(await switchOf(mcp, "srv-1"));
    expect(
      await screen.findByText(/워크스페이스에 없는 서버입니다/),
    ).toBeDefined();
    // On opening and after the refusal.
    await waitFor(() => expect(reads()).toBe(2));
    expect((await switchOf(mcp, "srv-1")).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  test("a switch keeps what someone else changed since the page was read", async () => {
    let items = [1, 2, 3].map((n) => server(n, { on: true }));
    const { api } = renderAt(LIST, {
      ...routes([]),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`PUT ${SERVERS}`]: () =>
        json(200, { servers: { items }, receipt_id: RECEIPT_ID }),
    });
    const toggle = await switchOf(await section(), "srv-2");
    items = [
      server(1, { on: false }),
      server(2, { on: true }),
      server(3, { on: true }),
    ];
    await (await setupUser()).click(toggle);
    await waitFor(() =>
      expect(puts(api).map((c) => c.body)).toEqual([
        { remove_server_ids: [id(2)] },
      ]),
    );
  });

  test("a save still running when the page is left is kept, and shows on return", async () => {
    let items = [server(1, { on: true })];
    const gate = Promise.withResolvers<void>();
    const { api, history } = renderAt(LIST, {
      ...routes([]),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`PUT ${SERVERS}`]: async () => {
        await gate.promise;
        items = [server(1, { on: false })];
        return json(200, { servers: { items }, receipt_id: RECEIPT_ID });
      },
    });
    const toggle = async () => switchOf(await section(), "srv-1");
    await (await setupUser()).click(await toggle());
    await waitFor(() => expect(puts(api)).toHaveLength(1));
    await act(async () => history.push("/"));
    gate.resolve();
    await act(async () => history.push(LIST));
    await waitFor(async () =>
      expect((await toggle()).getAttribute("aria-checked")).toBe("false"),
    );
  });

  test("someone who may not read it gets the reason and no switches", async () => {
    renderAt(LIST, {
      ...routes([], memberMe()),
      [`GET ${SERVERS}`]: () => apiError(403, "FORBIDDEN", "forbidden"),
    });
    const mcp = await section();
    await waitFor(() =>
      expect(mcp.textContent).toMatch(/에이전트 관리자와 오너만/),
    );
    expect(within(mcp).queryAllByRole("switch")).toHaveLength(0);
  });

  test("a server's name opens its own page, where the same switch stands and the trail leads back", async () => {
    const items = [server(1, { on: true }), server(2)];
    const { api } = renderAt(LIST, {
      ...routes(items),
      [`PUT ${SERVERS}`]: () =>
        json(200, {
          servers: { items: [server(1), server(2)] },
          receipt_id: RECEIPT_ID,
        }),
    });
    const user = await setupUser();
    const mcp = await section();
    await user.click(await within(mcp).findByRole("link", { name: "srv-1" }));
    await screen.findByRole("heading", { level: 1, name: "srv-1" });
    const main = screen.getByRole("main");
    const toggle = await switchOf(main, "srv-1");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    await waitFor(() =>
      expect(puts(api).map((c) => c.body)).toEqual([
        { remove_server_ids: [id(1)] },
      ]),
    );
    const trail = screen.getByRole("navigation", { name: "위치" });
    await user.click(within(trail).getByRole("link", { name: "MCP 서버" }));
    expect(await section()).toBeDefined();
  });

  test("a name no server has says so", async () => {
    renderAt(pageOf("gone"), routes([server(1)]));
    expect(
      await screen.findByText(workspaceMcpKo["workspaceMcp.notFound"]),
    ).toBeDefined();
  });

  test("a row says how many tools have a permission of the agent's own", async () => {
    renderAt(
      LIST,
      routes([
        server(1, {
          tool_count: 3,
          tools: [
            tool("search", { permission: "block" }),
            tool("look", { permission: "ask" }),
            tool("edit", { permission: "ask", workspace_permission: "ask" }),
          ],
        }),
        server(2, { tool_count: 1, tools: [tool("search")] }),
      ]),
    );
    const mcp = await section();
    expect(await factsOf(mcp, "srv-1")).toEndWith("도구 3개 · 2개 따로 정함");
    expect(await factsOf(mcp, "srv-2")).toEndWith("도구 1개");
  });
});

describe("에이전트 계정 연결", () => {
  const ko = (key: keyof typeof workspaceMcpKo, name = "srv-1") =>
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
  const writes = (api: {
    calls: { method: string; path: string; body: unknown }[];
  }) => api.calls.filter((c) => c.method !== "GET");
  /** The page of the one server, once it shows. */
  const opened = async () => {
    const main = await screen.findByRole("main");
    await switchOf(main, "srv-1");
    return main;
  };
  /** The row of the agent's own account. */
  const accountIn = (main: HTMLElement) =>
    within(main).getByText(ko("agentMcpConnection.title")).closest("li")
      ?.textContent;
  const buttonIn = (main: HTMLElement, key: keyof typeof workspaceMcpKo) =>
    within(main).queryByRole("button", { name: ko(key) });

  test("a server's page shows the agent's own account apart: who connected it, how it signs in and its last four; a server before it shows none", async () => {
    const connected = server(1, {
      agent_connection: own({
        auth_kind: "bearer",
        bearer_last4: "x9k2",
        state: "active",
        connected_by: { user_id: USER_ID, display_name: "Ada" },
        connected_at: "2026-12-01T00:00:00.000Z",
      }),
    });
    renderAt(pageOf("srv-1"), routes([connected]));
    const main = await opened();
    const said = accountIn(main);
    expect(said).toContain("Ada");
    expect(said).toContain(ko("workspaceMcp.auth.bearer"));
    expect(said).toContain(`${ko("workspaceMcp.lastFour")} x9k2`);
    expect(main.textContent).toContain(USE);
    // The workspace's stands beside it.
    expect(
      within(main)
        .getByText(ko("agentMcpConnection.workspaceAccount"))
        .closest("li")?.textContent,
    ).toContain("Owner");
    expect(buttonIn(main, "agentMcpConnection.tokenFor")).not.toBeNull();
    expect(buttonIn(main, "agentMcpConnection.disconnectFor")).not.toBeNull();
    cleanup();
    renderAt(pageOf("srv-1"), routes([server(1)]));
    const before = await opened();
    expect(before.textContent).not.toContain(USE);
    expect(before.textContent).not.toContain(ko("agentMcpConnection.title"));
  });

  test("the agent's changed tools show on the list, then by name on the server's page once read again", async () => {
    const active = (over: Partial<AgentMcpConnection> = {}) =>
      own({ state: "active", tool_count: 1, ...over });
    const unread = { added: 1, now_writes: 0, now_reads: 0, removed: 0 };
    let items = [
      server(1, { agent_connection: active({ tools_unread: unread }) }),
    ];
    const { api } = renderAt(LIST, {
      ...routes([]),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`POST ${SERVERS}/${id(1)}/tools/refresh`]: () => {
        const tools = [
          tool("create_issue", {
            read_only: false,
            permission: "block",
            workspace_permission: "block",
            off: "new",
          }),
        ];
        items = [server(1, { tools, agent_connection: active() })];
        const tool_changes = {
          added: ["create_issue"],
          now_writes: [],
          now_reads: [],
          removed: [],
        };
        return json(200, {
          servers: {
            items: [
              server(1, { tools, agent_connection: active({ tool_changes }) }),
            ],
          },
        });
      },
    });
    const mcp = await section();
    await within(mcp).findByText("도구 1개 바뀜");
    const user = await setupUser();
    await user.click(within(mcp).getByRole("link", { name: "srv-1" }));
    const main = await opened();
    await user.click(
      within(main).getByRole("button", { name: "도구 다시 읽기" }),
    );
    await within(main).findByText("도구 1개가 바뀌었습니다");
    expect(main.textContent).toContain("새 도구 1개: create_issue");
    expect(writes(api).map(({ path }) => path)).toEqual([
      `${SERVERS}/${id(1)}/tools/refresh`,
    ]);
  });

  test.each([
    [3, "전에 읽은 목록을 그대로 둡니다. 잠시 뒤 다시 읽어 주세요."],
    [
      null,
      "끝까지 읽을 때까지 이 계정의 도구는 쓸 수 없습니다. 잠시 뒤 다시 읽어 주세요.",
    ],
  ])(
    "reading again that stops short says whether a list stays: %p tools",
    async (tool_count, says) => {
      renderAt(pageOf("srv-1"), {
        ...routes([
          server(1, { agent_connection: own({ state: "active", tool_count }) }),
        ]),
        [`POST ${SERVERS}/${id(1)}/tools/refresh`]: () => {
          const agent_connection = own({
            state: "active",
            tool_count,
            tool_changes: {
              added: [],
              now_writes: [],
              now_reads: [],
              removed: [],
              unfinished: true,
            },
          });
          return json(200, {
            servers: { items: [server(1, { agent_connection })] },
          });
        },
      });
      const user = await setupUser();
      const main = await opened();
      await user.click(
        within(main).getByRole("button", {
          name: ko("agentMcpConnection.refreshFor"),
        }),
      );
      expect(
        (await screen.findByText(/도구 목록을 끝까지 읽지 못/)).textContent,
      ).toEndWith(says);
    },
  );

  test.each([
    [{}, 1],
    // One who does not manage the agent sees the account, with nothing to press.
    [{ actions: [] }, 0],
  ])(
    "a link to one server opens its page, where a manager connects it: %#",
    async (viewer, ways) => {
      renderAt(pageOf("srv-1"), {
        ...routes(
          [1, 2].map((n) => server(n, { agent_connection: own() })),
          memberMe(),
        ),
        ...agentServer(viewer).routes,
        // In no team of the agent's, so not one of its owners.
        "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      });
      const main = await opened();
      expect(main.textContent).toContain(USE);
      expect(
        within(main).queryAllByRole("button", {
          name: ko("agentMcpConnection.tokenFor"),
        }),
      ).toHaveLength(ways);
    },
  );

  test("a server that takes both offers the token before the sign-in; one that takes a token alone offers no sign-in", async () => {
    renderAt(pageOf("srv-1"), routes([server(1, { agent_connection: own() })]));
    const both = await opened();
    const put = buttonIn(both, "agentMcpConnection.tokenFor") as HTMLElement;
    const signIn = buttonIn(
      both,
      "agentMcpConnection.signInFor",
    ) as HTMLElement;
    expect(
      put.compareDocumentPosition(signIn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    // Nothing to end yet.
    expect(buttonIn(both, "agentMcpConnection.disconnectFor") === null).toBe(
      true,
    );
    cleanup();
    renderAt(
      pageOf("srv-1"),
      routes([
        server(1, {
          agent_connection: own({ accepted_auth_kinds: ["bearer"] }),
        }),
      ]),
    );
    const alone = await opened();
    expect(buttonIn(alone, "agentMcpConnection.tokenFor") === null).toBe(false);
    expect(buttonIn(alone, "agentMcpConnection.signInFor") === null).toBe(true);
  });

  test("a server that takes no agent account says so and offers no buttons, to someone who manages the agent too", async () => {
    renderAt(
      pageOf("srv-1"),
      routes([server(1, { agent_connection: own({ allowed: false }) })]),
    );
    const main = await opened();
    expect(
      within(main).getByText(ko("agentMcpConnection.notTaken")),
    ).toBeDefined();
    for (const key of [
      "agentMcpConnection.tokenFor",
      "agentMcpConnection.signInFor",
      "agentMcpConnection.disconnectFor",
    ] as const)
      expect(buttonIn(main, key) === null).toBe(true);
    expect(main.textContent).not.toContain(USE);
  });

  test("a server the workspace is not connected to shows no tools until the agent's own account is, and then how many it lists to it", async () => {
    const before = ko("agentWorkspaceMcp.notConnected");
    for (const [connection, says, not] of [
      [own(), before, "도구 3개"],
      [own({ state: "needs_reauth", tool_count: 3 }), before, "도구 3개"],
      [own({ state: "active", tool_count: 3 }), "도구 3개", before],
    ] as const) {
      renderAt(
        LIST,
        routes([
          server(1, {
            state: "none",
            connected_by: null,
            agent_connection: connection,
          }),
        ]),
      );
      const text = await factsOf(await section(), "srv-1");
      expect(text).toContain(says);
      expect(text).not.toContain(not);
      cleanup();
    }
  });

  test("a row counts the tools of the account that stands: the workspace's alone, the agent's alone, the agent's over both", async () => {
    const agents = own({ state: "active", tool_count: 3 });
    const none = { state: "none", connected_by: null } as const;
    renderAt(
      LIST,
      routes([
        server(1, { tool_count: 5 }),
        server(2, { ...none, agent_connection: agents }),
        server(3, { tool_count: 5, agent_connection: agents }),
      ]),
    );
    const mcp = await section();
    expect(await factsOf(mcp, "srv-1")).toEndWith("도구 5개");
    expect(await factsOf(mcp, "srv-2")).toEndWith("도구 3개");
    expect(await factsOf(mcp, "srv-3")).toEndWith("도구 3개");
  });

  test("a tool no account lists now is not counted, and one of the agent's cut account is not taken off the workspace's count", async () => {
    renderAt(
      LIST,
      routes([
        server(1, {
          tool_count: 1,
          tools: [
            tool("search"),
            tool("file_report", {
              unavailable: true,
              agent_account_only: true,
            }),
          ],
        }),
        server(2, {
          tool_count: 2,
          tools: [tool("a"), tool("b", { unavailable: true })],
        }),
      ]),
    );
    const mcp = await section();
    expect(await factsOf(mcp, "srv-1")).toEndWith("도구 1개");
    expect(await factsOf(mcp, "srv-2")).toEndWith("도구 1개");
  });

  test("where the agent's own account was never listed its tools, no other account's number stands in", async () => {
    renderAt(
      LIST,
      routes([
        server(1, {
          tool_count: 5,
          agent_connection: own({ state: "active", tool_count: null }),
        }),
      ]),
    );
    expect(await factsOf(await section(), "srv-1")).not.toContain("5");
  });

  test("a manager puts in the agent's token on the agent's path, and the answer shows", async () => {
    const value = crypto.randomUUID();
    const after = server(1, {
      agent_connection: own({
        auth_kind: "bearer",
        state: "active",
        connected_by: { user_id: USER_ID, display_name: "Ada" },
        connected_at: "2026-12-01T00:00:00.000Z",
      }),
    });
    const { api, services } = renderAt(pageOf("srv-1"), {
      ...routes([server(1, { agent_connection: own() })]),
      [`PUT ${SERVERS}/${id(1)}/token`]: () =>
        json(200, { servers: { items: [after] } }),
    });
    const user = await setupUser();
    const main = await opened();
    await user.click(
      buttonIn(main, "agentMcpConnection.tokenFor") as HTMLElement,
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(
      dialog.querySelector('input[name="token"]') as HTMLInputElement,
      value,
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText(ko("agentMcpConnection.tokenSaved")),
    ).toBeDefined();
    expect(writes(api).map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", `${SERVERS}/${id(1)}/token`, { token: value }],
    ]);
    expect(accountIn(main)).toContain("Ada");
    await waitFor(() =>
      expect(services.queryClient.getMutationCache().getAll()).toEqual([]),
    );
  });

  test("a sign-in asks first, then leaves for the authorization server marked as this agent's", async () => {
    const authorization = "https://auth.example.com/authorize?state=s1";
    sessionStorage.clear();
    const { api, left } = renderAt(pageOf("srv-1"), {
      ...routes([server(1, { agent_connection: own() })]),
      [`POST ${SERVERS}/${id(1)}/oauth/start`]: () =>
        json(200, {
          authorization_url: authorization,
          expires_at: "2026-12-01T00:10:00.000Z",
        }),
    });
    const user = await setupUser();
    const main = await opened();
    await user.click(
      buttonIn(main, "agentMcpConnection.signInFor") as HTMLElement,
    );
    const confirm = await screen.findByRole("dialog");
    expect(confirm.textContent).toContain(
      ko("agentMcpConnection.signInConsequence"),
    );
    expect(writes(api)).toEqual([]);
    await user.click(
      within(confirm).getByRole("button", {
        name: ko("agentMcpConnection.signIn"),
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
    const { api } = renderAt(pageOf("srv-1"), {
      ...routes([server(1, { agent_connection: connected })]),
      [`GET ${SERVERS}/${id(1)}/impact`]: () =>
        json(200, { agents: 1, channels: 4, routines: 2 }),
      [`POST ${SERVERS}/${id(1)}/disconnect`]: () =>
        json(200, {
          servers: { items: [server(1, { agent_connection: own() })] },
          revoked: false,
        }),
    });
    const user = await setupUser();
    const main = await opened();
    await user.click(
      buttonIn(main, "agentMcpConnection.disconnectFor") as HTMLElement,
    );
    const confirm = await screen.findByRole("dialog");
    expect(confirm.textContent).toContain(
      ko("agentMcpConnection.disconnectConsequence"),
    );
    expect(
      await within(confirm).findByText("영향받는 곳: 채널 4개, 루틴 2개"),
    ).toBeDefined();
    expect(writes(api)).toEqual([]);
    await user.click(
      within(confirm).getByRole("button", {
        name: ko("agentMcpConnection.disconnect"),
      }),
    );
    expect(
      await screen.findByText(ko("agentMcpConnection.disconnectedNotRevoked")),
    ).toBeDefined();
    expect(writes(api).map((c) => c.path)).toEqual([
      `${SERVERS}/${id(1)}/disconnect`,
    ]);
  });

  test("disconnecting a token says it is deleted here, not that anyone is asked to revoke it", async () => {
    renderAt(
      pageOf("srv-1"),
      routes([
        server(1, {
          agent_connection: own({ auth_kind: "bearer", state: "active" }),
        }),
      ]),
    );
    const user = await setupUser();
    const main = await opened();
    await user.click(
      buttonIn(main, "agentMcpConnection.disconnectFor") as HTMLElement,
    );
    const said = (await screen.findByRole("dialog")).textContent;
    expect(said).toContain(ko("agentMcpConnection.disconnectTokenConsequence"));
    expect(said).not.toContain("인가 서버");
  });
});
