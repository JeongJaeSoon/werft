import { describe, expect, test } from "bun:test";
import type { WorkspaceMcpServerList } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { markMcpSignIn, mcpSignInOf } from "./mcp-sign-in-mark.ts";

type WorkspaceMcpServer = WorkspaceMcpServerList["items"][number];

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/mcp-servers";
const LIST = "/v1/workspace/mcp-servers";
const WIKI = "3f2b1c4d-0000-4000-8000-000000000001";
const TRACKER = "3f2b1c4d-0000-4000-8000-000000000002";
const AT = "2026-11-15T01:00:00.000Z";
const OWNER = { user_id: USER_ID, display_name: "Owner" };

function oauthServer(
  over: Partial<WorkspaceMcpServer> = {},
): WorkspaceMcpServer {
  return {
    id: WIKI,
    name: "wiki",
    url: "https://mcp.example.com/mcp",
    auth_kind: "oauth",
    redirect_uri: `https://console.test${PAGE}/${WIKI}/callback`,
    oauth: {
      issuer: "https://auth.example.com",
      scope: "read write",
      client_registration: "dcr",
      client_id: "client-1",
      has_client_secret: false,
      dcr_supported: true,
    },
    bearer: null,
    connection: {
      state: "active",
      reauth_reason: null,
      connected_by: OWNER,
      connected_at: AT,
      granted_scope: "read",
      access_expires_at: AT,
    },
    tool_default: "read_only",
    tools: [
      {
        name: "search",
        description: null,
        read_only: true,
        choice: null,
        allowed: true,
      },
      {
        name: "fetch",
        description: "Reads a page",
        read_only: false,
        choice: "allow",
        allowed: true,
      },
    ],
    tools_skipped: 1,
    tools_read_at: AT,
    default_install: true,
    created_by: OWNER,
    created_at: AT,
    ...over,
  };
}

const UNCONNECTED = {
  state: "none",
  reauth_reason: null,
  connected_by: null,
  connected_at: null,
  granted_scope: null,
  access_expires_at: null,
} as const;

function bearerServer(): WorkspaceMcpServer {
  return oauthServer({
    id: TRACKER,
    name: "tracker",
    url: "https://tracker.example.com/mcp",
    auth_kind: "bearer",
    redirect_uri: null,
    oauth: null,
    bearer: { last4: "wxyz" },
    connection: {
      ...UNCONNECTED,
      state: "active",
      connected_by: { user_id: USER_ID, display_name: "Owner Kim" },
      connected_at: AT,
    },
    tools: [],
    tools_skipped: 0,
  });
}

/** A public server: connected from the start, by no one. */
function noneServer(): WorkspaceMcpServer {
  return oauthServer({
    id: TRACKER,
    name: "deepwiki",
    url: "https://mcp.example.com/mcp",
    auth_kind: "none",
    redirect_uri: null,
    oauth: null,
    bearer: null,
    connection: { ...UNCONNECTED, state: "active", connected_at: AT },
  });
}

const routes = (
  items: readonly WorkspaceMcpServer[],
  signedIn = me(),
): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => json(200, signedIn),
  [`GET ${LIST}`]: () => json(200, { items }),
});

const list = async () =>
  screen.findByRole("table", { name: "워크스페이스 서버" });
const rowOf = async (name: string) => {
  const link = within(await list()).getByRole("link", { name });
  const row = link.closest("tr");
  if (!row) throw new Error(`no row for ${name}`);
  return row;
};
/** The server's own page, opened from the list: from another page of one, back first. */
const pageOf = async (name: string) => {
  const user = await setupUser();
  await screen.findByRole("heading", { level: 1 });
  const title = () => screen.queryByRole("heading", { level: 1, name });
  if (title() === null) {
    // The list's own trail names the settings alone.
    const trail = screen.queryByRole("navigation", { name: "위치" });
    const back =
      trail && within(trail).queryByRole("link", { name: "MCP 서버" });
    if (back) await user.click(back);
    await user.click(within(await list()).getByRole("link", { name }));
    await waitFor(() => expect(title() === null).toBe(false));
  }
  // How it was connected waits in a fold once it is.
  const fold = screen.queryByRole("button", { name: /^고급/, expanded: false });
  if (fold) await user.click(fold);
  return screen.getByRole("main");
};
/** Past the window that offers the services Werft knows, to the one that takes an address. */
const byAddress = async (user: Awaited<ReturnType<typeof setupUser>>) => {
  await user.click(await screen.findByRole("button", { name: "서버 등록" }));
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: /서버 주소로 등록/,
    }),
  );
  await screen.findByLabelText("서버 URL");
};
const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");

describe("워크스페이스 MCP 서버", () => {
  test("a row says whose external account the agents' calls run as", async () => {
    renderAt(PAGE, routes([oauthServer(), bearerServer()]));
    const wiki = await pageOf("wiki");
    expect(wiki.textContent).toContain("연결됨");
    expect(wiki.textContent).toContain("https://mcp.example.com/mcp");
    expect(wiki.textContent).toContain("도구 2개");
    expect(wiki.textContent).toContain("1개 제외");
    expect(wiki.textContent).toContain("mcp__wiki__*");
    const acting = within(wiki).getByRole("region", {
      name: "사용 계정",
    });
    expect(acting.textContent).toContain("로그인한 사람: Owner");
    expect(acting.textContent).toContain("read");
    // Only what the console knows: the person, never an external identity.
    expect(acting.textContent).not.toContain("@");

    const tracker = within(await pageOf("tracker")).getByRole("region", {
      name: "사용 계정",
    });
    expect(tracker.textContent).toContain("Owner Kim");
    expect(tracker.textContent).toContain("wxyz");
  });

  test("a server no session carries says why, and a server that rides says nothing", async () => {
    renderAt(
      PAGE,
      routes([
        oauthServer({ session_left_out: "server_too_large" }),
        bearerServer(),
      ]),
    );
    const wiki = await pageOf("wiki");
    expect(wiki.textContent).toContain(
      "도구 목록이 2 MiB를 넘어 이 서버는 어느 세션에도 실리지 않습니다.",
    );
    expect(
      (await pageOf("tracker")).textContent?.includes("세션에도 실리지"),
    ).toBe(false);
  });

  test("a server whose tool list was not read to the end says so", async () => {
    renderAt(
      PAGE,
      routes([oauthServer({ session_left_out: "tools_unfinished" })]),
    );
    expect((await pageOf("wiki")).textContent).toContain(
      "도구 목록을 끝까지 읽지 못해 이 서버는 어느 세션에도 실리지 않습니다.",
    );
  });

  test("a server not yet connected shows no acting account", async () => {
    renderAt(PAGE, routes([oauthServer({ connection: UNCONNECTED })]));
    const wiki = await pageOf("wiki");
    expect(wiki.textContent).toContain("연결 안 됨");
    // Who connects decides what every agent reads and writes as.
    expect(wiki.textContent).toContain(
      "이 연결의 신원(계정 권한)으로 모든 에이전트가 읽고 씁니다.",
    );
    expect(
      within(wiki).queryByRole("region", { name: "사용 계정" }) === null,
    ).toBe(true);
    expect(
      within(wiki).getByRole("button", { name: "wiki 연결" }),
    ).toBeDefined();
    expect(
      within(wiki).queryByRole("button", { name: "wiki 연결 끊기" }) === null,
    ).toBe(true);
  });

  test("an expired sign-in says why and offers to connect again", async () => {
    renderAt(
      PAGE,
      routes([
        oauthServer({
          connection: {
            ...oauthServer().connection,
            state: "needs_reauth",
            reauth_reason: "invalid_grant",
          },
        }),
      ]),
    );
    const wiki = await pageOf("wiki");
    expect(wiki.textContent).toContain("다시 연결 필요");
    expect(wiki.textContent).toContain("다시 연결하세요");
    expect(
      within(wiki).getByRole("button", { name: "wiki 다시 연결" }),
    ).toBeDefined();
  });

  test("connect leaves for the authorization server the API names", async () => {
    // An agent's sign-in left unfinished in this tab.
    markMcpSignIn(WIKI, { kind: "agent", id: AGENT_ID });
    const authorization = "https://auth.example.com/authorize?state=s1";
    const { api, left } = renderAt(PAGE, {
      ...routes([oauthServer({ connection: UNCONNECTED })]),
      [`POST ${LIST}/${WIKI}/oauth/start`]: () =>
        json(200, { authorization_url: authorization, expires_at: AT }),
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("wiki")).getByRole("button", { name: "wiki 연결" }),
    );
    await waitFor(() => expect(left).toEqual([authorization]));
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `${LIST}/${WIKI}/oauth/start`,
    ]);
    // The callback then finishes it as the workspace's, not that agent's.
    expect(mcpSignInOf(WIKI)).toBe(null);
  });

  test("a refused start says the server's reason", async () => {
    const { left } = renderAt(PAGE, {
      ...routes([oauthServer({ connection: UNCONNECTED })]),
      [`POST ${LIST}/${WIKI}/oauth/start`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "console_origin_unset",
        }),
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("wiki")).getByRole("button", { name: "wiki 연결" }),
    );
    expect(
      await screen.findByText(/콘솔 주소\(CONSOLE_ORIGIN\)가 설정되지 않아/),
    ).toBeDefined();
    expect(left).toEqual([]);
  });

  test("a start the key service stopped says so", async () => {
    renderAt(PAGE, {
      ...routes([oauthServer({ connection: UNCONNECTED })]),
      [`POST ${LIST}/${WIKI}/oauth/start`]: () => keyServiceError(),
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("wiki")).getByRole("button", { name: "wiki 연결" }),
    );
    expect(await screen.findByText(KEY_SERVICE_SAID)).toBeDefined();
  });

  test("register discovers first, then sends the name and scope", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        json(200, {
          url: "https://mcp.example.com/mcp",
          oauth: {
            issuer: "https://auth.example.com",
            scopes_supported: ["read", "write"],
            default_scope: "read",
            dcr_supported: true,
          },
        }),
      [`POST ${LIST}`]: () =>
        json(201, oauthServer({ connection: UNCONNECTED })),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "이 연결의 신원(계정 권한)으로 모든 에이전트가 읽고 씁니다.",
    );
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://mcp.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    const found = await within(dialog).findByRole("region", {
      name: "탐색 결과",
    });
    expect(found.textContent).toContain("https://auth.example.com");
    expect(found.textContent).toContain("동적 client 등록을 받습니다");
    expect(
      (within(dialog).getByLabelText("요청할 scope") as HTMLInputElement).value,
    ).toBe("read");
    await user.type(within(dialog).getByLabelText("이름"), "wiki");
    await user.click(within(dialog).getByRole("button", { name: "등록" }));
    expect(
      await screen.findByText(
        "wiki 서버를 등록했습니다. 연결을 눌러 인가 서버에 로그인하세요.",
      ),
    ).toBeDefined();
    expect(
      writes(api.calls).map((call) => [call.path, call.body] as const),
    ).toEqual([
      [`${LIST}/discover`, { url: "https://mcp.example.com/mcp" }],
      [
        LIST,
        {
          name: "wiki",
          url: "https://mcp.example.com/mcp",
          auth_kind: "oauth",
          scope: "read",
        },
      ],
    ]);
  });

  test("a name another server has is said before the press, and nothing is registered", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([bearerServer()]),
      [`POST ${LIST}/discover`]: () =>
        json(200, { url: "https://mcp.example.com/mcp", oauth: null }),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://mcp.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    await within(dialog).findByRole("region", { name: "탐색 결과" });
    await user.type(within(dialog).getByLabelText("이름"), bearerServer().name);
    await user.type(
      dialog.querySelector('input[name="token"]') as HTMLInputElement,
      "example-static-value",
    );
    const submit = within(dialog).getByRole("button", { name: "등록" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    await user.click(submit);
    expect(
      (
        await screen.findAllByText(
          "이미 쓰는 이름입니다. 이 워크스페이스의 다른 서버가 쓰고 있습니다.",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(
      api.calls.some((call) => call.method === "POST" && call.path === LIST),
    ).toBe(false);
  });

  test("a reserved name is refused in the dialog and nothing is registered", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        json(200, { url: "https://mcp.example.com/mcp", oauth: null }),
      [`POST ${LIST}`]: () => json(201, bearerServer()),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://mcp.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    await within(dialog).findByRole("region", { name: "탐색 결과" });
    await user.type(within(dialog).getByLabelText("이름"), "github");
    await user.type(
      dialog.querySelector('input[name="token"]') as HTMLInputElement,
      "example-static-value",
    );
    await user.click(within(dialog).getByRole("button", { name: "등록" }));
    expect(
      await screen.findByText(
        "github, browser, memory, werft는 쓸 수 없는 이름입니다.",
      ),
    ).toBeDefined();
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `${LIST}/discover`,
    ]);
  });

  test("register opens whatever number of servers the workspace holds: the page counts none of its own", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () =>
        json(200, { items: [oauthServer(), bearerServer()] }),
    });
    const user = await setupUser();
    await rowOf("tracker");
    const register = screen.getByRole("button", { name: "서버 등록" });
    expect(register.getAttribute("aria-disabled")).toBeNull();
    await user.click(register);
    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
  });

  test("a server without OAuth registers with a static value by default", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        json(200, { url: "https://tracker.example.com/mcp", oauth: null }),
      [`POST ${LIST}`]: () => json(201, bearerServer()),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://tracker.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    await within(dialog).findByRole("region", { name: "탐색 결과" });
    const kind = within(dialog).getByLabelText(
      "인증 방식",
    ) as HTMLSelectElement;
    expect(kind.value).toBe("bearer");
    // No OAuth to offer: a static value, or none at all.
    expect([...kind.options].map((option) => option.value)).toEqual([
      "bearer",
      "none",
    ]);
    expect(within(dialog).queryByLabelText("요청할 scope") === null).toBe(true);
    const secret = dialog.querySelector(
      'input[name="token"]',
    ) as HTMLInputElement;
    expect(secret.type).toBe("password");
    await user.type(within(dialog).getByLabelText("이름"), "tracker");
    await user.type(secret, "example-static-value");
    await user.click(within(dialog).getByRole("button", { name: "등록" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(writes(api.calls).at(-1)?.body).toEqual({
      name: "tracker",
      url: "https://tracker.example.com/mcp",
      auth_kind: "bearer",
      token: "example-static-value",
    });
  });

  test("a public server registers with no authentication and sends no token", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        json(200, { url: "https://mcp.example.com/mcp", oauth: null }),
      [`POST ${LIST}`]: () => json(201, noneServer()),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://mcp.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    await within(dialog).findByRole("region", { name: "탐색 결과" });
    await user.selectOptions(
      within(dialog).getByLabelText("인증 방식"),
      "none",
    );
    expect(dialog.textContent).toContain(
      "인증 없이 부를 수 있는 공개 서버에만 고르세요.",
    );
    expect(dialog.textContent).toContain(
      "Authorization 헤더도 다른 자격도 보내지 않습니다.",
    );
    expect(dialog.querySelector('input[name="token"]') === null).toBe(true);
    await user.type(within(dialog).getByLabelText("이름"), "deepwiki");
    await user.click(within(dialog).getByRole("button", { name: "등록" }));
    expect(
      await screen.findByText("deepwiki 서버를 인증 없이 등록했습니다."),
    ).toBeDefined();
    expect(writes(api.calls).at(-1)?.body).toEqual({
      name: "deepwiki",
      url: "https://mcp.example.com/mcp",
      auth_kind: "none",
    });
  });

  test("the register dialog states the address rule, not an operator list", async () => {
    renderAt(PAGE, routes([]));
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/IP 주소가 아닌 호스트 이름이어야 하고/),
    ).toBeDefined();
    expect(
      within(dialog).getByText(/풀린 주소가 모두 공개 주소여야/),
    ).toBeDefined();
    expect(
      within(dialog).getByText(/예외는 사설 주소로만 풀리는 호스트 이름뿐/),
    ).toBeDefined();
    expect(within(dialog).queryByText(/허용 목록/) === null).toBe(true);
  });

  test("a refused discovery keeps the dialog and says why", async () => {
    renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "endpoint_not_allowed",
        }),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://mcp.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    const refusal = await screen.findByText(/계정 정보나 #이 들어 있거나/);
    expect(refusal.textContent).toContain(
      "(http는 사설 주소로만 풀리는 서버만 됩니다)",
    );
    expect(within(dialog).queryByLabelText("이름") === null).toBe(true);
  });

  test("a url_invalid refusal names all three causes, not only the IP address", async () => {
    renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "url_invalid",
        }),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://user@mcp.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    const refusal = await screen.findByText(/URL이 올바르지 않습니다/);
    expect(refusal.textContent).toContain("URL 형식이어야 하고");
    expect(refusal.textContent).toContain("계정 정보(user@)나 #이 없어야");
    expect(refusal.textContent).toContain("IP 주소가 아닌 호스트 이름");
  });

  test("an old API's host_not_allowed answer says the operator opens it by upgrading the API", async () => {
    renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "host_not_allowed",
        }),
    });
    const user = await setupUser();
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("서버 URL"),
      "https://mcp.example.com/mcp",
    );
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    expect(
      await screen.findByText(
        /운영자 설정에 없는 host:port의 서버는 등록할 수 없습니다\. 운영자에게 API 업그레이드를 요청하세요/,
      ),
    ).toBeDefined();
  });

  test("a replaced static value leaves the cache and the keyboard goes back", async () => {
    const { api, services } = renderAt(PAGE, {
      ...routes([bearerServer()]),
      [`PUT ${LIST}/${TRACKER}/token`]: () => json(200, bearerServer()),
    });
    const user = await setupUser();
    const opener = within(await pageOf("tracker")).getByRole("button", {
      name: "tracker 토큰 바꾸기",
    });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    await user.type(
      dialog.querySelector('input[name="token"]') as HTMLInputElement,
      "fake-value-0000",
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText("tracker의 token을 바꿨습니다."),
    ).toBeDefined();
    expect(writes(api.calls).at(-1)?.body).toEqual({
      token: "fake-value-0000",
    });
    await waitFor(() =>
      expect(services.queryClient.getMutationCache().getAll()).toEqual([]),
    );
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test("closing the client and register dialogs gives the keyboard back", async () => {
    renderAt(
      PAGE,
      routes([
        oauthServer({
          oauth: {
            issuer: "https://auth.example.com",
            scope: "read",
            client_registration: "manual",
            client_id: "client-1",
            has_client_secret: false,
            dcr_supported: false,
          },
        }),
      ]),
    );
    const user = await setupUser();
    await list();
    for (const name of ["서버 등록", "wiki client 설정"]) {
      if (name !== "서버 등록") await pageOf("wiki");
      const opener = screen.getByRole("button", { name });
      await user.click(opener);
      await screen.findByRole("dialog");
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog") === null).toBe(true),
      );
      await waitFor(() => expect(document.activeElement === opener).toBe(true));
    }
  });

  test("disconnect asks first and says when revocation was not accepted", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([oauthServer()]),
      [`POST ${LIST}/${WIKI}/disconnect`]: () =>
        json(200, {
          server: oauthServer({ connection: UNCONNECTED }),
          revoked: false,
        }),
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("wiki")).getByRole("button", {
        name: "wiki 연결 끊기",
      }),
    );
    const confirm = await screen.findByRole("dialog");
    expect(confirm.textContent).toContain("인가 서버에 철회를 요청합니다");
    expect(writes(api.calls)).toEqual([]);
    await user.click(within(confirm).getByRole("button", { name: "끊기" }));
    expect(
      await screen.findByText(/wiki의 연결을 끊었습니다\. 인가 서버가/),
    ).toBeDefined();
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `${LIST}/${WIKI}/disconnect`,
    ]);
  });

  test("the tools of a server disconnected here stay listed as not usable now, and are not counted as usable", async () => {
    let current = oauthServer();
    renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items: [current] }),
      [`POST ${LIST}/${WIKI}/disconnect`]: () => {
        current = oauthServer({
          connection: UNCONNECTED,
          tools: current.tools.map((tool) => ({ ...tool, unavailable: true })),
        });
        return json(200, { server: current, revoked: true });
      },
    });
    const user = await setupUser();
    const said = async () =>
      within(await screen.findByRole("table", { name: "wiki의 도구" }))
        .getAllByRole("row")
        .slice(1)
        .map((tool) => tool.textContent?.includes("지금은 못 씀"));
    const page = await pageOf("wiki");
    expect(await said()).toEqual([false, false]);
    expect(page.textContent).toContain("도구 2개");
    await user.click(
      within(page).getByRole("button", { name: "wiki 연결 끊기" }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "끊기",
      }),
    );
    await waitFor(async () => expect(await said()).toEqual([true, true]));
    expect(screen.getByRole("main").textContent).toContain(
      "도구 0개 · 지금은 못 씀 2개",
    );
  });

  test("disconnecting a token says it is deleted here, not that anyone is asked to revoke it", async () => {
    renderAt(PAGE, routes([bearerServer()]));
    const user = await setupUser();
    await user.click(
      within(await pageOf("tracker")).getByRole("button", {
        name: "tracker 연결 끊기",
      }),
    );
    const said = (await screen.findByRole("dialog")).textContent;
    expect(said).toContain("저장한 token을 Werft에서 지웁니다");
    expect(said).not.toContain("인가 서버");
  });

  test.each([PAGE, `${PAGE}/${WIKI}`])(
    "a member who opens %s is told they may not see it, and the list is not asked for",
    async (address) => {
      const { api } = renderAt(address, routes([oauthServer()], memberMe()));
      await screen.findByText("이 화면을 볼 권한이 없습니다");
      expect(api.calls.filter((call) => call.path === LIST)).toEqual([]);
    },
  );

  test("a server with no authentication says so and offers only tools and delete", async () => {
    renderAt(PAGE, routes([noneServer()]));
    const row = await pageOf("deepwiki");
    expect(row.textContent).toContain("연결됨");
    expect(row.textContent).toContain("인증 없음");
    expect(row.textContent).not.toContain("지원하지 않는 인증");
    const acting = within(row).getByRole("region", {
      name: "인증 없음",
    });
    expect(acting.textContent).toContain("인증 없이 부르는 서버입니다.");
    expect(
      within(row).queryByRole("region", { name: "사용 계정" }) === null,
    ).toBe(true);
    expect(acting.textContent).not.toContain("알 수 없는 사용자");
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"))
        .filter((label) => label !== null),
    ).toEqual([
      "deepwiki 도구 다시 읽기",
      "deepwiki 도구 권한 저장",
      "deepwiki 삭제",
    ]);
  });

  test("a server of an auth kind this version does not know stays listed with delete only", async () => {
    const later = {
      ...bearerServer(),
      auth_kind: "mtls",
      bearer: null,
    } satisfies WorkspaceMcpServer;
    renderAt(PAGE, routes([oauthServer(), later]));
    const tracker = await pageOf("tracker");
    expect(tracker.textContent).toContain("지원하지 않는 인증");
    expect(tracker.textContent).toContain(
      "인증 방식(mtls)을 지원하지 않습니다",
    );
    expect(
      within(tracker).queryByRole("region", { name: "사용 계정" }) === null,
    ).toBe(true);
    expect(
      within(tracker)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["tracker 삭제"]);
    // The known row beside it keeps its actions.
    const wiki = await pageOf("wiki");
    expect(wiki.textContent).toContain("OAuth");
    expect(
      within(wiki).getByRole("button", { name: "wiki 다시 연결" }),
    ).toBeDefined();
    expect(
      within(wiki).getByRole("button", { name: "wiki 도구 다시 읽기" }),
    ).toBeDefined();
  });

  const using = (...names: string[]) =>
    names.map((name) => ({ id: crypto.randomUUID(), name }));

  test("the table says each server's state, sign-in type, tools, agents and levels", async () => {
    renderAt(
      PAGE,
      routes([
        oauthServer({
          agents: using("배포", "문의", "검토"),
          connection_layers: ["user", "workspace"],
          session_left_out: "server_too_large",
        }),
        { ...bearerServer(), agents: [] },
        { ...noneServer(), connection_layers: ["workspace"] },
      ]),
    );
    const table = await list();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual([
      "서버",
      "상태",
      "인증 방식",
      "도구",
      "사용 에이전트",
      "연결 단위",
    ]);
    const cells = async (name: string) =>
      within(await rowOf(name))
        .getAllByRole("cell")
        .map((cell) => cell.textContent);
    expect(await cells("wiki")).toEqual([
      // Two letters stand in for an icon; the end of the cell is the phone's line.
      "WIwikimcp.example.com세션에서 빠짐 · OAuth · 도구 2 · 배포 외 2개",
      "연결됨세션에서 빠짐",
      "OAuth",
      "2",
      "배포, 문의 외 1개",
      "워크스페이스 · 개인",
    ]);
    expect((await cells("tracker")).slice(3)).toEqual(["0", "—", "—"]);
    // An older API tells no agents: the cell stays empty, not "none".
    expect((await cells("deepwiki")).slice(4)).toEqual(["", "—"]);
  });

  test("delete names the agents that lose the server, and disconnect counts what stood on the account", async () => {
    renderAt(PAGE, {
      ...routes([
        oauthServer({ agents: using("배포", "문의") }),
        { ...bearerServer(), agents: [] },
      ]),
      [`GET ${LIST}/${WIKI}/impact`]: () =>
        json(200, { agents: 2, channels: 5, routines: 3 }),
      [`GET ${LIST}/${TRACKER}/impact`]: () =>
        apiError(503, "UNAVAILABLE", "later", true),
    });
    const user = await setupUser();
    for (const [name, disconnected, deleted] of [
      [
        "wiki",
        "영향받는 곳: 에이전트 2개, 채널 5개, 루틴 3개",
        "쓸 수 없게 되는 에이전트: 배포, 문의",
      ],
      // A count that fails is not a count of none.
      [
        "tracker",
        "영향받는 곳을 세지 못했습니다.",
        "쓸 수 없게 되는 에이전트가 없습니다.",
      ],
    ] as const) {
      for (const [action, said] of [
        ["연결 끊기", disconnected],
        ["삭제", deleted],
      ] as const) {
        await user.click(
          within(await pageOf(name)).getByRole("button", {
            name: `${name} ${action}`,
          }),
        );
        const dialog = await screen.findByRole("dialog");
        await waitFor(() => expect(dialog.textContent).toContain(said));
        await user.click(within(dialog).getByRole("button", { name: "취소" }));
        await waitFor(() =>
          expect(screen.queryByRole("dialog") === null).toBe(true),
        );
      }
    }
  });

  test("a deleted server's page goes back to the list, which says so", async () => {
    let items = [oauthServer(), bearerServer()];
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items }),
      [`DELETE ${LIST}/${WIKI}`]: () => {
        items = [bearerServer()];
        return new Response(null, { status: 204 });
      },
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("wiki")).getByRole("button", { name: "wiki 삭제" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(writes(api.calls)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "삭제" }));
    expect(await screen.findByText("wiki 서버를 삭제했습니다.")).toBeDefined();
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "wiki" }) === null).toBe(true),
    );
    expect(await rowOf("tracker")).toBeDefined();
  });

  test("an address of no server says it was not found", async () => {
    renderAt(`${PAGE}/${TRACKER}`, routes([oauthServer()]));
    expect(
      await screen.findByText("이 서버를 찾을 수 없습니다."),
    ).toBeDefined();
  });

  test("the owner sees the workspace servers and no installation catalog", async () => {
    renderAt(PAGE, routes([oauthServer()]));
    await list();
    const headings = screen
      .getAllByRole("heading")
      .map((heading) => heading.textContent);
    expect(headings).toContain("워크스페이스 서버");
    expect(headings).not.toContain("설치 카탈로그");
    // Not in any copy either, the page description included.
    expect(document.body.textContent).toContain(
      "모든 에이전트가 기본으로 씁니다",
    );
    expect(document.body.textContent).not.toContain("카탈로그");
  });
});

describe("서버가 받는 인증 방식", () => {
  const MCP_URL = "https://tracker.example.com/mcp";
  const fakeSecret = () => `fake-${crypto.randomUUID()}`;
  const discovered = () =>
    json(200, {
      url: MCP_URL,
      oauth: {
        issuer: "https://auth.example.com",
        scopes_supported: ["read", "write"],
        default_scope: "read",
        dcr_supported: true,
      },
    });
  /** A token server that takes OAuth sign-ins too. */
  const tokenAndOauth = (): WorkspaceMcpServer => ({
    ...bearerServer(),
    accepted_auth_kinds: ["bearer", "oauth"],
    redirect_uri: oauthServer().redirect_uri,
    oauth: oauthServer().oauth,
  });
  const closed = () =>
    waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));
  /** Opens the register dialog and discovers the URL. */
  const discover = async (user: Awaited<ReturnType<typeof setupUser>>) => {
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("서버 URL"), MCP_URL);
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    await within(dialog).findByRole("region", { name: "탐색 결과" });
    return dialog;
  };

  test("a token server on a URL that offers OAuth registers taking both, unless the box is cleared", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: discovered,
      [`POST ${LIST}`]: () => json(201, tokenAndOauth()),
    });
    const user = await setupUser();
    const secret = fakeSecret();
    const register = async (clear: boolean) => {
      const dialog = await discover(user);
      await user.selectOptions(
        within(dialog).getByLabelText("인증 방식"),
        "bearer",
      );
      const box = within(dialog).getByRole("checkbox", {
        name: "OAuth로도 연결할 수 있게 합니다",
      });
      // On to start with: the server was found to offer a sign-in.
      expect(box.getAttribute("aria-checked")).toBe("true");
      if (clear) await user.click(box);
      await user.type(within(dialog).getByLabelText("이름"), "tracker");
      await user.type(
        dialog.querySelector('input[name="token"]') as HTMLInputElement,
        secret,
      );
      await user.click(within(dialog).getByRole("button", { name: "등록" }));
      await closed();
      return writes(api.calls).at(-1)?.body;
    };
    expect(await register(false)).toEqual({
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: secret,
      accepted_auth_kinds: ["bearer", "oauth"],
    });
    expect(await register(true)).toEqual({
      name: "tracker",
      url: MCP_URL,
      auth_kind: "bearer",
      token: secret,
    });
  });

  test("a sign-in server takes tokens too only once its box is checked", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: discovered,
      [`POST ${LIST}`]: () =>
        json(201, oauthServer({ connection: UNCONNECTED })),
    });
    const user = await setupUser();
    const dialog = await discover(user);
    const box = within(dialog).getByRole("checkbox", {
      name: "정적 token으로도 연결할 수 있게 합니다",
    });
    // Off to start with: nothing says the server takes a token.
    expect(box.getAttribute("aria-checked")).toBe("false");
    await user.click(box);
    await user.type(within(dialog).getByLabelText("이름"), "wiki");
    await user.click(within(dialog).getByRole("button", { name: "등록" }));
    await closed();
    expect(writes(api.calls).at(-1)?.body).toEqual({
      name: "wiki",
      url: MCP_URL,
      auth_kind: "oauth",
      scope: "read",
      accepted_auth_kinds: ["bearer", "oauth"],
    });
  });

  test("a row offers the other kind its server takes: a token where the workspace signed in, a sign-in where it has a token", async () => {
    const authorization = "https://auth.example.com/authorize?state=s2";
    const secret = fakeSecret();
    const { api, left } = renderAt(PAGE, {
      ...routes([
        oauthServer({ accepted_auth_kinds: ["bearer", "oauth"] }),
        tokenAndOauth(),
      ]),
      [`PUT ${LIST}/${WIKI}/token`]: () => json(200, oauthServer()),
      [`POST ${LIST}/${TRACKER}/oauth/start`]: () =>
        json(200, { authorization_url: authorization, expires_at: AT }),
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("wiki")).getByRole("button", {
        name: "wiki 서버를 token으로 바꾸기",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    // Says what goes: the sign-in the token replaces.
    expect(dialog.textContent).toContain(
      "워크스페이스가 OAuth로 붙인 연결을 이 token으로 바꿉니다.",
    );
    await user.type(
      dialog.querySelector('input[name="token"]') as HTMLInputElement,
      secret,
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await closed();
    await user.click(
      within(await pageOf("tracker")).getByRole("button", {
        name: "tracker 서버를 OAuth로 바꾸기",
      }),
    );
    await waitFor(() => expect(left).toEqual([authorization]));
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `${LIST}/${WIKI}/token`,
      `${LIST}/${TRACKER}/oauth/start`,
    ]);
    expect(writes(api.calls)[0]?.body).toEqual({ token: secret });
  });

  test("a row from an API before the field offers no other kind", async () => {
    renderAt(PAGE, routes([oauthServer(), bearerServer()]));
    const names = async (row: string) =>
      within(await pageOf(row))
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? "");
    for (const row of ["wiki", "tracker"]) {
      const labels = await names(row);
      expect(labels.filter((label) => label.includes("로 바꾸기"))).toEqual([]);
      // What the server takes can still be set.
      expect(labels).toContain(`${row} 서버의 지원 방식 변경`);
      // Nor the levels, which that API has no route for.
      expect(labels).not.toContain(`${row}의 연결 단위 변경`);
    }
  });

  test("turning a level off sends the levels that stay, asking first with the number of connections", async () => {
    let asked = 0;
    const { api } = renderAt(PAGE, {
      ...routes([
        {
          ...bearerServer(),
          connection_layers: ["workspace", "agent", "user"],
        },
      ]),
      [`PUT ${LIST}/${TRACKER}/connection-layers`]: () => {
        asked += 1;
        return asked === 1
          ? apiError(400, "BAD_REQUEST", "refused", false, {
              reason_code: "connections_would_disconnect",
              connections: 2,
            })
          : json(200, {
              server: bearerServer(),
              receipt_id: crypto.randomUUID(),
              disconnected: 2,
            });
      },
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("tracker")).getByRole("button", {
        name: "tracker의 연결 단위 변경",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog)
        .getAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-checked")),
    ).toEqual(["true", "true", "true"]);
    await user.click(
      within(dialog).getByRole("checkbox", { name: "워크스페이스" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await user.click(
      await within(dialog).findByRole("button", { name: "끊고 저장" }),
    );
    expect(
      await screen.findByText("tracker의 연결 단위를 바꿨습니다."),
    ).toBeDefined();
    const body = {
      connection_layers: ["agent", "user"],
      expected_connection_layers: ["workspace", "agent", "user"],
    };
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      body,
      { ...body, acknowledge_disconnects: true },
    ]);
  });

  const overtaken: {
    route: string;
    button: string;
    box: string;
    now: Partial<WorkspaceMcpServer>;
    expected: string;
    seen: string[];
    left: string[];
  }[] = [
    {
      route: "accepted-auth-kinds",
      button: "tracker 서버의 지원 방식 변경",
      box: "OAuth",
      now: { accepted_auth_kinds: ["bearer"] },
      expected: "expected_accepted_auth_kinds",
      seen: ["bearer", "oauth"],
      left: ["true", "false"],
    },
    {
      route: "connection-layers",
      button: "tracker의 연결 단위 변경",
      box: "워크스페이스",
      now: { connection_layers: ["workspace", "agent"] },
      expected: "expected_connection_layers",
      seen: ["workspace", "agent", "user"],
      left: ["true", "true", "false"],
    },
  ];
  test.each(overtaken)(
    "$route: a save over what someone else saved says so and the boxes show what is saved now",
    async ({ route, button, box, now, expected, seen, left }) => {
      const open: WorkspaceMcpServer = {
        ...tokenAndOauth(),
        connection_layers: ["workspace", "agent", "user"],
      };
      let current = open;
      const { api } = renderAt(PAGE, {
        ...routes([]),
        [`GET ${LIST}`]: () => json(200, { items: [current] }),
        [`PUT ${LIST}/${TRACKER}/${route}`]: () =>
          apiError(412, "VERSION_MISMATCH", "changed since"),
      });
      const user = await setupUser();
      await user.click(
        within(await pageOf("tracker")).getByRole("button", { name: button }),
      );
      const dialog = await screen.findByRole("dialog");
      await user.click(within(dialog).getByRole("checkbox", { name: box }));
      current = { ...open, ...now };
      await user.click(within(dialog).getByRole("button", { name: "저장" }));
      expect(
        await screen.findByText(
          "그사이 다른 사람이 이 설정을 바꿔서 저장하지 않았습니다. 저장된 값을 다시 읽었으니 확인한 뒤 고치세요.",
        ),
      ).toBeDefined();
      await waitFor(() =>
        expect(
          within(dialog)
            .getAllByRole("checkbox")
            .map((one) => one.getAttribute("aria-checked")),
        ).toEqual(left),
      );
      expect(writes(api.calls).map((call) => call.body)).toEqual([
        expect.objectContaining({ [expected]: seen }),
      ]);
    },
  );

  test("a server with the workspace level off offers the workspace no token and no sign-in", async () => {
    renderAt(
      PAGE,
      routes([
        {
          ...tokenAndOauth(),
          connection: UNCONNECTED,
          connection_layers: ["agent", "user"],
        },
      ]),
    );
    const row = await pageOf("tracker");
    expect(row.textContent).toContain(
      "이 서버는 워크스페이스 단위 연결을 받지 않습니다.",
    );
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"))
        .filter((label) => label !== null),
    ).toEqual([
      "tracker 도구 권한 저장",
      "tracker 서버의 지원 방식 변경",
      "tracker의 연결 단위 변경",
      "tracker 삭제",
    ]);
  });

  test("an OAuth server with the workspace level off shows no acting identity and no switch to a token", async () => {
    renderAt(
      PAGE,
      routes([
        {
          ...oauthServer(),
          accepted_auth_kinds: ["bearer", "oauth"],
          connection: UNCONNECTED,
          connection_layers: ["agent"],
        },
      ]),
    );
    const row = await pageOf("wiki");
    expect(row.textContent).toContain(
      "이 서버는 워크스페이스 단위 연결을 받지 않습니다.",
    );
    expect(row.textContent).not.toContain("이 연결의 신원(계정 권한)으로");
    expect(
      within(row).queryByRole("region", { name: "사용 계정" }) === null,
    ).toBe(true);
    expect(
      within(row).queryByRole("button", {
        name: "wiki 서버를 token으로 바꾸기",
      }) === null,
    ).toBe(true);
  });

  test("an unconnected token server shows no sign-in identity notice", async () => {
    renderAt(PAGE, routes([{ ...bearerServer(), connection: UNCONNECTED }]));
    const row = await pageOf("tracker");
    expect(row.textContent).toContain("연결 안 됨");
    expect(row.textContent).not.toContain("이 연결의 신원(계정 권한)으로");
  });

  test("a connected server no longer shows the identity notice", async () => {
    renderAt(PAGE, routes([oauthServer()]));
    const row = await pageOf("wiki");
    expect(row.textContent).toContain("연결됨");
    expect(row.textContent).not.toContain("이 연결의 신원(계정 권한)으로");
  });

  test("a server with no authentication offers no connection levels button", async () => {
    renderAt(
      PAGE,
      routes([
        { ...noneServer(), connection_layers: ["agent", "user", "workspace"] },
      ]),
    );
    const row = await pageOf("deepwiki");
    expect(
      within(row).queryByRole("button", {
        name: "deepwiki의 연결 단위 변경",
      }) === null,
    ).toBe(true);
  });

  test("taking a kind out asks with the number of connections, then saves with the acknowledgement", async () => {
    let asked = 0;
    const { api } = renderAt(PAGE, {
      ...routes([tokenAndOauth()]),
      [`PUT ${LIST}/${TRACKER}/accepted-auth-kinds`]: () => {
        asked += 1;
        return asked === 1
          ? apiError(400, "BAD_REQUEST", "refused", false, {
              reason_code: "connections_would_disconnect",
              connections: 2,
            })
          : json(200, {
              server: bearerServer(),
              receipt_id: crypto.randomUUID(),
              disconnected: 2,
            });
      },
    });
    const user = await setupUser();
    const opener = within(await pageOf("tracker")).getByRole("button", {
      name: "tracker 서버의 지원 방식 변경",
    });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    const [token, signIn] = within(dialog).getAllByRole("checkbox");
    if (!token || !signIn) throw new Error("two kinds expected");
    expect(
      within(dialog).getByRole("checkbox", { name: "OAuth" }) === signIn,
    ).toBe(true);
    expect(
      [token, signIn].map((box) => box.getAttribute("aria-checked")),
    ).toEqual(["true", "true"]);

    // A server takes at least one kind: nothing is sent with both cleared.
    await user.click(token);
    await user.click(signIn);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(writes(api.calls)).toEqual([]);
    await user.click(token);

    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    expect(
      await screen.findByText(
        "저장하면 연결 2개가 끊깁니다. 끊고 저장하려면 한 번 더 누르세요.",
      ),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "끊고 저장" }));
    expect(
      await screen.findByText("tracker 서버가 받는 방식을 바꿨습니다."),
    ).toBeDefined();
    const body = {
      accepted_auth_kinds: ["bearer"],
      expected_accepted_auth_kinds: ["bearer", "oauth"],
    };
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      body,
      { ...body, acknowledge_disconnects: true },
    ]);
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test("a change of the boxes after the question asks again before it disconnects", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([tokenAndOauth()]),
      [`PUT ${LIST}/${TRACKER}/accepted-auth-kinds`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "connections_would_disconnect",
          connections: 1,
        }),
    });
    const user = await setupUser();
    await user.click(
      within(await pageOf("tracker")).getByRole("button", {
        name: "tracker 서버의 지원 방식 변경",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    const [token, signIn] = within(dialog).getAllByRole("checkbox");
    if (!token || !signIn) throw new Error("two kinds expected");
    await user.click(signIn);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await within(dialog).findByRole("button", { name: "끊고 저장" });
    // The number was for taking the sign-in out; now the token goes instead.
    await user.click(signIn);
    await user.click(token);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await within(dialog).findByRole("button", { name: "끊고 저장" });
    const read = { expected_accepted_auth_kinds: ["bearer", "oauth"] };
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      { accepted_auth_kinds: ["bearer"], ...read },
      { accepted_auth_kinds: ["oauth"], ...read },
    ]);
  });
});

describe("사설 주소의 서버 등록", () => {
  const PRIVATE_URL = "https://mcp.internal.example.com/mcp?site=eu";
  const unacknowledged = () =>
    apiError(400, "VALIDATION_FAILED", "private", false, {
      reason_code: "private_address_unacknowledged",
    });
  const saidYes = async (sent: Request) =>
    ((await sent.clone().json()) as { acknowledge_private?: boolean })
      .acknowledge_private === true;
  /** An API that takes an address only with the acknowledgement. */
  const privateApi = () => ({
    ...routes([]),
    [`POST ${LIST}/discover`]: async (sent: Request) =>
      (await saidYes(sent))
        ? json(200, { url: PRIVATE_URL, oauth: null })
        : unacknowledged(),
    [`POST ${LIST}`]: async (sent: Request) =>
      (await saidYes(sent)) ? json(201, noneServer()) : unacknowledged(),
  });
  const askFor = async (
    user: Awaited<ReturnType<typeof setupUser>>,
    url: string,
  ) => {
    await byAddress(user);
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("서버 URL"), url);
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    return dialog;
  };
  /** Registers the discovered server as one that takes no sign-in. */
  const registerPublic = async (
    user: Awaited<ReturnType<typeof setupUser>>,
    dialog: HTMLElement,
  ) => {
    await user.type(await within(dialog).findByLabelText("이름"), "wiki");
    await user.selectOptions(
      within(dialog).getByLabelText("인증 방식"),
      "none",
    );
    await user.click(within(dialog).getByRole("button", { name: "등록" }));
  };
  const CONFIRM = { name: "사설 주소에 연결할까요?" };
  const bodies = (api: {
    calls: readonly { method: string; path: string; body?: unknown }[];
  }) => writes(api.calls).map((call) => [call.path, call.body]);

  test("[보안] 확인하기 전에는 다시 부르지 않고, 확인하면 탐색과 등록에 모두 확인한 값을 싣는다", async () => {
    const { api } = renderAt(PAGE, privateApi() as never);
    const user = await setupUser();
    const dialog = await askFor(user, PRIVATE_URL);
    const confirm = await screen.findByRole("dialog", CONFIRM);
    expect(confirm.textContent).toContain(
      "mcp.internal.example.com 주소는 사설 네트워크에 있습니다",
    );
    expect(confirm.textContent).toContain("저장한 자격 증명을 보내고");
    // What follows ? may carry a key.
    expect(confirm.textContent).not.toContain("site=eu");
    expect(bodies(api)).toEqual([[`${LIST}/discover`, { url: PRIVATE_URL }]]);
    await user.click(
      within(confirm).getByRole("button", { name: "사설 주소로 연결" }),
    );
    await registerPublic(user, dialog);
    await waitFor(() => expect(bodies(api)).toHaveLength(3));
    expect(bodies(api).slice(1)).toEqual([
      [`${LIST}/discover`, { url: PRIVATE_URL, acknowledge_private: true }],
      [
        LIST,
        {
          name: "wiki",
          url: PRIVATE_URL,
          auth_kind: "none",
          acknowledge_private: true,
        },
      ],
    ]);
  });

  test("[보안] 취소하면 아무것도 보내지 않고, 주소를 바꾸면 다시 묻는다", async () => {
    const { api } = renderAt(PAGE, privateApi() as never);
    const user = await setupUser();
    const dialog = await askFor(user, PRIVATE_URL);
    await user.click(
      within(await screen.findByRole("dialog", CONFIRM)).getByRole("button", {
        name: "취소",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", CONFIRM) === null).toBe(true),
    );
    expect(bodies(api)).toHaveLength(1);

    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    await user.click(
      within(await screen.findByRole("dialog", CONFIRM)).getByRole("button", {
        name: "사설 주소로 연결",
      }),
    );
    await within(dialog).findByLabelText("이름");
    const url = within(dialog).getByLabelText("서버 URL");
    await user.clear(url);
    await user.type(url, "https://other.internal.example.com/mcp");
    await user.click(within(dialog).getByRole("button", { name: "탐색" }));
    await screen.findByRole("dialog", CONFIRM);
    expect(bodies(api).at(-1)).toEqual([
      `${LIST}/discover`,
      { url: "https://other.internal.example.com/mcp" },
    ]);
  });

  test("[보안] 탐색 뒤에 사설로 바뀐 주소는 등록할 때 묻고, 확인해야 등록한다", async () => {
    const { api } = renderAt(PAGE, {
      ...privateApi(),
      [`POST ${LIST}/discover`]: () =>
        json(200, { url: PRIVATE_URL, oauth: null }),
    } as never);
    const user = await setupUser();
    const dialog = await askFor(user, PRIVATE_URL);
    await registerPublic(user, dialog);
    const confirm = await screen.findByRole("dialog", CONFIRM);
    const body = { name: "wiki", url: PRIVATE_URL, auth_kind: "none" };
    expect(bodies(api).slice(1)).toEqual([[LIST, body]]);
    await user.click(
      within(confirm).getByRole("button", { name: "사설 주소로 연결" }),
    );
    await waitFor(() => expect(bodies(api)).toHaveLength(3));
    expect(bodies(api).at(-1)).toEqual([
      LIST,
      { ...body, acknowledge_private: true },
    ]);
  });

  test("[보안] 허용하지 않는 주소의 거절은 확인으로 넘길 수 없고 까닭을 말한다", async () => {
    const url = "http://localhost:8080/mcp";
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`POST ${LIST}/discover`]: () =>
        apiError(400, "VALIDATION_FAILED", "refused", false, {
          reason_code: "address_not_allowed",
        }),
    });
    const user = await setupUser();
    await askFor(user, url);
    expect(
      await screen.findByText(
        /loopback·link-local·metadata 주소나 이 설치의 구성 요소 주소로 풀리면 거절합니다/,
      ),
    ).toBeDefined();
    expect(screen.queryByRole("dialog", CONFIRM) === null).toBe(true);
    expect(bodies(api)).toEqual([[`${LIST}/discover`, { url }]]);
  });
});

describe("OAuth 콜백", () => {
  const CALLBACK = `${PAGE}/${WIKI}/callback`;

  test("it completes once with the code, state and iss, then returns with a notice", async () => {
    const { api, history } = renderAt(
      `${CALLBACK}?code=c1&state=s1&iss=https%3A%2F%2Fauth.example.com`,
      {
        ...routes([oauthServer()]),
        [`POST ${LIST}/${WIKI}/oauth/complete`]: () => json(200, oauthServer()),
      },
    );
    expect(await screen.findByText("wiki 서버를 연결했습니다.")).toBeDefined();
    expect(history.location.pathname).toBe(PAGE);
    expect(
      writes(api.calls).map((call) => [call.path, call.body] as const),
    ).toEqual([
      [
        `${LIST}/${WIKI}/oauth/complete`,
        { code: "c1", state: "s1", iss: "https://auth.example.com" },
      ],
    ]);
  });

  test("a refusal from the authorization server sends nothing", async () => {
    const { api } = renderAt(`${CALLBACK}?error=access_denied&state=s1`, {
      ...routes([]),
    });
    expect(
      await screen.findByText(
        /로그인을 허용하지 않았습니다\(코드: access_denied\)/,
      ),
    ).toBeDefined();
    expect(writes(api.calls)).toEqual([]);
    expect(
      screen.getByRole("link", { name: "MCP 서버로 돌아가기" }),
    ).toBeDefined();
  });

  test("a refused completion says the API's reason and keeps no code", async () => {
    const { history, services } = renderAt(
      `${CALLBACK}?code=code-once-1&state=s1`,
      {
        ...routes([]),
        [`POST ${LIST}/${WIKI}/oauth/complete`]: () =>
          apiError(400, "BAD_REQUEST", "refused", false, {
            reason_code: "oauth_flow_other_user",
          }),
      },
    );
    expect(
      await screen.findByText(/다른 사람이 시작한 로그인입니다/),
    ).toBeDefined();
    expect(history.location.pathname).toBe(CALLBACK);
    expect(history.location.href).not.toContain("code-once-1");
    await waitFor(() =>
      expect(services.queryClient.getMutationCache().getAll()).toEqual([]),
    );
  });

  test("an ended console sign-in stays here, out of the login address", async () => {
    const signedOut = () => apiError(401, "UNAUTHORIZED", "signed out", false);
    const { api, history } = renderAt(`${CALLBACK}?code=code-once-2&state=s1`, {
      ...routes([]),
      "GET /v1/auth/me": signedOut,
      [`POST ${LIST}/${WIKI}/oauth/complete`]: signedOut,
    });
    expect(
      await screen.findByText(
        /그사이 콘솔 로그인이 끝나 연결을 마치지 못했습니다/,
      ),
    ).toBeDefined();
    expect(history.location.pathname).toBe(CALLBACK);
    expect(history.location.href).not.toContain("code-once-2");
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `${LIST}/${WIKI}/oauth/complete`,
    ]);
  });

  test("an agent's sign-in completes on the agent and returns to its settings", async () => {
    const AGENT_SERVERS = `/v1/agents/${AGENT_ID}/mcp/workspace-servers`;
    const row = {
      server_id: WIKI,
      name: "wiki",
      on: true,
      state: "active" as const,
      connected_by: OWNER,
      tool_count: 0,
      tool_default: "read_only" as const,
      tools: [],
      agent_connection: {
        allowed: true,
        accepted_auth_kinds: ["oauth" as const],
        auth_kind: "oauth" as const,
        bearer_last4: null,
        state: "active" as const,
        reauth_reason: null,
        connected_by: OWNER,
        connected_at: AT,
      },
    };
    markMcpSignIn(WIKI, { kind: "agent", id: AGENT_ID });
    const { api, history } = renderAt(`${CALLBACK}?code=c1&state=s1`, {
      ...agentServer().routes,
      ...routes([]),
      [`GET ${AGENT_SERVERS}`]: () => json(200, { items: [row] }),
      [`POST ${AGENT_SERVERS}/${WIKI}/oauth/complete`]: () =>
        json(200, { servers: { items: [row] } }),
    });
    expect(
      await screen.findByText("wiki에 에이전트 계정을 연결했습니다."),
    ).toBeDefined();
    expect(history.location.pathname).toBe(`/agents/${AGENT_ID}`);
    expect(
      writes(api.calls).map((call) => [call.path, call.body] as const),
    ).toEqual([
      [`${AGENT_SERVERS}/${WIKI}/oauth/complete`, { code: "c1", state: "s1" }],
    ]);
    expect(mcpSignInOf(WIKI)).toBe(null);
  });
});

describe("imported servers", () => {
  const imported = () =>
    oauthServer({
      auth_kind: "none",
      accepted_auth_kinds: [],
      url: "https://mcp.internal.example.com/mcp",
      unchecked: true,
      redirect_uri: null,
      oauth: null,
      connection: UNCONNECTED,
      tools: [],
      tools_skipped: 0,
      tools_read_at: null,
    });

  test("the list says what is missing, and Connect asks before a private address", async () => {
    let asked = 0;
    const { api } = renderAt(PAGE, {
      ...routes([imported()]),
      [`POST ${LIST}/${WIKI}/connect`]: () => {
        asked += 1;
        return asked === 1
          ? apiError(400, "VALIDATION_FAILED", "private", false, {
              reason_code: "private_address_unacknowledged",
            })
          : json(200, { ...imported(), unchecked: undefined });
      },
    });
    const user = await setupUser();
    const row = await rowOf("wiki");
    expect(row.textContent).toContain("연결 확인 필요");
    expect(row.textContent).toContain("도구를 아직 읽지 않음");

    await user.click(within(row).getByRole("button", { name: "wiki 연결" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("mcp.internal.example.com");
    await user.click(
      within(dialog).getByRole("button", { name: "사설 주소로 연결" }),
    );
    await waitFor(() => expect(writes(api.calls)).toHaveLength(2));
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      {},
      { acknowledge_private: true },
    ]);
  });

  test("an address without its query is asked for it, and shown without one", async () => {
    let asked = 0;
    const cut = { ...imported(), url: "https://mcp.internal.example.com/mcp?" };
    const { api } = renderAt(PAGE, {
      ...routes([cut]),
      [`POST ${LIST}/${WIKI}/connect`]: () => {
        asked += 1;
        return asked === 1
          ? apiError(400, "VALIDATION_FAILED", "private", false, {
              reason_code: "private_address_unacknowledged",
            })
          : json(200, { ...cut, unchecked: undefined });
      },
    });
    const user = await setupUser();
    const row = await rowOf("wiki");
    expect(row.textContent).toContain("주소의 ? 뒤 필요");
    await user.click(within(row).getByRole("button", { name: "wiki 연결" }));
    const form = await screen.findByRole("dialog");
    await user.type(within(form).getByLabelText("주소의 쿼리"), "site=eu");
    await user.click(within(form).getByRole("button", { name: "연결" }));
    const confirm = await screen.findByRole("button", {
      name: "사설 주소로 연결",
    });
    expect(screen.getByRole("dialog").textContent).not.toContain("mcp?");
    await user.click(confirm);
    await waitFor(() => expect(writes(api.calls)).toHaveLength(2));
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      { url_query: "site=eu" },
      { url_query: "site=eu", acknowledge_private: true },
    ]);
  });

  test("the server's page offers Connect and no tool list yet", async () => {
    renderAt(PAGE, routes([imported()]));
    const page = await pageOf("wiki");
    expect(page.textContent).toContain("도구를 아직 읽지 않음");
    expect(
      within(page).getByRole("button", { name: "wiki 연결" }),
    ).toBeTruthy();
    expect(
      within(page).queryByRole("button", { name: /다시 읽기/ }),
    ).toBeNull();
  });
});
