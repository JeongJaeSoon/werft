import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import type { SlackAppApproval } from "@werft-ai/contracts";
import { rowDetails, setupUser } from "@werft-ai/ui/test-support/dom";
import { assignedAgents } from "../test-support/agent-admins.ts";
import { agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  SLACK_APPROVALS,
  slackApprovals,
} from "../test-support/fake-api.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { SLACK_ANSWER_WAIT_MS } from "./agent-detail/slack-install-callback.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PAGE = "/agents/slack-approvals";
const COMPLETE = "POST /v1/slack/install/complete";
const base = agentServer().detail().agent;

const REACTIONS = {
  feature: "reactions",
  scopes: ["reactions:write"],
} as const satisfies SlackAppApproval["missing_features"][number];
const DIRECT_MESSAGES = {
  feature: "direct_messages",
  scopes: ["im:write"],
} as const satisfies SlackAppApproval["missing_features"][number];

const step = (display_name: string, at: string) => ({
  at,
  by: { user_id: crypto.randomUUID(), display_name },
});

function app(
  name: string,
  rest: Partial<SlackAppApproval> = {},
): SlackAppApproval {
  return {
    slack_app_id: crypto.randomUUID(),
    agent: { id: crypto.randomUUID(), name },
    team_name: "결제팀",
    state: "needs_approval",
    missing_features: [REACTIONS],
    last_started: null,
    last_approved: null,
    ...rest,
  };
}
const approved = (name: string, by = "Mina", at = "2026-12-01T03:00:00.000Z") =>
  app(name, {
    state: "approved",
    missing_features: [],
    last_approved: step(by, at),
  });
const many = (count: number, make: (name: string) => SlackAppApproval) =>
  Array.from({ length: count }, (_, at) => make(`봇 ${at + 1}`));

const startOf = (one: SlackAppApproval) =>
  `POST /v1/agents/${one.agent.id}/slack/app/approval/start`;
const authorizeUrl = (one: SlackAppApproval) =>
  `https://slack.test/oauth?agent=${one.agent.id}`;

/** The server over `apps`: a start leads to Slack, and a return approves. */
function server(
  apps: SlackAppApproval[],
  configToken: "active" | "unset" | "needs_reentry" = "active",
): Routes {
  return {
    ...agentServer().routes,
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${SLACK_APPROVALS}`]: (request) =>
      json(
        200,
        slackApprovals(apps, new URL(request.url).searchParams, configToken),
      ),
    ...Object.fromEntries(
      apps.flatMap((one) => [
        [
          `GET /v1/agents/${one.agent.id}`,
          () =>
            json(200, {
              ...agentServer().detail(),
              agent: { ...base, id: one.agent.id, name: one.agent.name },
            }),
        ],
        [
          startOf(one),
          () =>
            json(200, {
              authorize_url: authorizeUrl(one),
              expires_at: "2026-12-24T00:10:00.000Z",
            }),
        ],
      ]),
    ),
    [COMPLETE]: async (request) => {
      const { agent_id } = (await request.json()) as { agent_id: string };
      const at = apps.findIndex((one) => one.agent.id === agent_id);
      const done = apps.splice(at, 1)[0] as SlackAppApproval;
      apps.push({ ...done, ...approved(done.agent.name), agent: done.agent });
      return json(200, completed(agent_id));
    },
  };
}

function completed(
  agentId: string,
): components["schemas"]["CompleteSlackInstallResponse"] {
  const id = crypto.randomUUID();
  const at = "2026-12-24T00:00:00.000Z";
  const kept = {
    configured: false,
    last4: null,
    updated_at: null,
    updated_by: null,
  };
  return {
    slack_app: {
      id,
      kind: "agent",
      agent_id: agentId,
      state: "created",
      app_id: "A123",
      client_id: "123",
      redirect_url: `https://console.test/agents/${agentId}/slack/callback`,
      created_by_token_user: "U123",
      created_at: at,
      updated_at: at,
      secrets: {
        slack_signing_secret: kept,
        slack_client_secret: kept,
        slack_bot_token: kept,
      },
    },
    installation: {
      id,
      app_id: "A123",
      team_id: "T123",
      bot_user_id: "U123",
      status: "verified",
    },
    agent_identity: {
      id,
      agent_id: agentId,
      provider: "slack_bot",
      app_id: "A123",
      team_id: "T123",
      bot_user_id: "U123",
      credential_ref: "slack/bot",
      status: "active",
      revision: 0,
      created_by: null,
      created_at: at,
      revoked_at: null,
    },
    receipt_id: null,
    finalized: true,
    warnings: [],
    return_to: "approvals",
  };
}

const backFromSlack = (one: SlackAppApproval) =>
  `/agents/${one.agent.id}/slack/callback?state=state1&code=code1`;
/** An agent's manager with no workspace role: their agents are read by name. */
const agentAdmin: Routes = {
  "GET /v1/auth/me": () => json(200, memberMe()),
  "GET /v1/assigned-agents": () => assignedAgents([base]),
};
const rowOf = async (name: string) =>
  (await screen.findByRole("link", { name })).closest("tr") as HTMLElement;
const button = (name: string | RegExp) =>
  screen.getByRole("button", { name }) as HTMLButtonElement;
/** Whether the button is the screen's filled one. */
const isMain = (name: string) => button(name).classList.contains("bg-primary");
const SLACK_ADMIN = "Slack이 앱 설치에 관리자 허락을 받게 되어 있으면";
/** Compared as a number: a failed match on an element prints the whole page. */
const count = (role: string, name?: string | RegExp) =>
  screen.queryAllByRole(role, name === undefined ? {} : { name }).length;

describe("에이전트 › Slack 앱 승인", () => {
  test("an owner and an agent's manager have the tab with the apps left; someone who manages no agent has neither the tab nor the screen", async () => {
    const apps = [app("배포 봇"), approved("분류 봇")];
    renderAt(PAGE, server(apps));
    await screen.findByRole("link", { name: "배포 봇" });
    const tab = screen.getByRole("link", { name: /^Slack 앱 승인/ });
    expect(tab.getAttribute("aria-current")).toBe("page");
    expect(tab.textContent).toBe("Slack 앱 승인 1");
    expect(count("link", /관리자 없는 에이전트/)).toBe(1);
    // The menu row says it too, for someone on another screen.
    await screen.findByRole("link", {
      name: /^전체, 에이전트.*Slack에서 승인할 앱이 1개 있습니다$/,
    });
    expect(document.body.textContent).toContain(
      "승인하기 전에는 새 기능만 꺼져 있습니다.",
    );
    document.body.replaceChildren();

    renderAt(PAGE, { ...server(apps), ...agentAdmin });
    await screen.findByRole("link", { name: /^Slack 앱 승인/ });
    expect(document.body.textContent).toContain(
      "내가 관리하는 에이전트의 앱만 보입니다.",
    );
    // Naming an owner for agents without one stays the workspace's.
    expect(count("link", /관리자 없는 에이전트/)).toBe(0);
    document.body.replaceChildren();

    const none = renderAt(PAGE, {
      ...server(apps),
      ...agentAdmin,
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
    });
    await screen.findByText("찾을 수 없는 화면입니다");
    expect(count("link", /Slack 앱 승인/)).toBe(0);
    expect(none.api.calls.some((call) => call.path === SLACK_APPROVALS)).toBe(
      false,
    );
    document.body.replaceChildren();

    // With one tab left there is no choice to show.
    renderAt("/agents", {
      ...server(apps),
      ...agentAdmin,
      "GET /v1/assigned-agents": () => json(200, { items: [] }),
    });
    await screen.findByRole("heading", { name: "에이전트", level: 1 });
    await waitFor(() => expect(count("table")).toBe(1));
    expect(
      within(screen.getByRole("main")).queryAllByRole("link", { name: /^전체/ })
        .length,
    ).toBe(0);
  });

  for (const [who, agents, found] of [
    ["finds the screen for someone who can approve", [base], 1],
    ["does not name it to anyone else", [], 0],
  ] as const)
    test(`the menu's search ${who}`, async () => {
      const user = await setupUser();
      renderAt("/inbox", {
        ...server([]),
        ...agentAdmin,
        "GET /v1/assigned-agents": () => assignedAgents(agents),
      });
      await screen.findByRole("link", { name: "수신함" });
      await user.click(button("검색"));
      const search = await screen.findByRole("dialog", { name: "검색" });
      await user.type(within(search).getByRole("combobox"), "Slack 앱");
      await waitFor(() =>
        expect(within(search).queryAllByText(/^Slack 앱 승인/).length).toBe(
          found,
        ),
      );
    });

  test("12 apps are all shown with nothing to narrow them; a 13th brings the search, the filters and pages, on the apps left", async () => {
    const few = [...many(11, app), approved("끝난 봇")];
    renderAt(PAGE, server(few));
    await screen.findByRole("link", { name: "봇 11" });
    await screen.findByRole("link", { name: "끝난 봇" });
    screen.getByText("12개 가운데 1개 끝남");
    expect(
      ["searchbox", "combobox", "meter"].map((role) => count(role)),
    ).toEqual([0, 0, 0]);
    document.body.replaceChildren();

    const user = await setupUser();
    const { api, history } = renderAt(
      PAGE,
      server([...many(11, app), approved("끝난 봇"), approved("또 끝난 봇")]),
    );
    await screen.findByRole("link", { name: "봇 10" });
    // The apps left come first; the approved are one link away.
    expect(count("link", "끝난 봇")).toBe(0);
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("2");
    await user.click(screen.getByRole("link", { name: "승인된 앱 2개 보기" }));
    await screen.findByRole("link", { name: "끝난 봇" });
    expect(history.location.search).toBe("?state=approved");
    expect((await rowOf("끝난 봇")).textContent).toMatch(
      /끝난 봇승인됨 · 12월 1일 \S+ Mina/,
    );
    screen.getByRole("link", { name: "남은 앱 11개 보기" });
    const states = screen.getByRole("combobox", { name: "상태" });
    // No app is unfinished, so there is no such choice.
    expect(
      within(states)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["남은 앱 11", "승인 필요 11", "승인됨 2", "모든 앱 13"]);
    await user.selectOptions(states, "모든 앱 13");
    await screen.findByRole("link", { name: "봇 10" });
    // The window holds ten; the API's pages of twelve are cut to it.
    await screen.findByText("13개 가운데 1–10");
    await user.click(screen.getByRole("button", { name: "다음" }));
    await screen.findByRole("link", { name: "또 끝난 봇" });
    screen.getByRole("link", { name: "봇 11" });
    expect(count("link", "봇 10")).toBe(0);
    screen.getByText("13개 가운데 11–13");
    expect(history.location.search).toBe("?state=all&from=11");
    // A new search starts over on its first page.
    await user.type(screen.getByRole("searchbox"), "봇 7");
    // While the address still says 11, the word may be asked of page 2 as well.
    await waitFor(() =>
      expect(
        api.calls.some(({ search }) => {
          const asked = new URLSearchParams(search);
          return asked.get("q") === "봇 7" && asked.get("page") === "1";
        }),
      ).toBe(true),
    );
    // 봇 7 alone is the answer: the whole list's first page has both, and the
    // screen has neither while it reads.
    await waitFor(() =>
      expect([count("link", "봇 7"), count("link", "봇 1")]).toEqual([1, 0]),
    );
    expect(history.location.search).toBe("?state=all");
  });

  test("a first row past the end moves to the last page, and a feature no app waits for narrows nothing", async () => {
    const { history } = renderAt(
      `${PAGE}?from=97&feature=base`,
      server(many(13, app)),
    );
    await screen.findByRole("link", { name: "봇 13" });
    await waitFor(() =>
      expect(new URLSearchParams(history.location.search).get("from")).toBe(
        "11",
      ),
    );
    expect(
      (screen.getByRole("combobox", { name: "기능" }) as HTMLSelectElement)
        .value,
    ).toBe("");
  });

  test("the feature filter lists only what some app waits for and narrows the rows to it", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      server([
        ...many(12, app),
        app("메신저 봇", { missing_features: [DIRECT_MESSAGES] }),
      ]),
    );
    const filter = await screen.findByRole("combobox", { name: "기능" });
    expect(
      within(filter)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "모든 기능",
      "부탁한 글에 상태 이모지 달기",
      "앱의 DM으로 글 보내기",
    ]);
    await user.selectOptions(filter, "direct_messages");
    await screen.findByRole("link", { name: "메신저 봇" });
    await waitFor(() => expect(count("link", "봇 1")).toBe(0));
    expect(count("link", /보기$/)).toBe(0);
  });

  test("a filter in the address narrows the list from the start", async () => {
    renderAt(
      `${PAGE}?feature=direct_messages&state=approved`,
      server([
        ...many(12, app),
        app("메신저 봇", { missing_features: [DIRECT_MESSAGES] }),
      ]),
    );
    const filter = await screen.findByRole("combobox", { name: "기능" });
    expect((filter as HTMLSelectElement).value).toBe("direct_messages");
    await screen.findByText("찾는 앱이 없습니다.");
  });

  test("a list that cannot be read again stays, with why", async () => {
    const user = await setupUser();
    const apps = many(13, app);
    const routes = server(apps);
    let broken = false;
    renderAt(PAGE, {
      ...routes,
      [`GET ${SLACK_APPROVALS}`]: (request) =>
        broken
          ? apiError(503, "BACKEND_UNAVAILABLE", "down")
          : (routes[`GET ${SLACK_APPROVALS}`]?.(request) ?? json(500, {})),
      [startOf(apps[0] as SlackAppApproval)]: () => {
        broken = true;
        return apiError(409, "SLACK_APP_GONE", "gone");
      },
    });
    await user.click(await screen.findByRole("button", { name: "다음: 봇 1" }));
    // The whole list and the filtered one, each above what it still shows.
    await waitFor(() =>
      expect(
        screen
          .queryAllByText("불러오지 못했습니다")
          .filter((title) => title.closest('[data-slot="alert"]')).length,
      ).toBe(2),
    );
    expect(count("link", "봇 1")).toBe(1);
  });

  test("a button leads to Slack, asks to come back here, and holds the others meanwhile", async () => {
    const user = await setupUser();
    const [first, second] = [app("배포 봇"), app("분류 봇")];
    const { api, left } = renderAt(PAGE, server([first, second]));
    await screen.findByRole("heading", { name: "새로 필요한 권한" });
    expect(document.body.textContent).toContain(SLACK_ADMIN);
    // The next app's own button is the main one while no bar has it.
    expect(isMain("Slack에서 승인: 배포 봇")).toBe(true);
    expect(isMain("Slack에서 승인: 분류 봇")).toBe(false);
    await user.click(button("Slack에서 승인: 배포 봇"));
    await waitFor(() => expect(left).toEqual([authorizeUrl(first)]));
    expect(api.calls.filter((call) => call.method === "POST")).toMatchObject([
      { body: { return_to: "approvals" } },
    ]);
    expect(button("Slack에서 승인: 분류 봇").disabled).toBe(true);
  });

  test("back from Slack it names the app just approved and offers the next in the same place, until none is left", async () => {
    const user = await setupUser();
    const [first, second] = [app("배포 봇"), app("분류 봇")];
    const routes = server([first, second]);
    const { left, history } = renderAt(backFromSlack(first), routes);
    await screen.findByText("배포 봇 앱이 끝났습니다. 1개 남았습니다.");
    expect(history.location.pathname).toBe(PAGE);
    expect(history.location.search).toBe("");
    screen.getByText("2개 가운데 1개 끝남");
    expect(isMain("다음: 분류 봇")).toBe(true);
    expect(isMain("Slack에서 승인: 분류 봇")).toBe(false);
    await user.click(button("다음: 분류 봇"));
    await waitFor(() => expect(left).toEqual([authorizeUrl(second)]));
    document.body.replaceChildren();

    renderAt(backFromSlack(second), routes);
    await screen.findByText(
      "남은 앱이 없습니다. 꺼져 있던 기능을 이제 쓸 수 있습니다.",
    );
    expect(count("button", /^다음:/)).toBe(0);
    // What is finished stays in sight; what was asked for does not.
    await screen.findByRole("link", { name: "배포 봇" });
    expect(count("heading", "새로 필요한 권한")).toBe(0);
    expect(document.body.textContent).not.toContain(SLACK_ADMIN);
    // Each app's own state says it; the page does not say it again.
    expect(count("columnheader", "꺼진 기능")).toBe(0);
    expect(screen.queryByText(/가운데 .*끝남/)).toBeNull();
    expect(
      screen
        .getAllByText("승인됨")
        .filter((word) => word.closest("table") === null),
    ).toEqual([]);
  });

  /** The page's own links; the side menu has one of the same name. */
  const waysOut = () =>
    within(document.querySelector("main") as HTMLElement)
      .queryAllByRole("link")
      .map((link) => link.getAttribute("href"));
  const UNCONFIRMED = /^Slack에서 승인한 일이 끝났는지 확인하지 못했습니다/;
  /** Approvals that answer once, for the side menu, and never again. */
  function stalledList(routes: Routes): Routes {
    let asked = 0;
    const list = `GET ${SLACK_APPROVALS}` as const;
    return {
      ...routes,
      [list]: (request, ...rest) =>
        asked++ === 0
          ? (routes[list] as NonNullable<Routes[typeof list]>)(request, ...rest)
          : new Promise<Response>(() => {}),
    };
  }

  test("a finished approval comes back here though the list never answers again", async () => {
    const [first, second] = [app("배포 봇"), app("분류 봇")];
    const { history } = renderAt(
      backFromSlack(first),
      stalledList(server([first, second])),
    );
    await waitFor(() => expect(history.location.pathname).toBe(PAGE));
    // Nor is the app just approved offered again from the old list.
    await screen.findByRole("heading", { name: "에이전트", level: 1 });
    expect(count("button", /배포 봇/)).toBe(0);
  });

  test("what a finished approval left to do is said though the list never answers again", async () => {
    const one = app("배포 봇");
    renderAt(backFromSlack(one), {
      ...stalledList(server([one])),
      [COMPLETE]: () =>
        json(200, {
          ...completed(one.agent.id),
          warnings: [{ code: "reinstall_required" }],
        }),
    });
    await waitFor(() =>
      expect(document.querySelector("output")?.textContent).toBe("재설치 필요"),
    );
    expect(waysOut()).toContain(PAGE);
  });

  test("an approval nothing is heard of is called unconfirmed, not failed, and its late answer still counts", async () => {
    const one = app("배포 봇");
    const routes = server([one]);
    const answer = Promise.withResolvers<void>();
    // The page's own wait ends at once; every other timer is as it was. Not a
    // spy: Testing Library takes a mocked setTimeout for a fake clock.
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((
      run: () => void,
      ms?: number,
      ...rest: unknown[]
    ) =>
      real(
        run,
        ms === SLACK_ANSWER_WAIT_MS ? 0 : ms,
        ...rest,
      )) as typeof setTimeout;
    try {
      const { history } = renderAt(backFromSlack(one), {
        ...routes,
        [COMPLETE]: async (request, ...rest) => {
          await answer.promise;
          return (routes[COMPLETE] as NonNullable<Routes[string]>)(
            request,
            ...rest,
          );
        },
      });
      await screen.findByText(UNCONFIRMED);
      expect(waysOut()).toEqual([PAGE, `/agents/${one.agent.id}?tab=slack`]);
      answer.resolve();
      await waitFor(() => expect(history.location.pathname).toBe(PAGE));
    } finally {
      globalThis.setTimeout = real;
    }
  });

  test("a late answer does not pull back someone who went on to another screen", async () => {
    const [first, second] = [app("배포 봇"), app("분류 봇")];
    const routes = server([first, second]);
    const answer = Promise.withResolvers<void>();
    let answered = false;
    const { history, api } = renderAt(backFromSlack(first), {
      ...routes,
      [COMPLETE]: async () => {
        await answer.promise;
        answered = true;
        return json(200, completed(first.agent.id));
      },
    });
    await screen.findByText("준비 중…");
    const lists = () =>
      api.calls.filter((call) => call.path === SLACK_APPROVALS).length;
    history.push("/agents");
    await waitFor(() =>
      expect(screen.queryAllByText("준비 중…")).toHaveLength(0),
    );
    const before = lists();
    answer.resolve();
    await waitFor(() => expect(answered && lists() > before).toBe(true));
    expect(history.location.pathname).toBe("/agents");
  });

  for (const [what, answer, says] of [
    [
      "a cut connection",
      () => Promise.reject(new TypeError("fetch failed")),
      UNCONFIRMED,
    ],
    [
      "a server that ran out of time",
      () => apiError(503, "BACKEND_UNAVAILABLE", "timed out", true),
      UNCONFIRMED,
    ],
    [
      "a spent link",
      () => apiError(409, "SLACK_INSTALL_STATE_INVALID", "spent"),
      /^설치 링크가 만료됐거나 이미 사용됐습니다/,
    ],
  ] as const)
    test(`${what} leads to the approvals and to the agent`, async () => {
      const one = app("배포 봇");
      renderAt(backFromSlack(one), { ...server([one]), [COMPLETE]: answer });
      await screen.findByText(says);
      expect(waysOut()).toEqual([PAGE, `/agents/${one.agent.id}?tab=slack`]);
    });

  test("an approval Slack refused leads back here and to the agent, and says why", async () => {
    const one = app("배포 봇");
    renderAt(backFromSlack(one), {
      ...server([one]),
      [COMPLETE]: () =>
        apiError(409, "SLACK_INSTALL_DENIED", "denied", false, {
          return_to: "approvals",
        }),
    });
    await screen.findByText(/^Slack에서 설치를 허용하지 않았습니다/);
    expect(
      within(document.querySelector("main") as HTMLElement)
        .getByRole("link", { name: "Slack 앱 승인" })
        .getAttribute("href"),
    ).toBe(PAGE);
  });

  test("coming back later, whoever it is reads who approved last and goes on from the apps left", async () => {
    renderAt(PAGE, {
      ...server([
        ...many(12, app),
        approved("먼저 끝난 봇", "Joon", "2026-11-03T03:00:00.000Z"),
        approved("나중에 끝난 봇", "Mina", "2026-12-05T03:00:00.000Z"),
      ]),
      ...agentAdmin,
    });
    const text = await screen.findByText(/^마지막 승인은/);
    expect(text.textContent).toMatch(
      /12월 5일 .*Mina 님입니다\. 남은 12개를 이어서 합니다\./,
    );
    screen.getByText("14개 가운데 2개 끝남");
    expect(button("다음: 봇 1").disabled).toBe(false);
  });

  test("a row's features open what is off, what happens until then and the names Slack shows", async () => {
    const user = await setupUser();
    renderAt(
      PAGE,
      server([
        app("배포 봇", { missing_features: [REACTIONS, DIRECT_MESSAGES] }),
      ]),
    );
    const row = await rowOf("배포 봇");
    await user.click(
      within(row).getAllByRole("button", {
        name: /^배포 봇의 꺼진 기능 보기/,
      })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole("dialog", {
      name: "배포 봇: 꺼진 기능",
    });
    const items = within(dialog).getAllByRole("listitem");
    const scopes = ["reactions:write", "im:write"];
    expect(items.map((item) => item.textContent)).toEqual([
      "부탁한 글에 상태 이모지 달기부탁한 글에 👀, ✅ 같은 이모지로 일의 상태를 보입니다. 승인 전에는 이모지 없이 답합니다.자세히: 부탁한 글에 상태 이모지 달기",
      "앱의 DM으로 글 보내기알림을 이 앱의 DM으로 보냅니다. 웹에서 먼저 말을 건 사람의 Slack DM에도 그 글을 남깁니다. 승인 전에는 알림이 Slack의 앱 목록 아래로 가고, 웹에서 쓴 글은 이미 열린 DM에만 남습니다.자세히: 앱의 DM으로 글 보내기",
    ]);
    for (const [index, item] of items.entries()) {
      const more = await rowDetails(user, item);
      expect(more.textContent).toContain(scopes[index] as string);
      await user.keyboard("{Escape}");
    }
    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(count("dialog")).toBe(0));
  });

  test.each([
    ["off in one row", [REACTIONS], true],
    ["off in none", [], false],
  ] as const)(
    "the column of features that are off is there with something %s",
    async (_, missing, there) => {
      renderAt(
        PAGE,
        server([
          app("배포 봇", { missing_features: [...missing] }),
          app("리뷰 봇", { missing_features: [] }),
        ]),
      );
      await rowOf("리뷰 봇");
      expect(
        screen.queryAllByRole("columnheader", { name: "꺼진 기능" }),
      ).toHaveLength(there ? 1 : 0);
    },
  );

  test("on a phone a row's lines say its state, then what is off or who started it", async () => {
    renderAt(
      PAGE,
      server([
        app("배포 봇", { missing_features: [REACTIONS, DIRECT_MESSAGES] }),
        app("리뷰 봇"),
        app("분류 봇", {
          state: "unfinished",
          last_started: step("Joon", "2026-12-05T03:00:00.000Z"),
        }),
      ]),
    );
    const lines = async (name: string) =>
      (await rowOf(name)).querySelector("[data-slot=table-summary]")
        ?.textContent;
    expect(await lines("배포 봇")).toBe(
      "승인 필요 · 부탁한 글에 상태 이모지 달기, 앱의 DM으로 글 보내기 · 결제팀",
    );
    expect(await lines("리뷰 봇")).toBe(
      "승인 필요 · 부탁한 글에 상태 이모지 달기 · 결제팀",
    );
    expect(await lines("분류 봇")).toMatch(
      /^Slack에서 끝나지 않음 · .*Joon 님이 시작 · 결제팀$/,
    );
  });

  test("an app not finished in Slack says who started it and offers another try", async () => {
    renderAt(
      PAGE,
      server([
        app("분류 봇", {
          state: "unfinished",
          last_started: step("Joon", "2026-12-05T03:00:00.000Z"),
        }),
        app("고아 봇", {
          state: "unfinished",
          last_started: { at: "2026-12-05T03:00:00.000Z", by: null },
        }),
      ]),
    );
    const row = await rowOf("분류 봇");
    expect(row.textContent).toContain("Slack에서 끝나지 않음");
    expect(row.textContent).toMatch(/12월 5일 \S+ Joon 님이 시작/);
    within(row).getByRole("button", { name: "다시 승인: 분류 봇" });
    expect((await rowOf("고아 봇")).textContent).toMatch(/12월 5일 \S+ 시작/);
  });

  for (const [token, reason] of [
    ["needs_reentry", "앱 생성 토큰이 끊겨 승인할 수 없습니다."],
    ["unset", "앱 생성 토큰이 없어 승인할 수 없습니다."],
  ] as const)
    test(`with the token ${token} no approval starts: an owner is led to it, an agent's manager is told whom to ask`, async () => {
      const apps = [app("배포 봇")];
      const ASK =
        "워크스페이스 오너에게 워크스페이스의 Slack 설정에서 토큰을 넣어 달라고 부탁하세요.";
      renderAt(PAGE, server(apps, token));
      await screen.findByText(reason);
      expect(
        screen
          .getByRole("link", {
            name: "워크스페이스의 Slack 설정에서 토큰 넣기",
          })
          .getAttribute("href"),
      ).toBe("/settings/workspace/integrations/slack");
      expect(button("Slack에서 승인: 배포 봇").disabled).toBe(true);
      expect(document.body.textContent).not.toContain(ASK);
      document.body.replaceChildren();

      renderAt(PAGE, { ...server(apps, token), ...agentAdmin });
      await screen.findByText(`${reason} ${ASK}`);
      expect(button("Slack에서 승인: 배포 봇").disabled).toBe(true);
      expect(count("link", "워크스페이스의 Slack 설정에서 토큰 넣기")).toBe(0);
    });

  test("with nothing left it says so, dead token or not", async () => {
    renderAt(PAGE, server([approved("끝난 봇")], "needs_reentry"));
    await screen.findByText("지금 필요한 새 권한이 없습니다.");
    expect(count("link", "끝난 봇")).toBe(0);
    expect(document.body.textContent).not.toContain("토큰이 끊겨");
  });

  test("a refused start says why, lets go of the buttons and reads the list again", async () => {
    const user = await setupUser();
    const apps = [app("배포 봇"), app("분류 봇")];
    const { left } = renderAt(PAGE, {
      ...server(apps),
      [startOf(apps[0] as SlackAppApproval)]: () => {
        apps.shift();
        return apiError(409, "SLACK_APP_GONE", "gone");
      },
    });
    await user.click(
      await screen.findByRole("button", { name: "Slack에서 승인: 배포 봇" }),
    );
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(alert.textContent).not.toBe(""));
    await waitFor(() => expect(count("link", "배포 봇")).toBe(0));
    expect(button("Slack에서 승인: 분류 봇").disabled).toBe(false);
    expect(left).toEqual([]);
  });
});

describe("Slack 앱 승인으로 가는 길", () => {
  const TITLE = "Slack에서 승인할 앱이 3개 있습니다";
  const apps = () => [
    app("배포 봇"),
    app("분류 봇", { missing_features: [REACTIONS, DIRECT_MESSAGES] }),
    app("메신저 봇", { state: "unfinished" }),
    approved("끝난 봇"),
  ];

  test("the inbox has one line for them, counted once in its badge", async () => {
    renderAt("/inbox", server(apps()));
    const row = (await screen.findByRole("link", { name: TITLE })).closest(
      "li",
    ) as HTMLElement;
    expect(row.textContent).toContain("배포 봇 외 2개");
    await screen.findByText(
      /앱마다 관리하는 사람 가운데 한 명만 하면 됩니다\./,
    );
    expect(
      screen.getByRole("link", { name: "승인하러 가기" }).getAttribute("href"),
    ).toBe(PAGE);
    await screen.findByRole("link", { name: "수신함 할 일 1개" });
  });

  test("neither says anything once every app is approved", async () => {
    renderAt("/inbox", server([approved("끝난 봇")]));
    await screen.findAllByText("받은 것이 없습니다.");
    await screen.findByRole("link", { name: "수신함" });
    expect(document.body.textContent).not.toContain("Slack에서 승인할 앱");
    document.body.replaceChildren();

    const { api } = renderAt("/", server([approved("끝난 봇")]));
    await waitFor(() =>
      expect(api.calls.some((call) => call.path === SLACK_APPROVALS)).toBe(
        true,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.body.textContent).not.toContain("Slack에서 승인할 앱");
  });

  for (const [what, routes] of [
    [
      "the approvals",
      { [`GET ${SLACK_APPROVALS}`]: () => apiError(503, "INTERNAL", "down") },
    ],
    [
      "whether the reader manages an agent",
      {
        ...agentAdmin,
        "GET /v1/assigned-agents": () => apiError(503, "INTERNAL", "down"),
      },
    ],
  ] as const satisfies readonly (readonly [string, Routes])[])
    test(`the inbox's badge does not say 0 while ${what} cannot be read`, async () => {
      const { api } = renderAt("/inbox", { ...server([]), ...routes });
      const [failing] = Object.keys(routes).slice(-1);
      await waitFor(() =>
        expect(
          api.calls.some((call) => `${call.method} ${call.path}` === failing),
        ).toBe(true),
      );
      await screen.findByRole("link", { name: "수신함" });
      expect(count("link", /^수신함 할 일/)).toBe(0);
    });
});

describe("Slack 앱 승인 › 새 목록을 기다리는 동안", () => {
  const LIST = `GET ${SLACK_APPROVALS}`;
  const LOADING = "불러오는 중입니다";

  /** 13 apps over a server whose answers `holds` picks wait for `answer`. */
  function slowServer(holds: (asked: URLSearchParams) => boolean) {
    const routes = server([
      ...many(12, app),
      app("메신저 봇", { missing_features: [DIRECT_MESSAGES] }),
    ]);
    const waiting: ((failure: Response | undefined) => void)[] = [];
    return {
      routes: {
        ...routes,
        [LIST]: async (request: Request) => {
          const failure = holds(new URL(request.url).searchParams)
            ? await new Promise<Response | undefined>((resolve) =>
                waiting.push(resolve),
              )
            : undefined;
          return failure ?? (await routes[LIST]?.(request)) ?? json(500, {});
        },
      } satisfies Routes,
      asked: () => waitFor(() => expect(waiting.length).toBeGreaterThan(0)),
      answer: (failure?: Response) => {
        for (const resolve of waiting.splice(0)) resolve(failure);
      },
    };
  }
  const loading = () => screen.queryAllByText(LOADING).length;
  const busy = (name: string) =>
    screen
      .getByRole("link", { name })
      .closest("[aria-busy]")
      ?.getAttribute("aria-busy");

  test("the rows stay, marked busy, until the list for a page, a search or a filter arrives", async () => {
    const user = await setupUser();
    const { routes, asked, answer } = slowServer(
      (query) =>
        query.get("page") === "2" || query.has("q") || query.has("feature"),
    );
    renderAt(PAGE, routes);
    await screen.findByRole("link", { name: "봇 1" });

    await user.click(screen.getByRole("button", { name: "다음" }));
    await asked();
    expect([count("link", "봇 1"), loading(), busy("봇 1")]).toEqual([
      1,
      0,
      "true",
    ]);
    screen.getByText("13개 가운데 1–10");
    answer();
    await screen.findByRole("link", { name: "메신저 봇" });
    expect([count("link", "봇 1"), busy("메신저 봇")]).toEqual([0, "false"]);

    await user.type(screen.getByRole("searchbox"), "봇 7");
    await asked();
    // Typing went back to the first page before the word was sent.
    expect([count("link", "봇 1"), loading(), busy("봇 1")]).toEqual([
      1,
      0,
      "true",
    ]);
    answer();
    // 봇 7 is on both lists; 봇 1 goes when the word's answer comes.
    await waitFor(() => expect(count("link", "봇 1")).toBe(0));

    await user.selectOptions(
      screen.getByRole("combobox", { name: "기능" }),
      "direct_messages",
    );
    await asked();
    expect([count("link", "봇 7"), loading(), busy("봇 7")]).toEqual([
      1,
      0,
      "true",
    ]);
    answer();
    await screen.findByText("찾는 앱이 없습니다.");
    expect(count("link", "봇 7")).toBe(0);

    // That none was found is said of the search it was found for alone.
    await user.clear(screen.getByRole("searchbox"));
    await asked();
    expect([
      screen.queryAllByText("찾는 앱이 없습니다.").length,
      loading(),
    ]).toEqual([0, 1]);
    answer();
    await screen.findByRole("link", { name: "메신저 봇" });
  });

  test("the first list is waited for on the loading screen", async () => {
    // The whole list first, then the filtered one inside the screen.
    const { routes, asked, answer } = slowServer(() => true);
    renderAt(PAGE, routes);
    for (const _ of ["whole", "filtered"]) {
      await asked();
      await waitFor(() => expect(loading()).toBe(1));
      expect(count("table")).toBe(0);
      answer();
    }
    await screen.findByRole("link", { name: "봇 1" });
    expect(loading()).toBe(0);
  });

  test("a list that fails takes the rows before it off the screen and says why", async () => {
    const user = await setupUser();
    const { routes, asked, answer } = slowServer((query) =>
      query.has("feature"),
    );
    renderAt(PAGE, routes);
    await screen.findByRole("link", { name: "봇 1" });
    await user.selectOptions(
      screen.getByRole("combobox", { name: "기능" }),
      "direct_messages",
    );
    await asked();
    expect(count("link", "봇 1")).toBe(1);
    answer(apiError(503, "BACKEND_UNAVAILABLE", "down"));
    await screen.findByText("불러오지 못했습니다");
    expect([count("table"), count("link", "봇 1"), loading()]).toEqual([
      0, 0, 0,
    ]);
    expect(count("button", "다음")).toBe(0);
  });
});
