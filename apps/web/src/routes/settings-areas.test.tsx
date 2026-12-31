import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { AnyRoute } from "@tanstack/react-router";
import type { AuthMeResponse } from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { en } from "../i18n/en.ts";
import { LOCALES } from "../i18n/i18n.tsx";
import { ja } from "../i18n/ja.ts";
import { ko } from "../i18n/ko.ts";
import { assignedAgents } from "../test-support/agent-admins.ts";
import {
  coAdminMe,
  EMPTY_ACCOUNT,
  json,
  me,
  memberMe,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, within, waitFor } = await appHarness();
const routerModule = await import("../router.tsx");

afterEach(() => setViewport({ width: 1440, height: 900 }));

const links = (root: HTMLElement) =>
  within(root)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);

// The sidebar's list on a settings page: each heading and the rows under it.
const groups = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole("group")
    .map((group) => [
      group.querySelector("[data-slot=app-nav-group]")?.textContent,
      links(group),
    ]);

const mainNav = () => screen.findByRole("navigation", { name: "주요 메뉴" });
const underNav = () => screen.findByRole("navigation", { name: "더보기" });

const SETTINGS = "/settings/workspace";
// The design's four groups and their rows, in its order.
const MENU = {
  ko: [
    ["기본", "일반", "AI 모델", "스킬"],
    ["연결", "Slack", "GitHub", "MCP 서버", "비밀 값", "모니터링"],
    ["실행 환경", "외부 사이트 접속", "세션 규칙", "응답 서버", "패키지 보안"],
    ["관리", "멤버", "팀", "역할과 권한", "로그인", "API 키", "감사 기록"],
  ],
  en: [
    ["Basics", "General", "AI models", "Skills"],
    ["Connections", "Slack", "GitHub", "MCP servers", "Secrets", "Monitoring"],
    [
      "Runtime",
      "Website access",
      "Session rules",
      "Response servers",
      "Package security",
    ],
    [
      "Manage",
      "Members",
      "Teams",
      "Roles and permissions",
      "Sign-in",
      "API keys",
      "Audit log",
    ],
  ],
  ja: [
    ["基本", "一般", "AI モデル", "スキル"],
    ["接続", "Slack", "GitHub", "MCP サーバー", "シークレット", "モニタリング"],
    [
      "実行環境",
      "外部サイトへのアクセス",
      "セッションルール",
      "応答サーバー",
      "パッケージセキュリティ",
    ],
    [
      "管理",
      "メンバー",
      "チーム",
      "ロールと権限",
      "ログイン",
      "API キー",
      "監査ログ",
    ],
  ],
} as const;
const PATHS = [
  [SETTINGS, `${SETTINGS}/model-connections`, `${SETTINGS}/skills`],
  [
    `${SETTINGS}/integrations/slack`,
    `${SETTINGS}/integrations/github`,
    `${SETTINGS}/mcp-servers`,
    `${SETTINGS}/secrets`,
    `${SETTINGS}/monitoring`,
  ],
  [
    `${SETTINGS}/network-access`,
    `${SETTINGS}/limits`,
    `${SETTINGS}/conversation-runtimes`,
    "/package-security",
  ],
  [
    "/members",
    "/teams",
    `${SETTINGS}/permissions`,
    `${SETTINGS}/login`,
    `${SETTINGS}/api-keys`,
    "/audit-log",
  ],
];
const menuIn = (locale: keyof typeof MENU) =>
  MENU[locale].map(([group, ...rows], at) => [
    group as string,
    rows.map((row, n) => [row as string, PATHS[at]?.[n] ?? null]),
  ]);

describe("settings in the app sidebar", () => {
  for (const locale of LOCALES) {
    test(`an owner's settings are the design's four groups, in ${locale}`, async () => {
      renderAt(
        `${SETTINGS}/permissions`,
        { "GET /v1/auth/me": () => json(200, me()) },
        locale,
      );
      const nav = await screen.findByRole("navigation", {
        name: { ko, en, ja }[locale]["nav.label"],
      });
      await waitFor(() => expect(groups(nav)).toEqual(menuIn(locale)));
    });

    test(`the phone's list of the settings has the same groups, in ${locale}`, async () => {
      setViewport({ width: 390, height: 844 });
      renderAt(
        "/more/settings",
        { "GET /v1/auth/me": () => json(200, me()) },
        locale,
      );
      const main = await screen.findByRole("main");
      await waitFor(() =>
        expect(
          [...main.querySelectorAll<HTMLElement>("section")].map((group) => [
            within(group).getByRole("heading").textContent,
            links(group),
          ]),
        ).toEqual(menuIn(locale)),
      );
    });
  }

  test("the settings take the menu's place, with the way back in the foot", async () => {
    renderAt(SETTINGS, { "GET /v1/auth/me": () => json(200, me()) });
    const nav = await mainNav();
    await within(nav).findByRole("link", { name: "MCP 서버" });
    expect(nav.querySelector("[data-slot=app-nav-title]")?.textContent).toBe(
      "워크스페이스 설정",
    );
    for (const name of ["수신함", "현황", "성과"])
      expect(screen.queryByRole("link", { name }) === null).toBe(true);
    // Right above the person.
    const foot = document.querySelector(
      "[data-slot=app-nav-foot]",
    ) as HTMLElement;
    expect(links(foot)).toEqual([["메뉴로 돌아가기", "/inbox"]]);
    expect(foot.firstElementChild?.getAttribute("data-slot")).toBe(
      "app-nav-item",
    );
    expect(foot.lastElementChild?.getAttribute("aria-label")).toBe(
      "사용자 메뉴",
    );
  });

  test("the way back takes an owner to the menu's first row", async () => {
    const { history } = renderAt(`${SETTINGS}/login`, {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("link", { name: "메뉴로 돌아가기" }),
    );
    await waitFor(() => expect(history.location.pathname).toBe("/inbox"));
    const nav = await mainNav();
    await within(nav).findByRole("link", { name: /^수신함/ });
    expect(
      screen.queryByRole("link", { name: "메뉴로 돌아가기" }) === null,
    ).toBe(true);
    expect(nav.querySelector("[data-slot=app-nav-title]") === null).toBe(true);
  });

  // The package list still opens for a member by its address.
  test("[보안] a member on a settings page keeps the menu's rows, with no settings among them", async () => {
    renderAt(`${SETTINGS}/runtime/packages`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    await waitFor(async () =>
      expect([...links(await mainNav()), ...links(await underNav())]).toEqual([
        ["수신함", "/inbox"],
        ["전체", "/agents"],
        ["에이전트 모두 보기 0", "/agents"],
        ["세션", "/my-sessions"],
        ["현황", "/operations/usage"],
      ]),
    );
    expect(
      screen.queryByRole("link", { name: "메뉴로 돌아가기" }) === null,
    ).toBe(true);
  });

  test("the response servers row shows once its page is registered, after the session rules", async () => {
    const PAGE = `${SETTINGS}/conversation-runtimes`;
    const create = routerModule.createAppRouter;
    const registered = spyOn(
      routerModule,
      "createAppRouter",
    ).mockImplementation((...args) => {
      const router = create(...args);
      const routes = router.routesByPath as Record<string, AnyRoute>;
      routes[PAGE] = routes[SETTINGS] as AnyRoute;
      return router;
    });
    try {
      renderAt(SETTINGS, { "GET /v1/auth/me": () => json(200, me()) });
      const runtime = await within(await mainNav()).findByRole("group", {
        name: "실행 환경",
      });
      expect(links(runtime)).toEqual([
        ["외부 사이트 접속", `${SETTINGS}/network-access`],
        ["세션 규칙", `${SETTINGS}/limits`],
        ["응답 서버", PAGE],
        ["패키지 보안", "/package-security"],
      ]);
    } finally {
      registered.mockRestore();
    }
  });

  // The design's own icons: its key is Lucide 0.468's, which the package has
  // redrawn, and its book is the closed one, not the open one.
  test("two rows keep the design's icons", async () => {
    renderAt(SETTINGS, { "GET /v1/auth/me": () => json(200, me()) });
    const nav = await mainNav();
    const drawn = async (name: string) => {
      const link = await within(nav).findByRole("link", { name });
      const svg = link.querySelector("svg") as SVGElement;
      return [
        svg.getAttribute("stroke-width"),
        [...svg.children].map((part) => part.getAttribute("d")),
      ];
    };
    expect(await drawn("API 키")).toEqual([
      null,
      [
        "m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4",
        "m21 2-9.6 9.6",
        null,
      ],
    ]);
    expect((await drawn("스킬"))[1]).toEqual([
      "M12 5v16",
      "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z",
    ]);
  });

  // A row of the list and its page say one name: the h1 is the row's word.
  for (const [name, path] of [
    ["외부 사이트 접속", "/network-access"],
    ["AI 모델", "/model-connections"],
    ["세션 규칙", "/limits"],
    ["모니터링", "/monitoring"],
    ["API 키", "/api-keys"],
    ["Slack", "/integrations/slack"],
    ["GitHub", "/integrations/github"],
  ] as const) {
    test(`the page of the "${name}" row has that name as its h1`, async () => {
      renderAt(`${SETTINGS}${path}`, {
        "GET /v1/auth/me": () => json(200, me()),
      });
      await within(await mainNav()).findByRole("link", { name });
      expect(
        (await screen.findByRole("heading", { level: 1, name })).tagName,
      ).toBe("H1");
    });
  }

  test("off the settings the menu shows its rows and no way back", async () => {
    renderAt("/agents", { "GET /v1/auth/me": () => json(200, me()) });
    const nav = await underNav();
    await within(nav).findByRole("link", { name: "워크스페이스 설정" });
    expect(within(nav).queryByRole("link", { name: "일반" }) === null).toBe(
      true,
    );
    expect(
      screen.queryByRole("link", { name: "메뉴로 돌아가기" }) === null,
    ).toBe(true);
  });

  test("the account menu opens my account, whose contents lead to the linked accounts and the personal keys", async () => {
    const { history } = renderAt("/", {
      ...EMPTY_ACCOUNT,
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const user = await setupUser();
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    await user.click(within(region).getByRole("button", { name: /Owner/ }));
    await user.click(screen.getByRole("menuitem", { name: "내 계정" }));
    await waitFor(() => expect(history.location.href).toBe("/account"));
    const contents = await screen.findByRole("navigation", { name: "목차" });
    for (const [item, href] of [
      ["연동 계정", "/account#linked-accounts"],
      ["개인 API 키", "/account#api-keys"],
    ] as const) {
      await user.click(within(contents).getByRole("link", { name: item }));
      await waitFor(() => expect(history.location.href).toBe(href));
    }
  });

  for (const [who, self, agentKeys] of [
    ["a member", memberMe(), []],
    ["an owner", me(), ["에이전트 API 키"]],
  ] as const) {
    test(`my account lists every section it shows ${who}, in order`, async () => {
      renderAt("/account", {
        ...EMPTY_ACCOUNT,
        "GET /v1/auth/me": () => json(200, self),
      });
      const nav = await screen.findByRole("navigation", {
        name: "목차",
      });
      const listed = within(nav)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);
      expect(listed.map(([name]) => name)).toEqual([
        "언어·테마",
        "계정",
        "연동 계정",
        "로그인 방법",
        "로그인한 기기",
        "개인 API 키",
        ...agentKeys,
      ]);
      const main = screen.getByRole("main");
      expect(
        [...main.querySelectorAll('section[tabindex="-1"]')].map((section) => [
          section.querySelector("h2")?.textContent ?? null,
          `#${section.id}`,
        ]),
      ).toEqual(listed);
    });
  }
});

// Who a screen opens for, by its address: the menu's rows only hide links.
// "open" is a screen that shows its content; the others are its refusal.
describe("who each settings screen opens for", () => {
  const administered = {
    agent_id: "7f1d2c3b-4a59-4e68-9b7a-1c2d3e4f5a6b",
    name: "배포 지기",
  };
  const adminOf = (self: AuthMeResponse): AuthMeResponse => ({
    ...self,
    permissions: [
      ...self.permissions,
      "session.workspace_list",
      "session.cleanup_restore",
      "conversation.hide",
    ],
  });
  const people = {
    "primary owner": [adminOf(me()), []],
    admin: [adminOf(coAdminMe()), []],
    "agent manager": [memberMe(), [administered]],
    member: [memberMe(), []],
  } as const;
  const refused = (path: string) => [path, "open", "forbidden"] as const;
  const missing = (path: string) => [path, "open", "not-found"] as const;
  const everyone = (path: string) => [path, "open", "open"] as const;
  const screens = [
    refused(SETTINGS),
    refused(`${SETTINGS}/login`),
    missing(`${SETTINGS}/permissions`),
    refused(`${SETTINGS}/api-keys`),
    everyone(`${SETTINGS}/integrations/slack`),
    refused(`${SETTINGS}/integrations/github`),
    refused(`${SETTINGS}/mcp-servers`),
    refused(`${SETTINGS}/mcp-servers/${crypto.randomUUID()}`),
    everyone(`${SETTINGS}/skills`),
    refused(`${SETTINGS}/model-connections`),
    refused(`${SETTINGS}/limits`),
    everyone(`${SETTINGS}/runtime/packages`),
    refused(`${SETTINGS}/network-access`),
    refused(`${SETTINGS}/transfer`),
    missing("/audit-log"),
    missing("/package-security"),
    missing("/agents/ownerless"),
    missing("/sessions/hidden"),
    everyone("/achievements/rules"),
    everyone("/account"),
  ];

  for (const [name, [self, agents]] of Object.entries(people)) {
    test(name, async () => {
      const seen: [string, string][] = [];
      for (const [path] of screens) {
        renderAt(path, {
          "GET /v1/auth/me": () => json(200, self),
          "GET /v1/assigned-agents": () => assignedAgents(agents),
        });
        const refusal = () =>
          document
            .querySelector(
              '[data-status="forbidden"], [data-status="not-found"]',
            )
            ?.getAttribute("data-status");
        await waitFor(() =>
          expect(
            refusal() ??
              // Opened, though this fake answers none of the screen's reads.
              document.querySelector("main :is(h1, [role=alert])")?.textContent,
          ).toBeTruthy(),
        );
        seen.push([path, refusal() ?? "open"]);
        cleanup();
      }
      const at = self.permissions.includes("workspace.manage") ? 1 : 2;
      expect(seen).toEqual(screens.map((screen) => [screen[0], screen[at]]));
    });
  }
});

// Every address a screen had before it moved, with where it is now. A link
// kept elsewhere may carry a query and a hash; both go along.
const MOVED = [
  ["/settings", "/account", ""],
  ["/settings/", "/account", ""],
  ["/settings/preferences", "/account", ""],
  ["/settings/linked-accounts", "/account", "#linked-accounts"],
  ["/settings/login-methods", "/account", "#login-methods"],
  ["/settings/login-sessions", "/account", "#login-sessions"],
  ["/settings/api-keys", "/account", "#api-keys"],
  ["/settings/api-keys/agents", "/account", "#agent-keys"],
  ["/settings/api-keys/new", "/account/api-keys/new", ""],
  ["/settings/api-keys/agents/new", "/account/api-keys/agents/new", ""],
  [`${SETTINGS}/achievement-rules`, "/achievements/rules", ""],
  [`${SETTINGS}/audit-log`, "/audit-log", ""],
  [`${SETTINGS}/ownerless-agents`, "/agents/ownerless", ""],
  [`${SETTINGS}/session-cleanups`, "/sessions/hidden", ""],
  ["/sessions/cleanups", "/sessions/hidden", ""],
] as const;

describe("the addresses screens had before", () => {
  const signedIn = {
    "GET /v1/auth/me": () =>
      json(200, {
        ...me(),
        permissions: [...me().permissions, "session.workspace_list"],
      }),
  };

  for (const [old, now, section] of MOVED) {
    test(`${old} opens ${now}${section} and leaves no entry to go back to`, async () => {
      const { history } = renderAt("/inbox", signedIn);
      await screen.findByRole("heading", { level: 1, name: "수신함" });
      const before = history.length;
      history.push(old);
      await waitFor(() =>
        expect(history.location.href).toBe(`${now}${section}`),
      );
      expect(history.length).toBe(before + 1);
      history.back();
      await waitFor(() => expect(history.location.pathname).toBe("/inbox"));
    });

    test(`${old} keeps the query and the hash it was opened with`, async () => {
      const { history } = renderAt(`${old}?from=mail#kept`, signedIn);
      await waitFor(() => expect(history.location.pathname).toBe(now));
      expect(new URLSearchParams(history.location.search).get("from")).toBe(
        "mail",
      );
      expect(history.location.hash).toBe("#kept");
    });
  }
});
