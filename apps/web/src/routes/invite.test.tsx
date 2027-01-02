import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { appHarness, comeBack } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor } = await appHarness();

const TOKEN = "t".repeat(43);
const SECRET = "correct horse battery";
const signedOut = () =>
  apiError(401, "UNAUTHORIZED", "Authentication is required");

type Account = "있음" | "처음";

async function accept(account: Account = "있음", password = SECRET, name = "") {
  const user = await setupUser();
  await user.click(
    await screen.findByRole("button", {
      name: account === "있음" ? "네, 계정이 있습니다" : "아니요, 처음입니다",
    }),
  );
  await user.type(await screen.findByLabelText("비밀번호"), password);
  if (name) await user.type(screen.getByLabelText("이름"), name);
  await user.click(screen.getByRole("button", { name: "초대 수락" }));
  return user;
}

const acceptCalls = (api: {
  calls: readonly { path: string; body?: unknown }[];
}) => api.calls.filter((c) => c.path === "/v1/invites/accept");

describe("초대 수락", () => {
  test.each([
    [
      "ko",
      "Acme에 초대받았습니다",
      "초대받은 이메일: k***@example.com",
      "네, 계정이 있습니다",
    ],
    [
      "en",
      "You are invited to Acme",
      "Invited email: k***@example.com",
      "Yes, I have an account",
    ],
    [
      "ja",
      "Acme に招待されました",
      "招待されたメールアドレス: k***@example.com",
      "はい、アカウントがあります",
    ],
  ] as const)(
    "수락하기 전에 어느 워크스페이스의 누구 앞 초대인지 보이고, 아무것도 쓰지 않는다 (%s)",
    async (locale, title, forWhom, yes) => {
      const { api } = renderAt(
        `/invite#token=${TOKEN}`,
        { "GET /v1/auth/me": signedOut },
        locale,
      );
      expect(
        await screen.findByRole("heading", { level: 1, name: title }),
      ).toBeDefined();
      expect(document.body.textContent).toContain(forWhom);
      expect(acceptCalls(api)).toHaveLength(0);
      // The step that accepts says it too.
      const user = await setupUser();
      await user.click(screen.getByRole("button", { name: yes }));
      await waitFor(() =>
        expect(document.querySelector("input[type=password]")).not.toBeNull(),
      );
      expect(document.body.textContent).toContain(forWhom);
    },
  );

  test("처음이면 비밀번호와 이름을 넣어 수락하고, 수락하면 워크스페이스로 들어간다", async () => {
    let accepted = false;
    const { api, history } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": () => (accepted ? json(200, me()) : signedOut()),
      "POST /v1/invites/accept": () => {
        accepted = true;
        return json(200, {
          user_id: me().user?.id,
          workspace: me().workspace,
          role: "member",
        });
      },
    });
    await accept("처음", SECRET, "Newcomer");
    expect(await screen.findByRole("heading", { name: "현황" })).toBeDefined();
    expect(history.location.pathname).toBe("/");
    const call = api.calls.find((c) => c.path === "/v1/invites/accept");
    expect(call?.body).toEqual({
      token: TOKEN,
      password: SECRET,
      display_name: "Newcomer",
    });
    expect(call?.headers.get("x-requested-with")).toBe("werft-web");
  });

  test("계정이 있으면 이름을 묻지 않고, 비밀번호만 보낸다", async () => {
    const { api } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/accept": () => apiError(410, "INVITE_EXPIRED", "gone"),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "네, 계정이 있습니다" }),
    );
    expect(
      (await screen.findByLabelText("비밀번호")).getAttribute("autocomplete"),
    ).toBe("current-password");
    expect(screen.queryByLabelText("이름")).toBeNull();
    await user.type(screen.getByLabelText("비밀번호"), SECRET);
    await user.click(screen.getByRole("button", { name: "초대 수락" }));
    await screen.findByText("쓸 수 없는 초대 링크입니다");
    expect(acceptCalls(api)[0]?.body).toEqual({
      token: TOKEN,
      password: SECRET,
    });
  });

  test("처음이어도 이름을 비우거나 공백만 넣으면 보내지 않는다", async () => {
    const { api } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/accept": () => apiError(410, "INVITE_EXPIRED", "gone"),
    });
    await accept("처음", SECRET, "   ");
    await screen.findByText("쓸 수 없는 초대 링크입니다");
    expect(acceptCalls(api)[0]?.body).toEqual({
      token: TOKEN,
      password: SECRET,
    });
  });

  test("처음이면 이름 칸이 비밀번호 칸보다 먼저 나온다", async () => {
    renderAt(`/invite#token=${TOKEN}`, { "GET /v1/auth/me": signedOut });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "아니요, 처음입니다" }),
    );
    const name = await screen.findByLabelText("이름");
    const secret = screen.getByLabelText("비밀번호");
    expect(
      name.compareDocumentPosition(secret) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("단계가 URL에 남고, 이전으로 돌아가 계정 종류를 다시 고를 수 있다", async () => {
    const { history } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "아니요, 처음입니다" }),
    );
    await screen.findByLabelText("이름");
    expect(history.location.search).toContain("accept.step=password");
    await user.click(screen.getByRole("button", { name: "이전" }));
    expect(
      await screen.findByRole("button", { name: "네, 계정이 있습니다" }),
    ).toBeDefined();
    expect(history.location.pathname).toBe("/invite");
    expect(history.location.hash).toBe(`#token=${TOKEN}`);
  });

  test("비밀번호는 단계 기록(history.state)에 남지 않는다", async () => {
    const { history } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "아니요, 처음입니다" }),
    );
    await user.type(await screen.findByLabelText("비밀번호"), SECRET);
    await user.type(screen.getByLabelText("이름"), "Newcomer");
    expect(JSON.stringify(history.location.state)).toContain('"new"');
    expect(JSON.stringify(history.location.state)).not.toContain(SECRET);
    expect(JSON.stringify(history.location.state)).not.toContain("Newcomer");
  });
});

describe("입력 검증(W24 규약)", () => {
  test("빈 비밀번호와 너무 긴 이름은 서버에 묻지 않고 각 칸에 이유를 붙인다", async () => {
    const { api } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "아니요, 처음입니다" }),
    );
    const name = (await screen.findByLabelText("이름")) as HTMLInputElement;
    // The maxLength attribute stops typing, not a pasted or scripted value.
    name.removeAttribute("maxlength");
    await user.type(name, "a".repeat(65));
    await user.click(screen.getByRole("button", { name: "초대 수락" }));
    const password = screen.getByLabelText("비밀번호");
    await waitFor(() =>
      expect(password.getAttribute("aria-invalid")).toBe("true"),
    );
    const describedBy = (input: HTMLElement) =>
      (input.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(describedBy(password)).toContain("12자 이상 입력하세요.");
    expect(describedBy(name)).toContain("64자 이하로 입력하세요.");
    expect(acceptCalls(api)).toHaveLength(0);
  });

  test("틀린 비밀번호(401)는 폼 위 한 줄로 보이고 로그인 화면으로 튕기지 않는다", async () => {
    const { history } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/accept": () =>
        apiError(401, "UNAUTHORIZED", "Invite token or password is invalid"),
    });
    await accept("있음", "wrong password!!");
    const alerts = await screen.findAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain(
      "로그인 화면에서 그 방법으로 로그인하세요",
    );
    expect(alerts[0]?.textContent).not.toContain("활성화");
    expect(history.location.pathname).toBe("/invite");
    expect(history.location.hash).toBe(`#token=${TOKEN}`);
    expect(screen.getByRole("button", { name: "초대 수락" })).toBeDefined();
  });

  test("그 밖의 서버 400은 서버 문구 대신 화면의 한 줄로 보인다", async () => {
    renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/accept": () =>
        apiError(400, "BAD_REQUEST", "body.password: too small"),
    });
    await accept();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("body.password");
  });
});

describe("쓸 수 없는 초대", () => {
  const gone = () =>
    apiError(410, "INVITE_EXPIRED", "This invite cannot be used");
  const ENDED =
    "만료되었거나, 거두었거나, 이미 쓴 링크일 수 있습니다. 이미 가입했다면 로그인하고, 아니면 초대한 사람에게 새 링크를 요청하세요.";

  for (const [who, viewer] of [
    ["로그인하지 않은", signedOut],
    ["로그인한", () => json(200, me())],
  ] as const)
    test(`${who} 사람이 쓸 수 없는 링크를 열면 처음부터 한 가지 안내와 로그인 화면으로 가는 길만 보인다`, async () => {
      const { api } = renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": viewer,
        "POST /v1/invites/check": gone,
      });
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        `쓸 수 없는 초대 링크입니다${ENDED}로그인 화면으로`,
      );
      expect(screen.queryAllByRole("button")).toHaveLength(0);
      expect(
        screen
          .getByRole("link", { name: "로그인 화면으로" })
          .getAttribute("href"),
      ).toBe("/login");
      expect(acceptCalls(api)).toHaveLength(0);
    });

  for (const [status, code] of [
    [410, "INVITE_EXPIRED"],
    [409, "INVITE_USED"],
  ] as const)
    test(`수락하는 사이에 쓸 수 없게 된 초대(${code})도 같은 안내를 본다`, async () => {
      const { history } = renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        "POST /v1/invites/accept": () => apiError(status, code, "not live"),
      });
      const user = await accept();
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(ENDED);
      expect(screen.queryByRole("button", { name: "초대 수락" })).toBeNull();
      await user.click(screen.getByRole("link", { name: "로그인 화면으로" }));
      await waitFor(() => expect(history.location.pathname).toBe("/login"));
    });

  test("잘리거나 지어낸 링크는 서버에 묻지 않고 같은 안내를 본다", async () => {
    const { api } = renderAt(`/invite#token=${"t".repeat(10)}`, {
      "GET /v1/auth/me": signedOut,
    });
    expect((await screen.findByRole("alert")).textContent).toContain(ENDED);
    expect(api.calls.some((c) => c.path.startsWith("/v1/invites/"))).toBe(
      false,
    );
  });

  test("확인하지 못하면 쓸 수 없다고 하지 않고, 다시 물을 수 있다", async () => {
    let down = true;
    renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/check": () =>
        down
          ? apiError(503, "BACKEND_UNAVAILABLE", "storage down")
          : json(200, { workspace_name: "Acme", email_hint: "k***@a.test" }),
    });
    const user = await setupUser();
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(screen.queryByText("쓸 수 없는 초대 링크입니다")).toBeNull();
    down = false;
    await user.click(retry);
    expect(
      await screen.findByText("초대받은 이메일: k***@a.test"),
    ).toBeDefined();
  });

  test("다른 초대 링크로 옮기면 앞 초대의 결과를 들고 가지 않는다", async () => {
    const { history } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/accept": () =>
        apiError(410, "INVITE_EXPIRED", "This invite was revoked"),
    });
    await accept();
    await screen.findByRole("alert");
    history.push(`/invite#token=${"u".repeat(43)}`);
    expect(
      await screen.findByRole("button", { name: "네, 계정이 있습니다" }),
    ).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test.each([
    ["ko", "초대한 사람에게 새 링크를 요청하세요."],
    ["en", "ask whoever invited you for a new link."],
    ["ja", "招待した人に新しいリンクを依頼してください。"],
  ] as const)(
    "옛 모양의 링크는 새 링크를 받으라고 하고, 그 값은 어디에도 남지 않는다 (%s)",
    async (locale, guidance) => {
      const old = ["", "invite", TOKEN].join("/");
      const { api, history } = renderAt(
        old,
        { "GET /v1/auth/me": signedOut },
        locale,
      );
      expect((await screen.findByRole("alert")).textContent).toContain(
        guidance,
      );
      expect(history.location.href).toBe("/invite");
      expect(JSON.stringify(api.calls)).not.toContain(TOKEN);
      expect(document.body.innerHTML).not.toContain(TOKEN);
    },
  );

  test("토큰이 없는 주소도 같은 안내를 본다", async () => {
    renderAt("/invite", { "GET /v1/auth/me": signedOut });
    expect((await screen.findByRole("alert")).textContent).toContain(ENDED);
  });
});

describe("invite token", () => {
  const logged: string[] = [];
  const originals = { ...console };
  beforeEach(() => {
    logged.length = 0;
    for (const level of ["log", "info", "warn", "error", "debug"] as const)
      console[level] = (...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      };
  });
  afterEach(() => {
    Object.assign(console, originals);
  });

  for (const [status, code] of [
    [410, "INVITE_EXPIRED"],
    [409, "INVITE_USED"],
    [401, "UNAUTHORIZED"],
    [400, "BAD_REQUEST"],
    [500, "INTERNAL"],
  ] as const) {
    test(`${status} ${code}에서도 로그와 화면 문구에 나오지 않는다`, async () => {
      renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        "POST /v1/invites/accept": () =>
          apiError(status, code, `rejected ${TOKEN}`),
      });
      await accept();
      await screen.findAllByRole("alert");
      expect(document.body.textContent).not.toContain(TOKEN);
      expect(logged.join("\n")).not.toContain(TOKEN);
    });
  }
});

describe("이미 로그인한 사람", () => {
  test("누구 앞으로 온 초대인지 알리고, 로그아웃하면 수락할 수 있다", async () => {
    let signedIn = true;
    const { api } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": () => (signedIn ? json(200, me()) : signedOut()),
      "POST /v1/auth/logout": () => {
        signedIn = false;
        return new Response(null, { status: 204 });
      },
    });
    expect(
      await screen.findByText("다른 사람의 초대일 수 있습니다"),
    ).toBeDefined();
    expect(
      screen.getByText(
        "지금 owner@example.com 계정으로 로그인되어 있습니다. 이 초대는 k***@example.com 앞으로 온 것입니다. 본인의 이메일이 맞으면 로그아웃하고 수락하세요.",
      ),
    ).toBeDefined();
    expect(screen.queryByLabelText("비밀번호")).toBeNull();
    // What was typed by whoever leaves does not wait for who comes next.
    sessionStorage.setItem("werft.draft/of-who-leaves", "쓰던 글");
    const user = await setupUser();
    await user.click(
      screen.getByRole("button", { name: "로그아웃하고 다른 계정으로 수락" }),
    );
    expect(
      await screen.findByRole("button", { name: "네, 계정이 있습니다" }),
    ).toBeDefined();
    expect(sessionStorage.getItem("werft.draft/of-who-leaves")).toBeNull();
    expect(api.calls.some((c) => c.path === "/v1/invites/accept")).toBe(false);
  });
});

describe("단계 이동", () => {
  test("단계를 옮길 때마다 포커스가 그 단계의 제목으로 간다", async () => {
    renderAt(`/invite#token=${TOKEN}`, { "GET /v1/auth/me": signedOut });
    const user = await setupUser();
    const focusedHeading = (name: string) =>
      waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("heading", { level: 2, name }),
        ),
      );

    const newcomer = await screen.findByRole("button", {
      name: "아니요, 처음입니다",
    });
    // Arriving on the first step leaves focus where the page put it.
    expect(document.activeElement?.tagName).not.toBe("H2");
    await user.click(newcomer);
    await focusedHeading("새 계정으로 수락");
    await user.click(screen.getByRole("button", { name: "이전" }));
    const { ko } = await import("../i18n/ko.ts");
    await focusedHeading(ko["invite.account.question"]);
    await user.click(
      screen.getByRole("button", { name: "네, 계정이 있습니다" }),
    );
    await focusedHeading("기존 계정으로 수락");
  });
});

describe("비밀번호 보존 범위", () => {
  const cachedPassword = (services: { queryClient: QueryClient }) =>
    services.queryClient
      .getMutationCache()
      .getAll()
      .some((m) => JSON.stringify(m.state).includes(SECRET));

  test("틀린 비밀번호(401) 뒤 MutationCache에 비밀번호가 남지 않는다", async () => {
    const { api, services } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/accept": () =>
        apiError(401, "UNAUTHORIZED", "Invite token or password is invalid"),
    });
    await accept();
    await screen.findByRole("alert");
    expect(acceptCalls(api)).toHaveLength(1);
    await waitFor(() => expect(cachedPassword(services)).toBe(false));
    expect(screen.getByRole("button", { name: "초대 수락" })).toBeDefined();
  });

  test("쓸 수 없는 초대(410) 뒤에도 남지 않고, 안내는 그대로 보인다", async () => {
    const { services } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": signedOut,
      "POST /v1/invites/accept": () =>
        apiError(410, "INVITE_EXPIRED", "This invite was revoked"),
    });
    await accept();
    await screen.findByText("쓸 수 없는 초대 링크입니다");
    await waitFor(() => expect(cachedPassword(services)).toBe(false));
  });
});

describe("공급자 계정으로 가입", () => {
  const KEYCLOAK = {
    id: "0d6a3f1c-2b7e-4c58-9a1d-6e5f4a3b2c1d",
    display_name: "Keycloak",
  };
  const OKTA = {
    id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
    display_name: "Okta",
  };
  const START = `/v1/auth/providers/${KEYCLOAK.id}/invite/start`;
  const AUTHORIZE = "https://idp.example.test/authorize?state=s1";
  const on = (...providers: (typeof KEYCLOAK)[]) => ({
    "GET /v1/auth/me": signedOut,
    "GET /v1/auth/login-methods": () =>
      json(200, { password: "on", providers }),
  });
  const join = async () => {
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "Keycloak 계정으로 가입" }),
    );
  };
  const LEAVING = "로그인 화면으로 이동하는 중…";
  const choices = () =>
    screen.queryByRole("region", { name: "비밀번호 없이 가입" });
  // A count, not `toBeNull()` on an element: that passes on one that is there.
  const shown = () =>
    screen.queryAllByRole("region", { name: "비밀번호 없이 가입" }).length +
    screen.queryAllByRole("button", { name: /계정으로 가입$/ }).length;

  test("켜진 공급자마다 버튼이 있고, 누르면 초대를 그 흐름에 묶은 뒤 공급자 화면으로 간다", async () => {
    sessionStorage.setItem("ap.postLoginPath", "/members");
    const { api, left, services } = renderAt(`/invite#token=${TOKEN}`, {
      ...on(KEYCLOAK, OKTA),
      [`POST ${START}`]: () => json(200, { authorization_url: AUTHORIZE }),
    });
    await screen.findByRole("button", { name: "Keycloak 계정으로 가입" });
    expect(
      [...(choices()?.querySelectorAll("button") ?? [])].map(
        (button) => button.textContent,
      ),
    ).toEqual(["Keycloak 계정으로 가입", "Okta 계정으로 가입"]);
    await join();
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
    const starts = api.calls.filter((c) => c.path.endsWith("/invite/start"));
    expect(starts.map((c) => c.path)).toEqual([START]);
    expect(starts[0]?.body).toEqual({ invite_token: TOKEN });
    expect(starts[0]?.headers.get("x-requested-with")).toBe("werft-web");
    // The invite is not accepted here: the callback spends it.
    expect(acceptCalls(api)).toHaveLength(0);
    // Where an earlier sign-in of the tab meant to go is not for a new member.
    expect(sessionStorage.getItem("ap.postLoginPath")).toBeNull();
    // What the page keeps of the request names the provider, not the invite.
    expect(
      services.queryClient
        .getMutationCache()
        .getAll()
        .some((m) => JSON.stringify(m.state).includes(TOKEN)),
    ).toBe(false);
    // A refused callback is told by this that it was joining; not the invite.
    expect(sessionStorage.getItem("ap.inviteFlow")).toBe("s1");
  });

  test("떠나는 동안에는 다시 시작하지 못하고, 뒤로 돌아오면 다시 할 수 있다", async () => {
    const { api, left } = renderAt(`/invite#token=${TOKEN}`, {
      ...on(KEYCLOAK, OKTA),
      [`POST ${START}`]: () => json(200, { authorization_url: AUTHORIZE }),
    });
    const user = await setupUser();
    const held = () =>
      [
        "Keycloak 계정으로 가입",
        "Okta 계정으로 가입",
        LEAVING,
        "아니요, 처음입니다",
      ].map((name) =>
        screen
          .queryAllByRole("button", { name })
          .map((button) => button.matches(":disabled, [aria-disabled]")),
      );
    const starts = () =>
      api.calls.filter((c) => c.path.endsWith("/invite/start")).length;
    await join();
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
    // The page is still here while the provider's loads: a second start
    // would replace the flow the browser is on its way to.
    expect(held()).toEqual([[], [true], [true], [true]]);
    await user.click(screen.getByRole("button", { name: LEAVING }));
    await user.click(
      screen.getByRole("button", { name: "Okta 계정으로 가입" }),
    );
    expect(starts()).toBe(1);
    // Back from the provider's page restores this one as it was left.
    comeBack();
    await waitFor(() =>
      expect(held()).toEqual([[false], [false], [], [false]]),
    );
    await join();
    await waitFor(() => expect(starts()).toBe(2));
  });

  test("시작 요청이 나가 있는 동안 다른 단계로 갔다 와도 두 번째 시작은 없다", async () => {
    let answer: (response: Response) => void = () => {};
    const { api, left, history } = renderAt(`/invite#token=${TOKEN}`, {
      ...on(KEYCLOAK),
      [`POST ${START}`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const user = await setupUser();
    const starts = () =>
      api.calls.filter((c) => c.path.endsWith("/invite/start")).length;
    const fresh = () =>
      screen.findByRole("button", { name: "아니요, 처음입니다" });
    // The password step was visited, so the browser can go forward to it.
    await user.click(await fresh());
    await screen.findByLabelText("비밀번호");
    history.back();
    await join();
    await waitFor(() => expect(starts()).toBe(1));
    // The page is on its way to a provider: the password steps wait too.
    expect((await fresh()).hasAttribute("disabled")).toBe(true);
    await user.click(await fresh());
    expect(screen.queryAllByLabelText("비밀번호")).toHaveLength(0);
    // A step reached another way (the browser's forward) and left again
    // finds the start still out: it is the flow's, not the step's.
    history.forward();
    await screen.findByLabelText("비밀번호");
    expect(shown()).toBe(0);
    history.back();
    const again = await screen.findByRole("button", { name: LEAVING });
    expect(again.matches(":disabled, [aria-disabled]")).toBe(true);
    await user.click(again);
    expect(starts()).toBe(1);
    answer(json(200, { authorization_url: AUTHORIZE }));
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
  });

  for (const [name, methods] of [
    [
      "켜진 공급자가 없으면",
      () => json(200, { password: "on", providers: [] }),
    ],
    [
      "목록을 못 읽으면",
      () => apiError(503, "BACKEND_UNAVAILABLE", "storage down"),
    ],
  ] as const) {
    test(`${name} 비밀번호 단계만 있다`, async () => {
      const { api, services } = renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        "GET /v1/auth/login-methods": methods,
      });
      await screen.findByRole("button", { name: "아니요, 처음입니다" });
      // Not before the answer: nothing is there while the list is out either.
      await waitFor(() => {
        expect(api.calls.some((c) => c.path === "/v1/auth/login-methods")).toBe(
          true,
        );
        expect(services.queryClient.isFetching()).toBe(0);
      });
      expect(shown()).toBe(0);
    });
  }

  for (const [status, code] of [
    [410, "INVITE_EXPIRED"],
    [409, "INVITE_USED"],
  ] as const) {
    test(`살아 있지 않은 초대(${code})는 비밀번호 수락과 같은 안내를 보여 주고 어디로도 가지 않는다`, async () => {
      const { left } = renderAt(`/invite#token=${TOKEN}`, {
        ...on(KEYCLOAK),
        [`POST ${START}`]: () => apiError(status, code, "not live"),
      });
      await join();
      await screen.findByText("쓸 수 없는 초대 링크입니다");
      expect(shown()).toBe(0);
      expect(left).toEqual([]);
      expect(
        screen
          .getByRole("link", { name: "로그인 화면으로" })
          .getAttribute("href"),
      ).toBe("/login");
    });
  }

  test("그 밖의 거절은 까닭을 말하고 두 길을 그대로 둔다", async () => {
    const { left } = renderAt(`/invite#token=${TOKEN}`, {
      ...on(KEYCLOAK),
      [`POST ${START}`]: () =>
        apiError(503, "BACKEND_UNAVAILABLE", "CONSOLE_ORIGIN is not set"),
    });
    await join();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "서버가 응답하지 않습니다 — 잠시 뒤 다시 시도하세요.",
    );
    expect(left).toEqual([]);
    expect(
      screen.getByRole("button", { name: "아니요, 처음입니다" }),
    ).toBeDefined();
    expect(
      screen
        .getByRole("button", { name: "Keycloak 계정으로 가입" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  test("비밀번호 단계로 넘어가면 공급자 버튼은 없다", async () => {
    renderAt(`/invite#token=${TOKEN}`, on(KEYCLOAK));
    const user = await setupUser();
    await screen.findByRole("button", { name: "Keycloak 계정으로 가입" });
    await user.click(
      screen.getByRole("button", { name: "아니요, 처음입니다" }),
    );
    await screen.findByLabelText("비밀번호");
    expect(shown()).toBe(0);
  });

  describe("비밀번호 로그인을 닫은 설치", () => {
    const closed = (...providers: (typeof KEYCLOAK)[]) => ({
      "GET /v1/auth/me": signedOut,
      "GET /v1/auth/login-methods": () =>
        json(200, { password: "emergency_only", providers }),
    });
    const CLOSED = () =>
      apiError(403, "FORBIDDEN", "Password sign-in is closed", false, {
        reason_code: "password_login_closed",
      });
    const passwordSteps = () =>
      screen.queryAllByRole("button", { name: "아니요, 처음입니다" }).length +
      screen.queryAllByRole("button", { name: "네, 계정이 있습니다" }).length +
      screen.queryAllByLabelText("비밀번호").length +
      screen.queryAllByText("또는").length;
    const TITLE = "로그인 서비스의 계정으로 가입";
    const headings = () =>
      screen.queryAllByRole("heading", { level: 2, name: TITLE }).length;
    // The heading has the keyboard, and what is read after it is the reason.
    const handedOn = () =>
      waitFor(() => {
        const title = screen.getByRole("heading", { level: 2, name: TITLE });
        expect(document.activeElement === title).toBe(true);
        expect(
          document.getElementById(title.getAttribute("aria-describedby") ?? "")
            ?.textContent,
        ).toContain("이 설치는 비밀번호 로그인을 꺼 두어");
      });

    test("비밀번호 단계 없이 공급자 버튼만 보이고, 누르면 그 공급자로 가입을 시작한다", async () => {
      const { api, left } = renderAt(`/invite#token=${TOKEN}`, {
        ...closed(KEYCLOAK, OKTA),
        [`POST ${START}`]: () => json(200, { authorization_url: AUTHORIZE }),
      });
      await screen.findByRole("button", { name: "Keycloak 계정으로 가입" });
      expect(
        screen.getByText(/이 설치는 비밀번호 로그인을 꺼 두어/),
      ).toBeDefined();
      expect(passwordSteps()).toBe(0);
      // Nobody was in the steps: the page keeps focus where it was.
      expect(headings()).toBe(1);
      expect(document.activeElement?.tagName).not.toBe("H2");
      expect(
        [...(choices()?.querySelectorAll("button") ?? [])].map(
          (button) => button.textContent,
        ),
      ).toEqual(["Keycloak 계정으로 가입", "Okta 계정으로 가입"]);
      await join();
      await waitFor(() => expect(left).toEqual([AUTHORIZE]));
      expect(acceptCalls(api)).toHaveLength(0);
    });

    test("닫힌 것을 모르고 보낸 비밀번호가 거절되면 다시 읽고, 비밀번호 단계가 공급자 버튼에 자리를 내준다", async () => {
      let answers = 0;
      const { api } = renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        // Open when the page read it; closed by the time the password went.
        "GET /v1/auth/login-methods": () =>
          json(200, {
            password: answers++ === 0 ? "on" : "emergency_only",
            providers: [KEYCLOAK],
          }),
        "POST /v1/invites/accept": CLOSED,
      });
      await accept("있음", "wrong password!!");
      await screen.findByText(/이 설치는 비밀번호 로그인을 꺼 두어/);
      expect(acceptCalls(api)).toHaveLength(1);
      expect(passwordSteps()).toBe(0);
      await handedOn();
      expect(
        screen.queryAllByRole("button", { name: "Keycloak 계정으로 가입" }),
      ).toHaveLength(1);
    });

    test("답이 늦게 와 비밀번호를 쓰던 사람 밑에서 바뀌면, 제목이 포커스를 받고 까닭이 함께 읽힌다", async () => {
      let answer: (response: Response) => void = () => {};
      const { api } = renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        "GET /v1/auth/login-methods": () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "아니요, 처음입니다" }),
      );
      const field = await screen.findByLabelText("비밀번호");
      await user.type(field, "half typed");
      expect(document.activeElement === field).toBe(true);
      answer(json(200, { password: "emergency_only", providers: [KEYCLOAK] }));
      await handedOn();
      expect(passwordSteps()).toBe(0);
      // Nothing was sent, and what was typed went with the field.
      expect(acceptCalls(api)).toHaveLength(0);
      expect(document.body.innerHTML.includes("half typed")).toBe(false);
    });

    test("닫혔는데 목록에 공급자가 없으면 그렇게 말하고, 다시 읽을 수 있다", async () => {
      let reads = 0;
      renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        // Read a moment behind the switch: the provider is in the next read.
        "GET /v1/auth/login-methods": () =>
          json(200, {
            password: "emergency_only",
            providers: reads++ === 0 ? [] : [KEYCLOAK],
          }),
      });
      const user = await setupUser();
      await screen.findByText(
        /지금 가입에 쓸 수 있는 로그인 공급자가 없습니다/,
      );
      expect(passwordSteps()).toBe(0);
      expect(shown()).toBe(0);
      // Opened closed, nobody in the steps: nothing took focus.
      expect(document.activeElement?.tagName).not.toBe("H2");
      await user.click(screen.getByRole("button", { name: "다시 시도" }));
      await screen.findByRole("button", { name: "Keycloak 계정으로 가입" });
      expect(
        screen.queryAllByText(
          /지금 가입에 쓸 수 있는 로그인 공급자가 없습니다/,
        ),
      ).toHaveLength(0);
      // The button that was pressed went with the notice.
      await handedOn();
    });

    test("다시 읽으니 비밀번호가 다시 열려 있으면 단계가 돌아오고, 그 제목이 포커스를 받는다", async () => {
      let reads = 0;
      renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        "GET /v1/auth/login-methods": () =>
          json(200, {
            password: reads++ === 0 ? "emergency_only" : "on",
            providers: [],
          }),
      });
      const { ko } = await import("../i18n/ko.ts");
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "다시 시도" }),
      );
      await waitFor(() =>
        expect(
          document.activeElement ===
            screen.getByRole("heading", {
              level: 2,
              name: ko["invite.account.question"],
            }),
        ).toBe(true),
      );
      expect(headings()).toBe(0);
      expect(
        screen.queryAllByRole("button", { name: "다시 시도" }),
      ).toHaveLength(0);
    });

    test("다시 읽어도 공급자가 없으면 안내와 버튼이 남고, 포커스는 버튼에 그대로 있다", async () => {
      const { api } = renderAt(`/invite#token=${TOKEN}`, closed());
      const user = await setupUser();
      const retry = await screen.findByRole("button", { name: "다시 시도" });
      await user.click(retry);
      await waitFor(() =>
        expect(
          api.calls.filter((c) => c.path === "/v1/auth/login-methods"),
        ).toHaveLength(2),
      );
      await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
      expect(
        screen.getAllByText(/지금 가입에 쓸 수 있는 로그인 공급자가 없습니다/),
      ).toHaveLength(1);
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "다시 시도" }),
      ).toBe(true);
    });

    test("목록을 다시 읽지 못하면 폼이 남고, 권한이 아니라 닫힌 것을 말한다", async () => {
      renderAt(`/invite#token=${TOKEN}`, {
        "GET /v1/auth/me": signedOut,
        "GET /v1/auth/login-methods": () =>
          apiError(503, "BACKEND_UNAVAILABLE", "storage down"),
        "POST /v1/invites/accept": CLOSED,
      });
      await accept("있음", "wrong password!!");
      const alerts = await screen.findAllByRole("alert");
      expect(alerts.map((alert) => alert.textContent)).toEqual([
        "이 설치는 비밀번호 로그인을 꺼 두어 비밀번호로는 가입할 수 없습니다 — 받은 초대 링크를 다시 열어 로그인 공급자의 계정으로 가입하세요.",
      ]);
      expect(screen.getByRole("button", { name: "초대 수락" })).toBeDefined();
    });

    test("다른 까닭의 403은 닫힌 것으로 읽지 않는다", async () => {
      const { api } = renderAt(`/invite#token=${TOKEN}`, {
        ...on(KEYCLOAK),
        "POST /v1/invites/accept": () =>
          apiError(403, "FORBIDDEN", "Not allowed"),
      });
      await accept("있음", "wrong password!!");
      const alerts = await screen.findAllByRole("alert");
      expect(alerts.map((alert) => alert.textContent)).toEqual([
        "권한이 없습니다 — 오너에게 요청하세요.",
      ]);
      expect(
        api.calls.filter((c) => c.path === "/v1/auth/login-methods"),
      ).toHaveLength(1);
    });
  });
});

describe("공급자 가입의 잠금은 화면이 아니라 앱이 쥔다", () => {
  const KEYCLOAK = {
    id: "0d6a3f1c-2b7e-4c58-9a1d-6e5f4a3b2c1d",
    display_name: "Keycloak",
  };
  const START = `/v1/auth/providers/${KEYCLOAK.id}/invite/start`;
  const AUTHORIZE = "https://idp.example.test/authorize?state=s1";

  test("시작 요청이 나가 있는 동안 화면이 오류로 바뀌었다 돌아와도 두 번째 시작은 없다", async () => {
    let answer: (response: Response) => void = () => {};
    let viewer = signedOut;
    const { api, left, services } = renderAt(`/invite#token=${TOKEN}`, {
      "GET /v1/auth/me": () => viewer(),
      "GET /v1/auth/login-methods": () =>
        json(200, { password: "on", providers: [KEYCLOAK] }),
      [`POST ${START}`]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const user = await setupUser();
    const starts = () =>
      api.calls.filter((c) => c.path.endsWith("/invite/start")).length;
    const button = () =>
      screen.findByRole("button", {
        name: /Keycloak 계정으로 가입|이동하는 중/,
      });
    await user.click(await button());
    await waitFor(() => expect(starts()).toBe(1));
    // The tab comes back, the re-read of who is signed in fails once, and
    // the flow is replaced by the failure screen.
    viewer = () => apiError(503, "BACKEND_UNAVAILABLE", "storage down");
    void services.queryClient.invalidateQueries();
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(
      screen.queryAllByRole("button", { name: /계정으로 가입$|이동하는 중/ }),
    ).toHaveLength(0);
    viewer = signedOut;
    await user.click(retry);
    // A new flow, and the start of the old one is still out.
    const again = await button();
    expect(again.matches(":disabled, [aria-disabled]")).toBe(true);
    await user.click(again);
    expect(starts()).toBe(1);
    answer(json(200, { authorization_url: AUTHORIZE }));
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
    // Gone from the flow that started it, the page is still on its way.
    expect((await button()).hasAttribute("disabled")).toBe(true);
    comeBack();
    await waitFor(async () =>
      expect((await button()).hasAttribute("disabled")).toBe(false),
    );
  });
});

describe("공급자 가입의 콜백", () => {
  const CALLBACK = "/auth/callback/0d6a3f1c-2b7e-4c58-9a1d-6e5f4a3b2c1d";
  const REFUSED =
    "가입하지 못했습니다 — 받은 초대 링크를 다시 열어 처음부터 시도하세요. 계속 안 되면 초대를 거뒀거나 초대가 만료됐을 수 있으니 초대한 사람에게 문의하세요. 이미 Werft를 쓰고 있으면 지금 쓰는 방법으로 로그인해 내 계정 > 로그인 방법에서 이 계정을 연결하세요.";
  const notAccepted = {
    "POST /v1/auth/oidc/callback": () =>
      apiError(401, "UNAUTHORIZED", "Sign-in was not accepted"),
  };
  afterEach(() => sessionStorage.removeItem("ap.inviteFlow"));

  test("거절된 가입은 초대를 다시 열라고 말하고, 주소를 맞추라고 하지 않는다", async () => {
    // The invite was revoked meanwhile, the provider did not vouch for the
    // address, the flow ran out: the server answers them alike.
    sessionStorage.setItem("ap.inviteFlow", "s1");
    renderAt(`${CALLBACK}?code=c1&state=s1`, notAccepted);
    expect((await screen.findByRole("alert")).textContent).toBe(REFUSED);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "초대 수락",
    );
    expect(sessionStorage.getItem("ap.inviteFlow")).toBeNull();
  });

  test("거절된 로그인의 제목은 SSO 로그인이다", async () => {
    renderAt(`${CALLBACK}?code=c1&state=s1`, notAccepted);
    await screen.findByRole("alert");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "SSO 로그인",
    );
  });

  test("허용 도메인 밖의 계정으로 한 가입은 가입할 수 없다고 말한다", async () => {
    sessionStorage.setItem("ap.inviteFlow", "s1");
    renderAt(`${CALLBACK}?code=c1&state=s1`, {
      "POST /v1/auth/oidc/callback": () =>
        apiError(403, "FORBIDDEN", "domain not allowed"),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 계정으로는 가입할 수 없습니다 — 워크스페이스가 허용한 도메인의 계정을 쓰세요.",
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "초대 수락",
    );
  });

  test("공급자가 사라지거나 꺼진 가입은 그 공급자로 지금 가입할 수 없다고 말한다", async () => {
    sessionStorage.setItem("ap.inviteFlow", "s1");
    renderAt(`${CALLBACK}?code=c1&state=s1`, {
      "POST /v1/auth/oidc/callback": () =>
        apiError(404, "NOT_FOUND", "provider not found"),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 로그인 공급자로는 지금 가입할 수 없습니다 — 받은 초대 링크를 다시 열어 다른 방법으로 가입하세요.",
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "초대 수락",
    );
  });

  test("흐름이 돌아오지 않은 가입은 주소가 다르거나 시간이 지났을 수 있다고 말한다", async () => {
    sessionStorage.setItem("ap.inviteFlow", "s1");
    renderAt(`${CALLBACK}?code=c1&state=s1`, {
      "POST /v1/auth/oidc/callback": () =>
        apiError(401, "UNAUTHORIZED", "Sign-in was not accepted", false, {
          reason_code: "flow_elsewhere",
        }),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      `로그인이나 가입을 마치지 못했습니다 — 시작한 주소와 돌아온 주소가 다르거나, 시작한 뒤 시간이 너무 지났을 수 있습니다. 이 주소(${window.location.origin})에서 처음부터 다시 하세요. 초대를 받았다면 초대 링크를 다시 여세요.`,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "초대 수락",
    );
  });

  test("공급자에서 그만둔 가입도 초대를 다시 열라고 말하고, 아무것도 보내지 않는다", async () => {
    sessionStorage.setItem("ap.inviteFlow", "s1");
    const { api } = renderAt(`${CALLBACK}?state=s1`, notAccepted);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "가입을 마치지 못했습니다 — 받은 초대 링크를 다시 열어 시도하세요.",
    );
    expect(
      api.calls.filter((c) => c.path === "/v1/auth/oidc/callback"),
    ).toHaveLength(0);
  });

  test("가입이 돌아온 화면의 제목은 초대 수락이다", async () => {
    sessionStorage.setItem("ap.inviteFlow", "s1");
    renderAt(`${CALLBACK}?state=s1`, notAccepted);
    await screen.findByRole("alert");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "초대 수락",
    );
  });

  test("로그인이 돌아온 화면의 제목은 SSO 로그인이다", async () => {
    renderAt(`${CALLBACK}?state=s1`, notAccepted);
    await screen.findByRole("alert");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "SSO 로그인",
    );
  });

  test("시작했다가 그만둔 가입은 그 탭의 다음 로그인을 가입으로 읽게 하지 않는다", async () => {
    sessionStorage.setItem("ap.inviteFlow", "given-up");
    renderAt(`${CALLBACK}?code=c1&state=s1`, notAccepted);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 계정으로 로그인하지 못했습니다 — 초대받은 이메일 주소의 계정인지 확인하고 다시 시도하세요. 이미 Werft를 쓰고 있으면 지금 쓰는 방법으로 로그인해 내 계정 > 로그인 방법에서 이 계정을 연결하세요. 로그인할 다른 방법이 없으면 워크스페이스 오너에게 요청하세요.",
    );
    expect(sessionStorage.getItem("ap.inviteFlow")).toBeNull();
  });

  test("초대 주소의 계정에 자동으로 연결할 수 없으면 그렇게 말하고 로그인 화면으로 이끈다", async () => {
    sessionStorage.setItem("ap.inviteFlow", "s1");
    renderAt(`${CALLBACK}?code=c1&state=s1`, {
      "POST /v1/auth/oidc/callback": () =>
        apiError(409, "LOGIN_LINK_REQUIRED", "An account exists"),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 공급자 계정을 같은 이메일의 콘솔 계정에 자동으로 연결할 수 없습니다 — 그 계정에 쓰던 방법으로 로그인한 뒤 내 계정 > 로그인 방법에서 연결하세요. 그 방법으로 로그인할 수 없으면 오너에게 요청하세요.",
    );
    expect(
      screen
        .getByRole("link", { name: "로그인 화면으로" })
        .getAttribute("href"),
    ).toBe("/login");
  });
});
