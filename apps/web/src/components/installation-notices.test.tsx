import { describe, expect, test } from "bun:test";
import { focusManager } from "@tanstack/react-query";
import {
  INSTALLATION_CONFIG,
  INSTALLATION_CONFIG_KEYS,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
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
  const told = /지금 팀에 있던 사람은 모두 팀 관리자로 시작했습니다/;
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
  ).toBe("/members/teams");
  await user.click(screen.getByRole("button", { name: "닫기" }));
  expect(banner() === null).toBe(true);
  before.container.remove();
  open();
  await shell();
  expect(banner() === null).toBe(true);
});

describe("the banner for the new primary owner", () => {
  const TOLD = "이 워크스페이스의 프라이머리 오너가 되었습니다.";
  const named = (since: string) => {
    const self = me();
    return {
      ...self,
      user: self.user && { ...self.user, primary_owner_since: since },
    };
  };
  const open = (signedInAs: ReturnType<typeof me>) =>
    renderAt("/", {
      [ME]: () => json(200, signedInAs),
      [NOTICES]: () => json(200, { notices: [] }),
    });

  test("closing is kept for that naming alone: a later one shows again", async () => {
    const first = "2026-12-20T00:00:00.000Z";
    const user = await setupUser();
    const before = open(named(first));
    expect(await screen.findByText(TOLD)).toBeDefined();
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(banner() === null).toBe(true);
    before.container.remove();

    const again = open(named(first));
    await shell();
    expect(banner() === null).toBe(true);
    again.container.remove();

    open(named("2026-12-22T00:00:00.000Z"));
    expect(await screen.findByText(TOLD)).toBeDefined();
  });

  test("the deletions booked by then are told with when they begin and where to call them off", async () => {
    const self = named("2026-12-24T00:00:00.000Z");
    open({
      ...self,
      user: self.user && {
        ...self.user,
        booked_deletions: { count: 1, first_at: "2026-12-27T03:00:00.000Z" },
      },
    });
    await screen.findByText(
      /삭제를 예약한 대화가 1개 있습니다\. 12월 27일 .*에 삭제를 시작하고, 그 전까지 취소할 수 있습니다\./,
    );
    expect(
      screen.getByRole("link", { name: "숨긴 대화 열기" }).getAttribute("href"),
    ).toBe("/sessions/hidden");
  });

  test("the deletions let go are told until closed, and again for a later one", async () => {
    const self = me();
    const released = (count: number, at: string) =>
      open({
        ...self,
        user: self.user && { ...self.user, deletions_released: { count, at } },
      });
    const user = await setupUser();
    const first = released(2, "2026-12-24T03:00:00.000Z");
    await screen.findByText(
      /^예약한 대화 삭제 2개가 12월 24일.*에 풀렸습니다\. 대화는 삭제되지 않았고 숨긴 채로 있습니다\./,
    );
    expect(
      screen.getByRole("link", { name: "숨긴 대화 열기" }).getAttribute("href"),
    ).toBe("/sessions/hidden");
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(banner() === null).toBe(true);
    first.container.remove();

    released(1, "2026-12-25T03:00:00.000Z");
    await screen.findByText(
      /^예약한 대화 삭제 1개가 12월 25일.*에 풀렸습니다\./,
    );
  });

  test("nobody the server gives no date is told", async () => {
    open(me());
    await shell();
    expect(banner() === null).toBe(true);
  });
});

describe("the banner for keys an admin revoked", () => {
  const LATEST = "2026-12-22T00:00:00.000Z";
  const EARLIER = "2026-12-20T00:00:00.000Z";
  // A member: nothing about it depends on what they may manage.
  const open = (keys: { name: string | null; revoked_at: string }[]) => {
    const self = memberMe();
    return renderAt("/", {
      [ME]: () =>
        json(200, {
          ...self,
          user: self.user && {
            ...self.user,
            ...(keys.length > 0 && { api_keys_revoked: keys }),
          },
        }),
    });
  };

  test("the owner sees which key, that an admin did it, and the way to their keys", async () => {
    open([{ name: "laptop", revoked_at: LATEST }]);
    expect(
      await screen.findByText(/^어드민이 내 API 키를 폐기했습니다: laptop/),
    ).toBeDefined();
    expect(
      within(banner() as HTMLElement)
        .getByRole("link", { name: "내 API 키 보기" })
        .getAttribute("href"),
    ).toBe("/account#api-keys");
  });

  test("a key without a name reads as the key list shows it", async () => {
    open([{ name: null, revoked_at: LATEST }]);
    expect(
      await screen.findByText(/^어드민이 내 API 키를 폐기했습니다: 이름 없음/),
    ).toBeDefined();
  });

  test("nobody the server names no key to is told: another person, or 14 days on", async () => {
    open([]);
    await shell();
    expect(banner() === null).toBe(true);
  });

  test("closing holds until another key is revoked, and several are counted", async () => {
    const first = { name: "laptop", revoked_at: EARLIER };
    const user = await setupUser();
    const before = open([first]);
    await screen.findByText(/laptop/);
    await user.click(screen.getByRole("button", { name: "닫기" }));
    expect(banner() === null).toBe(true);
    before.container.remove();

    const again = open([first]);
    await shell();
    expect(banner() === null).toBe(true);
    again.container.remove();

    open([{ name: "script", revoked_at: LATEST }, first]);
    expect(
      await screen.findByText(/^어드민이 내 API 키 2개를 폐기했습니다/),
    ).toBeDefined();
  });
});

describe("the banners each login closes for itself", () => {
  const AT = "2026-12-24T06:05:00.000Z";
  const WHEN = new Intl.DateTimeFormat("ko", {
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(AT));
  const HERE = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b11";
  const THERE = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c22";
  type User = NonNullable<ReturnType<typeof me>["user"]>;
  const open = (told: Partial<User>, login = HERE) => {
    const self = me();
    return renderAt("/", {
      [ME]: () =>
        json(200, {
          ...self,
          user: self.user && {
            ...self.user,
            ...told,
            login_session_id: login,
          },
        }),
      [NOTICES]: () => json(200, { notices: [] }),
    });
  };
  const given = (password: boolean) => ({
    primary_owner_given: { at: AT, to_name: "김도현", password },
  });
  const ended = (by_name: string | null) => ({
    slack_notices_ended: { at: AT, by_name },
  });

  const changed = (
    ...changes: ["linked" | "unlinked", string | null][]
  ): Partial<User> => ({
    login_methods_changed: changes.map(([change, method]) => ({
      at: AT,
      change,
      method,
    })),
  });

  type Added = NonNullable<User["owners_added"]>[number];
  const added = (...owners: [string, Added["via"]][]): Partial<User> => ({
    owners_added: owners.map(([owner_name, via]) => ({
      at: AT,
      owner_name,
      by_name: via.endsWith("operator") ? null : "지수",
      via,
    })),
  });

  test.each([
    [
      "a way to sign in connected",
      changed(["linked", "Google"]),
      `${WHEN}에 내 계정에 로그인 수단이 연결되었습니다: Google. 내가 하지 않았다면 바로 연결을 해제하고 워크스페이스 어드민에게 알리세요. 내 로그인 수단 보기`,
    ],
    [
      "the password removed",
      changed(["unlinked", null]),
      `${WHEN}에 내 계정에서 로그인 수단의 연결이 해제되었습니다: 비밀번호. 내가 하지 않았다면 바로 워크스페이스 어드민에게 알리세요. 내 로그인 수단 보기`,
    ],
    [
      "several changes, each named",
      changed(["unlinked", null], ["linked", "Google"]),
      "내 계정의 로그인 수단이 2번 바뀌었습니다: 비밀번호 해제 및 Google 연결. 내가 하지 않은 것이 있다면 바로 로그인 수단을 확인하고 워크스페이스 어드민에게 알리세요. 내 로그인 수단 보기",
    ],
    [
      "an admin another admin made",
      added(["민호", "role_change"]),
      `${WHEN}에 지수 님이 민호 님을 어드민으로 바꿨습니다. 모르는 일이라면 바꾼 사람이나 다른 어드민에게 물어보세요. 구성원 보기`,
    ],
    [
      "an admin who joined by an invite",
      added(["민호", "invite"]),
      `${WHEN}에 지수 님이 어드민으로 초대한 민호 님이 가입했습니다. 모르는 일이라면 초대한 사람이나 다른 어드민에게 물어보세요. 구성원 보기`,
    ],
    [
      "an admin who joined by the reader's own invite",
      added(["민호", "own_invite"]),
      `${WHEN}에 회원님이 어드민으로 초대한 민호 님이 가입했습니다. 직접 초대하지 않았다면 바로 다른 어드민에게 알리세요. 구성원 보기`,
    ],
    [
      "an admin the server's operator made",
      added(["민호", "operator"]),
      `${WHEN}에 서버 운영자가 민호 님을 어드민으로 정했습니다. 모르는 일이라면 서버 운영자에게 물어보세요. 구성원 보기`,
    ],
    [
      "the reader, made an admin by another admin",
      added(["민호", "you_by_role_change"]),
      `${WHEN}에 지수 님이 회원님을 어드민으로 바꿨습니다. 모르는 일이라면 바꾼 사람이나 다른 어드민에게 물어보세요. 구성원 보기`,
    ],
    [
      "the reader, made an admin by the server's operator",
      added(["민호", "you_by_operator"]),
      `${WHEN}에 서버 운영자가 회원님을 어드민으로 정했습니다. 모르는 일이라면 서버 운영자에게 물어보세요. 구성원 보기`,
    ],
    [
      "the reader among several admins",
      added(
        ["유나", "invite"],
        ["민호", "you_by_role_change"],
        ["민호", "you_by_operator"],
      ),
      "어드민이 3번 추가되었습니다: 유나 님(지수 님이 초대), 회원님(지수 님이 변경) 및 회원님(서버 운영자가 지정). 모르는 일이 있다면 추가한 사람이나 다른 어드민에게 물어보세요. 구성원 보기",
    ],
    [
      "several admins, each with who made them",
      added(
        ["민호", "role_change"],
        ["유나", "invite"],
        ["도윤", "own_invite"],
        ["서준", "operator"],
      ),
      "어드민이 4번 추가되었습니다: 민호 님(지수 님이 변경), 유나 님(지수 님이 초대), 도윤 님(회원님이 초대) 및 서준 님(서버 운영자가 지정). 모르는 일이 있다면 추가한 사람이나 다른 어드민에게 물어보세요. 구성원 보기",
    ],
    [
      "a transfer, with a password",
      given(true),
      `${WHEN}에 프라이머리 오너를 김도현 님에게 넘겼습니다. 내가 하지 않았다면 바로 비밀번호를 바꾸고 다른 어드민에게 알리세요.`,
    ],
    [
      "a transfer, with SSO alone",
      given(false),
      `${WHEN}에 프라이머리 오너를 김도현 님에게 넘겼습니다. 내가 하지 않았다면 바로 로그인 서비스의 계정을 확인하고 다른 어드민에게 알리세요.`,
    ],
    [
      "the Slack app taken out by a person",
      ended("김도현"),
      `${WHEN}에 김도현 님이 Slack에서 Werft 앱을 해제했습니다. 앱이 없는 동안 보안 알림은 콘솔에만 보입니다. Slack 설정 보기`,
    ],
    [
      "the Slack app ended in Slack",
      ended(null),
      `${WHEN}에 Slack의 Werft 앱 연결이 끊긴 것을 확인했습니다. 앱이 없는 동안 보안 알림은 콘솔에만 보입니다. Slack 설정 보기`,
    ],
  ])("%s", async (_label, told, text) => {
    open(told as Partial<User>);
    await waitFor(() =>
      expect(banner()?.querySelector("p")?.textContent).toBe(text),
    );
  });

  test.each([
    ["a transfer", given(true)],
    ["the Slack app's end", ended("김도현")],
    ["a way to sign in connected", changed(["linked", "Google"])],
    ["an admin added", added(["민호", "role_change"])],
  ])("%s closed in one login still shows in another", async (_label, told) => {
    const user = await setupUser();
    const here = open(told as Partial<User>);
    await user.click(await screen.findByRole("button", { name: "닫기" }));
    expect(banner() === null).toBe(true);
    here.container.remove();

    const again = open(told as Partial<User>);
    await shell();
    expect(banner() === null).toBe(true);
    again.container.remove();

    open(told as Partial<User>, THERE);
    expect(await screen.findByRole("button", { name: "닫기" })).toBeDefined();
  });
});

describe("the banner for a linked Slack account that could not be checked", () => {
  const TEXTS = {
    unconfirmed:
      "Slack에서 계정을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
    unreadable:
      "Slack에서 계정을 확인하지 못했습니다. 워크스페이스 어드민에게 Slack 연결을 확인해 달라고 알려 주세요.",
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
        ko: `Slack 앱의 연결이 해제되어 있습니다. ${KO} 어드민이 에이전트의 Slack 설정에서 앱을 다시 설치하면 다시 확인합니다.`,
        en: `The Slack app is disconnected. ${EN} Werft will check again after an admin reinstalls the app in the agent's Slack settings.`,
        ja: `Slack アプリの接続が解除されています。 ${JA} 管理者がエージェントの Slack 設定でアプリを再インストールすると、もう一度確認します。`,
      },
    ],
    [
      { cause: "credentials" },
      {
        ko: `Slack이 앱의 인증을 받아들이지 않았습니다. ${KO} 어드민에게 에이전트의 Slack 설정에서 앱 연결을 확인해 달라고 요청하세요.`,
        en: `Slack didn't accept the app's credentials. ${EN} Ask an admin to check the app's connection in the agent's Slack settings.`,
        ja: `Slack がアプリの認証を受け付けませんでした。 ${JA} エージェントの Slack 設定でアプリの接続を確認するよう、管理者に依頼してください。`,
      },
    ],
    [
      { cause: "missing_scope" },
      {
        ko: `Slack 앱에 채널 멤버를 읽을 권한이 없습니다. ${KO} 어드민에게 에이전트의 Slack 설정에서 앱 권한을 갱신해 달라고 요청하세요.`,
        en: `The Slack app doesn't have permission to read channel members. ${EN} Ask an admin to update the app's permissions in the agent's Slack settings.`,
        ja: `Slack アプリにチャンネルメンバーを読み取る権限がありません。 ${JA} エージェントの Slack 設定でアプリの権限を更新するよう、管理者に依頼してください。`,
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

  test("closed by another administrator, it goes when this one comes back to the page", async () => {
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
    const failed = await within(banner() as HTMLElement).findByRole("alert");
    expect(failed.textContent).toStartWith("닫지 못했습니다.");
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
          "https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/prepare-xfs/",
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
      "試験用のインストールのため、作業領域の容量が強制されていません。運用には使わないでください。",
      "作業領域の容量が強制されていません。セッションが一時的に容量を超え、ディスクを埋めることがあります。",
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

describe("how often an open console asks for the installation status", () => {
  test("a failed ask during an API restart keeps asking; a server without the route ends it", async () => {
    const { ApiError } = await import("@werft-ai/client");
    const { installationStatusRefetchMs } = await import(
      "./installation-notices.tsx"
    );
    expect(installationStatusRefetchMs(null)).toBe(60_000);
    expect(
      installationStatusRefetchMs(
        new ApiError(0, "NETWORK_ERROR", "fetch failed"),
      ),
    ).toBe(60_000);
    expect(
      installationStatusRefetchMs(new ApiError(503, "NOT_READY", "starting")),
    ).toBe(60_000);
    expect(
      installationStatusRefetchMs(
        new ApiError(404, "NOT_FOUND", "Resource not found"),
      ),
    ).toBe(false);
  });
});
