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

// What each refusal a GitHub account-link store answers becomes, whichever
// write answered it. A kind the table lacks, `not_found` among them, is
// NOT_FOUND.
const REFUSALS: Record<string, () => SessionServiceError> = {
  actor_inactive: ACTOR_INACTIVE,
  outranked: OUTRANKED,
  no_author_app: noAuthorApp,
  client_changed: () =>
    new SessionServiceError(
      "REVISION_CONFLICT",
      "The author GitHub App changed since its client id was read",
      undefined,
      { reason_code: "github_app_changed" },
    ),
  role_mismatch: () =>
    new SessionServiceError(
      "BAD_REQUEST",
      "People link their accounts with an author App only",
      undefined,
      { reason_code: "role_mismatch" },
    ),
};

/** `stored` comes back, narrowed; any other outcome throws its error. */
function stored<R extends { outcome: string }>(
  result: R,
): Extract<R, { outcome: "stored" }> {
  if (result.outcome === "stored") {
    return result as Extract<R, { outcome: "stored" }>;
  }
  const make = Object.hasOwn(REFUSALS, result.outcome)
    ? REFUSALS[result.outcome]
    : undefined;
  throw (make ?? NOT_FOUND)();
}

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
      stored(
        await deps.oauth.putClientSecret(
          workspaceId,
          body.client_secret,
          { principal: caller, receiptId, roles: MANAGERS },
          body.client_id,
        ),
      );
      return {
        receipt_id: receiptId,
        oauth: await githubOAuthOf(deps, workspaceId),
      };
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
      const result = stored(
        await deps.apps.setUserLink(workspaceId, body.connection_id, {
          principal: caller,
          receiptId,
          roles: MANAGERS,
        }),
      );
      return {
        receipt_id: result.changed ? receiptId : null,
        oauth: await githubOAuthOf(deps, workspaceId),
      };
    },
  };
}

export type GitHubAccountLinkService = ReturnType<
  typeof createGitHubAccountLinkService
>;
