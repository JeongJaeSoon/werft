import { expect, test } from "bun:test";
import {
  SLACK_ASSISTANT_SETTING,
  scopesForRole,
  slackAppPermissions,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  type SurfaceAppAgent,
} from "@werft-ai/platform";
import {
  createSlackAppService,
  SLACK_MANIFEST_CHECK_STALE_MS,
} from "./slack-app-service.ts";
import { createSlackConfigTokens } from "./slack-config-token.ts";
import {
  createFakeSlackConfigApi,
  createMemoryConfigTokenStore,
  createMemorySecretStore,
  createMemorySlackAppStore,
} from "./testing/slack-fakes.ts";

const WORKSPACE = crypto.randomUUID();
const ASSISTANT = crypto.randomUUID();
const OTHER = crypto.randomUUID();

const owner = callerFor(
  {
    kind: "user",
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE,
    role: "owner",
    scopes: [...scopesForRole("owner")],
  },
  { kind: "web" },
  crypto.randomUUID(),
);

async function setup(icon: (appId: string) => Promise<void>) {
  let clock = new Date("2026-12-29T00:00:00.000Z");
  const secrets = createMemorySecretStore();
  const slack = createFakeSlackConfigApi({ now: () => clock });
  const naming: NonNullable<SurfaceAppAgent["assistant"]> = {
    workspaceName: "Acme",
    workspaceSlug: "acme",
    language: "ko",
    shared: false,
  };
  const agent = { workspaceId: WORKSPACE, role: "Helps", active: true };
  const apps = createMemorySlackAppStore({
    secrets,
    now: () => clock,
    agents: new Map([
      [
        ASSISTANT,
        {
          ...agent,
          id: ASSISTANT,
          name: "Werft 비서",
          slug: "assistant-1",
          assistant: naming,
        },
      ],
      [OTHER, { ...agent, id: OTHER, name: "Notes", slug: "notes" }],
    ]),
  });
  const tokens = createSlackConfigTokens({
    store: createMemoryConfigTokenStore(secrets).store,
    api: slack.api,
    now: () => clock,
  });
  const service = createSlackAppService({
    authorization: createAuthorizationPolicy({
      agents: {
        agentOf: async (_workspace, resource) =>
          resource.kind === "agent" ? resource.id : null,
        relationTo: async () => null,
      },
    }),
    apps: apps.store,
    tokens,
    api: slack.api,
    consoleOrigin: "https://console.example.test",
    eventsPublicUrl: async () => "https://events.example.test/",
    assistantIcon: (_token, appId) => icon(appId),
    now: () => clock,
  });
  await tokens.register(WORKSPACE, slack.issueRefresh(), {
    principal: owner,
    receiptId: crypto.randomUUID(),
  });
  const make = async (agentId: string) => {
    await service.createAgentApp(owner, agentId, { replace_uncertain: false });
    const { slack_app } = await service.recheckAgentAppEvents(owner, agentId);
    const appId = slack_app?.app_id;
    if (!appId) throw new Error("no app");
    return appId;
  };
  return {
    service,
    naming,
    make,
    manifest: (appId: string) =>
      slack.state.apps.get(appId)?.manifest as {
        display_information: { name: string };
        features: {
          app_home: { agent_tasks_enabled?: boolean };
          bot_user: { display_name: string };
        };
        oauth_config: { scopes: { bot: string[] } };
        settings: { event_subscriptions: { bot_events: string[] } };
      },
    later() {
      clock = new Date(clock.getTime() + SLACK_MANIFEST_CHECK_STALE_MS + 1);
    },
  };
}

test("[보안] the assistant's app is made with its own permissions, name and face, an agent's as before", async () => {
  const iconed: string[] = [];
  const { make, manifest } = await setup(async (appId) => {
    iconed.push(appId);
  });
  const [own, other] = [await make(ASSISTANT), await make(OTHER)];
  const { botScopes, botEvents } = slackAppPermissions({
    featureSettings: [SLACK_ASSISTANT_SETTING],
  });
  expect(manifest(own)).toMatchObject({
    display_information: { name: "Werft 비서" },
    features: {
      bot_user: { display_name: "Werft 비서" },
      agent_view: { agent_description: expect.stringContaining("부탁한 일") },
    },
    oauth_config: { scopes: { bot: botScopes } },
    settings: { event_subscriptions: { bot_events: botEvents } },
  });
  expect(manifest(other)).toMatchObject({
    display_information: { name: "Notes" },
    features: { bot_user: { display_name: "notes" } },
  });
  expect(manifest(other).oauth_config.scopes.bot).toContain("channels:read");
  expect(iconed).toEqual([own]);
});

test("its name follows the primary owner's language, and nothing else of it changes", async () => {
  const { service, naming, make, manifest, later } = await setup(
    async () => {},
  );
  const [own, other] = [await make(ASSISTANT), await make(OTHER)];
  const before = structuredClone(manifest(own));
  later();
  expect(await service.syncAgentAppManifests("assistant")).toEqual({
    checked: 1,
    sent: 0,
    failed: 0,
  });
  naming.language = "ja";
  later();
  const untouched = structuredClone(manifest(other));
  expect((await service.syncAgentAppManifests("assistant")).sent).toBe(1);
  expect(manifest(own)).toMatchObject({
    display_information: { name: "Werft アシスタント" },
    features: { bot_user: { display_name: "Werft アシスタント" } },
    oauth_config: before.oauth_config,
    settings: before.settings,
  });
  expect(manifest(other)).toEqual(untouched);
});

test("the assistant's app shows no Tasks tab, an agent's as it was", async () => {
  const { service, make, manifest, later } = await setup(async () => {});
  const [own, other] = [await make(ASSISTANT), await make(OTHER)];
  expect(manifest(own).features.app_home.agent_tasks_enabled).toBe(false);
  expect(manifest(other).features.app_home).not.toHaveProperty(
    "agent_tasks_enabled",
  );
  // Turned on in Slack's own settings.
  for (const appId of [own, other]) {
    manifest(appId).features.app_home.agent_tasks_enabled = true;
  }
  for (const [agent, sent] of [
    ["assistant", 1],
    [undefined, 0],
  ] as const) {
    later();
    expect((await service.syncAgentAppManifests(agent)).sent).toBe(sent);
  }
  expect(manifest(own).features.app_home.agent_tasks_enabled).toBe(false);
  expect(manifest(other).features.app_home.agent_tasks_enabled).toBe(true);
});

test("an app Slack gives no picture is made all the same", async () => {
  const { make, manifest } = await setup(async () => {
    throw new Error("away");
  });
  expect(manifest(await make(ASSISTANT)).display_information.name).toBe(
    "Werft 비서",
  );
});
