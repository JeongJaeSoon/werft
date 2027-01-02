import { describe, expect, test } from "bun:test";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_TABS } from "../routes/agent-detail/navigation.ts";
import { agentMenu } from "../test-support/agent-menu.ts";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen, within } = await appHarness();

const AT = "2026-12-16T05:20:00.000Z";
const PAGE = `/agents/${AGENT_ID}`;
const at = (tab: string) => (tab === "overview" ? PAGE : `${PAGE}?tab=${tab}`);

/** Who looks: the first two manage the agent. */
const READERS = {
  owner: { who: me(undefined, "owner"), manages: true },
  "agent's manager": { who: memberMe(), manages: true },
  member: { who: memberMe(), manages: false },
} as const;

const routes = (
  { who, manages }: (typeof READERS)[keyof typeof READERS],
  over: Parameters<typeof agentServer>[0] = {},
) => ({
  ...agentServer({ ...over, ...(manages ? {} : { actions: [] }) }).routes,
  "GET /v1/auth/me": () => json(200, who),
  "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
  "GET /v1/assigned-agents": () => json(200, { items: [] }),
});
const menu = agentMenu(screen);
const MENU = { name: "결제 담당 메뉴" };

describe("the agent's menu", () => {
  for (const [name, reader] of Object.entries(READERS))
    test(`${name} ${reader.manages ? "has every page" : "has neither the memory nor the secrets, which only who manages the agent may read"}`, async () => {
      renderAt(PAGE, routes(reader));
      await menu.ready();
      const kept = reader.manages ? ["기억", "비밀 값"] : [];
      expect(menu.names()).toHaveLength(14 + kept.length);
      expect<string[]>(
        menu.names().filter((row) => row === "기억" || row === "비밀 값"),
      ).toEqual(kept);
      // The phone's, on the overview, holds the same pages but that one.
      const phone = screen.getAllByRole("navigation", MENU)[1];
      expect(within(phone as HTMLElement).getAllByRole("link")).toHaveLength(
        menu.names().length - 1,
      );
    });

  for (const tab of ["memory", "secrets", "network"])
    test(`a member who comes by the address of ${tab} reads who may see it, and nothing is asked for`, async () => {
      const { api } = renderAt(at(tab), routes(READERS.member));
      await menu.ready();
      expect(
        within(menu.page()).getByText(
          "에이전트 관리자와 오너만 볼 수 있습니다.",
        ),
      ).toBeDefined();
      expect(
        api.calls.filter((call) =>
          /\/(memory|api-connections|egress-)/.test(call.path),
        ),
      ).toEqual([]);
    });

  test("one routine's screen is under the routines, one repository's under GitHub, and another screen has no agent's menu", async () => {
    renderAt(`${PAGE}/routines/${crypto.randomUUID()}`, routes(READERS.owner));
    await screen.findByRole("navigation", MENU);
    expect(menu.open()).toBe("루틴");
    cleanup();
    renderAt(`${PAGE}/repositories/api`, routes(READERS.owner));
    await screen.findByRole("navigation", MENU);
    expect(menu.open()).toBe("GitHub");
    cleanup();
    renderAt("/agents", routes(READERS.owner));
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("navigation", MENU)).toBeNull();
  });

  test("a page opened from the phone's menu takes the keyboard to its name", async () => {
    renderAt(PAGE, routes(READERS.owner));
    await menu.ready();
    const phone = screen.getAllByRole("navigation", MENU)[1];
    await (await setupUser()).click(
      within(phone as HTMLElement).getByRole("link", { name: /^예산/ }),
    );
    expect(menu.open()).toBe("예산");
    expect(document.activeElement?.matches("h1 [data-page-name]")).toBe(true);
  });
});

describe("over every page of an agent", () => {
  for (const [name, reader] of Object.entries(READERS)) {
    test(`${name} reads that it is stopped, that its budget is 0 and that no one manages it`, async () => {
      for (const tab of AGENT_TABS) {
        renderAt(
          at(tab),
          routes(reader, {
            emergencyStop: { stopped_at: AT, stopped_by: null, reason: "" },
            awaitingBudget: () => ({ owners: ["정서윤"], more_owners: 0 }),
            ownerlessSince: AT,
          }),
        );
        await menu.ready();
        const said = document.querySelector("main")?.textContent ?? "";
        expect({
          tab,
          stopped: said.includes("긴급 정지됨"),
          unpaid: document.querySelector("[data-status=budget-zero]") !== null,
          unmanaged: said.includes("이 에이전트를 관리할 사람이 없습니다"),
        }).toEqual({ tab, stopped: true, unpaid: true, unmanaged: true });
        cleanup();
      }
    }, 20_000);

    test(`${name} ${reader.manages ? "has the emergency stop on the overview alone" : "has the emergency stop nowhere"}`, async () => {
      for (const tab of AGENT_TABS) {
        renderAt(at(tab), routes(reader));
        await menu.ready();
        expect([
          tab,
          screen.queryAllByRole("button", { name: "긴급 정지" }).length,
        ]).toEqual([tab, tab === "overview" && reader.manages ? 1 : 0]);
        cleanup();
      }
    }, 20_000);
  }
});
