import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, within, waitFor } = await appHarness();

const PERSONAL = [
  ["언어·테마", "/settings/preferences"],
  ["연동 계정", "/settings/linked-accounts"],
  ["로그인 세션", "/settings/login-sessions"],
  ["API 키", "/settings/api-keys"],
];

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

const ADMIN_GROUPS = [
  [
    "워크스페이스",
    [
      ["일반", "/settings/workspace"],
      ["성과 규칙", "/settings/workspace/achievement-rules"],
      ["로그인", "/settings/workspace/login"],
      ["실행 설정", "/settings/workspace/limits"],
      ["조직 관리 키", "/settings/workspace/api-keys"],
      ["관리자 지정 필요", "/settings/workspace/ownerless-agents"],
      ["감사 기록", "/settings/workspace/audit-log"],
    ],
  ],
  [
    "연결·도구",
    [
      ["앱 연동", "/settings/workspace/integrations/slack"],
      ["모델 프로바이더", "/settings/workspace/model-connections"],
      ["MCP 서버", "/settings/workspace/mcp-servers"],
      ["외부 접속 주소", "/settings/workspace/network-access"],
      ["스킬 라이브러리", "/settings/workspace/skills"],
      // Not in the design's list: kept so the page keeps a way in.
      ["패키지", "/settings/workspace/runtime/packages"],
    ],
  ],
  ["개인 설정", PERSONAL],
];

// Every member reads the achievement rules (`workspace.read`, GET
// /v1/achievement-rules), so the list holds them for a member too.
const MEMBER_GROUPS = [
  ["워크스페이스", [["성과 규칙", "/settings/workspace/achievement-rules"]]],
  ["개인 설정", PERSONAL],
];

describe("settings in the app sidebar", () => {
  for (const [role, signedInAs, expected, back] of [
    ["admin", me(), ADMIN_GROUPS, "/"],
    ["member", memberMe(), MEMBER_GROUPS, "/agents"],
  ] as const) {
    for (const path of [
      "/settings/preferences",
      "/settings/workspace/achievement-rules",
    ]) {
      test(`on ${path} the ${role}'s sidebar lists the settings in three groups`, async () => {
        renderAt(path, { "GET /v1/auth/me": () => json(200, signedInAs) });
        const nav = await mainNav();
        await waitFor(() =>
          expect(groups(nav)).toEqual(expected as unknown as never[]),
        );
        expect(
          nav.querySelector("[data-slot=app-nav-title]")?.textContent,
        ).toBe("워크스페이스 설정");
        // The admin side's rows give way to the settings list.
        expect(within(nav).queryByRole("link", { name: "성과" })).toBe(null);
        // No list of its own beside the page any more.
        expect(
          screen.queryByRole("navigation", { name: "워크스페이스 설정" }),
        ).toBe(null);
        expect(screen.queryByRole("navigation", { name: "개인 설정" })).toBe(
          null,
        );
        expect(document.querySelector("[data-slot=side-nav]")).toBe(null);
        // The way back sits in the foot, right above the person.
        const foot = document.querySelector(
          "[data-slot=app-nav-foot]",
        ) as HTMLElement;
        expect(links(foot)).toEqual([["관리로 돌아가기", back]]);
        expect(foot.firstElementChild?.getAttribute("data-slot")).toBe(
          "app-nav-item",
        );
        expect(foot.lastElementChild?.getAttribute("aria-label")).toBe(
          "사용자 메뉴",
        );
      });
    }

    test(`the way back takes the ${role} to the admin side's first row`, async () => {
      const { history } = renderAt("/settings/api-keys", {
        "GET /v1/auth/me": () => json(200, signedInAs),
      });
      const user = await setupUser();
      await user.click(
        await screen.findByRole("link", { name: "관리로 돌아가기" }),
      );
      await waitFor(() => expect(history.location.pathname).toBe(back));
      const nav = await mainNav();
      await within(nav).findByRole("link", { name: "에이전트" });
      expect(screen.queryByRole("link", { name: "관리로 돌아가기" })).toBe(
        null,
      );
      expect(nav.querySelector("[data-slot=app-nav-title]")).toBe(null);
    });
  }

  test("off the settings the admin side shows its rows and no way back", async () => {
    renderAt("/agents", { "GET /v1/auth/me": () => json(200, me()) });
    const nav = await mainNav();
    await within(nav).findByRole("link", { name: "워크스페이스 설정" });
    expect(within(nav).queryByRole("link", { name: "일반" })).toBe(null);
    expect(screen.queryByRole("link", { name: "관리로 돌아가기" })).toBe(null);
  });

  test("a member's sidebar has no way into the workspace settings", async () => {
    renderAt("/", { "GET /v1/auth/me": () => json(200, memberMe()) });
    const nav = await mainNav();
    await within(nav).findByRole("link", { name: "에이전트" });
    expect(within(nav).queryByRole("link", { name: "워크스페이스 설정" })).toBe(
      null,
    );
  });

  test("the account menu opens personal settings", async () => {
    const { history } = renderAt("/", {
      "GET /v1/auth/me": () => json(200, memberMe()),
    });
    const region = await screen.findByRole("region", { name: "사용자 메뉴" });
    const user = await setupUser();
    await user.click(within(region).getByRole("button", { name: /Owner/ }));
    await user.click(screen.getByRole("menuitem", { name: "개인 설정" }));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/settings/preferences"),
    );
    const nav = await mainNav();
    expect(
      await within(nav).findByRole("link", { name: "언어·테마" }),
    ).toBeDefined();
  });

  for (const path of ["/settings/login-methods", "/settings", "/settings/"]) {
    test(`${path} opens personal settings`, async () => {
      const { history } = renderAt(path, {
        "GET /v1/auth/me": () => json(200, me()),
      });
      await screen.findByRole("heading", { level: 1, name: "언어·테마" });
      expect(history.location.pathname).toBe("/settings/preferences");
      expect(screen.queryByRole("heading", { name: "로그인 수단" })).toBe(null);
    });
  }
});
