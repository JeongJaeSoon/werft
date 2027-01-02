import { describe, expect, test } from "bun:test";
import type { components } from "@werft-ai/client";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import { apiError, json, me, WORKSPACE_ID } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();
// The tab loads on its first open: see slack.test.tsx.
await import("./agent-detail/slack.tsx");

const PATH = `/v1/agents/${AGENT_ID}`;
const WORKSPACE = `/v1/workspaces/${WORKSPACE_ID}`;
const AT = "2026-12-12T01:20:00.000Z";
type AppRead = components["schemas"]["GetSlackAppResponse"];
type App = NonNullable<AppRead["slack_app"]>;

const KEPT = {
  configured: true,
  last4: null,
  updated_at: null,
  updated_by: null,
};
const CHANGE = { made_in_team_id: "T0OLD", token_team_id: "T0NEW" };
const refused = () =>
  apiError(409, "SLACK_INSTALL_REJECTED", "no", false, {
    reason_code: "token_team_changed",
    ...CHANGE,
  });
const appOf = (kind: "agent" | "link", moved = true): App => ({
  id: crypto.randomUUID(),
  kind,
  agent_id: kind === "agent" ? AGENT_ID : null,
  state: "created",
  app_id: kind === "agent" ? "A0AGENT" : "A0LINK",
  client_id: "1000.1",
  redirect_url: "https://console.test/callback",
  created_by_token_user: "U0OLD",
  created_at: AT,
  updated_at: AT,
  secrets: {
    slack_signing_secret: KEPT,
    slack_client_secret: KEPT,
    slack_bot_token: KEPT,
  },
  ...(moved ? { token_team_changed: CHANGE } : {}),
});
const identity = {
  id: crypto.randomUUID(),
  agent_id: AGENT_ID,
  provider: "slack_bot",
  app_id: "A0AGENT",
  team_id: "T0OLD",
  bot_user_id: "U0BOT",
  credential_ref: "slack_app:x/slack_bot_token",
  status: "active",
  revision: 1,
  created_by: null,
  created_at: AT,
  revoked_at: null,
};

type Routes = Parameters<typeof renderAt>[1];
const agentRoutes = (installed: boolean, moved = true): Routes => ({
  ...agentServer().routes,
  "GET /v1/auth/me": () => json(200, me()),
  [`GET ${PATH}/slack/app`]: () =>
    json(200, {
      slack_app: appOf("agent", moved),
      event_url: null,
      events: { state: "verified", checked_at: null, url: null },
      manifest_sync: null,
      reauthorization: null,
      missing_features: [],
      warnings: [
        {
          code: "config_token_issuer_changed",
          previous_user_id: "U0OLD",
          user_id: "U0NEW",
        },
      ],
      config_token: "active",
    }),
  [`GET ${PATH}/identities`]: () =>
    json(200, { items: installed ? [identity] : [] }),
  [`GET ${PATH}/slack-bindings`]: () => json(200, { items: [] }),
});
const agentPage = (installed: boolean, moved = true, extra: Routes = {}) =>
  renderAt(`/agents/${AGENT_ID}?tab=slack`, {
    ...agentRoutes(installed, moved),
    ...extra,
  });

const TITLE = "다른 Slack 워크스페이스에서 만든 앱입니다";
const ISSUER = "다른 Slack 사용자가 만든 앱입니다";
const LEFT_BEHIND = /Slack 워크스페이스 T0OLD에 있는 이 앱을 삭제하지 못할/;

describe("the agent's Slack page after the token moved to another Slack workspace", () => {
  test("an installed app is said to go on working first, then to take the token back, and deleting last", async () => {
    agentPage(true);
    const text = (await screen.findByText(/이 앱은 지금 그대로 일합니다/))
      .textContent;
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    const order = ["그대로 일합니다", "T0OLD의 토큰을 다시", "앱을 삭제"];
    const at = order.map((words) => text?.indexOf(words) ?? -1);
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // The other user's token is the same change, told once.
    expect(screen.queryAllByText(ISSUER)).toHaveLength(0);
  });

  test("an app not installed yet says why it cannot be, and the install's refusal says the same", async () => {
    const { left } = agentPage(false, true, {
      [`POST ${PATH}/slack/install/start`]: refused,
    });
    const user = await setupUser();
    await screen.findByText(/T0NEW의 것이라 설치할 수 없습니다/);
    await user.click(
      await screen.findByRole("button", { name: "Slack 앱 설치" }),
    );
    await screen.findByText(/T0NEW의 것이라 설치를 시작하지 않았습니다/);
    expect(left).toEqual([]);
  });

  test("without the change the other user's token is told of as before", async () => {
    agentPage(true, false);
    await screen.findByText(ISSUER);
    expect(screen.queryAllByText(TITLE)).toHaveLength(0);
  });

  test("before a delete it says the app may stay in the earlier workspace", async () => {
    agentPage(true);
    const user = await setupUser();
    const danger = await screen.findAllByRole("button", {
      name: /앱 삭제/,
    });
    await user.click(danger[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText(LEFT_BEHIND)).toHaveLength(1);
  });

  test("deleting the agent with its app says so too", async () => {
    renderAt(`/agents/${AGENT_ID}?tab=general`, agentRoutes(true));
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "에이전트 삭제" }),
    );
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(LEFT_BEHIND);
  });
});

describe("the workspace's Slack page after the token moved", () => {
  const token = {
    configured: true,
    last4: "4f2a",
    updated_at: AT,
    updated_by: null,
    urls: { redirect_url: null, events_url_template: null },
    state: "active",
    expires_at: null,
    issuer: { team_id: "T0NEW", user_id: "U0NEW" },
  };
  const agent = (name: string, deleted = false) => ({
    id: AGENT_ID,
    name,
    slug: "notes",
    installed: !deleted,
    deleted,
  });
  const open = (extra: Routes = {}) =>
    renderAt("/settings/workspace/integrations/slack#slack-app", {
      "GET /v1/auth/me": () => json(200, me()),
      [`GET ${WORKSPACE}/slack/config-token`]: () => json(200, token),
      [`GET ${WORKSPACE}/slack/system-app`]: () =>
        json(200, {
          state: "not_installed",
          install: null,
          recipients: null,
          last_notice: null,
          reaches_you: false,
          config_token: "active",
        }),
      [`GET ${WORKSPACE}/slack/apps`]: () =>
        json(200, {
          items: [
            { slack_app: appOf("link"), agent: null },
            { slack_app: appOf("agent"), agent: agent("Notes") },
            { slack_app: appOf("agent"), agent: agent("Gone", true) },
            {
              slack_app: appOf("agent", false),
              agent: agent("Fresh"),
            },
          ],
        }),
      ...extra,
    });

  test("names the agents whose apps were made elsewhere, once", async () => {
    open();
    const [told] = await screen.findAllByText(/에서 만든 앱: /);
    expect(told?.textContent).toStartWith(
      "Slack 워크스페이스 T0OLD에서 만든 앱: Notes, Gone.",
    );
    expect(screen.queryAllByText(/에서 만든 앱: /)).toHaveLength(1);
  });

  test("the app people sign in with says who may not be able to, and its install is refused in the same words", async () => {
    const { left } = open({
      [`POST ${WORKSPACE}/slack/system-app/install`]: refused,
    });
    const user = await setupUser();
    const words = /T0OLD에 계정이 없는 사람은 Slack으로 로그인하거나/;
    await screen.findByText(words);
    await user.click(screen.getByRole("button", { name: "Slack에 설치" }));
    await waitFor(() => expect(screen.getAllByText(words)).toHaveLength(2));
    expect(left).toEqual([]);
  });

  test("deleting a deleted agent's app says it may stay in Slack", async () => {
    open();
    const user = await setupUser();
    await user.click(
      await screen.findByRole("button", { name: "앱 삭제: Gone" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText(LEFT_BEHIND)).toHaveLength(1);
  });
});
