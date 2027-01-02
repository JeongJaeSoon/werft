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

const tool = (name: string, over: Partial<Tool> = {}): Tool => ({
  name,
  description: null,
  read_only: true,
  permission: "allow",
  ...over,
});
const SEARCH = tool("search", { description: "Finds pages" });
const EDIT = tool("edit_page", { read_only: false, permission: "ask" });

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
    tools: [SEARCH, EDIT],
    tools_skipped: 0,
    tools_read_at: AT,
    created_by: OWNER,
    created_at: AT,
    ...over,
  };
}

const routes = (
  items: readonly WorkspaceMcpServer[],
): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${LIST}`]: () => json(200, { items }),
});

/** The server with the permissions each save sends, as the API keeps them. */
function kept(first: WorkspaceMcpServer) {
  let current = first;
  return {
    [`GET ${LIST}`]: () => json(200, { items: [current] }),
    [`PUT ${TOOLS}`]: async (request: Request) => {
      const { permissions } = (await request.json()) as {
        permissions: Record<string, Tool["permission"]>;
      };
      current = {
        ...current,
        tools: current.tools.map(({ off, ...one }) => {
          const permission = permissions[one.name];
          return permission === undefined
            ? { ...one, ...(off && { off }) }
            : { ...one, permission };
        }),
      };
      return json(200, { server: current, receipt_id: RECEIPT_ID });
    },
  };
}

/** The tool permissions on the page the server's name opens. */
async function opened() {
  const list = await screen.findByRole("table", { name: "워크스페이스 서버" });
  const user = await setupUser();
  await user.click(within(list).getByRole("link", { name: "wiki" }));
  const row = await screen.findByRole("region", { name: "도구 권한" });
  return { row, page: screen.getByRole("main"), user };
}

const choice = (row: HTMLElement, name: string | RegExp) =>
  within(row).getByRole("group", { name });
const pressed = (row: HTMLElement, name: string | RegExp) =>
  within(choice(row, name))
    .queryAllByRole("button", { pressed: true })
    .map((button) => button.textContent);
const button = (row: HTMLElement, name: string | RegExp, label: string) =>
  within(choice(row, name)).getByRole("button", { name: label });
const puts = (api: {
  calls: { method: string; path: string; body: unknown }[];
}) =>
  api.calls
    .filter((call) => call.method === "PUT" && call.path === TOOLS)
    .map((call) => call.body);

describe("워크스페이스 MCP 도구 권한", () => {
  test("tools stand in the groups they read or write in, each with its one value", async () => {
    renderAt(PAGE, routes([server()]));
    const { row } = await opened();
    const names = (group: string) =>
      within(within(row).getByRole("region", { name: group }))
        .getAllByRole("listitem")
        .map((item) => item.querySelector("code")?.textContent);
    expect(names("읽는 도구")).toEqual(["search"]);
    expect(names("쓰는 도구")).toEqual(["edit_page"]);
    expect(row.textContent).toContain("Finds pages");
    expect(pressed(row, "search 권한")).toEqual(["허용"]);
    expect(pressed(row, "edit_page 권한")).toEqual(["항상 묻기"]);
  });

  test("a pick is saved at once with the value it was read as, and can be taken back", async () => {
    const { api } = renderAt(PAGE, { ...routes([]), ...kept(server()) });
    const { row, user } = await opened();
    await user.click(button(row, "edit_page 권한", "차단"));
    await screen.findByText("edit_page: 차단");
    expect(pressed(row, "edit_page 권한")).toEqual(["차단"]);
    await user.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() =>
      expect(pressed(row, "edit_page 권한")).toEqual(["항상 묻기"]),
    );
    expect(puts(api)).toEqual([
      {
        permissions: { edit_page: "block" },
        expected_permissions: { edit_page: "ask" },
      },
      {
        permissions: { edit_page: "ask" },
        expected_permissions: { edit_page: "block" },
      },
    ]);
  });

  test("the choice over a group sets every tool in it, and taking it back gives each its own again", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      ...kept(
        server({
          tools: [
            SEARCH,
            EDIT,
            tool("delete_page", { read_only: false, permission: "block" }),
          ],
        }),
      ),
    });
    const { row, user } = await opened();
    // A group of one has no second choice that says the same.
    expect(
      within(row).queryAllByRole("group", { name: /^읽는 도구/ }),
    ).toHaveLength(0);
    expect(pressed(row, "쓰는 도구 모두의 권한, 섞여 있음")).toEqual([]);
    await user.click(button(row, /^쓰는 도구 모두의 권한/, "차단"));
    await screen.findByText("쓰는 도구 2개: 차단");
    expect(pressed(row, "쓰는 도구 모두의 권한")).toEqual(["차단"]);
    await user.click(screen.getByRole("button", { name: "되돌리기" }));
    await waitFor(() =>
      expect(pressed(row, "edit_page 권한")).toEqual(["항상 묻기"]),
    );
    expect(pressed(row, "delete_page 권한")).toEqual(["차단"]);
    const was = { edit_page: "ask", delete_page: "block" };
    const all = { edit_page: "block", delete_page: "block" };
    expect(puts(api)).toEqual([
      { permissions: all, expected_permissions: was },
      { permissions: was, expected_permissions: all },
    ]);
  });

  test("new tools stand first, blocked with nothing chosen, until an owner chooses", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      ...kept(
        server({
          tools: [
            SEARCH,
            EDIT,
            tool("look", { permission: "block", off: "new" }),
          ],
          unlisted_tools_off: [{ name: "gone_since", reason: "new" }],
        }),
      ),
    });
    const { row, user } = await opened();
    const groups = within(row)
      .getAllByRole("region")
      .map((group) => group.getAttribute("aria-label"));
    expect(groups).toEqual(["새 도구", "읽는 도구", "쓰는 도구"]);
    const fresh = within(row).getByRole("region", { name: "새 도구" });
    expect(fresh.textContent).toContain("고를 때까지 차단합니다");
    expect(fresh.textContent).toContain("지금 목록에 없음");
    expect(pressed(row, "look 권한, 아직 고르지 않음")).toEqual([]);
    await user.click(button(row, /^look 권한/, "허용"));
    await waitFor(() => expect(pressed(row, "look 권한")).toEqual(["허용"]));
    expect(puts(api)).toEqual([
      {
        permissions: { look: "allow" },
        expected_permissions: { look: "block" },
      },
    ]);
  });

  test.each([
    {
      answer: () => apiError(412, "VERSION_MISMATCH", "changed since"),
      says: translate("ko", "workspaceMcp.error.VERSION_MISMATCH"),
    },
    {
      answer: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          field: "permissions.search",
          reason_code: "tool_unknown",
        }),
      says: "서버의 도구 목록에 없는 도구가 있습니다. 도구를 다시 읽은 뒤 저장하세요.",
    },
  ])(
    "a refused pick says why and shows what is saved now: $says",
    async ({ answer, says }) => {
      let current = server();
      renderAt(PAGE, {
        ...routes([]),
        [`GET ${LIST}`]: () => json(200, { items: [current] }),
        [`PUT ${TOOLS}`]: answer,
      });
      const { row, user } = await opened();
      current = server({ tools: [{ ...SEARCH, permission: "ask" }, EDIT] });
      await user.click(button(row, "search 권한", "차단"));
      expect(await screen.findByText(says)).toBeDefined();
      await waitFor(() =>
        expect(pressed(row, "search 권한")).toEqual(["항상 묻기"]),
      );
      expect(
        screen.queryAllByRole("button", { name: "되돌리기" }),
      ).toHaveLength(0);
    },
  );

  test("more than twelve tools can be searched by name and by what they do", async () => {
    const many = Array.from({ length: 12 }, (_, at) => tool(`list_${at}`));
    renderAt(PAGE, routes([server({ tools: [SEARCH, ...many] })]));
    const { row, user } = await opened();
    const names = () =>
      [...row.querySelectorAll("li code")].map((name) => name.textContent);
    const search = within(row).getByRole("textbox", { name: "도구 찾기" });
    await user.type(search, "FINDS");
    expect(names()).toEqual(["search"]);
    await user.type(search, " nothing");
    expect(names()).toEqual([]);
    expect(row.textContent).toContain("찾는 도구가 없습니다");
  });

  test("twelve tools have no search", async () => {
    const tools = Array.from({ length: 12 }, (_, at) => tool(`list_${at}`));
    renderAt(PAGE, routes([server({ tools })]));
    const { row } = await opened();
    expect(within(row).queryAllByRole("textbox")).toHaveLength(0);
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

  test.each([
    ["can list", null],
    ["from before", undefined],
  ])("a server sessions %s says nothing of it", async (_, tools_unlistable) => {
    renderAt(PAGE, routes([server({ tools_unlistable })]));
    const { row } = await opened();
    expect(row.textContent).not.toContain("세션이 이 서버의 도구 목록을");
  });

  test("a tool's name, description and hint draw as text, never as markup", async () => {
    renderAt(
      PAGE,
      routes([
        server({
          tools: [
            tool("<img src=x onerror=alert(1)>", {
              description: "<script>alert(2)</script><b>bold</b>",
            }),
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
  /** The lines of what changed, apart from the section's own rows. */
  const changedLines = (page: HTMLElement) =>
    within(page)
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
    const { page } = await opened();
    expect(page.textContent).toContain(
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
    const { page } = await opened();
    expect(page.textContent).not.toContain("바뀌었습니다");
  });

  test("reading again names each kind of change", async () => {
    let current = server({
      tools_unread: { added: 2, now_writes: 1, now_reads: 1, removed: 1 },
    });
    renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: [current] }),
      [`POST ${TOOLS}/refresh`]: () => {
        current = server({
          tools: [
            SEARCH,
            tool("edit_page", { permission: "block", off: "now_writes" }),
            tool("create_issue", { permission: "block", off: "new" }),
            tool("search_issues", { permission: "block", off: "new" }),
            tool("tidy", { permission: "block", off: "now_reads" }),
          ],
        });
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
    });
    const { page, user } = await opened();
    await user.click(again());
    await within(page).findByText("도구 5개가 바뀌었습니다");
    expect(
      await screen.findByText(
        "wiki의 도구를 다시 읽었습니다. 도구 5개가 바뀌었습니다.",
      ),
    ).toBeTruthy();
    expect(changedLines(page)).toEqual([
      "새 도구 2개: create_issue, search_issues",
      "쓰기로 바뀐 도구 1개: edit_page",
      "읽기로 바뀐 도구 1개: tidy",
      "없어진 도구 1개: old_search",
    ]);
    expect(page.textContent).not.toContain("이 서버의 도구가 바뀌었습니다");
  });

  test("reading again counts only the tools that can be used now", async () => {
    renderAt(PAGE, {
      ...routes([server()]),
      [`POST ${TOOLS}/refresh`]: () =>
        json(
          200,
          server({
            tools: [SEARCH, tool("file_report", { unavailable: true })],
          }),
        ),
    });
    const { user } = await opened();
    await user.click(again());
    await screen.findByText("wiki의 도구를 다시 읽었습니다. 1개입니다.");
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
      const { page, user } = await opened();
      await user.click(again());
      expect(await screen.findByText(said)).toBeTruthy();
      expect(changedLines(page)).toEqual([]);
    },
  );
});
