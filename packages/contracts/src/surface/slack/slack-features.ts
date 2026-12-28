import type { SlackFeatureId } from "./slack-apps.ts";

/** What one Slack feature of an agent app needs from Slack. */
export interface SlackFeature {
  /** The bot scopes it needs. */
  readonly scopes: readonly string[];
  /** The bot events it listens to. */
  readonly events: readonly string[];
  /** The app does nothing without it, so neither `setting` nor `held` applies. */
  readonly required?: true;
  /** Asked for only while the app's agent has this setting on. */
  readonly setting?: string;
  /** Its code is in, but its scopes are not asked for yet and it stays off. */
  readonly held?: true;
}

export type SlackFeatureCatalog = Readonly<Record<string, SlackFeature>>;

/**
 * Every Slack feature and what it needs: the one place a scope or an event is
 * named. The app manifest, the authorize URL, whether an app needs a new
 * approval and whether a feature is on all follow from it.
 *
 * A scope added to a feature gives the agent more authority in Slack and asks
 * a person to approve every app again, so a test pins the lists. See
 * docs/architecture/slack-app-permissions.md for how to add one.
 */
export const SLACK_FEATURES = {
  /**
   * `channels:join` lets the agent join a public channel the console picks for
   * it; `groups:write` lets it leave a private channel whose invite an admin
   * turned down. `chat:write.customize` shows an instruction sent from the web
   * or the API under its sender's name, and a task's posts under "agent
   * [task]".
   *
   * `member_joined_channel` is how an invite to a private channel is noticed.
   * The bot being removed from a channel comes to the bot itself as
   * `channel_left` (public) or `group_left` (private); real Slack sent no
   * `member_left_channel` for it, which is kept for what the mock and older
   * apps send. A channel being archived, renamed or deleted comes as
   * `channel_*` (public) or `group_*` (private), as does a channel being
   * shared with another organization or no longer (`channel_shared`,
   * `channel_unshared`). `app_home_opened` draws the app's Home tab for the
   * person who opened it. `agent_session_stopped` is Slack's own stop button
   * on a thread at work, which Slack shows only to an app that takes the
   * event. `user_change` and `team_join` keep the install's
   * list of who is a guest or of another organization; only those flags are
   * read, never the rest of the profile.
   */
  base: {
    scopes: [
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
    ],
    events: [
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
      "agent_session_stopped",
      "user_change",
      "team_join",
      "app_uninstalled",
      "tokens_revoked",
    ],
    required: true,
  },
  /** Where the work stands, as an emoji on the message that asked for it. */
  reactions: { scopes: ["reactions:write"], events: [] },
  /**
   * Opens the app's DM with a person who wrote to the agent from the web
   * first, to mirror that message there, and with a person the agent has a
   * notice for, to post it there; nothing else opens one.
   */
  direct_messages: { scopes: ["im:write"], events: [] },
  /**
   * Reads the files people attach to what they write to the agent; a file
   * deleted in Slack takes its copy with it.
   */
  files: { scopes: ["files:read"], events: ["file_deleted"] },
  /** Puts the files the agent picked in the thread, under its answer. */
  send_files: { scopes: ["files:write"], events: [] },
  /**
   * An ask by an emoji on someone's message or from that message's ⋯ menu.
   * Slack tells of every emoji in the channels the app is in; one with no
   * meaning to the agent is not kept.
   */
  quick_asks: {
    scopes: ["reactions:read", "commands"],
    events: ["reaction_added"],
  },
  /**
   * Moves a thread's long work to a channel of its own. What is written there
   * comes as the `message.*` events of `base`. The manifest turns Slack's code
   * channels on with the scope: `assistant:write` may bring the scope too, but
   * an admin can take it out of there, so only the named one counts.
   */
  code_channels: { scopes: ["code_channels:manage"], events: [] },
  /** Finds posts of the public channels the agent is not in, too. */
  channel_search: {
    scopes: ["search:read.public"],
    events: [],
    setting: "channel_search",
  },
} as const satisfies Readonly<Record<SlackFeatureId, SlackFeature>>;

/** The setting that is on for the app of the workspace's assistant. */
export const SLACK_ASSISTANT_SETTING = "assistant";

/**
 * What the assistant's app is asked to hold in place of `SLACK_FEATURES`: it
 * talks with each person in their DM and neither reads nor joins a channel.
 * `users:read` tells it who is a guest.
 */
export const SLACK_ASSISTANT_FEATURES = {
  base: {
    scopes: [
      "assistant:write",
      "chat:write",
      "chat:write.customize",
      "im:history",
      "users:read",
    ],
    events: [
      "message.im",
      "app_home_opened",
      "agent_session_stopped",
      "user_change",
      "team_join",
      "app_uninstalled",
      "tokens_revoked",
    ],
    required: true,
  },
  reactions: SLACK_FEATURES.reactions,
  direct_messages: SLACK_FEATURES.direct_messages,
  files: SLACK_FEATURES.files,
  send_files: SLACK_FEATURES.send_files,
} as const satisfies Readonly<Partial<Record<SlackFeatureId, SlackFeature>>>;

/** The features the app may be asked for. */
export const slackFeaturesOf = (
  app: Pick<SlackAppGrant, "featureSettings">,
): SlackFeatureCatalog =>
  app.featureSettings?.includes(SLACK_ASSISTANT_SETTING)
    ? SLACK_ASSISTANT_FEATURES
    : SLACK_FEATURES;

/** What decides an agent app's features: its grant and its agent's settings. */
export interface SlackAppGrant {
  /** The scopes Slack granted the bot token; null or absent while not known. */
  readonly botScopes?: readonly string[] | null | undefined;
  /** The `setting`s of the catalog that are on for the app's agent. */
  readonly featureSettings?: readonly string[] | undefined;
}

export interface SlackAppPermissions {
  readonly botScopes: string[];
  readonly botEvents: string[];
}

const grants = (granted: readonly string[], feature: SlackFeature) =>
  feature.scopes.every((scope) => granted.includes(scope));

const needs = (app: SlackAppGrant, feature: SlackFeature) =>
  feature.required ||
  (!feature.held &&
    (feature.setting === undefined ||
      (app.featureSettings ?? []).includes(feature.setting)));

/** The scopes and events of the features `include` picks, in catalog order. */
export function slackPermissionsOf(
  include: (feature: SlackFeature) => boolean,
  catalog: SlackFeatureCatalog = SLACK_FEATURES,
): SlackAppPermissions {
  const features = Object.values(catalog).filter(include);
  return {
    botScopes: [...new Set(features.flatMap((feature) => feature.scopes))],
    botEvents: [...new Set(features.flatMap((feature) => feature.events))],
  };
}

/**
 * What the app is asked to hold: what its agent's features need, and what it
 * was already granted for a feature turned off since, which is not given back.
 */
export function slackAppPermissions(
  app: SlackAppGrant,
  catalog: SlackFeatureCatalog = slackFeaturesOf(app),
): SlackAppPermissions {
  return slackPermissionsOf(
    (feature) =>
      needs(app, feature) ||
      (!feature.held && grants(app.botScopes ?? [], feature)),
    catalog,
  );
}

/**
 * The features the app needs and lacks a scope for, with the scopes: what a
 * person has to approve in Slack. Empty while the grant is not known.
 */
export function missingSlackFeatures(
  app: SlackAppGrant,
  catalog: SlackFeatureCatalog = slackFeaturesOf(app),
): { feature: SlackFeatureId; scopes: string[] }[] {
  const granted = app.botScopes;
  if (granted == null) return [];
  return (Object.entries(catalog) as [SlackFeatureId, SlackFeature][]).flatMap(
    ([feature, entry]) => {
      const scopes = entry.scopes.filter((scope) => !granted.includes(scope));
      return needs(app, entry) && scopes.length > 0
        ? [{ feature, scopes }]
        : [];
    },
  );
}

/**
 * Whether the app can use the feature: only once its install is known to hold
 * every scope, so a scope the manifest merely asks for turns nothing on.
 */
export function slackAppCan(
  app: Pick<SlackAppGrant, "botScopes">,
  feature: SlackFeature,
): boolean {
  return !feature.held && grants(app.botScopes ?? [], feature);
}

const everyAsked = slackPermissionsOf((feature) => !feature.held);

/** Every bot scope an agent app may be asked for now. */
export const BOT_SCOPES: readonly string[] = everyAsked.botScopes;
/**
 * Every bot event an agent app may be sent now. Finalize registers them once
 * the events route can answer the app's signed challenge; creation registers
 * none. An app made before an event was added receives it once its manifest is
 * sent again: by the API's next start, if the app holds what the event needs,
 * or by an events recheck.
 */
export const SLACK_AGENT_BOT_EVENTS: readonly string[] = everyAsked.botEvents;
