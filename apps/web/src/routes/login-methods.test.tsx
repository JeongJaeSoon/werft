import { beforeEach, describe, expect, test } from "bun:test";
import type { ListMyLoginMethodsResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { loginMethodsKo as text } from "../i18n/login-methods.ts";
import { workspaceGeneralKo } from "../i18n/workspace-general.ts";
import { apiError, EMPTY_ACCOUNT, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, within, waitFor } = await appHarness();

type Body = ListMyLoginMethodsResponse;
type Method = Body["methods"][number];

const PAGE = "/account#login-methods";
const LIST = "GET /v1/auth/me/login-methods";
const CALLBACK = "POST /v1/auth/oidc/callback";
const GOOGLE = { id: crypto.randomUUID(), display_name: "Google" };
const KEYCLOAK = { id: crypto.randomUUID(), display_name: "Keycloak" };
const REAUTH = "POST /v1/auth/me/reauth/start";
const START = `POST /v1/auth/me/login-methods/${GOOGLE.id}/link/start`;

const method = (over: Partial<Method>): Method => ({
  id: crypto.randomUUID(),
  kind: "oidc",
  provider: { ...KEYCLOAK, enabled: true },
  issuer: "https://keycloak.test",
  email_at_link: "me@hanbit.example",
  created_at: "2026-10-01T03:00:00.000Z",
  last_login_at: null,
  usable: true,
  ...over,
});
const password = (usable = true) =>
  method({
    kind: "password",
    provider: null,
    issuer: null,
    email_at_link: null,
    usable,
  });
const listing = (over: Partial<Body> = {}): Body => ({
  methods: [password(), method({})],
  linkable: [GOOGLE],
  can_change: true,
  ...over,
});
const routes = (body: Body = listing()) => ({
  ...EMPTY_ACCOUNT,
  "GET /v1/auth/me": () => json(200, me()),
  [LIST]: () => json(200, body),
});
const removal = (id: string) => `DELETE /v1/auth/me/login-methods/${id}`;

const rows = () => [
  ...document.querySelectorAll<HTMLElement>("[data-slot=login-method]"),
];
const row = (name: string) => {
  const found = rows().find((item) => item.textContent?.includes(name));
  if (!found) throw new Error(`no row ${name}`);
  return found;
};
const button = (name: string) =>
  screen.getByRole("button", { name }) as HTMLButtonElement;
const unlinkOf = (name: string) => `${name} 로그인 연결 해제`;
/** Why a withheld button says it cannot be pressed. */
const why = (element: HTMLElement) =>
  document.getElementById(element.getAttribute("aria-describedby") ?? "")
    ?.textContent;
const listed = () => waitFor(() => expect(rows().length).toBeGreaterThan(0));
const SECRET = workspaceGeneralKo["workspace.transfer.password"];
/** Presses Connect; the dialog that asks the person to confirm it is them. */
const connecting = async (
  user: Awaited<ReturnType<typeof setupUser>>,
  name: string,
) => {
  await user.click(button(`${name} 로그인 연결`));
  return screen.findByRole("dialog", { name: `${name} 로그인 연결` });
};

beforeEach(() => sessionStorage.clear());

describe("sign-in methods", () => {
  test("lists the methods and offers the providers that are on", async () => {
    renderAt(PAGE, routes());
    await listed();
    expect(rows()).toHaveLength(3);
    expect(row(text["loginMethods.password"]).textContent).toContain("사용 중");
    expect(row("Keycloak").textContent).toContain("연결됨");
    expect(row("Keycloak").textContent).toContain("me@hanbit.example");
    expect(row("Google").textContent).toContain("연결 안 됨");
    expect(button("Google 로그인 연결").disabled).toBe(false);
    expect(screen.queryByText(text["loginMethods.none.title"])).toBeNull();
  });

  test("says which method cannot be used now", async () => {
    renderAt(PAGE, {
      ...routes(
        listing({
          methods: [
            password(false),
            method({
              provider: null,
              email_at_link: null,
              usable: false,
            }),
          ],
        }),
      ),
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
    });
    await listed();
    const closed = row(text["loginMethods.passwordClosed"]);
    expect(closed.textContent).toContain("지금은 쓸 수 없음");
    const gone = row("삭제된 공급자");
    expect(gone.textContent).toContain("지금은 쓸 수 없음");
    // With no address vouched for, the issuer says whose account it is.
    expect(gone.textContent).toContain("https://keycloak.test");
  });

  describe("while password login is closed", () => {
    const CONFIRMS = "본인 확인에 씁니다. 이 설치에서는";
    const BOTH = "본인 확인과 비상 로그인에 씁니다.";
    const UNUSABLE = "지금은 쓸 수 없음";
    const LOST = "이 비밀번호로 본인 확인을 할 수 없습니다";
    const show = async (
      usable: boolean,
      who: { role?: "owner" | "member"; primary?: boolean } = {},
      login: "on" | "emergency_only" = "emergency_only",
    ) => {
      const { user, ...rest } = me(undefined, who.role ?? "owner");
      if (!user) throw new Error("no user");
      const { api } = renderAt(PAGE, {
        ...routes(
          listing({
            methods: [
              password(usable),
              method({}),
              method({ provider: { ...GOOGLE, enabled: true } }),
            ],
            linkable: [],
          }),
        ),
        "GET /v1/auth/me": () =>
          json(200, {
            ...rest,
            user: { ...user, primary_owner: who.primary ?? false },
          }),
        "GET /v1/auth/login-methods": () =>
          json(200, { password: login, providers: [] }),
      });
      await listed();
      await waitFor(() =>
        expect(
          api.calls.some((call) => call.path === "/v1/auth/login-methods"),
        ).toBe(true),
      );
      return row(text["loginMethods.password"]);
    };
    const unlinking = async (name: string = text["loginMethods.password"]) => {
      const user = await setupUser();
      await user.click(button(unlinkOf(name)));
      return (await screen.findByRole("dialog")).textContent;
    };

    test("an owner's password is said to confirm them, not to be of no use", async () => {
      const own = await show(false);
      expect(own.textContent).toContain(CONFIRMS);
      expect(own.textContent).not.toContain(UNUSABLE);
      expect(await unlinking()).toContain(LOST);
    });

    test("the primary owner's is said to serve the emergency login too", async () => {
      const own = await show(true, { primary: true });
      await within(own).findByText(BOTH);
      expect(await unlinking()).toContain(LOST);
    });

    test("disconnecting a company login says nothing of the password", async () => {
      await show(false);
      expect(await unlinking("Keycloak")).not.toContain(LOST);
    });

    test("a primary owner's that signs nobody in is not said to", async () => {
      const own = await show(false, { primary: true });
      expect(own.textContent).toContain(UNUSABLE);
      expect(own.textContent).not.toContain(BOTH);
    });

    test("a member's confirms nothing and says it cannot be used", async () => {
      const own = await show(false, { role: "member" });
      expect(own.textContent).toContain(UNUSABLE);
      expect(own.textContent).not.toContain(CONFIRMS);
      expect(await unlinking()).not.toContain(LOST);
    });

    test("open, the row and the confirmation say none of it", async () => {
      const own = await show(true, { primary: true }, "on");
      expect(own.textContent).not.toContain(BOTH);
      expect(await unlinking()).not.toContain(LOST);
    });
  });

  test("a list that cannot be read says so and can be asked for again", async () => {
    let down = true;
    renderAt(PAGE, {
      ...routes(),
      [LIST]: () =>
        down ? apiError(503, "UNAVAILABLE", "down") : json(200, listing()),
    });
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    // The page's own failure, not the app's screen for a page that threw.
    expect(
      screen.getByRole("heading", { name: text["loginMethods.title"] }),
    ).toBeDefined();
    expect(rows()).toHaveLength(0);
    down = false;
    const user = await setupUser();
    await user.click(retry);
    await listed();
    expect(rows().length).toBeGreaterThan(0);
  });

  test("a refused list says who may see it instead of asking to retry", async () => {
    renderAt(PAGE, {
      ...routes(),
      [LIST]: () => apiError(403, "FORBIDDEN", "no"),
    });
    expect(
      await screen.findByText("이 화면을 볼 권한이 없습니다"),
    ).toBeDefined();
    // A boolean, so that a failure does not print the whole document.
    expect(screen.queryByRole("button", { name: "다시 시도" }) === null).toBe(
      true,
    );
  });

  test("says why nothing can be connected", async () => {
    renderAt(PAGE, routes(listing({ methods: [password()], linkable: [] })));
    expect(
      await screen.findByText(text["loginMethods.none.title"]),
    ).toBeDefined();
  });

  test("connecting leaves for the address link/start answers", async () => {
    const address = "https://accounts.google.test/authorize?state=s-link";
    const { api, left } = renderAt(PAGE, {
      ...routes(),
      [START]: () => json(200, { authorization_url: address }),
    });
    await listed();
    const user = await setupUser();
    const dialog = await connecting(user, "Google");
    const typed = crypto.randomUUID();
    await user.type(within(dialog).getByLabelText(SECRET), typed);
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
    await user.click(
      within(dialog).getByRole("button", {
        name: text["loginMethods.confirm.passwordAction"],
      }),
    );
    await waitFor(() => expect(left).toEqual([address]));
    expect(sessionStorage.getItem("ap.loginMethodLink")).toBe("s-link");
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([{ current_password: typed }]);
  });

  test("while a connection is leaving, nothing else can be started", async () => {
    const okta = { id: crypto.randomUUID(), display_name: "Okta" };
    renderAt(PAGE, {
      ...routes(listing({ linkable: [GOOGLE, okta] })),
      [START]: () =>
        json(200, { authorization_url: "https://accounts.google.test/a" }),
    });
    await listed();
    const user = await setupUser();
    const dialog = await connecting(user, "Google");
    await user.type(within(dialog).getByLabelText(SECRET), "anything");
    await user.click(
      within(dialog).getByRole("button", {
        name: text["loginMethods.confirm.passwordAction"],
      }),
    );
    const leaving = await within(dialog).findByRole("button", {
      name: text["loginMethods.starting"],
    });
    expect(leaving.getAttribute("aria-disabled")).toBe("true");
    const other = screen.getByRole("button", {
      name: "Okta 로그인 연결",
      hidden: true,
    });
    expect(other.getAttribute("aria-disabled")).toBe("true");
  });

  test("an account without a password signs in again instead", async () => {
    const address = "https://keycloak.test/authorize?state=s-again";
    const { api, left } = renderAt(PAGE, {
      ...routes(listing({ methods: [method({})] })),
      [REAUTH]: () => json(200, { authorization_url: address }),
    });
    await listed();
    const user = await setupUser();
    const dialog = await connecting(user, "Google");
    expect(within(dialog).queryByLabelText(SECRET)).toBeNull();
    await user.click(
      within(dialog).getByRole("button", {
        name: text["loginMethods.confirm.signInAction"],
      }),
    );
    await waitFor(() => expect(left).toEqual([address]));
    expect(sessionStorage.getItem("ap.loginMethodLink")).toBe("s-again");
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([
      { action: { kind: "link_login_method", provider_id: GOOGLE.id } },
    ]);
  });

  test("an account without a password makes one by signing in again", async () => {
    const address = "https://keycloak.test/authorize?state=s-new";
    const { api, left } = renderAt(PAGE, {
      ...routes(listing({ methods: [method({})] })),
      [REAUTH]: () => json(200, { authorization_url: address }),
    });
    await listed();
    const user = await setupUser();
    await user.click(button("비밀번호 만들기"));
    const dialog = await screen.findByRole("dialog", {
      name: "비밀번호 만들기",
    });
    const chosen = crypto.randomUUID();
    await user.type(within(dialog).getByLabelText("새 비밀번호"), chosen);
    await user.click(
      within(dialog).getByRole("button", { name: "다시 로그인하고 만들기" }),
    );
    await waitFor(() => expect(left).toEqual([address]));
    expect(sessionStorage.getItem("ap.passwordCreate")).toBe("account s-new");
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([{ action: { kind: "create_password" }, new_password: chosen }]);
  });

  test("an owner signed in with Google asks for a link instead of making one", async () => {
    renderAt(
      PAGE,
      routes(
        listing({
          methods: [
            method({
              provider: { ...GOOGLE, enabled: true },
              issuer: "https://accounts.google.com",
              current: true,
            }),
          ],
          linkable: [],
        }),
      ),
    );
    await listed();
    const own = within(row("비밀번호"));
    own.getByText(text["loginMethods.passwordFirstHint"], { exact: false });
    expect(
      own
        .getByRole("link", { name: /^링크를 만드는 방법/ })
        .getAttribute("href"),
    ).toContain("/ko/run-server/self-hosting/recover/#2-");
    expect(own.queryByRole("button") === null).toBe(true);
  });

  test("a member without a password is not offered to make one", async () => {
    renderAt(PAGE, {
      ...routes(listing({ methods: [method({})] })),
      "GET /v1/auth/me": () => json(200, me(undefined, "member")),
    });
    await listed();
    expect(
      screen.queryByRole("button", { name: "비밀번호 만들기" }),
    ).toBeNull();
  });

  test("an account that has a password is not offered another", async () => {
    renderAt(PAGE, routes());
    await listed();
    expect(
      screen.queryByRole("button", { name: "비밀번호 만들기" }),
    ).toBeNull();
  });

  test("a wrong password says so, empties the field and leaves nowhere", async () => {
    const { left } = renderAt(PAGE, {
      ...routes(),
      [START]: () => apiError(403, "FORBIDDEN", "Current password is wrong"),
    });
    await listed();
    const user = await setupUser();
    const dialog = await connecting(user, "Google");
    const field = within(dialog).getByLabelText(SECRET) as HTMLInputElement;
    await user.type(field, "not-this-one");
    await user.click(
      within(dialog).getByRole("button", {
        name: text["loginMethods.confirm.passwordAction"],
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      text["loginMethods.confirm.wrong"],
    );
    expect(field.value).toBe("");
    expect(left).toEqual([]);
  });

  test("a way in that is unconfirmed is marked, and says how to confirm it", async () => {
    renderAt(
      PAGE,
      routes(
        listing({
          methods: [
            method({ confirmed: true }),
            method({
              confirmed: false,
              provider: { ...GOOGLE, enabled: true },
            }),
          ],
          linkable: [],
        }),
      ),
    );
    await listed();
    for (const said of [
      text["loginMethods.state.unconfirmed"],
      text["loginMethods.unconfirmed"],
    ]) {
      expect(row("Google").textContent).toContain(said);
      expect(row("Keycloak").textContent).not.toContain(said);
    }
  });

  test("a session of an unconfirmed way removes that way alone", async () => {
    const google = { ...GOOGLE, enabled: true };
    const signedInWith = async (confirmed: boolean) => {
      renderAt(
        PAGE,
        routes(
          listing({
            methods: [
              { ...password(), confirmed: true, current: false },
              method({ confirmed: true, current: false }),
              method({ confirmed, current: true, provider: google }),
            ],
            linkable: [],
          }),
        ),
      );
      await listed();
    };
    const others = [text["loginMethods.password"], "Keycloak"];
    await signedInWith(false);
    for (const name of others) {
      const withheld = button(unlinkOf(name));
      expect(withheld.disabled).toBe(true);
      expect(why(withheld)).toBe(text["loginMethods.reason.unconfirmed"]);
    }
    expect(button(unlinkOf("Google")).disabled).toBe(false);
    const said = () =>
      screen.queryAllByText(text["loginMethods.reason.unconfirmed"], {
        selector: "p",
      });
    expect(said()).toHaveLength(1);
    // Said once: the row is marked and does not repeat it.
    expect(row("Google").textContent).toContain(
      text["loginMethods.state.unconfirmed"],
    );
    expect(screen.queryByText(text["loginMethods.unconfirmed"])).toBeNull();
    cleanup();
    await signedInWith(true);
    for (const name of [...others, "Google"]) {
      expect(button(unlinkOf(name)).disabled).toBe(false);
    }
    expect(said()).toHaveLength(0);
  });

  test("a start the server refuses says why and stays", async () => {
    const { left } = renderAt(PAGE, {
      ...routes(),
      [START]: () => apiError(404, "NOT_FOUND", "Login provider not found"),
    });
    await listed();
    const user = await setupUser();
    const dialog = await connecting(user, "Google");
    await user.type(within(dialog).getByLabelText(SECRET), "anything");
    await user.click(
      within(dialog).getByRole("button", {
        name: text["loginMethods.confirm.passwordAction"],
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      text["loginMethods.error.providerOff"],
    );
    expect(left).toEqual([]);
  });

  test("removes only after the confirmation, then says what ended", async () => {
    const keycloak = method({});
    let body = listing({ methods: [password(), keycloak] });
    const { api } = renderAt(PAGE, {
      ...routes(),
      [LIST]: () => json(200, body),
      [removal(keycloak.id)]: () => {
        body = listing({ methods: [password()] });
        return json(200, {
          sessions_revoked: 2,
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const removals = () =>
      api.calls.filter((call) => call.method === "DELETE").length;
    await listed();
    const user = await setupUser();
    await user.click(button(unlinkOf("Keycloak")));
    let dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Keycloak · me@hanbit.example");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(removals()).toBe(0);

    await user.click(button(unlinkOf("Keycloak")));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    expect(
      await screen.findByText(/Keycloak 로그인을 해제했습니다. 세션 2개/),
    ).toBeDefined();
    expect(removals()).toBe(1);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("removing the password says who can make a new one", async () => {
    renderAt(PAGE, routes());
    await listed();
    const user = await setupUser();
    await user.click(button(unlinkOf(text["loginMethods.password"])));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      text["loginMethods.unlinkConsequence.password"],
    );
    expect(dialog.textContent).toContain(
      "새 비밀번호는 워크스페이스 오너만 만들 수 있습니다",
    );
  });

  test.each([
    [0, text["loginMethods.unlinkTitle.password"]],
    [1, text["loginMethods.unlinkTitle"]],
  ])(
    "the confirmation is titled by what it removes, and has the rest checked first (%#)",
    async (at, title) => {
      renderAt(PAGE, routes());
      await listed();
      screen.getAllByRole("button", { name: /로그인 연결 해제$/ })[at]?.click();
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(title)).toBeTruthy();
      expect(dialog.textContent).toContain(
        text["loginMethods.unlinkRemaining"],
      );
    },
  );

  test("an account with a company login is not told there are none", async () => {
    renderAt(PAGE, routes(listing({ linkable: [] })));
    await listed();
    expect(screen.queryByText(text["loginMethods.none.title"])).toBeNull();
  });

  test("the last usable method cannot be removed", async () => {
    renderAt(PAGE, routes(listing({ methods: [password(false), method({})] })));
    await listed();
    const last = button(unlinkOf("Keycloak"));
    expect(last.disabled).toBe(true);
    expect(why(last)).toBe(text["loginMethods.reason.last"]);
    expect(button(unlinkOf(text["loginMethods.password"])).disabled).toBe(
      false,
    );
  });

  test("a stale session changes nothing", async () => {
    renderAt(PAGE, routes(listing({ can_change: false })));
    await listed();
    expect(screen.getByText(text["loginMethods.stale"])).toBeDefined();
    for (const withheld of [
      button("Google 로그인 연결"),
      button(unlinkOf("Keycloak")),
      button(unlinkOf(text["loginMethods.password"])),
    ]) {
      expect(withheld.disabled).toBe(true);
      expect(why(withheld)).toBe(text["loginMethods.reason.stale"]);
    }
  });

  test.each([
    [
      apiError(409, "REVISION_CONFLICT", "refused", false, {
        reason_code: "last_login_method",
      }),
      text["loginMethods.reason.last"],
    ],
    [
      apiError(409, "REVISION_CONFLICT", "refused", false, {
        reason_code: "emergency_login",
      }),
      text["loginMethods.reason.emergencyLogin"],
    ],
    [
      apiError(403, "FORBIDDEN", "refused", false, {
        reason_code: "session_too_old",
      }),
      text["loginMethods.reason.stale"],
    ],
    [
      apiError(403, "FORBIDDEN", "refused", false, {
        reason_code: "method_unconfirmed",
      }),
      text["loginMethods.reason.unconfirmed"],
    ],
    [
      apiError(404, "NOT_FOUND", "Login method not found"),
      text["loginMethods.error.gone"],
    ],
  ])(
    "a refused removal says why and reads the list again (%#)",
    async (response, said) => {
      const keycloak = method({});
      const { api } = renderAt(PAGE, {
        ...routes(listing({ methods: [password(), keycloak] })),
        [removal(keycloak.id)]: () => response.clone(),
      });
      await listed();
      const reads = () =>
        api.calls.filter((call) => call.path === "/v1/auth/me/login-methods")
          .length;
      const before = reads();
      const user = await setupUser();
      await user.click(button(unlinkOf("Keycloak")));
      const dialog = await screen.findByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: "연결 해제" }),
      );
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toContain(said),
      );
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
    },
  );
});

describe("back from the provider", () => {
  const RETURN = `/auth/callback/${KEYCLOAK.id}`;
  const back = `${RETURN}?code=c1&state=s1`;
  const started = () => sessionStorage.setItem("ap.loginMethodLink", "s1");

  test("a finished link lands on the sign-in methods with the notice", async () => {
    started();
    const { history } = renderAt(back, {
      ...routes(),
      [CALLBACK]: () =>
        json(200, { outcome: "linked", provider_id: KEYCLOAK.id }),
    });
    expect(
      await screen.findByText(/Keycloak 로그인을 연결했습니다/),
    ).toBeDefined();
    expect(history.location.pathname).toBe("/account");
    expect(sessionStorage.getItem("ap.loginMethodLink")).toBeNull();

    // What is done next takes the notice off the history entry too.
    const user = await setupUser();
    await user.click(button(unlinkOf("Keycloak")));
    await waitFor(() =>
      expect(history.location.state).not.toHaveProperty("loginMethodLink"),
    );
  });

  test.each([
    [
      apiError(409, "ALREADY_EXISTS", "refused"),
      text["loginMethods.callback.taken"],
    ],
    [
      apiError(409, "ALREADY_EXISTS", "refused", false, {
        reason_code: "issuer_linked",
      }),
      text["loginMethods.callback.issuer"],
    ],
    [
      apiError(404, "NOT_FOUND", "Login provider not found"),
      text["loginMethods.error.providerOff"],
    ],
    [
      apiError(403, "FORBIDDEN", "refused", false, {
        reason_code: "session_too_old",
      }),
      text["loginMethods.reason.stale"],
    ],
    [
      apiError(403, "FORBIDDEN", "This account's domain is not allowed here"),
      text["loginMethods.callback.domain"],
    ],
    [
      apiError(401, "UNAUTHORIZED", "Sign-in was not accepted"),
      text["loginMethods.callback.failed"],
    ],
  ])(
    "a refused link says why on the sign-in methods (%#)",
    async (response, said) => {
      started();
      const { history } = renderAt(back, {
        ...routes(),
        [CALLBACK]: () => response.clone(),
      });
      expect((await screen.findByRole("alert")).textContent).toContain(said);
      expect(history.location.pathname).toBe("/account");
    },
  );

  test.each([
    ["login_time_stale", text["loginMethods.confirm.stale"]],
    ["other_account", text["loginMethods.confirm.otherAccount"]],
    ["domain_not_allowed", text["loginMethods.callback.domain"]],
  ])(
    "signing in again that confirms nobody says why (%s)",
    async (reason_code, said) => {
      started();
      const { history, left } = renderAt(back, {
        ...routes(),
        [CALLBACK]: () =>
          apiError(403, "FORBIDDEN", "refused", false, { reason_code }),
      });
      expect((await screen.findByRole("alert")).textContent).toContain(said);
      expect(history.location.pathname).toBe("/account");
      expect(left).toEqual([]);
    },
  );

  test("signing in again goes on to the provider being connected", async () => {
    started();
    const next = "https://accounts.google.test/authorize?state=s2";
    const { left } = renderAt(back, {
      ...routes(),
      [CALLBACK]: () =>
        json(200, {
          outcome: "link_started",
          provider_id: GOOGLE.id,
          authorization_url: next,
        }),
    });
    await waitFor(() => expect(left).toEqual([next]));
    // The second return is told apart by its own state.
    expect(sessionStorage.getItem("ap.loginMethodLink")).toBe("s2");
  });

  test("a link nobody confirmed says that it is unconfirmed", async () => {
    started();
    renderAt(back, {
      ...routes(
        listing({ methods: [password(), method({ confirmed: false })] }),
      ),
      [CALLBACK]: () =>
        json(200, { outcome: "linked", provider_id: KEYCLOAK.id }),
    });
    expect(
      await screen.findByText(
        text["loginMethods.done.linkedUnconfirmed"].replace(
          "{name}",
          "Keycloak",
        ),
      ),
    ).toBeDefined();
  });

  test("a link given up at the provider comes back without a request", async () => {
    started();
    const { api, history } = renderAt(
      `${RETURN}?error=access_denied&state=s1`,
      routes(),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      text["loginMethods.callback.cancelled"],
    );
    expect(history.location.pathname).toBe("/account");
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  describe("with the password it was left to make", () => {
    const made = {
      outcome: "reauthenticated",
      action: { kind: "create_password" },
    };
    const LOGIN = "/settings/workspace/login";
    const leftFrom = (place: string) =>
      sessionStorage.setItem("ap.passwordCreate", `${place} s1`);

    test("says it was made, on the sign-in methods", async () => {
      leftFrom("account");
      const { history } = renderAt(back, {
        ...routes(),
        [CALLBACK]: () => json(200, made),
      });
      expect(
        await screen.findByText(text["loginMethods.create.done"]),
      ).toBeDefined();
      expect(history.location.pathname).toBe("/account");
      expect(sessionStorage.getItem("ap.passwordCreate")).toBeNull();
    });

    test.each([
      ["login_time_stale", text["loginMethods.create.stale"]],
      ["other_account", text["loginMethods.create.otherAccount"]],
      ["domain_not_allowed", text["loginMethods.create.domain"]],
      ["has_password", text["loginMethods.create.exists"]],
      ["unheard_of", text["loginMethods.create.failed"]],
    ])("says why none was made (%s)", async (reason_code, said) => {
      leftFrom("account");
      const { history } = renderAt(back, {
        ...routes(listing({ methods: [method({})] })),
        [CALLBACK]: () =>
          apiError(403, "FORBIDDEN", "refused", false, { reason_code }),
      });
      expect((await screen.findByRole("alert")).textContent).toContain(said);
      expect(history.location.pathname).toBe("/account");
    });

    test("goes back to where it was asked for, made or given up", async () => {
      leftFrom("login-settings");
      const one = renderAt(back, {
        ...routes(),
        [CALLBACK]: () => json(200, made),
      });
      await waitFor(() => expect(one.history.location.pathname).toBe(LOGIN));
      cleanup();
      leftFrom("login-settings");
      const two = renderAt(`${RETURN}?error=access_denied&state=s1`, routes());
      await waitFor(() => expect(two.history.location.pathname).toBe(LOGIN));
      expect(two.history.location.state).toMatchObject({
        passwordCreated: { refused: "loginMethods.create.cancelled" },
      });
      expect(two.api.calls.filter((call) => call.method === "POST")).toEqual(
        [],
      );
    });
  });

  test("a flow this tab did not start to link stays a sign-in", async () => {
    sessionStorage.setItem("ap.loginMethodLink", "another-flow");
    const { history } = renderAt(back, {
      [CALLBACK]: () => apiError(401, "UNAUTHORIZED", "refused"),
    });
    expect(await screen.findByRole("alert")).toBeDefined();
    expect(history.location.pathname).toBe(RETURN);
  });
});
