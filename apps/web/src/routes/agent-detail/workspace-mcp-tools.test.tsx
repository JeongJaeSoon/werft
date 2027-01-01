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

const { renderAt, screen, waitFor, within } = await appHarness();

const ACCESS = `/agents/${AGENT_ID}?tab=mcp`;
const SERVERS = `/v1/agents/${AGENT_ID}/mcp/workspace-servers`;
const SERVER_ID = "3f2b1c4d-0000-4000-8000-000000000001";
const TOOLS = `${SERVERS}/${SERVER_ID}/tools`;

function server(
  over: Partial<AgentWorkspaceMcpServer> = {},
): AgentWorkspaceMcpServer {
  return {
    server_id: SERVER_ID,
    name: "wiki",
    on: true,
    state: "active",
    connected_by: { user_id: USER_ID, display_name: "Owner" },
    tool_count: 3,
    tool_default: "read_only",
    tools: [
      {
        name: "search",
        read_only: true,
        workspace_allowed: true,
        agent_blocked: true,
      },
      {
        name: "edit_page",
        read_only: false,
        workspace_allowed: true,
        agent_blocked: false,
      },
      {
        name: "delete_page",
        read_only: false,
        workspace_allowed: false,
        agent_blocked: false,
      },
    ],
    ...over,
  };
}

async function opened() {
  const mcp = (
    await screen.findByRole("heading", { level: 2, name: "서버" })
  ).closest("section") as HTMLElement;
  const user = await setupUser();
  await user.click(await within(mcp).findByRole("button", { name: "wiki" }));
  return { mcp, user };
}

describe("에이전트의 워크스페이스 MCP 도구", () => {
  test("blocking a tool sends every tool the agent blocks on that server", async () => {
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items: [server()] }),
      [`PUT ${TOOLS}`]: () =>
        json(200, {
          servers: {
            items: [
              server({
                tools: server().tools.map((tool) => ({
                  ...tool,
                  agent_blocked: tool.name !== "delete_page",
                })),
              }),
            ],
          },
          receipt_id: RECEIPT_ID,
        }),
    });
    const { mcp, user } = await opened();
    expect(mcp.textContent).toContain(
      "기본 도구 권한: 읽기 허용·쓰기 차단(새 서버 기본)",
    );
    await user.click(
      within(mcp).getByRole("checkbox", {
        name: "edit_page 이 에이전트에서 막기",
      }),
    );
    expect(
      await screen.findByText(
        "wiki에서 이 에이전트가 막은 도구를 저장했습니다. 실행 중인 세션에서도 다음 호출부터 거절됩니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.method === "PUT" && call.path === TOOLS)
        .map((call) => call.body),
    ).toEqual([
      {
        tool_choices: { search: "block", edit_page: "block" },
        expected_tool_choices: { search: "block" },
      },
    ]);
    expect(
      within(mcp)
        .getByRole("checkbox", { name: "edit_page 이 에이전트에서 막기" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("a block keeps what someone else changed on that server since the page was read", async () => {
    const other = server({
      server_id: "3f2b1c4d-0000-4000-8000-000000000009",
      name: "other",
      tools: [],
    });
    let items = [other, server()];
    const { api } = renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items }),
      [`PUT ${TOOLS}`]: () =>
        json(200, { servers: { items }, receipt_id: RECEIPT_ID }),
    });
    const { mcp, user } = await opened();
    // Only a server with a blocked tool counts them.
    const counted = within(mcp)
      .getAllByRole("row")
      .filter((row) => /도구 \d+개 막음/.test(row.textContent ?? ""));
    expect(counted).toHaveLength(1);
    expect(counted[0]?.textContent).toContain("도구 1개 막음");
    const box = within(mcp).getByRole("checkbox", {
      name: "edit_page 이 에이전트에서 막기",
    });
    items = [
      other,
      server({
        tools: server().tools.map((tool) => ({
          ...tool,
          agent_blocked: false,
        })),
      }),
    ];
    await user.click(box);
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "PUT" && call.path === TOOLS)
          .map((call) => call.body),
      ).toEqual([
        { tool_choices: { edit_page: "block" }, expected_tool_choices: {} },
      ]),
    );
  });

  test("nothing on the agent's screen widens a tool to allowed", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items: [server()] }),
    });
    const { mcp } = await opened();
    const tools = within(mcp).getByRole("list", { name: "wiki의 도구" });
    const deleted = within(tools)
      .getAllByRole("listitem")
      .find((item) => item.textContent?.includes("delete_page")) as HTMLElement;
    expect(deleted.textContent).toContain("워크스페이스에서 차단");
    expect(within(deleted).queryAllByRole("checkbox")).toEqual([]);
    expect(
      within(tools)
        .getAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-label")),
    ).toEqual([
      "search 이 에이전트에서 막기",
      "edit_page 이 에이전트에서 막기",
    ]);
    expect(within(tools).queryAllByRole("combobox")).toEqual([]);
    expect(within(tools).queryAllByRole("radio")).toEqual([]);
    expect(within(tools).queryAllByRole("button")).toEqual([]);
  });

  test("each tool shows whether the server says it reads or writes", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () => json(200, { items: [server()] }),
    });
    const { mcp } = await opened();
    const tools = within(mcp).getByRole("list", { name: "wiki의 도구" });
    const [search, edit, remove] = within(tools).getAllByRole("listitem");
    expect(search?.textContent).toContain("서버가 밝힌 종류: 읽기");
    expect(search?.textContent).not.toContain("서버가 밝힌 종류: 쓰기");
    expect(edit?.textContent).toContain("서버가 밝힌 종류: 쓰기");
    expect(edit?.textContent).not.toContain("서버가 밝힌 종류: 읽기");
    expect(remove?.textContent).toContain("서버가 밝힌 종류: 쓰기");
  });

  test("a tool's name draws as text, never as markup", async () => {
    renderAt(ACCESS, {
      ...agentServer().routes,
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${SERVERS}`]: () =>
        json(200, {
          items: [
            server({
              tools: [
                {
                  name: "<img src=x onerror=alert(1)><b>t</b>",
                  read_only: true,
                  workspace_allowed: true,
                  agent_blocked: false,
                },
              ],
            }),
          ],
        }),
    });
    const { mcp } = await opened();
    const tools = within(mcp).getByRole("list", { name: "wiki의 도구" });
    expect(tools.textContent).toContain("<img src=x onerror=alert(1)><b>t</b>");
    expect(tools.querySelectorAll("img, b").length).toBe(0);
  });

  test("someone who does not manage the agent sees the tools and cannot block", async () => {
    const { api } = renderAt(ACCESS, {
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
      // A member outside the managing team: its members manage the agent.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
      [`GET ${SERVERS}`]: () => json(200, { items: [server()] }),
    });
    const { mcp, user } = await opened();
    const box = within(mcp).getByRole("checkbox", {
      name: "edit_page 이 에이전트에서 막기",
    });
    expect(box.hasAttribute("disabled")).toBe(true);
    await user.click(box);
    expect(api.calls.filter((call) => call.method === "PUT")).toEqual([]);
  });

  test.each([
    {
      answer: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          field: "tool_choices.edit_page",
          reason_code: "agent_cannot_allow",
        }),
      says: "에이전트에서는 도구를 허용으로 넓힐 수 없습니다. 막기만 더할 수 있습니다.",
    },
    {
      answer: () => apiError(412, "VERSION_MISMATCH", "changed since"),
      says: "그사이 다른 사람이 이 설정을 바꿔서 저장하지 않았습니다. 저장된 값을 다시 읽었으니 확인한 뒤 고치세요.",
    },
  ])(
    "a refused block says why and reads the list again: $says",
    async ({ answer, says }) => {
      const { api } = renderAt(ACCESS, {
        ...agentServer().routes,
        "GET /v1/auth/me": () => json(200, me()),
        [`GET ${SERVERS}`]: () => json(200, { items: [server()] }),
        [`PUT ${TOOLS}`]: answer,
      });
      const { mcp, user } = await opened();
      await user.click(
        within(mcp).getByRole("checkbox", {
          name: "edit_page 이 에이전트에서 막기",
        }),
      );
      expect(await screen.findByText(says)).toBeDefined();
      await waitFor(() =>
        expect(
          api.calls.filter((c) => c.method === "GET" && c.path === SERVERS)
            .length,
          // On opening, before the save and after its refusal.
        ).toBe(3),
      );
    },
  );
});
