import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  LoginDirectoryResponse,
  LoginDirectoryView,
  LoginProviderView,
} from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { ko } from "../i18n/ko.ts";
import { apiError, coAdminMe, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "2026-12-29T01:00:00.000Z";
const ID = randomUUID();
const API = `/v1/login-providers/${ID}/directory`;
const PAGE = `/settings/workspace/login/${ID}`;
const RETURN = `/auth/callback/${ID}`;
const FLOW = "ap.loginDirectory";
const SCIM_URL = `https://console.test/v1/scim/v2/${ID}`;

const provider = (
  rest: Partial<LoginProviderView> = {},
): LoginProviderView => ({
  id: ID,
  display_name: "OneLogin",
  issuer: "https://idp.example.com",
  redirect_uri: `https://console.test${RETURN}`,
  authorization_endpoint: "https://idp.example.com/authorize",
  token_endpoint: "https://idp.example.com/token",
  jwks_uri: "https://idp.example.com/jwks",
  userinfo_endpoint: null,
  endpoint_hosts: ["idp.example.com"],
  signing_algs: ["RS256"],
  pkce_advertised: true,
  discovery_checked_at: AT,
  client_id: "werft-console",
  token_auth_method: "client_secret_basic",
  client_secret: { last4: "wxyz", updated_at: AT },
  pending_client_secret: null,
  allowed_domains: [],
  jit_role: null,
  require_verified_email: true,
  state: "enabled",
  tested_at: AT,
  revision: 3,
  created_at: AT,
  updated_at: AT,
  ...rest,
});

const followed = (
  rest: Partial<LoginDirectoryView> = {},
): LoginDirectoryView => ({
  state: "on",
  connected_at: AT,
  heard_at: null,
  account_email: null,
  broken: null,
  to_confirm: [],
  ...rest,
});
const scim = (
  directory: LoginDirectoryView | null,
): LoginDirectoryResponse => ({
  kind: "scim",
  scim_url: SCIM_URL,
  directory,
  to_connect: [],
});
const google = (
  directory: LoginDirectoryView | null,
): LoginDirectoryResponse => ({
  kind: "google",
  scim_url: null,
  directory,
  to_connect: [],
});
const byGoogle = (rest: Partial<LoginDirectoryView> = {}) =>
  followed({ account_email: "it-admin@hanbit.example", ...rest });

const routes = (
  read: () => LoginDirectoryResponse,
  {
    who = me(),
    ...rest
  }: { who?: ReturnType<typeof me> } & Partial<LoginProviderView> = {},
) => ({
  "GET /v1/auth/me": () => json(200, who),
  "GET /v1/login-providers": () =>
    json(200, { providers: [provider(rest)], console_origin_configured: true }),
  [`GET ${API}`]: () => json(200, read()),
});

const section = async () => {
  const found = (
    await screen.findByRole("heading", { name: "자동 비활성화" })
  ).closest("section") as HTMLElement;
  return within(found);
};
const toggle = async () =>
  (await (await section()).findByRole("switch")) as HTMLButtonElement;
const press = async (name: string) =>
  (await setupUser()).click(
    await (await section()).findByRole("button", { name }),
  );
const writes = <C extends { method: string; path: string; body: unknown }>(
  calls: readonly C[],
) =>
  calls
    .filter((call) => call.method !== "GET")
    .map(({ method, path, body }) => [method, path, body]);

beforeEach(() => sessionStorage.clear());

describe("a provider that sends what changes", () => {
  test("turning it on shows the address, and the token this once", async () => {
    const token = randomUUID();
    let directory: LoginDirectoryView | null = null;
    const { api } = renderAt(PAGE, {
      ...routes(() => scim(directory)),
      [`POST ${API}/scim-token`]: () => {
        directory = followed();
        return json(201, { ...scim(directory), token });
      },
    });
    expect((await toggle()).getAttribute("aria-checked")).toBe("false");
    await (await setupUser()).click(await toggle());
    const area = await section();
    expect(await area.findByText(token)).toBeTruthy();
    expect(area.getByText(SCIM_URL)).toBeTruthy();
    expect(
      area.getByText(
        ko["loginDirectory.heardNone"].replace("{name}", "OneLogin"),
      ),
    ).toBeTruthy();
    expect(writes(api.calls)).toEqual([["POST", `${API}/scim-token`, null]]);
  });

  test("a new token is asked about first, and the old one is never shown", async () => {
    const token = randomUUID();
    const { api } = renderAt(PAGE, {
      ...routes(() => scim(followed({ heard_at: AT }))),
      [`POST ${API}/scim-token`]: () =>
        json(201, { ...scim(followed()), token }),
    });
    expect(
      await (await section()).findByText(ko["loginDirectory.tokenKept"]),
    ).toBeTruthy();
    await press("새로 만들기");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(ko["loginDirectory.tokenNewStops"]);
    expect(writes(api.calls)).toEqual([]);
    await (await setupUser()).click(
      within(dialog).getByRole("button", { name: "새로 만들기" }),
    );
    expect(await (await section()).findByText(token)).toBeTruthy();
  });

  test("turning it off says who stays off", async () => {
    let directory: LoginDirectoryView | null = followed();
    const { api } = renderAt(PAGE, {
      ...routes(() => scim(directory)),
      [`DELETE ${API}`]: () => {
        directory = null;
        return new Response(null, { status: 204 });
      },
    });
    await waitFor(async () =>
      expect((await toggle()).getAttribute("aria-checked")).toBe("true"),
    );
    await (await setupUser()).click(await toggle());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(ko["loginDirectory.offStays"]);
    await (await setupUser()).click(
      within(dialog).getByRole("button", { name: "끄기" }),
    );
    await waitFor(async () =>
      expect((await toggle()).getAttribute("aria-checked")).toBe("false"),
    );
    expect(writes(api.calls)).toEqual([["DELETE", API, null]]);
  });

  test.each([
    ["an owner who is not the primary owner", { who: coAdminMe() }],
    ["a provider that is off", { state: "ready" as const }],
  ])("is withheld from %s", async (_, rest) => {
    renderAt(
      PAGE,
      routes(() => scim(null), rest),
    );
    expect((await toggle()).disabled).toBe(true);
  });
});

describe("a provider Werft asks", () => {
  test("leaves for the administrator's consent, and remembers it left", async () => {
    const consent = "https://accounts.google.test/authorize?state=s1";
    const { left } = renderAt(PAGE, {
      ...routes(() => google(null)),
      [`POST ${API}/google/start`]: () =>
        json(200, { authorization_url: consent }),
    });
    await press("Google 관리자로 연결");
    await waitFor(() => expect(left).toEqual([consent]));
    expect(sessionStorage.getItem(FLOW)).toBe("s1");
  });

  test("names who is already off, and turns off exactly them", async () => {
    const photo = `/v1/members/${randomUUID()}/photo?v=1`;
    const people = [
      { user_id: randomUUID(), display_name: "한소희", photo_url: photo },
      { user_id: randomUUID(), display_name: "Diego Ramos" },
    ];
    let directory = byGoogle({
      state: "confirm",
      heard_at: AT,
      to_confirm: people,
    });
    const { api } = renderAt(PAGE, {
      ...routes(() => google(directory)),
      [`POST ${API}/confirm`]: () => {
        directory = byGoogle({ heard_at: AT });
        return json(200, google(directory));
      },
    });
    const dialog = await screen.findByRole("dialog");
    for (const { display_name } of people) {
      expect(within(dialog).getByText(display_name)).toBeTruthy();
    }
    expect(
      [...dialog.querySelectorAll("img")].map((img) => img.getAttribute("src")),
    ).toEqual([photo]);
    expect(writes(api.calls)).toEqual([]);
    await (await setupUser()).click(
      within(dialog).getByRole("button", { name: "비활성화하고 켜기" }),
    );
    expect(
      await screen.findByText("2명을 비활성화하고 켰습니다."),
    ).toBeTruthy();
    expect(writes(api.calls)).toEqual([
      ["POST", `${API}/confirm`, { user_ids: people.map((p) => p.user_id) }],
    ]);
  });

  test("a list that changed meanwhile is asked about again", async () => {
    const one = { user_id: randomUUID(), display_name: "한소희" };
    renderAt(PAGE, {
      ...routes(() =>
        google(byGoogle({ state: "confirm", heard_at: AT, to_confirm: [one] })),
      ),
      [`POST ${API}/confirm`]: () =>
        apiError(409, "REVISION_CONFLICT", "changed", false, {
          reason_code: "directory_people_changed",
        }),
    });
    const dialog = await screen.findByRole("dialog");
    await (await setupUser()).click(
      within(dialog).getByRole("button", { name: "비활성화하고 켜기" }),
    );
    expect((await refusalNote()).textContent).toContain(
      ko["loginDirectory.peopleChanged"],
    );
  });

  test("a consent Google no longer takes is asked for again", async () => {
    renderAt(
      PAGE,
      routes(() =>
        google(
          byGoogle({
            state: "broken",
            heard_at: AT,
            broken: { reason: "refused", since: AT },
          }),
        ),
      ),
    );
    const area = await section();
    expect(await area.findByText("다시 연결 필요")).toBeTruthy();
    expect(area.getByText(ko["loginDirectory.google.refused"])).toBeTruthy();
    expect(area.getByRole("button", { name: "다시 연결" })).toBeTruthy();
  });
});

describe("back from Google", () => {
  const FINISH = `POST ${API}/google/finish`;
  beforeEach(() => sessionStorage.setItem(FLOW, "s1"));

  test("connects, and says the first check has begun", async () => {
    const { api, history } = renderAt(`${RETURN}?code=c1&state=s1`, {
      ...routes(() => google(byGoogle({ state: "checking" }))),
      [FINISH]: () => json(200, google(byGoogle({ state: "checking" }))),
    });
    expect(
      await screen.findByText(ko["loginDirectory.done.connected"]),
    ).toBeTruthy();
    expect(history.location.pathname).toBe(PAGE);
    expect(writes(api.calls)).toEqual([
      ["POST", `${API}/google/finish`, { code: "c1", state: "s1" }],
    ]);
    expect(sessionStorage.getItem(FLOW) === null).toBe(true);
  });

  test("says why nothing was connected", async () => {
    const { history } = renderAt(`${RETURN}?code=c1&state=s1`, {
      ...routes(() => google(null)),
      [FINISH]: () =>
        apiError(409, "REVISION_CONFLICT", "refused", false, {
          reason_code: "not_an_administrator",
        }),
    });
    expect((await screen.findByRole("alert")).textContent).toContain(
      ko["loginDirectory.refused.not_an_administrator"],
    );
    expect(history.location.pathname).toBe(PAGE);
  });

  test("a consent given up at Google comes back without a request", async () => {
    const { api } = renderAt(
      `${RETURN}?error=access_denied&state=s1`,
      routes(() => google(null)),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      ko["loginDirectory.refused.cancelled"],
    );
    expect(writes(api.calls)).toEqual([]);
  });
});
