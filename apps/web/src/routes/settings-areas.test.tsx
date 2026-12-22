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
      ["대화 런타임", "/settings/workspace/conversation-runtimes"],
      ["조직 관리 키", "/settings/workspace/api-keys"],
      ["역할과 권한", "/settings/workspace/permissions"],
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

  // The design's own icons: its key and trash are Lucide 0.468's, which the
  // package has redrawn, and its book is the closed one, not the open one.
  test("four rows keep the design's icons", async () => {
    const self = me();
    renderAt("/settings/workspace", {
      "GET /v1/auth/me": () =>
        json(200, {
          ...self,
          permissions: [...self.permissions, "session.admin_list"],
        }),
    });
    const nav = await mainNav();
    // Each part of the drawing: the svg itself, then every child, each as its
    // name with every attribute it carries (the frame's viewBox, fill and
    // stroke; a path's d; a circle's cx, cy and r).
    const describe = (part: Element) =>
      `${part.tagName.toLowerCase()} ${[...part.attributes]
        .map((attr) => `${attr.name}=${attr.value}`)
        .sort()
        .join(" ")}`;
    const parts = (link: HTMLElement) => {
      const svg = link.querySelector("svg") as SVGElement;
      return [svg, ...svg.children].map(describe);
    };
    const FRAME =
      "svg aria-hidden=true fill=none height=24 stroke-linecap=round stroke-linejoin=round stroke=currentColor viewBox=0 0 24 24 width=24 xmlns=http://www.w3.org/2000/svg";
    const KEY = [
      FRAME,
      "path d=m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4",
      "path d=m21 2-9.6 9.6",
      "circle cx=7.5 cy=15.5 r=5.5",
    ];
    const TRASH = [
      FRAME,
      "path d=M3 6h18",
      "path d=M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6",
      "path d=M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2",
    ];
    const BOOK =
      "path d=M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20";
    for (const [name, drawn] of [
      ["조직 관리 키", KEY],
      ["오래된 세션 정리", TRASH],
      ["API 키", KEY],
    ] as const) {
      expect(parts(await within(nav).findByRole("link", { name }))).toEqual(
        drawn,
      );
    }
    expect(
      parts(
        await within(nav).findByRole("link", { name: "스킬 라이브러리" }),
      )[1],
    ).toBe(BOOK);
  });

  // A row of the list and its page say one name: the h1 is the row's word.
  for (const [name, path] of [
    ["외부 접속 주소", "/settings/workspace/network-access"],
    ["모델 프로바이더", "/settings/workspace/model-connections"],
    ["관리자 지정 필요", "/settings/workspace/ownerless-agents"],
    ["앱 연동", "/settings/workspace/integrations/slack"],
    ["오래된 세션 정리", "/settings/workspace/session-cleanups"],
  ] as const) {
    test(`the page of the "${name}" row has that name as its h1`, async () => {
      const self = me();
      renderAt(path, {
        "GET /v1/auth/me": () =>
          json(200, {
            ...self,
            permissions: [...self.permissions, "session.admin_list"],
          }),
      });
      const nav = await mainNav();
      await within(nav).findByRole("link", { name });
      expect(
        (await screen.findByRole("heading", { level: 1, name })).tagName,
      ).toBe("H1");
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
