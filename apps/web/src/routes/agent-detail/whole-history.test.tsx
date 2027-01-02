import { describe, expect, test } from "bun:test";
import type { AgentDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  AGENT_ID,
  agentServer,
  CARD,
  seedSettings,
} from "../../test-support/fake-agents.ts";
import { apiError, json, me } from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const PATH = `/v1/agents/${AGENT_ID}`;

/** Settings `n` was the agent's until the next one. */
const used = (n: number, versionId?: string) => ({
  ...seedSettings(n, versionId === undefined ? {} : { versionId }),
  activated_at: `2026-10-11T01:0${n}:00.000Z`,
});

function served(
  over: (held: AgentDetail) => Partial<AgentDetail>,
  routes: Record<string, () => Response>,
) {
  const server = agentServer();
  const held = server.detail();
  const detail = { ...held, ...over(held) };
  return {
    "GET /v1/auth/me": () => json(200, me()),
    ...server.routes,
    [`GET ${PATH}`]: () => json(200, detail),
    ...routes,
  };
}

/** The active settings 1 are older than the page that holds 5. */
const active = (held: AgentDetail): Partial<AgentDetail> => ({
  agent: { ...held.agent, active_settings_id: "rel-1" },
  settings_history: [used(1), used(5)],
  active_settings: used(1),
  settings_history_next_cursor: "older-1",
});

const page = (items: readonly number[], next_cursor: string | null) => () =>
  json(200, {
    items: items.map((n) => used(n)),
    versions: [],
    unreadable_settings: [],
    people: [],
    next_cursor,
  });

const historyRows = async () =>
  within(await screen.findByRole("table", { name: "변경 이력" }))
    .getAllByRole("row")
    .slice(1)
    .map((row) => /10:0\d/.exec(row.textContent ?? "")?.[0]);

describe("에이전트의 오래된 이력", () => {
  test("변경 이력은 첫 쪽 밖의 설정도 한 번씩, 새것부터 보인다", async () => {
    const pages = [page([4, 3], "older-2"), page([2, 1], null)];
    const { api } = renderAt(
      `/agents/${AGENT_ID}?tab=history`,
      served(active, {
        [`GET ${PATH}/settings-history`]: () =>
          (pages.shift() ?? page([], null))(),
      }),
    );
    await waitFor(async () =>
      expect(await historyRows()).toEqual([
        "10:05",
        "10:04",
        "10:03",
        "10:02",
        "10:01",
      ]),
    );
    expect(
      api.calls.filter((call) => call.path.endsWith("/settings-history")),
    ).toHaveLength(2);
  });

  test("오래된 쪽을 읽지 못하면 읽은 줄을 두고 알리고, 다시 시도하면 채운다", async () => {
    let down = true;
    renderAt(
      `/agents/${AGENT_ID}?tab=history`,
      served(active, {
        [`GET ${PATH}/settings-history`]: () =>
          down ? apiError(503, "UNAVAILABLE", "down") : page([3, 2], null)(),
      }),
    );
    const alert = await screen.findByRole("alert");
    expect(await historyRows()).toEqual(["10:05", "10:01"]);
    down = false;
    const user = await setupUser();
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(async () =>
      expect(await historyRows()).toEqual(["10:05", "10:03", "10:02", "10:01"]),
    );
  });

  /** Settings 5 run; 2 is older than the page, and `activate` answers for it. */
  const rollingBack = async (
    activate: (move: (to: number) => void) => Response,
  ) => {
    let running = 5;
    const held = agentServer().detail();
    const older = {
      ...held.versions[0],
      id: crypto.randomUUID(),
      card: { ...CARD, agents_md: "짧게 답한다." },
    };
    const five = used(5, older.id);
    renderAt(`/agents/${AGENT_ID}?tab=history`, {
      ...served(() => ({}), {
        [`GET ${PATH}/settings-history`]: page([2], null),
        [`GET ${PATH}/versions`]: () =>
          json(200, { items: [older], next_cursor: null }),
      }),
      [`GET ${PATH}`]: () =>
        json(200, {
          ...held,
          agent: {
            ...held.agent,
            active_settings_id: `rel-${running}`,
            activation_revision: running === 5 ? 5 : 6,
          },
          // The newest page, with the one in use when it is older.
          settings_history: running === 5 ? [five] : [used(running), used(6)],
          active_settings: running === 5 ? five : used(running),
          settings_history_next_cursor: "older-1",
          versions_next_cursor: "older-1",
        }),
      [`POST ${PATH}/activate`]: () =>
        activate((to) => {
          running = to;
        }),
    });
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: /10:02.*되돌리기$/ }),
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "이 설정으로 되돌리기",
      }),
    );
    return user;
  };

  test("첫 쪽 밖의 설정으로 되돌린 결과도 그 설정의 이름으로 말한다", async () => {
    await rollingBack((move) => {
      move(2);
      return json(200, {
        active_settings_id: "rel-2",
        previous_settings_id: "rel-5",
        activation_revision: 6,
        receipt_id: crypto.randomUUID(),
      });
    });
    expect((await screen.findByText(/되돌렸습니다/)).textContent).toContain(
      "10:02",
    );
  });

  test("답을 받지 못했고 그사이 다른 설정이 됐으면, 고른 설정의 이름으로 말한다", async () => {
    await rollingBack((move) => {
      move(3);
      throw new TypeError("network down");
    });
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("10:02"),
    );
  });

  test("먼저 바뀐 것을 알릴 때, 첫 쪽에서 밀려난 전의 설정도 이름으로 말한다", async () => {
    const user = await rollingBack((move) => {
      move(3);
      return apiError(409, "REVISION_CONFLICT", "moved");
    });
    await user.click(
      await screen.findByRole("button", { name: "최신 상태 불러오기" }),
    );
    await waitFor(() => {
      const said = screen.getByRole("alert").textContent ?? "";
      expect(said).toContain("10:05");
      expect(said).toContain("10:03");
      expect(said).not.toContain("없음");
      // What the two differ in, its version older than the page too.
      expect(said).toContain("짧게 답한다.");
    });
  });

  test("지침의 마지막 변경이 첫 쪽보다 오래됐으면 더 읽어서 그날을 보인다", async () => {
    const version = (version_no: number, day: number, agents_md: string) => ({
      ...agentServer().detail().versions[0],
      id: crypto.randomUUID(),
      version_no,
      card: { ...CARD, agents_md },
      created_at: `2026-10-${day}T03:00:00.000Z`,
    });
    const newest = version(4, 20, "표로 답한다.");
    renderAt(
      `/agents/${AGENT_ID}?tab=instructions`,
      served(
        () =>
          ({
            versions: [newest],
            versions_next_cursor: "older-1",
          }) as Partial<AgentDetail>,
        {
          [`GET ${PATH}/versions`]: () =>
            json(200, {
              items: [
                version(3, 19, "표로 답한다."),
                version(2, 15, "표로 답한다."),
                version(1, 11, "짧게 답한다."),
              ],
              next_cursor: null,
            }),
        },
      ),
    );
    expect(await screen.findByText("마지막 변경 10월 15일")).toBeDefined();
  });

  test("변경 이력을 열지 않으면 오래된 쪽을 읽지 않는다", async () => {
    const { api } = renderAt(`/agents/${AGENT_ID}`, served(active, {}));
    await screen.findByRole("heading", { level: 1 });
    expect(
      api.calls.filter((call) => /settings-history|versions/.test(call.path)),
    ).toEqual([]);
  });
});
