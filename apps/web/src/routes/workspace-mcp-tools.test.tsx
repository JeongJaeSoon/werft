import { describe, expect, test } from "bun:test";
import type { WorkspaceMcpServer } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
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
