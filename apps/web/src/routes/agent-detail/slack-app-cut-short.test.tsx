import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { agentAdminReads } from "../../test-support/agent-admins.ts";
import { AGENT_ID, agentServer } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberMe,
  USER_ID,
} from "../../test-support/fake-api.ts";
import { appHarness } from "../../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
// The tab loads on its first open: see slack.test.tsx.
await import("./slack.tsx");

const PATH = `/v1/agents/${AGENT_ID}`;
const AT = "2026-12-12T01:20:00.000Z";
type AppRead = components["schemas"]["GetSlackAppResponse"];

const NOT_STORED = {
  configured: false,
  last4: null,
  updated_at: null,
  updated_by: null,
};
const cutShort: NonNullable<AppRead["slack_app"]> = {
  id: "00000000-0000-4000-8000-0000000000a1",
  kind: "agent",
  agent_id: AGENT_ID,
  state: "creating",
  uncertain: true,
  app_id: null,
  client_id: null,
  redirect_url: `https://console.test/agents/${AGENT_ID}/slack/callback`,
  created_by_token_user: null,
  created_at: AT,
  updated_at: AT,
  secrets: {
    slack_signing_secret: NOT_STORED,
    slack_client_secret: NOT_STORED,
    slack_bot_token: NOT_STORED,
  },
};

const read = (app: AppRead["slack_app"]): AppRead => ({
  slack_app: app,
  event_url: null,
  events: { state: "pending", checked_at: null, url: null },
  manifest_sync: null,
  reauthorization: null,
  missing_features: [],
  warnings: [],
  config_token: "active",
});

/** The Slack tab while Slack holds `app()`, read by an admin unless told. */
function open(
  app: () => AppRead["slack_app"],
  routes: Parameters<typeof renderAt>[1] = {},
) {
  const server = agentServer();
  const detail = server.detail();
  return renderAt(`/agents/${AGENT_ID}?tab=slack`, {
    ...server.routes,
    [`GET ${PATH}`]: () =>
      json(200, {
        ...detail,
        agent: {
          ...detail.agent,
          active_settings_id: `sha256:${"a".repeat(64)}`,
        },
      }),
    "GET /v1/auth/me": () => json(200, me()),
    [`GET ${PATH}/slack/app`]: () => json(200, read(app())),
    [`GET ${PATH}/identities`]: () => json(200, { items: [] }),
    [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [] }),
    ...routes,
  });
}
const section = () => screen.findByRole("region", { name: "Slack 앱" });

describe("만들다가 끊긴 에이전트의 Slack 앱", () => {
  test("어드민은 Slack에서 확인할 앱 이름과 버튼 둘을 보고, 다시 만들면 설치로 이어진다", async () => {
    const user = await setupUser();
    const { api, left } = open(() => cutShort, {
      [`POST ${PATH}/slack/app`]: () =>
        json(200, {
          slack_app: { ...cutShort, state: "created", uncertain: undefined },
          created: true,
          warnings: [],
        }),
      [`POST ${PATH}/slack/install/start`]: () =>
        json(200, {
          authorize_url: "https://slack.test/authorize",
          expires_at: AT,
        }),
    });
    const app = await section();
    const recreate = await within(app).findByRole("button", {
      name: "다시 만들기",
    });
    const name = agentServer().detail().agent.name;
    expect(within(app).getByText("확인 필요")).toBeDefined();
    expect(app.textContent).toContain(
      `만들다가 끊겨서 앱이 생겼는지 알 수 없습니다. Slack에 "${name}" 앱이 있으면 삭제한 뒤 다시 만드세요.`,
    );
    const list = within(app).getByRole("link", { name: /Slack 앱 목록 열기/ });
    expect(list.getAttribute("href")).toBe("https://api.slack.com/apps");
    // Nothing is there yet to disconnect or delete.
    expect(screen.queryByText("Slack 앱 삭제")).toBeNull();
    const nav = screen.getByRole("navigation", { name: "Slack 구역" });
    expect(within(nav).queryByText("위험 구역")).toBeNull();

    await user.click(recreate);
    await waitFor(() => expect(left).toEqual(["https://slack.test/authorize"]));
    expect(
      api.calls.find((call) => call.path === `${PATH}/slack/app` && call.body)
        ?.body,
    ).toEqual({ replace_uncertain: true });
  });

  test("어드민이 아닌 에이전트 관리자에게는 누가 다시 만드는지만 알린다", async () => {
    open(() => cutShort, {
      "GET /v1/auth/me": () => json(200, memberMe()),
      ...agentAdminReads(PATH, () => ({
        users: [
          {
            user_id: USER_ID,
            email: "owner@example.com",
            display_name: "Owner",
            created_by: USER_ID,
            created_at: AT,
          },
        ],
        teams: [],
      })),
    });
    const app = await section();
    await within(app).findByText(
      "만들다가 끊겼습니다. 어드민이 콘솔에서 다시 만듭니다.",
    );
    expect(within(app).queryAllByRole("button")).toEqual([]);
    expect(within(app).queryAllByRole("link")).toEqual([]);
  });

  test("만들기의 답이 끊기면 그 자리에서 앱의 상태를 다시 읽는다", async () => {
    const user = await setupUser();
    let app: AppRead["slack_app"] = null;
    open(() => app, {
      [`POST ${PATH}/slack/app`]: () => {
        app = cutShort;
        return apiError(503, "BACKEND_UNAVAILABLE", "no answer", true, {
          reason_code: "slack_no_answer",
        });
      },
    });
    await user.click(
      await within(await section()).findByRole("button", {
        name: "Slack 앱 만들고 설치",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "다시 만들기" }),
    ).toBeDefined();
  });
});
