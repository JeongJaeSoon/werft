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

const ACCESS = `/agents/${AGENT_ID}?tab=mcp`;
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
  (await screen.findByRole("heading", { level: 2, name: "서버" })).closest(
    "section",
  ) as HTMLElement;
const closedSection = section;

/** The server's row, and with it what is open under it. */
const rowText = (mcp: HTMLElement, name: string) => {
  const row = within(mcp)
    .getByRole("switch", { name: `${name} 켜기` })
    .closest("tr") as HTMLElement;
  const under = row.nextElementSibling;
  return `${row.textContent}${under?.id ? under.textContent : ""}`;
};

/** The section with every server open. */
const openedSection = async () => {
  const mcp = await closedSection();
  await within(mcp).findAllByRole("switch");
  const user = await setupUser();
  for (const button of within(mcp).queryAllByRole("button", {
    expanded: false,
  }))
    await user.click(button);
  return mcp;
};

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
    const mcp = await openedSection();
    await within(mcp).findByRole("switch", { name: "srv-2 켜기" });
    expect(mcp.textContent).not.toContain("등록한 서버가 없습니다");
    expect(rowText(mcp, "srv-1")).toContain("Owner의 외부 계정으로 동작");
    expect(rowText(mcp, "srv-3")).toContain(
      "연결 전에는 도구가 보이지 않습니다.",
    );
    await user.click(within(mcp).getByRole("switch", { name: "srv-2 켜기" }));
    expect(await screen.findByText("켠 서버를 저장했습니다.")).toBeDefined();
    expect(puts(api).map((c) => c.body)).toEqual([{ add_server_ids: [id(2)] }]);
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
    expect(rowText(mcp, "srv-1")).toContain(
      "서버를 2 MiB까지 차례대로 싣는데, 이 서버 앞에서 가득 차 이번 세션에는 빠집니다.",
    );
    expect(rowText(mcp, "srv-2")).not.toContain("2 MiB");
    expect(rowText(mcp, "srv-3")).not.toContain("2 MiB");
  });

  test("every server is on by default; turning one off sends that one", async () => {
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
    await screen.findByRole("heading", {
      level: 1,
      description:
        /^워크스페이스에 등록한 서버입니다\. 쓰지 않을 것은 끕니다\./,
    });
    await user.click(
      await within(mcp).findByRole("switch", { name: "srv-2 켜기" }),
    );
    expect(await screen.findByText("켠 서버를 저장했습니다.")).toBeDefined();
    expect(puts(api).map((c) => c.body)).toEqual([
      { remove_server_ids: [id(2)] },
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
      await screen.findByText(/워크스페이스에 없는 서버입니다/),
    ).toBeDefined();
    // On opening and after the refusal.
    await waitFor(() => expect(reads()).toBe(2));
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
        { remove_server_ids: [id(2)] },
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
    await waitFor(() =>
      expect(mcp.textContent).toMatch(/에이전트 관리자와 오너만/),
    );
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
  const section = openedSection;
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
    const first = rowText(mcp, "srv-1");
    expect(first).toContain(workspaceMcpKo["agentMcpConnection.title"]);
    expect(first).toContain("연결한 사람: Ada");
    expect(first).toContain(workspaceMcpKo["workspaceMcp.auth.bearer"]);
    expect(first).toContain(`${workspaceMcpKo["workspaceMcp.lastFour"]} x9k2`);
    expect(first).toContain(USE);
    expect(
      within(mcp).getByRole("button", {
        name: ko("agentMcpConnection.tokenFor", "srv-1"),
      }),
    ).toBeDefined();
    expect(
      within(mcp).getByRole("button", {
        name: ko("agentMcpConnection.disconnectFor", "srv-1"),
      }),
    ).toBeDefined();
    expect(rowText(mcp, "srv-2")).not.toContain(USE);
  });

  test.each([
    [me(), "MCP 서버 설정에서 켜기"],
    [memberMe(), "워크스페이스 오너가 켤 수 있습니다."],
  ])(
    "the agent's changed tools show on its row, then by name once read again, and who turns them on: %#",
    async (signedIn, who) => {
      const active = (over: Partial<AgentMcpConnection> = {}) =>
        own({ state: "active", tool_count: 1, ...over });
      let items = [
        server(1, {
          agent_connection: active({
            tools_unread: { added: 1, now_writes: 0, now_reads: 0, removed: 0 },
          }),
        }),
      ];
      const { api } = renderAt(ACCESS, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, signedIn),
        [`GET ${SERVERS}`]: () => json(200, { items }),
        [`POST ${SERVERS}/${id(1)}/tools/refresh`]: () => {
          const tools = [
            {
              name: "create_issue",
              read_only: false,
              workspace_allowed: false,
              off: "new" as const,
              agent_blocked: false,
            },
          ];
          items = [server(1, { tools, agent_connection: active() })];
          return json(200, {
            servers: {
              items: [
                server(1, {
                  tools,
                  agent_connection: active({
                    tool_changes: {
                      added: ["create_issue"],
                      now_writes: [],
                      now_reads: [],
                      removed: [],
                    },
                  }),
                }),
              ],
            },
          });
        },
      });
      const mcp = await section();
      const full = await within(mcp).findByText("새 도구 1개");
      // A phone's row says the sum in its place, first on its line of facts.
      expect(full.className).toContain("max-md:hidden");
      expect(
        mcp.querySelector('[data-slot="table-summary"]')?.textContent,
      ).toStartWith("도구 1개 바뀜 · ");
      const user = await setupUser();
      await user.click(
        within(mcp).getByRole("button", {
          name: "도구 다시 읽기",
        }),
      );
      await within(mcp).findByText("도구 1개가 바뀌었습니다");
      expect(mcp.textContent).toContain(
        "새 도구 1개: create_issue. 꺼져 있습니다.",
      );
      expect(mcp.textContent).toContain(who);
      expect(within(mcp).queryByRole("button", { name: /^create_issue/ })).toBe(
        null,
      );
      expect(within(mcp).queryByRole("checkbox")).toBeNull();
      expect(writes(api).map(({ path }) => path)).toEqual([
        `${SERVERS}/${id(1)}/tools/refresh`,
      ]);
    },
  );

  test.each([
    [3, "전에 읽은 목록을 그대로 둡니다. 잠시 뒤 다시 읽어 주세요."],
    [
      null,
      "끝까지 읽을 때까지 이 계정의 도구는 쓸 수 없습니다. 잠시 뒤 다시 읽어 주세요.",
    ],
  ])(
    "reading again that stops short says whether a list stays: %p tools",
    async (tool_count, says) => {
      const items = [
        server(1, { agent_connection: own({ state: "active", tool_count }) }),
      ];
      renderAt(ACCESS, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${SERVERS}`]: () => json(200, { items }),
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
      const mcp = await section();
      await user.click(
        within(mcp).getByRole("button", {
          name: ko("agentMcpConnection.refreshFor", "srv-1"),
        }),
      );
      expect(
        (await screen.findByText(/도구 목록을 끝까지 읽지 못/)).textContent,
      ).toEndWith(says);
    },
  );

  test("a server whose account must be connected again is open from the start; the others wait for a press", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            server(1, { agent_connection: own({ state: "active" }) }),
            server(2, { agent_connection: own({ state: "needs_reauth" }) }),
          ],
        }),
    });
    const mcp = await closedSection();
    const expanded = async (name: string) =>
      (await within(mcp).findByRole("button", { name })).getAttribute(
        "aria-expanded",
      );
    expect(await expanded("srv-1")).toBe("false");
    expect(await expanded("srv-2")).toBe("true");
  });

  test.each([
    [{}, 1],
    // One who does not manage the agent sees the row, with nothing to press.
    [{ actions: [] }, 0],
  ])(
    "a link to one server opens its row, where a manager connects it: %#",
    async (viewer, ways) => {
      renderAt(`${ACCESS}&server=srv-2`, {
        ...agentServer(viewer).routes,
        "GET /v1/auth/me": () => json(200, memberMe()),
        [`GET ${SERVERS}`]: () =>
          json(200, {
            items: [1, 2].map((n) => server(n, { agent_connection: own() })),
          }),
      });
      const mcp = await closedSection();
      const open = await within(mcp).findByRole("button", { expanded: true });
      expect(open.textContent).toEndWith("srv-2");
      expect(
        within(mcp).queryAllByRole("button", {
          name: "srv-2에 에이전트 token 넣기",
        }),
      ).toHaveLength(ways);
    },
  );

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

  test("a server the workspace is not connected to shows no tools until the agent's own account is, and then how many it lists to it", async () => {
    const before = workspaceMcpKo["agentWorkspaceMcp.notConnected"];
    for (const [connection, says, not] of [
      [own(), before, "도구 3개"],
      [own({ state: "needs_reauth", tool_count: 3 }), before, "도구 4개"],
      [own({ state: "active", tool_count: 3 }), "도구 3개", before],
    ] as const) {
      renderAt(ACCESS, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${SERVERS}`]: () =>
          json(200, {
            items: [
              server(1, {
                state: "none",
                connected_by: null,
                agent_connection: connection,
              }),
            ],
          }),
      });
      const mcp = await section();
      await within(mcp).findByRole("switch", { name: "srv-1 켜기" });
      const text = rowText(mcp, "srv-1");
      expect(text).toContain(says);
      expect(text).not.toContain(not);
      cleanup();
    }
  });

  test("a row counts the tools of the account that stands: the workspace's alone, the agent's alone, the agent's over both", async () => {
    const agents = own({ state: "active", tool_count: 3 });
    const none = { state: "none", connected_by: null } as const;
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            server(1, { tool_count: 5 }),
            server(2, { ...none, agent_connection: agents }),
            server(3, { tool_count: 5, agent_connection: agents }),
            // Both its accounts are out: what they listed cannot be used.
            server(4, {
              ...none,
              tool_count: 1,
              tools: [
                {
                  name: "search",
                  read_only: true,
                  workspace_allowed: true,
                  agent_blocked: false,
                  unavailable: true,
                },
              ],
            }),
          ],
        }),
    });
    const mcp = await section();
    await within(mcp).findByRole("switch", { name: "srv-1 켜기" });
    expect(
      [1, 2, 3, 4].map(
        (n) =>
          within(mcp)
            .getByRole("switch", { name: `srv-${n} 켜기` })
            .closest("tr")?.children[2]?.textContent,
      ),
    ).toEqual(["5", "3", "3", "0"]);
  });

  test("a tool of the agent's cut account is not taken off the workspace's count", async () => {
    const tool = (name: string, over: object = {}) => ({
      name,
      read_only: true,
      workspace_allowed: true,
      agent_blocked: false,
      ...over,
    });
    const gone = { unavailable: true, agent_account_only: true } as const;
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            // The workspace's stands, the agent's was disconnected.
            server(1, {
              tool_count: 1,
              tools: [tool("search"), tool("file_report", gone)],
            }),
            // Only the agent's was ever connected, and was disconnected.
            server(2, {
              state: "none",
              connected_by: null,
              tool_count: 0,
              tools: [tool("a", gone), tool("b", gone)],
            }),
          ],
        }),
    });
    const mcp = await section();
    await within(mcp).findByRole("switch", { name: "srv-1 켜기" });
    expect(
      [1, 2].map(
        (n) =>
          within(mcp)
            .getByRole("switch", { name: `srv-${n} 켜기` })
            .closest("tr")?.children[2]?.textContent,
      ),
    ).toEqual(["1", "0"]);
  });

  test("where the agent's own account was never listed its tools, no other account's number stands in", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            server(1, {
              tool_count: 5,
              agent_connection: own({ state: "active", tool_count: null }),
            }),
          ],
        }),
    });
    const mcp = await section();
    const toggle = await within(mcp).findByRole("switch", {
      name: "srv-1 켜기",
    });
    expect(toggle.closest("tr")?.children[2]?.textContent).not.toContain("5");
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
      await screen.findByText(ko("agentMcpConnection.tokenSaved", "srv-1")),
    ).toBeDefined();
    expect(writes(api).map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", `${SERVERS}/${id(1)}/token`, { token: value }],
    ]);
    expect(rowText(mcp, "srv-1")).toContain("연결한 사람: Owner");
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
      [`GET ${SERVERS}/${id(1)}/impact`]: () =>
        json(200, { agents: 1, channels: 4, routines: 2 }),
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
    expect(
      await within(confirm).findByText("영향받는 곳: 채널 4개, 루틴 2개"),
    ).toBeDefined();
    expect(writes(api)).toEqual([]);
    await user.click(
      within(confirm).getByRole("button", {
        name: workspaceMcpKo["agentMcpConnection.disconnect"],
      }),
    );
    expect(
      await screen.findByText(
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
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      // In no team of the agent's, so not one of its owners.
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
