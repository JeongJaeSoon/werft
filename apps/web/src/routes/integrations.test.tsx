import { describe, expect, test } from "bun:test";
import {
  resizeViewport,
  setupUser,
  setViewport,
} from "@werft-ai/ui/test-support/dom";
import {
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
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
    [SLACK, "채널과 기능"],
    [GITHUB, "저장소와 기능"],
    [`${SLACK}/`, "채널과 기능"],
    [`${GITHUB}/`, "저장소와 기능"],
    // The App callback sits under the GitHub address and keeps its row lit.
    [CALLBACK, "GitHub"],
    [`${CALLBACK}/`, "GitHub"],
  ])("%s에서는 %s 줄만 현재 페이지다", async (path, current) => {
    renderAt(path, owner);
    const nav = await sidebar();
    await nav.findByRole("link", { name: current });
    expect(
      nav
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.textContent),
    ).toEqual([current]);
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
      await screen.findByRole("heading", { level: 1, name: "채널과 기능" }),
    ).toBeTruthy();
    const nav = await sidebar();
    expect(nav.queryByRole("link", { name: "Slack" })).toBeNull();
    expect(nav.queryByRole("link", { name: "GitHub" })).toBeNull();
  });
});

describe("Slack과 GitHub 화면의 부분", () => {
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
        connections: connected
          ? [githubConnection({ installations: [githubInstallation()] })]
          : [],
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
    ["GitHub, 오너, App 없음", GITHUB, admin, github(false), ["고급"]],
  ])(
    "%s: 구역은 정해진 차례로 서고, 앱뿐이면 부분으로 나누지 않는다",
    async (_, path, who, answers, names) => {
      const { history } = renderAt(path, {
        "GET /v1/auth/me": who,
        ...answers,
      });
      const main = within(await screen.findByRole("main"));
      const titles = (hidden: boolean) =>
        main
          .queryAllByRole("heading", { level: 2, hidden })
          .map((title) => title.textContent);
      const named = (some: readonly string[]) =>
        some.map((name) => expect.stringContaining(name));
      await waitFor(() => expect(titles(true)).toEqual(named(names)));
      const whole = names.length === 1;
      expect(titles(false)).toEqual(named(whole ? names : names.slice(0, 2)));
      expect(screen.queryByRole("heading", { level: 1 })?.textContent).toBe(
        whole
          ? path === SLACK
            ? "Slack"
            : "GitHub"
          : path === SLACK
            ? "채널과 기능"
            : "저장소와 기능",
      );
      if (whole) return;
      await act(async () =>
        history.push(`${path}#${path === SLACK ? "slack" : "github"}-advanced`),
      );
      expect(titles(false)).toEqual(named(names.slice(2)));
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

    renderAt(`${SLACK}#slack-app`, at("active"));
    const fold = await screen.findByRole("button", FOLD);
    await screen.findByText("앱에 등록할 주소");
    expect(folded("앱 생성 토큰")).toBe(true);
    expect(folded("앱에 등록할 주소")).toBe(true);
    await (await setupUser()).click(fold);
    expect(folded("앱 생성 토큰")).toBe(false);
  });

  test("Slack의 위험 구역은 오너에게만 있다", async () => {
    let who = admin;
    const { services } = renderAt(`${SLACK}#slack-danger`, {
      "GET /v1/auth/me": () => who(),
      ...slack(true),
    });
    const danger = { level: 2, name: /^위험 구역/ } as const;
    await screen.findByRole("heading", danger);
    // What an owner read stays at hand once they are a member.
    who = member;
    await act(() => services.queryClient.refetchQueries({ queryKey: ["me"] }));
    await waitFor(() =>
      expect(screen.queryAllByRole("heading", danger).length).toBe(0),
    );
    expect(document.getElementById("slack-danger") === null).toBe(true);
  });

  test.each([true, false])(
    "GitHub의 수신 주소는 고급에 접혀 있다 (App 있음: %p)",
    async (connected) => {
      renderAt(`${GITHUB}#github-app`, {
        "GET /v1/auth/me": admin,
        ...github(connected),
      });
      const fold = await screen.findByRole("button", FOLD);
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      expect(fold.textContent).toContain("수신 주소");
      await (await setupUser()).click(fold);
      screen.getByRole("heading", { name: "수신 주소" });
    },
  );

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

  test("390에서는 두 부분이 서로를 가리키는 줄을 아래에 둔다", async () => {
    await resizeViewport(390);
    try {
      renderAt(SLACK, { "GET /v1/auth/me": admin, ...slack(true) });
      const main = within(await screen.findByRole("main"));
      const user = await setupUser();
      for (const [other, here] of [
        [/^앱과 연결/, "앱"],
        [/^채널과 기능/, "채널"],
      ] as const) {
        await user.click(await main.findByRole("link", { name: other }));
        await main.findByRole("heading", { level: 2, name: here });
      }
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
