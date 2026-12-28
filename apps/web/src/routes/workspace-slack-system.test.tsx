import { describe, expect, test } from "bun:test";
import { environmentManager } from "@tanstack/react-query";
import type { SlackSystemApp } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  apiError,
  json,
  KEY_SERVICE_SAID,
  keyServiceError,
  me,
  memberMe,
  RECEIPT_ID,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const SLACK = "/settings/workspace/integrations/slack";
const WORKSPACE = `/v1/workspaces/${WORKSPACE_ID}`;
const APP = `${WORKSPACE}/slack/system-app`;
const AUTHORIZE = "http://mock-slack.test/oauth/v2/authorize?state=s1";
const AT = "2026-12-16T05:02:00.000Z";

const NOT_INSTALLED: SlackSystemApp = {
  state: "not_installed",
  install: null,
  recipients: null,
  last_notice: null,
  reaches_you: false,
  config_token: "active",
};
const CONNECTED: SlackSystemApp = {
  state: "connected",
  install: {
    team_id: "T0MOCK",
    team_name: "hanbit",
    installed_at: AT,
    installed_by: "박하린",
    disconnected_at: null,
  },
  recipients: { active: 5, reachable: 4 },
  last_notice: { at: AT, status: "sent" },
  reaches_you: true,
  config_token: "active",
};
const DISCONNECTED: SlackSystemApp = {
  ...CONNECTED,
  state: "disconnected",
  install: CONNECTED.install && {
    ...CONNECTED.install,
    team_name: null,
    disconnected_at: "2026-12-17T00:14:00.000Z",
  },
  recipients: null,
};

const TOKEN = {
  configured: true,
  last4: "4f2a",
  updated_at: "2026-12-15T00:12:00.000Z",
  updated_by: null,
  urls: { redirect_url: null, events_url_template: null },
  state: "active",
  expires_at: null,
  issuer: { team_id: "T0MOCK", user_id: "U0ISSUER" },
};
const NO_VALUE = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
};
const LINK_APP = {
  slack_app: {
    id: "019a0000-0000-7000-8000-0000000000d1",
    kind: "link",
    agent_id: null,
    state: "created",
    app_id: "A07LINK000",
    client_id: "1000.1",
    redirect_url: "https://console.example.test/callback",
    created_by_token_user: "U0ISSUER",
    created_at: AT,
    updated_at: AT,
    secrets: {
      slack_signing_secret: NO_VALUE,
      slack_client_secret: NO_VALUE,
      slack_bot_token: NO_VALUE,
    },
  },
  agent: null,
};
const CUT_SHORT = {
  ...LINK_APP,
  slack_app: {
    ...LINK_APP.slack_app,
    state: "creating",
    uncertain: true,
    app_id: null,
    client_id: null,
  },
};

type Routes = Parameters<typeof renderAt>[1];
const open = (
  app: SlackSystemApp | (() => SlackSystemApp),
  extra: Routes = {},
  locale: "ko" | "en" | "ja" = "ko",
) =>
  renderAt(
    SLACK,
    {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${WORKSPACE}/slack/config-token`]: () => json(200, TOKEN),
      [`GET ${WORKSPACE}/slack/apps`]: () => json(200, { items: [LINK_APP] }),
      [`GET ${APP}`]: () => json(200, typeof app === "function" ? app() : app),
      ...extra,
    },
    locale,
  );
const section = async (name = "Werft 알림") =>
  within(await screen.findByRole("region", { name }));
const posts = (api: ReturnType<typeof renderAt>["api"], path: string) =>
  api.calls.filter((call) => call.method === "POST" && call.path === path);

describe("the Werft app in the Slack settings", () => {
  test("before the install: what it asks for, one button, and no way to disconnect", async () => {
    const { api, left } = open(NOT_INSTALLED, {
      [`POST ${APP}/install`]: () =>
        json(200, { authorize_url: AUTHORIZE, expires_at: AT }),
    });
    const app = await section();
    expect(await app.findByText("설치 전")).toBeTruthy();
    expect(app.getByText("Slack 워크스페이스 T0MOCK")).toBeTruthy();
    expect(
      app.getByText(/요청하는 권한은 메시지 보내기\(chat:write\) 하나입니다/),
    ).toBeTruthy();
    expect(app.queryByRole("button", { name: "나에게 시험 알림" })).toBeNull();
    expect(screen.queryByRole("button", { name: "알림 연결 해제" })).toBeNull();

    const user = await setupUser();
    await user.click(app.getByRole("button", { name: "Slack에 설치" }));
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
    expect(posts(api, `${APP}/install`).map((call) => call.body)).toEqual([
      { replace_uncertain: false },
    ]);
  });

  test("the app is not among the agents' apps, nor counted with them", async () => {
    open(NOT_INSTALLED);
    const apps = await section("자동으로 만든 Slack 앱");
    expect(
      await apps.findByText("이 콘솔이 만든 Slack 앱이 아직 없습니다."),
    ).toBeTruthy();
    expect(screen.queryByText("A07LINK000")).toBeNull();
    expect(screen.getByText("앱 0개")).toBeTruthy();
  });

  test("without a token that works the button waits and says why", async () => {
    open({ ...NOT_INSTALLED, config_token: "needs_reentry" });
    const app = await section();
    const button = await app.findByRole("button", { name: "Slack에 설치" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(
      app.getByText(/먼저 위에서 App Configuration Token을 등록하세요/),
    ).toBeTruthy();
  });

  test("a creation cut short says what to look for in Slack, and is made again from there", async () => {
    const { api, left } = open(NOT_INSTALLED, {
      [`GET ${WORKSPACE}/slack/apps`]: () => json(200, { items: [CUT_SHORT] }),
      [`POST ${APP}/install`]: () =>
        json(200, { authorize_url: AUTHORIZE, expires_at: AT }),
    });
    const user = await setupUser();
    const app = await section();
    const again = await app.findByRole("button", { name: "다시 만들기" });
    const name = "Werft 알림";
    expect(app.getByText("확인 필요")).toBeTruthy();
    expect(
      app.getByText(
        `만들다가 끊겨서 앱이 생겼는지 알 수 없습니다. Slack에 "${name}" 앱이 있으면 삭제한 뒤 다시 만드세요.`,
      ),
    ).toBeTruthy();
    expect(
      app
        .getByRole("link", { name: /Slack 앱 목록 열기/ })
        .getAttribute("href"),
    ).toBe("https://api.slack.com/apps");
    expect(app.queryByText("설치 전")).toBeNull();
    expect(app.queryByRole("button", { name: "Slack에 설치" })).toBeNull();

    await user.click(again);
    await waitFor(() => expect(left).toEqual([AUTHORIZE]));
    expect(posts(api, `${APP}/install`).map((call) => call.body)).toEqual([
      { replace_uncertain: true },
    ]);
  });

  test("an install refused for a creation cut short turns into that same choice", async () => {
    let item: typeof CUT_SHORT | typeof LINK_APP = LINK_APP;
    const { api } = open(NOT_INSTALLED, {
      [`GET ${WORKSPACE}/slack/apps`]: () => json(200, { items: [item] }),
      [`POST ${APP}/install`]: () => {
        item = CUT_SHORT;
        return apiError(409, "SLACK_APP_CREATING", "no answer", false, {
          slack_app_id: LINK_APP.slack_app.id,
          uncertain: true,
        });
      },
    });
    const user = await setupUser();
    const app = await section();
    await user.click(await app.findByRole("button", { name: "Slack에 설치" }));
    expect(
      await app.findByRole("button", { name: "다시 만들기" }),
    ).toBeTruthy();
    expect(app.queryByText(/앱을 만드는 중입니다/)).toBeNull();
    expect(posts(api, `${APP}/install`)).toHaveLength(1);
  });

  test("without a token that works it cannot be made again yet, and says why", async () => {
    open(
      { ...NOT_INSTALLED, config_token: "unset" },
      {
        [`GET ${WORKSPACE}/slack/apps`]: () =>
          json(200, { items: [CUT_SHORT] }),
      },
    );
    const app = await section();
    const again = await app.findByRole("button", { name: "다시 만들기" });
    expect((again as HTMLButtonElement).disabled).toBe(true);
    expect(
      app.getByText(/먼저 위에서 App Configuration Token을 등록하세요/),
    ).toBeTruthy();
  });

  test("connected: who installed it, how many it reaches, and the last notice", async () => {
    open(CONNECTED);
    const app = await section();
    expect(await app.findByText("연결됨")).toBeTruthy();
    expect(
      app.getByText(/^Slack 워크스페이스 hanbit · 박하린 님이 .+에 설치$/),
    ).toBeTruthy();
    expect(app.getByText("활성 5명 중 4명")).toBeTruthy();
    expect(app.getByText(/ · 보냄$/)).toBeTruthy();
    expect(app.queryByRole("button", { name: "Slack에 설치" })).toBeNull();
  });

  test("the name it has in Slack, and whose language it follows", async () => {
    open({
      ...CONNECTED,
      app_name: "Werft 알림 · 한빛",
      manifest_sync: { error: null, checked_at: AT },
    });
    const app = await section();
    expect(await app.findByText("Werft 알림 · 한빛")).toBeTruthy();
    expect(
      app.getByText(
        "Slack에서 보이는 이름은 프라이머리 오너의 화면 언어를 따릅니다.",
      ),
    ).toBeTruthy();
    expect(
      app.queryByText(/앱 이름을 확인하거나 바꾸지 못했습니다/),
    ).toBeNull();
  });

  test.each([
    ["config_token_inactive", /위에서 다시 등록하면 한 시간 안에/],
    ["slack_refused", /Slack이 이름을 바꾸는 요청을 거절했습니다/],
    ["no_answer", /Slack에서 답을 받지 못했습니다/],
  ] as const)("a name left as it was says why: %s", async (error, said) => {
    open({ ...CONNECTED, manifest_sync: { error, checked_at: AT } });
    const app = await section();
    expect(
      await app.findByText("Slack에서 앱 이름을 확인하거나 바꾸지 못했습니다"),
    ).toBeTruthy();
    expect(app.getByText(said).textContent).toContain(
      "그때까지 알림은 지금 이름으로 갑니다.",
    );
  });

  test("a test goes out once, and its result is asked after until it is known", async () => {
    let status: "sent" | "sending" = "sent";
    let reads = 0;
    // Loaded by an earlier file with no page, it takes itself for a server
    // and reads nothing on a timer.
    const server = environmentManager.isServer();
    environmentManager.setIsServer(() => false);
    try {
      const { api } = open(
        () => {
          reads += 1;
          return { ...CONNECTED, last_notice: { at: AT, status } };
        },
        {
          [`POST ${APP}/test-notice`]: () => {
            status = "sending";
            return json(200, { status: "queued" });
          },
        },
      );
      const user = await setupUser();
      const app = await section();
      await user.click(
        await app.findByRole("button", { name: "나에게 시험 알림" }),
      );
      expect(await app.findByText(/ · 보내는 중$/)).toBeTruthy();
      expect(app.getByText(/내 Slack으로 시험 알림을 보내는 중/)).toBeTruthy();
      expect(posts(api, `${APP}/test-notice`).map((call) => call.body)).toEqual(
        [null],
      );
      status = "sent";
      const before = reads;
      await waitFor(() => expect(app.getByText(/ · 보냄$/)).toBeTruthy(), {
        timeout: 6_000,
      });
      expect(reads > before).toBe(true);
    } finally {
      environmentManager.setIsServer(() => server);
    }
  }, 15_000);

  test("an admin who linked no account is told why, and where to link one", async () => {
    open({ ...CONNECTED, reaches_you: false });
    const app = await section();
    const button = await app.findByRole("button", { name: "나에게 시험 알림" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(
      app.getByText(
        /내 Slack 계정을 연결하지 않아 시험 알림을 받을 수 없습니다/,
      ),
    ).toBeTruthy();
    expect(
      app
        .getByRole("link", { name: "Slack 계정 연결하기" })
        .getAttribute("href"),
    ).toBe("/account#linked-accounts");
  });

  test("dropped in Slack: when it was found, and one button to install it again", async () => {
    open(DISCONNECTED);
    const app = await section();
    expect(await app.findByText("끊김")).toBeTruthy();
    expect(app.getByText(/에 확인했습니다/)).toBeTruthy();
    expect(app.getByRole("button", { name: "다시 설치" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "알림 연결 해제" })).toBeNull();
  });

  test("the notices it sends, whom to, and where the console says the same", async () => {
    open(CONNECTED);
    const table = await screen.findByRole("table", { name: "보내는 알림" });
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => {
          const [what, ...rest] = within(row).getAllByRole("cell");
          // A phone has the other two cells in one line under the first.
          const phone = what?.querySelector("[data-slot=table-summary]");
          expect(phone?.textContent).toBe(
            rest.map((cell) => cell.textContent).join(" · "),
          );
          return [what?.firstChild, ...rest].map((part) => part?.textContent);
        }),
    ).toEqual([
      [
        "어드민이 개인 API 키를 폐기함",
        "키 주인",
        "콘솔 위 알림 띠, 내 API 키",
      ],
      ["프라이머리 오너가 됨", "넘겨받은 사람", "콘솔 위 알림 띠"],
      ["프라이머리 오너를 넘김", "넘긴 사람", "콘솔 위 알림 띠, 감사 기록"],
      [
        "다른 어드민이 Werft 알림 앱을 해제하거나 삭제함",
        "프라이머리 오너",
        "콘솔 위 알림 띠, 감사 기록",
      ],
      ["어드민이 대화를 숨김", "프라이머리 오너", "세션 > 숨긴 대화"],
      [
        "말하던 대화를 어드민이 숨김",
        "그 대화에서 말한 사람",
        "그 대화의 주소",
      ],
      ["숨겨 달라고 부탁한 대화를 숨김", "부탁한 사람", "그 대화의 주소"],
      [
        "숨겨 달라고 부탁한 대화를 숨기지 않음",
        "부탁한 사람",
        "그 대화가 그대로 보임",
      ],
      [
        "대화 숨기기 부탁이 옴",
        "부탁한 사람이 아닌 어드민 모두",
        "세션 > 숨긴 대화",
      ],
      [
        "새 버전에서 승인할 Slack 앱이 생김",
        "그 앱을 승인할 수 있는 사람(어드민, 에이전트 관리자)",
        "에이전트 > Slack 앱 승인",
      ],
    ]);
  });

  test.each([
    [true, "알림 연결을 해제했습니다. 이제 알림은 콘솔에만 보입니다."],
    [false, /봇 토큰을 폐기해 달라고 한 요청을 확인하지 못했습니다/],
  ] as const)(
    "disconnecting asks first, then says how it went (token revoked: %p)",
    async (revoked, said) => {
      let app = CONNECTED;
      const { api } = open(() => app, {
        [`DELETE ${APP}`]: () => {
          app = NOT_INSTALLED;
          return json(200, {
            receipt_id: RECEIPT_ID,
            token_revoked: revoked,
          });
        },
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: "알림 연결 해제" }),
      );
      const deletes = () =>
        api.calls.filter((call) => call.method === "DELETE").length;
      const dialog = within(await screen.findByRole("dialog"));
      expect(deletes()).toBe(0);
      await user.click(dialog.getByRole("button", { name: "연결 해제" }));
      expect(await screen.findByText(said)).toBeTruthy();
      expect(deletes()).toBe(1);
      expect(await (await section()).findByText("설치 전")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "알림 연결 해제" }),
      ).toBeNull();
    },
  );

  test("a member is shown none of it, and the app is not asked for", async () => {
    const { api } = open(CONNECTED, {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await screen.findByRole("region", { name: "Slack" });
    for (const name of ["Werft 알림", "보내는 알림"]) {
      expect(screen.queryByRole("heading", { name })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "알림 연결 해제" })).toBeNull();
    expect(api.calls.filter((call) => call.path === APP)).toEqual([]);
  });

  test.each([
    ["en", "Werft Notifications", "4 of 5 active", "Send me a test"],
    ["ja", "Werft 通知", "有効な5名のうち4名", "自分にテスト通知"],
  ] as const)("reads in %s", async (locale, name, reach, button) => {
    open(CONNECTED, {}, locale);
    const app = await section(name);
    expect(await app.findByText(reach)).toBeTruthy();
    expect(app.getByRole("button", { name: button })).toBeTruthy();
  });
});

describe("back from Slack's approval", () => {
  const CALLBACK = `${SLACK}/callback`;
  const COMPLETE = `${APP}/install/complete`;
  const back = (search: string, answer: () => Response) =>
    renderAt(`${CALLBACK}?${search}`, {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${WORKSPACE}/slack/config-token`]: () => json(200, TOKEN),
      [`GET ${WORKSPACE}/slack/apps`]: () => json(200, { items: [LINK_APP] }),
      [`GET ${APP}`]: () => json(200, CONNECTED),
      [`POST ${COMPLETE}`]: answer,
    });

  test("the code is sent once, and the settings say it is installed", async () => {
    const { api, history } = back("state=state1&code=abc", () =>
      json(200, { receipt_id: RECEIPT_ID }),
    );
    expect(
      await screen.findByText(/^Werft 알림 앱을 설치했습니다\./),
    ).toBeTruthy();
    expect(history.location.pathname).toBe(SLACK);
    await waitFor(() =>
      expect(history.location.state.slackSystemInstalled).toBeUndefined(),
    );
    expect(posts(api, COMPLETE).map((call) => call.body)).toEqual([
      { state: "state1", code: "abc" },
    ]);
  });

  test("a refusal in Slack is said, with the way back", async () => {
    const { api } = back("state=state1&error=access_denied", () =>
      apiError(409, "SLACK_INSTALL_DENIED", "denied"),
    );
    expect(
      await screen.findByText(/^Slack에서 설치를 승인하지 않았습니다/),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Slack 설정으로" }).getAttribute("href"),
    ).toBe(SLACK);
    expect(posts(api, COMPLETE).map((call) => call.body)).toEqual([
      { state: "state1", error: "access_denied" },
    ]);
  });

  test("an install the key service kept from being stored says so", async () => {
    back("state=state1&code=abc", () => keyServiceError());
    expect(
      await screen.findByText((text) => text.includes(KEY_SERVICE_SAID)),
    ).toBeTruthy();
  });

  test("an address cut short is sent nowhere", async () => {
    const { api } = back("state=state1", () => json(500, {}));
    expect(await screen.findByText(/^설치 링크가 만료됐거나/)).toBeTruthy();
    expect(posts(api, COMPLETE)).toEqual([]);
  });
});
