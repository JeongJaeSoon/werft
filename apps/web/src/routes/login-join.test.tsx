import { describe, expect, test } from "bun:test";
import type { LoginProviderView } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, coAdminMe, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { joinOf } from "./login-join.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace/login";
const API = "/v1/login-providers";
const JOIN = `PUT ${API}/join`;
const AT = "2026-11-01T00:00:00.000Z";

const service = (
  display_name: string,
  rest: Partial<LoginProviderView> = {},
): LoginProviderView => ({
  id: crypto.randomUUID(),
  display_name,
  issuer: `https://${display_name.toLowerCase()}.example.com`,
  redirect_uri: null,
  authorization_endpoint: "https://idp.example.com/authorize",
  token_endpoint: "https://idp.example.com/token",
  jwks_uri: "https://idp.example.com/jwks",
  userinfo_endpoint: null,
  endpoint_hosts: ["idp.example.com"],
  signing_algs: ["RS256"],
  pkce_advertised: true,
  discovery_checked_at: AT,
  client_id: null,
  token_auth_method: "client_secret_basic",
  client_secret: null,
  pending_client_secret: null,
  allowed_domains: ["example.com"],
  jit_role: null,
  require_verified_email: true,
  state: "draft",
  tested_at: null,
  revision: 1,
  created_at: AT,
  updated_at: AT,
  ...rest,
});

const OPEN = { jit_role: "member" } as const;
const NO_DOMAIN = { allowed_domains: [] };

const listed = (providers: readonly LoginProviderView[]) =>
  json(200, { providers, console_origin_configured: true });

const routes = (providers: readonly LoginProviderView[], who = me()) => ({
  "GET /v1/auth/me": () => json(200, who),
  [`GET ${API}`]: () => listed(providers),
});

const writes = <C extends { readonly method: string }>(calls: readonly C[]) =>
  calls.filter((call) => call.method !== "GET");

const who = async () =>
  (await screen.findByRole("heading", { name: "누가 들어오나" })).closest(
    "section",
  ) as HTMLElement;
const invitedOnly = async () =>
  within(await who()).findByRole("switch", { name: "초대받은 사람만" });
const domainsOf = async (name: string) =>
  within(await who())
    .getByText(`${name}의 허용 도메인`)
    .closest("li") as HTMLElement;

describe("누가 들어오나의 값", () => {
  test.each([
    ["서비스가 없다", [], "invited"],
    ["모두 초대가 필요하다", [service("A"), service("B")], "invited"],
    [
      "모두 초대 없이도 들어온다",
      [service("A", OPEN), service("B", OPEN)],
      "open",
    ],
    ["서로 다르다", [service("A", OPEN), service("B")], null],
    [
      "도메인이 없는 서비스는 초대가 필요해도 섞인 것이 아니다",
      [service("A", OPEN), service("B", NO_DOMAIN)],
      "open",
    ],
    [
      "도메인 없이 열린 채 저장된 서비스도 열린 것으로 센다",
      [service("A", { ...OPEN, ...NO_DOMAIN }), service("B")],
      null,
    ],
  ] as const)("%s", (_, providers, join) => {
    expect(joinOf(providers)).toBe(join);
  });
});

describe("누가 들어오나", () => {
  test("끄면 바로 저장하고, 화면이 읽은 모든 서비스를 그 revision과 함께 보낸다", async () => {
    let providers = [
      service("Acme", { revision: 3 }),
      service("Google", { revision: 7 }),
    ];
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${API}`]: () => listed(providers),
      [JOIN]: () => {
        providers = providers.map((one) => ({
          ...one,
          ...OPEN,
          revision: one.revision + 1,
        }));
        return listed(providers);
      },
    });
    const sent = providers.map(({ id, revision }) => ({ id, revision }));
    const user = await setupUser();
    const toggle = await invitedOnly();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    await waitFor(async () =>
      expect((await invitedOnly()).getAttribute("aria-checked")).toBe("false"),
    );
    expect((await who()).textContent).toContain(
      "아래 도메인의 사람은 초대 없이 구성원으로 들어옵니다.",
    );
    expect(writes(api.calls).map((call) => call.body)).toEqual([
      { join: "open", providers: sent },
    ]);
  });

  test("서비스마다 다르면 스위치 대신 둘 다 고르게 하고, 고르기 전에는 아무것도 보내지 않는다", async () => {
    let providers = [service("Acme", OPEN), service("Google")];
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${API}`]: () => listed(providers),
      [JOIN]: () => {
        providers = providers.map((one) => ({ ...one, jit_role: null }));
        return listed(providers);
      },
    });
    const area = await who();
    expect(area.textContent).toContain(
      "초대 없이 들어올 수 있는 곳: Acme. 초대가 필요한 곳: Google.",
    );
    expect(within(area).queryByRole("switch") === null).toBe(true);
    within(area).getByRole("button", { name: "초대 없이도" });
    expect(writes(api.calls)).toHaveLength(0);

    const user = await setupUser();
    await user.click(
      within(area).getByRole("button", { name: "초대받은 사람만" }),
    );
    expect((await invitedOnly()).getAttribute("aria-checked")).toBe("true");
    expect(writes(api.calls).map((call) => call.body)).toMatchObject([
      { join: "invited" },
    ]);
  });

  test("도메인이 없는 서비스는 열어도 초대가 필요한 채로 남는다고 고르기 전에 말한다", async () => {
    renderAt(PAGE, routes([service("Acme"), service("Okta", NO_DOMAIN)]));
    const stays =
      "허용 도메인이 없어, 초대 없이도 들어오게 해도 이 서비스는 초대가 필요합니다.";
    expect((await invitedOnly()).getAttribute("aria-checked")).toBe("true");
    expect((await domainsOf("Okta")).textContent).toContain(stays);
    const acme = await domainsOf("Acme");
    expect(acme.textContent).toContain("example.com");
    expect(acme.textContent).not.toContain(stays);
    expect(
      within(acme)
        .getByRole("link", { name: "Acme의 허용 도메인 변경" })
        .getAttribute("href"),
    ).toStartWith(`${PAGE}/`);
  });

  test("도메인 없이 열린 채 저장된 서비스는 누구나 들어온다고 말한다", async () => {
    renderAt(PAGE, routes([service("Old", { ...OPEN, ...NO_DOMAIN })]));
    await who();
    expect((await domainsOf("Old")).textContent).toContain(
      "누구나 초대 없이 가입합니다",
    );
  });

  test.each([
    [
      "프라이머리 오너가 아닌 어드민",
      [service("Acme")],
      coAdminMe(),
      "프라이머리 오너만 바꿀 수 있습니다",
    ],
    [
      "도메인을 적은 서비스가 없는 때",
      [service("Okta", NO_DOMAIN)],
      me(),
      "초대 없이 들어오게 하려면 먼저 로그인 서비스에 허용 도메인을 적으세요.",
    ],
  ] as const)(
    "%s에는 스위치를 까닭과 함께 잠근다",
    async (_, providers, signedIn, why) => {
      const { api } = renderAt(PAGE, routes(providers, signedIn));
      const toggle = (await invitedOnly()) as HTMLButtonElement;
      expect(toggle.disabled).toBe(true);
      expect(
        (toggle.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(""),
      ).toBe(why);
      await (await setupUser()).click(toggle);
      expect(writes(api.calls)).toHaveLength(0);
    },
  );

  test("그 사이 서비스가 바뀌어 거절되면 까닭을 말하고, 새로 읽은 값을 보인다", async () => {
    let providers = [service("Acme")];
    const { api } = renderAt(PAGE, {
      ...routes([]),
      [`GET ${API}`]: () => listed(providers),
      [JOIN]: () => {
        providers = [...providers, service("Added", OPEN)];
        return apiError(412, "VERSION_MISMATCH", "no");
      },
    });
    const user = await setupUser();
    await user.click(await invitedOnly());
    expect(
      (await within(await who()).findByRole("alert")).textContent,
    ).toContain("다른 곳에서 설정이 바뀌었습니다");
    await waitFor(async () =>
      expect((await who()).textContent).toContain(
        "초대 없이 들어올 수 있는 곳: Added. 초대가 필요한 곳: Acme.",
      ),
    );
    expect(writes(api.calls)).toHaveLength(1);
  });

  test("저장이 실패하면 스위치는 서버의 값으로 돌아오고 실패를 말한다", async () => {
    renderAt(PAGE, {
      ...routes([service("Acme")]),
      [JOIN]: () => apiError(500, "INTERNAL", "down"),
    });
    const user = await setupUser();
    await user.click(await invitedOnly());
    await within(await who()).findByRole("alert");
    expect((await invitedOnly()).getAttribute("aria-checked")).toBe("true");
  });

  test("저장하는 동안 다시 눌러도 한 번만 보낸다", async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const { api } = renderAt(PAGE, {
      ...routes([service("Acme")]),
      [JOIN]: async () => {
        await gate;
        return listed([service("Acme", OPEN)]);
      },
    });
    const user = await setupUser();
    const toggle = await invitedOnly();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-busy")).toBe("true");
    await user.click(toggle);
    release();
    await waitFor(async () =>
      expect((await invitedOnly()).hasAttribute("aria-busy")).toBe(false),
    );
    expect(writes(api.calls)).toHaveLength(1);
  });
});
