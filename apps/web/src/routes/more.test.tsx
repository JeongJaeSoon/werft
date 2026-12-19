import { afterEach, describe, expect, test } from "bun:test";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

afterEach(() => setViewport({ width: 1440, height: 900 }));

const section = (name: string) =>
  screen.getByRole("region", { name }) as HTMLElement;
const rows = (region: HTMLElement) =>
  within(region)
    .getAllByRole("listitem")
    .map((row) => {
      const link = row.querySelector("a");
      return [row.textContent, link?.getAttribute("href") ?? null];
    });

// The admin rows of the prototype, each with what it holds under its name.
const ADMIN_ROWS = [
  ["홈지금 상태와 할 일", "/"],
  ["에이전트설정, 권한, 루틴, Slack, GitHub", "/agents"],
  ["세션 관리모든 세션의 수, 목록은 볼 수 있는 것만", "/sessions"],
  ["사용량·한도비용, 지금 도는 것, 도구, 에이전트 예산", "/operations"],
  ["성과성과와 그 비용", "/achievements"],
  ["구성원사람, 팀, 초대", "/members"],
  ["워크스페이스 설정일반, 로그인, 연결·도구", "/settings/workspace"],
];

describe("More", () => {
  test("an admin sees every admin row, then the account: who, their settings, logout", async () => {
    setViewport({ width: 390, height: 844 });
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() => expect(rows(section("관리"))).toEqual(ADMIN_ROWS));
    expect(rows(section("내 계정"))).toEqual([
      ["OOwnerowner@example.com어드민", null],
      ["언어·테마", "/settings/preferences"],
      ["연동 계정", "/settings/linked-accounts"],
      ["로그인 세션", "/settings/login-sessions"],
      ["API 키", "/settings/api-keys"],
      ["로그아웃", null],
    ]);
  });

  // The same rows as the sidebar gives them: the overview is the admins',
  // members and settings the managers'.
  test("a member sees no admin-only row", async () => {
    renderAt("/more", { "GET /v1/auth/me": () => json(200, memberMe()) });
    await screen.findByRole("heading", { level: 1, name: "더보기" });
    await waitFor(() =>
      expect(rows(section("관리")).map(([, href]) => href)).toEqual([
        "/agents",
        "/sessions",
        "/operations",
        "/achievements",
      ]),
    );
    expect(
      within(section("내 계정")).getByText("멤버").closest("[data-slot]"),
    ).not.toBeNull();
  });

  test("a row opens its page", async () => {
    const { history } = renderAt("/more", {
      "GET /v1/auth/me": () => json(200, me()),
    });
    const admin = await waitFor(() => section("관리"));
    const user = await setupUser();
    await user.click(within(admin).getByRole("link", { name: /^성과/ }));
    await waitFor(() =>
      expect(history.location.pathname).toBe("/achievements"),
    );
  });

  test("logout signs out through the shell's one logout", async () => {
    let asked = 0;
    renderAt("/more", {
      "GET /v1/auth/me": () =>
        asked > 0
          ? apiError(401, "UNAUTHORIZED", "Authentication is required")
          : json(200, me()),
      "POST /v1/auth/logout": () => {
        asked += 1;
        return new Response(null, { status: 204 });
      },
    });
    const account = await waitFor(() => section("내 계정"));
    const user = await setupUser();
    await user.click(within(account).getByRole("button", { name: "로그아웃" }));
    await screen.findByRole("heading", { level: 1, name: "로그인" });
    expect(asked).toBe(1);
  });

  test("from md the page shows its own head; below md the header line says it", async () => {
    renderAt("/more", { "GET /v1/auth/me": () => json(200, me()) });
    const title = await screen.findByRole("heading", {
      level: 1,
      name: "더보기",
    });
    const head = title.closest('[data-slot="page-header"]');
    expect(head?.getAttribute("class")?.split(" ")).toContain("max-md:sr-only");
    expect(head?.textContent).toContain(
      "폰에서는 관리 화면과 내 계정이 여기 모입니다.",
    );
  });
});
