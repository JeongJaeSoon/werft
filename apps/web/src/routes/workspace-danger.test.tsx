import { describe, expect, test } from "bun:test";
import type { AuthMeResponse } from "@werft-ai/contracts";
import { setupUser, whyNot } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/settings/workspace";
const STOP = `POST /v1/workspaces/${WORKSPACE_ID}/emergency-stop`;
const REENABLE = `POST /v1/workspaces/${WORKSPACE_ID}/reenable`;
const TRANSFER = `POST /v1/workspaces/${WORKSPACE_ID}/primary-owner`;
const METHODS = "GET /v1/auth/me/login-methods";
const REAUTH = "POST /v1/auth/me/reauth/start";
const CALLBACK = "POST /v1/auth/oidc/callback";
const PROVIDER = crypto.randomUUID();
const FLOW_KEY = "ap.primaryOwnerTransfer";

const signedIn = (stopped: boolean, owner = false): AuthMeResponse => {
  const body = me(undefined, "owner");
  return {
    ...body,
    user: body.user && { ...body.user, primary_owner: owner },
    workspace: body.workspace && {
      ...body.workspace,
      settings: { ...body.workspace.settings, kill_switch: stopped },
    },
  } as AuthMeResponse;
};
const zone = () => screen.findByRole("region", { name: "위험 구역" });
const buttons = (region: HTMLElement) =>
  within(region)
    .getAllByRole("button")
    .map((one) => one.getAttribute("aria-label") ?? one.textContent);
const dialog = async () => within(await screen.findByRole("dialog"));
const gone = () =>
  waitFor(() => expect(screen.queryByRole("dialog") === null).toBe(true));

describe("모든 에이전트 긴급 정지", () => {
  test("[보안] 이유를 적어야 멈추고, 멈추면 줄이 [다시 켜기]가 되며 초점은 구역에 남는다", async () => {
    let stopped = false;
    const { api } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, signedIn(stopped)),
      [STOP]: () => {
        stopped = true;
        return json(200, {
          workspace_id: WORKSPACE_ID,
          stopped: { sessions: 4, turns: 5, posts: 1 },
          receipt_id: crypto.randomUUID(),
        });
      },
      [REENABLE]: () => {
        stopped = false;
        return json(200, {
          workspace_id: WORKSPACE_ID,
          receipt_id: crypto.randomUUID(),
        });
      },
    });
    const region = await zone();
    const user = await setupUser();
    await user.click(
      within(region).getByRole("button", { name: "모든 에이전트 긴급 정지" }),
    );
    let form = await dialog();
    expect(
      await whyNot(user, form.getByRole("button", { name: "긴급 정지" })),
    ).toBe("이유를 입력하세요.");
    expect(api.calls.some((call) => call.method === "POST")).toBe(false);

    await user.type(form.getByRole("textbox"), " 키 유출 의심 ");
    await user.click(form.getByRole("button", { name: "긴급 정지" }));
    await gone();
    await screen.findByText(
      "모든 에이전트를 긴급 정지했습니다. 세션 4개와 턴 5개를 멈추고, 보내지 않은 게시물 1개를 취소했습니다.",
    );
    await waitFor(() => expect(buttons(region)).toEqual(["다시 켜기"]));
    expect(document.activeElement === region).toBe(true);

    await user.click(within(region).getByRole("button", { name: "다시 켜기" }));
    form = await dialog();
    await user.type(form.getByRole("textbox"), "원인을 막음");
    await user.click(form.getByRole("button", { name: "다시 켜기" }));
    await gone();
    await waitFor(() =>
      expect(buttons(region)).toEqual(["모든 에이전트 긴급 정지"]),
    );
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([{ reason: "키 유출 의심" }, { reason: "원인을 막음" }]);
  });

  test("다른 오너가 먼저 멈췄으면 그렇다고 말하고, 닫으면 [다시 켜기]와 초점이 구역에 있다", async () => {
    let stopped = false;
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, signedIn(stopped)),
      [STOP]: () => {
        stopped = true;
        return apiError(409, "REVISION_CONFLICT", "already stopped");
      },
    });
    const region = await zone();
    const user = await setupUser();
    await user.click(
      within(region).getByRole("button", { name: "모든 에이전트 긴급 정지" }),
    );
    const form = await dialog();
    await user.type(form.getByRole("textbox"), "키 유출 의심");
    await user.click(form.getByRole("button", { name: "긴급 정지" }));
    await screen.findByText("이미 긴급 정지되어 있습니다.");
    await waitFor(() => expect(region.textContent).toContain("다시 켜기"));
    await user.click(form.getByRole("button", { name: "취소" }));
    await gone();
    expect(document.activeElement === region).toBe(true);
  });
});

describe("프라이머리 오너 넘기기", () => {
  const person = (
    name: string,
    role: "owner" | "member",
    disabled_at: string | null = null,
  ) => ({
    user_id: crypto.randomUUID(),
    email: `${name.toLowerCase()}@example.com`,
    display_name: name,
    role,
    disabled_at,
    created_at: "2026-10-01T00:00:00.000Z",
  });
  const bora = person("Bora", "owner");
  const members = () =>
    json(
      200,
      memberPage({
        items: [
          { ...person("Me", "owner"), user_id: USER_ID },
          bora,
          person("Chan", "member"),
          person("Dana", "owner", "2026-12-01T00:00:00.000Z"),
        ],
        next_cursor: null,
      }),
    );
  // A value typed only to see where it goes.
  const typed = crypto.randomUUID();

  const openForm = async () => {
    const user = await setupUser();
    await user.click(
      within(await zone()).getByRole("button", {
        name: "프라이머리 오너 넘기기",
      }),
    );
    const form = await dialog();
    await user.click(form.getByRole("combobox", { name: "받는 오너" }));
    return { user, form };
  };
  const fill = async ({ user, form }: Awaited<ReturnType<typeof openForm>>) => {
    await user.click(await screen.findByRole("option", { name: /Bora/ }));
    const secret = form.getByLabelText(
      "본인 확인: 내 비밀번호",
    ) as HTMLInputElement;
    await user.type(secret, typed);
    const send = form.getByRole("button", { name: "넘기기" });
    const name = form.getByRole("textbox", { name: "받는 사람의 이름 입력" });
    await user.type(name, "bora");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await user.clear(name);
    await user.type(name, "Bora");
    expect(send.getAttribute("aria-disabled") === null).toBe(true);
    expect(send.className.split(" ")).toContain("bg-destructive-solid");
    return { secret, send };
  };

  const methodsOf =
    (...kinds: ("password" | "oidc" | "google")[]) =>
    () =>
      json(200, {
        methods: kinds.map((kind) => ({
          id: crypto.randomUUID(),
          kind: kind === "password" ? kind : "oidc",
          provider:
            kind === "password"
              ? null
              : {
                  id: PROVIDER,
                  display_name: kind === "google" ? "Google" : "Keycloak",
                  enabled: true,
                },
          issuer: {
            password: null,
            oidc: "https://keycloak.test",
            google: "https://accounts.google.com",
          }[kind],
          current: kind !== "password",
          email_at_link: null,
          created_at: "2026-10-01T03:00:00.000Z",
          last_login_at: null,
          usable: true,
        })),
        linkable: [],
        can_change: true,
      });

  test("[보안] 프라이머리 오너가 아닌 오너에게는 넘기는 줄이 없다", async () => {
    renderAt(PAGE, { "GET /v1/auth/me": () => json(200, signedIn(false)) });
    expect(buttons(await zone())).toEqual(["모든 에이전트 긴급 정지"]);
  });

  test("[보안] 활성 오너만 고르고, 이름을 그대로 적어야 보내며, 넘긴 뒤 줄이 사라지고 초점은 구역에 있다", async () => {
    let owner = true;
    const { api, history } = renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, signedIn(false, owner)),
      "GET /v1/members": members,
      "GET /v1/audit/events": () =>
        json(200, {
          items: [],
          next_cursor: null,
          retention_start: "2026-01-01T00:00:00.000Z",
        }),
      "GET /v1/audit/actors": () => json(200, { items: [] }),
      [METHODS]: methodsOf("oidc", "password"),
      [TRANSFER]: () => {
        owner = false;
        return new Response(null, { status: 204 });
      },
    });
    const region = await zone();
    screen.getByRole("button", { name: "Owner · 프라이머리 오너" });
    const opened = await openForm();
    expect(
      (await screen.findAllByRole("option")).map((one) => one.textContent),
    ).toEqual(["Borabora@example.com"]);
    // Everyone is not on the first page, so the server looks for the words.
    await opened.user.type(
      opened.form.getByRole("combobox", { name: "받는 오너" }),
      "bo",
    );
    await waitFor(() =>
      expect(
        api.calls.some(
          (c) => c.path === "/v1/members" && /[?&]q=bo\b/.test(c.search),
        ),
      ).toBe(true),
    );
    const { send } = await fill(opened);
    await opened.user.click(send);
    await gone();
    await waitFor(() =>
      expect(buttons(region)).toEqual(["모든 에이전트 긴급 정지"]),
    );
    expect(document.activeElement === region).toBe(true);
    // The sidebar and the audit log's tabs follow without a reload.
    screen.getByRole("button", { name: "Owner · 오너" });
    history.push("/audit-log");
    await screen.findByRole("heading", { level: 1, name: "감사 기록" });
    expect(screen.queryByRole("link", { name: "감사 보기" }) === null).toBe(
      true,
    );
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => c.body),
    ).toEqual([{ user_id: bora.user_id, current_password: typed }]);
  });

  test.each([
    [
      () => apiError(403, "FORBIDDEN", "Current password is incorrect"),
      "비밀번호가 맞지 않거나, 이제 프라이머리 오너가 아닙니다. 넘기지 않았습니다.",
    ],
    [
      () =>
        apiError(409, "REVISION_CONFLICT", "not an owner", false, {
          reason_code: "not_eligible",
        }),
      "고른 사람이 이제 활성 오너가 아닙니다. 넘기지 않았습니다. 다른 오너를 고르세요.",
    ],
    [
      () =>
        apiError(409, "REVISION_CONFLICT", "nothing to sign in with", false, {
          reason_code: "no_password",
        }),
      "비밀번호 로그인이 꺼져 있는 동안에는 비밀번호가 있는 사람에게만 넘길 수 있습니다. 넘기지 않았습니다.",
    ],
    [
      () =>
        apiError(409, "REVISION_CONFLICT", "yet to sign in", false, {
          reason_code: "new_account_unused",
        }),
      "고른 사람이 새 회사 계정으로 아직 로그인하지 않았습니다. 넘기지 않았습니다. 그 사람이 새 회사 계정으로 한 번 로그인한 뒤 다시 넘기세요.",
    ],
  ])(
    "[보안] 거절되면 까닭을 말하고 비밀번호 칸을 비운다 (%#)",
    async (answer, text) => {
      renderAt(PAGE, {
        "GET /v1/auth/me": () => json(200, signedIn(false, true)),
        "GET /v1/members": members,
        [METHODS]: methodsOf("password"),
        [TRANSFER]: answer,
      });
      const opened = await openForm();
      const { secret, send } = await fill(opened);
      await opened.user.click(send);
      expect((await screen.findByRole("alert")).textContent).toBe(text);
      expect(secret.value).toBe("");
    },
  );

  const ssoRoutes = (over: Parameters<typeof renderAt>[1] = {}) => ({
    "GET /v1/auth/me": () => json(200, signedIn(false, true)),
    "GET /v1/members": members,
    [METHODS]: methodsOf("oidc"),
    ...over,
  });
  /** Picks Bora and types the name; there is no password to give. */
  const fillSso = async ({
    user,
    form,
  }: Awaited<ReturnType<typeof openForm>>) => {
    await user.click(await screen.findByRole("option", { name: /Bora/ }));
    const send = await form.findByRole("button", {
      name: "다시 로그인하고 넘기기",
    });
    await user.type(
      form.getByRole("textbox", { name: "받는 사람의 이름 입력" }),
      "Bora",
    );
    return send;
  };

  test("[보안] 비밀번호가 없는 사람은 비밀번호 칸 대신 다시 로그인하러 가고, 아직 아무것도 넘어가지 않는다", async () => {
    sessionStorage.removeItem(FLOW_KEY);
    const url = "https://keycloak.test/authorize?state=flow-1";
    const { api, left } = renderAt(
      PAGE,
      ssoRoutes({ [REAUTH]: () => json(200, { authorization_url: url }) }),
    );
    const opened = await openForm();
    const send = await fillSso(opened);
    expect(
      opened.form.queryByLabelText("본인 확인: 내 비밀번호") === null,
    ).toBe(true);
    opened.form.getByText("본인 확인: 다시 로그인");
    await opened.user.click(send);
    await waitFor(() => expect(left).toEqual([url]));
    // Held while the browser leaves: a second press starts nothing more.
    await opened.user.click(send);
    expect(
      api.calls.filter((c) => c.method === "POST").map((c) => [c.path, c.body]),
    ).toEqual([
      [
        "/v1/auth/me/reauth/start",
        { action: { kind: "transfer_primary_owner", user_id: bora.user_id } },
      ],
    ]);
    expect(sessionStorage.getItem(FLOW_KEY)).toBe("flow-1");
  });

  test("Google로 로그인한 사람에게는 누르자마자 비밀번호를 만들 링크를 요청하라고 하고, 고를 것이 없다", async () => {
    const { api } = renderAt(
      PAGE,
      ssoRoutes({ [METHODS]: methodsOf("google") }),
    );
    const opener = within(await zone()).getByRole("button", {
      name: "프라이머리 오너 넘기기",
    });
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === "/v1/auth/me/login-methods"),
      ).toBe(true),
    );
    const user = await setupUser();
    await user.click(opener);
    const said = await dialog();
    said.getByRole("heading", { name: "먼저 비밀번호를 만들어야 합니다" });
    said.getByText(/^Google에서는 본인인지 확인할 수 없습니다\./);
    said.getByRole("link", { name: /^링크를 만드는 방법/ });
    expect(said.queryByRole("combobox") === null).toBe(true);
    await user.click(said.getByRole("button", { name: "닫기" }));
    await gone();
    await waitFor(() => expect(document.activeElement === opener).toBe(true));
  });

  test("다시 로그인을 시작하지 못하면 까닭을 말하고, 비밀번호가 생겼으면 비밀번호 칸을 낸다", async () => {
    let methods = methodsOf("oidc");
    renderAt(
      PAGE,
      ssoRoutes({
        [METHODS]: () => methods(),
        [REAUTH]: () => {
          methods = methodsOf("oidc", "password");
          return apiError(409, "REVISION_CONFLICT", "has a password", false, {
            reason_code: "password_required",
          });
        },
      }),
    );
    const opened = await openForm();
    await opened.user.click(await fillSso(opened));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 계정에는 비밀번호가 있습니다. 비밀번호로 본인을 확인하세요.",
    );
    await opened.form.findByLabelText("본인 확인: 내 비밀번호");
  });

  describe("로그인 서비스에서 돌아온 뒤", () => {
    const back = (search: string, over: Parameters<typeof renderAt>[1]) => {
      sessionStorage.setItem(FLOW_KEY, "flow-1");
      return renderAt(`/auth/callback/${PROVIDER}${search}`, ssoRoutes(over));
    };
    const cleared = (history: ReturnType<typeof renderAt>["history"]) =>
      waitFor(() =>
        expect(history.location.state).not.toHaveProperty("ownerTransfer"),
      );

    test("넘어갔으면 받은 사람의 이름을 한 번 말하고, 넘기는 줄이 사라진다", async () => {
      const { history } = back("?code=c1&state=flow-1", {
        "GET /v1/auth/me": () =>
          json(200, {
            ...signedIn(false, false),
            workspace_primary_owner: {
              user_id: bora.user_id,
              display_name: "Bora",
            },
          }),
        [CALLBACK]: () =>
          json(200, {
            outcome: "reauthenticated",
            action: { kind: "transfer_primary_owner", user_id: bora.user_id },
          }),
      });
      await screen.findByText("Bora 님에게 프라이머리 오너를 넘겼습니다.");
      expect(history.location.pathname).toBe(PAGE);
      expect(buttons(await zone())).toEqual(["모든 에이전트 긴급 정지"]);
      await cleared(history);
      expect(sessionStorage.getItem(FLOW_KEY)).toBeNull();
    });

    const refused = (
      status: number,
      code: Parameters<typeof apiError>[1],
      reason_code?: string,
    ) =>
      apiError(
        status,
        code,
        "refused",
        false,
        reason_code ? { reason_code } : undefined,
      );
    test.each([
      [
        refused(403, "FORBIDDEN", "login_time_missing"),
        "Keycloak에서는 본인인지 확인할 수 없습니다.",
        true,
      ],
      [
        refused(403, "FORBIDDEN", "login_time_stale"),
        "Keycloak에 다시 로그인하지 않고 돌아왔습니다. Keycloak에서 로그아웃한 뒤 다시 해 보세요.",
        false,
      ],
      [
        refused(403, "FORBIDDEN", "other_account"),
        "다른 계정으로 다시 로그인했습니다",
        false,
      ],
      [
        refused(403, "FORBIDDEN", "domain_not_allowed"),
        "다시 로그인한 계정의 도메인을 워크스페이스가 허용하지 않아",
        false,
      ],
      [
        refused(403, "FORBIDDEN", "method_unconfirmed"),
        "지금 쓰는 로그인 수단은 아직 확인되지 않았습니다. 원래 수단으로 로그인해 연결을 끊고 다시 연결하면 확인됩니다. 다만 원래 로그인 서비스가 방금 로그인했는지 알려 주지 않으면 다시 연결해도 확인되지 않습니다. 그때나 원래 수단을 쓸 수 없을 때는",
        false,
      ],
      [refused(403, "FORBIDDEN"), "이제 프라이머리 오너가 아닙니다.", false],
      [
        refused(409, "REVISION_CONFLICT", "not_eligible"),
        "고른 사람이 이제 활성 오너가 아닙니다.",
        false,
      ],
      [
        refused(401, "UNAUTHORIZED"),
        "다시 로그인한 것을 확인하지 못했습니다.",
        false,
      ],
      [refused(404, "NOT_FOUND"), "이 공급자는 지금 쓸 수 없습니다.", false],
    ])(
      "[보안] 넘기지 못했으면 까닭을 대화 상자로 말하고, 닫으면 초점이 구역에 있다 (%#)",
      async (answer, text, passwordFirst) => {
        const { history } = back("?code=c1&state=flow-1", {
          [CALLBACK]: () => answer.clone(),
        });
        const said = await dialog();
        said.getByRole("heading", {
          name: passwordFirst
            ? "먼저 비밀번호를 만들어야 합니다"
            : "넘기지 못했습니다",
        });
        said.getByText(text, { exact: false });
        expect(
          said.queryByRole("link", { name: /링크를 만드는 방법/ }) !== null,
        ).toBe(passwordFirst);
        const user = await setupUser();
        await user.click(said.getByRole("button", { name: "닫기" }));
        await gone();
        const region = await zone();
        await waitFor(() =>
          expect(document.activeElement === region).toBe(true),
        );
        await cleared(history);
      },
    );

    test("로그인을 그만두고 돌아오면 요청을 보내지 않고 그렇다고 말한다", async () => {
      const { api } = back("?state=flow-1", {});
      (await dialog()).getByText("다시 로그인하기를 마치지 않았습니다.");
      expect(api.calls.some((call) => call.method === "POST")).toBe(false);
    });
  });
});
