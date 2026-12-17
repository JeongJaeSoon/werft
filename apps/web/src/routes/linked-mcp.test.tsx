import { beforeEach, describe, expect, test } from "bun:test";
import {
  type PersonalMcpConnection,
  personalMcpConnectionSchema,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/linked-accounts";
const LIST = "/v1/linked-accounts/mcp-servers";
const WORKSPACE_LIST = "/v1/workspace/mcp-servers";
const WIKI = "3f2b1c4d-0000-4000-8000-000000000001";
const TRACKER = "3f2b1c4d-0000-4000-8000-000000000002";
const AT = "2026-11-15T01:00:00.000Z";
const AUTHORIZE = "https://auth.example.com/authorize?state=s1";
const MARK = "werft.mcp-sign-in";
const CONSENT = [
  "내 계정은 DM과 나만 보기 세션, 그리고 내가 고를 때만 씁니다.",
  "채널에서 [허락]하면 결과를 스레드에 올리되, 민감해 보이는 결과는 먼저 내게 보여 승인을 받습니다. [검토 뒤 올리기]는 모든 결과를 승인받고 올립니다.",
  "민감한지 보는 검사는 거름망이지 보장이 아니고, 채널 사람들이 나와 같은 권한을 가졌는지는 따지지 않습니다. 민감한 일은 [검토 뒤 올리기]를 고르세요.",
  "결과를 검토해도 이미 한 일(예: 티켓 만들기)은 되돌리지 않습니다.",
  "스레드에 올라간 결과는 그 채널 사람 모두가 봅니다.",
  "관리자는 사유를 적고 세션 제목과 시킨 글을 볼 수 있습니다.",
  "내가 워크스페이스에서 나가면 관리자가 세션을 넘겨받아 볼 수 있고, 내 연결은 지워집니다.",
];

const NONE = {
  state: "none",
  reauth_reason: null,
  connected_at: null,
  granted_scope: null,
  access_expires_at: null,
} as const;

function wiki(
  connection: PersonalMcpConnection["connection"] = NONE,
): PersonalMcpConnection {
  return {
    server_id: WIKI,
    name: "wiki",
    url: "https://mcp.example.com/mcp",
    auth_kind: "oauth",
    connection,
    bearer_last4: null,
  };
}

function tracker(last4: string | null = null): PersonalMcpConnection {
  return {
    server_id: TRACKER,
    name: "tracker",
    url: "https://tracker.example.com/mcp",
    auth_kind: "bearer",
    connection:
      last4 === null ? NONE : { ...NONE, state: "active", connected_at: AT },
    bearer_last4: last4,
  };
}

const routes = (
  items: readonly PersonalMcpConnection[],
): Record<string, () => Response> => ({
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/linked-accounts": () => json(200, { items: [] }),
  [`GET ${LIST}`]: () => json(200, { items }),
});

const rowOf = async (name: string) => {
  const list = await screen.findByRole("list", { name: "MCP 서버" });
  const row = within(list)
    .getAllByRole("listitem")
    .find((item) => item.textContent?.includes(name));
  if (!row) throw new Error(`no row for ${name}`);
  return row;
};
const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");

beforeEach(() => sessionStorage.clear());

describe("연동 계정 — 내 MCP 연결", () => {
  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    for (const fixture of [wiki(), tracker(), tracker("ab12")])
      expect(personalMcpConnectionSchema.safeParse(fixture).success).toBe(true);
  });

  test("OAuth 서버는 동의 일곱 줄을 먼저 보이고, 동의하면 내 연결의 로그인을 시작한다", async () => {
    const { api, left } = renderAt(PAGE, {
      ...routes([wiki()]),
      [`POST ${LIST}/${WIKI}/oauth/start`]: () =>
        json(200, { authorization_url: AUTHORIZE, expires_at: AT }),
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("wiki")).getByRole("button", {
        name: "wiki에 내 계정 연결",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "wiki에 내 계정 연결",
    });
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((line) => line.textContent),
    ).toEqual(CONSENT);
    expect(writes(api.calls)).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 연결" }),
    );
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `${LIST}/${WIKI}/oauth/start`,
    ]);
    expect(JSON.parse(sessionStorage.getItem(MARK) ?? "null")).toEqual({
      kind: "user",
      serverId: WIKI,
    });
  });

  test("동의 창을 닫으면 아무것도 보내지 않는다", async () => {
    const { api } = renderAt(PAGE, routes([wiki()]));
    const user = await setupUser();
    await user.click(
      within(await rowOf("wiki")).getByRole("button", {
        name: "wiki에 내 계정 연결",
      }),
    );
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog") === null).toBe(true),
    );
    expect(writes(api.calls)).toEqual([]);
    expect(sessionStorage.getItem(MARK)).toBeNull();
  });

  test("정적 token 서버는 같은 동의 창에서 내 token을 받아 내 연결에 넣는다", async () => {
    const token = `tok-${crypto.randomUUID()}`;
    let items = [tracker()];
    const { api, services } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items }),
      [`PUT ${LIST}/${TRACKER}/token`]: () => {
        items = [tracker(token.slice(-4))];
        return json(200, items[0]);
      },
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("tracker")).getByRole("button", {
        name: "tracker에 내 token 넣기",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "tracker에 내 계정 연결",
    });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(
      CONSENT.length,
    );
    await user.type(
      dialog.querySelector('input[name="token"]') as HTMLInputElement,
      token,
    );
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 연결" }),
    );
    expect(
      await screen.findByText("tracker에 내 token을 넣었습니다."),
    ).toBeDefined();
    expect(
      writes(api.calls).map((call) => [call.path, call.body] as const),
    ).toEqual([[`${LIST}/${TRACKER}/token`, { token }]]);
    expect(
      await within(await rowOf("tracker")).findByText(
        // The last four of a UUID are hex, plain in a pattern.
        new RegExp(` · token 끝 네 자리 ${token.slice(-4)}$`),
      ),
    ).toBeDefined();
    await waitFor(() =>
      expect(services.queryClient.getMutationCache().getAll()).toEqual([]),
    );
  });

  test("끊기는 먼저 묻고, 철회를 받지 않았으면 그렇다고 한다", async () => {
    const { api } = renderAt(PAGE, {
      ...routes([wiki({ ...NONE, state: "active", connected_at: AT })]),
      [`POST ${LIST}/${WIKI}/disconnect`]: () =>
        json(200, { connection: wiki(), revoked: false }),
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("wiki")).getByRole("button", {
        name: "wiki에서 내 계정 끊기",
      }),
    );
    const confirm = await screen.findByRole("dialog");
    expect(writes(api.calls)).toEqual([]);
    await user.click(within(confirm).getByRole("button", { name: "끊기" }));
    expect(
      await screen.findByText(/wiki에서 내 계정을 끊었습니다\. 인가 서버가/),
    ).toBeDefined();
    expect(writes(api.calls).map((call) => call.path)).toEqual([
      `${LIST}/${WIKI}/disconnect`,
    ]);
  });

  test("연결하지 않은 서버에는 끊기가 없다", async () => {
    renderAt(PAGE, routes([wiki(), tracker()]));
    for (const name of ["wiki", "tracker"])
      expect(
        within(await rowOf(name)).queryByRole("button", { name: /끊기/ }),
      ).toBeNull();
  });

  test("API key처럼 콘솔 로그인이 아니라는 거절은 그 이유를 보인다", async () => {
    renderAt(PAGE, {
      ...routes([]),
      [`GET ${LIST}`]: () =>
        apiError(403, "FORBIDDEN", "refused", false, {
          reason_code: "web_session_required",
        }),
    });
    expect(
      await screen.findByText("콘솔에 로그인한 사람만 할 수 있습니다."),
    ).toBeDefined();
  });

  test("연결할 서버가 없으면 그렇다고 한다", async () => {
    renderAt(PAGE, routes([]));
    expect(
      await screen.findByText("내 계정을 연결할 서버가 없습니다."),
    ).toBeDefined();
  });
});

describe("OAuth 콜백 — 내 연결", () => {
  const CALLBACK = `/settings/workspace/mcp-servers/${WIKI}/callback`;

  test("내 연결로 시작한 로그인은 내 연결에서 마치고 연동 계정으로 돌아온다", async () => {
    sessionStorage.setItem(
      MARK,
      JSON.stringify({ kind: "user", serverId: WIKI }),
    );
    const { api, history } = renderAt(`${CALLBACK}?code=c1&state=s1`, {
      ...routes([wiki({ ...NONE, state: "active", connected_at: AT })]),
      [`POST ${LIST}/${WIKI}/oauth/complete`]: () =>
        json(200, wiki({ ...NONE, state: "active", connected_at: AT })),
    });
    expect(
      await screen.findByText("wiki에 내 계정을 연결했습니다."),
    ).toBeDefined();
    expect(history.location.pathname).toBe(PAGE);
    expect(
      writes(api.calls).map((call) => [call.path, call.body] as const),
    ).toEqual([
      [`${LIST}/${WIKI}/oauth/complete`, { code: "c1", state: "s1" }],
    ]);
    expect(sessionStorage.getItem(MARK)).toBeNull();
  });

  test("다른 서버의 표시가 남아 있으면 워크스페이스 연결로 마친다", async () => {
    sessionStorage.setItem(
      MARK,
      JSON.stringify({ kind: "user", serverId: TRACKER }),
    );
    const { api } = renderAt(`${CALLBACK}?code=c1&state=s1`, {
      ...routes([]),
      [`POST ${WORKSPACE_LIST}/${WIKI}/oauth/complete`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "oauth_state_invalid",
        }),
    });
    await waitFor(() =>
      expect(writes(api.calls).map((call) => call.path)).toEqual([
        `${WORKSPACE_LIST}/${WIKI}/oauth/complete`,
      ]),
    );
    expect(sessionStorage.getItem(MARK)).toBeNull();
  });

  test("내 연결의 마치기가 거절되면 이유와 연동 계정으로 가는 링크를 보인다", async () => {
    sessionStorage.setItem(
      MARK,
      JSON.stringify({ kind: "user", serverId: WIKI }),
    );
    renderAt(`${CALLBACK}?code=c1&state=s1`, {
      ...routes([]),
      [`POST ${LIST}/${WIKI}/oauth/complete`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "oauth_flow_other_user",
        }),
    });
    expect(
      await screen.findByText(/다른 사람이 시작한 로그인입니다/),
    ).toBeDefined();
    expect(screen.getByRole("link", { name: "연동 계정으로" })).toBeDefined();
  });
});
