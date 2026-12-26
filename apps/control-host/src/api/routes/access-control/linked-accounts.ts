import {
  githubLinkCallbackRequestSchema,
  githubLinkCallbackResponseSchema,
  LINK_MESSAGES,
  type LinkedAccountProvider,
  linkedAccountParamsSchema,
  listLinkedAccountsResponseSchema,
  slackLinkCallbackRequestSchema,
  slackLinkCallbackResponseSchema,
  startGitHubLinkResponseSchema,
  startSlackLinkResponseSchema,
  unlinkAccountResponseSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubOAuthStore,
  type LinkedAccountService,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  exchangeSlackCode,
  type SlackLinkAppService,
  type SlackLinkClient,
  type SlackOidcConfig,
  SlackOidcRejectedError,
  type SlackOidcTransport,
  SlackOidcUnavailableError,
  slackLinkAuthorizeUrl,
} from "../../../wiring/chat-slack.ts";
import type { AccountLinkCookies } from "../../account-link-cookie.ts";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  exchangeGitHubCode,
  GitHubOAuthRejectedError,
  GitHubOAuthUnavailableError,
  githubAuthorizeUrl,
} from "../../github-link.ts";
import { requireParams } from "../errors.ts";

export interface LinkedAccountRouteDeps {
  /** The author App's user authorization; `redirectUri` null without a console origin. */
  github: {
    oauth: Pick<GitHubOAuthStore, "client">;
    redirectUri: string | null;
  };
  service: LinkedAccountService;
  /** The sealed one-time state of both links (createAccountLinkCookies). */
  linkCookies: AccountLinkCookies;
  /** Null: Sign in with Slack is not configured on this installation. */
  slack: {
    issuer: string;
    clients: Pick<SlackLinkAppService, "clientFor" | "clientForStart">;
    /** The platform's OIDC client for `issuer` (createSlackOidcTransport). */
    oidc: SlackOidcTransport;
  } | null;
  logger?: StructuredLogger;
}

function slackConfigured(deps: LinkedAccountRouteDeps) {
  if (!deps.slack) {
    throw new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      "Sign in with Slack is not configured on this installation",
      undefined,
      null,
      "slack_sign_in_unset",
    );
  }
  return deps.slack;
}

const oidcConfig = (
  slack: NonNullable<LinkedAccountRouteDeps["slack"]>,
  client: SlackLinkClient,
): SlackOidcConfig => ({
  clientId: client.clientId,
  clientSecret: client.clientSecret,
  redirectUri: client.redirectUri,
  issuer: slack.issuer,
});

export function registerLinkedAccountRoutes(
  router: ApiRouter,
  deps: LinkedAccountRouteDeps,
) {
  apiRoute(router, "startSlackLink", async (context) => {
    const caller = context.get("caller");
    const slack = slackConfigured(deps);
    const { userId, teams } = await deps.service.beginSlackLink(caller);
    // May make the workspace's link app, so only after the caller may link.
    const client = await slack.clients.clientForStart(caller);
    const issued = deps.linkCookies.issueSlack(context, userId);
    return jsonWithSchema(context, startSlackLinkResponseSchema, {
      authorize_url: slackLinkAuthorizeUrl(
        oidcConfig(slack, client),
        issued,
        teams.length === 1 ? (teams[0] ?? null) : null,
      ),
      expires_at: issued.expiresAt.toISOString(),
    });
  });

  apiRoute(router, "slackLinkCallback", async (context) => {
    const caller = context.get("caller");
    const slack = slackConfigured(deps);
    const body = await parseJsonBody(context, slackLinkCallbackRequestSchema);
    const userId = await deps.service.personFor(caller);
    const nonce = deps.linkCookies.consumeSlack(context, body.state, userId);
    // The client the start used, unless the workspace has lost it since.
    const client =
      nonce !== null ? await slack.clients.clientFor(caller.ownerId) : null;
    if (nonce === null || !client) {
      throw new SessionServiceError("BAD_REQUEST", LINK_MESSAGES.expired);
    }
    let verified: Awaited<ReturnType<typeof exchangeSlackCode>>;
    try {
      verified = await exchangeSlackCode(
        oidcConfig(slack, client),
        slack.oidc,
        body.code,
        nonce,
      );
    } catch (error) {
      if (error instanceof SlackOidcRejectedError) {
        deps.logger?.warn("Slack link refused by the IdP", {
          reason: error.message,
        });
        throw new SessionServiceError("BAD_REQUEST", LINK_MESSAGES.expired);
      }
      if (error instanceof SlackOidcUnavailableError) {
        deps.logger?.warn("Slack link could not reach Slack", {
          reason: error.message,
        });
        throw new ApiHttpError(
          503,
          "BACKEND_UNAVAILABLE",
          "Slack could not be reached, try again later",
        );
      }
      throw error;
    }
    const linked = await deps.service.linkSlackAccount(caller, verified);
    deps.logger?.info("Slack account linked", {
      user_id: linked.linked_account.user_id,
      linked_account_id: linked.linked_account.id,
    });
    return jsonWithSchema(
      context,
      slackLinkCallbackResponseSchema,
      linked,
      201,
    );
  });

  // Null when anything the author App's user authorization needs is missing.
  async function findGitHubClient(workspaceId: string) {
    const redirectUri = deps.github.redirectUri;
    if (redirectUri === null) return null;
    const client = await deps.github.oauth.client(workspaceId);
    return client && { client, redirectUri };
  }

  async function githubClientFor(workspaceId: string) {
    const found = await findGitHubClient(workspaceId);
    if (found === null) {
      throw new SessionServiceError(
        "GITHUB_LINK_NOT_CONFIGURED",
        LINK_MESSAGES.githubUnset,
        undefined,
        { reason_code: "github_oauth_unset" },
      );
    }
    return found;
  }

  apiRoute(router, "startGitHubLink", async (context) => {
    const caller = context.get("caller");
    const userId = await deps.service.personFor(caller);
    const { client, redirectUri } = await githubClientFor(caller.ownerId);
    const { state, expiresAt } = deps.linkCookies.issueGitHub(
      context,
      userId,
      client.connectionId,
    );
    return jsonWithSchema(context, startGitHubLinkResponseSchema, {
      authorize_url: githubAuthorizeUrl(client, redirectUri, state),
      expires_at: expiresAt.toISOString(),
    });
  });

  apiRoute(router, "githubLinkCallback", async (context) => {
    const caller = context.get("caller");
    const body = await parseJsonBody(context, githubLinkCallbackRequestSchema);
    const userId = await deps.service.personFor(caller);
    const issuedFor = deps.linkCookies.consumeGitHub(
      context,
      body.state,
      userId,
    );
    if (issuedFor === null) {
      throw new SessionServiceError("BAD_REQUEST", LINK_MESSAGES.expired);
    }
    const { client, redirectUri } = await githubClientFor(caller.ownerId);
    // Started with another connection's client: its code is not this one's.
    if (client.connectionId !== issuedFor) {
      throw new SessionServiceError("BAD_REQUEST", LINK_MESSAGES.expired);
    }
    let verified: Awaited<ReturnType<typeof exchangeGitHubCode>>;
    try {
      verified = await exchangeGitHubCode(client, body.code, redirectUri);
    } catch (error) {
      if (error instanceof GitHubOAuthRejectedError) {
        deps.logger?.warn("GitHub link refused by GitHub", {
          reason: error.message,
        });
        throw new SessionServiceError("BAD_REQUEST", LINK_MESSAGES.expired);
      }
      if (error instanceof GitHubOAuthUnavailableError) {
        deps.logger?.warn("GitHub link could not reach GitHub", {
          reason: error.message,
        });
        throw new ApiHttpError(
          503,
          "BACKEND_UNAVAILABLE",
          "GitHub could not be reached, try again later",
        );
      }
      throw error;
    }
    const linked = await deps.service.linkGitHubAccount(caller, verified);
    deps.logger?.info("GitHub account linked", {
      user_id: linked.linked_account.user_id,
      linked_account_id: linked.linked_account.id,
    });
    return jsonWithSchema(
      context,
      githubLinkCallbackResponseSchema,
      linked,
      201,
    );
  });

  apiRoute(router, "listLinkedAccounts", async (context) => {
    const caller = context.get("caller");
    const { slackInstalled, ...page } =
      await deps.service.listLinkedAccounts(caller);
    // Names the services only: what they are set up with is for admins.
    const linkable: LinkedAccountProvider[] = [];
    if (deps.slack !== null && slackInstalled) linkable.push("slack");
    if (await findGitHubClient(caller.ownerId)) linkable.push("github");
    return jsonWithSchema(context, listLinkedAccountsResponseSchema, {
      ...page,
      linkable_providers: linkable,
    });
  });

  apiRoute(router, "unlinkAccount", async (context) => {
    const params = requireParams(context, linkedAccountParamsSchema);
    const receipt = await deps.service.unlinkAccount(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, unlinkAccountResponseSchema, receipt);
  });
}
