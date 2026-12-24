import { describe, expect, test } from "bun:test";
import { BOT_SCOPES, SLACK_AGENT_BOT_EVENTS } from "@werft-ai/contracts";
import {
  AGENT_DESCRIPTION_FALLBACK,
  agentManifestDrift,
  buildAgentAppManifest,
  buildLinkAppManifest,
  LINK_APP_COPY,
  slackAppRedirectUrl,
  slackAuthorizeUrl,
  slackLinkRedirectUrl,
  slackSystemAuthorizeUrl,
  slackSystemInstallRedirectUrl,
} from "./slack-manifest.ts";

const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const REDIRECT = `https://console.example.ts.net/agents/${AGENT}/slack/callback`;

describe("agent app manifest", () => {
  test("the bot scopes are exactly these: adding one grants Slack authority", () => {
    expect([...BOT_SCOPES]).toEqual([
      "assistant:write",
      "app_mentions:read",
      "chat:write",
      "chat:write.customize",
      "im:history",
      "channels:history",
      "groups:history",
      "channels:read",
      "groups:read",
      "users:read",
      "channels:join",
      "groups:write",
      "reactions:write",
      "im:write",
    ]);
  });

  test("the app reacts but reads no one's reactions: no reactions:read, no reaction events", () => {
    const manifest = buildAgentAppManifest({
      name: "a",
      botName: "a",
      description: "a",
      redirectUrl: REDIRECT,
      eventsUrl: `https://agents.example.ts.net/v1/slack/events/${AGENT}`,
    });
    const bot: readonly string[] = manifest.oauth_config.scopes.bot;
    expect(bot).toContain("reactions:write");
    expect(bot).not.toContain("reactions:read");
    const events: readonly string[] =
      manifest.settings.event_subscriptions?.bot_events ?? [];
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event).not.toMatch(/^reaction_/);
  });

  test("Finalize subscribes to these events, the bot's join and leave, the channel's archive, rename and delete, its sharing with another organization, the Home tab opening and people's kinds changing included", () => {
    expect([...SLACK_AGENT_BOT_EVENTS]).toEqual([
      "app_mention",
      "message.im",
      "message.channels",
      "message.groups",
      "member_joined_channel",
      "member_left_channel",
      "channel_left",
      "group_left",
      "channel_archive",
      "channel_unarchive",
      "group_archive",
      "group_unarchive",
      "channel_rename",
      "group_rename",
      "channel_deleted",
      "group_deleted",
      "channel_shared",
      "channel_unshared",
      "app_home_opened",
      "user_change",
      "team_join",
      "app_uninstalled",
      "tokens_revoked",
    ]);
  });

  test("a DM is heard by message.im alone: the app subscribes to no assistant thread event", () => {
    const manifest = buildAgentAppManifest({
      name: "a",
      botName: "a",
      description: "a",
      redirectUrl: REDIRECT,
      eventsUrl: `https://agents.example.ts.net/v1/slack/events/${AGENT}`,
    });
    const events: readonly string[] =
      manifest.settings.event_subscriptions?.bot_events ?? [];
    expect(events).toContain("message.im");
    for (const event of events) expect(event).not.toMatch(/^assistant_thread_/);
  });

  test("the creation manifest, whole", () => {
    expect(
      buildAgentAppManifest({
        name: "Release notes",
        botName: "release-notes",
        description: "Writes the release notes",
        redirectUrl: REDIRECT,
      }),
    ).toEqual({
      display_information: { name: "Release notes" },
      features: {
        app_home: {
          home_tab_enabled: true,
          messages_tab_enabled: true,
          messages_tab_read_only_enabled: false,
        },
        bot_user: { display_name: "release-notes", always_online: true },
        agent_view: { agent_description: "Writes the release notes" },
      },
      oauth_config: {
        redirect_urls: [REDIRECT],
        scopes: { bot: [...BOT_SCOPES] },
      },
      settings: {
        org_deploy_enabled: false,
        socket_mode_enabled: false,
        token_rotation_enabled: false,
      },
    });
  });

  test("creation has no event_subscriptions key at all and no user scopes", () => {
    const manifest = buildAgentAppManifest({
      name: "a",
      botName: "a",
      description: "a",
      redirectUrl: REDIRECT,
    });
    expect(Object.keys(manifest.settings)).not.toContain("event_subscriptions");
    expect(Object.keys(manifest.settings)).not.toContain("interactivity");
    expect(Object.keys(manifest.oauth_config.scopes)).toEqual(["bot"]);
  });

  test("the full update manifest carries the events route and the Finalize list", () => {
    const manifest = buildAgentAppManifest({
      name: "a",
      botName: "a",
      description: "a",
      redirectUrl: REDIRECT,
      eventsUrl: `https://agents.example.ts.net/v1/slack/events/${AGENT}`,
    });
    expect(manifest.settings).toMatchObject({
      event_subscriptions: {
        request_url: `https://agents.example.ts.net/v1/slack/events/${AGENT}`,
        bot_events: [...SLACK_AGENT_BOT_EVENTS],
      },
      interactivity: {
        is_enabled: true,
        request_url: `https://agents.example.ts.net/v1/slack/interactions/${AGENT}`,
      },
    });
  });

  test("names and the description are clipped to Slack's limits", () => {
    const manifest = buildAgentAppManifest({
      name: "가".repeat(50),
      botName: "b".repeat(100),
      description: "d".repeat(400),
      redirectUrl: REDIRECT,
    });
    expect([...manifest.display_information.name]).toHaveLength(35);
    expect(manifest.features.bot_user.display_name).toHaveLength(80);
    expect(manifest.features.agent_view.agent_description).toHaveLength(300);
  });

  test("an empty description never reaches Slack, which rejects it as invalid_manifest", () => {
    for (const description of ["", "   \n"]) {
      const manifest = buildAgentAppManifest({
        name: "Release notes",
        botName: "release-notes",
        description,
        redirectUrl: REDIRECT,
      });
      expect(manifest.features.agent_view.agent_description).toBe(
        AGENT_DESCRIPTION_FALLBACK,
      );
    }
    expect(AGENT_DESCRIPTION_FALLBACK.trim()).not.toBe("");
  });

  test("the redirect is the console's callback page for the agent", () => {
    expect(
      slackAppRedirectUrl(
        "https://console.example.ts.net",
        AGENT.toUpperCase(),
      ),
    ).toBe(REDIRECT);
  });

  test("the authorize URL asks for the bot scopes and no user scopes", () => {
    const url = new URL(
      slackAuthorizeUrl({ clientId: "1000.1", redirectUrl: REDIRECT }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://slack.com/oauth/v2/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "1000.1",
      scope: BOT_SCOPES.join(","),
      redirect_uri: REDIRECT,
    });
  });
});

describe("link app manifest", () => {
  const LINK_REDIRECT =
    "https://console.example.ts.net/settings/linked-accounts/slack";

  test("the redirect is the console's linked-accounts page", () => {
    expect(slackLinkRedirectUrl("https://console.example.ts.net")).toBe(
      LINK_REDIRECT,
    );
  });

  const INSTALL_REDIRECT =
    "https://console.example.ts.net/settings/workspace/integrations/slack/callback";

  test("the whole manifest: it writes under a name, reads nothing, and its message box is closed", () => {
    expect(
      buildLinkAppManifest({
        workspaceName: "한빛랩",
        workspaceSlug: "hanbit-lab",
        redirectUrl: LINK_REDIRECT,
      }),
    ).toEqual({
      display_information: {
        name: "Werft · 한빛랩",
        description: LINK_APP_COPY.description,
      },
      features: {
        app_home: {
          home_tab_enabled: false,
          messages_tab_enabled: true,
          messages_tab_read_only_enabled: true,
        },
        // Slack takes no Korean in a bot's name.
        bot_user: { display_name: "Werft (hanbit-lab)", always_online: false },
      },
      oauth_config: {
        redirect_urls: [LINK_REDIRECT, INSTALL_REDIRECT],
        scopes: {
          user: ["openid", "profile"],
          bot: ["chat:write", "chat:write.customize"],
        },
      },
      // No event subscription and no interactivity.
      settings: {
        org_deploy_enabled: false,
        socket_mode_enabled: false,
        token_rotation_enabled: false,
      },
    });
  });

  test("the words are these, under review as one constant", () => {
    expect(LINK_APP_COPY).toEqual({
      namePrefix: "Werft · ",
      description: "Werft의 보안 알림을 보내고 Slack 계정을 연결합니다.",
    });
  });

  test("a long workspace name is cut to Slack's 35 with the cut shown, and the longest address fits the bot's name", () => {
    const slug = "a".repeat(64);
    const manifest = buildLinkAppManifest({
      workspaceName: "Department of Very Long Workspace Names 한국어",
      workspaceSlug: slug,
      redirectUrl: LINK_REDIRECT,
    });
    expect(manifest.display_information.name).toBe(
      "Werft · Department of Very Long Wo…",
    );
    expect([...manifest.display_information.name]).toHaveLength(35);
    expect(manifest.features.bot_user.display_name).toBe(`Werft (${slug})`);
  });

  test("the install asks for the bot scopes alone, back at its own callback", () => {
    const url = new URL(
      slackSystemAuthorizeUrl({
        clientId: "1.own",
        redirectUrl: slackSystemInstallRedirectUrl(LINK_REDIRECT),
        state: "one-time",
      }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "1.own",
      scope: "chat:write,chat:write.customize",
      redirect_uri: INSTALL_REDIRECT,
      state: "one-time",
    });
  });
});

describe("how an exported agent app manifest differs from this build's", () => {
  const built = () =>
    buildAgentAppManifest({
      name: "Release notes",
      botName: "release-notes",
      description: "Writes the release notes",
      redirectUrl: REDIRECT,
      eventsUrl: `https://events.example.test/v1/slack/events/${AGENT}`,
    });
  // As Slack exports it: plain strings, which may name what this build does not.
  const loose = () =>
    structuredClone(built()) as {
      oauth_config: { scopes: { bot: string[] } };
      settings: { event_subscriptions: { bot_events: string[] } };
    };

  test("the manifest this build sends is current, in any order", () => {
    const manifest = built();
    expect(agentManifestDrift(manifest)).toBe("current");
    manifest.settings.event_subscriptions?.bot_events.reverse();
    manifest.oauth_config.scopes.bot.reverse();
    expect(agentManifestDrift(manifest)).toBe("current");
  });

  test("an event more or fewer is an events-only change", () => {
    const fewer = built();
    fewer.settings.event_subscriptions?.bot_events.pop();
    expect(agentManifestDrift(fewer)).toBe("events");
    const more = loose();
    more.settings.event_subscriptions.bot_events.push("reaction_added");
    expect(agentManifestDrift(more)).toBe("events");
  });

  test("a scope more or fewer is never sent on its own, events changed or not", () => {
    const fewer = built();
    fewer.oauth_config.scopes.bot.pop();
    fewer.settings.event_subscriptions?.bot_events.pop();
    expect(agentManifestDrift(fewer)).toBe("scopes");
    const more = loose();
    more.oauth_config.scopes.bot.push("reactions:read");
    expect(agentManifestDrift(more)).toBe("scopes");
  });

  test("user scopes an admin added are a scope change, events changed or not", () => {
    const withUser = loose() as ReturnType<typeof loose> & {
      oauth_config: { scopes: { user?: string[] } };
    };
    withUser.oauth_config.scopes.user = ["search:read"];
    withUser.settings.event_subscriptions.bot_events.pop();
    expect(agentManifestDrift(withUser)).toBe("scopes");
    withUser.oauth_config.scopes.user = [];
    expect(agentManifestDrift(withUser)).toBe("events");
  });

  test("an app Finalize has not subscribed, and what is no manifest, are told apart", () => {
    const { event_subscriptions: _, ...settings } = built().settings;
    expect(agentManifestDrift({ ...built(), settings })).toBe("unsubscribed");
    expect(agentManifestDrift(null)).toBe("unreadable");
    expect(
      agentManifestDrift({
        settings: { event_subscriptions: { bot_events: 1 } },
      }),
    ).toBe("unreadable");
  });
});
