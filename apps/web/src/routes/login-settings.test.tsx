import { describe, expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import {
  type CredentialLifetimeApplyPreview,
  type CredentialLifetimes,
  credentialLifetimeApplyPreviewSchema,
  credentialLifetimesResponseSchema,
  type LoginSettingsResponse,
  loginSettingsResponseSchema,
} from "@werft-ai/contracts";
import { formatTimestamp } from "@werft-ai/ui";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { translate } from "../i18n/i18n.tsx";
import { apiError, coAdminMe, json, me } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import {
  expectSectionsGap,
  expectStackGap,
} from "../test-support/stack-gap.ts";

const { renderAt, screen, waitFor, within } = await appHarness();

const DAY = 24 * 60 * 60 * 1000;
const LIST_PAGE = "/settings/workspace/login";
const API = "/v1/login-settings";

/** Passwords open, one provider on, and the primary owner has a password. */
const read = (
  rest: Partial<LoginSettingsResponse["settings"]> = {},
): LoginSettingsResponse => ({
  settings: {
    password_login: "on",
    emergency_login: { ready: true },
    enabled_providers: 1,
    ...rest,
  },
});
const UNREADY = { emergency_login: { ready: false } };

/** Signed in with one provider and no password. */
const signedInWith = (google: boolean) => ({
  methods: [
    {
      id: crypto.randomUUID(),
      kind: "oidc",
      provider: {
        id: crypto.randomUUID(),
        display_name: google ? "Google" : "Keycloak",
        enabled: true,
      },
      issuer: google ? "https://accounts.google.com" : "https://keycloak.test",
      current: true,
      email_at_link: null,
      created_at: "2026-10-01T03:00:00.000Z",
      last_login_at: null,
      usable: true,
    },
  ],
  linkable: [],
  can_change: true,
});

const LIFETIMES: CredentialLifetimes = {
  web_session_max_days: 30,
  personal_key_max_days: 365,
  agent_key_max_days: null,
};
const NOTHING_TO_APPLY: CredentialLifetimeApplyPreview = {
  personal: { count: 0, last_used_at: null },
  agent: null,
};

const routes = (answer: LoginSettingsResponse) => ({
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/login-providers": () =>
    json(200, { providers: [], console_origin_configured: true }),
  [`GET ${API}`]: () => json(200, answer),
  "GET /v1/credential-lifetimes": () => json(200, { lifetimes: LIFETIMES }),
  "GET /v1/credential-lifetimes/existing-keys": () =>
    json(200, NOTHING_TO_APPLY),
});

/** What an owner who is not the primary owner reads at the top of the page. */
const LOCKED_PAGE =
  "초대받은 사람만, 로그인 서비스, 비밀번호 로그인은 프라이머리 오너만 바꿀 수 있습니다.";
/** Why a button is withheld: null when it can be pressed. */
const withheld = (button: HTMLElement): string | null => {
  if (!(button as HTMLButtonElement).disabled) return null;
  return (button.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join("");
};
const section = async () =>
  (await screen.findByRole("heading", { name: "비밀번호 로그인" })).closest(
    "section",
  ) as HTMLElement;
const dangerZone = () => screen.findByRole("region", { name: "위험 구역" });
const closeButton = async () =>
  within(await dangerZone()).getByRole("button", {
    name: "비밀번호 로그인 끄기",
  });
const closedDialog = () =>
  waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));

test.each(
  (["ko", "en", "ja"] as const).map((locale) => [
    locale,
    translate(locale, "loginProviders.primaryOwnerOnly"),
  ]),
)("the page's note on who may change it ends as a sentence: %s", (_, note) => {
  expect(note).toMatch(/[.。]$/);
});

describe("비밀번호 로그인 설정", () => {
  test("프라이머리 오너가 아닌 owner는 읽기만 하고 바꾸는 버튼은 잠긴다", async () => {
    renderAt(LIST_PAGE, {
      ...routes(read({ password_login: "emergency_only" })),
      "GET /v1/auth/me": () => json(200, coAdminMe()),
    });
    const why = "프라이머리 오너만 바꿀 수 있습니다.";
    const reopen = await within(await section()).findByRole("button", {
      name: "비밀번호 로그인 켜기",
    });
    expect(withheld(reopen)).toBe(why);
    expect(screen.getByText(LOCKED_PAGE)).toBeDefined();
    expect(withheld(await closeButton())).toBe(why);
    expect(
      withheld(screen.getByRole("button", { name: "로그인 서비스 추가" })),
    ).toBe(why);
  });

  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    for (const body of [
      read(),
      read({ password_login: "emergency_only" }),
      read({ ...UNREADY, enabled_providers: 0 }),
    ])
      expect(loginSettingsResponseSchema.safeParse(body).success).toBe(true);
  });

  test("누가 비밀번호로 로그인할 수 있는지와 비상 로그인이 준비됐는지를 보인다", async () => {
    renderAt(LIST_PAGE, routes(read()));
    const area = await section();
    expect(area.textContent).toContain("비밀번호가 있는 모든 사람");
    expect(area.textContent).toContain(
      "비상 로그인프라이머리 오너가 비밀번호로 들어올 수 있음",
    );
    expect(withheld(await closeButton())).toBe(null);
    expect(screen.queryByText(LOCKED_PAGE)).toBeNull();
  });

  test("로그인 설정 쪽 구역들은 목록 부모, 유효 기간 묶음, 비밀번호 묶음 모두 사이 32(768 이상 40)를 적는다", async () => {
    renderAt(LIST_PAGE, routes(read({ password_login: "emergency_only" })));
    const zone = await dangerZone();
    const password = zone.parentElement;
    const lifetime = (
      await screen.findByRole("heading", { name: "유효 기간" })
    ).closest("section")?.parentElement;
    const list = password?.parentElement;
    expect(lifetime?.parentElement).toBe(list);
    for (const parent of [password, lifetime, list]) expectSectionsGap(parent);
  });

  test("끄기는 위험 구역의 위험 버튼이고, 켜기는 위험 구역 밖에 있다", async () => {
    renderAt(LIST_PAGE, routes(read({ password_login: "emergency_only" })));
    const zone = await dangerZone();
    expectStackGap(zone, "var(--werft-space-section)");
    expectSectionsGap(zone.parentElement);
    const area = await section();
    const close = await closeButton();
    expect(close.className.split(" ")).toContain("text-destructive");
    expect(zone.textContent).toContain(
      "프라이머리 오너의 것만 빼고 비밀번호 로그인이 모두 끊깁니다.",
    );
    expect(area.contains(close)).toBe(false);
    const name = "비밀번호 로그인 켜기";
    expect(within(area).getByRole("button", { name })).toBeDefined();
    expect(within(zone).queryByRole("button", { name }) === null).toBe(true);
    // The state stays in the row above; the zone holds only what is lost.
    const state = "비밀번호로 로그인할 수 있는 사람프라이머리 오너만";
    expect(area.textContent).toContain(state);
    expect(zone.textContent).not.toContain(state);
  });

  test("꺼져 있으면 위험 구역의 끄기를 이유와 함께 막는다", async () => {
    renderAt(LIST_PAGE, routes(read({ password_login: "emergency_only" })));
    expect(withheld(await closeButton())).toBe("이미 꺼져 있습니다.");
  });

  test("끄면 키보드가 새로 나타난 켜기로, 켜면 위험 구역의 끄기로 간다", async () => {
    let answer = read();
    renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: async (request) => {
        answer = read(await request.json());
        return json(200, { settings: answer.settings, sessions_revoked: 0 });
      },
    });
    const user = await setupUser();
    await user.click(await closeButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "끄기",
      }),
    );
    await closedDialog();
    const reopen = await within(await section()).findByRole("button", {
      name: "비밀번호 로그인 켜기",
    });
    await waitFor(() => expect(document.activeElement === reopen).toBe(true));
    await user.click(reopen);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "켜기",
      }),
    );
    await closedDialog();
    // The button is drawn anew once the read lifts its reason.
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("끄기"),
    );
    expect((await dangerZone()).contains(document.activeElement)).toBe(true);
  });

  test("켰는데 끄기가 이유로 막혀 있으면 그 이유로 가고, 나중에 끄기가 풀려도 키보드를 끌어오지 않는다", async () => {
    let answer = read({
      password_login: "emergency_only",
      enabled_providers: 0,
    });
    renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: async (request) => {
        answer = read({ ...(await request.json()), enabled_providers: 0 });
        return json(200, { settings: answer.settings, sessions_revoked: 0 });
      },
    });
    const user = await setupUser();
    await user.click(
      await within(await section()).findByRole("button", {
        name: "비밀번호 로그인 켜기",
      }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "켜기",
      }),
    );
    await closedDialog();
    await waitFor(async () =>
      expect(withheld(await closeButton())).toBe(
        "켜진 로그인 서비스가 없어 끌 수 없습니다. 로그인 서비스를 먼저 켜세요.",
      ),
    );
    const reason = (await closeButton()).closest("[data-slot=disabled-reason]");
    await waitFor(() => expect(document.activeElement === reason).toBe(true));
    // The keyboard falls to the page, and a later read lifts the reason
    // (a sign-in service was turned on elsewhere): it is not pulled to 끄기.
    (document.activeElement as HTMLElement).blur();
    answer = read();
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(async () => expect(withheld(await closeButton())).toBe(null));
    expect(document.activeElement === document.body).toBe(true);
    focusManager.setFocused(undefined);
  });

  test("다시 읽기가 오기 전에 다른 곳으로 옮긴 키보드는 끌어오지 않는다", async () => {
    let answer = read();
    let release = () => {};
    let held: Promise<void> | null = null;
    renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: async () => {
        if (held) await held;
        return json(200, answer);
      },
      [`PATCH ${API}`]: async (request) => {
        answer = read(await request.json());
        held = new Promise((done) => {
          release = done;
        });
        return json(200, { settings: answer.settings, sessions_revoked: 0 });
      },
    });
    const user = await setupUser();
    await user.click(await closeButton());
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "끄기",
      }),
    );
    await closedDialog();
    const elsewhere = screen.getByRole("button", {
      name: "로그인 서비스 추가",
    });
    elsewhere.focus();
    held = null;
    release();
    await within(await section()).findByRole("button", {
      name: "비밀번호 로그인 켜기",
    });
    expect(document.activeElement === elsewhere).toBe(true);
  });

  test("켜진 로그인 서비스가 없으면 끄기를 누르기 전에 이유와 함께 막는다", async () => {
    renderAt(LIST_PAGE, routes(read({ enabled_providers: 0 })));
    expect(withheld(await closeButton())).toBe(
      "켜진 로그인 서비스가 없어 끌 수 없습니다. 로그인 서비스를 먼저 켜세요.",
    );
  });

  test("프라이머리 오너에게 비밀번호가 없으면 끄는 창에서 먼저 만들고, 만들지 않으면 끄지 못한다", async () => {
    const address = "https://idp.test/authorize?state=s-new";
    const { api, left } = renderAt(LIST_PAGE, {
      ...routes(read(UNREADY)),
      "POST /v1/auth/me/reauth/start": () =>
        json(200, { authorization_url: address }),
    });
    const user = await setupUser();
    await user.click(await closeButton());
    const dialog = await screen.findByRole("dialog", {
      name: "비밀번호 로그인을 끌까요?",
    });
    expect(within(dialog).queryByRole("button", { name: "끄기" })).toBeNull();
    const chosen = crypto.randomUUID();
    await user.type(within(dialog).getByLabelText("새 비밀번호"), chosen);
    await user.click(
      within(dialog).getByRole("button", { name: "다시 로그인하고 만들기" }),
    );
    await waitFor(() => expect(left).toEqual([address]));
    expect(sessionStorage.getItem("ap.passwordCreate")).toBe(
      "login-settings s-new",
    );
    expect(
      api.calls
        .filter((call) => call.method !== "GET")
        .map((call) => call.body),
    ).toEqual([{ action: { kind: "create_password" }, new_password: chosen }]);
  });

  for (const [locale, title, close, said, doc, why] of [
    [
      "ko",
      "위험 구역",
      "비밀번호 로그인 끄기",
      "비밀번호 로그인을 끄려면 먼저 비밀번호가 있어야 합니다. 로그인 서비스가 멈추면 이 비밀번호로 들어옵니다. 서버 운영자에게 비밀번호를 만드는 링크를 요청하세요. 비밀번호를 만들고 다시 로그인하면 끌 수 있습니다.",
      "링크를 만드는 방법",
      "프라이머리 오너에게 비밀번호가 없어 끌 수 없습니다.",
    ],
    [
      "en",
      "Danger zone",
      "Turn off password login",
      "Ask the server's operator for a link to create one.",
      "How to make the link",
      "It cannot be turned off, because the primary owner has no password.",
    ],
    [
      "ja",
      "危険な操作",
      "パスワードログインをオフにする",
      "パスワードを作成するリンクを、サーバーの運用者に依頼してください。",
      "リンクの作成方法",
      "プライマリーオーナーにパスワードがないため、オフにできません。",
    ],
  ] as const)
    test(`Google로만 로그인하는 프라이머리 오너에게는 누르기 전에 링크를 요청하라고 말한다 (${locale})`, async () => {
      renderAt(
        LIST_PAGE,
        {
          ...routes(read(UNREADY)),
          "GET /v1/auth/me/login-methods": () => json(200, signedInWith(true)),
        },
        locale,
      );
      const zone = await screen.findByRole("region", { name: title });
      await waitFor(() => expect(zone.textContent).toContain(said));
      expect(
        within(zone)
          .getByRole("link", { name: new RegExp(doc) })
          .getAttribute("href"),
      ).toContain("run-server/self-hosting/recover/");
      expect(withheld(within(zone).getByRole("button", { name: close }))).toBe(
        why,
      );
    });

  test("로그인한 때를 알려 주는 서비스로 들어왔으면 끄는 창에서 비밀번호를 만든다", async () => {
    renderAt(LIST_PAGE, {
      ...routes(read(UNREADY)),
      "GET /v1/auth/me/login-methods": () => json(200, signedInWith(false)),
    });
    const user = await setupUser();
    const close = await closeButton();
    await waitFor(() => expect(withheld(close)).toBe(null));
    await user.click(close);
    expect(await screen.findByLabelText("새 비밀번호")).toBeDefined();
  });

  for (const [when, settings, action, said] of [
    ["만들었으면 끄기가", read(), "끄기", "비밀번호를 만들었습니다."],
    [
      "만들지 못했으면 까닭과 만들기가",
      read(UNREADY),
      "다시 로그인하고 만들기",
      "로그인 서비스에서 로그인을 마치지 않아 비밀번호를 만들지 않았습니다.",
    ],
  ] as const) {
    test(`비밀번호를 만들러 갔다 돌아와 ${when} 같은 창에 있다`, async () => {
      const { history } = renderAt("/", routes(settings));
      history.push(LIST_PAGE, {
        passwordCreated:
          action === "끄기" ? {} : { refused: "loginMethods.create.cancelled" },
      });
      const dialog = await screen.findByRole("dialog", {
        name: "비밀번호 로그인을 끌까요?",
      });
      expect(
        within(dialog).getByRole("button", { name: action }),
      ).toBeDefined();
      expect(dialog.textContent).toContain(said);
      const user = await setupUser();
      await user.click(within(dialog).getByRole("button", { name: "취소" }));
      await waitFor(() =>
        expect(history.location.state).not.toHaveProperty("passwordCreated"),
      );
    });
  }

  test("끄기는 무엇이 끊기는지 확인받고, 끊긴 세션 수를 알린다", async () => {
    let answer = read();
    const { api } = renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: () => {
        answer = read({ password_login: "emergency_only" });
        return json(200, { settings: answer.settings, sessions_revoked: 3 });
      },
    });
    const user = await setupUser();
    await user.click(await closeButton());
    const dialog = await screen.findByRole("dialog");
    // Whoever may ask is the one who still signs in with a password.
    expect(dialog.textContent).toContain("프라이머리 오너인 나 말고는");
    expect(api.calls.filter((call) => call.method !== "GET")).toHaveLength(0);
    const confirm = within(dialog).getByRole("button", { name: "끄기" });
    expect(withheld(confirm)).toBe(null);
    await user.click(confirm);
    await screen.findByText(
      "비밀번호 로그인을 껐습니다. 세션 3개를 끊었습니다.",
    );
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      password_login: "emergency_only",
    });
    const area = await section();
    await waitFor(() =>
      expect(area.textContent).toContain("프라이머리 오너만"),
    );
    expect(
      within(area).getByRole("button", { name: "비밀번호 로그인 켜기" }),
    ).toBeDefined();
  });

  test("서버가 비밀번호가 없다고 거절하면 다시 읽어 같은 창에서 만들게 한다", async () => {
    // The password the page read of is gone by the time of the close.
    let answer = read();
    const { api } = renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: () => {
        answer = read(UNREADY);
        return apiError(409, "REVISION_CONFLICT", "no", false, {
          reason_code: "no_password",
        });
      },
    });
    const user = await setupUser();
    await user.click(await closeButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "끄기" }));
    expect(await screen.findByLabelText("새 비밀번호")).toBeDefined();
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === "GET" && call.path === API)
          .length,
      ).toBe(2),
    );
  });

  test("꺼진 비밀번호 로그인은 확인 뒤에 켠다", async () => {
    let answer = read({ password_login: "emergency_only" });
    const { api } = renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: () => {
        answer = read();
        return json(200, { settings: answer.settings, sessions_revoked: 0 });
      },
    });
    const user = await setupUser();
    await user.click(
      within(await section()).getByRole("button", {
        name: "비밀번호 로그인 켜기",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "켜기" }));
    await screen.findByText("비밀번호 로그인을 켰습니다.");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      password_login: "on",
    });
  });

  test("설정을 못 읽으면 그렇게 말하고, 공급자 목록은 그대로 보인다", async () => {
    renderAt(LIST_PAGE, {
      ...routes(read()),
      [`GET ${API}`]: () => apiError(503, "BACKEND_UNAVAILABLE", "down"),
    });
    await screen.findByText("등록한 로그인 서비스가 없습니다.");
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "비밀번호 로그인" }) === null,
      ).toBe(true),
    );
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeDefined();
  });
});

describe("로그인·API 키 유효 기간", () => {
  const lifetimeRow = async (kind: keyof CredentialLifetimes) => {
    await screen.findByRole("heading", { name: "유효 기간" });
    return document.getElementById(kind) as HTMLElement;
  };
  const applyButton = () =>
    screen.findByRole("button", { name: "만료일 없는 키 적용" });
  const nonGets = <T extends { method: string }>(calls: T[]) =>
    calls.filter((call) => call.method !== "GET");
  const waiting: CredentialLifetimeApplyPreview = {
    personal: { count: 2, last_used_at: "2026-12-01T09:00:00.000Z" },
    agent: { count: 1, last_used_at: null },
  };

  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    expect(
      credentialLifetimesResponseSchema.safeParse({ lifetimes: LIFETIMES })
        .success,
    ).toBe(true);
    for (const body of [NOTHING_TO_APPLY, waiting]) {
      expect(credentialLifetimeApplyPreviewSchema.safeParse(body).success).toBe(
        true,
      );
    }
  });

  test("세 종류를 일수로 보이고, 제한 없음은 알약으로 보인다", async () => {
    renderAt(LIST_PAGE, routes(read()));
    const texts = await Promise.all(
      (
        [
          "web_session_max_days",
          "personal_key_max_days",
          "agent_key_max_days",
        ] as const
      ).map(async (kind) => (await lifetimeRow(kind)).textContent),
    );
    expect(texts).toEqual([
      "로그인30일변경",
      "개인 API 키365일변경",
      "에이전트 키제한 없음변경",
    ]);
    const pill = (await lifetimeRow("agent_key_max_days")).querySelector(
      "[data-no-maximum]",
    );
    expect(pill?.textContent).toBe("제한 없음");
    // The danger zone still ends the page.
    const apply = await screen.findByRole("heading", {
      name: "기존 키에 적용",
    });
    expect(
      apply.compareDocumentPosition(await dangerZone()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("변경은 그 종류 하나만 보내고, 제한 없음을 고르면 null을 보낸다", async () => {
    let lifetimes = { ...LIFETIMES };
    const { api } = renderAt(LIST_PAGE, {
      ...routes(read()),
      "GET /v1/credential-lifetimes": () => json(200, { lifetimes }),
      "PATCH /v1/credential-lifetimes": async (request: Request) => {
        lifetimes = { ...lifetimes, ...(await request.json()) };
        return json(200, { lifetimes, receipt_id: crypto.randomUUID() });
      },
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "개인 API 키 유효 기간 변경",
      }),
    );
    let dialog = await screen.findByRole("dialog");
    const days = within(dialog).getByRole("spinbutton", {
      name: "최대 유효 기간(일)",
    });
    expect((days as HTMLInputElement).value).toBe("365");
    await user.clear(days);
    await user.type(days, "120");
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByText("개인 API 키 유효 기간을 저장했습니다.");
    await closedDialog();
    await waitFor(async () =>
      expect((await lifetimeRow("personal_key_max_days")).textContent).toBe(
        "개인 API 키120일변경",
      ),
    );

    await user.click(
      await screen.findByRole("button", {
        name: "로그인 유효 기간 변경",
      }),
    );
    dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toContain("따로 끝이 없습니다");
    await user.click(
      within(dialog).getByRole("checkbox", { name: "제한 없음" }),
    );
    expect(dialog.textContent).toContain("따로 끝이 없습니다");
    // No day count stands beside "no maximum".
    expect(within(dialog).queryByRole("spinbutton") === null).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByText("로그인 유효 기간을 저장했습니다.");
    expect(nonGets(api.calls).map((call) => call.body)).toEqual([
      { personal_key_max_days: 120 },
      { web_session_max_days: null },
    ]);
  });

  test("이미 있는 키 적용은 수와 마지막 사용을 먼저 보이고, 확인한 뒤에만 한 번 보낸다", async () => {
    let preview = waiting;
    const { api } = renderAt(LIST_PAGE, {
      ...routes(read()),
      "GET /v1/credential-lifetimes/existing-keys": () => json(200, preview),
      "POST /v1/credential-lifetimes/existing-keys/apply": () => {
        preview = NOTHING_TO_APPLY;
        return json(200, {
          personal: 2,
          agent: 1,
          expires_at: "2027-01-16T03:00:00.000Z",
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const area = (
      await screen.findByRole("heading", { name: "기존 키에 적용" })
    ).closest("section") as HTMLElement;
    await waitFor(() =>
      expect(area.textContent).toContain("개인 API 키2개 · 마지막 사용"),
    );
    expect(area.textContent).toContain("에이전트 키1개 · 사용 기록 없음");
    expect(area.textContent).not.toContain("운영자");
    expect(area.textContent).toContain("30일 뒤에 만료");
    const user = await setupUser();

    await user.click(await applyButton());
    let dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("만료일 없는 키 3개가");
    expect(nonGets(api.calls)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await closedDialog();
    expect(nonGets(api.calls)).toHaveLength(0);

    await user.click(await applyButton());
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "적용" }));
    await screen.findByText(/^키 3개에 만료를 주었습니다: /);
    expect(nonGets(api.calls).map((call) => call.method)).toEqual(["POST"]);
    // The preview is read again: nothing is left to move.
    await waitFor(async () =>
      expect(withheld(await applyButton())).toBe("만료일 없는 키가 없습니다."),
    );
    // The keyboard lands on the reason, not on the page.
    const reason = (await applyButton()).closest("[data-slot=disabled-reason]");
    await waitFor(() => expect(document.activeElement === reason).toBe(true));
  });

  test("확인 대화상자는 지금부터 30일 뒤의 시각을 만료 예정으로 보인다", async () => {
    renderAt(LIST_PAGE, {
      ...routes(read()),
      "GET /v1/credential-lifetimes/existing-keys": () => json(200, waiting),
    });
    const user = await setupUser();
    const graceEnd = () =>
      formatTimestamp(new Date(Date.now() + 30 * DAY).toISOString(), "ko");
    const before = graceEnd();
    await user.click(await applyButton());
    const dialog = await screen.findByRole("dialog");
    const after = graceEnd();
    // The minute may turn between the two reads; either one is the right one.
    expect(
      [before, after].some((at) => dialog.textContent?.includes(`${at}쯤`)),
    ).toBe(true);
  });

  test("제한 없음인 종류는 적용하지 않는다고 말하고, 옮길 키가 없으면 적용을 막는다", async () => {
    const { api } = renderAt(LIST_PAGE, routes(read()));
    const button = await applyButton();
    expect(withheld(button)).toBe("만료일 없는 키가 없습니다.");
    const area = button.closest("section") as HTMLElement;
    expect(area.textContent).toContain("개인 API 키없음");
    expect(area.textContent).toContain("제한 없음이라 적용하지 않습니다");
    expect(nonGets(api.calls)).toHaveLength(0);
  });
});
