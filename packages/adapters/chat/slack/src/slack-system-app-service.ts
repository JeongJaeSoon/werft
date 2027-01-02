import {
  type CompleteSlackSystemAppInstallRequest,
  type CompleteSlackSystemAppInstallResponse,
  type DisconnectSlackSystemAppResponse,
  SLACK_INSTALL_STATE_TTL_SECONDS,
  SLACK_SYSTEM_BOT_SCOPES,
  type SlackManifestSyncError,
  type SlackSystemApp,
  type StartSlackInstallResponse,
  type TestSlackSystemAppResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  delay,
  hashToken,
  type MemberNoticeInput,
  type MemberNoticeQueued,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  type SecretStore,
  SessionServiceError,
  type SurfaceAppEvents,
  type SurfaceAppLookup,
  type SurfaceAppRecord,
  type SurfaceSystemAppRefusal,
  type SurfaceSystemAppStore,
  type SurfaceSystemInstall,
} from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import {
  manifestSyncErrorOf,
  requireTokenTeam,
  SLACK_MANIFEST_CHECK_STALE_MS,
  type SlackAppService,
} from "./slack-app-service.ts";
import { slackBotToken } from "./slack-bot-token.ts";
import {
  SLACK_APP_GONE_CODES,
  SlackApiError,
  type SlackConfigApi,
  type SlackInstallApi,
} from "./slack-config-api.ts";
import {
  configTokenInvalid,
  makersAppRead,
  type SlackConfigTokens,
} from "./slack-config-token.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import {
  rejected,
  slackCallFailed,
  stateInvalid,
} from "./slack-install-service.ts";
import type { SlackLinkAppService } from "./slack-link-app-service.ts";
import {
  buildLinkAppManifest,
  linkAppNames,
  renamedLinkAppManifest,
  slackSystemAuthorizeUrl,
  slackSystemInstallRedirectUrl,
} from "./slack-manifest.ts";
import type { SlackLastNotice } from "./slack-member-notice.ts";
import type {
  SlackBotAccount,
  SlackSystemAppApi,
} from "./slack-system-app-api.ts";
import { isTokenGone, isTokenRevoked } from "./slack-token-gone.ts";

const ACTION = "workspace.manage" as const;
/** How long the settings screen waits for Slack to say the install works. */
const CHECK_WAIT_MS = 3_000;

const FORBIDDEN_WEB_ONLY = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The workspace's Slack app is managed from a signed-in console session, not with an API key",
    undefined,
    { reason_code: "web_session_required" },
  );
const changed = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "The workspace's Slack app changed; try again",
  );
const cannotTell = (reason: "not_connected" | "not_linked") =>
  new SessionServiceError(
    "SLACK_NOT_INSTALLED",
    reason === "not_linked"
      ? "Your Slack account is not linked, so there is nobody to send this to"
      : "The workspace's Slack app is not installed",
    undefined,
    { reason_code: reason },
  );
const refused = (outcome: SurfaceSystemAppRefusal) =>
  outcome === "not_created"
    ? changed()
    : outcome === "outranked"
      ? OUTRANKED()
      : ACTOR_INACTIVE();

export type SlackSystemAppService = ReturnType<
  typeof createSlackSystemAppService
>;

/**
 * Installs and removes the workspace's own app, the one its members link
 * their accounts with, so that it can also send them notices. An owner does
 * it from the console; who linked what is never touched.
 */
export function createSlackSystemAppService(deps: {
  authorization: AuthorizationPolicy;
  store: SurfaceSystemAppStore;
  apps: Pick<SurfaceAppLookup, "linkAppClient" | "linkAppNaming"> &
    Pick<
      SurfaceAppEvents,
      "listLinkAppsForManifestCheck" | "claimManifestCheck" | "setManifestSync"
    >;
  secrets: Pick<SecretStore, "get">;
  tokens: SlackConfigTokens;
  linkApps: Pick<SlackLinkAppService, "createLinkApp">;
  slackApps: Pick<SlackAppService, "deleteApp">;
  api: SlackSystemAppApi &
    Pick<SlackInstallApi, "exchangeInstallCode"> &
    Pick<SlackConfigApi, "updateApp" | "exportApp" | "revokeBotToken">;
  notify: (input: MemberNoticeInput) => Promise<MemberNoticeQueued>;
  lastNotice: SlackLastNotice;
  /** The app's picture; null leaves Slack's own. */
  icon: () => Promise<Uint8Array<ArrayBuffer> | null>;
  logger: Pick<SlackInboxLogger, "warn">;
  now?: () => Date;
}) {
  const { api, apps, logger, secrets, store, tokens } = deps;
  const now = deps.now ?? (() => new Date());

  async function permitAdmin(caller: Caller, workspaceId: string) {
    if (workspaceId.toLowerCase() !== caller.ownerId) throw NOT_FOUND();
    await requirePermitted(deps.authorization, caller, ACTION, {
      kind: "workspace",
      id: caller.ownerId,
    });
    if (
      caller.subject.surface.kind !== "web" ||
      caller.subject.principal?.kind !== "user" ||
      !caller.actor?.userId
    ) {
      throw FORBIDDEN_WEB_ONLY();
    }
    return {
      workspaceId: caller.ownerId,
      userId: caller.actor.userId,
      actor: { principal: caller, action: ACTION },
    };
  }

  /** Asks Slack once whether the install's token works; null when unknown. */
  async function check(
    install: SurfaceSystemInstall,
  ): Promise<SlackBotAccount | null> {
    try {
      const token = await slackBotToken(
        secrets,
        install.workspaceId,
        install.slackAppId,
      );
      return token === null ? null : await api.botAccount(token);
    } catch (error) {
      if (isTokenRevoked(error)) await store.lost(install);
      return null;
    }
  }

  /**
   * The app, made now or, when it is there, sent the manifest of this build:
   * Slack's consent screen grants nothing the manifest does not ask for. One
   * removed in Slack is made again; linked accounts name no app, so they
   * stay.
   */
  async function preparedApp(
    caller: Caller,
    replaceUncertain: boolean,
  ): Promise<SurfaceAppRecord> {
    const workspaceId = caller.ownerId;
    const made = async () => {
      await deps.linkApps.createLinkApp(caller, {
        replace_uncertain: replaceUncertain,
      });
      const app = (await apps.linkAppClient(workspaceId))?.app;
      if (!app) throw changed();
      return app;
    };
    const app = (await apps.linkAppClient(workspaceId))?.app;
    if (!app?.appId) return made();
    requireTokenTeam(app, (await tokens.describe(workspaceId)).issuer);
    const { appId, createdByTokenUser: maker } = app;
    const naming = await apps.linkAppNaming(workspaceId);
    if (naming === null) throw NOT_FOUND();
    try {
      await tokens.withToken(workspaceId, (token) =>
        api.updateApp(
          token,
          appId,
          buildLinkAppManifest({ ...naming, redirectUrl: app.redirectUrl }),
        ),
      );
      await apps.setManifestSync(workspaceId, app.id, {
        error: null,
        checkedAt: now(),
      });
      return app;
    } catch (error) {
      if (
        maker !== null &&
        error instanceof SlackApiError &&
        error.answered &&
        SLACK_APP_GONE_CODES.has(error.code) &&
        (await makersAppRead(api, tokens, workspaceId, { appId, maker })).gone
      ) {
        // Its install ended in Slack, not by this caller, who is replacing it.
        for (const install of await store.installs(workspaceId)) {
          if (install.slackAppId === app.id) await store.lost(install);
        }
        await deps.slackApps.deleteApp(caller, workspaceId, app.id);
        return made();
      }
      return slackCallFailed(error);
    }
  }

  /**
   * Gives the app the name it goes by now. A failure is kept for the settings
   * screen; the notices go on under the name the app has.
   */
  async function syncName(target: {
    workspaceId: string;
    slackAppId: string;
    appId: string;
  }): Promise<"current" | "sent" | "failed"> {
    const { workspaceId, slackAppId, appId } = target;
    let outcome: "current" | "sent" | "failed";
    let failure: SlackManifestSyncError | null = null;
    try {
      const naming = await apps.linkAppNaming(workspaceId);
      if (naming === null) return "current";
      outcome = await tokens.withToken(workspaceId, async (token) => {
        const renamed = renamedLinkAppManifest(
          await api.exportApp(token, appId),
          naming,
        );
        if (renamed === null) return "current";
        await api.updateApp(token, appId, renamed);
        return "sent";
      });
    } catch (error) {
      outcome = "failed";
      failure = manifestSyncErrorOf(error) ?? "no_answer";
      // Without a token nothing was asked of Slack: the screen says enough.
      if (failure !== "config_token_inactive") {
        logger.warn("The workspace's Slack app was not renamed", {
          app_id: appId,
          error:
            error instanceof SlackApiError
              ? error.code
              : error instanceof Error
                ? error.name
                : typeof error,
        });
      }
    }
    await apps.setManifestSync(workspaceId, slackAppId, {
      error: failure,
      checkedAt: now(),
    });
    return outcome;
  }

  async function setIcon(workspaceId: string, appId: string) {
    try {
      const png = await deps.icon();
      if (png === null) return;
      await tokens.withToken(workspaceId, (token) =>
        api.setAppIcon(token, appId, png),
      );
    } catch (error) {
      logger.warn("Slack app icon not set", {
        app_id: appId,
        error: error instanceof SlackApiError ? error.code : "not_sent",
      });
    }
  }

  return {
    /** What the settings screen shows, as Slack has it now when it answers. */
    async get(
      caller: Caller,
      workspaceIdParam: string,
    ): Promise<SlackSystemApp> {
      const { workspaceId, userId } = await permitAdmin(
        caller,
        workspaceIdParam,
      );
      const [install] = await store.installs(workspaceId);
      const account =
        install === undefined
          ? null
          : await Promise.race([
              check(install),
              delay(CHECK_WAIT_MS).then(() => null),
            ]);
      const [app, token, client, naming] = await Promise.all([
        store.describe(workspaceId, userId),
        tokens.describe(workspaceId),
        apps.linkAppClient(workspaceId),
        apps.linkAppNaming(workspaceId),
      ]);
      if (naming === null) throw NOT_FOUND();
      return {
        ...app,
        app_name: linkAppNames(naming).name,
        manifest_sync: client?.app.manifestSync ?? null,
        install: app.install && {
          ...app.install,
          team_name: account?.teamName ?? null,
        },
        config_token: token.state,
      };
    },

    /** A fresh single-use link to Slack's consent screen for the app. */
    async start(
      caller: Caller,
      workspaceIdParam: string,
      request: { replace_uncertain: boolean },
    ): Promise<StartSlackInstallResponse> {
      const { workspaceId, userId } = await permitAdmin(
        caller,
        workspaceIdParam,
      );
      const app = await preparedApp(caller, request.replace_uncertain);
      const { appId, clientId } = app;
      if (appId === null || clientId === null) throw changed();
      await setIcon(workspaceId, appId);
      const teamId = (await tokens.describe(workspaceId)).issuer?.teamId;
      if (!teamId) throw configTokenInvalid("not_set");
      const at = now();
      const expiresAt = new Date(
        at.getTime() + SLACK_INSTALL_STATE_TTL_SECONDS * 1000,
      );
      const redirectUrl = slackSystemInstallRedirectUrl(app.redirectUrl);
      const state = mint("connectCheck");
      await store.issueState(
        hashToken(state),
        {
          workspaceId,
          slackAppId: app.id,
          actorUserId: userId,
          teamId,
          redirectUrl,
          expiresAt,
        },
        at,
      );
      return {
        authorize_url: slackSystemAuthorizeUrl({
          clientId,
          redirectUrl,
          state,
        }),
        expires_at: expiresAt.toISOString(),
      };
    },

    /**
     * Spends the state, then exchanges the code. Nothing is stored unless
     * Slack's answer names this app, the expected team, no enterprise and
     * every scope, and the token itself works there.
     */
    async complete(
      caller: Caller,
      workspaceIdParam: string,
      request: CompleteSlackSystemAppInstallRequest,
    ): Promise<CompleteSlackSystemAppInstallResponse> {
      const { workspaceId, userId, actor } = await permitAdmin(
        caller,
        workspaceIdParam,
      );
      const state = await store.consumeState(hashToken(request.state));
      if (state === null) throw stateInvalid("not_found");
      if (state.expiresAt.getTime() <= now().getTime()) {
        throw stateInvalid("expired");
      }
      if (state.workspaceId !== workspaceId) throw stateInvalid("workspace");
      if (state.actorUserId !== userId) throw stateInvalid("actor");
      const client = await apps.linkAppClient(workspaceId);
      if (
        client?.app.id !== state.slackAppId ||
        client.app.appId === null ||
        client.app.clientId === null
      ) {
        throw stateInvalid("app");
      }
      if (request.code === undefined) {
        throw new SessionServiceError(
          "SLACK_INSTALL_DENIED",
          "The install was not approved in Slack",
          undefined,
          { slack_error: request.error ?? "unknown" },
        );
      }
      const grant = await api
        .exchangeInstallCode({
          clientId: client.app.clientId,
          clientSecret: client.clientSecret,
          code: request.code,
          redirectUri: state.redirectUrl,
        })
        .catch(slackCallFailed);
      if (grant.appId !== client.app.appId) throw rejected("app");
      if (grant.enterpriseInstall) throw rejected("enterprise");
      if (grant.teamId !== state.teamId) throw rejected("team");
      const missing = SLACK_SYSTEM_BOT_SCOPES.filter(
        (scope) => !grant.scopes.includes(scope),
      );
      if (missing.length > 0) {
        throw rejected("scope", { missing_scopes: missing });
      }
      const account = await api
        .botAccount(grant.botToken)
        .catch(slackCallFailed);
      if (account.teamId !== state.teamId) throw rejected("team");
      const installed = await store.install({
        workspaceId,
        slackAppId: client.app.id,
        actor,
        teamId: account.teamId,
        botUserId: account.botUserId,
        botToken: grant.botToken,
        scopes: grant.scopes,
      });
      switch (installed.outcome) {
        case "installed":
          return { receipt_id: installed.receiptId };
        case "workspace_conflict":
          throw new SessionServiceError(
            "SLACK_INSTALL_CONFLICT",
            "This Slack app is already installed in that team for another workspace",
          );
        default:
          throw refused(installed.outcome);
      }
    },

    /**
     * Notices stop at once, whatever Slack can be reached for. The primary
     * owner is told, once, that they did, and the token is then given back.
     */
    async disconnect(
      caller: Caller,
      workspaceIdParam: string,
    ): Promise<DisconnectSlackSystemAppResponse> {
      const { workspaceId, actor } = await permitAdmin(
        caller,
        workspaceIdParam,
      );
      const ended = await store.disconnect({ workspaceId, actor });
      if (ended.outcome !== "disconnected") {
        throw ended.outcome === "not_created"
          ? cannotTell("not_connected")
          : refused(ended.outcome);
      }
      const { receiptId, botToken, lastNotice } = ended;
      if (lastNotice !== null && botToken !== null) {
        await deps.lastNotice(lastNotice, botToken);
      }
      const revoked =
        botToken !== null &&
        (await api.revokeBotToken(botToken).then(
          () => true,
          (error: unknown) => {
            if (isTokenGone(error)) return true;
            logger.warn("Slack app disconnected, its token not revoked", {
              workspace_id: workspaceId,
              error: error instanceof SlackApiError ? error.code : "not_sent",
            });
            return false;
          },
        ));
      return { receipt_id: receiptId, token_revoked: revoked };
    },

    /** Queues a notice to the caller alone, to see one arrive. */
    async test(
      caller: Caller,
      workspaceIdParam: string,
    ): Promise<TestSlackSystemAppResponse> {
      const { workspaceId, userId } = await permitAdmin(
        caller,
        workspaceIdParam,
      );
      const queued = await deps.notify({
        kind: "test",
        facts: {},
        workspaceId,
        userId,
        sourceKey: `test:${crypto.randomUUID()}`,
      });
      if (queued === "not_connected") throw cannotTell("not_connected");
      if (queued !== "queued") throw cannotTell("not_linked");
      return { status: "queued" };
    },

    /**
     * Renames every workspace's own app that goes by an outdated name, so an
     * upgrade or another language asks nothing of an owner.
     */
    async syncNames(): Promise<{
      checked: number;
      sent: number;
      failed: number;
    }> {
      const summary = { checked: 0, sent: 0, failed: 0 };
      for (const target of await apps.listLinkAppsForManifestCheck()) {
        const at = now();
        const claimed = await apps.claimManifestCheck({
          workspaceId: target.workspaceId,
          slackAppId: target.slackAppId,
          at,
          staleBefore: new Date(at.getTime() - SLACK_MANIFEST_CHECK_STALE_MS),
        });
        if (!claimed) continue;
        summary.checked += 1;
        const outcome = await syncName(target);
        if (outcome !== "current") summary[outcome] += 1;
      }
      return summary;
    },

    /** At start: finds the installs that ended while nothing was sent. */
    async checkInstalls(): Promise<void> {
      for (const install of await store.installs()) await check(install);
    },
  };
}
