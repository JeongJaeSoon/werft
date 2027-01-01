import { describe, expect, test } from "bun:test";
import type { AgentDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  agentOverviewEn,
  agentOverviewJa,
  agentOverviewKo,
} from "../../i18n/agent-overview.ts";
import {
  agentSettingsEn,
  agentSettingsJa,
  agentSettingsKo,
} from "../../i18n/agent-settings.ts";
import {
  agentSettingsHistoryEn,
  agentSettingsHistoryJa,
  agentSettingsHistoryKo,
} from "../../i18n/agent-settings-history.ts";
import { translate } from "../../i18n/i18n.tsx";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import { apiError, json, me, memberMe } from "../../test-support/fake-api.ts";
import { appHarness, type Routes } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const TO_HISTORY = translate("ko", "agent.tabs.toHistory");

const agentsKo = {
  ...agentOverviewKo,
  ...agentSettingsHistoryKo,
  ...agentSettingsKo,
};
const agentsEn = {
  ...agentOverviewEn,
  ...agentSettingsHistoryEn,
  ...agentSettingsEn,
};
const agentsJa = {
  ...agentOverviewJa,
  ...agentSettingsHistoryJa,
  ...agentSettingsJa,
};

const DETAIL = `/agents/${AGENT_ID}`;
const PATH = `/v1/agents/${AGENT_ID}`;
const OLDER = `sha256:${"2".repeat(64)}`;
const signedIn = { "GET /v1/auth/me": () => json(200, me()) };

async function published() {
  const server = agentServer({ settingsRepository: "sample-app" });
  const routes = server.routes as Routes;
  await routes[`PATCH ${PATH}`]?.(
    new Request(`http://test${PATH}`, {
      method: "PATCH",
      body: JSON.stringify({ connection_id: "anthropic-main" }),
    }),
  );
  return server;
}

/** The line as it reads, without the copy button after it. */
function spoken(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const node of copy.querySelectorAll(
    '[data-slot="copy-button"], [hidden], output',
  ))
    node.remove();
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** The innermost element that says this, alone or before the tab link. */
const saying = (text: string) => {
  const says = (element: Element) =>
    [text, `${text} ${TO_HISTORY}`].includes(spoken(element));
  return (_: string, element: Element | null) =>
    element !== null && says(element) && ![...element.children].some(says);
};

const reasonFor = (settings: string) =>
  agentsKo["newSession.settingsUnreadable"].replace("{settings}", settings);

describe("이 판이 읽을 수 없는 릴리스", () => {
  test("릴리스 탭은 읽지 못한 행을 한 줄로 보이고 나머지 릴리스는 그대로 보인다", async () => {
    const server = await published();
    const detail = server.detail();
    renderAt(`${DETAIL}?tab=release`, {
      ...signedIn,
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...detail,
          unreadable_settings: [
            { id: OLDER, reason_code: "policy_pins_unreadable" },
          ],
        }),
    });
    const line = await screen.findByText(
      saying(
        agentsKo["agent.settingsHistory.unreadable"].replace(
          "{settings}",
          OLDER,
        ),
      ),
    );
    expect(line.getAttribute("data-unreadable-settings")).toBe(OLDER);
    await screen.findByRole("table", { name: "변경 이력" });
    // Nothing of the row but its id and why: no stored value reaches the page.
    expect(document.body.textContent).not.toContain("future");
  });

  test("활성 릴리스를 읽지 못하면 그 줄이 고치는 법을 말한다", async () => {
    const server = await published();
    const detail = server.detail();
    const activeId = detail.agent.active_settings_id;
    if (activeId === null) throw new Error("no active settings");
    renderAt(`${DETAIL}?tab=release`, {
      ...signedIn,
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...detail,
          settings_history: detail.settings_history.filter(
            (settings) => settings.id !== activeId,
          ),
          active_settings: null,
          unreadable_settings: [
            { id: activeId, reason_code: "policy_pins_unreadable" },
          ],
        }),
    });
    await screen.findByText(
      saying(
        agentsKo["agent.settingsHistory.unreadableActive"].replace(
          "{settings}",
          activeId,
        ),
      ),
    );
  });

  // The two shapes of a detail whose active settings cannot be read.
  const unreadableActive = (detail: AgentDetail, carried: boolean) => {
    const id = detail.agent.active_settings_id;
    if (id === null) throw new Error("no active settings");
    return {
      id,
      detail: {
        ...detail,
        active_settings: carried ? detail.active_settings : null,
        // Each shape alone: the list names the id only when the settings are
        // carried too.
        unreadable_settings: carried
          ? [{ id, reason_code: "policy_pins_unreadable" as const }]
          : [],
      },
    };
  };

  for (const [shape, carried] of [
    ["상세에 릴리스가 없으면", false],
    ["읽지 못한 목록에 그 id가 있으면", true],
  ] as const) {
    test(`활성 릴리스를 읽지 못하고 ${shape} 개요의 켜기까지 3단계는 완료가 아니라 할 일이고, 그 링크로 변경 이력에 간다`, async () => {
      const server = await published();
      const { id, detail } = unreadableActive(server.detail(), carried);
      const { history } = renderAt(DETAIL, {
        ...signedIn,
        ...server.routes,
        [`GET ${PATH}`]: () => json(200, detail),
      });
      const section = (
        await screen.findByRole("heading", { name: "켜기 전 단계" })
      ).closest("section") as HTMLElement;
      const stepOf = (title: string) =>
        within(section).getByText(title).closest("li") as HTMLElement;
      // The button would belong to the first open step, so the step before
      // the activation must have settled as done first.
      await waitFor(() => {
        expect(stepOf(agentsKo["agent.ready.settings"]).textContent).toContain(
          agentsKo["agent.ready.stepDone"],
        );
      });
      const step = stepOf(agentsKo["agent.ready.activate"]);
      // The step is open, blocked by the reason, and not marked done.
      expect(step.textContent).toContain(agentsKo["agent.ready.stepTodo"]);
      expect(step.textContent).not.toContain(agentsKo["agent.ready.stepDone"]);
      expect(spoken(step)).toContain(reasonFor(id));
      expect(
        within(section).getAllByText(agentsKo["agent.ready.todo"]),
      ).toHaveLength(1);
      // The reason carries its own link: no second way out beside it.
      const links = screen.getAllByRole("link", { name: TO_HISTORY });
      expect(links).toHaveLength(1);
      // By tag, not role: the button is in the DOM even where a role query misses it.
      expect(
        [...section.querySelectorAll("button")].filter(
          (found) => found.textContent === TO_HISTORY,
        ),
      ).toHaveLength(0);
      const link = links[0] as HTMLElement;
      expect(link.getAttribute("href")).toBe(`${DETAIL}?tab=history`);
      await (await setupUser()).click(link);
      await waitFor(() =>
        expect(history.location.search).toContain("tab=history"),
      );
      // The link went with its page: the keyboard is at the opened one's name.
      expect(document.activeElement?.matches("h1 [data-page-name]")).toBe(true);
      expect(document.activeElement?.textContent).toBe("변경 이력");
    });
  }

  test("읽지 못한 행이 활성 릴리스가 아니면 개요는 아무 말도 하지 않는다", async () => {
    const server = await published();
    renderAt(DETAIL, {
      ...signedIn,
      ...server.routes,
      [`GET ${PATH}`]: () =>
        json(200, {
          ...server.detail(),
          unreadable_settings: [
            { id: OLDER, reason_code: "policy_pins_unreadable" },
          ],
        }),
    });
    await screen.findByRole("list", { name: "에이전트 현황" });
    expect(document.body.textContent).not.toContain(reasonFor(OLDER));
  });

  test.each([
    ["받으면", true],
    ["거절하면", false],
  ] as const)(
    "릴리스 id는 앞 12자리만 보이고 전체는 읽히며, 클립보드가 복사를 %s 원문을 잃지 않는다",
    async (_, accepts) => {
      const server = await published();
      const detail = server.detail();
      renderAt(`${DETAIL}?tab=release`, {
        ...signedIn,
        ...server.routes,
        [`GET ${PATH}`]: () =>
          json(200, {
            ...detail,
            unreadable_settings: [
              { id: OLDER, reason_code: "policy_pins_unreadable" },
            ],
          }),
      });
      const user = await setupUser();
      const written: string[] = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (!accepts) throw new Error("denied");
            written.push(text);
          },
        },
      });
      try {
        const copy = await screen.findByRole("button", {
          name: agentsKo["agent.settingsId.copy"],
        });
        const line = copy.closest("[data-unreadable-settings]") as Element;
        // One whole text node, clipped on screen to the prefix and 12 digits.
        const shown = line.querySelector("[data-settings-id]") as HTMLElement;
        expect(shown.textContent).toBe(OLDER);
        expect(shown.className).toContain("max-w-[19ch]");
        expect(shown.getAttribute("title")).toBeNull();
        expect(shown.closest("[aria-hidden]") === null).toBe(true);
        // The failure's live region is there before it, empty and not hidden.
        const regions = [...line.querySelectorAll("output.sr-only")];
        expect(regions.map((region) => region.textContent)).toContain("");
        await user.click(copy);
        if (accepts) {
          await waitFor(() => expect(written).toEqual([OLDER]));
        } else {
          // Nothing clips the id any more: it has the focus, ready to copy.
          const focused = () => document.activeElement === shown;
          await waitFor(() => expect(focused()).toBe(true));
          expect(shown.className).not.toContain("max-w-[19ch]");
          expect(window.getSelection()?.toString()).toBe(OLDER);
          expect(line.querySelector("output.block")?.textContent).toBe(
            agentsKo["agent.card.copyFailed"],
          );
          // Back to the button and refused again: selected again.
          window.getSelection()?.removeAllRanges();
          copy.focus();
          await user.keyboard("{Enter}");
          await waitFor(() => expect(focused()).toBe(true));
          expect(window.getSelection()?.toString()).toBe(OLDER);
        }
      } finally {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    },
  );

  test("복사 버튼의 이름은 세 언어에서 설정 ID를 복사한다고 고정한다", () => {
    expect(agentsKo["agent.settingsId.copy"]).toBe("설정 ID 복사");
    expect(agentsEn["agent.settingsId.copy"]).toBe("Copy settings ID");
    expect(agentsJa["agent.settingsId.copy"]).toBe("設定 ID をコピー");
  });

  test("안내는 세 언어 모두 고치는 법을 담는다", () => {
    for (const table of [agentsKo, agentsEn, agentsJa]) {
      for (const key of [
        "agent.settingsHistory.unreadable",
        "agent.settingsHistory.unreadableActive",
        "newSession.settingsUnreadable",
      ] as const) {
        expect(table[key]).toContain("{settings}");
      }
    }
  });
});

test("담당 팀 밖 멤버에게 에이전트의 상세는 없는 것으로 보인다", async () => {
  const server = await published();
  renderAt(DETAIL, {
    "GET /v1/auth/me": () => json(200, memberMe()),
    ...server.routes,
    "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
    [`GET ${PATH}`]: () => apiError(404, "NOT_FOUND", "Agent not found"),
  });
  await screen.findByRole("heading", { name: "에이전트를 찾을 수 없습니다" });
});
