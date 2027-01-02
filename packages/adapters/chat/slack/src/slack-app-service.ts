import {
  type CreateSlackAppRequest,
  type CreateSlackAppResponse,
  type DeleteSlackAppResponse,
  type GetSlackAppBotsResponse,
  type GetSlackAppResponse,
  type ListWorkspaceSlackAppsResponse,
  missingSlackFeatures,
  type PutSlackAppBotsRequest,
  type RecheckSlackAppEventsResponse,
  SLACK_BINDING_MESSAGES,
  type SlackAgentWarning,
  type SlackApp,
  type SlackAppPermissions,
  type SlackAppSettings,
  type SlackBot,
  type SlackBotRefusal,
  type SlackEventsUpdate,
  type SlackEventsUpdateFailure,
  type SlackManifestSyncError,
  type SlackWarning,
  slackAppPermissions,
} from "@werft-ai/contracts";
import { workspacePathOf } from "@werft-ai/contracts/console-menu";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  type CreatedSurfaceApp,
  delay,
  LIST_CHANGED,
  listChangeOf,
  type MadeSurfaceApp,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SECRET_STORE_OFF,
  type SecretStore,
  SessionServiceError,
  type SurfaceAppActor,
  type SurfaceAppAgent,
  type SurfaceAppCleanupStore,
  type SurfaceAppEvents,
  type SurfaceAppLifecycle,
  type SurfaceAppLookup,
  type SurfaceAppRecord,
} from "@werft-ai/platform";
import {
  createSlackAppCleanups,
  recordCreatedSlackApp,
} from "./slack-app-cleanup.ts";
import {
  SlackApiError,
  type SlackBotDirectory,
  type SlackConfigApi,
  SlackRateLimitedError,
  type SlackWorkspaceBot,
} from "./slack-config-api.ts";
import { type SlackConfigTokens, tokenTeamOf } from "./slack-config-token.ts";
import { slackEventsUrl } from "./slack-events-finalize.ts";
import {
  agentManifestDrift,
  assistantAppNames,
  buildAgentAppManifest,
  slackAppRedirectUrl,
  slackPermissionsHeld,
  slackTasksTab,
} from "./slack-manifest.ts";
import type { SlackLastNotice } from "./slack-member-notice.ts";
import { slackSecretSummaryOf } from "./slack-secret-service.ts";
import { isTokenGone } from "./slack-token-gone.ts";

const SLACK_INSTALL_ACTION = "binding.manage" as const;
const WORKSPACE_ACTION = "workspace.manage" as const;
/** Longer than the create call's timeout plus the write after it. */
export const SLACK_APP_CREATE_STALE_MS = 60_000;
/** A manifest check begun longer ago than this died with its process. */
export const SLACK_MANIFEST_CHECK_STALE_MS = 10 * 60_000;
/** The longest Retry-After a start's manifest check waits out, once. */
const MANIFEST_RATE_WAIT_MAX_SECONDS = 120;

const FORBIDDEN_WEB_ONLY = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "Slack apps are managed from a signed-in console session, not with an API key",
    undefined,
    { reason_code: "web_session_required" },
  );
const NO_CONSOLE_ORIGIN = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    "The console's address is not configured (CONSOLE_ORIGIN), so no OAuth redirect can be set",
    undefined,
    { reason_code: "console_origin_unset" },
  );
const EVENTS_URL_UNSET = () =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    `No https events address is known (CONSOLE_ORIGIN, or the events address in ${workspacePathOf("slack").en} when events enter apart from the console), so no Request URL can be sent to Slack`,
    undefined,
    { reason_code: "events_url_unset" },
  );
const creating = (app: SurfaceAppRecord, uncertain: boolean) =>
  new SessionServiceError(
    "SLACK_APP_CREATING",
    uncertain
      ? "An earlier creation of this agent's Slack app got no answer. A workspace owner deletes the app in Slack's app management page (api.slack.com/apps) if it is there, then asks again with replace_uncertain"
      : "This agent's Slack app is being created",
    undefined,
    { slack_app_id: app.id, uncertain },
  );
const slackRefused = (error: SlackApiError) =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    `Slack refused ${error.method}: ${error.code}`,
    error instanceof SlackRateLimitedError
      ? { afterSeconds: error.retryAfterSeconds }
      : undefined,
    { reason_code: "slack_refused", slack_error: error.code },
    error instanceof SlackRateLimitedError ? "slack_rate_limited" : undefined,
  );
const answerLost = (method: string) =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    `Slack's answer to ${method} was lost; asking again reports what is known`,
    { afterSeconds: 60 },
  );

export function slackAppView(record: SurfaceAppRecord): SlackApp {
  return {
    id: record.id,
    kind: record.kind,
    agent_id: record.agentId,
    state: record.state,
    app_id: record.appId,
    client_id: record.clientId,
    redirect_url: record.redirectUrl,
    created_by_token_user: record.createdByTokenUser,
    created_at: record.createdAt.toISOString(),
    updated_at: record.updatedAt.toISOString(),
    secrets: {
      slack_signing_secret: slackSecretSummaryOf(
        record.secrets.slack_signing_secret,
      ),
      slack_client_secret: slackSecretSummaryOf(
        record.secrets.slack_client_secret,
      ),
      slack_bot_token: slackSecretSummaryOf(record.secrets.slack_bot_token),
    },
  };
}

type TokenTeamChange = NonNullable<SlackApp["token_team_changed"]>;

/** Null where either Slack workspace is unknown: such an app is left as it was. */
export function tokenTeamChange(
  record: SurfaceAppRecord,
  issuer: { teamId: string } | null | undefined,
): TokenTeamChange | null {
  const madeIn = record.state === "created" ? record.createdInTeam : null;
  return madeIn && issuer && madeIn !== issuer.teamId
    ? { made_in_team_id: madeIn, token_team_id: issuer.teamId }
    : null;
}

/**
 * Refuses to start an install that cannot end: Slack installs the app where
 * it was made, and only the token's own workspace is taken.
 */
export function requireTokenTeam(
  record: SurfaceAppRecord,
  issuer: { teamId: string } | null | undefined,
): void {
  const change = tokenTeamChange(record, issuer);
  if (change === null) return;
  throw new SessionServiceError(
    "SLACK_INSTALL_REJECTED",
    "This app was made in another Slack workspace than the App Configuration Token is of now; put back a token of that workspace, or delete the app and create it again",
    undefined,
    { reason_code: "token_team_changed", ...change },
  );
}

function issuerWarnings(
  record: SurfaceAppRecord | null,
  issuer: { userId: string } | null,
): SlackWarning[] {
  const maker = record?.state === "created" ? record.createdByTokenUser : null;
  if (!maker || !issuer || maker === issuer.userId) return [];
  return [
    {
      code: "config_token_issuer_changed",
      previous_user_id: maker,
      user_id: issuer.userId,
    },
  ];
}

/** 200 accounts a page; a workspace past 4,000 lists only the first. */
const SLACK_BOT_LIST_MAX_PAGES = 20;

const SLACK_NOT_INSTALLED = () =>
  new SessionServiceError(
    "SLACK_NOT_INSTALLED",
    SLACK_BINDING_MESSAGES.notInstalled,
  );

/**
 * The live bots by name, each saying whether the agent answers it, then the
 * allowed ones Slack deleted, deactivated or no longer lists. When the list
 * was read only in part, an allowed bot outside that part is unverified.
 */
export function botItems(
  allowed: readonly string[],
  bots: readonly SlackWorkspaceBot[],
  truncated: boolean,
): SlackBot[] {
  const allow = new Set(allowed);
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const live = bots
    .filter((bot) => !bot.deleted)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((bot) => ({
      user_id: bot.id,
      name: bot.name,
      state: "active" as const,
      allowed: allow.has(bot.id),
    }));
  const gone = allowed
    .filter((id) => byId.get(id)?.deleted !== false)
    .map((id) => {
      const bot = byId.get(id);
      return {
        user_id: id,
        name: bot?.name ?? null,
        state:
          bot === undefined && truncated
            ? ("unverified" as const)
            : ("gone" as const),
        allowed: true,
      };
    });
  return [...live, ...gone];
}

type ServiceApps = SurfaceAppLifecycle &
  SurfaceAppEvents &
  SurfaceAppLookup &
  SurfaceAppCleanupStore;

export type SlackAppService = ReturnType<typeof createSlackAppService>;

export function createSlackAppService(deps: {
  authorization: AuthorizationPolicy;
  /** Null when the API runs without a master key. */
  apps: ServiceApps | null;
  tokens: SlackConfigTokens | null;
  api: SlackConfigApi;
  consoleOrigin: string | null;
  /** Read on each use: an owner can change it while the API runs. */
  eventsPublicUrl?: () => Promise<string | null>;
  onAgentAppChanged?: (agentId: string) => void;
  /** Gives a new app of the assistant its picture, with the config token. */
  assistantIcon?: (configToken: string, appId: string) => Promise<void>;
  /** Sends what the workspace's own app says last, before its token goes. */
  lastNotice?: SlackLastNotice;
  /** Why the agent's Slack sessions would be refused now; null when they would start. */
  activeReleaseWarning?: (
    workspaceId: string,
    agentId: string,
  ) => Promise<SlackAgentWarning | null>;
  /** Where a Slack refusal's detail goes; the response carries only its code. */
  logger?: { warn(message: string, fields?: Record<string, unknown>): void };
  /** Reads the install's bot accounts for the bot allow list; unset, it is off. */
  bots?: {
    secrets: Pick<SecretStore, "get">;
    api: SlackBotDirectory;
  };
  now?: () => Date;
  newId?: () => string;
  sleep?: (ms: number) => Promise<void>;
}) {
  const { authorization, api } = deps;
  const refuse = (error: SlackApiError) => {
    deps.logger?.warn("Slack refused the app manifest", {
      method: error.method,
      slack_error: error.code,
      http_status: error.httpStatus,
      details: error.details,
    });
    return slackRefused(error);
  };
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const sleep = deps.sleep ?? delay;
  const eventsUrlOf = async (agentId: string): Promise<string | null> => {
    const base = (await deps.eventsPublicUrl?.()) ?? null;
    return base === null ? null : slackEventsUrl(base, agentId);
  };

  /** A creation begun before this died with its process, or lost its answer. */
  const staleBefore = () =>
    new Date(now().getTime() - SLACK_APP_CREATE_STALE_MS);

  /** An app as it stands, with what keeps an owner from managing it. */
  const currentView = (
    record: SurfaceAppRecord,
    issuer: { teamId: string } | null,
  ): SlackApp => {
    const change = tokenTeamChange(record, issuer);
    return {
      ...slackAppView(record),
      ...(record.state === "creating" && record.createdAt < staleBefore()
        ? { uncertain: true }
        : {}),
      ...(change === null ? {} : { token_team_changed: change }),
    };
  };

  async function agentWarnings(
    workspaceId: string,
    agentId: string,
  ): Promise<SlackAgentWarning[]> {
    const warning =
      (await deps.activeReleaseWarning?.(workspaceId, agentId)) ?? null;
    return warning === null ? [] : [warning];
  }

  function ready() {
    if (deps.apps === null || deps.tokens === null) throw SECRET_STORE_OFF();
    return { apps: deps.apps, tokens: deps.tokens };
  }

  function cleanups() {
    const { apps, tokens } = ready();
    return createSlackAppCleanups({
      store: apps,
      tokens,
      api,
      logger: deps.logger,
    });
  }

  function requireConsole(caller: Caller) {
    if (
      caller.subject.surface.kind !== "web" ||
      caller.subject.principal?.kind !== "user"
    ) {
      throw FORBIDDEN_WEB_ONLY();
    }
  }

  async function permitWorkspace(caller: Caller, workspaceId: string) {
    if (workspaceId !== caller.ownerId) throw NOT_FOUND();
    await requirePermitted(authorization, caller, WORKSPACE_ACTION, {
      kind: "workspace",
      id: workspaceId,
    });
    requireConsole(caller);
  }

  async function permitAgent(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, SLACK_INSTALL_ACTION, {
      kind: "agent",
      id: agentId,
    });
    requireConsole(caller);
  }

  async function readAgent(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, "agent.settings_read", {
      kind: "agent",
      id: agentId,
    });
    requireConsole(caller);
  }

  const actorOf = (
    caller: Caller,
    action: typeof SLACK_INSTALL_ACTION | typeof WORKSPACE_ACTION,
  ): SurfaceAppActor => ({
    principal: caller,
    action,
  });

  /** The agent's allowed bots and its install's token, read without Slack. */
  async function botSource(workspaceId: string, agentId: string) {
    const { apps } = ready();
    const facts = await apps.getAllowedBots(workspaceId, agentId);
    if (facts === null) throw NOT_FOUND();
    const record = await apps.findForAgent(workspaceId, agentId);
    if (
      deps.bots === undefined ||
      facts.install === null ||
      record === null ||
      record.state !== "created"
    ) {
      throw SLACK_NOT_INSTALLED();
    }
    const token = await deps.bots.secrets.get({
      workspaceId: record.workspaceId,
      owner: { kind: "slack_app", id: record.id },
      purpose: "slack_bot_token",
    });
    if (token === null) throw SLACK_NOT_INSTALLED();
    const { install } = facts;
    // This install's agents, the agent itself among them: agents do not
    // call each other over Slack.
    const werft = new Set([...facts.werftBotUserIds, install.botUserId]);
    return {
      directory: deps.bots.api,
      install,
      token,
      werft,
      // A bot allowed before its agent's app was made here is out of the
      // list, and a save that names it again is refused.
      allowed: facts.allowedBotUserIds.filter((id) => !werft.has(id)),
    };
  }

  /**
   * The install team's bots but the agent's own, read from Slack now. When
   * the list stops short of Slack's end, only the `asked` ids not allowed
   * yet are read one by one: an allowed id is not asked again, so a large
   * list costs no more calls than a small one.
   */
  async function workspaceBots(
    source: Awaited<ReturnType<typeof botSource>>,
    asked: readonly string[] = [],
  ): Promise<{
    allowed: string[];
    bots: SlackWorkspaceBot[];
    truncated: boolean;
    /** Why an id that is no live bot of ours cannot be allowed. */
    refusalOf: (id: string) => SlackBotRefusal;
  }> {
    const { directory, install, token, werft, allowed } = source;
    const bots: SlackWorkspaceBot[] = [];
    // Bots of other teams Slack showed, Slack Connect's among them.
    const foreign = new Set<string>();
    const keep = (bot: SlackWorkspaceBot) => {
      if (bot.teamId !== install.teamId) foreign.add(bot.id);
      else if (!werft.has(bot.id)) bots.push(bot);
    };
    let cursor: string | null = null;
    try {
      for (let page = 0; page < SLACK_BOT_LIST_MAX_PAGES; page += 1) {
        const read = await directory.listBots(token, cursor);
        for (const bot of read.bots) keep(bot);
        cursor = read.nextCursor;
        if (cursor === null) break;
      }
      if (cursor !== null) {
        const seen = new Set([
          ...bots.map((bot) => bot.id),
          ...foreign,
          ...werft,
          ...allowed,
        ]);
        for (const id of new Set(asked)) {
          if (seen.has(id)) continue;
          const found = await directory.findBot(token, id);
          if (found !== null) keep(found);
        }
      }
    } catch (error) {
      if (error instanceof SlackRateLimitedError) {
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          `Slack is limiting ${error.method}; try again shortly`,
          { afterSeconds: error.retryAfterSeconds },
        );
      }
      if (error instanceof SlackApiError && isTokenGone(error)) {
        throw SLACK_NOT_INSTALLED();
      }
      if (error instanceof SlackApiError) {
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          `Slack did not answer ${error.method}; try again`,
          { afterSeconds: 5 },
        );
      }
      throw error;
    }
    return {
      allowed,
      bots,
      truncated: cursor !== null,
      refusalOf: (id) =>
        id === install.botUserId
          ? "slack_bot_own"
          : werft.has(id)
            ? "slack_bot_werft_agent"
            : foreign.has(id)
              ? "slack_bot_other_team"
              : "slack_bot_unknown",
    };
  }

  /**
   * A bot added must be a live bot of the install's Slack workspace; one
   * already allowed may stay after Slack lost it. Throws the one reason the
   * first refused id has, naming every refused id that shares it.
   */
  function assertAddable(
    ids: readonly string[],
    state: Awaited<ReturnType<typeof workspaceBots>>,
  ) {
    const live = new Set(
      state.bots.filter((bot) => !bot.deleted).map((b) => b.id),
    );
    const before = new Set(state.allowed);
    const refused = ids.filter((id) => !before.has(id) && !live.has(id));
    const [first] = refused;
    if (first === undefined) return;
    const reason = state.refusalOf(first);
    throw new SessionServiceError(
      "BAD_REQUEST",
      "Only a live bot of the agent's Slack workspace can be allowed",
      undefined,
      {
        reason_code: reason,
        user_ids: refused.filter((id) => state.refusalOf(id) === reason),
      },
    );
  }

  async function create(
    workspaceId: string,
    agentId: string,
    actor: SurfaceAppActor,
    request: CreateSlackAppRequest,
  ): Promise<CreateSlackAppResponse> {
    const { apps, tokens } = ready();
    if (deps.consoleOrigin === null) throw NO_CONSOLE_ORIGIN();
    const begun = await apps.beginAgentApp({
      workspaceId,
      agentId,
      actor,
      redirectUrl: slackAppRedirectUrl(deps.consoleOrigin, agentId),
      newId: newId(),
      staleBefore: staleBefore(),
      replaceUncertain: request.replace_uncertain,
    });
    switch (begun.outcome) {
      case "agent_not_found":
        throw NOT_FOUND();
      case "agent_not_active":
        throw new SessionServiceError(
          "AGENT_NOT_ACTIVE",
          "Publish this agent before creating its Slack app",
        );
      case "actor_inactive":
        throw ACTOR_INACTIVE();
      case "outranked":
        throw OUTRANKED();
      case "creating":
        throw creating(begun.app, begun.uncertain);
      case "exists": {
        if (begun.app.state !== "created") {
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "This agent's Slack app is being deleted",
          );
        }
        return {
          slack_app: slackAppView(begun.app),
          created: false,
          warnings: await agentWarnings(workspaceId, agentId),
        };
      }
    }
    const manifest = manifestOf(begun.app, begun.agent);
    const previousTokenUser = await apps.lastTokenUser(workspaceId);
    let called = false;
    let created: { app: CreatedSurfaceApp; tokenUserId: string };
    try {
      created = await tokens.withToken(workspaceId, async (token, issuer) => {
        called = true;
        return {
          app: await api.createApp(token, manifest),
          tokenUserId: issuer,
        };
      });
    } catch (error) {
      const refused =
        !called ||
        (error instanceof SlackApiError && error.answered) ||
        (error instanceof SessionServiceError &&
          error.code === "CONFIG_TOKEN_INVALID");
      if (!refused) throw answerLost("apps.manifest.create");
      await apps.failCreate(workspaceId, begun.app.id);
      if (error instanceof SlackApiError) throw refuse(error);
      throw error;
    }
    const record = await recordCreatedSlackApp(apps, cleanups(), {
      workspaceId,
      slackAppId: begun.app.id,
      created: created.app,
      tokenUserId: created.tokenUserId,
      tokenTeamId: await tokenTeamOf(tokens, workspaceId, created.tokenUserId),
    });
    if (record === null) throw answerLost("apps.manifest.create");
    deps.onAgentAppChanged?.(agentId);
    if (begun.agent.assistant && record.appId) {
      await setAssistantIcon(workspaceId, record.appId);
    }
    const warnings: SlackWarning[] =
      previousTokenUser !== null && previousTokenUser !== created.tokenUserId
        ? [
            {
              code: "config_token_issuer_changed",
              previous_user_id: previousTokenUser,
              user_id: created.tokenUserId,
            },
          ]
        : [];
    return {
      slack_app: slackAppView(record),
      created: true,
      warnings: [...warnings, ...(await agentWarnings(workspaceId, agentId))],
    };
  }

  /** An app without its picture works as it is, so a failure is logged. */
  async function setAssistantIcon(workspaceId: string, appId: string) {
    const { assistantIcon } = deps;
    if (assistantIcon === undefined) return;
    try {
      await ready().tokens.withToken(workspaceId, (token) =>
        assistantIcon(token, appId),
      );
    } catch (error) {
      deps.logger?.warn("The assistant's Slack app got no icon", {
        app_id: appId,
        error: error instanceof SlackApiError ? error.code : "not_sent",
      });
    }
  }

  const service = {
    async createAgentApp(
      caller: Caller,
      agentId: string,
      request: CreateSlackAppRequest,
    ): Promise<CreateSlackAppResponse> {
      await permitAgent(caller, agentId);
      // Slack may still hold the app given up on, which only an owner can see
      // to: making it again takes more than making it.
      if (request.replace_uncertain) {
        await permitWorkspace(caller, caller.ownerId);
      }
      return create(
        caller.ownerId,
        agentId,
        actorOf(
          caller,
          request.replace_uncertain ? WORKSPACE_ACTION : SLACK_INSTALL_ACTION,
        ),
        request,
      );
    },

    async getAgentApp(
      caller: Caller,
      agentId: string,
    ): Promise<GetSlackAppResponse> {
      await readAgent(caller, agentId);
      const { apps, tokens } = ready();
      const record = await apps.findForAgent(caller.ownerId, agentId);
      const token = await tokens.describe(caller.ownerId);
      if (
        record === null &&
        (await apps.getSettings(caller.ownerId, agentId)) === null
      )
        throw NOT_FOUND();
      return {
        slack_app: record === null ? null : currentView(record, token.issuer),
        event_url: await eventsUrlOf(agentId),
        events: record?.events ?? {
          state: "pending",
          checked_at: null,
          url: null,
        },
        manifest_sync: record?.manifestSync ?? null,
        ...approvalOf(record),
        warnings: [
          ...issuerWarnings(record, token.issuer),
          ...(await agentWarnings(caller.ownerId, agentId)),
        ],
        config_token: token.state,
      };
    },

    async getAgentAppManifest(caller: Caller, agentId: string) {
      await readAgent(caller, agentId);
      const { apps } = ready();
      const record = await apps.findForAgent(caller.ownerId, agentId);
      const agent = await apps.manifestAgent(caller.ownerId, agentId);
      if (record === null || agent === null) throw NOT_FOUND();
      return manifestOf(record, agent, {
        eventsUrl: (await eventsUrlOf(agentId)) ?? undefined,
      });
    },

    async getAgentAppSettings(
      caller: Caller,
      agentId: string,
    ): Promise<SlackAppSettings> {
      await readAgent(caller, agentId);
      const settings = await ready().apps.getSettings(caller.ownerId, agentId);
      if (settings === null) throw NOT_FOUND();
      return settings;
    },

    async putAgentAppSettings(
      caller: Caller,
      agentId: string,
      settings: SlackAppSettings,
    ): Promise<SlackAppSettings> {
      await permitAgent(caller, agentId);
      const result = await ready().apps.putSettings({
        workspaceId: caller.ownerId,
        agentId,
        actor: actorOf(caller, SLACK_INSTALL_ACTION),
        settings,
      });
      if (result === "not_found") throw NOT_FOUND();
      if (result === "actor_inactive") throw ACTOR_INACTIVE();
      if (result === "outranked") throw OUTRANKED();
      return settings;
    },

    async getAgentAppBots(
      caller: Caller,
      agentId: string,
    ): Promise<GetSlackAppBotsResponse> {
      await readAgent(caller, agentId);
      const { allowed, bots, truncated } = await workspaceBots(
        await botSource(caller.ownerId, agentId),
      );
      return { items: botItems(allowed, bots, truncated), truncated };
    },

    /**
     * Saves the bots the agent answers. A bot added must be a live bot of
     * the install's Slack workspace and not the agent's own; one already
     * allowed may stay after Slack lost it, shown as gone. A save that adds
     * nothing reads Slack only after it, and still saves when Slack does
     * not answer.
     */
    async putAgentAppBots(
      caller: Caller,
      agentId: string,
      request: PutSlackAppBotsRequest,
    ): Promise<GetSlackAppBotsResponse> {
      await permitAgent(caller, agentId);
      const source = await botSource(caller.ownerId, agentId);
      // A whole list is saved only when it is the saved one: it adds nothing.
      const added = request.add_user_ids ?? [];
      const adds = added.some((id) => !source.allowed.includes(id));
      const checked = adds ? await workspaceBots(source, added) : null;
      if (checked !== null) assertAddable(added, checked);
      const result = await ready().apps.putAllowedBots({
        workspaceId: caller.ownerId,
        agentId,
        actor: actorOf(caller, SLACK_INSTALL_ACTION),
        change: listChangeOf(
          request.allowed_user_ids,
          added,
          request.remove_user_ids,
        ),
      });
      if (result === "list_changed") throw LIST_CHANGED();
      if (result === "not_found") throw NOT_FOUND();
      if (result === "actor_inactive") throw ACTOR_INACTIVE();
      if (result === "outranked") throw OUTRANKED();
      const state =
        checked ??
        (await workspaceBots(source).catch((error: unknown) => {
          // Saved already: Slack's failure only leaves the list unread.
          if (error instanceof SessionServiceError) return null;
          throw error;
        }));
      const { bots, truncated } = state ?? { bots: [], truncated: true };
      const allowed = result.allowedBotUserIds.filter(
        (id) => !source.werft.has(id),
      );
      return { items: botItems(allowed, bots, truncated), truncated };
    },

    async listMadeApps(
      caller: Caller,
      workspaceId: string,
    ): Promise<ListWorkspaceSlackAppsResponse> {
      await permitWorkspace(caller, workspaceId);
      const { apps, tokens } = ready();
      const { issuer } = await tokens.describe(workspaceId);
      const view = (made: MadeSurfaceApp[]) =>
        made.map(({ app, agent }) => ({
          slack_app: currentView(app, issuer),
          agent,
        }));
      return {
        items: view(await apps.listMade(workspaceId)),
        left_in_slack: view(await apps.listLeftInSlack(workspaceId)),
      };
    },

    async deleteApp(
      caller: Caller,
      workspaceId: string,
      slackAppId: string,
      cleanup: { asked?: boolean } = {},
    ): Promise<DeleteSlackAppResponse> {
      if (workspaceId !== caller.ownerId) throw NOT_FOUND();
      const { apps } = ready();
      const found = await apps.find(workspaceId, slackAppId);
      if (found === null) throw NOT_FOUND();
      const action =
        found.agentId === null ? WORKSPACE_ACTION : SLACK_INSTALL_ACTION;
      await requirePermitted(
        authorization,
        caller,
        action,
        found.agentId === null
          ? { kind: "workspace", id: workspaceId }
          : { kind: "agent", id: found.agentId },
      );
      requireConsole(caller);
      // Werft's side closes first, whatever Slack can be reached for.
      const finished = await apps.deleteApp({
        workspaceId,
        slackAppId,
        actor: actorOf(caller, action),
      });
      switch (finished.outcome) {
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "creating":
          throw creating(finished.app, true);
        case "settled":
          // Already deleted: what is left in Slack has its own tries.
          return { slack_app: slackAppView(finished.app), slack_cleanup: null };
      }
      if (finished.app.agentId !== null) {
        deps.onAgentAppChanged?.(finished.app.agentId);
      }
      // While the token still works: the cleanup gives it back.
      if (finished.lastNotice !== null && finished.botToken !== null) {
        await deps.lastNotice?.(finished.lastNotice, finished.botToken);
      }
      const tried = {
        workspaceId,
        slackAppId: finished.slackAppId,
        appId: finished.appId,
        maker: finished.maker,
        botTokenUnreadable: finished.botTokenUnreadable,
        deleteRefused: finished.deleteRefused,
        attempt: finished.attempt,
        botToken: finished.botToken,
      };
      const slackCleanup = await cleanups().run(tried, cleanup);
      return {
        // Read again: the bot token goes once Slack no longer takes it.
        slack_app: slackAppView(
          (await apps.find(workspaceId, slackAppId)) ?? finished.app,
        ),
        slack_cleanup: slackCleanup,
      };
    },

    /** An owner's try at the Slack side of a delete that stopped. */
    async recheckDeletedApp(
      caller: Caller,
      workspaceId: string,
      slackAppId: string,
    ): Promise<DeleteSlackAppResponse> {
      await permitWorkspace(caller, workspaceId);
      const { apps } = ready();
      const begun = await apps.recheckCleanup({
        workspaceId,
        slackAppId,
        actor: actorOf(caller, WORKSPACE_ACTION),
      });
      switch (begun.outcome) {
        case "not_found":
          throw NOT_FOUND();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "settled":
          // An earlier release's delete, cut short: finished as a new one.
          if (begun.app.state === "deleting") {
            return service.deleteApp(caller, workspaceId, slackAppId, {
              asked: true,
            });
          }
          return { slack_app: slackAppView(begun.app), slack_cleanup: null };
      }
      return {
        slack_app: slackAppView(begun.app),
        slack_cleanup: await cleanups().run(begun.tried, { asked: true }),
      };
    },

    updateAgentAppManifest,

    /**
     * Sends an agent's app all it needs, with the events address in effect.
     * `exported` is the manifest Slack has for it, where it was just read.
     */
    async sendAgentAppManifest(
      app: Pick<SurfaceAppRecord, "id" | "workspaceId" | "agentId">,
      exported?: unknown,
    ): Promise<{ permissionsUpdated: boolean }> {
      if (app.agentId === null) throw NOT_FOUND();
      const eventsUrl = await eventsUrlOf(app.agentId);
      if (eventsUrl === null) throw EVENTS_URL_UNSET();
      return updateAgentAppManifest(app.workspaceId, app.id, eventsUrl, {
        exported,
      });
    },

    /**
     * Sends the app its agent's introduction and starter questions as they
     * are now, with the scopes and events Slack has for it. False when there
     * is no address for its events, or its manifest is not one to replace
     * without a person.
     */
    async sendAgentIntroduction(app: {
      slackAppId: string;
      workspaceId: string;
      agentId: string;
    }): Promise<boolean> {
      const { apps, tokens } = ready();
      const { workspaceId, slackAppId } = app;
      const eventsUrl = await eventsUrlOf(app.agentId);
      const appId = (await apps.find(workspaceId, slackAppId))?.appId;
      if (eventsUrl === null || !appId) return false;
      const exported = await tokens.withToken(workspaceId, (token) =>
        api.exportApp(token, appId),
      );
      const permissions = slackPermissionsHeld(exported);
      if (permissions === null) return false;
      await updateAgentAppManifest(workspaceId, slackAppId, eventsUrl, {
        permissions,
        exported,
      });
      return true;
    },

    /**
     * Sends the app's manifest with its Request URL again. Slack need not
     * check an unchanged URL again; a check it does send arrives as a
     * url_verification.
     */
    async recheckAgentAppEvents(
      caller: Caller,
      agentId: string,
    ): Promise<RecheckSlackAppEventsResponse> {
      await permitAgent(caller, agentId);
      const record = await ready().apps.findForAgent(caller.ownerId, agentId);
      if (record === null) throw NOT_FOUND();
      const { permissionsUpdated } = await service.sendAgentAppManifest(record);
      return {
        ...(await service.getAgentApp(caller, agentId)),
        reinstall_required: permissionsUpdated,
      };
    },

    /**
     * Run once at each start of the API: an agent app whose manifest in
     * Slack differs from this build's in its bot events only is sent its
     * whole manifest, which Slack takes without a new install. One whose
     * scopes differ, or that has no event subscription yet, is left alone.
     * What could not be done is recorded on the app and tried again at the
     * next start or recheck. The assistants' `only` are checked on a timer
     * too: their name follows the primary owner's language.
     */
    async syncAgentAppManifests(only?: "assistant"): Promise<{
      checked: number;
      sent: number;
      failed: number;
    }> {
      const summary = { checked: 0, sent: 0, failed: 0 };
      if (deps.apps === null || deps.tokens === null) return summary;
      const { apps } = deps;
      const tokenActive = new Map<string, boolean>();
      for (const target of await apps.listAgentAppsForManifestCheck(only)) {
        const at = now();
        const claimed = await apps.claimManifestCheck({
          workspaceId: target.workspaceId,
          slackAppId: target.slackAppId,
          at,
          staleBefore: new Date(at.getTime() - SLACK_MANIFEST_CHECK_STALE_MS),
        });
        // Another check holds the app; only a grant never read is read here.
        if (!claimed) {
          await refreshBotScopes(target.workspaceId, target.slackAppId, {
            onlyUnknown: true,
          });
          continue;
        }
        summary.checked += 1;
        const outcome = await checkAgentAppManifest(target, tokenActive).catch(
          (error: unknown) => {
            deps.logger?.warn("Slack app manifest check failed", {
              slack_app_id: target.slackAppId,
              error: error instanceof Error ? error.name : "unknown",
            });
            return "failed" as const;
          },
        );
        if (outcome === "sent") summary.sent += 1;
        if (outcome === "failed") summary.failed += 1;
      }
      return summary;
    },
    /**
     * After the events address changed: every created agent app of every
     * workspace (or those of `slackAppIds`) is sent its manifest with the
     * address in effect, as a recheck sends it, all at once: Slack's rate
     * limit is per workspace and minute, which going one by one would not
     * keep to either. A Retry-After is not waited out, and the answer waits
     * at most `waitMs`, under the API's request deadline: an app still in
     * flight then is answered `sending`, and records its own outcome on the
     * app as its manifest_sync when Slack answers, as every send does.
     */
    async resendAgentAppEvents(
      slackAppIds?: readonly string[],
      waitMs = 20_000,
    ): Promise<SlackEventsUpdate[]> {
      // The wait counts from here: reading the apps is part of it.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      });
      const wanted = slackAppIds === undefined ? null : new Set(slackAppIds);
      const listed =
        deps.apps === null || deps.tokens === null
          ? []
          : (await deps.apps.listAgentAppsForManifestCheck()).filter(
              (target) => wanted === null || wanted.has(target.slackAppId),
            );
      const notFound = (slackAppId: string): SlackEventsUpdate => ({
        slack_app_id: slackAppId,
        agent_id: null,
        name: null,
        outcome: "failed",
        reason_code: "not_found",
      });
      /**
       * Sends one app the address in effect until a send finds it unchanged: a
       * save made while one was in flight is what the app is left on.
       */
      async function resendEvents(
        target: (typeof listed)[number],
      ): Promise<SlackEventsUpdate> {
        const { apps } = ready();
        const { workspaceId, slackAppId, agentId } = target;
        const agent = await apps.manifestAgent(workspaceId, agentId);
        if (agent === null) return notFound(slackAppId);
        names.set(slackAppId, agent.name);
        const failed = (
          reason_code: SlackEventsUpdateFailure,
        ): SlackEventsUpdate => ({
          slack_app_id: slackAppId,
          agent_id: agentId,
          name: agent.name,
          outcome: "failed",
          reason_code,
        });
        let reinstall = false;
        for (;;) {
          const eventsUrl = await eventsUrlOf(agentId);
          if (eventsUrl === null) {
            await recordManifestSync(
              workspaceId,
              slackAppId,
              "events_url_unset",
            );
            return failed("events_url_unset");
          }
          try {
            const { permissionsUpdated } = await updateAgentAppManifest(
              workspaceId,
              slackAppId,
              eventsUrl,
            );
            reinstall ||= permissionsUpdated;
          } catch (error) {
            if (
              error instanceof SessionServiceError &&
              error.code === "NOT_FOUND"
            )
              return notFound(slackAppId);
            deps.logger?.warn("Slack app events address not sent", {
              slack_app_id: slackAppId,
              error: error instanceof Error ? error.name : "unknown",
            });
            // updateAgentAppManifest recorded why on the app.
            const record = await apps.find(workspaceId, slackAppId);
            return failed(record?.manifestSync?.error ?? "no_answer");
          }
          if ((await eventsUrlOf(agentId)) === eventsUrl) {
            return {
              slack_app_id: slackAppId,
              agent_id: agentId,
              name: agent.name,
              outcome: "updated",
              reinstall_required: reinstall,
            };
          }
        }
      }
      const answered = new Map<string, SlackEventsUpdate>();
      // Known once the app's agent is read, inside the wait like the send.
      const names = new Map<string, string>();
      const sending = Promise.all(
        listed.map(async (target) => {
          const update = await resendEvents(target).catch(
            (error: unknown): SlackEventsUpdate => {
              deps.logger?.warn("Slack app events address not sent", {
                slack_app_id: target.slackAppId,
                error: error instanceof Error ? error.name : "unknown",
              });
              return {
                slack_app_id: target.slackAppId,
                agent_id: target.agentId,
                name: names.get(target.slackAppId) ?? null,
                outcome: "failed",
                reason_code: "no_answer",
              };
            },
          );
          answered.set(target.slackAppId, update);
        }),
      );
      await Promise.race([sending, waited]);
      clearTimeout(timer);
      const found = new Set(listed.map((target) => target.slackAppId));
      return [
        ...listed.map(
          (target): SlackEventsUpdate =>
            answered.get(target.slackAppId) ?? {
              slack_app_id: target.slackAppId,
              agent_id: target.agentId,
              name: names.get(target.slackAppId) ?? null,
              outcome: "sending",
            },
        ),
        ...[...(wanted ?? [])].filter((id) => !found.has(id)).map(notFound),
      ];
    },
  };
  return service;

  /**
   * Sends the whole manifest for one of the workspace's own apps: the only
   * way one reaches Slack after creation. The app id is read from
   * `slack_apps`, never taken from a caller, so the token cannot be pointed at
   * an app the platform did not make here. `read.permissions` are what may
   * be sent with no person's approval; otherwise the app's features say. What
   * the app sets that this build has no say in goes back as it is, out of
   * `read.exported` where the manifest was just read.
   */
  async function updateAgentAppManifest(
    workspaceId: string,
    slackAppId: string,
    eventsUrl: string,
    read?: { permissions?: SlackAppPermissions; exported: unknown },
  ): Promise<{ permissionsUpdated: boolean }> {
    const { apps, tokens } = ready();
    const record = await apps.find(workspaceId, slackAppId);
    if (record?.state !== "created" || !record.appId || !record.agentId) {
      throw NOT_FOUND();
    }
    const agent = await apps.manifestAgent(workspaceId, record.agentId);
    if (agent === null) throw NOT_FOUND();
    const appId = record.appId;
    // A Request URL is verified once Slack reaches it with a signed request
    // (slack-events-service); a verified app stays verified when its URL
    // moves. Written before the call so a challenge Slack sends while the
    // update is in flight is kept.
    const moved = (record.events?.url ?? null) !== eventsUrl;
    await apps.registerEventsUrl(
      workspaceId,
      slackAppId,
      eventsUrl,
      now().toISOString(),
    );
    try {
      const sent = await tokens.withToken(workspaceId, async (token) => {
        const tasksTab = slackTasksTab(
          read?.exported ?? (await api.exportApp(token, appId)),
        );
        return api.updateApp(
          token,
          appId,
          manifestOf(record, agent, {
            eventsUrl,
            permissions: read?.permissions,
            tasksTab,
          }),
        );
      });
      await recordManifestSync(workspaceId, slackAppId, null);
      return sent;
    } catch (error) {
      // An unanswered call may still have reached Slack, whose challenge
      // then left `verified`. Any other failure, a refused token included,
      // leaves Slack on the old URL whatever `verified` the store holds.
      const failed = {
        state: "failed",
        checked_at: now().toISOString(),
        error: "events_registration_failed",
      } as const;
      const unanswered = error instanceof SlackApiError && !error.answered;
      if (moved && !unanswered)
        await apps.setEvents(workspaceId, slackAppId, failed);
      else await apps.setEventsUnlessVerified(workspaceId, slackAppId, failed);
      const unsent = manifestSyncErrorOf(error);
      if (unsent !== null)
        await recordManifestSync(workspaceId, slackAppId, unsent);
      if (error instanceof SlackApiError) {
        throw error.answered ? refuse(error) : answerLost(error.method);
      }
      throw error;
    }
  }

  /** A failure to record is logged: it must not hide what Slack answered. */
  async function recordManifestSync(
    workspaceId: string,
    slackAppId: string,
    error: SlackManifestSyncError | null,
  ) {
    try {
      await ready().apps.setManifestSync(workspaceId, slackAppId, {
        error,
        checkedAt: now(),
      });
    } catch (failure) {
      deps.logger?.warn("Slack app manifest check not recorded", {
        slack_app_id: slackAppId,
        error: failure instanceof Error ? failure.name : "unknown",
      });
    }
  }

  /**
   * Calls once more after a Retry-After short enough to wait out; one app's
   * check shares `budget`, so it waits at most once.
   */
  async function paced<T>(
    budget: { waited: boolean },
    call: () => Promise<T>,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      const wait = rateLimitOf(error);
      if (
        wait === null ||
        wait > MANIFEST_RATE_WAIT_MAX_SECONDS ||
        budget.waited
      )
        throw error;
      budget.waited = true;
      await sleep(wait * 1000);
      return call();
    }
  }

  /**
   * Reads the scopes the app's bot token holds now (`auth.test`), which an
   * install made before the grant was recorded lacks. A failure keeps what
   * was known.
   */
  async function refreshBotScopes(
    workspaceId: string,
    slackAppId: string,
    options: { onlyUnknown?: boolean } = {},
  ) {
    const secrets = deps.bots?.secrets;
    if (secrets === undefined) return;
    try {
      const { apps } = ready();
      // A token stored after this read (a new install) has a new version, and
      // the scopes read with the old one are dropped.
      const before = await apps.find(workspaceId, slackAppId);
      const tokenVersion = before?.secrets.slack_bot_token?.secretVersion;
      if (before?.state !== "created" || tokenVersion === undefined) return;
      if (options.onlyUnknown && (before.botScopes ?? null) !== null) return;
      const botToken = await secrets.get({
        workspaceId,
        owner: { kind: "slack_app", id: slackAppId },
        purpose: "slack_bot_token",
      });
      if (botToken === null) return;
      const scopes = await api.botScopes(botToken);
      if (scopes !== null)
        await apps.setBotScopes(workspaceId, slackAppId, scopes, tokenVersion);
    } catch (error) {
      deps.logger?.warn("Slack bot token scopes not read", {
        slack_app_id: slackAppId,
        ...(error instanceof SlackApiError
          ? { slack_error: error.code, answered: error.answered }
          : { error: error instanceof Error ? error.name : "unknown" }),
      });
    }
  }

  async function checkAgentAppManifest(
    target: { workspaceId: string; slackAppId: string; agentId: string },
    tokenActive: Map<string, boolean>,
  ): Promise<"current" | "sent" | "left" | "failed"> {
    const { apps, tokens } = ready();
    const { workspaceId, slackAppId, agentId } = target;
    // Needs only the bot token, so it runs whatever the config token's state.
    await refreshBotScopes(workspaceId, slackAppId);
    let active = tokenActive.get(workspaceId);
    if (active === undefined) {
      active = (await tokens.describe(workspaceId)).state === "active";
      tokenActive.set(workspaceId, active);
    }
    if (!active) {
      await recordManifestSync(
        workspaceId,
        slackAppId,
        "config_token_inactive",
      );
      return "failed";
    }
    const record = await apps.find(workspaceId, slackAppId);
    if (record?.state !== "created" || !record.appId) return "left";
    const { appId } = record;
    const budget = { waited: false };
    let exported: unknown;
    try {
      exported = await paced(budget, () =>
        tokens.withToken(workspaceId, (token) => api.exportApp(token, appId)),
      );
    } catch (error) {
      const unread = manifestSyncErrorOf(error);
      if (unread === null) throw error;
      if (unread === "config_token_inactive")
        tokenActive.set(workspaceId, false);
      await recordManifestSync(workspaceId, slackAppId, unread);
      return "failed";
    }
    const agent = await apps.manifestAgent(workspaceId, agentId);
    if (agent === null) return "left";
    const eventsUrl = await eventsUrlOf(agentId);
    const drift = agentManifestDrift(exported, record, (permissions) =>
      manifestOf(record, agent, {
        // With no address now, still what a finalized app is to have.
        eventsUrl: eventsUrl ?? record.events?.url ?? undefined,
        permissions,
        tasksTab: slackTasksTab(exported),
      }),
    );
    if (drift.state === "current") {
      await recordManifestSync(workspaceId, slackAppId, null);
      return "current";
    }
    if (drift.state !== "settings") {
      // A scope change waits for a person's approval; the rest is Finalize's,
      // or not an agent app manifest at all.
      if (drift.state !== "unsubscribed")
        deps.logger?.warn("Slack app manifest left as it is", {
          slack_app_id: slackAppId,
          drift: drift.state,
        });
      // Nothing is left to send on its own: an earlier failure no longer holds.
      await recordManifestSync(workspaceId, slackAppId, null);
      return "left";
    }
    if (eventsUrl === null) {
      await recordManifestSync(workspaceId, slackAppId, "events_url_unset");
      return "failed";
    }
    try {
      // Records its own outcome on the app.
      await paced(budget, () =>
        updateAgentAppManifest(workspaceId, slackAppId, eventsUrl, {
          permissions: drift.send,
          exported,
        }),
      );
      return "sent";
    } catch {
      return "failed";
    }
  }
}

/** The one place an agent and its app become the manifest Slack is sent. */
function manifestOf(
  record: SurfaceAppRecord,
  agent: SurfaceAppAgent,
  sent: {
    eventsUrl?: string | undefined;
    permissions?: SlackAppPermissions | undefined;
    tasksTab?: boolean | undefined;
  } = {},
) {
  return buildAgentAppManifest({
    name: agent.name,
    botName: agent.slug,
    description: agent.role,
    ...(agent.assistant && assistantAppNames(agent.assistant)),
    questions: agent.questions,
    language: agent.language,
    redirectUrl: record.redirectUrl,
    eventsUrl: sent.eventsUrl,
    permissions: sent.permissions ?? slackAppPermissions(record),
    // A person's tasks with the assistant are not shown in Slack's own tab.
    tasksTab: agent.assistant ? false : sent.tasksTab,
  });
}

/** What an installed app lacks, in both of the read's shapes. */
function approvalOf(
  record: SurfaceAppRecord | null,
): Pick<GetSlackAppResponse, "reauthorization" | "missing_features"> {
  const missing =
    record?.state === "created" && record.secrets.slack_bot_token !== null
      ? missingSlackFeatures(record)
      : [];
  const scopes = missing.flatMap((feature) => feature.scopes);
  return {
    reauthorization: scopes.length === 0 ? null : { missing_scopes: scopes },
    missing_features: missing,
  };
}

/** What a manifest check records for a failure; null for one it cannot name. */
export function manifestSyncErrorOf(
  error: unknown,
): SlackManifestSyncError | null {
  if (error instanceof SlackApiError)
    return error.answered ? "slack_refused" : "no_answer";
  if (
    error instanceof SessionServiceError &&
    error.code === "CONFIG_TOKEN_INVALID"
  )
    return "config_token_inactive";
  // A config token rotation Slack did not answer, or rate-limited.
  if (
    error instanceof SessionServiceError &&
    error.code === "BACKEND_UNAVAILABLE"
  ) {
    if (error.cause instanceof SlackApiError)
      return manifestSyncErrorOf(error.cause);
    return rateLimitOf(error) === null ? "no_answer" : "slack_refused";
  }
  return null;
}

/** Slack's Retry-After seconds when it rate-limited the call; else null. */
function rateLimitOf(error: unknown): number | null {
  if (error instanceof SlackRateLimitedError) return error.retryAfterSeconds;
  if (!(error instanceof SessionServiceError)) return null;
  if (error.cause instanceof SlackRateLimitedError)
    return error.cause.retryAfterSeconds;
  return (error.details as { slack_error?: unknown } | null)?.slack_error ===
    "ratelimited"
    ? (error.retry?.afterSeconds ?? null)
    : null;
}
