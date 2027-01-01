import { afterEach, describe, expect, test } from "bun:test";
import {
  listUsableAgentsResponseSchema,
  type UsableAgent,
} from "@werft-ai/contracts";
import { setupUser, setViewport } from "@werft-ai/ui/test-support/dom";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import {
  workAgent,
  workRoutes,
  workSession,
} from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

// An agent of another team that the person may talk to: its page and how it
// stands are not theirs to read, its conversation is.

const { renderAt, screen, waitFor, within } = await appHarness();

const PC = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
afterEach(() => setViewport(PC));

const OURS = { ...workAgent("우리 팀 에이전트"), character: undefined };
const THEIRS = {
  ...workAgent("배포 지기"),
  description: "배포를 돌봅니다.",
  character: { kind: "whale", color: "blue" } as const,
};
const usable = (agent: typeof OURS | typeof THEIRS) =>
  ({
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    description: agent.description,
    ...(agent.character ? { character: agent.character } : {}),
    managing_team_name: agent.managing_team_name ?? "플랫폼팀",
    active_settings_id: agent.active_settings_id ?? "",
  }) as UsableAgent;
const session = workSession("배포 점검", "idle", THEIRS.name);
const work = {
  ...session,
  agent: session.agent && { ...session.agent, id: THEIRS.id },
};

/** `inside`: the agent is in the list the person is given. */
function server(who: ReturnType<typeof me>, inside: boolean): Routes {
  return {
    ...workRoutes({
      agents: inside ? [OURS, THEIRS] : [OURS],
      sessions: [work],
    }),
    "GET /v1/auth/me": () => json(200, who),
    // A page each: the whole list is read, not its first page.
    "GET /v1/usable-agents": (request) =>
      json(
        200,
        listUsableAgentsResponseSchema.parse(
          new URL(request.url).searchParams.has("cursor")
            ? { items: [usable(THEIRS)] }
            : { items: [usable(OURS)], next_cursor: "next" },
        ),
      ),
  };
}

const WHO = {
  "someone of another team": { who: memberMe(), inside: false },
  "someone of its team": { who: memberMe(), inside: true },
  "a workspace owner": { who: me(), inside: true },
} as const;

describe.each(Object.entries(WHO))("%s", (_, { who, inside }) => {
  const gear = (within_: HTMLElement) =>
    within(within_).queryAllByRole("link", {
      name: `${THEIRS.name} 상세 보기`,
    }).length;

  test("finds the agent in the menu, and opens its conversation from there", async () => {
    renderAt("/inbox", server(who, inside));
    const nav = await screen.findByRole("group", { name: "에이전트" });
    const row = await within(nav).findByRole("link", { name: /배포 지기/ });
    expect(row.getAttribute("href")).toStartWith(`/dm/${THEIRS.id}`);
    // How another team's stands is not told, so it is not said as known.
    expect(row.querySelectorAll("[data-slot=status-dot]")).toHaveLength(
      inside ? 1 : 0,
    );
    expect(
      within(nav).getAllByRole("link", { name: /배포 지기/ }),
    ).toHaveLength(1);
  });

  test("finds it in the list of agents, with its details only for whoever may read them", async () => {
    renderAt("/agents", server(who, inside));
    const main = await screen.findByRole("main");
    const link = await within(main).findByRole("link", { name: "배포 지기" });
    expect(link.getAttribute("href")).toStartWith(`/dm/${THEIRS.id}`);
    const row = link.closest("tr") as HTMLElement;
    expect(gear(row)).toBe(inside ? 1 : 0);
    expect(row.textContent).toContain("배포를 돌봅니다.");
  });

  test("finds it on a phone's agents, counted with the rest", async () => {
    setViewport(PHONE);
    renderAt("/agents", server(who, inside));
    const main = await screen.findByRole("main");
    const link = await within(main).findByRole("link", { name: /배포 지기/ });
    expect(link.getAttribute("href")).toStartWith(`/dm/${THEIRS.id}`);
    await waitFor(() =>
      expect(
        within(main).getByRole("link", { name: /^전체/ }).textContent,
      ).toContain("2"),
    );
  });

  test("sees its face on the row of a session with it", async () => {
    renderAt("/my-sessions", server(who, inside));
    const main = await screen.findByRole("main");
    await within(main).findAllByText("배포 점검");
    await waitFor(() =>
      expect(
        main.querySelectorAll("[data-slot=character][data-kind=whale]").length,
      ).toBeGreaterThan(0),
    );
  });
});

test("the list of agents finds another team's by what is typed, as it finds the rest", async () => {
  renderAt("/agents", server(memberMe(), false));
  const main = await screen.findByRole("main");
  await within(main).findByRole("link", { name: "배포 지기" });
  const names = () =>
    within(main)
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/dm/"))
      .map((link) => link.textContent);
  expect(names()).toEqual(["우리 팀 에이전트", "배포 지기"]);
  await (await setupUser()).type(within(main).getByRole("searchbox"), "지기");
  await waitFor(() => expect(names()).toEqual(["배포 지기"]));
});

test("whoever cannot start work is not asked about other teams' agents", async () => {
  const { api } = renderAt(
    "/agents",
    server(me(["sessions:read"], "member"), false),
  );
  await screen.findAllByText("우리 팀 에이전트");
  expect(
    api.calls.filter(({ path }) => path === "/v1/usable-agents"),
  ).toHaveLength(0);
});
