import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ApiError } from "@werft-ai/client";
import {
  type ApiErrorCode,
  type LinkedAccount,
  linkedAccountSchema,
  type PersonalMcpConnection,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { translate } from "../i18n/i18n.tsx";
import {
  apiError,
  EMPTY_ACCOUNT,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  keys,
  me,
  RECEIPT_ID,
  USER_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { linkRefusal } from "./link-callback.tsx";
import { slackUnlinkHint } from "./linked-accounts.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

/** The buttons the linked Slack accounts' rows open with. */
const slackRows = () => screen.queryAllByRole("button", { name: "Slack" });
const noneLinked = () => screen.findByText("연결한 계정이 없습니다");

/** Opens the list of what is left to connect. */
async function pick(user: Awaited<ReturnType<typeof setupUser>>) {
  await user.click(
    await screen.findByRole("button", { name: /^계정 연결 \(\d+\)$/ }),
  );
  return screen.findByRole("dialog", { name: "계정 연결" });
}

const LINK_ID = "4e5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b";
const AUTHORIZE = "http://mock-slack.test/openid/connect/authorize?state=s1";
const slack: LinkedAccount = {
  id: LINK_ID,
  user_id: USER_ID,
  provider: "slack",
  external_tenant: "T0MOCK",
  external_user_id: "U0MOCK",
  external_tenant_name: null,
  external_user_name: null,
  status: "active",
  verified_at: "2026-10-11T00:00:00.000Z",
  revision: 1,
  expires_at: null,
};
const meOk = { ...EMPTY_ACCOUNT, "GET /v1/auth/me": () => json(200, me()) };

/** Opens the focused row, presses 연결 해제 there, and answers the question. */
async function askToUnlink(user: Awaited<ReturnType<typeof setupUser>>) {
  await user.keyboard("{Enter}");
  const details = await screen.findByRole("dialog", { name: "Slack" });
  await user.click(within(details).getByRole("button", { name: "연결 해제" }));
  return screen.findByRole("dialog", { name: /연결을 해제할까요/ });
}
async function unlinkFocused(user: Awaited<ReturnType<typeof setupUser>>) {
  const dialog = await askToUnlink(user);
  await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

describe("연동 계정", () => {
  test("계정을 연결하는 창에 지금 로그인한 사람을 적는다", async () => {
    renderAt("/account#linked-accounts", meOk);
    const { user } = me();
    const dialog = await pick(await setupUser());
    const line = within(dialog).getByText(/여기서 연결하는 계정은/);
    expect(line.textContent).toContain(user?.display_name ?? "?");
    expect(line.textContent).toContain(user?.email ?? "?");
  });

  test("연결한 것만 한 목록에 보이고, 다시 연결할 것이 맨 위에 온다", async () => {
    const server = (name: string, state: "none" | "active" | "needs_reauth") =>
      ({
        server_id: randomUUID(),
        name,
        accepted_auth_kinds: ["oauth"],
        connection: {
          state,
          auth_kind: state === "none" ? null : "oauth",
          reauth_reason: state === "needs_reauth" ? "invalid_grant" : null,
          connected_at: null,
          granted_scope: null,
          access_expires_at: null,
        },
        bearer_last4: null,
        tool_count: state === "active" ? 3 : null,
      }) satisfies PersonalMcpConnection;
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items: [slack] }),
      "GET /v1/linked-accounts/mcp-servers": () =>
        json(200, {
          items: [
            server("wiki", "active"),
            server("sentry", "needs_reauth"),
            server("calendar", "none"),
          ],
        }),
    });
    const list = await screen.findByRole("list", { name: "연동 계정" });
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["sentry", "Slack", "wiki"]);
    // Only the one that needs the person says how it stands.
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.querySelector('[data-slot="status-text"]') !== null),
    ).toEqual([true, false, false]);
    expect(within(list).getByText("다시 로그인 필요")).toBeTruthy();
    // GitHub and the calendar are left.
    const dialog = await pick(await setupUser());
    expect(
      screen.queryByRole("button", { name: "계정 연결 (2)", hidden: true }),
    ).not.toBeNull();
    expect(
      within(within(dialog).getByRole("list"))
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["GitHub", "calendar"]);
  });

  test("모두 연결했으면 버튼에 수가 없고, 창은 더 없다고 말한다", async () => {
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () =>
        json(200, {
          items: [
            slack,
            {
              ...slack,
              id: randomUUID(),
              provider: "github",
              external_tenant: "github.com",
            },
          ],
        }),
    });
    await screen.findByRole("list", { name: "연동 계정" });
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "계정 연결" }));
    expect(
      await screen.findByText("더 연결할 수 있는 서비스가 없습니다."),
    ).toBeTruthy();
  });

  test("Slack 계정을 해제하기 전에 무엇이 멈추는지 적고, 다시 보기는 켜졌을 때만 적는다", () => {
    const t = (key: string) => key;
    const hint = (waking: "record" | "on") =>
      slackUnlinkHint(t as never, "ko", waking).split(" ");
    expect(hint("record")).toEqual(["linked.unlinkHint", "linked.unlinkAgain"]);
    expect(hint("on")).toEqual([
      "linked.unlinkHint",
      "linked.unlinkLooksBack",
      "linked.unlinkAgain",
    ]);
  });

  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    expect(linkedAccountSchema.safeParse(slack).success).toBe(true);
  });

  test("GitHub과 Slack은 자기 로고로 보이고, 로고는 읽지 않는다", async () => {
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items: [] }),
    });
    const dialog = await pick(await setupUser());
    for (const name of ["GitHub", "Slack"]) {
      const row = within(dialog).getByRole("button", { name }).closest("li");
      const mark = row?.querySelector('[data-slot="service-mark"]');
      expect(mark?.getAttribute("data-kind")).toBe("brand");
      expect(mark?.getAttribute("aria-hidden")).toBe("true");
    }
  });

  test.each([
    ["앱이 설치된 Slack의 계정에는 보안 알림이 온다고 적는다", "T0MOCK", true],
    ["앱이 설치되지 않았으면 적지 않는다", undefined, false],
    ["앱이 다른 Slack에 설치되어 있으면 적지 않는다", "T0OTHER", false],
  ])("%s", async (_, team, said) => {
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () =>
        json(200, { items: [slack], ...(team && { notice_team: team }) }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "Slack" }));
    const details = await screen.findByRole("dialog", { name: "Slack" });
    expect(
      within(details).queryByText(
        "이 계정의 DM으로도 받습니다. 끌 수 없습니다.",
      ) !== null,
    ).toBe(said);
  });

  test("연결이 없으면 연결 버튼이 Slack 동의 화면으로 보낸다", async () => {
    const { api, left } = renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items: [] }),
      "POST /v1/linked-accounts/slack/start": () =>
        json(200, {
          authorize_url: AUTHORIZE,
          expires_at: "2026-10-11T00:10:00.000Z",
        }),
    });
    await noneLinked();
    const user = await setupUser();
    const dialog = await pick(user);
    await user.click(within(dialog).getByRole("button", { name: "Slack" }));
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
    expect(
      api.calls.some((c) => c.path === "/v1/linked-accounts/slack/start"),
    ).toBe(true);
  });

  const REFUSED_STARTS: {
    name: string;
    provider: "slack" | "github";
    button: string;
    error: [number, string, string];
    text: string;
  }[] = [
    {
      name: "설치가 없다는 거절은 오너에게 설치를 요청하라고 한다",
      provider: "slack",
      button: "Slack",
      error: [409, "SLACK_NOT_INSTALLED", "not installed"],
      text: "Slack이 아직 설치되지 않았습니다 — 오너에게 Slack 설치를 요청하세요.",
    },
    {
      name: "설정이 없는 설치에서 연결을 시작하면 운영자 문의를 안내한다",
      provider: "slack",
      button: "Slack",
      error: [
        503,
        "BACKEND_UNAVAILABLE",
        "Sign in with Slack is not configured on this installation",
      ],
      text: "이 설치에서는 Slack 계정 연결을 쓸 수 없습니다 — 운영자에게 문의하세요.",
    },
    {
      name: "워크스페이스에 Slack 설정이 없으면 오너에게 요청하라고 한다",
      provider: "slack",
      button: "Slack",
      error: [
        409,
        "SLACK_LINK_NOT_CONFIGURED",
        "Slack account linking is not set up for this workspace",
      ],
      text: "Slack 계정 연결을 아직 쓸 수 없습니다 — 워크스페이스 오너에게 워크스페이스 설정 > 연결 > Slack 설정을 요청하세요.",
    },
    {
      name: "설정이 안 됐다는 시작 거절은 어디서 켜는지 말한다",
      provider: "github",
      button: "GitHub",
      error: [409, "GITHUB_LINK_NOT_CONFIGURED", "not configured"],
      text: "GitHub 계정 연결을 아직 쓸 수 없습니다 — 워크스페이스 오너에게 워크스페이스 설정 > 연결 > GitHub의 사용자 연결 설정을 요청하세요.",
    },
  ];

  test("the refused starts are four rows", () => {
    expect(REFUSED_STARTS).toHaveLength(4);
  });

  test.each(REFUSED_STARTS)(
    "$name",
    async ({ provider, button, error, text }) => {
      renderAt("/account#linked-accounts", {
        ...meOk,
        "GET /v1/linked-accounts": () => json(200, { items: [] }),
        [`POST /v1/linked-accounts/${provider}/start`]: () =>
          apiError(...error),
      });
      const user = await setupUser();
      const dialog = await pick(user);
      await user.click(within(dialog).getByRole("button", { name: button }));
      expect((await screen.findByRole("alert")).textContent).toBe(text);
    },
  );

  test.each([
    ["slack", "Slack", true],
    ["slack", "Slack", false],
    ["github", "GitHub", true],
    ["github", "GitHub", false],
  ] as const)(
    "키 서비스를 쓸 수 없어 %s 연결을 시작하지 못하면 그 까닭을 말한다 (%s, retryable: %p)",
    async (provider, button, retryable) => {
      renderAt("/account#linked-accounts", {
        ...meOk,
        "GET /v1/linked-accounts": () => json(200, { items: [] }),
        [`POST /v1/linked-accounts/${provider}/start`]: () =>
          keyServiceError(retryable),
      });
      const user = await setupUser();
      const dialog = await pick(user);
      await user.click(within(dialog).getByRole("button", { name: button }));
      expect((await screen.findByRole("alert")).textContent).toBe(
        KEY_SERVICE_SAID,
      );
    },
  );

  test("연결된 계정을 보이고 해제한다", async () => {
    let items = [slack];
    const { api } = renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items }),
      [`DELETE /v1/linked-accounts/${LINK_ID}`]: () => {
        items = [{ ...slack, status: "revoked" }];
        return json(200, {
          receipt_id: RECEIPT_ID,
          receipt_status: "succeeded",
        });
      },
    });
    expect(
      await screen.findByText("Slack 사용자 U0MOCK (워크스페이스 T0MOCK)"),
    ).toBeDefined();
    const user = await setupUser();
    screen.getByRole("button", { name: "Slack" }).focus();
    // Cancelling the dialog sends nothing and gives focus back.
    const dialog = await askToUnlink(user);
    expect(
      within(dialog).getByText("Slack 사용자 U0MOCK (워크스페이스 T0MOCK)"),
    ).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "Slack" }),
      ).toBe(true),
    );
    expect(api.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
    await unlinkFocused(user);
    await noneLinked();
    await screen.findByText("Slack 계정 연결을 해제했습니다.");
    // No row is left, so focus goes to the list's heading.
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("heading", { name: "연동 계정" }),
      ).toBe(true),
    );
  });

  test("Slack이 준 이름을 보이고 ID는 줄을 눌러야 나온다", async () => {
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () =>
        json(200, {
          items: [
            {
              ...slack,
              external_tenant_name: "94soon-dev",
              external_user_name: "재순",
            },
          ],
        }),
    });
    expect(await screen.findByText("재순 · 94soon-dev")).toBeDefined();
    expect(screen.queryByText(/U0MOCK/)).toBeNull();
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "Slack" }));
    const details = await screen.findByRole("dialog", { name: "Slack" });
    expect(within(details).getByText("U0MOCK")).toBeDefined();
    expect(within(details).getByText("T0MOCK")).toBeDefined();
  });

  test("이름 하나만 있으면 빠진 쪽은 ID로 보인다", async () => {
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () =>
        json(200, { items: [{ ...slack, external_user_name: "재순" }] }),
    });
    expect(await screen.findByText("재순 · T0MOCK")).toBeDefined();
  });

  const OTHER_ID = "5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c";
  const other: LinkedAccount = {
    ...slack,
    id: OTHER_ID,
    external_tenant: "T0OTHER",
    external_user_id: "U0OTHER",
  };

  function twoLinks() {
    let items = [slack, other];
    return {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items }),
      [`DELETE /v1/linked-accounts/${LINK_ID}`]: () => {
        items = items.map((a) =>
          a.id === LINK_ID ? { ...a, status: "revoked" as const } : a,
        );
        return json(200, {
          receipt_id: RECEIPT_ID,
          receipt_status: "succeeded",
        });
      },
      [`DELETE /v1/linked-accounts/${OTHER_ID}`]: () => {
        items = items.map((a) =>
          a.id === other.id ? { ...a, status: "revoked" as const } : a,
        );
        return json(200, {
          receipt_id: RECEIPT_ID,
          receipt_status: "succeeded",
        });
      },
    };
  }

  test("해제한 행 자리에 온 다음 행의 해제 버튼으로 포커스가 간다", async () => {
    renderAt("/account#linked-accounts", twoLinks());
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    slackRows()[0]?.focus();
    await unlinkFocused(user);
    await waitFor(() => expect(slackRows().length).toBe(1));
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("button", { name: "Slack" }),
      ).toBe(true),
    );
    expect(
      document.activeElement?.closest("li")?.textContent?.includes("U0OTHER"),
    ).toBe(true);
  });

  test("마지막 행을 해제하면 바로 위 행의 해제 버튼으로 포커스가 간다", async () => {
    renderAt("/account#linked-accounts", twoLinks());
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    slackRows()[1]?.focus();
    await unlinkFocused(user);
    await waitFor(() => expect(slackRows().length).toBe(1));
    await waitFor(() =>
      expect(
        document.activeElement?.closest("li")?.textContent?.includes("U0MOCK"),
      ).toBe(true),
    );
  });

  /** Two links whose first unlink is applied at once and answered on release. */
  function heldUnlink() {
    const routes = twoLinks();
    const remove = routes[`DELETE /v1/linked-accounts/${LINK_ID}`];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      release,
      routes: {
        ...routes,
        [`DELETE /v1/linked-accounts/${LINK_ID}`]: async () => {
          const response = remove();
          await gate;
          return response;
        },
      },
    };
  }

  test("위 행과 함께 해제한 마지막 행에서는 그 사이 남은 행으로 간다", async () => {
    const THIRD_ID = "6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d";
    const third: LinkedAccount = {
      ...slack,
      id: THIRD_ID,
      external_tenant: "T0THIRD",
      external_user_id: "U0THIRD",
    };
    let items = [slack, other, third];
    const gates: Record<string, () => void> = {};
    const held = (id: string) => async () => {
      items = items.map((a) =>
        a.id === id ? { ...a, status: "revoked" as const } : a,
      );
      await new Promise<void>((resolve) => {
        gates[id] = resolve;
      });
      return json(200, { receipt_id: RECEIPT_ID, receipt_status: "succeeded" });
    };
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items }),
      [`DELETE /v1/linked-accounts/${LINK_ID}`]: held(LINK_ID),
      [`DELETE /v1/linked-accounts/${THIRD_ID}`]: held(THIRD_ID),
    });
    await screen.findByText("Slack 사용자 U0THIRD (워크스페이스 T0THIRD)");
    const user = await setupUser();
    slackRows()[0]?.focus();
    await unlinkFocused(user);
    slackRows()[2]?.focus();
    await unlinkFocused(user);
    await waitFor(() => expect(Object.keys(gates).length).toBe(2));
    // The first answer's reread already lacks both rows.
    gates[LINK_ID]?.();
    gates[THIRD_ID]?.();
    await waitFor(() => expect(slackRows().length).toBe(1));
    await waitFor(() =>
      expect(
        document.activeElement?.closest("li")?.textContent?.includes("U0OTHER"),
      ).toBe(true),
    );
  });

  test("포커스를 넘겨받은 행도 해제 중이었다면 그 행이 빠질 때 다시 옮긴다", async () => {
    let items = [slack, other];
    const revoke = (id: string) => {
      items = items.map((a) =>
        a.id === id ? { ...a, status: "revoked" as const } : a,
      );
    };
    const ok = () =>
      json(200, { receipt_id: RECEIPT_ID, receipt_status: "succeeded" });
    let releaseFirst: () => void = () => {};
    let releaseOther: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const otherGate = new Promise<void>((resolve) => {
      releaseOther = resolve;
    });
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items }),
      // Applied only when answered, so the other row leaves first.
      [`DELETE /v1/linked-accounts/${LINK_ID}`]: async () => {
        await firstGate;
        revoke(LINK_ID);
        return ok();
      },
      [`DELETE /v1/linked-accounts/${OTHER_ID}`]: async () => {
        await otherGate;
        revoke(OTHER_ID);
        return ok();
      },
    });
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    slackRows()[0]?.focus();
    await unlinkFocused(user);
    await user.tab();
    await unlinkFocused(user);
    releaseOther();
    await waitFor(() =>
      expect(
        document.activeElement?.closest("li")?.textContent?.includes("U0MOCK"),
      ).toBe(true),
    );
    releaseFirst();
    await noneLinked();
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("heading", { name: "연동 계정" }),
      ).toBe(true),
    );
  });

  test("해제 뒤 목록을 다시 읽지 못해 목록이 사라지면 제목으로 간다", async () => {
    let reads = 0;
    renderAt("/account#linked-accounts", {
      ...twoLinks(),
      "GET /v1/linked-accounts": () =>
        ++reads === 1
          ? json(200, { items: [slack, other] })
          : apiError(500, "INTERNAL", "boom"),
    });
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    slackRows()[0]?.focus();
    await unlinkFocused(user);
    expect(
      await screen.findByRole("button", { name: "다시 시도" }),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        document.activeElement ===
          screen.getByRole("heading", { name: "연동 계정" }),
      ).toBe(true),
    );
  });

  test("해제를 기다리는 동안 같은 버튼을 다시 눌러도 다음 행으로 간다", async () => {
    const { release, routes } = heldUnlink();
    const { api } = renderAt("/account#linked-accounts", routes);
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    const first = slackRows()[0];
    first?.focus();
    await unlinkFocused(user);
    if (first) await user.click(first);
    release();
    await waitFor(() =>
      expect(
        document.activeElement?.closest("li")?.textContent?.includes("U0OTHER"),
      ).toBe(true),
    );
    expect(
      api.calls.filter((c) => c.path === `/v1/linked-accounts/${LINK_ID}`)
        .length,
    ).toBe(1);
  });

  test("해제를 기다리는 동안 다른 곳을 누른 사람의 포커스는 옮기지 않는다", async () => {
    const { release, routes } = heldUnlink();
    renderAt("/account#linked-accounts", routes);
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    slackRows()[0]?.focus();
    await unlinkFocused(user);
    // A click outside <main> (which would take focus itself) leaves it on
    // the page, just as the removed row will.
    await user.click(document.body);
    expect(document.activeElement === document.body).toBe(true);
    release();
    expect(
      await screen.findByText("Slack 계정 연결을 해제했습니다."),
    ).toBeDefined();
    await waitFor(() => expect(slackRows().length).toBe(1));
    expect(document.activeElement === document.body).toBe(true);
  });

  test("응답보다 먼저 다시 읽은 목록에서 행이 빠져도 그 자리의 다음 행으로 간다", async () => {
    const { release, routes } = heldUnlink();
    const { services } = renderAt("/account#linked-accounts", routes);
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    slackRows()[0]?.focus();
    await unlinkFocused(user);
    await services.queryClient.invalidateQueries({
      queryKey: keys.linkedAccounts,
    });
    await waitFor(() =>
      expect(
        document.activeElement?.closest("li")?.textContent?.includes("U0OTHER"),
      ).toBe(true),
    );
    release();
    expect(
      await screen.findByText("Slack 계정 연결을 해제했습니다."),
    ).toBeDefined();
    expect(
      document.activeElement?.closest("li")?.textContent?.includes("U0OTHER"),
    ).toBe(true);
  });

  test("먼저 누른 해제가 나중에 거절돼도 이어서 누른 행의 해제는 포커스를 옮긴다", async () => {
    const routes = twoLinks();
    const removeOther = routes[`DELETE /v1/linked-accounts/${OTHER_ID}`];
    let refuse: () => void = () => {};
    let answer: () => void = () => {};
    const refused = new Promise<void>((resolve) => {
      refuse = resolve;
    });
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    renderAt("/account#linked-accounts", {
      ...routes,
      [`DELETE /v1/linked-accounts/${LINK_ID}`]: async () => {
        await refused;
        return apiError(500, "INTERNAL", "boom");
      },
      [`DELETE /v1/linked-accounts/${OTHER_ID}`]: async () => {
        const response = removeOther();
        await answered;
        return response;
      },
    });
    await screen.findByText("Slack 사용자 U0OTHER (워크스페이스 T0OTHER)");
    const user = await setupUser();
    slackRows()[0]?.focus();
    await unlinkFocused(user);
    await user.tab();
    await unlinkFocused(user);
    refuse();
    await screen.findByRole("alert");
    answer();
    await waitFor(() => expect(slackRows().length).toBe(1));
    await waitFor(() =>
      expect(
        document.activeElement?.closest("li")?.textContent?.includes("U0MOCK"),
      ).toBe(true),
    );
  });

  test("해제가 거절되면 포커스는 누른 버튼에 남고 이유를 알린다", async () => {
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items: [slack] }),
      [`DELETE /v1/linked-accounts/${LINK_ID}`]: () =>
        apiError(500, "INTERNAL", "boom"),
    });
    const button = await screen.findByRole("button", { name: "Slack" });
    const user = await setupUser();
    button.focus();
    await unlinkFocused(user);
    await screen.findByRole("alert");
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement === button).toBe(true);
  });

  test("Slack이 돌려보내면 code·state를 한 번 보내고 목록으로 간다", async () => {
    let items: LinkedAccount[] = [];
    const { api, history } = renderAt(
      "/settings/linked-accounts/slack?code=c1&state=s1",
      {
        ...meOk,
        "POST /v1/linked-accounts/slack/callback": () => {
          items = [slack];
          return json(201, { linked_account: slack, receipt_id: RECEIPT_ID });
        },
        "GET /v1/linked-accounts": () => json(200, { items }),
      },
    );
    await waitFor(() =>
      expect(history.location.href).toBe("/account#linked-accounts"),
    );
    expect(
      await screen.findByText("Slack 사용자 U0MOCK (워크스페이스 T0MOCK)"),
    ).toBeDefined();
    expect(
      api.calls
        .filter((c) => c.path === "/v1/linked-accounts/slack/callback")
        .map((c) => c.body),
    ).toEqual([{ code: "c1", state: "s1" }]);
  });

  test("a refused link says why in the reader's language, whatever language the server wrote", () => {
    const said = (
      locale: "ko" | "en" | "ja",
      provider: "slack" | "github",
      code: ApiErrorCode,
      details: unknown = null,
    ) =>
      linkRefusal(
        (key, vars) => translate(locale, key, vars),
        new ApiError(409, code, "서버가 쓴 글", { details }),
        provider,
        "member",
      );
    const acme = { workspace_name: "Acme" };
    expect(said("en", "slack", "LINK_TEAM_MISMATCH", acme)).toBe(
      "That isn't the connected Slack workspace — try again with an account in Acme.",
    );
    expect(said("en", "slack", "BAD_REQUEST")).toBe(
      "The link request has expired — start again.",
    );
    expect(said("en", "slack", "LINK_TAKEN")).toContain("This Slack account");
    expect(said("en", "github", "LINK_TAKEN")).toContain("This GitHub account");
    expect(said("en", "slack", "LINK_EXISTS")).toContain("A Slack account");
    expect(said("en", "github", "LINK_EXISTS")).toContain("A GitHub account");
    for (const provider of ["slack", "github"] as const)
      for (const [code, details] of [
        ["BAD_REQUEST"],
        ["SLACK_NOT_INSTALLED"],
        ["LINK_TEAM_MISMATCH", acme],
        // From a server that does not name the workspace yet.
        ["LINK_TEAM_MISMATCH"],
        ["LINK_TAKEN"],
        ["LINK_EXISTS"],
        ["GITHUB_LINK_NOT_CONFIGURED"],
      ] as const) {
        expect(said("ko", provider, code, details)).not.toBe("서버가 쓴 글");
        expect(said("en", provider, code, details)).not.toMatch(/[가-힣{]/);
        expect(said("ja", provider, code, details)).not.toMatch(/[가-힣{]/);
      }
  });

  test("다른 사람에게 연결된 계정이면 까닭과 돌아갈 링크다", async () => {
    renderAt("/settings/linked-accounts/slack?code=c1&state=s1", {
      ...meOk,
      "POST /v1/linked-accounts/slack/callback": () =>
        apiError(409, "LINK_TAKEN", "taken"),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 Slack 계정은 다른 사용자에게 연결돼 있습니다 — 오너에게 문의하세요.",
    );
    expect(
      screen.getByRole("link", { name: "연동 계정으로" }).getAttribute("href"),
    ).toBe("/account#linked-accounts");
  });

  test("콜백 중 Slack에 닿지 못하면 다시 시도하라고 한다", async () => {
    renderAt("/settings/linked-accounts/slack?code=c1&state=s1", {
      ...meOk,
      "POST /v1/linked-accounts/slack/callback": () =>
        apiError(
          503,
          "BACKEND_UNAVAILABLE",
          "Slack could not be reached, try again later",
          true,
        ),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "서버가 응답하지 않습니다 — 잠시 뒤 다시 시도하세요.",
    );
  });

  test("이 설치에 Slack 연결이 설정되지 않았으면 콜백도 쓸 수 없다고 한다", async () => {
    renderAt("/settings/linked-accounts/slack?code=c1&state=s1", {
      ...meOk,
      "POST /v1/linked-accounts/slack/callback": () =>
        apiError(
          503,
          "BACKEND_UNAVAILABLE",
          "Sign in with Slack is not configured on this installation",
        ),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 설치에서는 Slack 계정 연결을 쓸 수 없습니다 — 운영자에게 문의하세요.",
    );
  });

  test("목록을 불러오지 못하면 다시 시도로 다시 묻는다", async () => {
    let calls = 0;
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () =>
        ++calls === 1
          ? apiError(500, "INTERNAL", "boom")
          : json(200, { items: [] }),
    });
    const user = await setupUser();
    await user.click(await screen.findByRole("button", { name: "다시 시도" }));
    await noneLinked();
    expect(calls).toBe(2);
  });

  test("로그인이 끊겼으면 로그인 뒤 같은 콜백으로 돌아오게 한다", async () => {
    const { history } = renderAt(
      "/settings/linked-accounts/slack?code=c1&state=s1",
      {
        "GET /v1/auth/me": () =>
          apiError(401, "UNAUTHORIZED", "Authentication required"),
      },
    );
    await waitFor(() => expect(history.location.pathname).toBe("/login"));
    expect(history.location.search).toContain(
      encodeURIComponent("/settings/linked-accounts/slack?code=c1&state=s1"),
    );
  });
});

describe("연동 계정 — GitHub", () => {
  const GITHUB_LINK_ID = "6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c9d";
  const github: LinkedAccount = {
    ...slack,
    id: GITHUB_LINK_ID,
    provider: "github",
    external_tenant: "github.com",
    external_user_id: "583231",
    external_user_name: "octocat",
  };
  const AUTHORIZE_GITHUB =
    "https://github.com/login/oauth/authorize?client_id=Iv23lifake&state=s1";

  test("픽스처는 서버가 보낼 수 있는 모양이다", () => {
    expect(linkedAccountSchema.safeParse(github).success).toBe(true);
  });

  test("사용자 연결이 준비됐으면 연결 버튼이 GitHub 동의 화면으로 보낸다", async () => {
    const { api, left } = renderAt("/account#linked-accounts", {
      ...meOk,
      "POST /v1/linked-accounts/github/start": () =>
        json(200, {
          authorize_url: AUTHORIZE_GITHUB,
          expires_at: "2026-10-11T00:10:00.000Z",
        }),
    });
    const user = await setupUser();
    const dialog = await pick(user);
    await user.click(within(dialog).getByRole("button", { name: "GitHub" }));
    await waitFor(() => expect(left).toEqual([AUTHORIZE_GITHUB]));
    expect(
      api.calls.filter((c) => c.path === "/v1/linked-accounts/github/start")
        .length,
    ).toBe(1);
  });

  test("서버가 연결할 수 없다고 하면 버튼을 막고 오너에게 맡긴다는 안내를 보이며, GitHub 설정은 묻지 않는다", async () => {
    const { api } = renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () =>
        json(200, { items: [], linkable_providers: ["slack"] }),
    });
    const user = await setupUser();
    const dialog = await pick(user);
    expect(
      within(dialog).getByText("오너가 사용자 연결을 켜야 합니다"),
    ).toBeDefined();
    const button = within(dialog).getByRole("button", { name: "GitHub" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await user.click(button);
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
    expect(api.calls.some((c) => c.path.includes("github-settings"))).toBe(
      false,
    );
  });

  test("이 설치에 Slack이 없으면 누르기 전에 까닭을 보이고 버튼을 막는다", async () => {
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () =>
        json(200, { items: [], linkable_providers: ["github"] }),
    });
    const dialog = await pick(await setupUser());
    within(dialog).getByText("오너가 먼저 연결해야 합니다");
    const button = within(dialog).getByRole("button", { name: "Slack" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
  });

  test("연결된 GitHub 계정은 login과 commit에 들어갈 줄을 보이고 해제한다", async () => {
    let items = [github];
    renderAt("/account#linked-accounts", {
      ...meOk,
      "GET /v1/linked-accounts": () => json(200, { items }),
      [`DELETE /v1/linked-accounts/${GITHUB_LINK_ID}`]: () => {
        items = [{ ...github, status: "revoked" }];
        return json(200, {
          receipt_id: RECEIPT_ID,
          receipt_status: "succeeded",
        });
      },
    });
    const row = await screen.findByRole("button", { name: "GitHub" });
    expect(row.closest("li")?.textContent).toContain("octocat");
    const user = await setupUser();
    await user.click(row);
    const details = within(
      await screen.findByRole("dialog", { name: "GitHub" }),
    );
    expect(
      details.getByText(
        "Co-authored-by: octocat <583231+octocat@users.noreply.github.com>",
      ),
    ).toBeDefined();
    await user.click(details.getByRole("button", { name: "연결 해제" }));
    // Nothing is sent until the dialog naming the account is confirmed.
    const dialog = await screen.findByRole("dialog", {
      name: "GitHub 계정 연결을 해제할까요?",
    });
    expect(within(dialog).getByText("octocat")).toBeDefined();
    await user.click(within(dialog).getByRole("button", { name: "연결 해제" }));
    expect(
      await screen.findByText("GitHub 계정 연결을 해제했습니다."),
    ).toBeDefined();
    await noneLinked();
  });

  test("GitHub가 돌려보내면 code·state를 GitHub 콜백에 한 번 보내고 목록으로 간다", async () => {
    let items: LinkedAccount[] = [];
    const { api, history } = renderAt(
      "/settings/linked-accounts/github?code=c1&state=s1",
      {
        ...meOk,
        "POST /v1/linked-accounts/github/callback": () => {
          items = [github];
          return json(201, { linked_account: github, receipt_id: RECEIPT_ID });
        },
        "GET /v1/linked-accounts": () => json(200, { items }),
      },
    );
    await waitFor(() =>
      expect(history.location.href).toBe("/account#linked-accounts"),
    );
    expect(await screen.findByText("octocat")).toBeDefined();
    expect(
      api.calls
        .filter((c) => c.path.startsWith("/v1/linked-accounts/"))
        .filter((c) => c.method === "POST")
        .map((c) => [c.path, c.body]),
    ).toEqual([
      ["/v1/linked-accounts/github/callback", { code: "c1", state: "s1" }],
    ]);
  });

  test("이미 다른 사람에게 연결된 GitHub 계정이면 까닭과 돌아갈 링크다", async () => {
    renderAt("/settings/linked-accounts/github?code=c1&state=s1", {
      ...meOk,
      "POST /v1/linked-accounts/github/callback": () =>
        apiError(409, "LINK_TAKEN", "taken"),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "이 GitHub 계정은 다른 사용자에게 연결돼 있습니다 — 오너에게 문의하세요.",
    );
    expect(
      screen.getByRole("link", { name: "연동 계정으로" }).getAttribute("href"),
    ).toBe("/account#linked-accounts");
  });

  test("code 없이 돌아오면(동의 취소) 서버에 묻지 않고 다시 하라고 한다", async () => {
    const { api } = renderAt(
      "/settings/linked-accounts/github?error=access_denied&state=s1",
      meOk,
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "GitHub 계정 연결을 마치지 못했습니다 — 다시 시도하세요.",
    );
    expect(api.calls.some((c) => c.path.endsWith("/callback"))).toBe(false);
  });
});
