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
const ME = me().user?.id as string;
const OTHER = "019a0000-0000-7000-8000-0000000000b2";
const THIRD = "019a0000-0000-7000-8000-0000000000b3";

const owner = (user_id: string, display_name: string) => ({
  user_id,
  email: `${display_name.toLowerCase()}@example.com`,
  display_name,
});

/**
 * Passwords open, the signed-in owner named, one provider on, and none of
 * its accounts the signed-in owner's.
 */
const read = (
  rest: Partial<LoginSettingsResponse["settings"]> = {},
  candidates = [owner(ME, "Me"), owner(OTHER, "Dana")],
  linked = false,
): LoginSettingsResponse => ({
  settings: {
    password_login: "on",
    emergency_admin: { ...owner(ME, "Me"), eligible: true },
    enabled_providers: 1,
    ...rest,
  },
  emergency_admin_candidates: candidates,
  caller_has_provider_account: linked,
});
const DANA_NAMED = {
  emergency_admin: { ...owner(OTHER, "Dana"), eligible: true },
};
const LOCKED_OUT =
  "아직 끌 수 없습니다. 켜진 로그인 서비스가 내 계정에 연결되어 있지 않아, 끄면 내가 다시 들어올 수 없습니다. 내 계정 > 로그인 수단에서 연결하세요. 로그인 서비스가 확인한 이메일이 내 계정의 이메일과 같으면 그 서비스로 한 번 로그인해도 연결됩니다.";

const LIFETIMES: CredentialLifetimes = {
  web_session_max_days: 30,
  personal_key_max_days: 365,
  agent_key_max_days: null,
  operator_key_max_days: 90,
  org_admin_key_max_days: 90,
};
const NOTHING_TO_APPLY: CredentialLifetimeApplyPreview = {
  personal: { count: 0, last_used_at: null },
  agent: null,
  operator_without_expiry: 0,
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
  "초대받은 사람만 들어오게 하기, 로그인 서비스, 비밀번호 로그인은 프라이머리 오너만 바꿀 수 있습니다";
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

describe("비밀번호 로그인 설정", () => {
  test("프라이머리 오너가 아닌 owner는 읽기만 하고 바꾸는 버튼은 잠긴다", async () => {
    renderAt(LIST_PAGE, {
      ...routes(read({}, undefined, true)),
      "GET /v1/auth/me": () => json(200, coAdminMe()),
    });
    const why = "프라이머리 오너만 바꿀 수 있습니다";
    const change = await within(await section()).findByRole("button", {
      name: "프라이머리 오너 변경",
    });
    expect(withheld(change)).toBe(why);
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
      read({ emergency_admin: null, enabled_providers: 0 }, []),
    ])
      expect(loginSettingsResponseSchema.safeParse(body).success).toBe(true);
  });

  test("누가 비밀번호로 로그인할 수 있는지와 프라이머리 오너을 보인다", async () => {
    renderAt(LIST_PAGE, routes(read()));
    const area = await section();
    expect(area.textContent).toContain("비밀번호가 있는 모든 사람");
    expect(area.textContent).toContain("Me");
    expect(area.textContent).not.toContain("me@example.com");
    expect(within(area).getByText("Me").getAttribute("title")).toBe(
      "me@example.com",
    );
    expect(withheld(await closeButton())).toBe(null);
    expect(
      withheld(
        within(area).getByRole("button", { name: "프라이머리 오너 변경" }),
      ),
    ).toBe(null);
    expect(screen.queryByText(LOCKED_PAGE)).toBeNull();
  });

  test("로그인 설정 쪽 구역들은 목록 부모, 유효 기간 묶음, 비밀번호 묶음 모두 사이 32(768 이상 40)를 적는다", async () => {
    renderAt(LIST_PAGE, routes(read({ password_login: "emergency_only" })));
    const zone = await dangerZone();
    const password = zone.parentElement;
    const lifetime = (
      await screen.findByRole("heading", { name: "로그인·API 키 유효 기간" })
    ).closest("section")?.parentElement;
    const list = password?.parentElement;
    expect(lifetime?.parentElement).toBe(list);
    for (const parent of [password, lifetime, list]) expectSectionsGap(parent);
  });

  test("두 행의 버튼은 서로의 글자를 안 보이게 품어 같은 폭이고, 위험 구역의 끄기는 제 글자 폭이다", async () => {
    renderAt(LIST_PAGE, routes(read({ password_login: "emergency_only" })));
    const area = await section();
    const buttons = [
      within(area).getByRole("button", { name: "비밀번호 로그인 켜기" }),
      within(area).getByRole("button", { name: "프라이머리 오너 변경" }),
    ];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "켜기",
      "변경",
    ]);
    for (const button of buttons)
      expect(
        [
          ...button.querySelectorAll<HTMLElement>(
            "[data-slot=same-width] > [aria-hidden=true]",
          ),
        ].map((ghost) => [ghost.className, ghost.dataset.text]),
      ).toEqual(
        ["켜기", "변경"].map((text) => [
          "invisible before:content-[attr(data-text)]",
          text,
        ]),
      );
    const close = await closeButton();
    expect(close.textContent).toBe("끄기");
    expect(close.querySelector("[data-slot=same-width]") === null).toBe(true);
  });

  test("끄기는 위험 구역의 위험 버튼이고, 켜기와 변경은 위험 구역 밖에 있다", async () => {
    renderAt(LIST_PAGE, routes(read({ password_login: "emergency_only" })));
    const zone = await dangerZone();
    expectStackGap(zone, "var(--werft-space-section)");
    expectSectionsGap(zone.parentElement);
    const area = await section();
    const close = await closeButton();
    expect(close.className.split(" ")).toContain("text-destructive");
    expect(zone.textContent).toContain(
      "프라이머리 오너만 비밀번호를 쓸 수 있게 되고, 다른 비밀번호 로그인은 모두 끊깁니다.",
    );
    expect(area.contains(close)).toBe(false);
    for (const name of ["비밀번호 로그인 켜기", "프라이머리 오너 변경"]) {
      expect(within(area).getByRole("button", { name })).toBeDefined();
      expect(within(zone).queryByRole("button", { name }) === null).toBe(true);
    }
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
    const lapsed = { emergency_admin: { ...owner(ME, "Me"), eligible: false } };
    let answer = read({ password_login: "emergency_only", ...lapsed });
    renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: async (request) => {
        const body = await request.json();
        answer =
          "password_login" in body
            ? read({ ...body, ...lapsed })
            : read(DANA_NAMED);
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
        "프라이머리 오너이 더는 비밀번호로 로그인할 수 없습니다. 다른 오너를 지정하세요.",
      ),
    );
    const reason = (await closeButton()).closest("[data-slot=disabled-reason]");
    await waitFor(() => expect(document.activeElement === reason).toBe(true));
    // The keyboard falls to the page, and a later read lifts the reason
    // (another owner named elsewhere): it is not pulled to 끄기.
    (document.activeElement as HTMLElement).blur();
    answer = read(DANA_NAMED);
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
    const change = within(await section()).getByRole("button", {
      name: "프라이머리 오너 변경",
    });
    change.focus();
    held = null;
    release();
    await within(await section()).findByRole("button", {
      name: "비밀번호 로그인 켜기",
    });
    expect(document.activeElement === change).toBe(true);
  });

  const refusedAhead: Array<[string, LoginSettingsResponse, string]> = [
    [
      "켜진 로그인 서비스가 없으면",
      read({ enabled_providers: 0 }),
      "켜진 로그인 서비스가 없어 끌 수 없습니다. 로그인 서비스를 먼저 켜세요.",
    ],
    [
      "프라이머리 오너이 없으면",
      read({ emergency_admin: null }),
      "프라이머리 오너이 없습니다. 먼저 지정하세요.",
    ],
    [
      "프라이머리 오너이 자격을 잃었으면",
      read({ emergency_admin: { ...owner(ME, "Me"), eligible: false } }),
      "프라이머리 오너이 더는 비밀번호로 로그인할 수 없습니다. 다른 오너를 지정하세요.",
    ],
  ];
  for (const [when, answer, reason] of refusedAhead) {
    test(`${when} 끄기를 누르기 전에 이유와 함께 막는다`, async () => {
      renderAt(LIST_PAGE, routes(answer));
      expect(withheld(await closeButton())).toBe(reason);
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
    // The one asking is the primary owner: their own session stays, and
    // their password is their way back without a provider account.
    expect(dialog.textContent).toContain("프라이머리 오너인 나 말고는");
    expect(dialog.textContent).not.toContain("내 세션도 끊깁니다");
    expect(dialog.textContent).not.toContain(LOCKED_OUT);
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

  test("프라이머리 오너이 아니고 공급자 계정도 없는 소유자는 끌 수 없고, 왜인지와 무엇을 할지 본다", async () => {
    const { api } = renderAt(LIST_PAGE, routes(read(DANA_NAMED)));
    const user = await setupUser();
    await user.click(await closeButton());
    const dialog = await screen.findByRole("dialog");
    // Dana's password is Dana's way back, not the one asking.
    expect(dialog.textContent).toContain("프라이머리 오너 Dana 말고는");
    expect(dialog.textContent).toContain(LOCKED_OUT);
    const confirm = within(dialog).getByRole("button", { name: "끄기" });
    expect(withheld(confirm)).toBe(LOCKED_OUT);
    await user.click(confirm);
    expect(api.calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  test("프라이머리 오너이 아닌 소유자도 공급자 계정이 있으면 끈다", async () => {
    let answer = read(DANA_NAMED, undefined, true);
    const { api } = renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: () => {
        answer = read(
          { ...DANA_NAMED, password_login: "emergency_only" },
          undefined,
          true,
        );
        return json(200, { settings: answer.settings, sessions_revoked: 1 });
      },
    });
    const user = await setupUser();
    await user.click(await closeButton());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toContain(LOCKED_OUT);
    const confirm = within(dialog).getByRole("button", { name: "끄기" });
    expect(withheld(confirm)).toBe(null);
    await user.click(confirm);
    await screen.findByText(
      "비밀번호 로그인을 껐습니다. 세션 1개를 끊었습니다.",
    );
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      password_login: "emergency_only",
    });
  });

  test("프라이머리 오너이 아닌 소유자에게는 자기 세션도 끊길 수 있다고 말하고, 서버의 거절은 같은 이유로 확인을 막는다", async () => {
    // The page read a provider account that is gone by the time of the close.
    let answer = read(DANA_NAMED, undefined, true);
    const { api } = renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: () => {
        answer = read(DANA_NAMED);
        return apiError(409, "REVISION_CONFLICT", "no", false, {
          reason_code: "locks_out_actor",
        });
      },
    });
    const user = await setupUser();
    await user.click(await closeButton());
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("프라이머리 오너 Dana 말고는");
    // Dana's own password sessions are the ones that stay.
    expect(dialog.textContent).toContain(
      "Dana 말고 비밀번호로 로그인한 사람은 모두 로그아웃됩니다",
    );
    expect(dialog.textContent).toContain("내 세션도 끊깁니다");
    const confirm = within(dialog).getByRole("button", { name: "끄기" });
    await user.click(confirm);
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      LOCKED_OUT,
    );
    expect(withheld(confirm)).toBe(LOCKED_OUT);
    // Refused: read again, since the reason is often news.
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === "GET" && call.path === API)
          .length,
      ).toBe(2),
    );
    expect(withheld(confirm)).toBe(LOCKED_OUT);
  });

  test("거절 뒤 다시 읽은 설정에 공급자 계정이 있으면 확인을 다시 누를 수 있다", async () => {
    const answer = read(DANA_NAMED, undefined, true);
    let refused = false;
    const { api } = renderAt(LIST_PAGE, {
      ...routes(answer),
      [`PATCH ${API}`]: () => {
        if (refused)
          return json(200, { settings: answer.settings, sessions_revoked: 0 });
        refused = true;
        return apiError(409, "REVISION_CONFLICT", "no", false, {
          reason_code: "locks_out_actor",
        });
      },
    });
    const user = await setupUser();
    await user.click(await closeButton());
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "끄기" });
    await user.click(confirm);
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === "GET" && call.path === API)
          .length,
      ).toBe(2),
    );
    // The read after the refusal answers for itself: linked meanwhile.
    await waitFor(() => expect(withheld(confirm)).toBe(null));
    expect(dialog.textContent).not.toContain(LOCKED_OUT);
    await user.click(confirm);
    await waitFor(() =>
      expect(api.calls.filter((call) => call.method === "PATCH")).toHaveLength(
        2,
      ),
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

  test("프라이머리 오너은 지정할 수 있는 다른 소유자 가운데서 바꾸고, 포커스는 연 버튼으로 돌아온다", async () => {
    let answer = read({}, [
      owner(ME, "Me"),
      owner(OTHER, "Dana"),
      owner(THIRD, "Eli"),
    ]);
    const { api } = renderAt(LIST_PAGE, {
      ...routes(answer),
      [`GET ${API}`]: () => json(200, answer),
      [`PATCH ${API}`]: () => {
        answer = read(
          { emergency_admin: { ...owner(THIRD, "Eli"), eligible: true } },
          answer.emergency_admin_candidates,
        );
        return json(200, { settings: answer.settings, sessions_revoked: 0 });
      },
    });
    const user = await setupUser();
    const change = within(await section()).getByRole("button", {
      name: "프라이머리 오너 변경",
    });
    await user.click(change);
    const dialog = await screen.findByRole("dialog");
    const select = within(dialog).getByRole("combobox", { name: "오너" });
    // The one named now is not an option: naming them changes nothing.
    expect(
      [...select.querySelectorAll("option")].map(
        (option) => option.textContent,
      ),
    ).toEqual(["Dana (dana@example.com)", "Eli (eli@example.com)"]);
    expect(dialog.textContent).not.toContain("세션은 끊깁니다");
    await user.selectOptions(select, THIRD);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await closedDialog();
    await screen.findByText("프라이머리 오너을 바꿨습니다: Eli");
    expect(api.calls.find((call) => call.method === "PATCH")?.body).toEqual({
      emergency_admin_user_id: THIRD,
    });
    expect(document.activeElement === change).toBe(true);
    await waitFor(async () =>
      expect(
        within(await section())
          .getByText("Eli")
          .getAttribute("title"),
      ).toBe("eli@example.com"),
    );
  });

  test("꺼진 동안 프라이머리 오너을 바꾸면 지금 프라이머리 오너의 세션이 끊긴다고 말한다", async () => {
    renderAt(LIST_PAGE, routes(read({ password_login: "emergency_only" })));
    const user = await setupUser();
    await user.click(
      within(await section()).getByRole("button", {
        name: "프라이머리 오너 변경",
      }),
    );
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "지금 프라이머리 오너의 비밀번호 세션은 끊깁니다",
    );
  });

  test("지정할 다른 소유자가 없으면 변경을 이유와 함께 막고, 자격을 잃은 프라이머리 오너은 그렇게 표시한다", async () => {
    renderAt(
      LIST_PAGE,
      routes(
        read({ emergency_admin: { ...owner(ME, "Me"), eligible: false } }, []),
      ),
    );
    const area = await section();
    expect(area.textContent).toContain("비밀번호로 로그인할 수 없음");
    expect(
      withheld(
        within(area).getByRole("button", { name: "프라이머리 오너 변경" }),
      ),
    ).toBe(
      "지정할 수 있는 다른 오너가 없습니다. 켜져 있고 비밀번호가 있는 오너만 지정할 수 있습니다.",
    );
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
    await screen.findByRole("heading", { name: "로그인·API 키 유효 기간" });
    return document.querySelector(`[data-lifetime=${kind}]`) as HTMLElement;
  };
  const applyButton = () =>
    screen.findByRole("button", { name: "만료일 없는 키에 적용" });
  const nonGets = <T extends { method: string }>(calls: T[]) =>
    calls.filter((call) => call.method !== "GET");
  const waiting: CredentialLifetimeApplyPreview = {
    personal: { count: 2, last_used_at: "2026-12-01T09:00:00.000Z" },
    agent: { count: 1, last_used_at: null },
    operator_without_expiry: 4,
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

  test("네 종류를 일수로 보이고, 제한 없음은 알약으로 보인다", async () => {
    renderAt(LIST_PAGE, routes(read()));
    const texts = await Promise.all(
      (
        [
          "web_session_max_days",
          "personal_key_max_days",
          "agent_key_max_days",
          "org_admin_key_max_days",
        ] as const
      ).map(async (kind) => (await lifetimeRow(kind)).textContent),
    );
    expect(texts).toEqual([
      "로그인30일변경",
      "개인 API 키365일변경",
      "에이전트 키제한 없음변경",
      "조직 API 키(아직 발급 안 됨)90일변경",
    ]);
    // No operator key is issued any more, so its maximum is no row.
    expect(document.querySelectorAll("[data-lifetime]")).toHaveLength(4);
    const pill = (await lifetimeRow("agent_key_max_days")).querySelector(
      "[data-no-maximum]",
    );
    expect(pill?.textContent).toBe("제한 없음");
    // The danger zone still ends the page.
    const apply = await screen.findByRole("heading", {
      name: "이미 있는 키에도 적용",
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
      name: "가장 긴 유효 기간(일)",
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
    expect(within(dialog).queryByRole("spinbutton")).toBe(null);
    await user.click(within(dialog).getByRole("button", { name: "저장" }));
    await screen.findByText("로그인 유효 기간을 저장했습니다.");
    expect(nonGets(api.calls).map((call) => call.body)).toEqual([
      { personal_key_max_days: 120 },
      { web_session_max_days: null },
    ]);
  });

  test("조직 API 키에는 제한 없음을 고를 수 없다", async () => {
    renderAt(LIST_PAGE, routes(read()));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", {
        name: "조직 API 키(아직 발급 안 됨) 유효 기간 변경",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("checkbox")).toBe(null);
    expect(dialog.textContent).toContain(
      "조직 API 키는 제한 없음을 고를 수 없습니다.",
    );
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
      await screen.findByRole("heading", { name: "이미 있는 키에도 적용" })
    ).closest("section") as HTMLElement;
    await waitFor(() =>
      expect(area.textContent).toContain("만료일 없는 키 2개"),
    );
    expect(area.textContent).toContain("만료일 없는 키 1개 · 쓴 기록 없음");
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
    expect(area.textContent).toContain("만료일 없는 키 없음");
    expect(area.textContent).toContain("제한 없음이라 적용하지 않습니다");
    expect(nonGets(api.calls)).toHaveLength(0);
  });
});
