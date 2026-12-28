import {
  ASSISTANT_NAMES,
  DEFAULT_USER_LOCALE,
  SLACK_FEATURES,
  SLACK_SYSTEM_BOT_SCOPES,
  type SlackAppGrant,
  type SlackAppPermissions,
  slackAppCan,
  slackAppPermissions,
  slackFeaturesOf,
  slackPermissionsOf,
  type UserLocale,
} from "@werft-ai/contracts";
import type { StarterQuestion, SurfaceLinkAppNaming } from "@werft-ai/platform";
import { z } from "zod";
import { slackAskMenuItems } from "./slack-ask-menu.ts";
import { slackNameWithin } from "./slack-sender-name.ts";

// Slack's limits on what a manifest may say about an app.
const APP_NAME_MAX = 35;
const BOT_NAME_MAX = 80;
const AGENT_DESCRIPTION_MAX = 300;

// Slack requires agent_description whenever agent_view is present and rejects
// an empty one as invalid_manifest, so the field cannot be dropped.
export const AGENT_DESCRIPTION_FALLBACK = "Werft 에이전트";

export const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";

export type AgentAppManifestInput = {
  /** The agent's name, shown as the app's. */
  name: string;
  /** The agent's slug; the assistant's app shows its name here too. */
  botName: string;
  /** The active release card's role, else the agent's description; may be empty. */
  description: string;
  /** What a new direct message offers to ask; Slack shows four at most. */
  questions?: readonly StarterQuestion[] | null | undefined;
  redirectUrl: string;
  /** What the app's menu items are named in: Slack takes one name for each. */
  language?: UserLocale | null | undefined;
  /**
   * The events route for this agent; its interactions route sits beside
   * it. Absent at creation: Slack checks the
   * URL with a challenge signed by a secret the app does not have yet, so
   * Finalize adds it once the route can answer, and with it the menu items:
   * Slack refuses `shortcuts` from an app without interactivity.
   */
  eventsUrl?: string | undefined;
  /** What the app is asked to hold; absent, what a new app is. */
  permissions?: SlackAppPermissions;
  /**
   * Whether the app shows Slack's Tasks tab, as `slackTasksTab` reads it off
   * the app: a manifest without it turns the tab back on.
   */
  tasksTab?: boolean | undefined;
};

export function slackInteractionsUrlOf(eventsUrl: string): string {
  // The route's own segment, last: a saved base's path prefix may repeat it.
  return eventsUrl.replace(
    /\/v1\/slack\/events\/([^/]+)$/,
    "/v1/slack/interactions/$1",
  );
}

const clip = (value: string, max: number) =>
  [...value].length > max ? [...value].slice(0, max).join("") : value;

const asksCodeChannels = (botScopes: readonly string[]) =>
  slackAppCan({ botScopes }, SLACK_FEATURES.code_channels);

/**
 * Always the whole manifest: `apps.manifest.update` replaces the document,
 * so the update Finalize sends must carry everything creation did. The
 * agent app has no user scopes; Sign in with Slack is the link app's.
 */
export function buildAgentAppManifest(input: AgentAppManifestInput) {
  const name = clip(input.name.trim(), APP_NAME_MAX);
  const { botScopes, botEvents } = input.permissions ?? slackAppPermissions({});
  const shortcuts =
    input.eventsUrl === undefined
      ? undefined
      : slackAskMenuItems(botScopes, input.language ?? DEFAULT_USER_LOCALE);
  return {
    display_information: { name },
    features: {
      app_home: {
        home_tab_enabled: true,
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
        ...(input.tasksTab === undefined
          ? {}
          : { agent_tasks_enabled: input.tasksTab }),
      },
      bot_user: {
        display_name: clip(input.botName, BOT_NAME_MAX),
        always_online: true,
      },
      agent_view: {
        agent_description: clip(
          input.description.trim() || AGENT_DESCRIPTION_FALLBACK,
          AGENT_DESCRIPTION_MAX,
        ),
        ...(input.questions?.length
          ? {
              suggested_prompts: input.questions.map(({ title, message }) => ({
                title,
                message,
              })),
            }
          : {}),
      },
      ...(shortcuts === undefined ? {} : { shortcuts }),
      ...(asksCodeChannels(botScopes)
        ? { code_channels: { enabled: true } }
        : {}),
    },
    oauth_config: {
      redirect_urls: [input.redirectUrl],
      scopes: { bot: botScopes },
    },
    settings: {
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
      ...(input.eventsUrl === undefined
        ? {}
        : {
            event_subscriptions: {
              request_url: input.eventsUrl,
              bot_events: botEvents,
            },
            interactivity: {
              is_enabled: true,
              request_url: slackInteractionsUrlOf(input.eventsUrl),
            },
          }),
    },
  };
}

// Only what the comparison reads; Slack's manifest says much more.
const exportedManifestSchema = z.object({
  features: z.unknown(),
  oauth_config: z
    .object({
      scopes: z
        .object({
          bot: z.array(z.string()).optional(),
          user: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .optional(),
  settings: z
    .object({
      event_subscriptions: z
        .object({ bot_events: z.array(z.string()).optional() })
        .optional(),
    })
    .optional(),
});

/**
 * How an exported agent app manifest differs from what the app may be sent
 * without a person. `settings`: an event of a feature the app already holds is
 * missing, one no feature listens to is left over, or something `build` puts
 * under `features` is not there as it says; `send` corrects them and keeps the
 * scopes as Slack has them, so no new install is needed.
 * `scopes`: a scope the app needs is not in the manifest, which only a
 * person's approval sends, or the app has user scopes an agent app never asks
 * for. `unsubscribed`: no event subscription yet, which Finalize adds.
 * `unreadable`: not a manifest this code can read.
 */
export type AgentManifestDrift =
  | { state: "current" | "scopes" | "unsubscribed" | "unreadable" }
  | { state: "settings"; send: SlackAppPermissions };

/** Whether `theirs` says all `ours` does; Slack adds fields of its own. */
function saysAll(theirs: unknown, ours: unknown): boolean {
  if (typeof ours !== "object" || ours === null) return theirs === ours;
  if (typeof theirs !== "object" || theirs === null) return false;
  if (Array.isArray(ours) && ours.length !== (theirs as unknown[]).length)
    return false;
  return Object.entries(ours).every(([key, value]) =>
    saysAll((theirs as Record<string, unknown>)[key], value),
  );
}

/** `build` makes the manifest this build would send with those permissions. */
export function agentManifestDrift(
  exported: unknown,
  app: SlackAppGrant,
  build: (
    permissions: SlackAppPermissions,
  ) => Pick<ReturnType<typeof buildAgentAppManifest>, "features">,
): AgentManifestDrift {
  const parsed = exportedManifestSchema.safeParse(exported);
  if (!parsed.success) return { state: "unreadable" };
  const subscription = parsed.data.settings?.event_subscriptions;
  if (subscription === undefined) return { state: "unsubscribed" };
  const scopes = parsed.data.oauth_config?.scopes;
  if (scopes?.user?.length) return { state: "scopes" };
  const botScopes = scopes?.bot ?? [];
  const subscribed = subscription.bot_events ?? [];
  const features = slackFeaturesOf(app);
  const known = new Set(slackPermissionsOf(() => true, features).botEvents);
  // In the manifest and granted: Slack takes the feature's events as they are.
  const held = botScopes.filter(
    (scope) => app.botScopes?.includes(scope) ?? true,
  );
  const wanted = slackPermissionsOf(
    (feature) => slackAppCan({ botScopes: held }, feature),
    features,
  ).botEvents;
  const kept = subscribed.filter((event) => known.has(event));
  const send = { botScopes, botEvents: [...new Set([...wanted, ...kept])] };
  if (
    wanted.some((event) => !subscribed.includes(event)) ||
    kept.length < subscribed.length ||
    !saysAll(parsed.data.features, build(send).features)
  ) {
    return { state: "settings", send };
  }
  return {
    state: slackAppPermissions(app).botScopes.every((scope) =>
      botScopes.includes(scope),
    )
      ? "current"
      : "scopes",
  };
}

/**
 * What an exported manifest already asks and listens to, to send it back with
 * other words and nothing for a person to approve. Null for one no manifest
 * of this build replaces unasked: unreadable, with no events yet, or with
 * user scopes.
 */
export function slackPermissionsHeld(
  exported: unknown,
): SlackAppPermissions | null {
  const { data } = exportedManifestSchema.safeParse(exported);
  const scopes = data?.oauth_config?.scopes;
  const botEvents = data?.settings?.event_subscriptions?.bot_events;
  if (scopes?.bot === undefined || botEvents === undefined) return null;
  return scopes.user?.length ? null : { botScopes: scopes.bot, botEvents };
}

const tasksTabSchema = z.object({
  features: z.object({
    app_home: z.object({ agent_tasks_enabled: z.boolean() }),
  }),
});

/** What an exported manifest sets for Slack's Tasks tab; undefined if nothing. */
export function slackTasksTab(exported: unknown): boolean | undefined {
  return tasksTabSchema.safeParse(exported).data?.features.app_home
    .agent_tasks_enabled;
}

/** The console page Slack sends the installer back to. */
export function slackAppRedirectUrl(
  consoleOrigin: string,
  agentId: string,
): string {
  return new URL(
    `/agents/${encodeURIComponent(agentId.toLowerCase())}/slack/callback`,
    consoleOrigin,
  ).toString();
}

/**
 * Where a workspace admin approves installing the app. The OAuth `state`
 * that binds the answer to its requester is added by the install flow.
 */
export function slackAuthorizeUrl(input: {
  clientId: string;
  redirectUrl: string;
  state?: string;
  /** The app to approve, for what it is asked to hold; absent, a new one. */
  app?: SlackAppGrant;
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    scope: slackAppPermissions(input.app ?? {}).botScopes.join(","),
    redirect_uri: input.redirectUrl,
  });
  if (input.state !== undefined) params.set("state", input.state);
  return `${SLACK_AUTHORIZE_URL}?${params.toString()}`;
}

/** What the link app's consent screen asks for: who the person is, no email. */
export const SLACK_LINK_USER_SCOPES = ["openid", "profile"] as const;

/** The link app's words in Slack by language, kept together for copy review. */
export const LINK_APP_COPY = {
  ko: {
    name: "Werft 알림",
    description: "계정 소식만 보냅니다.",
    toAssistant: " 부탁은 Werft 비서에게 하세요.",
  },
  en: {
    name: "Werft Notifications",
    description: "Sends only news about your account.",
    toAssistant: " Ask the Werft Assistant for anything else.",
  },
  ja: {
    name: "Werft 通知",
    description: "アカウントに関するお知らせだけを送ります。",
    toAssistant: "頼みごとは Werft アシスタントへどうぞ。",
  },
} as const satisfies Record<
  UserLocale,
  {
    name: string;
    description: string;
    /** Said after it while the workspace's assistant is on. */
    toAssistant: string;
  }
>;

/** What the assistant's app says of itself in Slack. */
export const ASSISTANT_APP_DESCRIPTION = {
  ko: "부탁한 일을 돕습니다. 대화는 나만 봅니다.",
  en: "Helps with what you ask. Only you see your conversation.",
  ja: "頼んだことを手伝います。会話は自分だけに見えます。",
} as const satisfies Record<UserLocale, string>;

/**
 * Whether Werft gave the link app this name, and `language` calls for another:
 * a release before this one named it, or this one did in another language.
 */
function outdatedLinkAppName(name: string, language: UserLocale): boolean {
  if (name.startsWith("Werft · ") || name.endsWith(" 계정 연결")) return true;
  const given = Object.values(LINK_APP_COPY).find(
    (copy) => name === copy.name || name.startsWith(`${copy.name} · `),
  );
  return given !== undefined && given.name !== LINK_APP_COPY[language].name;
}

/** The same of its description. One an admin wrote is neither. */
function outdatedLinkAppDescription(
  shown: string | undefined,
  wanted: string,
): boolean {
  return (
    shown !== wanted &&
    Object.values(LINK_APP_COPY).some(
      ({ description, toAssistant }) =>
        shown === description || shown === description + toAssistant,
    )
  );
}

/**
 * What the link app is called in Slack, with the workspace's name after it
 * where one Slack has several. That name is cut to fit Slack's limit; the bot
 * has the workspace's address instead.
 */
export function linkAppNames(input: SurfaceLinkAppNaming) {
  const { name, description, toAssistant } = LINK_APP_COPY[input.language];
  return appNames(
    {
      name,
      description: input.assistantOn ? description + toAssistant : description,
    },
    input,
  );
}

/** The same for the assistant's app. */
export const assistantAppNames = (input: SurfaceLinkAppNaming) =>
  appNames(
    {
      name: ASSISTANT_NAMES[input.language],
      description: ASSISTANT_APP_DESCRIPTION[input.language],
    },
    input,
  );

function appNames(
  { name, description }: { name: string; description: string },
  input: SurfaceLinkAppNaming,
) {
  const before = `${name} · `;
  return {
    name: input.shared
      ? `${before}${slackNameWithin(input.workspaceName, APP_NAME_MAX - [...before].length)}`
      : name,
    description,
    botName: input.shared
      ? clip(`${name} (${input.workspaceSlug})`, BOT_NAME_MAX)
      : name,
  };
}

/** Asked for by releases that never used it. */
const UNUSED_LINK_APP_SCOPE = "chat:write.customize";

const exportedLinkAppSchema = z.looseObject({
  display_information: z.looseObject({
    name: z.string(),
    description: z.string().optional(),
  }),
  features: z
    .looseObject({ bot_user: z.looseObject({}).optional() })
    .optional(),
  oauth_config: z
    .looseObject({
      scopes: z.looseObject({ bot: z.array(z.string()).optional() }).optional(),
    })
    .optional(),
});

/**
 * The link app's manifest as Slack has it, with an outdated name or
 * description replaced and the scope no release uses left out; everything else
 * goes back as it is. Null when none is there, so words an admin gave stay. An app made
 * before it could send has no bot, and is given none.
 */
export function renamedLinkAppManifest(
  exported: unknown,
  naming: SurfaceLinkAppNaming,
): object | null {
  const manifest = exportedLinkAppSchema.parse(exported);
  const {
    display_information: shown,
    features,
    oauth_config: oauth,
  } = manifest;
  const { name, description, botName } = linkAppNames(naming);
  const outdated = outdatedLinkAppName(shown.name, naming.language);
  const redescribed = outdatedLinkAppDescription(
    shown.description,
    description,
  );
  const bot = oauth?.scopes?.bot;
  const unused = bot?.includes(UNUSED_LINK_APP_SCOPE) === true;
  if (!outdated && !redescribed && !unused) return null;
  return {
    ...manifest,
    ...(redescribed && { display_information: { ...shown, description } }),
    ...(outdated && {
      display_information: { ...shown, name, description },
      ...(features?.bot_user && {
        features: {
          ...features,
          bot_user: { ...features.bot_user, display_name: botName },
        },
      }),
    }),
    ...(unused && {
      oauth_config: {
        ...oauth,
        scopes: {
          ...oauth?.scopes,
          bot: bot.filter((scope) => scope !== UNUSED_LINK_APP_SCOPE),
        },
      },
    }),
  };
}

/**
 * The workspace's own app: people link their accounts through it, and once an
 * admin installs it, it sends them notices. It writes and reads nothing, so
 * it has no events and its message box in Slack is closed.
 */
export function buildLinkAppManifest(
  input: SurfaceLinkAppNaming & { redirectUrl: string },
) {
  const { name, description, botName } = linkAppNames(input);
  return {
    display_information: { name, description },
    features: {
      app_home: {
        home_tab_enabled: false,
        // The tab shows the notices; read-only closes its message box.
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: true,
      },
      bot_user: { display_name: botName, always_online: false },
    },
    oauth_config: {
      redirect_urls: [
        input.redirectUrl,
        slackSystemInstallRedirectUrl(input.redirectUrl),
      ],
      scopes: {
        user: [...SLACK_LINK_USER_SCOPES],
        bot: [...SLACK_SYSTEM_BOT_SCOPES],
      },
    },
    settings: {
      org_deploy_enabled: false,
      socket_mode_enabled: false,
      token_rotation_enabled: false,
    },
  };
}

/** The console page Sign in with Slack returns to. */
export function slackLinkRedirectUrl(consoleOrigin: string): string {
  return new URL("/settings/linked-accounts/slack", consoleOrigin).toString();
}

/**
 * The console page Slack returns to once an admin approved installing the
 * workspace's own app, on the origin its accounts link at.
 */
export function slackSystemInstallRedirectUrl(linkRedirectUrl: string): string {
  return new URL(
    "/settings/workspace/integrations/slack/callback",
    linkRedirectUrl,
  ).toString();
}

/** Where a workspace admin approves installing the workspace's own app. */
export function slackSystemAuthorizeUrl(input: {
  clientId: string;
  redirectUrl: string;
  state: string;
}): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    scope: SLACK_SYSTEM_BOT_SCOPES.join(","),
    redirect_uri: input.redirectUrl,
    state: input.state,
  });
  return `${SLACK_AUTHORIZE_URL}?${params.toString()}`;
}
