import { describe, expect, test } from "bun:test";
import type { WorkspaceMcpServer } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { translate } from "../i18n/i18n.tsx";
import {
  apiError,
  json,
  me,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/mcp-servers";
const LIST = "/v1/workspace/mcp-servers";
const ID = "3f2b1c4d-0000-4000-8000-000000000001";
const TOOLS = `${LIST}/${ID}/tools`;
const AT = "2026-11-15T01:00:00.000Z";
const OWNER = { user_id: USER_ID, display_name: "Owner" };
type Tool = WorkspaceMcpServer["tools"][number];

function server(over: Partial<WorkspaceMcpServer> = {}): WorkspaceMcpServer {
  return {
    id: ID,
    name: "wiki",
    url: "https://mcp.example.com/mcp",
    auth_kind: "none",
    accepted_auth_kinds: ["none"],
    connection_layers: ["workspace", "agent", "user"],
    redirect_uri: null,
    oauth: null,
    bearer: null,
    connection: {
      state: "active",
      reauth_reason: null,
      connected_by: null,
      connected_at: AT,
      granted_scope: null,
      access_expires_at: null,
    },
    tool_default: "read_only",
    tools: [
      {
        name: "search",
        description: "Finds pages",
        read_only: true,
        choice: null,
        allowed: true,
      },
      {
        name: "edit_page",
        description: null,
        read_only: false,
        choice: "allow",
        allowed: true,
      },
    ],
    tools_skipped: 0,
    tools_read_at: AT,
    default_install: true,
    created_by: OWNER,
    created_at: AT,
    ...over,
  };
}

/** What a save of `server()` says it was read as. */
const READ = {
  expected_tool_default: "read_only",
  expected_tool_choices: { edit_page: "allow" },
};

const routes = (
  items: readonly WorkspaceMcpServer[],
  signedIn = me(),
): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => json(200, signedIn),
  [`GET ${LIST}`]: () => json(200, { items }),
});

/** The tool access on the page the server's name opens. */
async function opened() {
  const list = await screen.findByRole("table", { name: "워크스페이스 서버" });
  const user = await setupUser();
  await user.click(within(list).getByRole("link", { name: "wiki" }));
  const row = await screen.findByRole("region", { name: "도구 권한" });
  /** Where what changed among the tools is said. */
  const connection = screen.getByRole("main");
  return { row, connection, user };
}

describe("워크스페이스 MCP 도구 권한", () => {
  test("a new server says tools not set may read and may not write", async () => {
    renderAt(PAGE, routes([server({ tool_default: "read_only" })]));
    const { row } = await opened();
    expect(row.textContent).toContain(
      "기본 도구 권한: 읽기 허용·쓰기 차단(새 서버 기본)",
    );
    expect(row.textContent).not.toContain("모두 허용(기존 서버 기본)");
  });

  test("a server from before says every tool not set is allowed", async () => {
    renderAt(PAGE, routes([server({ tool_default: "allow_all" })]));
    const { row } = await opened();
    expect(row.textContent).toContain(
      "기본 도구 권한: 모두 허용(기존 서버 기본)",
    );
    expect(row.textContent).not.toContain("읽기 허용·쓰기 차단(새 서버 기본)");
  });

  test("each tool shows what the server says apart from the owner's word", async () => {
    renderAt(PAGE, routes([server()]));
    const { row } = await opened();
    const tools = within(row).getByRole("table", { name: "wiki의 도구" });
    expect(
      within(tools)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["도구", "서버가 밝힌 종류", "현재 권한", "지정한 권한"]);
    const [, search, edit] = within(tools).getAllByRole("row");
    expect(search?.textContent).toContain("searchFinds pages읽기허용됨");
    expect(edit?.textContent).toContain("edit_page쓰기허용됨");
    expect(
      (
        within(row).getByLabelText(
          "edit_page의 지정한 권한",
        ) as HTMLSelectElement
      ).value,
    ).toBe("allow");
    expect(row.textContent).toContain(
      "읽기 허용은 서버가 알린 readOnlyHint를 그대로 믿습니다. 서버가 쓰기 도구를 읽기로 알리면 그 도구도 허용됩니다. 믿지 못하는 서버는 도구별로 막거나 서버를 끄세요.",
    );
  });

  test("saving sends the default and every owner word, follow left out", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([server()]),
      [`PUT ${TOOLS}`]: () =>
        json(200, {
          server: server({
            tool_default: "allow_all",
            tools: server().tools.map((tool) => ({
              ...tool,
              choice: tool.name === "search" ? "block" : null,
              allowed: tool.name !== "search",
            })),
          }),
          receipt_id: RECEIPT_ID,
        }),
    });
    const { row, user } = await opened();
    await user.click(within(row).getByRole("radio", { name: "모두 허용" }));
    await user.selectOptions(
      within(row).getByLabelText("search의 지정한 권한"),
      "block",
    );
    await user.selectOptions(
      within(row).getByLabelText("edit_page의 지정한 권한"),
      "follow",
    );
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" }),
    );
    expect(
      await screen.findByText(
        "wiki의 도구 권한을 저장했습니다. 막은 도구는 실행 중인 세션에서도 다음 호출부터 거절되고, 허용한 도구는 이미 시작한 세션에서도 다음 턴부터 씁니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.method === "PUT" && call.path === TOOLS)
        .map((call) => call.body),
    ).toEqual([
      { tool_default: "allow_all", tool_choices: { search: "block" }, ...READ },
    ]);
  });

  test("a save over what someone else saved says so under the button, shows what is saved now, and the next save starts from it", async () => {
    let current = server();
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: [current] }),
      [`PUT ${TOOLS}`]: () =>
        apiError(412, "VERSION_MISMATCH", "changed since"),
    });
    const { row, user } = await opened();
    const search = () =>
      (within(row).getByLabelText("search의 지정한 권한") as HTMLSelectElement)
        .value;
    const button = () =>
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" });
    const save = () => user.click(button());
    await user.selectOptions(
      within(row).getByLabelText("search의 지정한 권한"),
      "allow",
    );
    current = server({
      tools: server().tools.map((tool) => ({ ...tool, choice: "block" })),
    });
    await save();
    const said = translate("ko", "workspaceMcp.error.VERSION_MISMATCH");
    await screen.findByText(said);
    await waitFor(() => expect(search()).toBe("block"));
    await save();
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "PUT")
          .map((call) => call.body),
      ).toEqual([
        {
          tool_default: "read_only",
          tool_choices: { search: "allow", edit_page: "allow" },
          ...READ,
        },
        {
          tool_default: "read_only",
          tool_choices: { search: "block", edit_page: "block" },
          expected_tool_default: "read_only",
          expected_tool_choices: { search: "block", edit_page: "block" },
        },
      ]),
    );
  });

  test("a save that changed nothing says so", async () => {
    renderAt(PAGE, {
      ...routes([server()]),
      [`PUT ${TOOLS}`]: () => json(200, { server: server(), receipt_id: null }),
    });
    const { row, user } = await opened();
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" }),
    );
    expect(
      await screen.findByText("wiki의 도구 권한은 바뀐 것이 없습니다."),
    ).toBeDefined();
  });

  test("a refused save says the server's reason", async () => {
    renderAt(PAGE, {
      ...routes([server()]),
      [`PUT ${TOOLS}`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          field: "tool_choices.gone",
          reason_code: "tool_unknown",
        }),
    });
    const { row, user } = await opened();
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" }),
    );
    expect(
      await screen.findByText(
        "서버의 도구 목록에 없는 도구가 있습니다. 도구를 다시 읽은 뒤 저장하세요.",
      ),
    ).toBeDefined();
  });

  test("a tool read away while editing leaves the draft, and the save goes through", async () => {
    let current = server();
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: [current] }),
      [`POST ${TOOLS}/refresh`]: () => {
        current = server({
          tools: [
            {
              name: "search",
              description: "Finds pages",
              read_only: true,
              choice: null,
              allowed: true,
            },
          ],
        });
        return json(200, current);
      },
      [`PUT ${TOOLS}`]: () =>
        json(200, { server: current, receipt_id: RECEIPT_ID }),
    });
    const { row, user } = await opened();
    await user.click(within(row).getByRole("radio", { name: "모두 허용" }));
    await user.selectOptions(
      within(row).getByLabelText("search의 지정한 권한"),
      "block",
    );
    await user.click(
      screen.getByRole("button", { name: "wiki 도구 다시 읽기" }),
    );
    expect(
      await within(row).findByText(
        (_, element) =>
          element?.tagName === "P" &&
          element.textContent ===
            "서버에서 사라진 도구를 초안에서 뺐습니다: edit_page",
      ),
    ).toBeDefined();
    expect(
      (within(row).getByLabelText("search의 지정한 권한") as HTMLSelectElement)
        .value,
    ).toBe("block");
    expect(
      (
        within(row).getByRole("radio", { name: "모두 허용" }) as HTMLElement
      ).getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" }),
    );
    expect(
      await screen.findByText(
        "wiki의 도구 권한을 저장했습니다. 막은 도구는 실행 중인 세션에서도 다음 호출부터 거절되고, 허용한 도구는 이미 시작한 세션에서도 다음 턴부터 씁니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.method === "PUT" && call.path === TOOLS)
        .map((call) => call.body),
    ).toEqual([
      { tool_default: "allow_all", tool_choices: { search: "block" }, ...READ },
    ]);
    expect(row.textContent).not.toContain("초안에서 뺐습니다");
  });

  test("the allows a save drops are named before it, apart from the draft's, and not after it", async () => {
    let current = server();
    renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: [current] }),
      [`POST ${TOOLS}/refresh`]: () => {
        current = server({
          tools: server().tools.filter(({ name }) => name === "search"),
          tool_allows_dropped: ["edit_page"],
        });
        return json(200, current);
      },
      [`PUT ${TOOLS}`]: () => {
        const { tool_allows_dropped: _, ...saved } = current;
        current = saved;
        return json(200, { server: current, receipt_id: RECEIPT_ID });
      },
    });
    const { row, user } = await opened();
    expect(row.textContent).not.toContain("저장하면");
    await user.selectOptions(
      within(row).getByLabelText("search의 지정한 권한"),
      "block",
    );
    await user.click(
      screen.getByRole("button", { name: "wiki 도구 다시 읽기" }),
    );
    const line = await within(row).findByText(
      (_, element) =>
        element?.tagName === "P" &&
        element.textContent ===
          "저장하면 지금 서버 목록에 없는 도구의 허용을 뺍니다: edit_page",
    );
    const save = within(row).getByRole("button", {
      name: "wiki 도구 권한 저장",
    });
    expect(
      line.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(row.textContent).not.toContain("초안에서 뺐습니다");
    await user.click(save);
    await waitFor(() => expect(row.textContent).not.toContain("저장하면"));
  });

  test("several tools read away are named on one line, not one line each", async () => {
    const listed = (names: string[]) =>
      server({
        tools: names.map((name) => ({
          name,
          description: null,
          read_only: true,
          choice: null,
          allowed: true,
        })),
      });
    let current = listed(["search", "alpha", "beta", "gamma"]);
    renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: [current] }),
      [`POST ${TOOLS}/refresh`]: () => {
        current = listed(["search"]);
        return json(200, current);
      },
    });
    const { row, user } = await opened();
    for (const tool of ["alpha", "beta", "gamma"]) {
      await user.selectOptions(
        within(row).getByLabelText(`${tool}의 지정한 권한`),
        "block",
      );
    }
    await user.click(
      screen.getByRole("button", { name: "wiki 도구 다시 읽기" }),
    );
    const line = await within(row).findByText(
      (_, element) =>
        element?.tagName === "P" &&
        element.textContent ===
          "도구 3개(alpha, beta, gamma)가 서버에서 사라져 초안에서 뺐습니다",
    );
    expect(
      [...line.querySelectorAll("bdi")].map((word) => word.textContent),
    ).toEqual(["alpha", "beta", "gamma"]);
    expect(row.textContent).not.toContain("초안에서 뺐습니다: ");
  });

  test("a name or value that reads right to left is drawn apart, so it cannot reorder the sentence after it", async () => {
    const rlo = String.fromCharCode(0x202e);
    renderAt(
      PAGE,
      routes([
        server({
          tools_unlistable: {
            tool: `${rlo}evil`,
            hint: "readOnlyHint",
            value: `"${rlo}x"`,
          },
        }),
      ]),
    );
    const { row } = await opened();
    const note = await within(row).findByText(
      (_, element) =>
        element?.tagName === "P" &&
        element.textContent?.includes("세션이 이 서버의 도구 목록을") === true,
    );
    expect(
      [...note.querySelectorAll("bdi")].map((word) => word.textContent),
    ).toEqual([`${rlo}evil`, `"${rlo}x"`]);
    expect(note.textContent).toBe(
      `세션이 이 서버의 도구 목록을 읽지 못해 허용된 도구도 쓰지 못합니다. 도구 ${rlo}evil의 readOnlyHint 값이 true나 false가 아닙니다: "${rlo}x"`,
    );
  });

  test("annotations that are not an object say so, not a hint", async () => {
    renderAt(
      PAGE,
      routes([
        server({
          tools_unlistable: { tool: "t", hint: "annotations", value: "null" },
        }),
      ]),
    );
    const { row } = await opened();
    expect(row.textContent).toContain(
      "세션이 이 서버의 도구 목록을 읽지 못해 허용된 도구도 쓰지 못합니다. 도구 t의 annotations가 객체가 아닙니다: null",
    );
  });

  test("a server sessions cannot list says which tool's hint stops it", async () => {
    renderAt(
      PAGE,
      routes([
        server({
          tools_unlistable: {
            tool: "h_str",
            hint: "readOnlyHint",
            value: '"true"',
          },
        }),
      ]),
    );
    const { row } = await opened();
    expect(row.textContent).toContain(
      '세션이 이 서버의 도구 목록을 읽지 못해 허용된 도구도 쓰지 못합니다. 도구 h_str의 readOnlyHint 값이 true나 false가 아닙니다: "true"',
    );
  });

  test.each([
    ["can list", null],
    ["from before", undefined],
  ])("a server sessions %s says nothing of it", async (_, tools_unlistable) => {
    renderAt(PAGE, routes([server({ tools_unlistable })]));
    const { row } = await opened();
    expect(row.textContent).not.toContain("세션이 이 서버의 도구 목록을");
  });

  test("each tool says whether agents may call it", async () => {
    renderAt(
      PAGE,
      routes([
        server({
          tools: [
            {
              name: "search",
              description: null,
              read_only: true,
              choice: null,
              allowed: true,
            },
            {
              name: "edit_page",
              description: null,
              read_only: false,
              choice: null,
              allowed: false,
            },
          ],
        }),
      ]),
    );
    const { row } = await opened();
    const tools = within(row).getByRole("table", { name: "wiki의 도구" });
    const [, search, edit] = within(tools).getAllByRole("row");
    expect(search?.textContent).toContain("허용됨");
    expect(search?.textContent).not.toContain("차단됨");
    expect(edit?.textContent).toContain("차단됨");
    expect(edit?.textContent).not.toContain("허용됨");
  });

  test("a tool's name, description and hint draw as text, never as markup", async () => {
    renderAt(
      PAGE,
      routes([
        server({
          tools: [
            {
              name: "<img src=x onerror=alert(1)>",
              description: "<script>alert(2)</script><b>bold</b>",
              read_only: false,
              choice: null,
              allowed: false,
            },
          ],
          tools_unlistable: {
            tool: "<a href=x>t</a>",
            hint: "readOnlyHint",
            value: '"<img src=y>"',
          },
        }),
      ]),
    );
    const { row } = await opened();
    expect(row.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(row.textContent).toContain("<script>alert(2)</script><b>bold</b>");
    expect(row.textContent).toContain(
      '도구 <a href=x>t</a>의 readOnlyHint 값이 true나 false가 아닙니다: "<img src=y>"',
    );
    expect(row.querySelectorAll("img, script, b, a").length).toBe(0);
  });
});

describe("워크스페이스 MCP 서버의 바뀐 도구", () => {
  const NONE = { added: [], now_writes: [], now_reads: [], removed: [] };
  const [search, edit] = server().tools as [Tool, Tool];
  const offTool = (name: string, off: Tool["off"]): Tool => ({
    name,
    description: null,
    read_only: off === "now_reads",
    choice: null,
    allowed: false,
    off,
  });
  const CHANGED = [
    search,
    { ...edit, choice: null, allowed: false, off: "now_writes" as const },
    offTool("create_issue", "new"),
    offTool("search_issues", "new"),
    offTool("tidy", "now_reads"),
  ];
  /** The lines of what changed, apart from the section's own rows. */
  const changedLines = (connection: HTMLElement) =>
    within(connection)
      .queryAllByRole("listitem")
      .map((line) => line.textContent)
      .filter((line) => /^\S+ (바뀐 )?도구 \d+개:/.test(line ?? ""));
  const again = () => screen.getByRole("button", { name: /도구 다시 읽기$/ });

  test("a server whose list a session saw change says how many before it is read again, on the list and its page", async () => {
    renderAt(
      PAGE,
      routes([
        server({
          tools_unread: { added: 2, now_writes: 1, now_reads: 0, removed: 1 },
        }),
      ]),
    );
    const list = await screen.findByRole("table", {
      name: "워크스페이스 서버",
    });
    const said = "새 도구 2개 · 쓰기로 바뀐 도구 1개 · 없어진 도구 1개";
    expect(list.textContent).toContain(said);
    // On a phone, first on the row's one line of facts, which cuts its end.
    expect(
      list.querySelector('[data-slot="table-summary"]')?.textContent,
    ).toStartWith("도구 4개 바뀜 · ");
    const { connection } = await opened();
    expect(connection.textContent).toContain(
      `이 서버의 도구가 바뀌었습니다${said} · 다시 읽으면 어떤 도구인지 보입니다.`,
    );
  });

  test("a link to one server opens that server's page", async () => {
    renderAt("/settings/workspace/mcp-servers?server=wiki", routes([server()]));
    expect(
      await screen.findByRole("region", { name: "도구 권한" }),
    ).toBeTruthy();
  });

  test("the same lists say nothing", async () => {
    renderAt(PAGE, routes([server()]));
    const { connection } = await opened();
    expect(connection.textContent).not.toContain("바뀌었습니다");
    expect(connection.textContent).not.toContain("꺼져 있는 도구");
  });

  test("reading again names each kind of change, and turning the new ones on keeps every other word and the edit under way", async () => {
    let current = server({
      tools_unread: { added: 2, now_writes: 1, now_reads: 1, removed: 1 },
    });
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: [current] }),
      [`POST ${TOOLS}/refresh`]: () => {
        // An agent's own account still lists the removed one, off as it was.
        current = server({ tools: [...CHANGED, offTool("old_search", "new")] });
        return json(200, {
          ...current,
          tool_changes: {
            added: ["create_issue", "search_issues"],
            now_writes: ["edit_page"],
            now_reads: ["tidy"],
            removed: ["old_search"],
          },
        });
      },
      [`PUT ${TOOLS}`]: () => {
        current = server({
          tools: CHANGED.map((tool) =>
            tool.off === "new"
              ? { ...tool, off: undefined, choice: "allow", allowed: true }
              : tool,
          ),
        });
        return json(200, { server: current, receipt_id: RECEIPT_ID });
      },
    });
    const { row, connection, user } = await opened();
    await user.click(again());
    await within(connection).findByText("도구 5개가 바뀌었습니다");
    expect(
      await screen.findByText(
        "wiki의 도구를 다시 읽었습니다. 도구 5개가 바뀌었습니다.",
      ),
    ).toBeTruthy();
    expect(changedLines(connection)).toEqual([
      "새 도구 2개: create_issue, search_issues. 꺼져 있습니다.켜기",
      "쓰기로 바뀐 도구 1개: edit_page. 읽기만 허용한 서버라 껐습니다.",
      "읽기로 바뀐 도구 1개: tidy. 켤 때까지 꺼져 있습니다.켜기",
      "없어진 도구 1개: old_search",
    ]);
    expect(connection.textContent).not.toContain(
      "이 서버의 도구가 바뀌었습니다",
    );
    const choice = (name: string) =>
      within(row).getByLabelText(`${name}의 지정한 권한`) as HTMLSelectElement;
    expect(choice("create_issue").selectedOptions[0]?.textContent).toBe("꺼짐");

    await user.selectOptions(choice("search"), "block");
    await user.click(
      within(connection).getByRole("button", {
        name: "create_issue, search_issues 켜기",
      }),
    );
    const said = await within(connection).findByText(/^도구를 켰습니다/);
    expect(said.textContent).toBe(
      "도구를 켰습니다: create_issue, search_issues",
    );
    expect(document.activeElement).toBe(said);
    expect(choice("search").value).toBe("block");
    expect(choice("create_issue").value).toBe("allow");
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" }),
    );
    const on = { create_issue: "allow", search_issues: "allow" };
    await waitFor(() =>
      expect(
        api.calls
          .filter((call) => call.method === "PUT" && call.path === TOOLS)
          .map((call) => call.body),
      ).toEqual([
        {
          tool_default: "read_only",
          tool_choices: on,
          expected_tool_default: "read_only",
          expected_tool_choices: {},
        },
        {
          tool_default: "read_only",
          tool_choices: { ...on, search: "block" },
          expected_tool_default: "read_only",
          expected_tool_choices: on,
        },
      ]),
    );
  });

  test("a tool that is off and in no list now stands in the table, for an owner to turn on or block", async () => {
    const listed = server({
      unlisted_tools_off: [{ name: "gone_since", reason: "new" }],
    });
    const { api } = renderAt(PAGE, {
      ...routes([listed]),
      [`PUT ${TOOLS}`]: () =>
        json(200, { server: server(), receipt_id: RECEIPT_ID }),
    });
    const { row, connection, user } = await opened();
    const cells = within(row).getByText("gone_since").closest("tr");
    expect(cells?.textContent).toContain("지금 목록에 없음");
    expect(cells?.textContent).toContain("—");
    expect(connection.textContent).not.toContain("꺼져 있는 도구");
    const choice = within(row).getByLabelText(
      "gone_since의 지정한 권한",
    ) as HTMLSelectElement;
    expect(choice.selectedOptions[0]?.textContent).toBe("꺼짐");
    await user.selectOptions(choice, "block");
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" }),
    );
    await waitFor(() =>
      expect(
        api.calls.find((call) => call.method === "PUT")?.body,
      ).toMatchObject({
        tool_choices: { gone_since: "block" },
        expected_tool_choices: {},
      }),
    );
  });

  test("a new tool the rules already let through is named, not said to be off", async () => {
    const { off: _off, ...listed } = offTool("look", "new");
    const read = server({ tools: [search, { ...listed, allowed: true }] });
    renderAt(PAGE, {
      ...routes([server()]),
      [`POST ${TOOLS}/refresh`]: () =>
        json(200, { ...read, tool_changes: { ...NONE, added: ["look"] } }),
    });
    const { connection, user } = await opened();
    await user.click(again());
    await within(connection).findByText("도구 1개가 바뀌었습니다");
    expect(changedLines(connection)).toEqual(["새 도구 1개: look"]);
  });

  test("reading again counts only the tools that can be used now", async () => {
    renderAt(PAGE, {
      ...routes([server()]),
      [`POST ${TOOLS}/refresh`]: () =>
        json(
          200,
          server({
            tools: [
              search,
              { ...search, name: "file_report", unavailable: true },
            ],
          }),
        ),
    });
    const { user } = await opened();
    await user.click(again());
    await screen.findByText("wiki의 도구를 다시 읽었습니다. 1개입니다.");
  });

  test("tools still off are named for whoever comes later, with no reading of their own", async () => {
    renderAt(PAGE, routes([server({ tools: CHANGED })]));
    const { connection } = await opened();
    expect(connection.textContent).toContain("꺼져 있는 도구 4개");
    expect(connection.textContent).toContain(
      "새 도구 2개: create_issue, search_issues. 꺼져 있습니다.",
    );
  });

  test.each([
    [NONE, "wiki의 도구를 다시 읽었습니다. 바뀐 도구가 없습니다."],
    [
      { ...NONE, unfinished: true },
      "wiki의 도구 목록을 끝까지 읽지 못해 전에 읽은 목록을 그대로 둡니다. 잠시 뒤 다시 읽어 주세요.",
    ],
    [undefined, "wiki의 도구를 다시 읽었습니다. 2개입니다."],
  ])(
    "a reading that found nothing changed says what it came to: %#",
    async (tool_changes, said) => {
      renderAt(PAGE, {
        ...routes([server()]),
        [`POST ${TOOLS}/refresh`]: () =>
          json(200, { ...server(), ...(tool_changes ? { tool_changes } : {}) }),
      });
      const { connection, user } = await opened();
      await user.click(again());
      expect(await screen.findByText(said)).toBeTruthy();
      expect(changedLines(connection)).toEqual([]);
    },
  );
});

describe("워크스페이스 MCP 도구 안내 문장, 세 언어", () => {
  const vars = {
    count: 3,
    names: "A, B, C",
    name: "A",
    tool: "t",
    value: "null",
  };
  const say = (
    locale: "ko" | "en" | "ja",
    key: Parameters<typeof translate>[1],
  ) => translate(locale, key, vars);

  const SENTENCES = [
    {
      name: "several tools read away",
      key: "workspaceMcp.toolRules.droppedMany",
      ko: "도구 3개(A, B, C)가 서버에서 사라져 초안에서 뺐습니다",
      en: "Removed from your draft, as the server no longer lists these 3 tools: A, B, C",
      ja: "サーバーから消えたツール 3 個(A, B, C)を下書きから外しました",
    },
    {
      name: "a save over what someone else saved",
      key: "workspaceMcp.error.VERSION_MISMATCH",
      ko: "그사이 다른 사람이 이 설정을 바꿔서 저장하지 않았습니다. 저장된 값을 다시 읽었으니 확인한 뒤 고치세요.",
      en: "Someone else changed these settings meanwhile, so nothing was saved. The saved values were read again. Check them, then make your change.",
      ja: "その間にほかの人がこの設定を変更したため、保存しませんでした。保存されている値を読み直しました。確認してから変更してください。",
    },
    {
      name: "one tool read away",
      key: "workspaceMcp.toolRules.dropped",
      ko: "서버에서 사라진 도구를 초안에서 뺐습니다: A",
      en: "Removed from your draft, as the server no longer lists it: A",
      ja: "サーバーから消えたツールを下書きから外しました: A",
    },
    {
      name: "one allow a save drops",
      key: "workspaceMcp.toolRules.allowGoes",
      ko: "저장하면 지금 서버 목록에 없는 도구의 허용을 뺍니다: A",
      en: "Saving removes the allow for a tool the server no longer lists: A",
      ja: "保存すると、今サーバーの一覧にないツールの許可を外します: A",
    },
    {
      name: "several allows a save drops",
      key: "workspaceMcp.toolRules.allowsGo",
      ko: "저장하면 지금 서버 목록에 없는 도구의 허용 3개를 뺍니다: A, B, C",
      en: "Saving removes the allows for 3 tools the server no longer lists: A, B, C",
      ja: "保存すると、今サーバーの一覧にないツールの許可 3 個を外します: A, B, C",
    },
    {
      name: "annotations that are not an object",
      key: "workspaceMcp.toolRules.unlistableAnnotations",
      ko: "세션이 이 서버의 도구 목록을 읽지 못해 허용된 도구도 쓰지 못합니다. 도구 t의 annotations가 객체가 아닙니다: null",
      en: "Sessions cannot read this server's tool list, so they cannot use any of its tools, allowed or not. The annotations of tool t are not an object: null",
      ja: "セッションはこのサーバーのツール一覧を読めないため、許可したツールも使えません。ツール t の annotations がオブジェクトではありません: null",
    },
  ] as const;

  test("the tool sentences are six rows", () => {
    expect(SENTENCES).toHaveLength(6);
  });

  test.each(["ko", "en", "ja"] as const)(
    "the screen names the allows a save drops, before it, in %s",
    async (locale) => {
      const { container } = renderAt(
        `${PAGE}/${ID}`,
        routes([server({ tool_allows_dropped: ["A", "B", "C"] })]),
        locale,
      );
      await waitFor(() =>
        expect(container.textContent).toContain(
          say(locale, "workspaceMcp.toolRules.allowsGo"),
        ),
      );
    },
  );

  test.each(SENTENCES)("$name", ({ key, ko, en, ja }) => {
    expect(say("ko", key)).toBe(ko);
    expect(say("en", key)).toBe(en);
    expect(say("ja", key)).toBe(ja);
  });
});
