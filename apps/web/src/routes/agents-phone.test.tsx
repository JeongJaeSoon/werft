import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AgentListItem, SlackAppApproval } from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import {
  json,
  me,
  memberMe,
  SLACK_APPROVALS,
  slackApprovals,
} from "../test-support/fake-api.ts";
import { workAgent } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

beforeEach(() => setViewport({ width: 390, height: 844 }));
afterEach(() => setViewport({ width: 1440, height: 900 }));

const resting = workAgent("문서 정리");
const working = workAgent("리뷰 도우미", { running: 2 });
const stopped = workAgent("배포 지기", { stopped: true });
const asking = workAgent("결제 담당", { waiting: 1, running: 1 });
const draft = workAgent("정산 도우미", { activation: "draft" });

const toApprove = (name: string): SlackAppApproval => ({
  slack_app_id: crypto.randomUUID(),
  agent: { id: crypto.randomUUID(), name },
  team_name: "결제팀",
  state: "needs_approval",
  missing_features: [],
  last_started: null,
  last_approved: null,
});

function server(
  agents: readonly AgentListItem[],
  { member = false, approvals = [] as readonly SlackAppApproval[] } = {},
): Routes {
  return {
    "GET /v1/auth/me": () => json(200, member ? memberMe() : me()),
    "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
    "GET /v1/assigned-agents": () => json(200, { items: [] }),
    [`GET ${SLACK_APPROVALS}`]: () => json(200, slackApprovals(approvals)),
  };
}

const list = async () => within(await screen.findByRole("table"));
const rows = async () =>
  (await list())
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
const tabs = async () =>
  within(
    await screen.findByRole("navigation", { name: "에이전트 상태" }),
  ).getAllByRole("link");
const line = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[data-slot="phone-header"]',
    );
    if (found === null) throw new Error("no line on top");
    return within(found);
  });

describe("the agents on a phone", () => {
  const everyone = [resting, stopped, draft, working, asking];

  test("those who wait for a person come first, and what nobody can talk to last; the tabs say how many stand how", async () => {
    renderAt("/agents", server(everyone));
    expect(await rows()).toEqual([
      ["결제 담당", `/dm/${asking.id}?tab=team`],
      ["리뷰 도우미", `/dm/${working.id}?tab=team`],
      ["문서 정리", `/dm/${resting.id}?tab=team`],
      ["배포 지기", `/dm/${stopped.id}?tab=team`],
      ["정산 도우미", `/agents/${draft.id}`],
    ]);
    expect((await tabs()).map((tab) => tab.textContent)).toEqual([
      "전체 5",
      "답변 대기 1",
      "진행 중 1",
      "쉬는 중 1",
      "긴급 정지됨 1",
    ]);
  });

  test("a tab keeps to its state, by its address too", async () => {
    const { history } = renderAt("/agents", server(everyone));
    const user = await setupUser();
    const [, , atWork] = await tabs();
    await user.click(atWork as HTMLElement);
    await waitFor(() => expect(history.location.search).toBe("?tab=run"));
    await waitFor(async () =>
      expect((await rows()).map(([name]) => name)).toEqual(["리뷰 도우미"]),
    );
  });

  test("a state nobody is in has no tab, and one this build does not know is every agent", async () => {
    renderAt("/agents?tab=managed", server([resting]));
    expect((await tabs()).map((tab) => tab.textContent)).toEqual([
      "전체 1",
      "쉬는 중 1",
    ]);
    expect((await rows()).map(([name]) => name)).toEqual(["문서 정리"]);
  });

  test("there is no search by name and no assistant on top of the list", async () => {
    renderAt("/agents", server([resting]));
    await rows();
    expect(
      within(document.getElementById("main") as HTMLElement).queryAllByRole(
        "searchbox",
      ),
    ).toHaveLength(0);
    expect((await rows()).map(([name]) => name)).toEqual(["문서 정리"]);
  });

  test("the ⋯ leads an owner to the Slack apps to approve, with their count, and to the agents without a manager", async () => {
    const { history } = renderAt(
      "/agents",
      server([resting], { approvals: [toApprove("리뷰"), toApprove("배포")] }),
    );
    const user = await setupUser();
    const more = await (await line()).findByRole("button", {
      name: "더 보기, Slack에서 승인할 앱이 2개 있습니다",
    });
    await user.click(more);
    const menu = within(await screen.findByRole("menu"));
    expect(
      menu.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Slack 앱 승인 2", "관리자 없는 에이전트"]);
    await user.click(
      menu.getByRole("menuitem", { name: "관리자 없는 에이전트" }),
    );
    await waitFor(() =>
      expect(history.location.pathname).toBe("/agents/ownerless"),
    );
  });

  test("[보안] a member who manages no agent has neither list behind a ⋯", async () => {
    renderAt("/agents", {
      ...server([resting], { member: true }),
      [`GET ${SLACK_APPROVALS}`]: () => json(200, slackApprovals([])),
    });
    await rows();
    const top = await line();
    await top.findByRole("button", { name: "새 에이전트" });
    expect(top.queryAllByRole("button", { name: /^더 보기/ })).toHaveLength(0);
  });
});
