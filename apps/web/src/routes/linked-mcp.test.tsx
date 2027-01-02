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

type User = Awaited<ReturnType<typeof setupUser>>;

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
const signedIn = (
  over: Parameters<typeof server>[0] = {},
  connection: Parameters<typeof server>[1] = {},
) =>
  server(
    { tool_count: 7, ...over },
    { state: "active", auth_kind: "oauth", connected_at: AT, ...connection },
  );

const routes = (items: readonly PersonalMcpConnection[]) => ({
  ...EMPTY_ACCOUNT,
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${LIST}`]: () => json(200, { items }),
});
const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");

const rowOf = async (name: string) =>
  (await screen.findByRole("button", { name })).closest("li") as HTMLElement;
/** Opens a connected server's row. */
async function openRow(user: User, name: string) {
  await user.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog", { name });
}
/** Opens the list of what is left to connect. */
async function pick(user: User) {
  await user.click(
    await screen.findByRole("button", { name: /^계정 연결 \(\d+\)$/ }),
  );
  return screen.findByRole("dialog", { name: "계정 연결" });
}
/** Picks a server there, which opens what the person agrees to. */
async function agreement(user: User, name = "docs") {
  const left = await pick(user);
  await user.click(within(left).getByRole("button", { name }));
  return screen.findByRole("dialog", { name: `${name}에 내 계정 연결` });
}

const CONSENT = [
  "내 계정은 DM과 나만 보기 세션에서 씁니다. 채널과 다른 사람도 보는 세션에서는 나에게 먼저 물은 뒤에만 쓰고, 답은 내가 올리기를 눌러야 그곳에 올라갑니다.",
  "프라이머리 오너는 사유를 적고 감사 보기로 이 세션들의 대화를 읽을 수 있습니다.",
  "내 계정으로 도구가 가져온 내용은 감사 보기에서도 보이지 않습니다. 다만 에이전트가 답이나 도구 입력에 옮겨 적은 내용은 보입니다.",
  "내가 워크스페이스에서 나가면 내 연결은 지워집니다.",
];

describe("연동 계정의 MCP 서버", () => {
  test.each([
    [server(), "docs에 내 계정 연결"],
    [
      signedIn({}, { state: "needs_reauth", reauth_reason: "expired" }),
      "docs에 내 계정 연결",
    ],
    [signedIn(), "docs"],
    // An owner has to set it up first, which its row there says.
    [
      server({ accepted_auth_kinds: ["oauth"], sign_in_ready: false }),
      "계정 연결",
    ],
  ])(
    "a link to one server opens the page at connecting it: %#",
    async (one, name) => {
      const { api } = renderAt(
        "/account?server=docs#linked-accounts",
        routes([server({ server_id: randomUUID(), name: "wiki" }), one]),
      );
      const user = await setupUser();
      const dialog = await screen.findByRole("dialog", { name });
      expect(writes(api.calls)).toEqual([]);
      await user.click(
        within(dialog).getAllByRole("button", {
          name: /^(닫기|취소)$/,
        })[0] as HTMLElement,
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  test("a link to a server that is not there opens the list alone", async () => {
    renderAt("/account?server=gone#linked-accounts", routes([signedIn()]));
    await rowOf("docs");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a token with a space in it is refused at its field, in words that say why, and is not sent", async () => {
    const { api } = renderAt(
      "/account?server=docs#linked-accounts",
      routes([server({ accepted_auth_kinds: ["bearer"] })]),
    );
    const user = await setupUser();
    const dialog = await screen.findByRole("dialog");
    const field = within(dialog).getByLabelText<HTMLInputElement>("내 토큰");
    await user.type(field, ` ${"x".repeat(12)}`);
    expect(field.validationMessage).toContain("공백");
    await user.click(within(dialog).getByRole("button", { name: /동의하고/ }));
    expect(writes(api.calls)).toEqual([]);
    await user.clear(field);
    await user.type(field, "x".repeat(12));
    expect(field.validationMessage).toBe("");
  });

  test("each connection's window says how it stands and offers only what can be done with it", async () => {
    const rows: [
      item: PersonalMcpConnection,
      /** On its row beside the name; null when it works. */
      state: string | null,
      says: string[],
      offers: string[],
    ][] = [
      [
        signedIn({ name: "signed-in" }),
        null,
        ["로그인으로 연결", "7"],
        ["닫기", "도구 다시 읽기", "연결 해제"],
      ],
      [
        server(
          { name: "pasted", bearer_last4: "abcd" },
          { state: "active", auth_kind: "bearer", connected_at: AT },
        ),
        "도구를 읽지 못함",
        ["토큰으로 연결", "abcd", "도구 목록을 아직 읽지 못해"],
        ["닫기", "도구 다시 읽기", "연결 해제"],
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
        "다시 로그인 필요",
        ["저장한 로그인을 더 쓸 수 없습니다"],
        ["닫기", "다시 로그인", "연결 해제"],
      ],
      [
        signedIn({ name: "no-agent", unusable: "no_agent" }),
        "지금 쓸 수 없음",
        ["에이전트가 이 서버를 쓰지 않습니다"],
        ["닫기", "연결 해제"],
      ],
      [
        signedIn({ name: "layer-off", unusable: "layer_off" }),
        "지금 쓸 수 없음",
        ["이 서버의 개인 계정을 껐습니다"],
        ["닫기", "연결 해제"],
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
        "지금 쓸 수 없음",
        ["에이전트가 이 서버를 쓰지 않습니다"],
        ["닫기", "연결 해제"],
      ],
    ];
    const items = rows.map(([item]) => ({ ...item, server_id: randomUUID() }));
    for (const item of items) {
      expect(personalMcpConnectionSchema.safeParse(item).success).toBe(true);
    }
    renderAt("/account#linked-accounts", routes(items));
    const user = await setupUser();
    for (const [{ name }, state, says, offers] of rows) {
      const status = (await rowOf(name)).querySelector(
        '[data-slot="status-text"]',
      );
      expect([name, status?.textContent ?? null]).toEqual([name, state]);
      const dialog = await openRow(user, name);
      for (const text of says) expect(dialog.textContent).toContain(text);
      expect([
        name,
        within(dialog)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ]).toEqual([name, offers]);
      await user.click(within(dialog).getByRole("button", { name: "닫기" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  test("a server an owner has not made ready is listed with the reason, and cannot be picked", async () => {
    const { api } = renderAt(
      "/account#linked-accounts",
      routes([
        server({
          name: "google-drive",
          accepted_auth_kinds: ["oauth"],
          icon: { kind: "brand", brand: "google_drive" },
          sign_in_ready: false,
        }),
        server({
          server_id: randomUUID(),
          name: "calendar",
          accepted_auth_kinds: ["oauth"],
          sign_in_ready: false,
        }),
      ]),
    );
    const user = await setupUser();
    const dialog = await pick(user);
    for (const name of ["Google Drive", "calendar"]) {
      const button = within(dialog).getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.closest("li")?.textContent).toContain(
        "오너가 먼저 준비해야 합니다",
      );
      await user.click(button);
      expect(screen.getByRole("dialog") === dialog).toBe(true);
    }
    expect(writes(api.calls)).toEqual([]);
  });

  test("a person's own Google Drive is signed in to, with no place for a service account", async () => {
    renderAt(
      "/account#linked-accounts",
      routes([
        server({
          name: "google-drive",
          accepted_auth_kinds: ["oauth"],
          icon: { kind: "brand", brand: "google_drive" },
          sign_in_ready: true,
        }),
      ]),
    );
    const dialog = await agreement(await setupUser(), "Google Drive");
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["취소", "동의하고 로그인"]);
    expect(dialog.querySelectorAll("input")).toHaveLength(0);
  });

  test("a sign-in an owner has not made ready leaves a token to paste", async () => {
    renderAt(
      "/account#linked-accounts",
      routes([server({ sign_in_ready: false })]),
    );
    const dialog = await agreement(await setupUser());
    expect(within(dialog).getByLabelText("내 토큰")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "로그인" })).toBeNull();
  });

  test("signing in reads out what it is for, then leaves for the server's sign-in as the person", async () => {
    const authorization = "https://auth.example.com/authorize?state=s1";
    const { api, left } = renderAt("/account#linked-accounts", {
      ...routes([server()]),
      [`POST ${LIST}/${DOCS}/oauth/start`]: () =>
        json(200, { authorization_url: authorization, expires_at: AT }),
    });
    const user = await setupUser();
    const dialog = await agreement(user);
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

  test("a pasted token goes out once, under the same consent, and the list is read again", async () => {
    const token = randomUUID();
    let items = [server()];
    const { api, services } = renderAt("/account#linked-accounts", {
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
    const dialog = await agreement(user);
    await user.click(
      within(dialog).getByRole("button", { name: "토큰 붙여 넣기" }),
    );
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(4);
    await user.type(within(dialog).getByLabelText("내 토큰"), token);
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 저장" }),
    );
    expect(
      await screen.findByText("docs에 내 계정을 연결했습니다."),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await rowOf("docs")).toBeTruthy();
    expect(writes(api.calls).map(({ body }) => body)).toEqual([{ token }]);
    expect(services.queryClient.getMutationCache().getAll()).toEqual([]);
    // The button it started from is still there for the keyboard.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toStartWith("계정 연결"),
    );
  });

  test("a sign-in the key service stopped says so in the dialog", async () => {
    renderAt("/account#linked-accounts", {
      ...routes([server()]),
      [`POST ${LIST}/${DOCS}/oauth/start`]: () => keyServiceError(),
    });
    const user = await setupUser();
    const dialog = await agreement(user);
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 로그인" }),
    );
    expect(await screen.findByText(KEY_SERVICE_SAID)).toBeTruthy();
  });

  test("a refusal keeps the dialog and says why in the person's words", async () => {
    renderAt("/account#linked-accounts", {
      ...routes([server()]),
      [`POST ${LIST}/${DOCS}/oauth/start`]: () =>
        apiError(400, "BAD_REQUEST", "refused", false, {
          reason_code: "no_agent",
        }),
    });
    const user = await setupUser();
    const dialog = await agreement(user);
    await user.click(
      within(dialog).getByRole("button", { name: "동의하고 로그인" }),
    );
    expect(
      await screen.findByText(/이 서버를 쓰는 에이전트가 없어 연결할 수/),
    ).toBeTruthy();
  });

  test("disconnecting asks first, and says when the service kept the permission", async () => {
    let items = [
      signedIn(
        {},
        { account: { email: "sy@example.com", service_account: false } },
      ),
    ];
    const { api } = renderAt("/account#linked-accounts", {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items }),
      [`POST ${LIST}/${DOCS}/disconnect`]: () => {
        items = [server()];
        return json(200, { connection: items[0], revoked: false });
      },
    });
    const user = await setupUser();
    expect((await rowOf("docs")).textContent).toContain("sy@example.com");
    const details = await openRow(user, "docs");
    await user.click(
      within(details).getByRole("button", { name: "연결 해제" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "docs에서 내 계정 연결을 해제할까요?",
    });
    expect(writes(api.calls)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    expect(
      await screen.findByText(/연결된 앱 설정에서 권한을 직접 지우세요/),
    ).toBeTruthy();
    expect(await screen.findByText("연결한 계정이 없습니다")).toBeTruthy();
  });

  test("a changed tool shows on the row before it is read, then by name in the window, where the person turns on what the workspace lets through", async () => {
    let items = [
      signedIn({
        tools_unread: { added: 2, now_writes: 0, now_reads: 0, removed: 1 },
      }),
    ];
    const read = signedIn({
      tool_count: 8,
      tools_off: [
        { name: "create_issue", reason: "new", can_turn_on: false },
        { name: "search_issues", reason: "new", can_turn_on: true },
      ],
    });
    const { api } = renderAt("/account#linked-accounts", {
      ...routes([]),
      [`GET ${LIST}`]: () => json(200, { items }),
      [`POST ${LIST}/${DOCS}/tools/refresh`]: () => {
        items = [read];
        return json(200, {
          ...read,
          tool_changes: {
            added: ["create_issue", "search_issues"],
            now_writes: [],
            now_reads: [],
            removed: ["old_search"],
          },
        });
      },
      [`POST ${LIST}/${DOCS}/tools/turn-on`]: () => {
        items = [
          signedIn({ tool_count: 8, tools_off: read.tools_off?.slice(0, 1) }),
        ];
        return json(200, items[0]);
      },
    });
    const user = await setupUser();
    // A phone's row has room for the sum alone.
    const [onPhone, wider] = [
      ...(await rowOf("docs")).querySelectorAll('[data-slot="badge"]'),
    ];
    expect(onPhone?.textContent).toBe("도구 3개 바뀜");
    expect(onPhone?.className).toContain("md:hidden");
    expect(wider?.className).toContain("max-md:hidden");
    expect(wider?.textContent).toContain("새 도구 2개 · 없어진 도구 1개");
    const details = await openRow(user, "docs");
    expect(details.textContent).toContain("이 서버의 도구가 바뀌었습니다");
    const [again] = within(details).getAllByRole("button", {
      name: "도구 다시 읽기",
    });
    await user.click(again as HTMLElement);
    await within(details).findByText("도구 3개가 바뀌었습니다");
    expect(
      within(details)
        .getAllByRole("listitem")
        .map((line) => line.textContent),
    ).toEqual([
      "새 도구 1개: search_issues. 꺼져 있습니다.켜기",
      "새 도구 1개: create_issue. 꺼져 있습니다.",
      "없어진 도구 1개: old_search",
    ]);
    expect(details.textContent).toContain(
      "켜기가 없는 도구는 워크스페이스 오너가 허용해야 쓸 수 있습니다.",
    );
    expect(details.textContent).not.toContain("이 서버의 도구가 바뀌었습니다");
    await user.click(
      within(details).getByRole("button", { name: "search_issues 켜기" }),
    );
    const said = await within(details).findByText(/^도구를 켰습니다/);
    expect(said.textContent).toBe("도구를 켰습니다: search_issues");
    expect(document.activeElement).toBe(said);
    expect(details.textContent).toContain("새 도구 1개: create_issue. 꺼져");
    expect(writes(api.calls).map(({ path, body }) => [path, body])).toEqual([
      [`${LIST}/${DOCS}/tools/refresh`, null],
      [`${LIST}/${DOCS}/tools/turn-on`, { tools: ["search_issues"] }],
    ]);
  });

  test("reading the tools again says so and refuses in the window", async () => {
    let refuse = true;
    renderAt("/account#linked-accounts", {
      ...routes([signedIn()]),
      [`POST ${LIST}/${DOCS}/tools/refresh`]: () =>
        refuse
          ? apiError(400, "BAD_REQUEST", "refused", false, {
              reason_code: "layer_off",
            })
          : json(200, signedIn()),
    });
    const user = await setupUser();
    const details = await openRow(user, "docs");
    const again = within(details).getByRole("button", {
      name: "도구 다시 읽기",
    });
    await user.click(again);
    expect(
      await screen.findByText("이 서버는 개인 계정을 받지 않습니다."),
    ).toBeTruthy();
    refuse = false;
    await user.click(again);
    expect(
      await screen.findByText("docs의 도구를 다시 읽었습니다."),
    ).toBeTruthy();
    expect(
      within(details).queryByText("이 서버는 개인 계정을 받지 않습니다."),
    ).toBeNull();
  });

  test.each([
    [3, "전에 읽은 목록을 그대로 둡니다"],
    [null, "이 계정의 도구는 쓸 수 없습니다"],
  ])(
    "reading again that stops short says whether a list stays: %p tools",
    async (tool_count, says) => {
      renderAt("/account#linked-accounts", {
        ...routes([signedIn({ tool_count })]),
        [`POST ${LIST}/${DOCS}/tools/refresh`]: () =>
          json(200, {
            ...signedIn({ tool_count }),
            tool_changes: {
              added: [],
              now_writes: [],
              now_reads: [],
              removed: [],
              unfinished: true,
            },
          }),
      });
      const user = await setupUser();
      const details = await openRow(user, "docs");
      await user.click(
        within(details).getByRole("button", { name: "도구 다시 읽기" }),
      );
      expect(
        (await screen.findByText(/도구 목록을 끝까지 읽지 못/)).textContent,
      ).toContain(says);
    },
  );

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
