import type {
  GitHubOAuth,
  PutGitHubOAuthClientSecretRequest,
  PutGitHubOAuthClientSecretResponse,
  PutGitHubUserLinkAppRequest,
  PutGitHubUserLinkAppResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  MANAGEMENT_ROLES,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "../../access-control/index.ts";
import type { GitHubAppStore } from "../ports/github-app-store.ts";
import type { GitHubOAuthStore } from "../ports/github-settings.ts";

const MANAGERS = MANAGEMENT_ROLES["workspace.manage"] ?? [];

const noAuthorApp = () =>
  new SessionServiceError(
    "GITHUB_LINK_NOT_CONFIGURED",
    "Register the author GitHub App before its client secret",
    undefined,
    { reason_code: "no_author_app" },
  );

/** How people link their GitHub accounts here, as the settings answer it. */
export async function githubOAuthOf(
  deps: { oauth: GitHubOAuthStore; callbackUrl: string | null },
  workspaceId: string,
): Promise<GitHubOAuth> {
  const status = await deps.oauth.status(workspaceId);
  return {
    connection_id: status.connectionId,
    client_id: status.clientId,
    client_secret_set: status.clientSecretSet,
    callback_url: deps.callbackUrl,
  };
}

/** A workspace manager in a signed-in console session; `what` names the setting. */
export async function requireGitHubConsoleManager(
  authorization: AuthorizationPolicy,
  caller: Caller,
  workspaceId: string,
  what: string,
) {
  if (workspaceId !== caller.ownerId) throw NOT_FOUND();
  await requirePermitted(authorization, caller, "workspace.manage", {
    kind: "workspace",
    id: workspaceId,
  });
  const principal = consoleUserOf(caller);
  if (principal === null) {
    throw consoleSessionRequired(
      `${what} is set from a signed-in console session, not with an API key`,
    );
  }
  return principal;
}

/**
 * The App and client secret people link their GitHub accounts with. An
 * admin signed in to the console sets both.
 */
export function createGitHubAccountLinkService(deps: {
  authorization: AuthorizationPolicy;
  oauth: GitHubOAuthStore;
  /** Null when the console has no origin to be called back on. */
  callbackUrl: string | null;
  /** False when the API runs without a master key: no secret can be kept. */
  secretsOn: boolean;
  /** Null when the API runs without a master key: no App is registered. */
  apps: GitHubAppStore | null;
  newId?: () => string;
}) {
  const { authorization } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  return {
    /**
     * The author App's client secret for linking people's accounts. Sealed
     * like the App's key and never answered back, not even in part: the
     * receipt keeps its last four characters, as for every secret.
     */
    async putOAuthClientSecret(
      caller: Caller,
      workspaceId: string,
      readBody: () => Promise<PutGitHubOAuthClientSecretRequest>,
    ): Promise<PutGitHubOAuthClientSecretResponse> {
      await requireGitHubConsoleManager(
        authorization,
        caller,
        workspaceId,
        "The OAuth client secret",
      );
      if (!deps.secretsOn) {
        throw SECRET_STORE_OFF();
      }
      // Refused before the secret is read; the store checks again under its lock.
      if (!(await deps.oauth.status(workspaceId)).authorApp) {
        throw noAuthorApp();
      }
      const body = await readBody();
      const receiptId = newId();
      const result = await deps.oauth.putClientSecret(
        workspaceId,
        body.client_secret,
        { principal: caller, receiptId, roles: MANAGERS },
        body.client_id,
      );
      switch (result.outcome) {
        case "stored":
          return {
            receipt_id: receiptId,
            oauth: await githubOAuthOf(deps, workspaceId),
          };
        case "no_author_app":
          throw noAuthorApp();
        case "client_changed":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "The author GitHub App changed since its client id was read",
            undefined,
            { reason_code: "github_app_changed" },
          );
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        default:
          throw NOT_FOUND();
      }
    },

    async putUserLinkApp(
      caller: Caller,
      workspaceId: string,
      readBody: () => Promise<PutGitHubUserLinkAppRequest>,
    ): Promise<PutGitHubUserLinkAppResponse> {
      await requireGitHubConsoleManager(
        authorization,
        caller,
        workspaceId,
        "The App people link their accounts with",
      );
      if (deps.apps === null) {
        throw SECRET_STORE_OFF();
      }
      const body = await readBody();
      const receiptId = newId();
      const result = await deps.apps.setUserLink(
        workspaceId,
        body.connection_id,
        { principal: caller, receiptId, roles: MANAGERS },
      );
      switch (result.outcome) {
        case "stored":
          return {
            receipt_id: result.changed ? receiptId : null,
            oauth: await githubOAuthOf(deps, workspaceId),
          };
        case "role_mismatch":
          throw new SessionServiceError(
            "BAD_REQUEST",
            "People link their accounts with an author App only",
            undefined,
            { reason_code: "role_mismatch" },
          );
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        default:
          throw NOT_FOUND();
      }
    },
  };
}

export type GitHubAccountLinkService = ReturnType<
  typeof createGitHubAccountLinkService
>;
