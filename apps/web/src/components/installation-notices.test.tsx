import { describe, expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
} from "@werft-ai/contracts";
import { refusalNote, setupUser } from "@werft-ai/ui/test-support/dom";
import { meQuery } from "../api/queries.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const ME = "GET /v1/auth/me";
const NOTICES = "GET /v1/lost-checkpoint-notices";
const CLOSE = "POST /v1/lost-checkpoint-notices/close";
const FIRST = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const SECOND = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const LATER = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";

const notice = (id: string, sessions: number) => ({
  id,
  forgotten_at: "2026-11-24T09:12:44.000Z",
  sessions,
});
const twoStarts = { notices: [notice(FIRST, 2), notice(SECOND, 1)] };
const TEXT = "시험 설치: 다시 켜서 세션 3개의 맥락을 잃었습니다";

const banner = () =>
  document.querySelector<HTMLElement>("[data-slot=installation-notice]");
const shell = () => screen.findByRole("navigation", { name: "주요 메뉴" });

test("an owner is told once that everyone in the teams started as their manager", async () => {
  const told = /팀 역할이 팀 관리자와 팀 멤버로 나뉘었습니다/;
  const self = me();
  const open = () =>
    renderAt("/", {
      [ME]: () =>
        json(200, {
          ...self,
          user: self.user && {
            ...self.user,
            team_managers_made_at: "2026-12-27T00:00:00.000Z",
          },
        }),
      [NOTICES]: () => json(200, { notices: [] }),
    });
  const user = await setupUser();
  const before = open();
  expect(await screen.findByText(told)).toBeDefined();
  expect(
    screen.getByRole("link", { name: "팀 보기" }).getAttribute("href"),
  ).toBe("/teams");
  await user.click(screen.getByRole("button", { name: "닫기" }));
  expect(banner() === null).toBe(true);
  before.container.remove();
  open();
  await shell();
  expect(banner() === null).toBe(true);
});

describe("the banner for a linked Slack account that could not be checked", () => {
  const TEXTS = {
    unconfirmed:
      "Slack에서 계정을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
    unreadable:
      "Slack에서 계정을 확인하지 못했습니다. 워크스페이스 오너에게 Slack 연결을 확인해 달라고 알려 주세요.",
  } as const;

  test("`me` is asked again sooner while something of Slack is not told", async () => {
    const { slackNoticesRefetchMs } = await import(
      "./installation-notices.tsx"
    );
    expect(slackNoticesRefetchMs({ slack_account: "unconfirmed" })).toBe(
      30_000,
    );
    expect(
      slackNoticesRefetchMs({ slack_channel_members: { cause: "unknown" } }),
    ).toBe(30_000);
    expect(slackNoticesRefetchMs({})).toBe(60_000);
    expect(slackNoticesRefetchMs(undefined)).toBe(60_000);
  });

  test("says what is known, and goes with the lists read again once the account is told", async () => {
    let state: keyof typeof TEXTS | undefined = "unconfirmed";
    const { api, services } = renderAt("/sessions", {
      [ME]: () =>
        json(200, { ...memberMe(), ...(state && { slack_account: state }) }),
    });
    const lists = () =>
      api.calls.filter((call) => call.path === "/v1/sessions").length;
    // What the notice does by itself every half minute: `me` alone.
    const askAgain = () =>
      services.queryClient.refetchQueries({
        queryKey: meQuery(services.client).queryKey,
      });
    expect(await screen.findByText(TEXTS.unconfirmed)).toBeDefined();
    await waitFor(() => expect(lists() > 0).toBe(true));
    const before = lists();
    state = "unreadable";
    await askAgain();
    expect(await screen.findByText(TEXTS.unreadable)).toBeDefined();
    expect(screen.queryByText(TEXTS.unconfirmed) === null).toBe(true);
    expect(lists()).toBe(before);
    state = undefined;
    await askAgain();
    await waitFor(() => expect(banner() === null).toBe(true));
    await waitFor(() => expect(lists() > before).toBe(true));
  });
});

describe("the banner for a Slack app that cannot tell who is in its channels", () => {
  type Told = { cause: string; check_again_at?: string };
  const open = (told: Told, locale?: "ko" | "en" | "ja") =>
    renderAt(
      "/",
      { [ME]: () => json(200, { ...memberMe(), slack_channel_members: told }) },
      locale,
    );
  const text = () => banner()?.querySelector("p")?.textContent;
  const AGAIN = "2026-12-26T10:05:20.000Z";
  const at = (locale: string) =>
    new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date("2026-12-26T10:06:00.000Z"));

  const KO = "그동안 비공개 채널의 대화는 보이지 않을 수 있습니다.";
  const EN = "For now, conversations in private channels may not appear.";
  const JA = "その間、非公開チャンネルの会話は表示されないことがあります。";
  const WAIT = {
    ko: "1분쯤 뒤에 다시 확인합니다.",
    en: "Werft will check again in about a minute.",
    ja: "約1分後にもう一度確認します。",
  };
  const CASES: [Told, Record<"ko" | "en" | "ja", string>][] = [
    [
      { cause: "unreachable" },
      {
        ko: `Slack에 연결하지 못했습니다. ${KO} ${WAIT.ko}`,
        en: `Werft couldn't connect to Slack. ${EN} ${WAIT.en}`,
        ja: `Slack に接続できませんでした。 ${JA} ${WAIT.ja}`,
      },
    ],
    [
      { cause: "timeout" },
      {
        ko: `Slack의 응답이 시간 안에 오지 않았습니다. ${KO} ${WAIT.ko}`,
        en: `Slack didn't respond in time. ${EN} ${WAIT.en}`,
        ja: `時間内に Slack から応答がありませんでした。 ${JA} ${WAIT.ja}`,
      },
    ],
    [
      { cause: "rate_limited", check_again_at: AGAIN },
      {
        ko: `Slack이 요청이 많다며 잠시 거절했습니다. ${KO} ${at("ko")}에 다시 확인합니다.`,
        en: `Slack temporarily refused the request because there were too many. ${EN} Werft will check again at ${at("en")}.`,
        ja: `リクエストが多いため、Slack に一時的に拒否されました。 ${JA} ${at("ja")} にもう一度確認します。`,
      },
    ],
    [
      { cause: "disconnected" },
      {
        ko: `Slack 앱의 연결이 해제되어 있습니다. ${KO} 오너가 에이전트의 Slack 설정에서 앱을 다시 설치하면 다시 확인합니다.`,
        en: `The Slack app is disconnected. ${EN} Werft will check again after an owner reinstalls the app in the agent's Slack settings.`,
        ja: `Slack アプリの接続が解除されています。 ${JA} オーナーがエージェントの Slack 設定でアプリを再インストールすると、もう一度確認します。`,
      },
    ],
    [
      { cause: "credentials" },
      {
        ko: `Slack이 앱의 인증을 받아들이지 않았습니다. ${KO} 오너에게 에이전트의 Slack 설정에서 앱 연결을 확인해 달라고 요청하세요.`,
        en: `Slack didn't accept the app's credentials. ${EN} Ask an owner to check the app's connection in the agent's Slack settings.`,
        ja: `Slack がアプリの認証を受け付けませんでした。 ${JA} エージェントの Slack 設定でアプリの接続を確認するよう、オーナーに依頼してください。`,
      },
    ],
    [
      { cause: "missing_scope" },
      {
        ko: `Slack 앱에 채널 멤버를 읽을 권한이 없습니다. ${KO} 오너에게 에이전트의 Slack 설정에서 앱 권한을 갱신해 달라고 요청하세요.`,
        en: `The Slack app doesn't have permission to read channel members. ${EN} Ask an owner to update the app's permissions in the agent's Slack settings.`,
        ja: `Slack アプリにチャンネルメンバーを読み取る権限がありません。 ${JA} エージェントの Slack 設定でアプリの権限を更新するよう、オーナーに依頼してください。`,
      },
    ],
    [
      { cause: "unreadable" },
      {
        ko: `Slack의 응답을 읽지 못했습니다. ${KO} ${WAIT.ko}`,
        en: `Werft couldn't read Slack's response. ${EN} ${WAIT.en}`,
        ja: `Slack の応答を読み取れませんでした。 ${JA} ${WAIT.ja}`,
      },
    ],
    [
      { cause: "unknown" },
      {
        ko: `채널 멤버를 확인하지 못했습니다. 원인은 아직 알 수 없습니다. ${KO} ${WAIT.ko}`,
        en: `Werft couldn't check channel members. The cause isn't known yet. ${EN} ${WAIT.en}`,
        ja: `チャンネルメンバーを確認できませんでした。原因はまだわかりません。 ${JA} ${WAIT.ja}`,
      },
    ],
    [
      { cause: "not_linked" },
      {
        ko: "비공개 채널의 대화는 Slack 계정을 연결하면 보입니다. 연동 계정 보기",
        en: "Conversations in private channels appear once you link your Slack account. View linked accounts",
        ja: "非公開チャンネルの会話は、Slack アカウントを連携すると表示されます。 連携アカウントを見る",
      },
    ],
  ];
  for (const locale of ["ko", "en", "ja"] as const) {
    test.each(CASES)(`it reads in ${locale}: %j`, async (told, texts) => {
      open(told, locale);
      await waitFor(() => expect(text()).toBe(texts[locale]));
      expect(text()).not.toMatch(/장애|outage|障害/i);
    });
  }

  test("a person with no linked account is sent to where one is linked", async () => {
    open({ cause: "not_linked" });
    const link = await screen.findByRole("link", { name: "연동 계정 보기" });
    expect(link.getAttribute("href")).toBe("/account#linked-accounts");
  });

  test("a person with no linked account closes that note, and one of a failed check has nothing to close", async () => {
    let told: Told = { cause: "not_linked" };
    const { services } = renderAt("/", {
      [ME]: () => json(200, { ...memberMe(), slack_channel_members: told }),
    });
    const user = await setupUser();
    await waitFor(() => expect(banner() === null).toBe(false));
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(banner() === null).toBe(true));
    told = { cause: "credentials" };
    await services.queryClient.refetchQueries({
      queryKey: meQuery(services.client).queryKey,
    });
    await waitFor(() => expect(banner() === null).toBe(false));
    expect(screen.queryByRole("button", { name: "닫기" }) === null).toBe(true);
  });

  test("it goes, with the lists read again, once the members are read", async () => {
    let told: Told | undefined = { cause: "unknown" };
    const { api, services } = renderAt("/sessions", {
      [ME]: () =>
        json(200, {
          ...memberMe(),
          ...(told && { slack_channel_members: told }),
        }),
    });
    const lists = () =>
      api.calls.filter((call) => call.path === "/v1/sessions").length;
    await waitFor(() => expect(banner() === null).toBe(false));
    await waitFor(() => expect(lists() > 0).toBe(true));
    const before = lists();
    told = undefined;
    await services.queryClient.refetchQueries({
      queryKey: meQuery(services.client).queryKey,
    });
    await waitFor(() => expect(banner() === null).toBe(true));
    await waitFor(() => expect(lists() > before).toBe(true));
  });
});

describe("the banner for checkpoints a test installation gave up at start", () => {
  for (const [role, signedInAs] of [
    ["owner", me()],
    ["admin", me(undefined, "owner")],
  ] as const) {
    for (const path of ["/", "/agents", "/account"]) {
      test(`an ${role} sees it at the top of ${path}, counting the sessions of every start`, async () => {
        renderAt(path, {
          [ME]: () => json(200, signedInAs),
          [NOTICES]: () => json(200, twoStarts),
        });
        expect(await screen.findByText(TEXT)).toBeDefined();
        const main = document.getElementById("main");
        expect(main?.firstElementChild === banner()).toBe(true);
        expect(
          within(banner() as HTMLElement).getByRole("button", { name: "닫기" }),
        ).toBeDefined();
      });
    }
  }

  test("a member is shown nothing and the notices are not asked for", async () => {
    const { api } = renderAt("/sessions", {
      [ME]: () => json(200, memberMe()),
      [NOTICES]: () => json(200, twoStarts),
    });
    await shell();
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === "/v1/sessions")).toBe(true),
    );
    expect(banner() === null).toBe(true);
    expect(
      api.calls.filter((call) => call.path === "/v1/lost-checkpoint-notices"),
    ).toEqual([]);
  });

  test("nothing shows while no start gave anything up, or on a server from before the notices", async () => {
    for (const answer of [
      () => json(200, { notices: [] }),
      () => apiError(404, "NOT_FOUND", "no such route"),
    ]) {
      const { api } = renderAt("/", {
        [ME]: () => json(200, me()),
        [NOTICES]: answer,
      });
      await shell();
      await waitFor(() =>
        expect(
          api.calls.some((call) => call.path === "/v1/lost-checkpoint-notices"),
        ).toBe(true),
      );
      expect(banner() === null).toBe(true);
      // The page keeps its place as the first thing in <main>.
      expect(
        document.getElementById("main")?.querySelector("[data-slot]") != null,
      ).toBe(true);
    }
  });

  test("closing sends the ids that were read and the banner goes", async () => {
    const { api } = renderAt("/", {
      [ME]: () => json(200, me()),
      [NOTICES]: () => json(200, twoStarts),
      [CLOSE]: () => json(200, { notices: [] }),
    });
    await screen.findByText(TEXT);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(banner() === null).toBe(true));
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => [call.path, call.body]),
    ).toEqual([
      ["/v1/lost-checkpoint-notices/close", { ids: [FIRST, SECOND] }],
    ]);
  });

  test("more notices than one close takes go in several, and all that were read close", async () => {
    const many = Array.from({ length: 101 }, (_, index) =>
      notice(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, 1),
    );
    let open = many;
    const { api } = renderAt("/", {
      [ME]: () => json(200, me()),
      [NOTICES]: () => json(200, { notices: open }),
      [CLOSE]: async (request) => {
        const { ids } = (await request.json()) as { ids: string[] };
        open = open.filter((each) => !ids.includes(each.id));
        return json(200, { notices: open });
      },
    });
    // The count is of every open notice, as /readyz counts them.
    await screen.findByText(
      "시험 설치: 다시 켜서 세션 101개의 맥락을 잃었습니다",
    );
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(banner() === null).toBe(true));
    expect(
      api.calls
        .filter((call) => call.method === "POST")
        .map((call) => (call.body as { ids: string[] }).ids.length),
    ).toEqual([100, 1]);
  });

  test("a start that gave up more after the read stays on screen", async () => {
    renderAt("/", {
      [ME]: () => json(200, me()),
      [NOTICES]: () => json(200, twoStarts),
      [CLOSE]: () => json(200, { notices: [notice(LATER, 4)] }),
    });
    await screen.findByText(TEXT);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(
      await screen.findByText(
        "시험 설치: 다시 켜서 세션 4개의 맥락을 잃었습니다",
      ),
    ).toBeDefined();
  });

  test("closed by another owner, it goes when this one comes back to the page", async () => {
    let open = true;
    renderAt("/", {
      [ME]: () => json(200, me()),
      [NOTICES]: () => json(200, open ? twoStarts : { notices: [] }),
    });
    await screen.findByText(TEXT);
    open = false;
    // Away and back: the tab's queries read again.
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(banner() === null).toBe(true));
    focusManager.setFocused(undefined);
  });

  test("the shell is told how tall it is while it shows, for the pages that fill the screen", async () => {
    renderAt("/", {
      [ME]: () => json(200, me()),
      [NOTICES]: () => json(200, twoStarts),
      [CLOSE]: () => json(200, { notices: [] }),
    });
    await screen.findByText(TEXT);
    const main = document.getElementById("main") as HTMLElement;
    expect(main.style.getPropertyValue("--werft-shell-notice-h")).toBe(
      `${(banner() as HTMLElement).offsetHeight}px`,
    );
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(banner() === null).toBe(true));
    expect(main.style.getPropertyValue("--werft-shell-notice-h")).toBe("");
  });

  test("a close the server refuses keeps the banner and says so", async () => {
    renderAt("/", {
      [ME]: () => json(200, me()),
      [NOTICES]: () => json(200, twoStarts),
      [CLOSE]: () => apiError(503, "SERVICE_UNAVAILABLE", "down"),
    });
    await screen.findByText(TEXT);
    const user = await setupUser();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect((await refusalNote()).textContent).toStartWith("닫지 못했습니다.");
    expect(screen.getByText(TEXT)).toBeDefined();
    expect(
      (screen.getByRole("button", { name: "닫기" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  for (const [locale, text, button] of [
    [
      "en",
      "Test installation: a restart lost the context of 3 sessions",
      "Close",
    ],
    [
      "ja",
      "試験インストール: 再起動でセッション3件のコンテキストを失いました",
      "閉じる",
    ],
  ] as const) {
    test(`it reads in ${locale}`, async () => {
      renderAt(
        "/",
        { [ME]: () => json(200, me()), [NOTICES]: () => json(200, twoStarts) },
        locale,
      );
      expect(await screen.findByText(text)).toBeDefined();
      expect(
        within(banner() as HTMLElement).getByRole("button", { name: button }),
      ).toBeDefined();
    });
  }
});
const STATUS = "GET /v1/installation-status";
const quotaNote = () =>
  document.querySelector<HTMLElement>("[data-slot=no-disk-quota]");
const TEST_MODE =
  "시험용 설치라 작업 공간의 용량이 강제로 막히지 않습니다. 운영에는 쓰지 마세요.";
const QUOTA_OFF =
  "작업 공간의 용량이 강제로 막히지 않습니다. 세션 하나가 정한 용량을 잠깐 넘어 디스크를 채울 수 있습니다. 서버 운영자가 디스크를 준비하면 이 안내가 사라집니다.";
/** The settings the note's page reads, all at their defaults. */
const CONFIG = {
  ...Object.fromEntries(
    INSTALLATION_CONFIG_KEYS.map((key) => {
      const value = INSTALLATION_CONFIG[key].default;
      return [key, { value, default: value, saved: false, blocked: false }];
    }),
  ),
  session_archive: { available: true, reason: null },
};

describe("the note for a key service that does not open stored credentials", () => {
  const PAGE = "/settings/workspace/model-connections";
  const SINCE = "2026-12-27T00:00:00.000Z";
  const open = (
    trouble: { reason: string; since: string } | null,
    options: {
      locale?: "en" | "ja";
      signedInAs?: ReturnType<typeof me>;
    } = {},
  ) =>
    renderAt(
      PAGE,
      {
        [ME]: () => json(200, options.signedInAs ?? me()),
        [NOTICES]: () => json(200, { notices: [] }),
        [STATUS]: () =>
          json(200, {
            profile: "production",
            no_disk_quota: false,
            ...(trouble === null ? {} : { key_service_trouble: trouble }),
          }),
        "GET /v1/installation/settings/connections": () =>
          json(200, {
            items: [],
            credential_hosts: null,
            endpoint_defaults: {},
          }),
      },
      options.locale,
    );
  const note = () =>
    document.querySelector<HTMLElement>("[data-slot=key-service-trouble]");

  test.each([
    ["no_answer", "부터 답하지 않습니다.", "다시 연결되면"],
    ["no_credentials", "로그인하지 못해", "다시 연결되면"],
    ["key_disabled", "키가 꺼져 있거나 삭제될 예정", "키를 다시 쓸 수 있게"],
    ["key_missing", "부터 찾을 수 없습니다", "키를 다시 쓸 수 있게"],
    ["no_permission", "부터 서버에 없습니다", "키를 다시 쓸 수 있게"],
    ["refused", "요청을 거절합니다", "키를 다시 쓸 수 있게"],
  ])(
    "%s is told on the model connections with what follows from it",
    async (reason, cause, after) => {
      open({ reason, since: SINCE });
      await waitFor(() => expect(note() === null).toBe(false));
      const text = note()?.textContent ?? "";
      expect(text).toContain(cause);
      expect(text).toContain(after);
      expect(text).toContain("12월 27일");
    },
  );

  test.each([
    ["en", "has not answered since December 27"],
    ["ja", "12月27日"],
  ] as const)("it is told in %s", async (locale, text) => {
    open({ reason: "no_answer", since: SINCE }, { locale });
    await waitFor(() => expect(note()?.textContent ?? "").toContain(text));
  });

  test("nothing shows while the server names no trouble", async () => {
    const { api, services } = open(null);
    await waitFor(() =>
      expect(
        api.calls.some((call) => call.path === "/v1/installation-status"),
      ).toBe(true),
    );
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect(note() === null).toBe(true);
  });
});

describe("how much is left of the disk the workspaces are on", () => {
  const GIB = 1024 ** 3;
  const measured = (state: "enough" | "low", free: number) => ({
    state,
    free_bytes: free * GIB,
    total_bytes: 60 * GIB,
    low_below_bytes: 9 * GIB,
  });
  const open = (disk: () => unknown, locale?: "en" | "ja") =>
    renderAt(
      "/settings/workspace/limits",
      {
        [ME]: () => json(200, me()),
        [NOTICES]: () => json(200, { notices: [] }),
        [STATUS]: () =>
          json(200, {
            profile: "production",
            no_disk_quota: false,
            workspace_disk: disk(),
          }),
        "GET /v1/installation-config": () => json(200, CONFIG),
      },
      locale,
    );
  const row = () => document.getElementById("workspace_disk");
  const warning = () =>
    document.querySelector<HTMLElement>("[data-slot=low-disk]");
  const DOCS =
    "https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/storage/";

  test("the warning comes with little left and goes with more, and both sizes always show", async () => {
    let disk = measured("enough", 20);
    const { services } = open(() => disk);
    const again = () => services.queryClient.refetchQueries({ type: "active" });
    await waitFor(() =>
      expect(row()?.textContent ?? "").toContain("20GB / 60GB"),
    );
    expect(warning() === null).toBe(true);
    expect(row()?.textContent).not.toContain("얼마 남지 않음");
    disk = measured("low", 8.5);
    await again();
    await waitFor(() => expect(warning() === null).toBe(false));
    expect(warning()?.textContent).toContain(
      "디스크가 얼마 남지 않았습니다. 남은 양은 전체 60GB 중 8.5GB입니다.",
    );
    expect(
      within(warning() as HTMLElement)
        .getByRole("link", { name: /확인하는 법/ })
        .getAttribute("href"),
    ).toBe(`${DOCS}#disk-warning`);
    expect(row()?.textContent).toContain("8.5GB / 60GB (얼마 남지 않음)");
    disk = measured("enough", 20);
    await again();
    await waitFor(() => expect(warning() === null).toBe(true));
  });

  test.each([
    [
      "unreadable",
      "남은 디스크를 재지 못했습니다. 서버에서 직접 확인하세요.",
      "재지 못함",
      1,
      "#disk-warning",
    ],
    [
      "cluster",
      "Werft가 재지 않습니다. 클러스터에서 확인하세요.",
      "재지 않음",
      0,
      "#kubernetes-storage",
    ],
  ])(
    "not measured (%s), it says so, with no size and a way to check",
    async (reason, says, value, marks, anchor) => {
      open(() => ({ state: "unmeasured", reason }));
      const user = await setupUser();
      await waitFor(() => expect(row()?.textContent ?? "").toContain(says));
      const text = row()?.textContent ?? "";
      expect(text).toContain(value);
      expect(text).not.toContain("GB");
      // Only what should have been measured is marked as a warning.
      expect(
        row()?.querySelectorAll("[data-slot=setting-row-end] svg").length,
      ).toBe(marks);
      expect(warning() === null).toBe(true);
      await user.click(
        within(row() as HTMLElement).getByRole("button", {
          name: /남은 디스크/,
        }),
      );
      expect(
        (await screen.findByRole("link", { name: /확인하는 법/ })).getAttribute(
          "href",
        ),
      ).toBe(`${DOCS}${anchor}`);
    },
  );

  test("an API that does not say leaves no row", async () => {
    const { services } = open(() => undefined);
    await screen.findByRole("heading", { name: "보관과 삭제" });
    await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
    expect([row() === null, warning() === null]).toEqual([true, true]);
  });

  test.each([
    ["en", "Little disk space is left: 8.5 GB of 60 GB.", "Free disk space"],
    ["ja", "ディスクの残りが少なくなっています。", "ディスクの残り"],
  ] as const)("it reads in %s", async (locale, text, title) => {
    open(() => measured("low", 8.5), locale);
    await waitFor(() => expect(warning()?.textContent ?? "").toContain(text));
    expect(row()?.textContent).toContain(title);
  });
});

describe("the note for an installation without a disk quota", () => {
  const SETTINGS = "/settings/workspace/limits";
  const answers = (profile: "test" | "production", signedInAs = me()) => ({
    [ME]: () => json(200, signedInAs),
    [NOTICES]: () => json(200, { notices: [] }),
    [STATUS]: () => json(200, { profile, no_disk_quota: true }),
    "GET /v1/installation-config": () => json(200, CONFIG),
  });
  const asked = (api: { calls: { path: string }[] }) =>
    api.calls.some((call) => call.path === "/v1/installation-status");

  for (const [role, signedInAs] of [
    ["owner", me()],
    ["admin", me(undefined, "owner")],
  ] as const) {
    for (const [profile, text] of [
      ["test", TEST_MODE],
      ["production", QUOTA_OFF],
    ] as const) {
      test(`an ${role} of a ${profile} installation reads it on the session rules, with a link to the guide and nothing to close`, async () => {
        renderAt(SETTINGS, answers(profile, signedInAs));
        expect(await screen.findByText(text, { exact: false })).toBeDefined();
        const note = quotaNote() as HTMLElement;
        expect(
          within(note)
            .getByRole("link", { name: /준비하는 법/ })
            .getAttribute("href"),
        ).toBe(
          "https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/prepare-storage/",
        );
        expect(within(note).queryByRole("button") === null).toBe(true);
      });
    }

    test(`an ${role} is not shown it on /, whose to-dos ask for the status`, async () => {
      const { api, services } = renderAt(
        "/",
        answers("production", signedInAs),
      );
      await shell();
      await waitFor(() => expect(asked(api)).toBe(true));
      await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
      expect(quotaNote() === null).toBe(true);
    });

    for (const path of ["/agents", "/account"]) {
      test(`an ${role} is not shown it on ${path}, and the status is not asked for`, async () => {
        const { api } = renderAt(path, answers("production", signedInAs));
        await shell();
        await waitFor(() =>
          expect(
            api.calls.some(
              (call) => call.path === "/v1/lost-checkpoint-notices",
            ),
          ).toBe(true),
        );
        expect(quotaNote() === null).toBe(true);
        expect(asked(api)).toBe(false);
      });
    }
  }

  for (const [name, answer] of [
    [
      "with the quota on",
      () => json(200, { profile: "test", no_disk_quota: false }),
    ],
    [
      "on a server from before the status",
      () => apiError(404, "NOT_FOUND", "no such route"),
    ],
  ] as const) {
    test(`nothing shows ${name}`, async () => {
      const { api, services } = renderAt(SETTINGS, {
        ...answers("test"),
        [STATUS]: answer,
      });
      await shell();
      await waitFor(() => expect(asked(api)).toBe(true));
      await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
      expect(quotaNote() === null).toBe(true);
    });
  }

  for (const path of ["/", SETTINGS]) {
    test(`a member is shown nothing on ${path} and the status is not asked for`, async () => {
      const { api, services } = renderAt(path, answers("test", memberMe()));
      await shell();
      // The shell is drawn, so every query it asks has started.
      await waitFor(() => expect(services.queryClient.isFetching()).toBe(0));
      expect(quotaNote() === null).toBe(true);
      expect(asked(api)).toBe(false);
    });
  }

  for (const [locale, test_, production] of [
    [
      "en",
      "This is a test installation, so workspace size is not enforced. Do not use it in production.",
      "Workspace size is not enforced. A session can go over its size for a while and fill the disk.",
    ],
    [
      "ja",
      "試験用のインストールのため、作業スペースの容量が強制されていません。運用には使わないでください。",
      "作業スペースの容量が強制されていません。セッションが一時的に容量を超え、ディスクを埋めることがあります。",
    ],
  ] as const) {
    for (const [profile, text] of [
      ["test", test_],
      ["production", production],
    ] as const) {
      test(`it reads in ${locale} on a ${profile} installation`, async () => {
        renderAt(SETTINGS, answers(profile), locale);
        expect(await screen.findByText(text, { exact: false })).toBeDefined();
      });
    }
  }
});
