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

const { act, cleanup, renderAt, screen, waitFor, within } = await appHarness();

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
  // One order for every connection; a screen only leaves out what it has not.
  const SLACK_ALL = ["채널", "기능", "앱", "고급", "위험 구역"];
  const GITHUB_ALL = ["저장소", "기능", "앱", "고급", "위험 구역"];
  test.each([
    ["Slack, 오너, 토큰 있음", SLACK, admin, slack(true), SLACK_ALL],
    ["Slack, 오너, 아직 아무것도 없음", SLACK, admin, slack(false), ["앱"]],
    ["Slack, 멤버", SLACK, member, {}, ["채널", "기능", "고급"]],
    ["GitHub, 오너, App 있음", GITHUB, admin, github(true), GITHUB_ALL],
    ["GitHub, 오너, App 없음", GITHUB, admin, github(false), ["앱"]],
  ])(
    "%s: 구역은 정해진 차례로 서고, 목차가 있으면 빠짐없이 가리킨다",
    async (_, path, who, answers, names) => {
      renderAt(path, { "GET /v1/auth/me": who, ...answers });
      const main = within(await screen.findByRole("main"));
      const titles = () => main.queryAllByRole("heading", { level: 2 });
      await waitFor(() =>
        expect(titles().map((title) => title.textContent)).toEqual(
          names.map((name) => expect.stringContaining(name)),
        ),
      );
      const nav = screen.queryByRole("navigation", { name: "목차" });
      if (nav)
        expect(
          within(nav)
            .getAllByRole("link")
            .map((link) => [link.textContent, link.getAttribute("href")]),
        ).toEqual(
          titles().map((title, at) => [
            names[at] ?? null,
            `#${title.closest("[tabindex]")?.id}`,
          ]),
        );
      expect(nav !== null).toBe(names.length >= 4);
    },
  );

  const FOLD = { name: /^고급/ };
  const folded = (text: string) =>
    screen.getByText(text).closest("[hidden]") !== null;
  test("Slack의 토큰과 등록할 주소는 연결되면 고급에 접히고, 연결 전과 토큰이 듣지 않을 때는 처음부터 보인다", async () => {
    const at = (state: "unset" | "active" | "needs_reentry") => ({
      "GET /v1/auth/me": admin,
      ...slack(state !== "unset"),
      [`GET ${WORKSPACE}/slack/config-token`]: () =>
        json(200, { ...token(state !== "unset"), state }),
    });
    renderAt(SLACK, at("unset"));
    await screen.findByText("앱 생성 토큰");
    expect(folded("앱 생성 토큰")).toBe(false);
    expect(screen.queryByRole("button", FOLD)).toBeNull();
    cleanup();

    renderAt(SLACK, at("needs_reentry"));
    await screen.findByText("앱에 등록할 주소");
    expect(folded("앱 생성 토큰")).toBe(false);
    expect(folded("앱에 등록할 주소")).toBe(false);
    cleanup();

    renderAt(SLACK, at("active"));
    const fold = await screen.findByRole("button", FOLD);
    await screen.findByText("앱에 등록할 주소");
    expect(folded("앱 생성 토큰")).toBe(true);
    expect(folded("앱에 등록할 주소")).toBe(true);
    await (await setupUser()).click(fold);
    expect(folded("앱 생성 토큰")).toBe(false);
  });

  test("Slack의 위험 구역은 오너에게만 있다", async () => {
    let who = admin;
    const { services } = renderAt(SLACK, {
      "GET /v1/auth/me": () => who(),
      ...slack(true),
    });
    const danger = { level: 2, name: /^위험 구역/ } as const;
    await screen.findByRole("heading", danger);
    // What an owner read stays at hand once they are a member.
    who = member;
    await act(() => services.queryClient.refetchQueries({ queryKey: ["me"] }));
    // Whether it is there, not the element: a wait that fails once prints it whole.
    await waitFor(() =>
      expect(screen.queryByRole("heading", danger) === null).toBe(true),
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "채널" }),
    ).toBeTruthy();
  });

  test("GitHub의 수신 주소는 App이 있으면 고급에 접히고, 없으면 처음부터 보인다", async () => {
    renderAt(GITHUB, { "GET /v1/auth/me": admin, ...github(false) });
    await screen.findByText("수신 주소");
    expect(folded("수신 주소")).toBe(false);
    expect(screen.queryByRole("button", FOLD)).toBeNull();
    cleanup();

    renderAt(GITHUB, { "GET /v1/auth/me": admin, ...github(true) });
    const fold = await screen.findByRole("button", FOLD);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(fold.textContent).toContain("수신 주소");
  });

  test.each([
    ["고급의 줄 이름", "slack-token"],
    ["고급", "slack-advanced"],
  ])("주소가 %s을 가리키면 고급이 열린 채로 선다", async (_, hash) => {
    renderAt(`${SLACK}#${hash}`, { "GET /v1/auth/me": admin, ...slack(true) });
    await waitFor(() =>
      expect(
        screen.getByRole("button", FOLD).getAttribute("aria-expanded"),
      ).toBe("true"),
    );
  });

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
