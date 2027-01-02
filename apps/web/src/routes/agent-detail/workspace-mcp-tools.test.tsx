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

const PAGE = `/agents/${AGENT_ID}?tab=mcp&server=wiki`;
const SERVERS = `/v1/agents/${AGENT_ID}/mcp/workspace-servers`;
const RULES = `/v1/agents/${AGENT_ID}/auto-mode-allow-rules`;
const SERVER_ID = "3f2b1c4d-0000-4000-8000-000000000001";
const TOOLS = `${SERVERS}/${SERVER_ID}/tools`;
type Tool = AgentWorkspaceMcpServer["tools"][number];

const tool = (name: string, over: Partial<Tool> = {}): Tool => ({
  name,
  description: null,
  read_only: true,
  permission: "allow",
  workspace_permission: "allow",
  ...over,
});
const ITEMS = [
  tool("search", { permission: "block" }),
  tool("look"),
  tool("edit_page", {
    read_only: false,
    permission: "ask",
    workspace_permission: "ask",
  }),
  tool("delete_page", {
    read_only: false,
    permission: "block",
    workspace_permission: "block",
  }),
];

const server = (
  tools: readonly Tool[] = ITEMS,
  over: Partial<AgentWorkspaceMcpServer> = {},
): AgentWorkspaceMcpServer => ({
  server_id: SERVER_ID,
  name: "wiki",
  on: true,
  state: "active",
  connected_by: { user_id: USER_ID, display_name: "Owner" },
  tool_count: tools.length,
  tools: [...tools],
  ...over,
});

const routes = (items: readonly AgentWorkspaceMcpServer[]) => ({
  ...agentServer().routes,
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${SERVERS}`]: () => json(200, { items }),
});

async function opened() {
  const row = await screen.findByRole("region", { name: "도구 권한" });
  return { row, user: await setupUser() };
}
const choice = (row: HTMLElement, name: string | RegExp) =>
  within(row).getByRole("group", { name });
const pressed = (row: HTMLElement, name: string) =>
  within(choice(row, name))
    .queryAllByRole("button", { pressed: true })
    .map((button) => button.textContent);
/** What can be picked for a tool here. */
const open = (row: HTMLElement, name: string | RegExp) =>
  within(choice(row, name))
    .getAllByRole("button")
    .filter((button) => !button.hasAttribute("disabled"))
    .map((button) => button.textContent);

describe("에이전트의 MCP 도구 권한", () => {
  test("nothing looser than the workspace can be picked, for one tool or a group", async () => {
    renderAt(PAGE, routes([server()]));
    const { row } = await opened();
    expect(open(row, "look 권한")).toEqual(["허용", "항상 묻기", "차단"]);
    expect(open(row, "edit_page 권한")).toEqual(["항상 묻기", "차단"]);
    expect(open(row, "delete_page 권한")).toEqual(["차단"]);
    // The workspace's block is not the group's to lift.
    expect(open(row, /^쓰는 도구 모두의 권한/)).toEqual(["항상 묻기", "차단"]);
    expect(row.textContent).toContain("워크스페이스보다 엄격하게만");
  });

  test("a tool says what the workspace has where the agent has another, or may have none", async () => {
    renderAt(PAGE, routes([server()]));
    const { row } = await opened();
    const said = (name: string) =>
      choice(row, `${name} 권한`).closest("li")?.textContent ?? "";
    expect(said("search")).toContain("워크스페이스는 허용");
    expect(said("delete_page")).toContain("워크스페이스에서 차단");
    expect(said("look")).not.toContain("워크스페이스");
    expect(said("edit_page")).not.toContain("워크스페이스");
  });

  test("a pick is saved at once with the value it was read as, and a group leaves what the workspace blocks alone", async () => {
    const all = [
      ...ITEMS,
      tool("move_page", { read_only: false, permission: "allow" }),
    ];
    const { api } = renderAt(PAGE, {
      ...routes([server(all)]),
      [`PUT ${TOOLS}`]: () =>
        json(200, {
          servers: { items: [server(all)] },
          receipt_id: RECEIPT_ID,
        }),
    });
    const { row, user } = await opened();
    await user.click(
      within(choice(row, "look 권한")).getByRole("button", {
        name: "항상 묻기",
      }),
    );
    await screen.findByText("look: 항상 묻기");
    await user.click(
      within(choice(row, /^쓰는 도구 모두의 권한/)).getByRole("button", {
        name: "차단",
      }),
    );
    await screen.findByText("쓰는 도구 2개: 차단");
    expect(
      api.calls
        .filter((call) => call.method === "PUT" && call.path === TOOLS)
        .map((call) => call.body),
    ).toEqual([
      {
        permissions: { look: "ask" },
        expected_permissions: { look: "allow" },
      },
      {
        permissions: { edit_page: "block", move_page: "block" },
        expected_permissions: { edit_page: "ask", move_page: "allow" },
      },
    ]);
  });

  test("a tool nobody chose for in the workspace stands last, blocked here too", async () => {
    renderAt(
      PAGE,
      routes([
        server([
          tool("create_issue", {
            read_only: false,
            permission: "block",
            workspace_permission: "block",
            off: "new",
          }),
          tool("look"),
        ]),
      ]),
    );
    const { row } = await opened();
    expect(
      within(row)
        .getAllByRole("region")
        .map((group) => group.getAttribute("aria-label")),
    ).toEqual(["읽는 도구", "새 도구"]);
    expect(
      within(row).getByRole("region", { name: "새 도구" }).textContent,
    ).toContain("워크스페이스에서 고를 때까지 차단합니다");
    expect(open(row, "create_issue 권한")).toEqual(["차단"]);
  });

  test.each([
    [false, true],
    [true, false],
  ])(
    "an agent whose model does not run in auto mode is told what allowing comes to; another is not: %p",
    async (in_auto_mode, told) => {
      const { api } = renderAt(PAGE, {
        ...routes([server()]),
        [`GET ${RULES}`]: () =>
          json(200, {
            rules: [],
            workspace_rules: [],
            people: [],
            in_auto_mode,
          }),
      });
      const { row } = await opened();
      const line = "이 에이전트의 모델은 자동 모드로 움직이지 않아";
      if (told) await waitFor(() => expect(row.textContent).toContain(line));
      else {
        await waitFor(() =>
          expect(api.calls.some(({ path }) => path === RULES)).toBe(true),
        );
        await screen.findByRole("heading", { level: 1, name: "wiki" });
        expect(row.textContent).not.toContain(line);
      }
    },
  );

  test("a tool's name draws as text, never as markup", async () => {
    const name = "<img src=x onerror=alert(1)><b>t</b>";
    renderAt(PAGE, routes([server([tool(name)])]));
    const { row } = await opened();
    expect(row.textContent).toContain(name);
    expect(row.querySelectorAll("img, b").length).toBe(0);
  });

  test("someone who does not manage the agent sees the values and can pick none", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([server()]),
      ...agentServer({ actions: [] }).routes,
      "GET /v1/auth/me": () => json(200, memberMe()),
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
      // A member outside the managing team: its members manage the agent.
      "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    });
    const { row, user } = await opened();
    expect(pressed(row, "look 권한")).toEqual(["허용"]);
    expect(open(row, "look 권한")).toEqual([]);
    await user.click(
      within(choice(row, "look 권한")).getByRole("button", { name: "차단" }),
    );
    expect(api.calls.filter((call) => call.method === "PUT")).toEqual([]);
  });

  test.each([
    {
      answer: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          field: "permissions.look",
          reason_code: "agent_cannot_allow",
        }),
      says: /워크스페이스/,
    },
    {
      answer: () => apiError(412, "VERSION_MISMATCH", "changed since"),
      says: /그사이 다른 사람이 이 설정을 바꿔서 저장하지 않았습니다/,
    },
  ])(
    "a refused pick says why and reads the list again: $says",
    async ({ answer, says }) => {
      const { api } = renderAt(PAGE, {
        ...routes([server()]),
        [`PUT ${TOOLS}`]: answer,
      });
      const { row, user } = await opened();
      const reads = () =>
        api.calls.filter((c) => c.method === "GET" && c.path === SERVERS)
          .length;
      const before = reads();
      await user.click(
        within(choice(row, "look 권한")).getByRole("button", { name: "차단" }),
      );
      expect((await screen.findByRole("alert")).textContent).toMatch(says);
      await waitFor(() => expect(reads()).toBe(before + 1));
      expect(pressed(row, "look 권한")).toEqual(["허용"]);
    },
  );
});
