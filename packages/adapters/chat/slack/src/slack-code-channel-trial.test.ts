import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BOT_SCOPES, scopesForRole } from "@werft-ai/contracts";
import { callerFor, createAuthorizationPolicy } from "@werft-ai/platform";
import {
  createSlackAppService,
  SLACK_MANIFEST_CHECK_STALE_MS,
} from "./slack-app-service.ts";
import {
  agentDigest,
  codeChannelTrial,
  tryCodeChannel,
} from "./slack-code-channel-trial.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import { createSlackConfigTokens } from "./slack-config-token.ts";
import { createSlackInstallService } from "./slack-install-service.ts";
import {
  createFakeSlackConfigApi,
  createMemoryAgentIdentityStore,
  createMemoryConfigTokenStore,
  createMemorySecretStore,
  createMemorySlackAppApprovalStarts,
  createMemorySlackAppStore,
  createMemorySlackInstallStore,
} from "./testing/slack-fakes.ts";

const TRIAL = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const WITH_CODE_CHANNELS = [...BOT_SCOPES, "code_channels:manage"];

const pickTrial = () => {
  codeChannelTrial.agent = agentDigest(TRIAL);
};
const noTrial = codeChannelTrial.agent;
beforeEach(pickTrial);
afterEach(() => {
  codeChannelTrial.agent = noTrial;
});

type Manifest = {
  features: { code_channels?: { enabled: boolean } };
  oauth_config: { scopes: { bot: string[] } };
  settings: { event_subscriptions?: { bot_events: string[] } };
};

/** Two agents of one workspace, and the console's steps on their Slack apps. */
async function workspace() {
  const workspaceId = crypto.randomUUID();
  const secrets = createMemorySecretStore();
  const slack = createFakeSlackConfigApi();
  const agent = (id: string) =>
    [
      id,
      { id, workspaceId, name: "A", slug: "a", role: "Works", active: true },
    ] as const;
  const apps = createMemorySlackAppStore({
    secrets,
    agents: new Map([agent(TRIAL), agent(OTHER)]),
  });
  const tokens = createSlackConfigTokens({
    store: createMemoryConfigTokenStore(secrets).store,
    api: slack.api,
  });
  const caller = callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      role: "admin",
      scopes: [...scopesForRole("admin")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  await tokens.register(workspaceId, slack.issueRefresh(), {
    principal: caller,
    receiptId: crypto.randomUUID(),
  });
  const authorization = createAuthorizationPolicy({});
  let ahead = 0;
  const service = createSlackAppService({
    authorization,
    apps: apps.store,
    tokens,
    api: slack.api,
    consoleOrigin: "https://console.example.test",
    eventsPublicUrl: async () => "https://events.example.test",
    now: () => new Date(Date.now() + ahead),
  });
  const installs = createMemorySlackInstallStore();
  const install = createSlackInstallService({
    authorization,
    apps: apps.store,
    states: installs.store,
    approvals: createMemorySlackAppApprovalStarts(apps, installs),
    secrets: secrets.store,
    tokens,
    identities: createMemoryAgentIdentityStore(installs.installations).store,
    api: slack.api,
    manifests: service,
  });
  const manifestOf = async (agentId: string) => {
    const app = await apps.store.findForAgent(workspaceId, agentId);
    return slack.state.apps.get(app?.appId ?? "")?.manifest as Manifest;
  };
  return {
    service,
    caller,
    manifestOf,
    /** The API's next start, once the app's last check is no longer recent. */
    restart: () => {
      ahead += SLACK_MANIFEST_CHECK_STALE_MS + 1_000;
      return service.syncAgentAppManifests();
    },
    updates: () =>
      slack.state.calls.filter(({ method }) => method.endsWith(".update"))
        .length,
    create: (agentId: string) =>
      service.createAgentApp(caller, agentId, { replace_uncertain: false }),
    /** One of the console's two buttons; the admin approves what Slack then shows. */
    async installOnce(
      agentId: string,
      from: "install" | "approvals" = "install",
    ) {
      const { authorize_url } =
        from === "install"
          ? await install.start(caller, agentId)
          : await install.startApproval(caller, agentId, { return_to: from });
      const asked = new URL(authorize_url).searchParams.get("scope");
      const held = (await manifestOf(agentId)).oauth_config.scopes.bot;
      // Slack grants what is asked for, and only what the manifest names.
      slack.install.grant = (grant) => ({
        ...grant,
        scopes: (asked ?? "").split(",").filter((s) => held.includes(s)),
      });
      const { code, state } = slack.authorize(authorize_url);
      await install.complete(caller, {
        agent_id: agentId,
        state: state ?? "",
        code,
      });
      return (await apps.store.findForAgent(workspaceId, agentId))?.botScopes;
    },
    reauthorization: async (agentId: string) =>
      (await service.getAgentApp(caller, agentId)).reauthorization,
  };
}

describe("the app of the trial's agent", () => {
  test("a new one gets code channels and their scope in its one install", async () => {
    const { create, installOnce, manifestOf } = await workspace();
    await create(TRIAL);
    expect(await installOnce(TRIAL)).toEqual(WITH_CODE_CHANNELS);
    expect((await manifestOf(TRIAL)).features.code_channels).toEqual({
      enabled: true,
    });
  });

  test.each([true, false])(
    "one made before the trial gets them in one more install, installed then: %p",
    async (installed) => {
      const { create, installOnce, manifestOf } = await workspace();
      codeChannelTrial.agent = noTrial;
      await create(TRIAL);
      if (installed) {
        expect(await installOnce(TRIAL)).toEqual([...BOT_SCOPES]);
      }
      expect((await manifestOf(TRIAL)).features).not.toHaveProperty(
        "code_channels",
      );
      pickTrial();
      expect(await installOnce(TRIAL)).toEqual(WITH_CODE_CHANNELS);
      expect((await manifestOf(TRIAL)).features.code_channels).toEqual({
        enabled: true,
      });
    },
  );

  test("one approved from the approvals gets them, and waits for no approval before or after", async () => {
    const ctx = await workspace();
    codeChannelTrial.agent = noTrial;
    await ctx.create(TRIAL);
    await ctx.installOnce(TRIAL);
    pickTrial();
    expect(await ctx.reauthorization(TRIAL)).toBeNull();
    expect(await ctx.installOnce(TRIAL, "approvals")).toEqual(
      WITH_CODE_CHANNELS,
    );
    expect((await ctx.manifestOf(TRIAL)).features.code_channels).toEqual({
      enabled: true,
    });
    expect(await ctx.reauthorization(TRIAL)).toBeNull();
  });

  test("correcting its events at a start neither adds code channels nor takes them away", async () => {
    const ctx = await workspace();
    codeChannelTrial.agent = noTrial;
    await ctx.create(TRIAL);
    await ctx.installOnce(TRIAL);
    await ctx.service.recheckAgentAppEvents(ctx.caller, TRIAL);
    pickTrial();
    const correct = async () => {
      const { settings } = await ctx.manifestOf(TRIAL);
      settings.event_subscriptions?.bot_events.push("reaction_added");
      expect((await ctx.restart()).sent).toBe(1);
      const { features, oauth_config } = await ctx.manifestOf(TRIAL);
      return [features.code_channels, oauth_config.scopes.bot];
    };
    expect(await correct()).toEqual([undefined, [...BOT_SCOPES]]);
    await ctx.installOnce(TRIAL, "approvals");
    expect(await correct()).toEqual([{ enabled: true }, WITH_CODE_CHANNELS]);
  });

  test("another agent's app is asked for nothing new and told of no approval", async () => {
    const ctx = await workspace();
    await ctx.create(OTHER);
    const before = await ctx.manifestOf(OTHER);
    expect(await ctx.installOnce(OTHER)).toEqual([...BOT_SCOPES]);
    expect(ctx.updates()).toBe(0);
    expect(await ctx.installOnce(OTHER, "approvals")).toEqual([...BOT_SCOPES]);
    expect(await ctx.reauthorization(OTHER)).toBeNull();
    await ctx.service.recheckAgentAppEvents(ctx.caller, OTHER);
    const after = await ctx.manifestOf(OTHER);
    expect(after.features).toEqual(before.features);
    expect(after.oauth_config).toEqual(before.oauth_config);
    expect(await ctx.reauthorization(OTHER)).toBeNull();
  });
});

async function ask(
  created: object,
  asked: Partial<Parameters<typeof tryCodeChannel>[1]> = {},
) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const warnings: unknown[] = [];
  const taken = await tryCodeChannel(
    {
      slack: createSlackBotApi({
        apiUrl: "http://slack.invalid/api",
        fetch: (async (url: string, init: RequestInit) => {
          const method = url.split("/").at(-1) ?? "";
          calls.push({ method, body: JSON.parse(String(init.body)) });
          return Response.json(
            method === "agents.conversations.create" ? created : { ok: true },
          );
        }) as unknown as typeof fetch,
      }),
      logger: {
        info() {},
        warn: (_message: string, fields?: object) => warnings.push(fields),
        error() {},
      } as never,
    },
    {
      agentId: TRIAL,
      teamId: "T0TEAM",
      channelId: "C0PAY",
      threadTs: "100.000100",
      event: { type: "app_mention", ts: "200.000200" },
      mentioned: true,
      fromBot: false,
      message: "코드 채널 열기",
      botToken: crypto.randomUUID(),
      ...asked,
    },
  );
  return { taken, calls, warnings };
}

describe("asking for a code channel", () => {
  test("opens the thread's one channel from the mention and names it there", async () => {
    const { taken, calls } = await ask({ ok: true, channel_id: "C0CODE" });
    expect(taken).toBe(true);
    expect(calls.map(({ method }) => method)).toEqual([
      "agents.conversations.create",
      "chat.postMessage",
    ]);
    // No `is_private`: a value would override the origin channel's.
    expect(calls[0]?.body).toEqual({
      name: "werft-code-channel-trial",
      session_id: "T0TEAM:C0PAY:100.000100",
      origin_channel_id: "C0PAY",
      origin_message_ts: "200.000200",
    });
    expect(calls[1]?.body).toMatchObject({
      channel: "C0PAY",
      thread_ts: "100.000100",
      text: expect.stringContaining("<#C0CODE>"),
    });
  });

  test("a refusal keeps Slack's own error, in the log and the thread", async () => {
    const { taken, calls, warnings } = await ask({
      ok: false,
      error: "feature_disabled",
    });
    expect(taken).toBe(true);
    expect(warnings).toMatchObject([{ code: "feature_disabled" }]);
    expect(calls[1]?.body.text).toContain(
      "agents.conversations.create: feature_disabled",
    );
  });

  test("the mention's other event is taken with nothing done", async () => {
    const { taken, calls } = await ask(
      { ok: true },
      { event: { type: "message", ts: "200.000200" } },
    );
    expect(taken).toBe(true);
    expect(calls).toEqual([]);
  });

  test("any other agent or post goes on as it would", async () => {
    for (const other of [
      { agentId: OTHER },
      { message: "코드 채널" },
      { mentioned: false },
      { fromBot: true },
    ]) {
      const { taken, calls } = await ask({ ok: true }, other);
      expect(taken).toBe(false);
      expect(calls).toEqual([]);
    }
  });
});
