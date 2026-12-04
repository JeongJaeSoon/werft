import { describe, expect, test } from "bun:test";
import type { WorkspaceMcpServer } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { translate } from "../i18n/i18n.tsx";
import {
  apiError,
  json,
  me,
  memberMe,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, within } = await appHarness();

const PAGE = "/settings/workspace/mcp-servers";
const LIST = "/v1/workspace/mcp-servers";
const ID = "3f2b1c4d-0000-4000-8000-000000000001";
const TOOLS = `${LIST}/${ID}/tools`;
const AT = "2026-11-15T01:00:00.000Z";
const OWNER = { user_id: USER_ID, display_name: "Owner" };

function server(over: Partial<WorkspaceMcpServer> = {}): WorkspaceMcpServer {
  return {
    id: ID,
    name: "wiki",
    url: "https://mcp.example.com/mcp",
    auth_kind: "none",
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
    created_by: OWNER,
    created_at: AT,
    ...over,
  };
}

const routes = (
  items: readonly WorkspaceMcpServer[],
  signedIn = me(),
): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => json(200, signedIn),
  [`GET ${LIST}`]: () => json(200, { items, limit: 20 }),
});

/** The server's row with its tool access opened. */
async function opened() {
  const list = await screen.findByRole("list", { name: "워크스페이스 서버" });
  const row = within(list)
    .getAllByRole("listitem")
    .find((item) => item.textContent?.includes("wiki")) as HTMLElement;
  const user = await setupUser();
  await user.click(within(row).getByText("도구 권한"));
  return { row, user };
}

describe("워크스페이스 MCP 도구 권한", () => {
  test("a new server says tools not set may read and may not write", async () => {
    renderAt(PAGE, routes([server({ tool_default: "read_only" })]));
    const { row } = await opened();
    expect(row.textContent).toContain(
      "설정 안 한 도구: 읽기 허용·쓰기 차단(새 서버 기본)",
    );
    expect(row.textContent).not.toContain("모두 허용(기존 서버 기본)");
  });

  test("a server from before says every tool not set is allowed", async () => {
    renderAt(PAGE, routes([server({ tool_default: "allow_all" })]));
    const { row } = await opened();
    expect(row.textContent).toContain(
      "설정 안 한 도구: 모두 허용(기존 서버 기본)",
    );
    expect(row.textContent).not.toContain("읽기 허용·쓰기 차단(새 서버 기본)");
  });

  test("each tool shows what the server says apart from the admin's word", async () => {
    renderAt(PAGE, routes([server()]));
    const { row } = await opened();
    const tools = within(row).getByRole("list", { name: "wiki의 도구" });
    const [search, edit] = within(tools).getAllByRole("listitem");
    expect(search?.textContent).toContain("서버 표시: 읽기");
    expect(edit?.textContent).toContain("서버 표시: 쓰기");
    expect(
      (within(row).getByLabelText("edit_page 관리자 값") as HTMLSelectElement)
        .value,
    ).toBe("allow");
    expect(row.textContent).toContain(
      "읽기 허용은 서버가 알린 readOnlyHint를 그대로 믿습니다. 서버가 쓰기 도구를 읽기로 알리면 그 도구도 허용됩니다. 믿지 못하는 서버는 도구별로 막거나 서버를 끄세요.",
    );
  });

  test("saving sends the default and every admin word, follow left out", async () => {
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
      within(row).getByLabelText("search 관리자 값"),
      "block",
    );
    await user.selectOptions(
      within(row).getByLabelText("edit_page 관리자 값"),
      "follow",
    );
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 권한 저장" }),
    );
    expect(
      await screen.findByText(
        "wiki의 도구 권한을 저장했습니다. 막은 도구는 실행 중인 세션에서도 다음 호출부터 거절되고, 허용한 도구는 다음에 시작하는 세션부터 씁니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.method === "PUT" && call.path === TOOLS)
        .map((call) => call.body),
    ).toEqual([
      { tool_default: "allow_all", tool_choices: { search: "block" } },
    ]);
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
      [`GET ${LIST}`]: () => json(200, { items: [current], limit: 20 }),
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
      within(row).getByLabelText("search 관리자 값"),
      "block",
    );
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 다시 읽기" }),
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
      (within(row).getByLabelText("search 관리자 값") as HTMLSelectElement)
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
        "wiki의 도구 권한을 저장했습니다. 막은 도구는 실행 중인 세션에서도 다음 호출부터 거절되고, 허용한 도구는 다음에 시작하는 세션부터 씁니다.",
      ),
    ).toBeDefined();
    expect(
      api.calls
        .filter((call) => call.method === "PUT" && call.path === TOOLS)
        .map((call) => call.body),
    ).toEqual([
      { tool_default: "allow_all", tool_choices: { search: "block" } },
    ]);
    expect(row.textContent).not.toContain("초안에서 뺐습니다");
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
      [`GET ${LIST}`]: () => json(200, { items: [current], limit: 20 }),
      [`POST ${TOOLS}/refresh`]: () => {
        current = listed(["search"]);
        return json(200, current);
      },
    });
    const { row, user } = await opened();
    for (const tool of ["alpha", "beta", "gamma"]) {
      await user.selectOptions(
        within(row).getByLabelText(`${tool} 관리자 값`),
        "block",
      );
    }
    await user.click(
      within(row).getByRole("button", { name: "wiki 도구 다시 읽기" }),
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

  test("a server sessions can list, or one from before, says nothing of it", async () => {
    renderAt(
      PAGE,
      routes([
        server({ tools_unlistable: null }),
        server({
          id: "3f2b1c4d-0000-4000-8000-000000000002",
          name: "notes",
          tools_unlistable: undefined,
        }),
      ]),
    );
    const { row } = await opened();
    const list = await screen.findByRole("list", { name: "워크스페이스 서버" });
    expect(row.textContent).not.toContain("세션이 이 서버의 도구 목록을");
    expect(list.textContent).not.toContain("세션이 이 서버의 도구 목록을");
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
    const tools = within(row).getByRole("list", { name: "wiki의 도구" });
    const [search, edit] = within(tools).getAllByRole("listitem");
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

  test("a member reads the tools and the words but changes nothing", async () => {
    const { api } = renderAt(PAGE, routes([server()], memberMe()));
    const { row } = await opened();
    expect(row.textContent).toContain(
      "설정 안 한 도구: 읽기 허용·쓰기 차단(새 서버 기본)",
    );
    expect(row.textContent).toContain("관리자 값: 허용");
    expect(row.textContent).toContain("관리자 값: 기본값 따름");
    expect(within(row).queryAllByRole("radio")).toEqual([]);
    expect(within(row).queryAllByRole("combobox")).toEqual([]);
    expect(
      within(row).queryByRole("button", { name: "wiki 도구 권한 저장" }),
    ).toBeNull();
    expect(api.calls.filter((call) => call.method !== "GET")).toEqual([]);
  });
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

  test("several tools read away", () => {
    expect(say("ko", "workspaceMcp.toolRules.droppedMany")).toBe(
      "도구 3개(A, B, C)가 서버에서 사라져 초안에서 뺐습니다",
    );
    expect(say("en", "workspaceMcp.toolRules.droppedMany")).toBe(
      "Removed from your draft, as the server no longer lists these 3 tools: A, B, C",
    );
    expect(say("ja", "workspaceMcp.toolRules.droppedMany")).toBe(
      "サーバーから消えたツール 3 個(A, B, C)を下書きから外しました",
    );
  });

  test("one tool read away", () => {
    expect(say("ko", "workspaceMcp.toolRules.dropped")).toBe(
      "서버에서 사라진 도구를 초안에서 뺐습니다: A",
    );
    expect(say("en", "workspaceMcp.toolRules.dropped")).toBe(
      "Removed from your draft, as the server no longer lists it: A",
    );
    expect(say("ja", "workspaceMcp.toolRules.dropped")).toBe(
      "サーバーから消えたツールを下書きから外しました: A",
    );
  });

  test("annotations that are not an object", () => {
    expect(say("ko", "workspaceMcp.toolRules.unlistableAnnotations")).toBe(
      "세션이 이 서버의 도구 목록을 읽지 못해 허용된 도구도 쓰지 못합니다. 도구 t의 annotations가 객체가 아닙니다: null",
    );
    expect(say("en", "workspaceMcp.toolRules.unlistableAnnotations")).toBe(
      "Sessions cannot read this server's tool list, so they cannot use any of its tools, allowed or not. The annotations of tool t are not an object: null",
    );
    expect(say("ja", "workspaceMcp.toolRules.unlistableAnnotations")).toBe(
      "セッションはこのサーバーのツール一覧を読めないため、許可したツールも使えません。ツール t の annotations がオブジェクトではありません: null",
    );
  });
});
