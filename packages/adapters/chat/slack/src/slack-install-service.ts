import { randomBytes } from "node:crypto";
import {
  type CompleteSlackInstallRequest,
  type CompleteSlackInstallResponse,
  SLACK_INSTALL_STATE_TTL_SECONDS,
  type SlackAppApprovalReturn,
  type SlackFinalizeWarning,
  type StartSlackAppApprovalRequest,
  type StartSlackInstallResponse,
  slackAppPermissions,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AgentIdentityStore,
  type AuthorizationPolicy,
  agentIdentityView,
  type Caller,
  hashToken,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SECRET_STORE_OFF,
  type SecretStore,
  SessionServiceError,
  type SurfaceAppApprovalStore,
  type SurfaceAppLifecycle,
  type SurfaceAppLookup,
  type SurfaceAppRecord,
  type SurfaceInstallState,
  type SurfaceInstallStore,
  secretOwnerRef,
} from "@werft-ai/platform";
import { type SlackAppService, slackAppView } from "./slack-app-service.ts";
import { isCodeChannelTrial } from "./slack-code-channel-trial.ts";
import {
  SlackApiError,
  type SlackConfigApi,
  type SlackInstallApi,
} from "./slack-config-api.ts";
import {
  configTokenInvalid,
  type SlackConfigTokens,
  slackLacksApp,
} from "./slack-config-token.ts";
import { askedOfSlackApp, slackAuthorizeUrl } from "./slack-manifest.ts";

const ACTION = "binding.manage" as const;

/** What an install leaves behind, for the steps that follow it. */
export type SlackInstalled = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  appId: string;
  teamId: string;
  botUserId: string;
  installationId: string;
  identityId: string;
};

export type SlackFinalizeResult = {
  finalized: boolean;
  warnings: SlackFinalizeWarning[];
};

/**
 * Runs once the install is verified and the identity linked: registering
 * events, then the home channel and welcome, joined with
 * `composeSlackFinalize`. A step that cannot run says so in its result; one
 * that throws leaves the install in place and is reported as
 * `finalized: false`.
 */
export type SlackInstallFinalize = (
  installed: SlackInstalled,
) => Promise<SlackFinalizeResult>;

/**
 * The steps in order: every step runs, `finalized` only when all of them
 * did, warnings in step order. A step that throws stops the rest.
 */
export function composeSlackFinalize(
  ...steps: SlackInstallFinalize[]
): SlackInstallFinalize {
  return async (installed) => {
    const warnings: SlackFinalizeWarning[] = [];
    let finalized = true;
    for (const step of steps) {
      const result = await step(installed);
      finalized &&= result.finalized;
      warnings.push(...result.warnings);
    }
    return { finalized, warnings };
  };
}

type StateRefusal =
  | "not_found"
  | "expired"
  | "workspace"
  | "actor"
  | "agent"
  | "app";
type Rejection = "app" | "team" | "enterprise" | "scope" | "slack_error";

const FORBIDDEN_WEB_ONLY = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "Slack apps are installed from a signed-in console session, not with an API key",
    undefined,
    { reason_code: "web_session_required" },
  );
export const stateInvalid = (reason: StateRefusal) =>
  new SessionServiceError(
    "SLACK_INSTALL_STATE_INVALID",
    reason === "expired"
      ? "This install link has expired; start the install again"
      : "This install link is not valid for this session; start the install again",
    undefined,
    { reason_code: reason },
  );
export const rejected = (reason: Rejection, details: object = {}) =>
  new SessionServiceError(
    "SLACK_INSTALL_REJECTED",
    reason === "slack_error"
      ? "Slack refused the install"
      : "Slack's answer does not match this app; nothing was stored",
    undefined,
    { reason_code: reason, ...details },
  );
const slackUnavailable = (error: SlackApiError) =>
  new SessionServiceError(
    "BACKEND_UNAVAILABLE",
    `Slack did not answer ${error.method}; start the install again`,
    undefined,
    { reason_code: "slack_no_answer", ...slackCallDetails(error) },
  );
// Only what names the failure: never the request, the answer or a token.
const slackCallDetails = (error: SlackApiError) => ({
  slack_method: error.method,
  failure: error.failure,
  ...(error.httpStatus === null ? {} : { http_status: error.httpStatus }),
  ...(error.failure === "slack_error" ? { slack_error: error.code } : {}),
});
const appGone = (app: SurfaceAppRecord) =>
  new SessionServiceError(
    "SLACK_APP_GONE",
    "Slack no longer has this agent's app; delete it here and create it again",
    undefined,
    { slack_app_id: app.id, app_id: app.appId },
  );
const unsettled = (what: string) =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    `${what}; start the install again`,
  );

/** Why a store that read the app and the caller's right again wrote nothing. */
const refused = (outcome: "not_created" | "actor_inactive" | "outranked") =>
  outcome === "not_created"
    ? unsettled("This agent's Slack app changed")
    : outcome === "outranked"
      ? OUTRANKED()
      : ACTOR_INACTIVE();

/** A failure after the state was spent, naming the screen it was started from. */
const returningTo = (
  returnTo: SlackAppApprovalReturn | null,
  error: unknown,
) =>
  error instanceof SessionServiceError && returnTo !== null
    ? new SessionServiceError(error.code, error.message, error.retry, {
        ...(error.details as object | undefined),
        return_to: returnTo,
      })
    : error;

/** The bot token's name: the identity's `credential_ref` and `bot_token_ref`. */
export const slackBotTokenRef = (slackAppId: string) =>
  `${secretOwnerRef({ kind: "slack_app", id: slackAppId })}/slack_bot_token`;

export function slackCallFailed(error: unknown): never {
  if (error instanceof SlackApiError) {
    throw error.answered
      ? rejected("slack_error", slackCallDetails(error))
      : slackUnavailable(error);
  }
  throw error;
}

/** The person signed in to the console; an API key is refused. */
export function consoleUserOf(caller: Caller): string {
  if (
    caller.subject.surface.kind !== "web" ||
    caller.subject.principal?.kind !== "user" ||
    !caller.actor?.userId
  ) {
    throw FORBIDDEN_WEB_ONLY();
  }
  return caller.actor.userId;
}

export type SlackInstallService = ReturnType<typeof createSlackInstallService>;

export function createSlackInstallService(deps: {
  authorization: AuthorizationPolicy;
  /** The three are null when the API runs without a master key. */
  apps:
    | (Pick<SurfaceAppLookup, "findForAgent"> &
        Pick<SurfaceAppLifecycle, "storeBotToken">)
    | null;
  states: SurfaceInstallStore | null;
  approvals: Pick<SurfaceAppApprovalStore, "startApproval">;
  manifests: Pick<SlackAppService, "sendAgentAppManifest">;
  secrets: SecretStore | null;
  tokens: SlackConfigTokens | null;
  identities: AgentIdentityStore;
  api: SlackInstallApi & Pick<SlackConfigApi, "exportApp">;
  finalize?: SlackInstallFinalize;
  now?: () => Date;
}) {
  const { authorization, identities, api } = deps;
  const now = deps.now ?? (() => new Date());
  const finalize =
    deps.finalize ??
    (async (): Promise<SlackFinalizeResult> => ({
      finalized: true,
      warnings: [],
    }));

  function ready() {
    if (
      deps.apps === null ||
      deps.states === null ||
      deps.secrets === null ||
      deps.tokens === null
    ) {
      throw SECRET_STORE_OFF();
    }
    return {
      apps: deps.apps,
      states: deps.states,
      secrets: deps.secrets,
      tokens: deps.tokens,
    };
  }

  // The state is spent only after this, so a member, an API key or a
  // cross-site request cannot use up a link.
  async function permitAgent(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, ACTION, {
      kind: "agent",
      id: agentId,
    });
    return consoleUserOf(caller);
  }

  /** The agent's app and who asks, once Slack's consent screen can be shown for it. */
  async function installable(caller: Caller, agentId: string) {
    const userId = await permitAgent(caller, agentId);
    const { apps, tokens } = ready();
    const workspaceId = caller.ownerId;
    const app = await apps.findForAgent(workspaceId, agentId);
    if (app === null) throw NOT_FOUND();
    if (app.state === "creating") {
      throw new SessionServiceError(
        "SLACK_APP_CREATING",
        "This agent's Slack app is being created",
        undefined,
        { slack_app_id: app.id, uncertain: false },
      );
    }
    const { clientId, appId } = app;
    if (app.state !== "created" || clientId === null || appId === null) {
      throw unsettled("This agent's Slack app is being deleted");
    }
    const issuer = (await tokens.describe(workspaceId)).issuer;
    const teamId = issuer?.teamId;
    if (!teamId) throw configTokenInvalid("not_set");
    // Another Slack user's token may be told an app it cannot manage is
    // not there; GET /slack/app warns of that case instead.
    if (
      app.createdByTokenUser !== null &&
      app.createdByTokenUser === issuer?.userId &&
      // Slack's consent screen answers "Invalid client_id" for an app it
      // does not have; only Slack saying so stops the link.
      (await slackLacksApp(api, tokens, workspaceId, {
        appId,
        maker: app.createdByTokenUser,
      }))
    ) {
      throw appGone(app);
    }
    return {
      app,
      agentId: agentId.toLowerCase(),
      clientId,
      teamId,
      userId,
    };
  }

  /** A fresh single-use link to Slack's consent screen, and its state to store. */
  function linkFor(
    target: Awaited<ReturnType<typeof installable>>,
    returnTo: SlackAppApprovalReturn | null,
  ) {
    const { app, agentId, clientId, teamId, userId } = target;
    const issuedAt = now();
    const expiresAt = new Date(
      issuedAt.getTime() + SLACK_INSTALL_STATE_TTL_SECONDS * 1000,
    );
    const value = randomBytes(32).toString("base64url");
    return {
      stateHash: hashToken(value),
      state: {
        workspaceId: app.workspaceId,
        agentId,
        slackAppId: app.id,
        actorUserId: userId,
        teamId,
        redirectUrl: app.redirectUrl,
        returnTo,
        expiresAt,
      },
      issuedAt,
      response: {
        authorize_url: slackAuthorizeUrl({
          clientId,
          redirectUrl: app.redirectUrl,
          state: value,
          app,
        }),
        expires_at: expiresAt.toISOString(),
      },
    };
  }

  function refusalOf(
    state: SurfaceInstallState | null,
    expected: { workspaceId: string; userId: string; agentId: string },
    app: SurfaceAppRecord | null,
  ): StateRefusal | null {
    if (state === null) return "not_found";
    if (state.expiresAt.getTime() <= now().getTime()) return "expired";
    if (state.workspaceId !== expected.workspaceId) return "workspace";
    if (state.actorUserId !== expected.userId) return "actor";
    if (state.agentId !== expected.agentId) return "agent";
    if (app === null || app.id !== state.slackAppId || app.state !== "created")
      return "app";
    return null;
  }

  return {
    /** A fresh single-use link to Slack's consent screen for the agent's app. */
    async start(
      caller: Caller,
      agentId: string,
    ): Promise<StartSlackInstallResponse> {
      const target = await installable(caller, agentId);
      // The app may be older than the trial, and Slack's consent screen grants
      // no scope the manifest lacks.
      if (isCodeChannelTrial(agentId))
        await deps.manifests.sendAgentAppManifest(target.app);
      const { stateHash, state, issuedAt, response } = linkFor(target, null);
      await ready().states.issueState(stateHash, state, issuedAt);
      return response;
    },

    /**
     * As `start`, for an app that is installed already: Slack is first sent
     * the manifest with all the app needs now, since its consent screen asks
     * for nothing the manifest does not. Unless Slack answers that it took it,
     * there is no link and nothing is recorded.
     */
    async startApproval(
      caller: Caller,
      agentId: string,
      request: StartSlackAppApprovalRequest,
    ): Promise<StartSlackInstallResponse> {
      const target = await installable(caller, agentId);
      await deps.manifests.sendAgentAppManifest(target.app);
      const { stateHash, state, issuedAt, response } = linkFor(
        target,
        request.return_to,
      );
      const started = await deps.approvals.startApproval({
        actor: { principal: caller, action: ACTION },
        stateHash,
        state,
        now: issuedAt,
        scopes: askedOfSlackApp(target.app).botScopes,
      });
      if (started !== "started") throw refused(started);
      return response;
    },

    /**
     * Spends the state, then exchanges the code. Nothing is stored unless
     * Slack's answer names this app, the expected team, no enterprise and
     * every bot scope; then the token is sealed, the install verified with
     * the token itself, the identity linked and Finalize run, in that order.
     */
    async complete(
      caller: Caller,
      request: CompleteSlackInstallRequest,
    ): Promise<CompleteSlackInstallResponse> {
      const agentId = request.agent_id.toLowerCase();
      const userId = await permitAgent(caller, agentId);
      const { apps, states, secrets } = ready();
      const state = await states.consumeState(hashToken(request.state));
      const app =
        state === null
          ? null
          : await apps.findForAgent(state.workspaceId, state.agentId);
      const refusal = refusalOf(
        state,
        { workspaceId: caller.ownerId, userId, agentId },
        app,
      );
      if (refusal !== null || state === null || app === null) {
        throw stateInvalid(refusal ?? "not_found");
      }
      try {
        if (request.code === undefined) {
          throw new SessionServiceError(
            "SLACK_INSTALL_DENIED",
            "The install was not approved in Slack",
            undefined,
            { slack_error: request.error ?? "unknown" },
          );
        }
        const { appId, clientId } = app;
        if (appId === null || clientId === null) throw stateInvalid("app");
        const clientSecret = await secrets.get({
          workspaceId: app.workspaceId,
          owner: { kind: "slack_app", id: app.id },
          purpose: "slack_client_secret",
        });
        if (clientSecret === null) {
          throw new Error(`Slack app ${app.id} has no client secret`);
        }

        const grant = await api
          .exchangeInstallCode({
            clientId,
            clientSecret,
            code: request.code,
            redirectUri: state.redirectUrl,
          })
          .catch(slackCallFailed);
        if (grant.appId !== appId) throw rejected("app");
        if (grant.enterpriseInstall) throw rejected("enterprise");
        if (grant.teamId !== state.teamId) throw rejected("team");
        const missing = slackAppPermissions(app).botScopes.filter(
          (scope) => !grant.scopes.includes(scope),
        );
        if (missing.length > 0) {
          throw rejected("scope", { missing_scopes: missing });
        }

        const stored = await apps.storeBotToken({
          actor: { principal: caller, action: ACTION },
          workspaceId: app.workspaceId,
          slackAppId: app.id,
          scopes: grant.scopes,
          botToken: grant.botToken,
        });
        if (stored.outcome !== "stored") throw refused(stored.outcome);
        const bot = await api
          .botIdentity(grant.botToken)
          .catch(slackCallFailed);
        if (bot.appId !== appId) throw rejected("app");
        if (bot.teamId !== state.teamId) throw rejected("team");

        const recorded = await states.recordInstallation({
          workspaceId: app.workspaceId,
          appId,
          teamId: bot.teamId,
          botUserId: bot.botUserId,
        });
        if (recorded.outcome === "workspace_conflict") {
          throw new SessionServiceError(
            "SLACK_INSTALL_CONFLICT",
            "This Slack app is already installed in that team for another workspace",
          );
        }
        if (recorded.outcome === "revoked") {
          throw unsettled("The install was revoked while it was recorded");
        }

        const linked = await identities.link({
          principal: caller,
          workspaceId: app.workspaceId,
          agentId,
          key: { appId, teamId: bot.teamId },
          credentialRef: slackBotTokenRef(app.id),
        });
        let identity: Parameters<typeof agentIdentityView>[0];
        let receiptId: string | null = null;
        switch (linked.outcome) {
          case "linked":
            identity = linked.identity;
            receiptId = linked.receiptId;
            break;
          case "exists":
            identity = linked.identity;
            break;
          case "taken":
            throw new SessionServiceError(
              "AGENT_IDENTITY_TAKEN",
              "This Slack app is linked to another agent",
            );
          case "credential_ref_in_use":
            throw new SessionServiceError(
              "CREDENTIAL_REF_IN_USE",
              "The bot token's name is bound elsewhere",
            );
          case "agent_not_found":
            throw NOT_FOUND();
          case "outranked":
          case "actor_inactive":
            throw new SessionServiceError(
              "FORBIDDEN",
              "The caller no longer holds this right",
              undefined,
              { reason_code: "role" },
            );
          case "not_installed":
            throw unsettled("The install was revoked while it was linked");
        }

        let finalized = false;
        let warnings: SlackFinalizeWarning[] = [];
        try {
          ({ finalized, warnings } = await finalize({
            workspaceId: app.workspaceId,
            agentId,
            slackAppId: app.id,
            appId,
            teamId: bot.teamId,
            botUserId: bot.botUserId,
            installationId: recorded.installationId,
            identityId: identity.id,
          }));
        } catch {
          finalized = false;
          warnings = [{ code: "finalize_failed" }];
        }
        return {
          slack_app: slackAppView(stored.app),
          installation: {
            id: recorded.installationId,
            app_id: appId,
            team_id: bot.teamId,
            bot_user_id: bot.botUserId,
            status: "verified",
          },
          agent_identity: agentIdentityView(identity),
          receipt_id: receiptId,
          finalized,
          warnings,
          return_to: state.returnTo,
        };
      } catch (error) {
        throw returningTo(state.returnTo, error);
      }
    },
  };
}
