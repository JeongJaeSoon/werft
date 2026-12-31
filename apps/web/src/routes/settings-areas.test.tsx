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

const SETTINGS = "/settings/workspace";
// The design's three groups and their rows, in its order.
const MENU = {
  ko: [
    ["조직 설정", "일반", "로그인", "역할과 권한", "조직 API 키"],
    ["연결·도구", "앱 연동", "MCP 서버", "비밀 값", "스킬 라이브러리"],
    [
      "시스템 설정",
      "AI 모델",
      "세션 규칙",
      "모니터링 연동",
      "응답 서버",
      "외부 사이트 접속",
      "설정 내보내기·가져오기",
    ],
  ],
  en: [
    [
      "Organization",
      "General",
      "Login",
      "Roles and permissions",
      "Organization API keys",
    ],
    [
      "Connections & tools",
      "App integrations",
      "MCP servers",
      "Secrets",
      "Skill library",
    ],
    [
      "System",
      "AI models",
      "Session rules",
      "Monitoring",
      "Response servers",
      "Website access",
      "Export & import",
    ],
  ],
  ja: [
    ["組織設定", "一般", "ログイン", "ロールと権限", "組織 API キー"],
    [
      "連携・ツール",
      "アプリ連携",
      "MCP サーバー",
      "シークレット",
      "スキルライブラリ",
    ],
    [
      "システム設定",
      "AI モデル",
      "セッションルール",
      "モニタリング連携",
      "応答サーバー",
      "外部サイトへのアクセス",
      "設定の書き出し・取り込み",
    ],
  ],
} as const;
const PATHS = [
  ["", "/login", "/permissions", "/api-keys"],
  ["/integrations/slack", "/mcp-servers", "/secrets", "/skills"],
  [
    "/model-connections",
    "/limits",
    "/monitoring",
    "/conversation-runtimes",
    "/network-access",
    "/transfer",
  ],
];
const menuIn = (locale: keyof typeof MENU) =>
  MENU[locale].map(([group, ...rows], at) => [
    group as string,
    rows.map((row, n) => [
      row as string,
      `${SETTINGS}${PATHS[at]?.[n]}` as string | null,
    ]),
  ]);

describe("settings in the app sidebar", () => {
  for (const locale of LOCALES) {
    test(`an owner's settings are the design's three groups, in ${locale}`, async () => {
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

  test("the settings take the manager rows' place, with the way back in the foot", async () => {
    renderAt(SETTINGS, { "GET /v1/auth/me": () => json(200, me()) });
    const nav = await mainNav();
    await within(nav).findByRole("link", { name: "MCP 서버" });
    expect(nav.querySelector("[data-slot=app-nav-title]")?.textContent).toBe(
      "워크스페이스 설정",
    );
    expect(within(nav).queryByRole("link", { name: "성과" }) === null).toBe(
      true,
    );
    // Right above the person.
    const foot = document.querySelector(
      "[data-slot=app-nav-foot]",
    ) as HTMLElement;
    expect(links(foot)).toEqual([["관리로 돌아가기", "/"]]);
    expect(foot.firstElementChild?.getAttribute("data-slot")).toBe(
      "app-nav-item",
    );
    expect(foot.lastElementChild?.getAttribute("aria-label")).toBe(
      "사용자 메뉴",
    );
  });

  test("the way back takes an owner to the owner side's first row", async () => {
    const { history } = renderAt(`${SETTINGS}/login`, {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("link", { name: "관리로 돌아가기" }),
    );
    await waitFor(() => expect(history.location.pathname).toBe("/"));
    const nav = await mainNav();
    await within(nav).findByRole("link", { name: "에이전트 관리" });
    expect(
      screen.queryByRole("link", { name: "관리로 돌아가기" }) === null,
    ).toBe(true);
    expect(nav.querySelector("[data-slot=app-nav-title]") === null).toBe(true);
  });

  // The package list still opens for a member by its address.
  test("a member on a settings page keeps the owner side's rows, with no settings among them", async () => {
    renderAt(`${SETTINGS}/runtime/packages`, {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const nav = await mainNav();
    await waitFor(() =>
      expect(links(nav).map(([name]) => name)).toEqual([
        "에이전트 관리",
        "세션 관리",
        "사용량",
        "성과",
      ]),
    );
    expect(
      screen.queryByRole("link", { name: "관리로 돌아가기" }) === null,
    ).toBe(true);
  });

  test("the response servers row shows once its page is registered, before external site access", async () => {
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
      const system = await within(await mainNav()).findByRole("group", {
        name: "시스템 설정",
      });
      expect(links(system)).toEqual([
        ["AI 모델", `${SETTINGS}/model-connections`],
        ["세션 규칙", `${SETTINGS}/limits`],
        ["모니터링 연동", `${SETTINGS}/monitoring`],
        ["응답 서버", PAGE],
        ["외부 사이트 접속", `${SETTINGS}/network-access`],
        ["설정 내보내기·가져오기", `${SETTINGS}/transfer`],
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
    expect(await drawn("조직 API 키")).toEqual([
      null,
      [
        "m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4",
        "m21 2-9.6 9.6",
        null,
      ],
    ]);
    expect((await drawn("스킬 라이브러리"))[1]).toEqual([
      "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20",
    ]);
  });

  // A row of the list and its page say one name: the h1 is the row's word.
  for (const [name, path] of [
    ["외부 사이트 접속", "/network-access"],
    ["설정 내보내기·가져오기", "/transfer"],
    ["AI 모델", "/model-connections"],
    ["세션 규칙", "/limits"],
    ["모니터링 연동", "/monitoring"],
    ["조직 API 키", "/api-keys"],
    ["앱 연동", "/integrations/slack"],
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

  test("off the settings the owner side shows its rows and no way back", async () => {
    renderAt("/agents", { "GET /v1/auth/me": () => json(200, me()) });
    const nav = await mainNav();
    await within(nav).findByRole("link", { name: "워크스페이스 설정" });
    expect(within(nav).queryByRole("link", { name: "일반" }) === null).toBe(
      true,
    );
    expect(
      screen.queryByRole("link", { name: "관리로 돌아가기" }) === null,
    ).toBe(true);
  });

  test("the account menu opens my account, and its two shortcuts land on their sections", async () => {
    const { history } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const user = await setupUser();
    for (const [item, href] of [
      ["내 계정", "/account"],
      ["연동 계정", "/account#linked-accounts"],
      ["개인 API 키", "/account#api-keys"],
    ] as const) {
      const region = await screen.findByRole("region", { name: "사용자 메뉴" });
      await user.click(within(region).getByRole("button", { name: /Owner/ }));
      await user.click(screen.getByRole("menuitem", { name: item }));
      await waitFor(() => expect(history.location.href).toBe(href));
    }
  });

  for (const [who, self, agentKeys] of [
    ["a member", memberMe(), []],
    ["an owner", me(), ["에이전트 키"]],
  ] as const) {
    test(`my account lists every section it shows ${who}, in order`, async () => {
      renderAt("/account", {
        ...EMPTY_ACCOUNT,
        "GET /v1/auth/me": () => json(200, self),
      });
      const nav = await screen.findByRole("navigation", {
        name: "이 쪽의 구역",
      });
      const listed = within(nav)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]);
      expect(listed.map(([name]) => name)).toEqual([
        "언어·테마",
        "계정",
        "연동 계정",
        "로그인 수단",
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
