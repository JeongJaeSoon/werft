import { describe, expect, test } from "bun:test";
import {
  resizeViewport,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import {
  GITHUB_SETTINGS,
  githubConnection,
  githubSettings,
  json,
  me,
  memberMe,
  WORKSPACE_ID,
} from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const BASE = "/settings/workspace/integrations";
const SLACK = `${BASE}/slack`;
const GITHUB = `${BASE}/github`;
const CALLBACK = `${BASE}/github/new-app`;
const owner = { "GET /v1/auth/me": () => json(200, me()) };

const sidebar = async () =>
  within(await screen.findByRole("navigation", { name: "주요 메뉴" }));

describe("Slack과 GitHub의 메뉴", () => {
  test.each([
    [SLACK, "Slack", "GitHub"],
    [GITHUB, "GitHub", "Slack"],
    [`${SLACK}/`, "Slack", "GitHub"],
    [`${GITHUB}/`, "GitHub", "Slack"],
    // The App callback sits under the GitHub address and keeps its row lit.
    [CALLBACK, "GitHub", "Slack"],
    [`${CALLBACK}/`, "GitHub", "Slack"],
  ])("%s에서는 %s 메뉴만 현재 페이지다", async (path, current, other) => {
    renderAt(path, owner);
    const nav = await sidebar();
    expect(
      (await nav.findByRole("link", { name: current })).getAttribute(
        "aria-current",
      ),
    ).toBe("page");
    expect(
      nav.getByRole("link", { name: other }).getAttribute("aria-current") ===
        null,
    ).toBe(true);
    expect(nav.getByRole("link", { name: "Slack" }).getAttribute("href")).toBe(
      SLACK,
    );
    expect(nav.getByRole("link", { name: "GitHub" }).getAttribute("href")).toBe(
      GITHUB,
    );
    expect(
      (await screen.findByRole("heading", { level: 1, name: current })).tagName,
    ).toBe("H1");
  });

  test("멤버가 주소로 열면 페이지는 열리지만 메뉴에는 없다", async () => {
    renderAt(SLACK, { "GET /v1/auth/me": () => json(200, memberMe()) });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Slack" }),
    ).toBeTruthy();
    const nav = await sidebar();
    expect(nav.queryByRole("link", { name: "Slack" })).toBeNull();
    expect(nav.queryByRole("link", { name: "GitHub" })).toBeNull();
  });
});

describe("Slack과 GitHub 화면의 목차", () => {
  const WORKSPACE = `/v1/workspaces/${WORKSPACE_ID}`;
  const token = (configured: boolean) => ({
    configured,
    last4: configured ? "4f2a" : null,
    updated_at: configured ? "2026-12-15T00:12:00.000Z" : null,
    updated_by: null,
    urls: { redirect_url: null, events_url_template: null },
    state: configured ? "active" : "unset",
    expires_at: null,
    issuer: null,
  });
  const slack = (configured: boolean) => ({
    [`GET ${WORKSPACE}/slack/config-token`]: () => json(200, token(configured)),
    [`GET ${WORKSPACE}/slack/apps`]: () => json(200, { items: [] }),
  });
  const github = (connected: boolean) => ({
    [`GET ${GITHUB_SETTINGS}`]: () =>
      json(200, {
        ...githubSettings(),
        connections: connected ? [githubConnection()] : [],
      }),
  });
  const admin = () => json(200, me(undefined, "owner"));
  const member = () => json(200, memberMe());
  // The connection's own state is on the page's head, so the list leaves out
  // the part that says it.
  const HEADS = new Set(["slack", "github"]);

  const SLACK_ALL = [
    "Slack 앱을 만드는 토큰",
    "Slack 앱에 넣을 주소",
    "Slack 알림을 받는 주소",
    "자동으로 만든 Slack 앱",
    "Slack 채널 읽기",
    "공개 채널 검색",
    "다른 조직과 함께 쓰는 채널",
    "위험 구역",
  ];
  const GITHUB_ALL = [
    "GitHub App",
    "설치",
    "에이전트가 쓰는 저장소",
    "에이전트가 쓸 수 있는 기능",
    "멤버 GitHub 계정 연결",
    "GitHub 알림을 받는 주소",
    "위험 구역",
  ];
  test.each([
    ["Slack, 오너, 토큰 있음", SLACK, admin, slack(true), SLACK_ALL],
    [
      "Slack, 오너, 아직 아무것도 없음",
      SLACK,
      admin,
      slack(false),
      ["Slack 앱을 만드는 토큰", "Slack 알림을 받는 주소"],
    ],
    [
      "Slack, 멤버",
      SLACK,
      member,
      {},
      ["Slack 채널 읽기", "공개 채널 검색", "다른 조직과 함께 쓰는 채널"],
    ],
    ["GitHub, 오너, App 있음", GITHUB, admin, github(true), GITHUB_ALL],
    [
      "GitHub, 오너, App 없음",
      GITHUB,
      admin,
      github(false),
      ["GitHub 알림을 받는 주소"],
    ],
  ])(
    "%s: 구역이 넷 이상이면 목차가 빠짐없이 차례대로 가리키고, 적으면 없다",
    async (_, path, who, answers, names) => {
      renderAt(path, { "GET /v1/auth/me": who, ...answers });
      const main = within(await screen.findByRole("main"));
      // The sections on the page itself, by what a screen reader calls them.
      const sections = () =>
        main
          .queryAllByRole("region")
          .filter((region) => region.id !== "" && !HEADS.has(region.id));
      await waitFor(() =>
        expect(
          sections().map(
            (region) => within(region).getAllByRole("heading")[0]?.textContent,
          ),
        ).toEqual(names),
      );
      const nav = screen.queryByRole("navigation", { name: "목차" });
      expect(
        nav &&
          within(nav)
            .getAllByRole("link")
            .map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual(
        names.length < 4
          ? null
          : sections().map((region, at) => [names[at] ?? "", `#${region.id}`]),
      );
      // No titled section is left out of the list.
      expect(
        main
          .getAllByRole("region")
          .filter((region) => region.tagName === "SECTION" && region.id === "")
          // A table's frame is named for the table, not a section of the page.
          .filter((region) => region.dataset.slot !== "table-container")
          .map((region) => region.textContent),
      ).toEqual([]);
    },
  );

  test("390에서는 고르는 단추로 접히고, 고르면 그 구역으로 간다", async () => {
    await resizeViewport(390);
    try {
      renderAt(SLACK, { "GET /v1/auth/me": admin, ...slack(true) });
      const user = await setupUser();
      await user.click(await screen.findByRole("button", { name: /^목차/ }));
      await user.click(await screen.findByRole("link", { name: "위험 구역" }));
      await waitFor(() =>
        expect(document.activeElement?.id).toBe("slack-danger"),
      );
    } finally {
      setViewport({ width: 1440, height: 900 });
    }
  });
});

describe("지운 경로", () => {
  test.each([
    BASE,
    `${BASE}/`,
    "/settings/workspace/slack",
    "/settings/workspace/slack-apps",
    "/settings/workspace/github",
    "/settings/workspace/github/new-app",
  ])("%s는 어디로도 보내지 않고 찾을 수 없음 화면이다", async (old) => {
    const { history } = renderAt(old, owner);
    expect(await screen.findByText("찾을 수 없는 화면입니다")).toBeTruthy();
    expect(history.location.pathname === old).toBe(true);
    for (const name of ["Slack", "GitHub"])
      expect(screen.queryByRole("heading", { level: 1, name })).toBeNull();
  });
});
