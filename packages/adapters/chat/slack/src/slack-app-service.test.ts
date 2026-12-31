import { describe, expect, test } from "bun:test";
import {
  BOT_SCOPES,
  SLACK_AGENT_BOT_EVENTS,
  SLACK_FEATURES,
  type SlackAgentWarning,
  scopesForRole,
  slackAppCan,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  KeyServiceError,
} from "@werft-ai/platform";
import { refusal } from "@werft-ai/platform/testing/refusal";
import {
  createSlackAppService,
  SLACK_APP_CREATE_STALE_MS,
  SLACK_MANIFEST_CHECK_STALE_MS,
} from "./slack-app-service.ts";
import {
  SLACK_HTTP_TIMEOUT_MS,
  SlackApiError,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import { createSlackConfigTokens } from "./slack-config-token.ts";
import {
  createFakeSlackConfigApi,
  createMemoryConfigTokenStore,
  createMemorySecretStore,
  createMemorySlackAppStore,
} from "./testing/slack-fakes.ts";

test("a creation is uncertain only after the Slack call could have ended", () => {
  expect(SLACK_APP_CREATE_STALE_MS).toBeGreaterThan(SLACK_HTTP_TIMEOUT_MS);
});

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const IDLE_AGENT = "019a0000-0000-7000-8000-0000000000c2";
const AGENT_ADMIN = "019a0000-0000-7000-8000-0000000000a2";
const ORIGIN = "https://console.example.ts.net";

test("event registration results persist across reads and expose only a safe error", async () => {
  const { service, slack } = await setup();
  const caller = user("owner");
  const created = await service.createAgentApp(caller, AGENT, {
    replace_uncertain: false,
  });
  const send = () =>
    service.updateAgentAppManifest(WORKSPACE, created.slack_app.id, SAME_URL);
  expect((await service.getAgentApp(caller, AGENT)).events).toEqual({
    state: "pending",
    checked_at: null,
    url: null,
  });
  await send();
  expect((await service.getAgentApp(caller, AGENT)).events).toEqual({
    state: "pending",
    checked_at: "2026-10-23T00:00:00.000Z",
    url: SAME_URL,
  });
  slack.api.updateApp = async () => {
    throw new SlackApiError("apps.manifest.update", "invalid_manifest", true);
  };
  await expect(send()).rejects.toThrow();
  expect((await service.getAgentApp(caller, AGENT)).events).toEqual({
    state: "failed",
    checked_at: "2026-10-23T00:00:00.000Z",
    url: SAME_URL,
    error: "events_registration_failed",
  });
});
// Off the table below: the challenge test.each that follows keeps a check
// Slack answers inside a call that then succeeds or is lost on the same URL.
const SAME_URL = `https://events.example.test/v1/slack/events/${AGENT}`;
const MOVED_URL = `https://moved.example.test/v1/slack/events/${AGENT}`;
const START_STATES = {
  // A check time that the update's own clock (00:00:00) can be told from.
  pending: { state: "pending", checked_at: "2026-10-23T00:00:02.000Z" },
  verified: { state: "verified", checked_at: "2026-10-23T00:00:01.000Z" },
  failed: {
    state: "failed",
    checked_at: "2026-10-23T00:00:02.000Z",
    error: "events_registration_failed",
  },
} as const;
const ANSWERS = {
  accepted: null,
  unanswered: new SlackApiError("apps.manifest.update", "timeout", false),
  "refused invalid_manifest": new SlackApiError(
    "apps.manifest.update",
    "invalid_manifest",
    true,
  ),
  "refused token_revoked": new SlackApiError(
    "apps.manifest.update",
    "token_revoked",
    true,
  ),
};
const AFTER = {
  pending: { state: "pending", checked_at: "2026-10-23T00:00:00.000Z" },
  verified: { state: "verified", checked_at: "2026-10-23T00:00:01.000Z" },
  failed: {
    state: "failed",
    checked_at: "2026-10-23T00:00:00.000Z",
    error: "events_registration_failed",
  },
} as const;

describe("the Request URL state after a manifest update, every case (94S-2931)", () => {
  // Three states, the same or a moved URL, three answers from Slack (a
  // refusal run once per refusal code), and whether the old URL's check
  // lands while the update is in flight: 36 cases, 48 runs.
  const EXPECTED: Record<string, keyof typeof AFTER> = {
    "pending · same · accepted · no check": "pending",
    "pending · same · accepted · late check": "verified",
    "pending · same · unanswered · no check": "failed",
    "pending · same · unanswered · late check": "verified",
    "pending · same · refused invalid_manifest · no check": "failed",
    "pending · same · refused invalid_manifest · late check": "verified",
    "pending · same · refused token_revoked · no check": "failed",
    "pending · same · refused token_revoked · late check": "verified",
    "pending · moved · accepted · no check": "pending",
    "pending · moved · accepted · late check": "verified",
    "pending · moved · unanswered · no check": "failed",
    "pending · moved · unanswered · late check": "verified",
    "pending · moved · refused invalid_manifest · no check": "failed",
    "pending · moved · refused invalid_manifest · late check": "failed",
    "pending · moved · refused token_revoked · no check": "failed",
    "pending · moved · refused token_revoked · late check": "failed",
    "verified · same · accepted · no check": "verified",
    "verified · same · accepted · late check": "verified",
    "verified · same · unanswered · no check": "verified",
    "verified · same · unanswered · late check": "verified",
    "verified · same · refused invalid_manifest · no check": "verified",
    "verified · same · refused invalid_manifest · late check": "verified",
    "verified · same · refused token_revoked · no check": "verified",
    "verified · same · refused token_revoked · late check": "verified",
    "verified · moved · accepted · no check": "verified",
    "verified · moved · accepted · late check": "verified",
    "verified · moved · unanswered · no check": "verified",
    "verified · moved · unanswered · late check": "verified",
    "verified · moved · refused invalid_manifest · no check": "failed",
    "verified · moved · refused invalid_manifest · late check": "failed",
    "verified · moved · refused token_revoked · no check": "failed",
    "verified · moved · refused token_revoked · late check": "failed",
    "failed · same · accepted · no check": "pending",
    "failed · same · accepted · late check": "verified",
    "failed · same · unanswered · no check": "failed",
    "failed · same · unanswered · late check": "verified",
    "failed · same · refused invalid_manifest · no check": "failed",
    "failed · same · refused invalid_manifest · late check": "verified",
    "failed · same · refused token_revoked · no check": "failed",
    "failed · same · refused token_revoked · late check": "verified",
    "failed · moved · accepted · no check": "pending",
    "failed · moved · accepted · late check": "verified",
    "failed · moved · unanswered · no check": "failed",
    "failed · moved · unanswered · late check": "verified",
    "failed · moved · refused invalid_manifest · no check": "failed",
    "failed · moved · refused invalid_manifest · late check": "failed",
    "failed · moved · refused token_revoked · no check": "failed",
    "failed · moved · refused token_revoked · late check": "failed",
  };

  test("three states, two URLs, three Slack answers, a late check or not: 36 cases", async () => {
    const got: Record<string, keyof typeof AFTER | string> = {};
    const calls: Record<string, string> = {};
    for (const [start, events] of Object.entries(START_STATES))
      for (const [address, url] of Object.entries({
        same: SAME_URL,
        moved: MOVED_URL,
      }))
        for (const [answer, error] of Object.entries(ANSWERS))
          for (const late of [false, true]) {
            const cell = `${start} · ${address} · ${answer} · ${late ? "late check" : "no check"}`;
            const { service, apps, slack } = await setup();
            const created = await service.createAgentApp(user("owner"), AGENT, {
              replace_uncertain: false,
            });
            await service.updateAgentAppManifest(
              WORKSPACE,
              created.slack_app.id,
              SAME_URL,
            );
            await apps.store.setEvents(WORKSPACE, created.slack_app.id, events);
            const update = slack.api.updateApp;
            slack.api.updateApp = async (...args) => {
              if (late)
                await apps.store.setEventsUnlessVerified(
                  WORKSPACE,
                  created.slack_app.id,
                  {
                    state: "verified",
                    checked_at: "2026-10-23T00:00:01.000Z",
                  },
                );
              if (error) throw error;
              return update(...args);
            };
            calls[cell] = await service
              .updateAgentAppManifest(WORKSPACE, created.slack_app.id, url)
              .then(
                () => "resolves",
                () => "rejects",
              );
            const read = (await service.getAgentApp(user("owner"), AGENT))
              .events;
            const state = Object.entries(AFTER).find(
              ([, after]) =>
                JSON.stringify(read) === JSON.stringify({ ...after, url }),
            );
            got[cell] = state ? state[0] : JSON.stringify(read);
          }
    expect(
      new Set(
        Object.keys(got).map((cell) =>
          cell.replace(/refused [a-z_]+/, "refused"),
        ),
      ).size,
    ).toBe(36);
    expect(Object.keys(got)).toHaveLength(48);
    expect(got).toEqual(EXPECTED);
    // Only an accepted update resolves; the others reach the caller.
    expect(
      Object.entries(calls).filter(
        ([cell, call]) =>
          (call === "resolves") !== cell.includes(" · accepted · "),
      ),
    ).toEqual([]);
  });
});

test("the read tells an agent manager whether the config token can create an app", async () => {
  const { service, tokenStore } = await setup();
  const agentAdmin = user("member", { id: AGENT_ADMIN });
  expect((await service.getAgentApp(agentAdmin, AGENT)).config_token).toBe(
    "active",
  );
  await tokenStore.store.invalidate(WORKSPACE, null);
  expect((await service.getAgentApp(agentAdmin, AGENT)).config_token).toBe(
    "needs_reentry",
  );
  await tokenStore.store.delete(WORKSPACE, {
    principal: user("owner"),
    receiptId: crypto.randomUUID(),
  });
  expect((await service.getAgentApp(agentAdmin, AGENT)).config_token).toBe(
    "unset",
  );
});

test("a recheck sends the Request URL to Slack again and needs the public events address", async () => {
  const unset = await setup();
  await unset.service.createAgentApp(user("owner"), AGENT, {
    replace_uncertain: false,
  });
  expect(
    await refusal(unset.service.recheckAgentAppEvents(user("owner"), AGENT)),
  ).toMatchObject({
    code: "BACKEND_UNAVAILABLE",
    details: { reason_code: "events_url_unset" },
  });

  const { service, slack } = await setup({
    eventsPublicUrl: "https://events.example.test/",
  });
  await service.createAgentApp(user("owner"), AGENT, {
    replace_uncertain: false,
  });
  const url = `https://events.example.test/v1/slack/events/${AGENT}`;
  const read = await service.recheckAgentAppEvents(user("owner"), AGENT);
  expect(read.events).toEqual({
    state: "pending",
    checked_at: "2026-10-23T00:00:00.000Z",
    url,
  });
  expect(
    JSON.stringify(slack.state.apps.get(read.slack_app?.app_id ?? "")),
  ).toContain(url);
  expect(
    await refusal(service.recheckAgentAppEvents(user("owner"), IDLE_AGENT)),
  ).toMatchObject({ code: "NOT_FOUND" });
});

test("a recheck says when Slack answers that the app's permissions changed", async () => {
  const { service, slack } = await setup({
    eventsPublicUrl: "https://events.example.test/",
  });
  await service.createAgentApp(user("owner"), AGENT, {
    replace_uncertain: false,
  });
  expect(
    (await service.recheckAgentAppEvents(user("owner"), AGENT))
      .reinstall_required,
  ).toBe(false);
  slack.state.permissionsUpdated = true;
  expect(
    (await service.recheckAgentAppEvents(user("owner"), AGENT))
      .reinstall_required,
  ).toBe(true);
});

test.each([
  ["answers", false],
  ["is lost", true],
])(
  "a challenge Slack answers while the manifest update %s keeps the subscription verified",
  async (_, lost) => {
    const { service, slack, apps } = await setup();
    const created = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    const update = slack.api.updateApp;
    slack.api.updateApp = async (...args) => {
      await apps.store.setEventsUnlessVerified(
        WORKSPACE,
        created.slack_app.id,
        {
          state: "verified",
          checked_at: "2026-10-23T00:00:01.000Z",
        },
      );
      if (lost)
        throw new SlackApiError("apps.manifest.update", "timeout", false);
      return update(...args);
    };
    const updating = service.updateAgentAppManifest(
      WORKSPACE,
      created.slack_app.id,
      SAME_URL,
    );
    if (lost) await expect(updating).rejects.toThrow();
    else await updating;
    expect((await service.getAgentApp(user("owner"), AGENT)).events).toEqual({
      state: "verified",
      checked_at: "2026-10-23T00:00:01.000Z",
      url: `https://events.example.test/v1/slack/events/${AGENT}`,
    });
  },
);

test.each([
  ["is refused", true],
  ["is lost after Slack took it", false],
])(
  "a new app has its message menu once it is finalized, also when the first try %s, and asks for no approval",
  async (_, refused) => {
    const ctx = await setup({
      eventsPublicUrl: "https://events.example.test/",
      bots: true,
    });
    const { service, slack } = ctx;
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    const { id, app_id: appId } = made.slack_app;
    if (!appId) throw new Error("the app has no Slack app id");
    const menu = () => {
      const { features, settings } = manifestOf(slack, appId);
      return [features.shortcuts?.length, settings.interactivity?.is_enabled];
    };
    expect(menu()).toEqual([undefined, undefined]);
    const botToken = crypto.randomUUID();
    slack.install.botTokens.set(botToken, appId);
    slack.install.tokenScopes.set(botToken, [...BOT_SCOPES]);
    await ctx.apps.store.storeBotToken({
      actor: null,
      workspaceId: WORKSPACE,
      slackAppId: id,
      botToken,
      scopes: BOT_SCOPES,
    });

    const update = slack.api.updateApp;
    slack.api.updateApp = async (...args) => {
      if (!refused) await update(...args);
      throw new SlackApiError("apps.manifest.update", "fatal_error", refused);
    };
    await refusal(service.updateAgentAppManifest(WORKSPACE, id, SAME_URL));
    slack.api.updateApp = update;
    expect(
      (await service.recheckAgentAppEvents(user("owner"), AGENT))
        .reinstall_required,
    ).toBe(false);
    expect(menu()).toEqual([3, true]);

    ctx.advance(SLACK_MANIFEST_CHECK_STALE_MS + 1);
    expect(await service.syncAgentAppManifests()).toEqual({
      checked: 1,
      sent: 0,
      failed: 0,
    });
    expect(await service.getAgentApp(user("owner"), AGENT)).toMatchObject({
      reauthorization: null,
      missing_features: [],
    });
  },
);

type ExportedManifest = {
  features: { shortcuts?: unknown[] };
  oauth_config: { scopes: { bot: string[] } };
  settings: {
    event_subscriptions?: { bot_events: string[] };
    interactivity?: { is_enabled: boolean };
  };
};

function manifestOf(
  slack: Awaited<ReturnType<typeof setup>>["slack"],
  appId: string,
): ExportedManifest {
  const app = slack.state.apps.get(appId);
  if (!app) throw new Error(`no fake app ${appId}`);
  return app.manifest as ExportedManifest;
}

/** Slack holds the app as an older build left it: one event short. */
function dropEvent(
  slack: Awaited<ReturnType<typeof setup>>["slack"],
  appId: string,
  event = "channel_shared",
) {
  const app = slack.state.apps.get(appId);
  if (!app) throw new Error(`no fake app ${appId}`);
  const manifest = structuredClone(app.manifest) as ExportedManifest;
  const subscription = manifest.settings.event_subscriptions;
  if (!subscription) throw new Error("the app has no event subscription");
  subscription.bot_events = subscription.bot_events.filter((e) => e !== event);
  app.manifest = manifest;
}

/** An app made and finalized, its last check old enough for a start to take it. */
async function subscribedApp(options: Parameters<typeof setup>[0] = {}) {
  const ctx = await setup({
    eventsPublicUrl: "https://events.example.test/",
    ...options,
  });
  await ctx.service.createAgentApp(user("owner"), AGENT, {
    replace_uncertain: false,
  });
  const read = await ctx.service.recheckAgentAppEvents(user("owner"), AGENT);
  const appId = read.slack_app?.app_id;
  if (!appId) throw new Error("the app has no Slack app id");
  ctx.advance(SLACK_MANIFEST_CHECK_STALE_MS + 1);
  const calls = (method: string) =>
    ctx.slack.state.calls.filter((call) => call.method === method).length;
  const sync = async () =>
    (await ctx.service.getAgentApp(user("owner"), AGENT)).manifest_sync;
  return { ...ctx, appId, calls, sync };
}

/**
 * A subscribed app whose bot token holds every scope but `lacking`, as an
 * install made before a build asked for them.
 */
async function installedApp(
  lacking: readonly string[] = [],
  options: Parameters<typeof setup>[0] = {},
) {
  const ctx = await subscribedApp({ ...options, bots: true });
  const record = async () => {
    const found = await ctx.apps.store.findForAgent(WORKSPACE, AGENT);
    if (!found) throw new Error("no app");
    return found;
  };
  let token = "";
  const reinstall = async (scopes: readonly string[]) => {
    token = `xoxb-${crypto.randomUUID()}`;
    ctx.slack.install.botTokens.set(token, ctx.appId);
    ctx.slack.install.tokenScopes.set(token, [...scopes]);
    await ctx.apps.store.storeBotToken({
      actor: null,
      workspaceId: WORKSPACE,
      slackAppId: (await record()).id,
      botToken: token,
      scopes,
    });
  };
  await reinstall(BOT_SCOPES.filter((scope) => !lacking.includes(scope)));
  const installBot = {
    record,
    reinstall,
    calls: () => ctx.slack.state.calls,
    grantInSlack: (scopes: readonly string[]) => {
      ctx.slack.install.tokenScopes.set(token, [...scopes]);
    },
    forget: () => {
      ctx.slack.install.botTokens.delete(token);
    },
  };
  return { ...ctx, installBot };
}

function authTests(installBot: { calls(): { method: string }[] }) {
  return installBot.calls().filter((call) => call.method === "auth.test")
    .length;
}

describe("an agent's introduction sent as it changes", () => {
  const questions = [1, 2, 3].map((n) => ({
    title: `t${n}`,
    message: `m${n}`,
  }));
  const appOf = async (ctx: Awaited<ReturnType<typeof subscribedApp>>) => {
    const record = await ctx.apps.store.findForAgent(WORKSPACE, AGENT);
    if (!record) throw new Error("no app");
    return { slackAppId: record.id, workspaceId: WORKSPACE, agentId: AGENT };
  };

  test("goes with its questions, and with the scopes and events Slack has", async () => {
    const ctx = await subscribedApp();
    // As a build before it left it: nothing here is asked for anew.
    dropEvent(ctx.slack, ctx.appId);
    const held = manifestOf(ctx.slack, ctx.appId);
    held.oauth_config.scopes.bot = held.oauth_config.scopes.bot.slice(1);
    const before = structuredClone(held);
    const agent = ctx.agents.get(AGENT);
    if (!agent) throw new Error("no agent");
    agent.role = "Reviews pull requests";
    agent.questions = questions;

    expect(await ctx.service.sendAgentIntroduction(await appOf(ctx))).toBe(
      true,
    );
    const sent = manifestOf(ctx.slack, ctx.appId);
    expect(sent).toMatchObject({
      features: {
        agent_view: {
          agent_description: "Reviews pull requests",
          suggested_prompts: questions,
        },
      },
    });
    expect(sent.oauth_config.scopes.bot).toEqual(
      before.oauth_config.scopes.bot,
    );
    expect(sent.settings.event_subscriptions?.bot_events).toEqual(
      before.settings.event_subscriptions?.bot_events as string[],
    );
  });

  test("names no questions where there are none", async () => {
    const ctx = await subscribedApp();
    await ctx.service.sendAgentIntroduction(await appOf(ctx));
    expect(JSON.stringify(manifestOf(ctx.slack, ctx.appId))).not.toContain(
      "suggested_prompts",
    );
  });

  test("waits for a person where the app has no events yet", async () => {
    const ctx = await subscribedApp();
    const { settings } = manifestOf(ctx.slack, ctx.appId);
    delete settings.event_subscriptions;
    const updates = ctx.calls("apps.manifest.update");
    expect(await ctx.service.sendAgentIntroduction(await appOf(ctx))).toBe(
      false,
    );
    expect(ctx.calls("apps.manifest.update")).toBe(updates);
  });
});

describe("manifest check at a start of the API", () => {
  test("an app whose manifest lacks only events is sent the whole manifest", async () => {
    const { service, slack, appId, calls, sync } = await subscribedApp();
    dropEvent(slack, appId);
    const updates = calls("apps.manifest.update");
    expect(await service.syncAgentAppManifests()).toEqual({
      checked: 1,
      sent: 1,
      failed: 0,
    });
    expect(calls("apps.manifest.update")).toBe(updates + 1);
    const sent = manifestOf(slack, appId);
    expect(sent.settings.event_subscriptions?.bot_events).toEqual([
      ...SLACK_AGENT_BOT_EVENTS,
    ]);
    // The whole document: Slack replaces it on update.
    expect(sent).toMatchObject({
      display_information: { name: "Release notes" },
      settings: {
        event_subscriptions: {
          request_url: `https://events.example.test/v1/slack/events/${AGENT}`,
        },
      },
    });
    expect(await sync()).toEqual({
      error: null,
      checked_at: "2026-10-23T00:10:00.001Z",
    });
  });

  // Slack turns the tab back on for a manifest that leaves the setting out.
  test.each([undefined, true, false])(
    "Slack's Tasks tab set to %p stays so, whichever way the manifest is sent",
    async (tasksTab) => {
      const { service, slack, appId, calls } = await subscribedApp();
      const home = () =>
        (
          manifestOf(slack, appId) as unknown as {
            features: { app_home: { agent_tasks_enabled?: boolean } };
          }
        ).features.app_home;
      expect(home().agent_tasks_enabled).toBeUndefined();
      dropEvent(slack, appId);
      if (tasksTab !== undefined) home().agent_tasks_enabled = tasksTab;
      const reads = calls("apps.manifest.export");
      expect((await service.syncAgentAppManifests()).sent).toBe(1);
      expect(home().agent_tasks_enabled).toBe(tasksTab);
      // The manifest the check read is the one it answers.
      expect(calls("apps.manifest.export")).toBe(reads + 1);
      await service.recheckAgentAppEvents(user("owner"), AGENT);
      expect(home().agent_tasks_enabled).toBe(tasksTab);
    },
  );

  test("a finalized app without its message menu is sent it", async () => {
    const { service, slack, appId } = await subscribedApp();
    delete manifestOf(slack, appId).features.shortcuts;
    expect((await service.syncAgentAppManifests()).sent).toBe(1);
    expect(manifestOf(slack, appId).features.shortcuts).toHaveLength(3);
  });

  test("an app whose manifest cannot be read is sent none", async () => {
    const { service, slack, calls, sync } = await subscribedApp();
    const updates = calls("apps.manifest.update");
    slack.state.next.export = async () => {
      throw new SlackApiError("apps.manifest.export", "timeout", false);
    };
    expect(
      (await refusal(service.recheckAgentAppEvents(user("owner"), AGENT))).code,
    ).toBe("BACKEND_UNAVAILABLE");
    expect(calls("apps.manifest.update")).toBe(updates);
    expect((await sync())?.error).toBe("no_answer");
  });

  test("a current manifest is read and not sent again", async () => {
    const { service, calls, sync } = await subscribedApp();
    const updates = calls("apps.manifest.update");
    const reads = calls("apps.manifest.export");
    expect(await service.syncAgentAppManifests()).toEqual({
      checked: 1,
      sent: 0,
      failed: 0,
    });
    expect(calls("apps.manifest.export")).toBe(reads + 1);
    expect(calls("apps.manifest.update")).toBe(updates);
    expect((await sync())?.error).toBeNull();
  });

  test("an app whose bot scopes differ is left for an owner's install", async () => {
    const { service, slack, appId, calls } = await subscribedApp();
    dropEvent(slack, appId);
    manifestOf(slack, appId).oauth_config.scopes.bot = ["chat:write"];
    const updates = calls("apps.manifest.update");
    expect((await service.syncAgentAppManifests()).sent).toBe(0);
    expect(calls("apps.manifest.update")).toBe(updates);
  });

  test("an app with user scopes is left, also when an event is missing", async () => {
    const { service, slack, appId, calls } = await subscribedApp();
    dropEvent(slack, appId);
    const manifest = manifestOf(slack, appId) as ExportedManifest & {
      oauth_config: { scopes: { user?: string[] } };
    };
    manifest.oauth_config.scopes.user = ["search:read"];
    const updates = calls("apps.manifest.update");
    expect((await service.syncAgentAppManifests()).sent).toBe(0);
    expect(calls("apps.manifest.update")).toBe(updates);
    expect(manifest.oauth_config.scopes.user).toEqual(["search:read"]);
  });

  test("a config token rotation Slack does not answer is recorded as no answer", async () => {
    const { service, slack, appId, advance, sync } = await subscribedApp();
    dropEvent(slack, appId);
    advance(24 * 60 * 60_000);
    slack.state.next.rotate = async () => {
      throw new SlackApiError("tooling.tokens.rotate", "timeout", false);
    };
    expect(await service.syncAgentAppManifests()).toEqual({
      checked: 1,
      sent: 0,
      failed: 1,
    });
    expect((await sync())?.error).toBe("no_answer");
  });

  test("an app left for its scopes drops an earlier failure mark", async () => {
    const { service, slack, appId, advance, sync } = await subscribedApp();
    dropEvent(slack, appId);
    const update = slack.api.updateApp;
    slack.api.updateApp = async () => {
      throw new SlackApiError("apps.manifest.update", "invalid_manifest", true);
    };
    await service.syncAgentAppManifests();
    expect((await sync())?.error).toBe("slack_refused");
    slack.api.updateApp = update;
    manifestOf(slack, appId).oauth_config.scopes.bot = ["chat:write"];
    advance(SLACK_MANIFEST_CHECK_STALE_MS + 1);
    expect((await service.syncAgentAppManifests()).sent).toBe(0);
    expect((await sync())?.error).toBeNull();
  });

  test("a rate-limited config token rotation waits out Retry-After once and is sent", async () => {
    const waits: number[] = [];
    const { service, slack, appId, advance } = await subscribedApp({
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    dropEvent(slack, appId);
    advance(24 * 60 * 60_000);
    slack.state.next.rotate = async () => {
      throw new SlackRateLimitedError("tooling.tokens.rotate", 30);
    };
    expect((await service.syncAgentAppManifests()).sent).toBe(1);
    expect(waits).toEqual([30_000]);
  });

  test.each([
    [true, "slack_refused"],
    [false, "no_answer"],
  ] as const)(
    "a config token rotation Slack answered %p to records %s",
    async (answered, reason) => {
      const { service, slack, appId, advance, sync } = await subscribedApp();
      dropEvent(slack, appId);
      advance(24 * 60 * 60_000);
      slack.state.next.rotate = async () => {
        throw new SlackApiError(
          "tooling.tokens.rotate",
          answered ? "internal_error" : "timeout",
          answered,
        );
      };
      expect((await service.syncAgentAppManifests()).failed).toBe(1);
      expect((await sync())?.error).toBe(reason);
    },
  );

  test("an app with no event subscription is left for Finalize", async () => {
    const { service, slack, appId, calls } = await subscribedApp();
    delete manifestOf(slack, appId).settings.event_subscriptions;
    const updates = calls("apps.manifest.update");
    expect((await service.syncAgentAppManifests()).sent).toBe(0);
    expect(calls("apps.manifest.update")).toBe(updates);
  });

  test("without an active config token nothing is read or sent, and the app needs an update", async () => {
    const { service, slack, appId, calls, tokenStore, sync } =
      await subscribedApp();
    dropEvent(slack, appId);
    await tokenStore.store.invalidate(WORKSPACE, null);
    const reads = calls("apps.manifest.export");
    expect(await service.syncAgentAppManifests()).toEqual({
      checked: 1,
      sent: 0,
      failed: 1,
    });
    expect(calls("apps.manifest.export")).toBe(reads);
    expect((await sync())?.error).toBe("config_token_inactive");
  });

  test.each([
    ["an event", dropEvent],
    [
      "its message menu",
      (slack: Parameters<typeof dropEvent>[0], appId: string) => {
        delete manifestOf(slack, appId).features.shortcuts;
      },
    ],
  ])(
    "without an events address an app that lacks %s needs an update",
    async (_, drop) => {
      const ctx = await subscribedApp();
      drop(ctx.slack, ctx.appId);
      const bare = createSlackAppService({
        authorization: createAuthorizationPolicy({ agents: agentAuthority }),
        apps: ctx.apps.store,
        tokens: createSlackConfigTokens({
          store: ctx.tokenStore.store,
          api: ctx.slack.api,
        }),
        api: ctx.slack.api,
        consoleOrigin: ORIGIN,
        eventsPublicUrl: async () => null,
      });
      expect((await bare.syncAgentAppManifests()).failed).toBe(1);
      expect((await ctx.sync())?.error).toBe("events_url_unset");
    },
  );

  test("a refused update is recorded, and a recheck that sends it clears the mark", async () => {
    const { service, slack, appId, sync } = await subscribedApp();
    dropEvent(slack, appId);
    const update = slack.api.updateApp;
    slack.api.updateApp = async () => {
      throw new SlackApiError("apps.manifest.update", "invalid_manifest", true);
    };
    expect((await service.syncAgentAppManifests()).failed).toBe(1);
    expect((await sync())?.error).toBe("slack_refused");
    slack.api.updateApp = update;
    await service.recheckAgentAppEvents(user("owner"), AGENT);
    expect((await sync())?.error).toBeNull();
  });

  test("a lost answer is recorded as no answer", async () => {
    const { service, slack, appId, sync } = await subscribedApp();
    dropEvent(slack, appId);
    slack.api.updateApp = async () => {
      throw new SlackApiError("apps.manifest.update", "timeout", false);
    };
    expect((await service.syncAgentAppManifests()).failed).toBe(1);
    expect((await sync())?.error).toBe("no_answer");
  });

  test("a rate-limited update waits out Retry-After once and is sent", async () => {
    const waits: number[] = [];
    const { service, slack, appId } = await subscribedApp({
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    dropEvent(slack, appId);
    const update = slack.api.updateApp;
    let limited = true;
    slack.api.updateApp = async (...args) => {
      if (limited) {
        limited = false;
        throw new SlackRateLimitedError("apps.manifest.update", 30);
      }
      return update(...args);
    };
    expect((await service.syncAgentAppManifests()).sent).toBe(1);
    expect(waits).toEqual([30_000]);
  });

  test("one app waits out Retry-After at most once across export and update", async () => {
    const waits: number[] = [];
    const { service, slack, appId, sync } = await subscribedApp({
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    dropEvent(slack, appId);
    const exportApp = slack.api.exportApp;
    let exportLimited = true;
    slack.api.exportApp = async (...args) => {
      if (exportLimited) {
        exportLimited = false;
        throw new SlackRateLimitedError("apps.manifest.export", 120);
      }
      return exportApp(...args);
    };
    slack.api.updateApp = async () => {
      throw new SlackRateLimitedError("apps.manifest.update", 120);
    };
    expect((await service.syncAgentAppManifests()).failed).toBe(1);
    expect(waits).toEqual([120_000]);
    expect((await sync())?.error).toBe("slack_refused");
  });

  test("a Retry-After too long to wait is recorded and not waited for", async () => {
    const waits: number[] = [];
    const { service, slack, appId, sync } = await subscribedApp({
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    dropEvent(slack, appId);
    slack.api.updateApp = async () => {
      throw new SlackRateLimitedError("apps.manifest.update", 600);
    };
    expect((await service.syncAgentAppManifests()).failed).toBe(1);
    expect(waits).toEqual([]);
    expect((await sync())?.error).toBe("slack_refused");
  });

  test("a start soon after another check leaves the app to it", async () => {
    const { service, advance } = await subscribedApp();
    expect((await service.syncAgentAppManifests()).checked).toBe(1);
    expect((await service.syncAgentAppManifests()).checked).toBe(0);
    advance(SLACK_MANIFEST_CHECK_STALE_MS + 1);
    expect((await service.syncAgentAppManifests()).checked).toBe(1);
  });

  test("an install that lacks one feature's scope is sent the events of what it holds, and never the scope", async () => {
    const { service, slack, appId, installBot } = await installedApp([
      "im:write",
    ]);
    dropEvent(slack, appId);
    const { scopes } = manifestOf(slack, appId).oauth_config;
    scopes.bot = scopes.bot.filter((scope) => scope !== "im:write");
    const held = [...scopes.bot];
    expect((await service.syncAgentAppManifests()).sent).toBe(1);
    const sent = manifestOf(slack, appId);
    expect(sent.oauth_config.scopes.bot).toEqual(held);
    expect(sent.settings.event_subscriptions?.bot_events).toContain(
      "channel_shared",
    );
    const record = await installBot.record();
    expect(slackAppCan(record, SLACK_FEATURES.direct_messages)).toBe(false);
    expect(slackAppCan(record, SLACK_FEATURES.reactions)).toBe(true);
  });

  test("an install that lacks a scope the app does nothing without is not sent the manifest", async () => {
    const { service, slack, appId, calls } = await installedApp([
      "groups:write",
    ]);
    // Slack holds the manifest the install was made under.
    dropEvent(slack, appId);
    const manifest = manifestOf(slack, appId);
    manifest.oauth_config.scopes.bot = manifest.oauth_config.scopes.bot.filter(
      (scope) => scope !== "groups:write",
    );
    const updates = calls("apps.manifest.update");
    expect((await service.syncAgentAppManifests()).sent).toBe(0);
    expect(calls("apps.manifest.update")).toBe(updates);
    const read = await service.getAgentApp(user("owner"), AGENT);
    expect(read.reauthorization).toEqual({ missing_scopes: ["groups:write"] });
  });

  test("an install approved before im:write asks for a reapproval of it alone, and opens no DM until a new install holds it", async () => {
    const { service, installBot } = await installedApp(["im:write"]);
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toEqual({ missing_scopes: ["im:write"] });
    const canOpenDm = async () =>
      slackAppCan(await installBot.record(), SLACK_FEATURES.direct_messages);
    expect(await canOpenDm()).toBe(false);
    await installBot.reinstall([...BOT_SCOPES]);
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toBeNull();
    expect(await canOpenDm()).toBe(true);
  });

  test("a start reads the token's scopes again, so a grant Slack narrowed asks for a reapproval", async () => {
    const { service, installBot } = await installedApp();
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toBeNull();
    installBot.grantInSlack(BOT_SCOPES.filter((s) => s !== "channels:join"));
    await service.syncAgentAppManifests();
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toEqual({ missing_scopes: ["channels:join"] });
    expect(authTests(installBot)).toBe(1);
  });

  test("a sent manifest keeps the reapproval until a new install holds every scope", async () => {
    const { service, installBot } = await installedApp(["groups:write"]);
    const sent = await service.recheckAgentAppEvents(user("owner"), AGENT);
    expect(sent.reauthorization).toEqual({ missing_scopes: ["groups:write"] });
    await installBot.reinstall([...BOT_SCOPES]);
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toBeNull();
  });

  test("scopes read with a token a new install replaced meanwhile are dropped", async () => {
    const { service, slack, advance, installBot } = await installedApp([
      "groups:write",
    ]);
    const read = slack.api.botScopes;
    slack.api.botScopes = async (token) => {
      const scopes = await read(token);
      advance(1);
      await installBot.reinstall([...BOT_SCOPES]);
      return scopes;
    };
    await service.syncAgentAppManifests();
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toBeNull();
    expect((await installBot.record()).botScopes).toEqual([...BOT_SCOPES]);
  });

  test("scopes read while the app changed otherwise (an events recheck) are kept", async () => {
    const { service, slack, advance, installBot } = await installedApp();
    installBot.grantInSlack(BOT_SCOPES.filter((s) => s !== "groups:write"));
    const read = slack.api.botScopes;
    slack.api.botScopes = async (token) => {
      const scopes = await read(token);
      advance(1);
      await service.recheckAgentAppEvents(user("owner"), AGENT);
      return scopes;
    };
    await service.syncAgentAppManifests();
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toEqual({ missing_scopes: ["groups:write"] });
  });

  test("a start another check holds still reads a grant never read, and sends nothing", async () => {
    const { service, apps, advance, calls, installBot } = await installedApp([
      "groups:write",
    ]);
    const row = apps.rows.get((await installBot.record()).id);
    if (!row) throw new Error("no row");
    // As migration 0366 leaves an install made before it.
    row.botScopes = null;
    // An older build checked the app moments ago.
    expect((await service.syncAgentAppManifests()).checked).toBe(1);
    row.botScopes = null;
    advance(1000);
    const updates = calls("apps.manifest.update");
    const exports = calls("apps.manifest.export");
    expect(await service.syncAgentAppManifests()).toEqual({
      checked: 0,
      sent: 0,
      failed: 0,
    });
    expect(calls("apps.manifest.update")).toBe(updates);
    expect(calls("apps.manifest.export")).toBe(exports);
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toEqual({ missing_scopes: ["groups:write"] });
  });

  test("a token Slack does not answer for keeps the scopes known before", async () => {
    const warned: Record<string, unknown>[] = [];
    const { service, installBot } = await installedApp(["groups:write"], {
      logger: { warn: (_message, fields) => warned.push(fields ?? {}) },
    });
    installBot.forget();
    await service.syncAgentAppManifests();
    expect(
      (await service.getAgentApp(user("owner"), AGENT)).reauthorization,
    ).toEqual({ missing_scopes: ["groups:write"] });
    expect(warned).toContainEqual(
      expect.objectContaining({ slack_error: "invalid_auth" }),
    );
  });

  test("an API without its secret store checks nothing", async () => {
    const ctx = await setup();
    const off = createSlackAppService({
      authorization: createAuthorizationPolicy({ agents: agentAuthority }),
      apps: null,
      tokens: null,
      api: ctx.slack.api,
      consoleOrigin: ORIGIN,
    });
    expect(await off.syncAgentAppManifests()).toEqual({
      checked: 0,
      sent: 0,
      failed: 0,
    });
  });
});

function user(
  role: WorkspaceRole,
  options: { surface?: "web" | "api"; id?: string } = {},
): Caller {
  return callerFor(
    {
      kind: "user",
      id: options.id ?? crypto.randomUUID(),
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: options.surface ?? "web" },
    crypto.randomUUID(),
  );
}

const agentAuthority: AgentAuthority = {
  agentOf: async (_workspace, resource) =>
    resource.kind === "agent" ? resource.id : null,
  relationTo: async (_workspace, _agent, userId) =>
    userId === AGENT_ADMIN ? "manager" : null,
};

async function setup(
  options: {
    consoleOrigin?: string | null;
    eventsPublicUrl?: string;
    logger?: { warn(message: string, fields?: Record<string, unknown>): void };
    activeReleaseWarning?: (
      workspaceId: string,
      agentId: string,
    ) => Promise<SlackAgentWarning | null>;
    sleep?: (ms: number) => Promise<void>;
    /** Gives the service the bot tokens' secret store. */
    bots?: boolean;
  } = {},
) {
  let clock = new Date("2026-10-23T00:00:00.000Z");
  const secrets = createMemorySecretStore();
  const tokenStore = createMemoryConfigTokenStore(secrets);
  const slack = createFakeSlackConfigApi({ now: () => clock });
  const agents: Parameters<typeof createMemorySlackAppStore>[0]["agents"] =
    new Map([
      [
        AGENT,
        {
          id: AGENT,
          workspaceId: WORKSPACE,
          name: "Release notes",
          slug: "release-notes",
          role: "Writes the release notes",
          active: true,
        },
      ],
      [
        IDLE_AGENT,
        {
          id: IDLE_AGENT,
          workspaceId: WORKSPACE,
          name: "Draft",
          slug: "draft",
          role: "Not released yet",
          active: false,
        },
      ],
    ]);
  const apps = createMemorySlackAppStore({
    secrets,
    now: () => clock,
    agents,
  });
  const tokens = createSlackConfigTokens({
    store: tokenStore.store,
    api: slack.api,
    now: () => clock,
  });
  const service = createSlackAppService({
    authorization: createAuthorizationPolicy({ agents: agentAuthority }),
    apps: apps.store,
    tokens,
    api: slack.api,
    consoleOrigin:
      options.consoleOrigin === undefined ? ORIGIN : options.consoleOrigin,
    eventsPublicUrl: async () => options.eventsPublicUrl ?? null,
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.activeReleaseWarning
      ? { activeReleaseWarning: options.activeReleaseWarning }
      : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.bots
      ? {
          bots: {
            secrets: secrets.store,
            api: {
              listBots: async () => ({ bots: [], nextCursor: null }),
              findBot: async () => null,
            },
          },
        }
      : {}),
    now: () => clock,
  });
  await tokens.register(WORKSPACE, slack.issueRefresh(), {
    principal: user("owner"),
    receiptId: crypto.randomUUID(),
  });
  const creates = () =>
    slack.state.calls.filter((call) => call.method === "apps.manifest.create")
      .length;
  return {
    service,
    slack,
    agents,
    apps,
    secrets,
    tokenStore,
    creates,
    advance(ms: number) {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

describe("Slack app service", () => {
  test("an agent manager creates the app and gets the authorize URL", async () => {
    const { service, slack, secrets } = await setup();
    const out = await service.createAgentApp(
      user("member", { id: AGENT_ADMIN }),
      AGENT,
      { replace_uncertain: false },
    );
    expect(out.created).toBe(true);
    expect(out.slack_app).toMatchObject({
      kind: "agent",
      agent_id: AGENT,
      state: "created",
      app_id: "A0FAKE1",
      client_id: "1000.1",
      redirect_url: `${ORIGIN}/agents/${AGENT}/slack/callback`,
      created_by_token_user: "U0ISSUER",
      secrets: {
        slack_signing_secret: { configured: true },
        slack_client_secret: { configured: true },
        slack_bot_token: { configured: false },
      },
    });
    expect(out).not.toHaveProperty("authorize_url");
    const stored = [...secrets.values.values()].map(({ value }) => value);
    expect(stored).toHaveLength(3);
    for (const value of stored) {
      expect(JSON.stringify(out)).not.toContain(value);
    }
    const manifest = slack.state.apps.get("A0FAKE1")?.manifest as {
      settings: object;
    };
    expect(Object.keys(manifest.settings)).not.toContain("event_subscriptions");
  });

  test("asking again for the same agent returns the same app without a second create", async () => {
    const { service, creates } = await setup();
    const first = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    const again = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(again.created).toBe(false);
    expect(again.slack_app.app_id).toBe(first.slack_app.app_id);
    expect(creates()).toBe(1);
  });

  test("a lost create answer leaves the creating row and a retry asks", async () => {
    const { service, slack, apps, creates, advance } = await setup();
    slack.state.next.create = async () => {
      throw new SlackApiError("apps.manifest.create", "timeout", false);
    };
    expect(
      (
        await refusal(
          service.createAgentApp(user("owner"), AGENT, {
            replace_uncertain: false,
          }),
        )
      ).code,
    ).toBe("BACKEND_UNAVAILABLE");
    expect([...apps.rows.values()].map((row) => row.state)).toEqual([
      "creating",
    ]);
    const retry = await refusal(
      service.createAgentApp(user("owner"), AGENT, {
        replace_uncertain: false,
      }),
    );
    expect(retry).toMatchObject({
      code: "SLACK_APP_CREATING",
      details: { uncertain: false },
    });
    advance(SLACK_APP_CREATE_STALE_MS + 1);
    expect(
      await refusal(
        service.createAgentApp(user("owner"), AGENT, {
          replace_uncertain: false,
        }),
      ),
    ).toMatchObject({
      code: "SLACK_APP_CREATING",
      details: { uncertain: true },
    });
    expect(creates()).toBe(1);
    const replaced = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: true,
    });
    expect(replaced.created).toBe(true);
    expect([...apps.rows.values()].map((row) => row.state)).toEqual([
      "abandoned",
      "created",
    ]);
  });

  const cuts: [
    string,
    (it: Awaited<ReturnType<typeof setup>>) => Promise<unknown>,
  ][] = [
    [
      "before Slack was asked",
      (it) =>
        it.apps.store.beginAgentApp({
          workspaceId: WORKSPACE,
          agentId: AGENT,
          actor: null,
          redirectUrl: `${ORIGIN}/agents/${AGENT}/slack/callback`,
          newId: crypto.randomUUID(),
          staleBefore: new Date(0),
          replaceUncertain: false,
        }),
    ],
    [
      "with Slack's answer lost",
      (it) => {
        it.slack.state.next.create = () =>
          Promise.reject(
            new SlackApiError("apps.manifest.create", "timeout", false),
          );
        return refusal(
          it.service.createAgentApp(user("owner"), AGENT, {
            replace_uncertain: false,
          }),
        );
      },
    ],
  ];
  test.each(cuts)(
    "a creation cut short %s reads as uncertain once it cannot still be under way, and only an owner makes it again",
    async (_name, cut) => {
      const it = await setup();
      await cut(it);
      const agentAdmin = user("member", { id: AGENT_ADMIN });
      const read = async () => [
        (await it.service.getAgentApp(agentAdmin, AGENT)).slack_app?.uncertain,
        (await it.service.listMadeApps(user("owner"), WORKSPACE)).items[0]
          ?.slack_app.uncertain,
      ];
      it.advance(SLACK_APP_CREATE_STALE_MS);
      expect(await read()).toEqual([undefined, undefined]);
      it.advance(1);
      expect(await read()).toEqual([true, true]);

      const again = (caller: Caller) =>
        it.service.createAgentApp(caller, AGENT, { replace_uncertain: true });
      const asked = it.creates();
      expect((await refusal(again(agentAdmin))).code).toBe("FORBIDDEN");
      expect(it.creates()).toBe(asked);
      expect(await read()).toEqual([true, true]);
      expect((await again(user("owner"))).slack_app.state).toBe("created");
      expect(await read()).toEqual([undefined, undefined]);
      // Not a second one from a second click.
      expect((await again(user("owner"))).created).toBe(false);
    },
  );

  test("an app that cannot be recorded is taken out of Slack, so the next creation leaves one", async () => {
    const { service, apps, slack } = await setup();
    apps.faults.finishCreate = 3;
    const create = () =>
      service.createAgentApp(user("owner"), AGENT, {
        replace_uncertain: false,
      });
    expect((await refusal(create())).code).toBe("BACKEND_UNAVAILABLE");
    expect([...slack.state.apps.keys()]).toEqual([]);
    expect(apps.cleanups.size).toBe(0);
    expect((await create()).slack_app.app_id).toBe("A0FAKE2");
    expect([...slack.state.apps.keys()]).toEqual(["A0FAKE2"]);
  });

  test("an app whose secrets the key service cannot seal is taken out of Slack, and the key service is named", async () => {
    const { service, apps, slack } = await setup();
    apps.store.finishCreate = () =>
      Promise.reject(new KeyServiceError("key_disabled"));
    const failed = await service
      .createAgentApp(user("owner"), AGENT, { replace_uncertain: false })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failed).toBeInstanceOf(KeyServiceError);
    expect([...slack.state.apps.keys()]).toEqual([]);
  });

  test("an app that cannot be recorded with the database away is still taken out of Slack, and its row stays uncertain", async () => {
    const { service, apps, slack, advance } = await setup();
    apps.faults.finishCreate = 3;
    apps.store.bookUnkeptApp = () => Promise.reject(new Error("no database"));
    const create = () =>
      service.createAgentApp(user("owner"), AGENT, {
        replace_uncertain: false,
      });
    expect((await refusal(create())).code).toBe("BACKEND_UNAVAILABLE");
    expect([...slack.state.apps.keys()]).toEqual([]);
    advance(SLACK_APP_CREATE_STALE_MS + 1);
    expect(await refusal(create())).toMatchObject({
      code: "SLACK_APP_CREATING",
      details: { uncertain: true },
    });
  });

  test("an app whose creation was recorded after all is kept", async () => {
    const { service, apps, slack } = await setup();
    // The commits land, their answers do not.
    const finish = apps.store.finishCreate;
    apps.store.finishCreate = async (input) => {
      await finish(input);
      throw new Error("connection lost");
    };
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(made.slack_app).toMatchObject({
      state: "created",
      app_id: "A0FAKE1",
    });
    expect([...slack.state.apps.keys()]).toEqual(["A0FAKE1"]);
  });

  test("an app the cleanup could not take out of Slack is listed for the owners until they check it again", async () => {
    const { service, slack } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    const id = made.slack_app.id;
    slack.state.next.delete = () =>
      Promise.reject(
        new SlackApiError("apps.manifest.delete", "no_permission", true),
      );
    const left = async () =>
      (await service.listMadeApps(user("owner"), WORKSPACE)).left_in_slack?.map(
        (item) => item.slack_app.id,
      );
    expect(await left()).toEqual([]);
    expect(
      (await service.deleteApp(user("owner"), WORKSPACE, id)).slack_cleanup,
    ).toMatchObject({ outcome: "failed", retrying: false });
    expect(await left()).toEqual([id]);
    for (const caller of [
      user("member", { id: AGENT_ADMIN }),
      user("owner", { surface: "api" }),
    ]) {
      expect(
        (await refusal(service.recheckDeletedApp(caller, WORKSPACE, id))).code,
      ).toBe("FORBIDDEN");
    }
    expect(await left()).toEqual([id]);
    const recheck = () =>
      service.recheckDeletedApp(user("owner"), WORKSPACE, id);
    expect((await recheck()).slack_cleanup).toMatchObject({ outcome: "done" });
    expect(await left()).toEqual([]);
    // A second click finds nothing left to do.
    expect((await recheck()).slack_cleanup).toBeNull();
  });

  test("an owner's check finishes a delete an earlier release left cut short", async () => {
    const { service, slack, apps } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    const id = made.slack_app.id;
    const row = apps.rows.get(id);
    if (row === undefined) throw new Error("no row");
    row.state = "deleting";
    const listed = async () => {
      const { items, left_in_slack } = await service.listMadeApps(
        user("owner"),
        WORKSPACE,
      );
      return [items, left_in_slack ?? []].map((list) => list.length);
    };
    expect(await listed()).toEqual([0, 1]);
    const checked = await service.recheckDeletedApp(
      user("owner"),
      WORKSPACE,
      id,
    );
    expect(checked).toMatchObject({
      slack_app: { state: "deleted" },
      slack_cleanup: { outcome: "done" },
    });
    expect(slack.state.apps.size).toBe(0);
    expect(await listed()).toEqual([0, 0]);
  });

  test("an owner's check believes another user's token that the app is out of Slack", async () => {
    const { service, slack, tokenStore } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    slack.state.userId = "U0SECOND";
    const meta = tokenStore.meta.get(WORKSPACE);
    if (meta) meta.accessExpiresAt = new Date(0);
    // As Slack answers for an app deleted by hand.
    slack.state.apps.clear();
    slack.api.deleteApp = () =>
      Promise.reject(
        new SlackApiError("apps.manifest.delete", "no_permission", true),
      );
    const id = made.slack_app.id;
    expect(
      (await service.deleteApp(user("owner"), WORKSPACE, id)).slack_cleanup,
    ).toMatchObject({ outcome: "failed", retrying: false });
    expect(
      (await service.recheckDeletedApp(user("owner"), WORKSPACE, id))
        .slack_cleanup,
    ).toMatchObject({ outcome: "done" });
  });

  test("Slack refusing the manifest marks the row failed so a retry can create", async () => {
    const { service, slack, apps } = await setup();
    slack.state.next.create = async () => {
      throw new SlackApiError("apps.manifest.create", "invalid_manifest", true);
    };
    expect(
      await refusal(
        service.createAgentApp(user("owner"), AGENT, {
          replace_uncertain: false,
        }),
      ),
    ).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: {
        reason_code: "slack_refused",
        slack_error: "invalid_manifest",
      },
    });
    expect([...apps.rows.values()].map((row) => row.state)).toEqual(["failed"]);
    const out = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(out.created).toBe(true);
  });

  test("a refused manifest logs Slack's error detail, not only the code", async () => {
    const lines: { message: string; fields?: Record<string, unknown> }[] = [];
    const { service, slack } = await setup({
      logger: {
        warn: (message, fields) =>
          lines.push({ message, ...(fields ? { fields } : {}) }),
      },
    });
    slack.state.next.create = async () => {
      throw new SlackApiError(
        "apps.manifest.create",
        "invalid_manifest",
        true,
        {
          httpStatus: 200,
          details: [
            "/features/agent_view/agent_description: The description cannot be empty",
          ],
        },
      );
    };
    await refusal(
      service.createAgentApp(user("owner"), AGENT, {
        replace_uncertain: false,
      }),
    );
    expect(lines).toEqual([
      {
        message: "Slack refused the app manifest",
        fields: {
          method: "apps.manifest.create",
          slack_error: "invalid_manifest",
          http_status: 200,
          details: [
            "/features/agent_view/agent_description: The description cannot be empty",
          ],
        },
      },
    ]);
  });

  test("an agent without an active release is refused before Slack is asked", async () => {
    const { service, creates } = await setup();
    expect(
      (
        await refusal(
          service.createAgentApp(user("owner"), IDLE_AGENT, {
            replace_uncertain: false,
          }),
        )
      ).code,
    ).toBe("AGENT_NOT_ACTIVE");
    expect(creates()).toBe(0);
  });

  test("a member who is not the agent's manager, and any API caller, are refused", async () => {
    const { service, creates } = await setup();
    expect(
      (
        await refusal(
          service.createAgentApp(user("member"), AGENT, {
            replace_uncertain: false,
          }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        service.createAgentApp(user("owner", { surface: "api" }), AGENT, {
          replace_uncertain: false,
        }),
      ),
    ).toEqual({
      code: "FORBIDDEN",
      details: { reason_code: "web_session_required" },
    });
    expect(creates()).toBe(0);
  });

  test("without the console origin no app is made", async () => {
    const { service, creates } = await setup({ consoleOrigin: null });
    expect(
      await refusal(
        service.createAgentApp(user("owner"), AGENT, {
          replace_uncertain: false,
        }),
      ),
    ).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "console_origin_unset" },
    });
    expect(creates()).toBe(0);
  });

  test("a new issuer of the config token is warned about at creation", async () => {
    const { service, slack, tokenStore } = await setup();
    const first = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(first.warnings).toEqual([]);
    slack.state.userId = "U0SECOND";
    const meta = tokenStore.meta.get(WORKSPACE);
    if (meta) meta.accessExpiresAt = new Date(0);
    await service.deleteApp(user("owner"), WORKSPACE, first.slack_app.id);
    const out = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(out.slack_app.created_by_token_user).toBe("U0SECOND");
    expect(out.warnings).toEqual([
      {
        code: "config_token_issuer_changed",
        previous_user_id: "U0ISSUER",
        user_id: "U0SECOND",
      },
    ]);
  });

  test("an agent whose release needs a repository is warned about, and still connects", async () => {
    const asked: string[] = [];
    const { service } = await setup({
      activeReleaseWarning: async (workspaceId, agentId) => {
        asked.push(`${workspaceId}/${agentId}`);
        return agentId === AGENT
          ? { code: "repository_required", settings_id: "rel-1" }
          : null;
      },
    });
    const warning = {
      code: "repository_required",
      settings_id: "rel-1",
    } as const;
    expect((await service.getAgentApp(user("owner"), AGENT)).warnings).toEqual([
      warning,
    ]);
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(made.created).toBe(true);
    expect(made.warnings).toEqual([warning]);
    const again = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(again).toMatchObject({ created: false, warnings: [warning] });
    expect(new Set(asked)).toEqual(new Set([`${WORKSPACE}/${AGENT}`]));
  });

  test("without a release that needs a repository there is no warning", async () => {
    const { service } = await setup({
      activeReleaseWarning: async () => null,
    });
    expect((await service.getAgentApp(user("owner"), AGENT)).warnings).toEqual(
      [],
    );
  });

  test("the memory store lists the link app first by kind, even beside an agent app whose agent is gone", async () => {
    const agents = new Map([
      [
        AGENT,
        {
          id: AGENT,
          workspaceId: WORKSPACE,
          name: "Release notes",
          slug: "release-notes",
          role: "Writes the release notes",
          active: true,
        },
      ],
    ]);
    const apps = createMemorySlackAppStore({
      secrets: createMemorySecretStore(),
      agents,
      workspaces: new Map([[WORKSPACE, "Acme"]]),
    });
    const begin = {
      workspaceId: WORKSPACE,
      actor: null,
      redirectUrl: `${ORIGIN}/callback`,
      staleBefore: new Date(0),
      replaceUncertain: false,
    };
    await apps.store.beginAgentApp({
      ...begin,
      agentId: AGENT,
      newId: crypto.randomUUID(),
    });
    await apps.store.beginLinkApp({ ...begin, newId: crypto.randomUUID() });
    agents.delete(AGENT);

    const made = await apps.store.listMade(WORKSPACE);
    expect(made.map((item) => [item.app.kind, item.agent])).toEqual([
      ["link", null],
      ["agent", null],
    ]);
  });

  test("owners list the apps the console made, from the console only", async () => {
    const { service } = await setup();
    expect(await service.listMadeApps(user("owner"), WORKSPACE)).toEqual({
      items: [],
      left_in_slack: [],
    });
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    const listed = await service.listMadeApps(user("owner"), WORKSPACE);
    expect(listed.items).toEqual([
      {
        slack_app: made.slack_app,
        agent: {
          id: AGENT,
          name: "Release notes",
          slug: "release-notes",
          installed: false,
          deleted: false,
        },
      },
    ]);
    expect(
      (
        await refusal(
          service.listMadeApps(user("member", { id: AGENT_ADMIN }), WORKSPACE),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect(
      await refusal(
        service.listMadeApps(user("owner", { surface: "api" }), WORKSPACE),
      ),
    ).toEqual({
      code: "FORBIDDEN",
      details: { reason_code: "web_session_required" },
    });
    expect(
      (await refusal(service.listMadeApps(user("owner"), crypto.randomUUID())))
        .code,
    ).toBe("NOT_FOUND");
  });

  test("delete goes to Slack only for the workspace's own app", async () => {
    const { service, slack } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    expect(
      (
        await refusal(
          service.deleteApp(user("owner"), WORKSPACE, crypto.randomUUID()),
        )
      ).code,
    ).toBe("NOT_FOUND");
    expect(
      slack.state.calls.filter((c) => c.method === "apps.manifest.delete"),
    ).toEqual([]);
    const deleted = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(deleted.slack_app).toMatchObject({
      state: "deleted",
      secrets: { slack_signing_secret: { configured: false } },
    });
    expect(
      slack.state.calls.filter((c) => c.method === "apps.manifest.delete"),
    ).toEqual([{ method: "apps.manifest.delete", appId: "A0FAKE1" }]);
  });

  test("delete settles when Slack answers no_permission for an app that is already gone", async () => {
    const { service, slack } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    slack.api.deleteApp = async () => {
      throw new SlackApiError("apps.manifest.delete", "no_permission", true);
    };
    let exports = 0;
    slack.api.exportApp = async () => {
      exports += 1;
      throw new SlackApiError("apps.manifest.export", "app_not_found", true);
    };
    const deleted = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(deleted.slack_app.state).toBe("deleted");
    expect(exports).toBe(1);
  });

  test("delete stands on no_permission when another user's token holds the workspace, naming the step", async () => {
    const { service, slack, tokenStore } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    slack.state.userId = "U0SECOND";
    const meta = tokenStore.meta.get(WORKSPACE);
    if (meta) meta.accessExpiresAt = new Date(0);
    let exports = 0;
    slack.api.deleteApp = async () => {
      throw new SlackApiError("apps.manifest.delete", "no_permission", true);
    };
    slack.api.exportApp = async () => {
      exports += 1;
      throw new SlackApiError("apps.manifest.export", "app_not_found", true);
    };
    const deleted = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(deleted.slack_app.state).toBe("deleted");
    expect(deleted.slack_cleanup).toMatchObject({
      outcome: "failed",
      failed_steps: ["apps.manifest.delete"],
    });
    expect(exports).toBe(0);
  });

  test("delete stands on no_permission while the app still exists in Slack, and is not tried again", async () => {
    const { service, slack, apps } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    let deletes = 0;
    slack.api.deleteApp = async () => {
      deletes += 1;
      throw new SlackApiError("apps.manifest.delete", "no_permission", true);
    };
    const deleted = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(deleted.slack_app.state).toBe("deleted");
    expect(deleted.slack_cleanup?.outcome).toBe("failed");
    expect(deleted.slack_cleanup?.message).toContain("api.slack.com/apps");
    expect([...apps.deleteReceipts.values()]).toEqual([deleted.slack_cleanup]);
    // A second delete finds it deleted and asks Slack nothing.
    const again = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(again.slack_cleanup).toBeNull();
    expect(deletes).toBe(1);
  });

  test.each([
    [
      "answers another code",
      new SlackApiError("apps.manifest.export", "no_permission", true),
    ],
    [
      "gets no answer",
      new SlackApiError("apps.manifest.export", "timeout", false),
    ],
  ])(
    "delete stands on no_permission when export %s",
    async (_name, probeError) => {
      const { service, slack } = await setup();
      const made = await service.createAgentApp(user("owner"), AGENT, {
        replace_uncertain: false,
      });
      slack.api.deleteApp = async () => {
        throw new SlackApiError("apps.manifest.delete", "no_permission", true);
      };
      slack.api.exportApp = async () => {
        throw probeError;
      };
      const deleted = await service.deleteApp(
        user("owner"),
        WORKSPACE,
        made.slack_app.id,
      );
      expect(deleted.slack_app.state).toBe("deleted");
      expect(deleted.slack_cleanup?.failed_steps).toEqual([
        "apps.manifest.delete",
      ]);
    },
  );

  test("delete closes Werft's side before Slack, revokes the bot token once and records how it went", async () => {
    const { service, slack, apps, secrets } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    secrets.write(
      {
        workspaceId: WORKSPACE,
        owner: { kind: "slack_app", id: made.slack_app.id },
        purpose: "slack_bot_token",
      },
      `bot-${crypto.randomUUID()}`,
    );
    const seen: string[] = [];
    slack.api.revokeBotToken = async () => {
      seen.push(
        `auth.revoke:${(await service.getAgentApp(user("owner"), AGENT)).slack_app === null ? "closed" : "open"}`,
      );
      throw new SlackApiError("auth.revoke", "timeout", false);
    };
    const deleted = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(seen).toEqual(["auth.revoke:closed"]);
    expect(deleted.slack_app.state).toBe("deleted");
    expect(deleted.slack_cleanup).toEqual({
      outcome: "failed",
      failed_steps: ["auth.revoke"],
      message: expect.stringContaining("tries again on its own"),
      bot_token_unreadable: false,
      retrying: true,
    });
    expect(deleted.slack_cleanup?.message).not.toContain("revoke it yourself");
    expect([...apps.deleteReceipts.values()]).toEqual([deleted.slack_cleanup]);
    expect(
      slack.state.calls.filter((c) => c.method === "apps.manifest.delete"),
    ).toHaveLength(1);
  });

  test("a bot token that does not open finishes the delete unrevoked and says to revoke it in Slack", async () => {
    const { service, slack, apps, secrets } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    secrets.write(
      {
        workspaceId: WORKSPACE,
        owner: { kind: "slack_app", id: made.slack_app.id },
        purpose: "slack_bot_token",
      },
      `bot-${crypto.randomUUID()}`,
    );
    apps.faults.botTokenSealedElsewhere = true;
    let revokes = 0;
    slack.api.revokeBotToken = async () => {
      revokes += 1;
    };
    const deleted = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(deleted.slack_app.state).toBe("deleted");
    expect(revokes).toBe(0);
    expect(deleted.slack_cleanup).toEqual({
      outcome: "failed",
      failed_steps: ["auth.revoke"],
      message: expect.stringContaining("the stored value is damaged"),
      bot_token_unreadable: true,
      retrying: false,
    });
    expect([...apps.deleteReceipts.values()]).toEqual([deleted.slack_cleanup]);
    expect(
      slack.state.calls.filter((c) => c.method === "apps.manifest.delete"),
    ).toHaveLength(1);
    // Listed until an owner has seen to it.
    expect([...apps.cleanups.values()]).toMatchObject([{ nextAt: null }]);
    expect(
      (
        await service.recheckDeletedApp(
          user("owner"),
          WORKSPACE,
          made.slack_app.id,
        )
      ).slack_cleanup,
    ).toMatchObject({ outcome: "done" });
  });

  test("a bot token Slack already revoked counts as done", async () => {
    const { service, slack, secrets } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    secrets.write(
      {
        workspaceId: WORKSPACE,
        owner: { kind: "slack_app", id: made.slack_app.id },
        purpose: "slack_bot_token",
      },
      `bot-${crypto.randomUUID()}`,
    );
    slack.state.next.revoke = async () => {
      throw new SlackApiError("auth.revoke", "token_revoked", true);
    };
    const deleted = await service.deleteApp(
      user("owner"),
      WORKSPACE,
      made.slack_app.id,
    );
    expect(deleted.slack_cleanup).toEqual({
      outcome: "done",
      failed_steps: [],
      message: null,
      bot_token_unreadable: false,
      retrying: false,
    });
  });

  test("a manifest update reads the app id from the workspace's own rows", async () => {
    const { service, slack } = await setup();
    const made = await service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    for (const [workspaceId, slackAppId] of [
      [WORKSPACE, crypto.randomUUID()],
      ["019a0000-0000-7000-8000-0000000000f9", made.slack_app.id],
    ] as const)
      expect(
        await refusal(
          service.updateAgentAppManifest(workspaceId, slackAppId, SAME_URL),
        ),
      ).toMatchObject({ code: "NOT_FOUND" });
    await service.updateAgentAppManifest(
      WORKSPACE,
      made.slack_app.id,
      SAME_URL,
    );
    expect(
      slack.state.calls.filter((c) => c.method === "apps.manifest.update"),
    ).toEqual([{ method: "apps.manifest.update", appId: "A0FAKE1" }]);
  });
});

describe("sending the events address after it changed", () => {
  const OLD = "https://old.example.test";
  const NEW = "https://new.example.test/in";

  /** An app made under OLD; `base.url` is what the address reads now. */
  async function madeApp() {
    const base = { eventsPublicUrl: OLD };
    const ctx = await setup(base);
    await ctx.service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    const read = await ctx.service.recheckAgentAppEvents(user("owner"), AGENT);
    const slackAppId = read.slack_app?.id;
    const appId = read.slack_app?.app_id;
    if (!slackAppId || !appId) throw new Error("the app was not made");
    const requestUrl = () =>
      (
        manifestOf(ctx.slack, appId).settings as {
          event_subscriptions?: { request_url?: string };
        }
      ).event_subscriptions?.request_url;
    const sync = async () =>
      (await ctx.service.getAgentApp(user("owner"), AGENT)).manifest_sync;
    return { ...ctx, base, slackAppId, appId, requestUrl, sync };
  }

  test("every created agent app is sent the address in effect", async () => {
    const { service, base, slackAppId, requestUrl, sync } = await madeApp();
    expect(requestUrl()).toBe(`${OLD}/v1/slack/events/${AGENT}`);
    base.eventsPublicUrl = NEW;
    expect(await service.resendAgentAppEvents()).toEqual([
      {
        slack_app_id: slackAppId,
        agent_id: AGENT,
        name: "Release notes",
        outcome: "updated",
        reinstall_required: false,
      },
    ]);
    expect(requestUrl()).toBe(`${NEW}/v1/slack/events/${AGENT}`);
    expect((await sync())?.error).toBeNull();
  });

  test("a refused app is listed with the reason its manifest_sync records, and a retry by id sends it", async () => {
    const { service, slack, base, slackAppId, requestUrl, sync } =
      await madeApp();
    base.eventsPublicUrl = NEW;
    const update = slack.api.updateApp;
    slack.api.updateApp = async () => {
      throw new SlackApiError("apps.manifest.update", "invalid_manifest", true);
    };
    expect(await service.resendAgentAppEvents()).toEqual([
      {
        slack_app_id: slackAppId,
        agent_id: AGENT,
        name: "Release notes",
        outcome: "failed",
        reason_code: "slack_refused",
      },
    ]);
    expect((await sync())?.error).toBe("slack_refused");
    slack.api.updateApp = update;
    expect(
      (await service.resendAgentAppEvents([slackAppId])).map((u) => u.outcome),
    ).toEqual(["updated"]);
    expect(requestUrl()).toBe(`${NEW}/v1/slack/events/${AGENT}`);
    expect((await sync())?.error).toBeNull();
  });

  test.each([
    [
      "a lost answer",
      () => new SlackApiError("apps.manifest.update", "timeout", false),
      "no_answer",
    ],
    [
      "a rate limit, not waited out",
      () => new SlackRateLimitedError("apps.manifest.update", 30),
      "slack_refused",
    ],
  ] as const)("%s is listed failed", async (_, error, reason) => {
    const waits: number[] = [];
    const base = { eventsPublicUrl: OLD };
    const ctx = await setup({
      ...base,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await ctx.service.createAgentApp(user("owner"), AGENT, {
      replace_uncertain: false,
    });
    ctx.slack.api.updateApp = async () => {
      throw error();
    };
    const [update] = await ctx.service.resendAgentAppEvents();
    expect(update).toMatchObject({ outcome: "failed", reason_code: reason });
    expect(waits).toEqual([]);
  });

  test("without an active config token nothing is sent", async () => {
    const { service, slack, base, tokenStore, sync } = await madeApp();
    base.eventsPublicUrl = NEW;
    await tokenStore.store.invalidate(WORKSPACE, null);
    const sent = slack.state.calls.length;
    const [update] = await service.resendAgentAppEvents();
    expect(update).toMatchObject({
      outcome: "failed",
      reason_code: "config_token_inactive",
    });
    expect(
      slack.state.calls
        .slice(sent)
        .filter((call) => call.method === "apps.manifest.update"),
    ).toEqual([]);
    expect((await sync())?.error).toBe("config_token_inactive");
  });

  test("an address saved while a send was in flight is sent after it", async () => {
    const { service, slack, base, requestUrl } = await madeApp();
    base.eventsPublicUrl = NEW;
    const update = slack.api.updateApp;
    let sends = 0;
    slack.api.updateApp = async (...args) => {
      sends += 1;
      if (sends === 1) base.eventsPublicUrl = "https://later.example.test";
      return update(...args);
    };
    const [result] = await service.resendAgentAppEvents();
    expect(result?.outcome).toBe("updated");
    expect(sends).toBe(2);
    expect(requestUrl()).toBe(
      `https://later.example.test/v1/slack/events/${AGENT}`,
    );
  });

  test("an app Slack has not answered when the wait ends is answered sending, and records its outcome after", async () => {
    const { service, slack, base, slackAppId, requestUrl, sync } =
      await madeApp();
    base.eventsPublicUrl = NEW;
    const update = slack.api.updateApp;
    let answer = () => {};
    slack.api.updateApp = async (...args) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return update(...args);
    };
    expect(await service.resendAgentAppEvents(undefined, 5)).toEqual([
      {
        slack_app_id: slackAppId,
        agent_id: AGENT,
        name: "Release notes",
        outcome: "sending",
      },
    ]);
    answer();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(requestUrl()).toBe(`${NEW}/v1/slack/events/${AGENT}`);
    expect((await sync())?.error).toBeNull();
  });

  test("an agent read slower than the wait is inside it: the app is answered sending without its name", async () => {
    const { service, apps, base, slackAppId, requestUrl } = await madeApp();
    base.eventsPublicUrl = NEW;
    const manifestAgent = apps.store.manifestAgent;
    let answer = () => {};
    apps.store.manifestAgent = async (...args) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return manifestAgent(...args);
    };
    const started = Date.now();
    expect(await service.resendAgentAppEvents(undefined, 5)).toEqual([
      {
        slack_app_id: slackAppId,
        agent_id: AGENT,
        name: null,
        outcome: "sending",
      },
    ]);
    expect(Date.now() - started).toBeLessThan(1_000);
    apps.store.manifestAgent = manifestAgent;
    answer();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(requestUrl()).toBe(`${NEW}/v1/slack/events/${AGENT}`);
  });

  test("an id that is no created agent app answers not_found", async () => {
    const { service } = await madeApp();
    const unknown = "019a0000-0000-7000-8000-0000000000b9";
    expect(await service.resendAgentAppEvents([unknown])).toEqual([
      {
        slack_app_id: unknown,
        agent_id: null,
        name: null,
        outcome: "failed",
        reason_code: "not_found",
      },
    ]);
    const ctx = await setup();
    const off = createSlackAppService({
      authorization: createAuthorizationPolicy({ agents: agentAuthority }),
      apps: null,
      tokens: null,
      api: ctx.slack.api,
      consoleOrigin: ORIGIN,
    });
    expect(await off.resendAgentAppEvents()).toEqual([]);
    expect(
      (await off.resendAgentAppEvents([unknown])).map((u) => u.outcome),
    ).toEqual(["failed"]);
  });
});
