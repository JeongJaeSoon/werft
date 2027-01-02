import { describe, expect, test } from "bun:test";
import type {
  Assistant,
  UsageBreakdownResponse,
  UsagePeopleResponse,
} from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { assistantKo } from "../i18n/assistant.ts";
import {
  agentListItem,
  CONNECTIONS,
  TEAM,
} from "../test-support/fake-agents.ts";
import {
  apiError,
  coAdminMe,
  json,
  me,
  memberMe,
} from "../test-support/fake-api.ts";
import {
  ASSISTANT_ID,
  assistantWorld,
  fakeAssistant,
} from "../test-support/fake-assistant.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";
import { dayStart, spendByPerson } from "./assistant-settings.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const AT = "/agents/assistant";
const SET = { connection_id: "anthropic-main", model: "claude-sonnet-5" };
const ON = fakeAssistant({ settings: { ...SET, failure: null } });

const figures = {
  session_count: 1,
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  token_count: 0,
};
const breakdown = (
  rows: readonly [string | null, string | null, string | null][],
): UsageBreakdownResponse => ({
  rows: rows.map(([key, label, cost_usd]) => ({
    key,
    label,
    ...figures,
    cost_usd,
  })),
  totals: { ...figures, cost_usd: "0" },
});
const talks = (
  people: readonly [string | null, string | null, string, boolean][],
): UsagePeopleResponse => ({
  period: {
    since: "2026-12-01T00:00:00.000Z",
    until: "2026-12-29T00:00:00.000Z",
  },
  refreshed_at: "2026-12-29T00:00:00.000Z",
  agent_id: ASSISTANT_ID,
  people: people.map(([user_id, label, cost_usd, cost_complete]) => ({
    user_id,
    label,
    call_count: 1,
    cost_usd,
    cost_complete,
  })),
  totals: { call_count: 1, cost_usd: "0", cost_complete: true },
});

const JI = "4c1d8a0e-6d55-4a8e-9d43-7a3c3f0f2a11";
const MIN = "4c1d8a0e-6d55-4a8e-9d43-7a3c3f0f2a12";

function admin(assistant: Assistant | null, over: Routes = {}): Routes {
  return {
    ...assistantWorld(assistant),
    "GET /v1/auth/me": () => json(200, coAdminMe()),
    "GET /v1/teams": () => json(200, { items: [TEAM], next_cursor: null }),
    "GET /v1/connections": () => json(200, { items: CONNECTIONS }),
    [`GET /v1/agents/${ASSISTANT_ID}/usage`]: () =>
      json(200, { scope: "workspace", teams: [], revision: 1 }),
    [`GET /v1/agents/${ASSISTANT_ID}/budget-limit`]: () =>
      json(200, {
        agent_id: ASSISTANT_ID,
        limit: { cost_usd: 100 },
        revision: "1",
        usage: {
          period_start: "2026-12-01",
          time_zone: "Asia/Seoul",
          agent_stop_percent: 100,
          estimated_call_count: 0,
          cost_usd: {
            spent: 3,
            billed: 3,
            converted: 0,
            converted_in_workspace: false,
            reserved: 0,
            agent_stopped: false,
            stopped: false,
          },
          tokens: { spent: 0, reserved: 0 },
        },
        unpriced_model: null,
      }),
    "GET /v1/usage/breakdown": () =>
      json(200, breakdown([[JI, "지우", "1.5"]])),
    "GET /v1/usage/people": () =>
      json(
        200,
        talks([
          [JI, "지우", "0.5", true],
          [MIN, "민준", "1.0", false],
        ]),
      ),
    ...over,
  };
}

async function pickModel(form: HTMLElement, pick: typeof SET) {
  const user = await setupUser();
  const [connection, model] = (await within(form).findAllByRole(
    "combobox",
  )) as [HTMLElement, HTMLElement];
  await user.selectOptions(connection, pick.connection_id);
  await user.selectOptions(model, pick.model);
}

describe("비서 설정", () => {
  test("멤버에게는 열리지 않는다", async () => {
    const { api } = renderAt(AT, assistantWorld(ON));
    await waitFor(() =>
      expect(screen.queryByText("이 화면을 볼 권한이 없습니다")).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: "켜기" })).toBeNull();
    expect(api.calls.some(({ path }) => path.includes("budget"))).toBe(false);
  });

  test("켜기 전에는 예산과 모델이 있어야 하고, 고른 그대로 한 번 보낸다", async () => {
    let now: Assistant | null = null;
    const { api } = renderAt(
      AT,
      admin(null, {
        "GET /v1/assistant": () => json(200, { assistant: now }),
        "POST /v1/assistant": () => {
          now = ON;
          return json(201, {
            assistant: ON,
            settings_save: {
              status: "applied",
              reason: null,
              settings_id: null,
              version_id: null,
            },
          });
        },
      }),
    );
    const user = await setupUser();
    const turnOn = await screen.findByRole("button", { name: "켜기" });
    expect(turnOn.hasAttribute("disabled")).toBe(true);
    const form = turnOn.closest("form") as HTMLElement;
    const budget = within(form).getByRole("textbox", {
      name: "월 예산 (USD)",
    });
    await pickModel(form, SET);
    // An amount that is not one is refused here, not sent.
    await user.type(budget, "많이");
    await user.click(turnOn);
    expect(budget.getAttribute("aria-invalid")).toBe("true");
    expect(api.calls.some(({ method }) => method === "POST")).toBe(false);
    await user.clear(budget);
    await user.type(budget, "50");
    await user.click(turnOn);
    await screen.findByRole("heading", { name: "이번 달 사용" });
    expect(
      api.calls
        .filter(({ method }) => method === "POST")
        .map(({ path, body }) => [path, body]),
    ).toEqual([
      [
        "/v1/assistant",
        {
          ...SET,
          monthly_budget_usd: 50,
          usage: { scope: "workspace", teams: [] },
        },
      ],
    ]);
  });

  test("켠 뒤에는 예산, 쓰는 사람, 모델, Slack 앱, 이번 달 사용의 차례이고 이름과 얼굴은 바꾸지 못한다", async () => {
    renderAt(AT, admin(ON));
    await screen.findByRole("heading", { name: "이번 달 사용" });
    const order = ["월 예산", "쓰는 사람", "모델", "Slack 앱", "이번 달 사용"];
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("heading", { level: 2 })
          .map(({ textContent }) => textContent ?? "")
          .filter((text) => order.some((name) => text.startsWith(name)))
          .map((text) => order.find((name) => text.startsWith(name)) ?? text),
      ).toEqual(order),
    );
    expect(screen.queryByRole("textbox", { name: /이름/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /끄기/ })).toBeNull();
  });

  test("이번 달 사용은 이름과 비용만 있고, 이 비서의 이번 달만 읽는다", async () => {
    const { api } = renderAt(AT, admin(ON));
    const table = await screen.findByRole("table", { name: "이번 달 사용" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map(({ textContent }) => textContent),
    ).toEqual(["이름", "비용"]);
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map(({ textContent }) => textContent);
    expect(rows[0]).toContain("지우");
    expect(rows[0]).toContain("2.00");
    expect(rows[1]).toContain("민준≥");
    screen.getByText(assistantKo["assistant.settings.spentPending"]);
    const asked = api.calls.filter(({ path }) => path.startsWith("/v1/usage/"));
    expect(asked).toHaveLength(2);
    for (const { search } of asked) {
      const query = new URLSearchParams(search);
      expect(query.get("agent_id")).toBe(ASSISTANT_ID);
      expect(query.get("since")).toBe("2026-12-01T00:00:00+09:00");
    }
  });

  const STOPPED = {
    stopped_at: "2026-12-29T00:00:00.000Z",
    stopped_by: null,
    reason: "점검",
  };
  test.each([
    ["켜져 있으면", "긴급 정지", "풀기", null],
    ["멈췄으면", "풀기", "긴급 정지", STOPPED],
  ])("%s %s 버튼만 있다", async (_, shown, absent, emergency_stop) => {
    renderAt(AT, admin({ ...ON, emergency_stop }));
    await screen.findByRole("button", { name: shown });
    expect(screen.queryByRole("button", { name: absent })).toBeNull();
  });

  test("삭제하기 전에 모든 사람의 대화와 루틴이 끝난다고 하고, 남의 기억은 묻지 않는다", async () => {
    const { api } = renderAt(AT, admin(ON));
    const user = await setupUser();
    const zone = await screen.findByRole("region", { name: "위험 구역" });
    await user.click(
      within(zone).getByRole("button", { name: "에이전트 삭제" }),
    );
    const ask = await screen.findByRole("dialog");
    within(ask).getByText(assistantKo["assistant.settings.deleteWhat"]);
    expect(
      api.calls.filter(({ path }) => path.includes("/memory/")),
    ).toHaveLength(0);
  });

  test("선택한 팀으로 좁힐 때의 확인 창은 오너만 계속 쓸 수 있다고 한다", async () => {
    renderAt(AT, admin(ON));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "선택한 팀만" }),
    );
    const team = await screen.findByRole("checkbox", { name: TEAM.name });
    await user.click(team);
    const row = team.closest("fieldset")?.parentElement as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "저장" }));
    const dialog = await screen.findByRole("dialog", {
      name: "에이전트 멤버를 바꿀까요?",
    });
    expect(dialog.textContent).toContain(
      assistantKo["assistant.settings.whoNote"],
    );
    expect(dialog.textContent).not.toContain("담당 팀");
  });

  test("Slack을 읽지 못하면 만드는 버튼 대신 읽지 못했다고 한다", async () => {
    renderAt(
      AT,
      admin(ON, {
        [`GET /v1/agents/${ASSISTANT_ID}/slack/app`]: () =>
          json(200, {
            slack_app: null,
            event_url: null,
            events: { state: "pending", checked_at: null, url: null },
            manifest_sync: null,
            reauthorization: null,
            missing_features: [],
            warnings: [],
            config_token: "unset",
          }),
        [`GET /v1/agents/${ASSISTANT_ID}/identities`]: () =>
          apiError(500, "INTERNAL", "down"),
      }),
    );
    await screen.findByText(assistantKo["assistant.settings.slackNone"]);
    expect((await screen.findAllByRole("alert")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /만들고 설치/ })).toBeNull();
  });

  test("다른 오너가 먼저 켰으면 그것을 보여 준다", async () => {
    let now: Assistant | null = null;
    renderAt(
      AT,
      admin(null, {
        "GET /v1/assistant": () => json(200, { assistant: now }),
        "GET /v1/connections": () => json(200, { items: CONNECTIONS.slice(1) }),
        "POST /v1/assistant": () => {
          now = ON;
          return apiError(409, "ALREADY_EXISTS", "on");
        },
      }),
    );
    const user = await setupUser();
    const turnOn = await screen.findByRole("button", { name: "켜기" });
    const form = turnOn.closest("form") as HTMLElement;
    await pickModel(form, {
      connection_id: "anthropic-fast",
      model: "claude-haiku-5",
    });
    await user.type(
      within(form).getByRole("textbox", { name: "월 예산 (USD)" }),
      "5",
    );
    await user.click(turnOn);
    await screen.findByRole("heading", { name: "이번 달 사용" });
  });

  test("에이전트의 상세 주소로 열면 비서 설정으로 간다", async () => {
    const { history } = renderAt(
      `/agents/${ASSISTANT_ID}#set-budget`,
      admin(ON),
    );
    await waitFor(() => expect(history.location.pathname).toBe(AT));
    expect(history.location.hash).toBe("#set-budget");
  });

  for (const [who, self, to] of [
    ["오너의 메뉴는 설정으로 간다", me(), AT],
    ["멤버의 메뉴에는 줄이 없다", memberMe(), undefined],
  ] as const)
    test(`비서를 켜지 않았으면 ${who}`, async () => {
      renderAt(
        "/agents",
        admin(null, { "GET /v1/auth/me": () => json(200, self) }),
      );
      const menu = within(
        await screen.findByRole("navigation", { name: "주요 메뉴" }),
      );
      if (to)
        expect(
          (await menu.findByRole("link", { name: "내 비서" })).getAttribute(
            "href",
          ),
        ).toBe(to);
      else {
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(menu.queryAllByRole("link", { name: "내 비서" }).length).toBe(0);
      }
    });

  for (const [who, world] of [
    ["오너", admin],
    ["멤버", assistantWorld],
  ] as const)
    test(`비서는 ${who}의 에이전트 목록에 없다`, async () => {
      renderAt("/agents", {
        ...world(ON),
        "GET /v1/agents": () =>
          json(200, {
            items: [agentListItem({ name: "문서 정리" })],
            next_cursor: null,
          }),
      });
      // Its row in the menu says the assistant is read by now.
      await screen.findByRole("link", { name: "내 비서" });
      const table = within(await screen.findByRole("table"));
      await table.findByRole("link", { name: "문서 정리" });
      expect(table.queryAllByText(/비서/).length).toBe(0);
    });
});

describe("이번 달 사용의 셈", () => {
  test("세션과 대화의 비용을 사람마다 더하고, 모르는 값이 있으면 덜 셌다고 한다", () => {
    expect(
      spendByPerson(
        breakdown([
          [JI, "지우", "1.5"],
          [null, null, null],
        ]),
        talks([
          [JI, "지우", "0.5", true],
          [MIN, "민준", "3", false],
        ]),
      ),
    ).toEqual([
      { userId: MIN, name: "민준", usd: 3, complete: false },
      { userId: JI, name: "지우", usd: 2, complete: true },
      { userId: null, name: null, usd: 0, complete: false },
    ]);
  });

  test("달의 첫날은 그 시간대의 자정이다", () => {
    expect(dayStart("2026-12-01", "Asia/Seoul")).toBe(
      "2026-12-01T00:00:00+09:00",
    );
    expect(dayStart("2026-12-01", "UTC")).toBe("2026-12-01T00:00:00+00:00");
    expect(dayStart("2026-07-01", "America/New_York")).toBe(
      "2026-07-01T00:00:00-04:00",
    );
  });
});
