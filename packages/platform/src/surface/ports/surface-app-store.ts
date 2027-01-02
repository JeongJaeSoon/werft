import type {
  GetSlackAppResponse,
  SlackAppKind,
  SlackAppSecretPurpose,
  SlackAppSettings,
  SlackAppState,
  SlackManifestSync,
  SlackManifestSyncError,
  UserLocale,
} from "@werft-ai/contracts";
import type { Principal, RoleAction } from "../../access-control/index.ts";
import type { ListChange } from "../../list-change.ts";
import type { SecretSummary } from "../../secrets/ports/secret-store.ts";
import type { MemberNoticeClaim } from "./member-notice-store.ts";
import type {
  SurfaceAppCleanupStore,
  SurfaceAppCleanupTry,
} from "./surface-app-cleanup.ts";

/** What Slack answers to `apps.manifest.create`; the secrets are stored, never shown. */
export type CreatedSurfaceApp = {
  appId: string;
  clientId: string;
  clientSecret: string;
  signingSecret: string;
};

export type SurfaceAppRecord = {
  id: string;
  workspaceId: string;
  kind: SlackAppKind;
  agentId: string | null;
  state: SlackAppState;
  appId: string | null;
  clientId: string | null;
  redirectUrl: string;
  createdByTokenUser: string | null;
  /** The team of the token that made the app; null when not known. */
  createdInTeam?: string | null;
  createdAt: Date;
  updatedAt: Date;
  events?: GetSlackAppResponse["events"];
  manifestSync?: SlackManifestSync | null;
  /**
   * The scopes Slack granted the stored bot token, from the install or a
   * later `auth.test`; null when not known.
   */
  botScopes?: readonly string[] | null;
  /** The `setting`s of `SLACK_FEATURES` that are on for its agent. */
  featureSettings?: readonly string[];
  secrets: Record<SlackAppSecretPurpose, SecretSummary | null>;
};

/** The bots an agent answers, and its own install to read them against. */
export type AgentBotAllowList = {
  allowedBotUserIds: string[];
  install: { teamId: string; botUserId: string } | null;
  /**
   * The bot users of every Slack app this Werft install has in the
   * install's team, the agent's own among them. Empty without an install.
   */
  werftBotUserIds: string[];
};

/** What the manifest says about the agent, read with its active release. */
/** One an app offers in a new direct message: its button, and what it sends. */
export type StarterQuestion = { title: string; message: string };

export type SurfaceAppAgent = {
  id: string;
  name: string;
  slug: string;
  /** The active release card's role, else the agent's description; may be empty. */
  role: string;
  /** Those made of `role` as it is; none kept for an earlier one. */
  questions?: readonly StarterQuestion[] | null;
  /** The language the active release answers in; null when it follows the reader. */
  language?: UserLocale | null;
  /** The assistant alone: its app goes by Werft's words for it. */
  assistant?: SurfaceLinkAppNaming;
};

export type MadeSurfaceApp = {
  app: SurfaceAppRecord;
  agent: {
    id: string;
    name: string;
    slug: string;
    installed: boolean;
    deleted: boolean;
  } | null;
};

/**
 * A person acting through the console, whose right is read again under
 * lock; null for the operator's CLI, which holds the database itself.
 */
export type SurfaceAppActor = {
  principal: Principal;
  action: RoleAction;
} | null;

export type BeginAgentAppResult =
  | { outcome: "begun"; app: SurfaceAppRecord; agent: SurfaceAppAgent }
  | { outcome: "exists"; app: SurfaceAppRecord }
  /** `uncertain`: begun before `staleBefore`, so its answer was lost. */
  | { outcome: "creating"; app: SurfaceAppRecord; uncertain: boolean }
  | {
      outcome:
        | "agent_not_found"
        | "agent_not_active"
        | "actor_inactive"
        | "outranked";
    };

/** What the workspace's link app is called after. */
export type SurfaceLinkAppNaming = {
  workspaceName: string;
  workspaceSlug: string;
  language: UserLocale;
  /**
   * Whether an older link app, of another workspace here, is in the Slack
   * that this workspace's config token is of.
   */
  shared: boolean;
  /** The workspace has an assistant, and it is not paused. */
  assistantOn?: boolean;
};

/** As for an agent's app. */
export type BeginLinkAppResult =
  | { outcome: "begun"; app: SurfaceAppRecord }
  | { outcome: "exists"; app: SurfaceAppRecord }
  | { outcome: "creating"; app: SurfaceAppRecord; uncertain: boolean }
  | { outcome: "workspace_not_found" | "actor_inactive" | "outranked" };

/** How many of each an app's delete closed. */
export type SurfaceAppClosed = {
  installations: number;
  identities: number;
  bindings: number;
  outbox: number;
  buffered: number;
};

/**
 * `settled`: no Slack app to delete (it failed, was abandoned or is deleted
 * already). `deleted`: closed now, with the Slack side's first try, which is
 * the caller's to make.
 */
export type DeleteAppResult =
  | (SurfaceAppCleanupTry & {
      outcome: "deleted";
      app: SurfaceAppRecord;
      closed: SurfaceAppClosed;
      /** Of a workspace's own app that was sending notices: its last one. */
      lastNotice: MemberNoticeClaim | null;
    })
  | { outcome: "settled" | "creating"; app: SurfaceAppRecord }
  | { outcome: "not_found" | "actor_inactive" | "outranked" };

/** `settled`: no cleanup of the app waits for an owner. */
export type RecheckCleanupResult =
  | { outcome: "begun"; app: SurfaceAppRecord; tried: SurfaceAppCleanupTry }
  | { outcome: "settled"; app: SurfaceAppRecord }
  | { outcome: "not_found" | "actor_inactive" | "outranked" };

export type SurfaceEventsCheck = Omit<
  GetSlackAppResponse["events"],
  "url" | "last_received_at"
>;

/**
 * The workspace's Slack apps. A creation is two writes around the Slack
 * call: `beginAgentApp` records `creating`, `finishCreate` records what
 * Slack answered and seals the app's secrets in the same transaction.
 */
export interface SurfaceAppStore extends SurfaceAppCleanupStore {
  setEvents(
    workspaceId: string,
    slackAppId: string,
    events: SurfaceEventsCheck,
  ): Promise<void>;
  /**
   * Records `url` as sent to Slack: `pending` unless the app is already
   * `verified`, for this URL or an earlier one.
   */
  registerEventsUrl(
    workspaceId: string,
    slackAppId: string,
    url: string,
    checkedAt: string,
  ): Promise<void>;
  /**
   * `setEvents`, skipped once the app is `verified`: only a request signed
   * by this app sets that, and nothing later in the same registration may
   * take it back.
   */
  setEventsUnlessVerified(
    workspaceId: string,
    slackAppId: string,
    events: SurfaceEventsCheck,
  ): Promise<void>;
  /**
   * Every workspace's `created` agent apps, for the manifest check a start
   * of the API runs; the assistants' alone when `only` says so.
   */
  listAgentAppsForManifestCheck(
    only?: "assistant",
  ): Promise<{ workspaceId: string; slackAppId: string; agentId: string }[]>;
  /** Every workspace's `created` link app, the oldest first, for the same. */
  listLinkAppsForManifestCheck(): Promise<
    { workspaceId: string; slackAppId: string; appId: string }[]
  >;
  /**
   * Takes the app for one manifest check by setting its check time to `at`,
   * unless a check began after `staleBefore`: API replicas that start
   * together check each app once. False when another check holds it.
   */
  claimManifestCheck(input: {
    workspaceId: string;
    slackAppId: string;
    at: Date;
    staleBefore: Date;
  }): Promise<boolean>;
  /** Records a manifest check; a null `error`: the manifest is current. */
  setManifestSync(
    workspaceId: string,
    slackAppId: string,
    sync: { error: SlackManifestSyncError | null; checkedAt: Date },
  ): Promise<void>;
  /**
   * Records that a request signed by this app arrived at `at`. A mark at
   * most a minute old is kept, so a burst of events writes once.
   */
  markEventsReceived(
    workspaceId: string,
    slackAppId: string,
    at: Date,
  ): Promise<void>;
  getSettings(
    workspaceId: string,
    agentId: string,
  ): Promise<SlackAppSettings | null>;
  putSettings(input: {
    workspaceId: string;
    agentId: string;
    actor: SurfaceAppActor;
    settings: SlackAppSettings;
  }): Promise<"saved" | "not_found" | "actor_inactive" | "outranked">;
  /**
   * The Slack bots the agent answers, and its live install's team and bot
   * user (null while it has none); null for no such agent.
   */
  getAllowedBots(
    workspaceId: string,
    agentId: string,
  ): Promise<AgentBotAllowList | null>;
  /**
   * The console's change of the list, made under the row's lock to the list as
   * it is then, and the list after it. When the list changed, a
   * `set_slack_allowed_bots` receipt for the acting user is written in the
   * same transaction; the same list writes none.
   */
  putAllowedBots(input: {
    workspaceId: string;
    agentId: string;
    actor: SurfaceAppActor;
    change: ListChange;
  }): Promise<
    | { allowedBotUserIds: string[] }
    | "list_changed"
    | "not_found"
    | "actor_inactive"
    | "outranked"
  >;
  beginAgentApp(input: {
    workspaceId: string;
    agentId: string;
    actor: SurfaceAppActor;
    redirectUrl: string;
    newId: string;
    /** A `creating` row older than this counts as lost. */
    staleBefore: Date;
    /** Mark a lost `creating` row `abandoned` and begin a new one. */
    replaceUncertain: boolean;
  }): Promise<BeginAgentAppResult>;
  /** The workspace's one live link app, begun as `beginAgentApp` begins. */
  beginLinkApp(input: {
    workspaceId: string;
    actor: SurfaceAppActor;
    redirectUrl: string;
    newId: string;
    staleBefore: Date;
    replaceUncertain: boolean;
  }): Promise<BeginLinkAppResult>;
  finishCreate(input: {
    workspaceId: string;
    slackAppId: string;
    created: CreatedSurfaceApp;
    tokenUserId: string;
    /** The team that token is of; null when it was replaced meanwhile. */
    tokenTeamId: string | null;
  }): Promise<SurfaceAppRecord>;
  /**
   * In one transaction: reads the actor's right again under lock, seals the
   * bot token an install returned under the app, replacing an earlier one,
   * sets `bot_token_ref`, marks the app approved and writes its
   * `approve_slack_app` receipt. Any other outcome stores nothing;
   * `not_created`: the app is no longer one Slack has made.
   */
  storeBotToken(input: {
    actor: SurfaceAppActor;
    workspaceId: string;
    slackAppId: string;
    botToken: string;
    /** What Slack granted the token. */
    scopes: readonly string[];
  }): Promise<
    | { outcome: "stored"; app: SurfaceAppRecord }
    | { outcome: "not_created" | "actor_inactive" | "outranked" }
  >;
  /**
   * Records the scopes Slack says the stored bot token holds now, unless a
   * new token replaced the one read: `tokenVersion` is the secret version
   * of the token the scopes were read with.
   */
  setBotScopes(
    workspaceId: string,
    slackAppId: string,
    scopes: readonly string[],
    tokenVersion: number,
  ): Promise<void>;
  /** Slack refused the creation: no app exists. */
  failCreate(workspaceId: string, slackAppId: string): Promise<void>;
  find(
    workspaceId: string,
    slackAppId: string,
  ): Promise<SurfaceAppRecord | null>;
  /**
   * The agent's `created` agent app, whatever workspace holds it: the
   * events route knows only the agent id in its path.
   */
  findAgentApp(agentId: string): Promise<SurfaceAppRecord | null>;
  /** The agent as its manifest describes it now; null when it is gone. */
  manifestAgent(
    workspaceId: string,
    agentId: string,
  ): Promise<SurfaceAppAgent | null>;
  /**
   * One `created` agent app of the workspace whose bot is installed (has a
   * bot token and an active identity), for what no agent owns: the oldest;
   * null when no agent's app is installed.
   */
  findInstalledAgentApp(workspaceId: string): Promise<SurfaceAppRecord | null>;
  /** The agent's live app (creating, created or deleting), if any. */
  findForAgent(
    workspaceId: string,
    agentId: string,
  ): Promise<SurfaceAppRecord | null>;
  /**
   * The workspace's `created` link app with its client secret opened, for
   * the server's own code exchange; null when there is none.
   */
  linkAppClient(
    workspaceId: string,
  ): Promise<{ app: SurfaceAppRecord; clientSecret: string } | null>;
  /** Null when the workspace is gone. */
  linkAppNaming(workspaceId: string): Promise<SurfaceLinkAppNaming | null>;
  /**
   * The workspace's live agent and link apps, the link app first, then by
   * agent name; `installed` is whether the agent's bot identity is active.
   */
  listMade(workspaceId: string): Promise<MadeSurfaceApp[]>;
  /**
   * Apps Werft closed that wait for an owner to take them out of Slack, and
   * those whose delete an earlier release left unfinished (`deleting`).
   */
  listLeftInSlack(workspaceId: string): Promise<MadeSurfaceApp[]>;
  /** The Slack user whose token made the workspace's newest app. */
  lastTokenUser(workspaceId: string): Promise<string | null>;
  /**
   * In one transaction: marks the app deleted, drops its secrets but the bot
   * token, closes what it holds (installs, identities, bindings, unsent
   * outbox rows, the judgment buffer), writes its `delete_slack_app` receipt
   * and stores what is left to do in Slack with the first try begun. A bot
   * token that does not open is dropped, and the receipt says so.
   */
  deleteApp(input: {
    workspaceId: string;
    slackAppId: string;
    actor: SurfaceAppActor;
  }): Promise<DeleteAppResult>;
  /**
   * An owner's own try at a cleanup that waits for one, with a
   * `recheck_slack_app_delete` receipt its outcome is written to.
   */
  recheckCleanup(input: {
    workspaceId: string;
    slackAppId: string;
    actor: SurfaceAppActor;
  }): Promise<RecheckCleanupResult>;
  /**
   * Keeps an app Slack made that could not be recorded as created (its row
   * was replaced meanwhile, or its agent deleted) as one to take out of
   * Slack, with the first try begun. Null when it was recorded after all.
   */
  bookUnkeptApp(
    workspaceId: string,
    slackAppId: string,
    made: { appId: string; maker: string },
  ): Promise<SurfaceAppCleanupTry | null>;
}

// The app store as each of its users sees it. A user depends on the narrow
// port it needs; only the store's implementation and the wiring name the whole.

/** An agent's or a workspace's app, and the settings read with it. */
export type SurfaceAppLookup = Pick<
  SurfaceAppStore,
  | "find"
  | "findAgentApp"
  | "findForAgent"
  | "findInstalledAgentApp"
  | "manifestAgent"
  | "getSettings"
  | "lastTokenUser"
  | "listMade"
  | "listLeftInSlack"
  | "linkAppClient"
  | "linkAppNaming"
>;

/** An app's events URL and manifest, set, checked and seen working. */
export type SurfaceAppEvents = Pick<
  SurfaceAppStore,
  | "setEvents"
  | "registerEventsUrl"
  | "setEventsUnlessVerified"
  | "markEventsReceived"
  | "listAgentAppsForManifestCheck"
  | "listLinkAppsForManifestCheck"
  | "claimManifestCheck"
  | "setManifestSync"
>;

/** An app's life: made, given its token and settings, and deleted. */
export type SurfaceAppLifecycle = Pick<
  SurfaceAppStore,
  | "putSettings"
  | "getAllowedBots"
  | "putAllowedBots"
  | "beginAgentApp"
  | "beginLinkApp"
  | "finishCreate"
  | "storeBotToken"
  | "setBotScopes"
  | "failCreate"
  | "deleteApp"
  | "recheckCleanup"
  | "bookUnkeptApp"
>;
