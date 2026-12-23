import { beforeEach, describe, expect, test } from "bun:test";
import type { ListMyLoginMethodsResponse } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { loginMethodsKo as text } from "../i18n/login-methods.ts";
import { apiError, EMPTY_ACCOUNT, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, within, waitFor } = await appHarness();

type Body = ListMyLoginMethodsResponse;
type Method = Body["methods"][number];

const PAGE = "/account";
const LIST = "GET /v1/auth/me/login-methods";
const CALLBACK = "POST /v1/auth/oidc/callback";
const GOOGLE = { id: crypto.randomUUID(), display_name: "Google" };
const KEYCLOAK = { id: crypto.randomUUID(), display_name: "Keycloak" };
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
    expect(screen.getByText(/계정 주소는 owner@example\.com/)).toBeDefined();
    expect(button("Google 로그인 연결").disabled).toBe(false);
    expect(screen.queryByText(text["loginMethods.none.title"])).toBeNull();
  });

  test("says which method cannot be used now", async () => {
    renderAt(
      PAGE,
      routes(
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
    );
    await listed();
    const closed = row(text["loginMethods.passwordClosed"]);
    expect(closed.textContent).toContain("지금은 쓸 수 없음");
    const gone = row("삭제된 공급자");
    expect(gone.textContent).toContain("지금은 쓸 수 없음");
    // With no address vouched for, the issuer says whose account it is.
    expect(gone.textContent).toContain("https://keycloak.test");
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
    await user.click(button("Google 로그인 연결"));
    await waitFor(() => expect(left).toEqual([address]));
    expect(sessionStorage.getItem("ap.loginMethodLink")).toBe("s-link");
    expect(api.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  test("while a connection is leaving, nothing else can be started", async () => {
    const okta = { id: crypto.randomUUID(), display_name: "Okta" };
    renderAt(PAGE, {
      ...routes(listing({ linkable: [GOOGLE, okta] })),
      [START]: () =>
        json(200, { authorization_url: "https://accounts.google.test/a" }),
    });
    await listed();
    button("Google 로그인 연결").click();
    await screen.findByText(text["loginMethods.starting"]);
    expect(button("Google 로그인 연결").textContent).toBe(
      text["loginMethods.starting"],
    );
    const other = button("Okta 로그인 연결");
    expect(other.textContent).toBe(text["loginMethods.link"]);
    expect(other.getAttribute("aria-disabled")).toBe("true");
  });

  test("a start the server refuses says why and stays", async () => {
    const { left } = renderAt(PAGE, {
      ...routes(),
      [START]: () => apiError(404, "NOT_FOUND", "Login provider not found"),
    });
    await listed();
    const user = await setupUser();
    await user.click(button("Google 로그인 연결"));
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

  test("removing the password warns that it cannot be set again", async () => {
    renderAt(PAGE, routes());
    await listed();
    const user = await setupUser();
    await user.click(button(unlinkOf(text["loginMethods.password"])));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      text["loginMethods.unlinkConsequence.password"],
    );
    expect(dialog.textContent).toContain("다시 정할 수 없습니다");
  });

  test.each([
    [0, text["loginMethods.unlinkTitle.password"]],
    [1, text["loginMethods.unlinkTitle"]],
  ])(
    "the confirmation is titled by what it removes (%#)",
    async (at, title) => {
      renderAt(PAGE, routes());
      await listed();
      screen.getAllByRole("button", { name: /로그인 연결 해제$/ })[at]?.click();
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(title)).toBeTruthy();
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
        reason_code: "emergency_admin",
      }),
      text["loginMethods.reason.emergencyAdmin"],
    ],
    [
      apiError(403, "FORBIDDEN", "refused", false, {
        reason_code: "session_too_old",
      }),
      text["loginMethods.reason.stale"],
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
      expect((await screen.findByRole("alert")).textContent).toContain(said);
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
    expect(history.location.pathname).toBe(PAGE);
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
      expect(history.location.pathname).toBe(PAGE);
    },
  );

  test("a link given up at the provider comes back without a request", async () => {
    started();
    const { api, history } = renderAt(
      `${RETURN}?error=access_denied&state=s1`,
      routes(),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      text["loginMethods.callback.cancelled"],
    );
    expect(history.location.pathname).toBe(PAGE);
    expect(api.calls.filter((call) => call.method === "POST")).toEqual([]);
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
