import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type PersonalMcpConnection,
  personalMcpConnectionSchema,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  EMPTY_ACCOUNT,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { markMcpSignIn, mcpSignInOf } from "./mcp-sign-in-mark.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const LIST = "/v1/linked-accounts/mcp-servers";
const DOCS = randomUUID();
const AT = "2026-12-24T00:00:00.000Z";

const server = (
  over: Partial<Omit<PersonalMcpConnection, "connection">> = {},
  connection: Partial<PersonalMcpConnection["connection"]> = {},
): PersonalMcpConnection => ({
  server_id: DOCS,
  name: "docs",
  accepted_auth_kinds: ["oauth", "bearer"],
  connection: {
    state: "none",
    auth_kind: null,
    reauth_reason: null,
    connected_at: null,
    granted_scope: null,
    access_expires_at: null,
    ...connection,
  },
  bearer_last4: null,
  tool_count: null,
  ...over,
});
const signedIn = (over: Parameters<typeof server>[0] = {}) =>
  server(
    { tool_count: 7, ...over },
    { state: "active", auth_kind: "oauth", connected_at: AT },
  );

const routes = (items: readonly PersonalMcpConnection[]) => ({
  ...EMPTY_ACCOUNT,
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${LIST}`]: () => json(200, { items }),
});
const rowOf = async (name: string) =>
  (await screen.findByText(name)).closest("li") as HTMLElement;
const buttonsOf = (row: HTMLElement) =>
  within(row)
    .queryAllByRole("button")
    .map((button) => button.textContent);
const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");

const CONSENT = [
  "내 계정은 DM과 나만 보기 세션에서 쓰고, 채널에서는 나에게 먼저 물은 뒤에만 씁니다. 채널의 답은 내가 올리기를 눌러야 스레드에 올라갑니다.",
  "프라이머리 오너는 사유를 적고 감사 보기로 이 세션들의 대화를 읽을 수 있습니다.",
  "내 계정으로 도구가 가져온 내용은 감사 보기에서도 보이지 않습니다. 다만 에이전트가 답이나 도구 입력에 옮겨 적은 내용은 보입니다.",
  "내가 워크스페이스에서 나가면 내 연결은 지워집니다.",
];

describe("내 계정 연결의 MCP 서버", () => {
  test("each connection says how it stands and offers only what can be done with it", async () => {
    const rows: [PersonalMcpConnection, string[], string[]][] = [
      [server({ name: "both" }), ["연결 안 됨"], ["로그인", "토큰 붙여 넣기"]],
      [
        server({ name: "login-only", accepted_auth_kinds: ["oauth"] }),
        ["연결 안 됨"],
        ["로그인"],
      ],
      [
        signedIn({ name: "signed-in" }),
        ["연결됨", "로그인으로 연결", "도구 7개"],
        ["도구 다시 읽기", "연결 해제"],
      ],
      [
        server(
          { name: "pasted", bearer_last4: "abcd" },
          { state: "active", auth_kind: "bearer", connected_at: AT },
        ),
        [
          "연결됨",
          "토큰으로 연결 · 끝 네 글자 abcd",
          "도구 목록을 아직 읽지 못해",
        ],
        ["도구 다시 읽기", "연결 해제"],
      ],
      [
        server(
          { name: "expired", accepted_auth_kinds: ["oauth"] },
          {
            state: "needs_reauth",
            auth_kind: "oauth",
            reauth_reason: "invalid_grant",
          },
        ),
        ["다시 로그인 필요", "저장한 로그인을 더 쓸 수 없습니다"],
        ["다시 로그인", "연결 해제"],
      ],
      [
        signedIn({ name: "no-agent", unusable: "no_agent" }),
        ["지금 쓸 수 없음", "에이전트가 이 서버를 쓰지 않습니다"],
        ["연결 해제"],
      ],
      [
        signedIn({ name: "layer-off", unusable: "layer_off" }),
        ["지금 쓸 수 없음", "이 서버의 개인 계정을 껐습니다"],
        ["연결 해제"],
      ],
      [
        server(
          { name: "expired-and-gone", unusable: "no_agent" },
          {
            state: "needs_reauth",
            auth_kind: "oauth",
            reauth_reason: "invalid_grant",
          },
        ),
        ["지금 쓸 수 없음"],
        ["연결 해제"],
      ],
    ];
    const items = rows.map(([item]) => ({ ...item, server_id: randomUUID() }));
    for (const item of items) {
      expect(personalMcpConnectionSchema.safeParse(item).success).toBe(true);
    }
    renderAt("/account", routes(items));
    for (const [{ name }, says, offers] of rows) {
      const row = await rowOf(name);
      for (const text of says) expect(row.textContent).toContain(text);
      expect([name, buttonsOf(row)]).toEqual([name, offers]);
    }
  });

  test("without a server to connect to, it says so", async () => {
    renderAt("/account", routes([]));
    expect(
      await screen.findByText("내 계정을 연결할 수 있는 서버가 없습니다."),
    ).toBeTruthy();
  });

  test("signing in reads out what it is for, then leaves for the server's sign-in as the person", async () => {
    const authorization = "https://auth.example.com/authorize?state=s1";
    const { api, left } = renderAt("/account", {
      ...routes([server()]),
      [`POST ${LIST}/${DOCS}/oauth/start`]: () =>
        json(200, { authorization_url: authorization, expires_at: AT }),
    });
    const user = await setupUser();
    const row = await rowOf("docs");
    await user.click(
      within(row).getByRole("button", { name: "docs에 내 계정으로 로그인" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((line) => line.textContent),
    ).toEqual(CONSENT);
    expect(writes(api.calls)).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 로그인" }),
    );
    await waitFor(() => expect(left).toEqual([authorization]));
    expect(mcpSignInOf(DOCS)).toEqual({ kind: "person" });
  });

  test("a pasted token goes out once, under the same consent, and the row is read again", async () => {
    const token = randomUUID();
    let items = [server()];
    const { api, services } = renderAt("/account", {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items }),
      [`PUT ${LIST}/${DOCS}/token`]: () => {
        items = [
          server(
            { bearer_last4: token.slice(-4), tool_count: 2 },
            { state: "active", auth_kind: "bearer", connected_at: AT },
          ),
        ];
        return json(200, items[0]);
      },
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("docs")).getByRole("button", {
        name: "docs에 내 토큰 붙여 넣기",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(4);
    await user.type(within(dialog).getByLabelText("내 토큰"), token);
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 저장" }),
    );
    expect(
      await screen.findByText("docs에 내 계정을 연결했습니다."),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await rowOf("docs")).textContent).toContain(token.slice(-4));
    expect(writes(api.calls).map(({ body }) => body)).toEqual([{ token }]);
    expect(services.queryClient.getMutationCache().getAll()).toEqual([]);
  });

  test("a sign-in the key service stopped says so in the dialog", async () => {
    renderAt("/account", {
      ...routes([server()]),
      [`POST ${LIST}/${DOCS}/oauth/start`]: () => keyServiceError(),
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("docs")).getByRole("button", {
        name: "docs에 내 계정으로 로그인",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 로그인" }),
    );
    expect(await within(dialog).findByText(KEY_SERVICE_SAID)).toBeTruthy();
  });

  test("a refusal keeps the dialog and says why in the person's words", async () => {
    renderAt("/account", {
      ...routes([server()]),
      [`POST ${LIST}/${DOCS}/oauth/start`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "no_agent",
        }),
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("docs")).getByRole("button", {
        name: "docs에 내 계정으로 로그인",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 로그인" }),
    );
    expect(
      await within(dialog).findByText(
        /이 서버를 쓰는 에이전트가 없어 연결할 수/,
      ),
    ).toBeTruthy();
  });

  test("disconnecting asks first, and says when the service kept the permission", async () => {
    let items = [signedIn()];
    const { api } = renderAt("/account", {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items }),
      [`POST ${LIST}/${DOCS}/disconnect`]: () => {
        items = [server()];
        return json(200, { connection: items[0], revoked: false });
      },
    });
    const user = await setupUser();
    await user.click(
      within(await rowOf("docs")).getByRole("button", {
        name: "docs에서 내 계정 연결 해제",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(writes(api.calls)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    expect(
      await screen.findByText(/연결된 앱 설정에서 권한을 직접 지우세요/),
    ).toBeTruthy();
    expect((await rowOf("docs")).textContent).toContain("연결 안 됨");
  });

  test("the person's sign-in finishes on their own connection and comes back here", async () => {
    markMcpSignIn(DOCS, { kind: "person" });
    const { api, history } = renderAt(
      `/settings/workspace/mcp-servers/${DOCS}/callback?code=c1&state=s1`,
      {
        ...routes([signedIn()]),
        [`POST ${LIST}/${DOCS}/oauth/complete`]: () => json(200, signedIn()),
      },
    );
    expect(
      await screen.findByText("docs에 내 계정을 연결했습니다."),
    ).toBeTruthy();
    expect(history.location.pathname).toBe("/account");
    expect(writes(api.calls).map(({ path }) => path)).toEqual([
      `${LIST}/${DOCS}/oauth/complete`,
    ]);
    expect(mcpSignInOf(DOCS)).toBe(null);
  });
});
