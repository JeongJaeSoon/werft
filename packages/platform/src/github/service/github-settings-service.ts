import {
  DEFAULT_PULL_REQUEST_SETTINGS,
  GITHUB_APP_ROLE_VALUES,
  type GitHubAppRole,
  type GitHubSettingsConnection,
  type GitHubSettingsResponse,
  githubPermissionsMissing,
  type PutGitHubSettingsRequest,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  receiptActorOf,
  refusedUnlessUndecided,
  SessionServiceError,
} from "../../access-control/index.ts";
import {
  type GitHubAppCredential,
  type GitHubAppDirectory,
  type GitHubAppInstallationView,
  type GitHubAppRecord,
  type GitHubAppStore,
  type GitHubInstallationLink,
  type GitHubInstallationSnapshot,
  type GitHubInstallationStore,
  githubUnavailableOf,
} from "../ports/github-app-store.ts";
import type {
  GitHubOAuthStore,
  GitHubSettingsStore,
} from "../ports/github-settings.ts";
import {
  createGitHubAccountLinkService,
  githubOAuthOf,
  requireGitHubConsoleManager,
} from "./github-account-link-service.ts";
import { INSTALLATION_COUNT_MAX } from "./github-repository-service.ts";

/**
 * The workspace's GitHub ceiling: what
 * its agents may turn on. Members read it; an admin signed in to
 * the console changes it. The gate applies it at every token issue, so a
 * lowered ceiling refuses the next one. How people link their accounts is
 * the account-link service's, answered alongside.
 */
export function createGitHubSettingsService(deps: {
  authorization: AuthorizationPolicy;
  store: GitHubSettingsStore;
  oauth: GitHubOAuthStore;
  /** Null when the console has no origin to be called back on. */
  callbackUrl: string | null;
  /** False when the API runs without a master key: no secret can be kept. */
  secretsOn: boolean;
  /** Null when the API runs without a master key: no App is registered. */
  apps: GitHubAppStore | null;
  directory: GitHubAppDirectory;
  installations?: GitHubInstallationStore | null;
  newId?: () => string;
  now?: () => Date;
}) {
  const { authorization, store } = deps;
  const now = deps.now ?? (() => new Date());

  const repositoryCount = (
    app: GitHubAppCredential,
    installation: GitHubAppInstallationView,
  ): Promise<number | null> =>
    installation.suspendedAt !== null
      ? Promise.resolve(null)
      : deps.directory
          .installationRepositoriesPage(app, installation.id, {
            page: 1,
            perPage: 1,
          })
          .then(
            (page) => page.totalCount,
            () => null,
          );

  async function connectionOf(
    record: GitHubAppRecord & { role: GitHubAppRole },
    /** Null when the App's key does not open here: GitHub is not asked. */
    credential: GitHubAppCredential | null,
    manager: boolean,
    links: ReadonlyMap<number, GitHubInstallationLink>,
  ): Promise<GitHubSettingsConnection> {
    const unasked: PromiseRejectedResult = {
      status: "rejected",
      reason: null,
    };
    const [described, listed] =
      credential === null
        ? [unasked, unasked]
        : await Promise.allSettled([
            deps.directory.describe(credential),
            deps.directory
              .installations(credential)
              .then((installations) => ({ installations, readAt: now() })),
          ]);
    const checkedAt = now().toISOString();
    const profile = described.status === "fulfilled" ? described.value : null;
    if (manager && profile !== null && deps.apps !== null) {
      // An owner widens the App on GitHub; a manager's read is how it shows here.
      await deps.apps
        .recordPermissions(
          record.id,
          record.appId,
          profile.permissions,
          profile.clientId,
        )
        .catch(() => undefined);
    }
    const asked = profile?.permissions ?? record.permissions;
    const rejected = [described, listed].some(
      (settled) =>
        settled.status === "rejected" &&
        githubUnavailableOf(settled.reason) === "github_app_auth_failed",
    );
    const answered = profile !== null || listed.status === "fulfilled";
    const kept = deps.installations;
    let snapshot: GitHubInstallationSnapshot | null = null;
    if (listed.status === "fulfilled") {
      snapshot = listed.value;
      if (kept) {
        await kept
          .recordSnapshot(record.id, record.appId, snapshot)
          .catch(() => undefined);
      }
    } else if (kept) {
      snapshot = await kept.snapshot(record.id, record.appId).catch(() => null);
    }
    const fresh = listed.status === "fulfilled";
    const installations = [...(snapshot?.installations ?? [])].sort(
      (a, b) => a.account.localeCompare(b.account) || a.id - b.id,
    );
    const counts =
      credential !== null && manager && fresh
        ? await Promise.all(
            installations.map((installation, index) =>
              index < INSTALLATION_COUNT_MAX
                ? repositoryCount(credential, installation)
                : Promise.resolve(null),
            ),
          )
        : [];
    return {
      connection_id: record.id,
      role: record.role,
      name: manager ? (profile?.name ?? record.name) : null,
      app_id: manager ? record.appId : null,
      html_url: manager ? (profile?.htmlUrl ?? record.htmlUrl) : null,
      owner: profile?.owner ?? null,
      permissions: asked,
      key_status: answered ? "ok" : rejected ? "rejected" : "unknown",
      installations: installations.map((installation, index) => {
        const approval =
          asked === null || !fresh
            ? "unknown"
            : githubPermissionsMissing(installation.permissions, asked)
                  .length === 0
              ? "approved"
              : "pending";
        const connected = links.get(installation.id);
        return {
          id: installation.id,
          account: installation.account,
          account_type: installation.accountType,
          status: !fresh
            ? "unknown"
            : installation.suspendedAt !== null
              ? "suspended"
              : approval === "pending"
                ? "approval_pending"
                : approval === "unknown"
                  ? "unknown"
                  : "active",
          detail: manager
            ? {
                connection_id: record.id,
                role: record.role,
                account_id: installation.accountId,
                permissions: installation.permissions,
                approval,
                repository_count: counts[index] ?? null,
                repository_selection: installation.repositorySelection,
                html_url: installation.htmlUrl,
                created_at: installation.createdAt?.toISOString() ?? null,
                suspended_at: installation.suspendedAt?.toISOString() ?? null,
                connected:
                  connected === undefined
                    ? null
                    : {
                        by:
                          connected.connectedBy === null
                            ? null
                            : {
                                user_id: connected.connectedBy.userId,
                                display_name: connected.connectedBy.displayName,
                              },
                        at: connected.connectedAt.toISOString(),
                      },
              }
            : null,
        };
      }),
      installations_read_at: snapshot?.readAt.toISOString() ?? null,
      check:
        listed.status === "fulfilled"
          ? { state: "ok", checked_at: checkedAt }
          : {
              state: "failed",
              reason_code:
                credential === null
                  ? "github_app_auth_failed"
                  : githubUnavailableOf(listed.reason),
              checked_at: checkedAt,
            },
    };
  }

  async function connectionsOf(
    workspaceId: string,
    manager: boolean,
  ): Promise<GitHubSettingsConnection[]> {
    const apps = deps.apps;
    if (apps === null) return [];
    const kept = deps.installations;
    // App id by connection, for keys that do not open here.
    const unreadable = new Map<string, number>();
    const [records, credentials, links] = await Promise.all([
      apps.list(workspaceId),
      Promise.all(
        GITHUB_APP_ROLE_VALUES.map((role) =>
          apps.credentials(role, workspaceId, {
            onUnreadable: (app) => unreadable.set(app.id, app.appId),
          }),
        ),
      ),
      manager && kept
        ? kept.links(workspaceId).catch(() => [])
        : Promise.resolve([]),
    ]);
    const linksOf = (connectionId: string) =>
      new Map(
        links
          .filter((link) => link.connectionId === connectionId)
          .map((link) => [link.installationId, link]),
      );
    const keyOf = new Map(credentials.flat().map((held) => [held.id, held]));
    return await Promise.all(
      records.flatMap((record) => {
        const credential = keyOf.get(record.id);
        if (credential === undefined) {
          // Its key does not open: listed so a new key can be put. Otherwise
          // deleted or replaced between the two reads.
          return unreadable.get(record.id) === record.appId
            ? [connectionOf(record, null, manager, linksOf(record.id))]
            : [];
        }
        // Replaced (same row, another App) between the two reads.
        return credential.appId !== record.appId
          ? []
          : [connectionOf(record, credential, manager, linksOf(record.id))];
      }),
    );
  }

  async function manages(caller: Caller, workspaceId: string) {
    const decision = await authorization
      .authorize(
        {
          subject: caller.subject,
          action: "workspace.manage",
          resource: {
            kind: "workspace",
            id: workspaceId,
            owner_scope: caller.ownerId,
          },
          request_id: caller.requestId,
        },
        { record: false },
      )
      .catch(refusedUnlessUndecided);
    return decision?.outcome === "allow";
  }

  async function read(
    workspaceId: string,
    manager: boolean,
  ): Promise<GitHubSettingsResponse> {
    const [settings, agentsUsing, apps, oauth, connections] = await Promise.all(
      [
        store.get(workspaceId),
        store.agentsUsing(workspaceId),
        store.appPermissions(workspaceId),
        githubOAuthOf(deps, workspaceId),
        connectionsOf(workspaceId, manager),
      ],
    );
    return {
      ...settings,
      // Retired: answered as never saved until the fields are removed.
      pull_request: DEFAULT_PULL_REQUEST_SETTINGS,
      pull_request_revision: 0,
      agents_using: agentsUsing,
      oauth: manager ? oauth : { ...oauth, client_id: null },
      connections,
      apps,
    };
  }

  return {
    ...createGitHubAccountLinkService(deps),

    async get(
      caller: Caller,
      workspaceId: string,
    ): Promise<GitHubSettingsResponse> {
      if (workspaceId !== caller.ownerId) throw NOT_FOUND();
      // Any member reads it; the policy has no read action for a workspace.
      if (caller.subject.principal?.kind !== "user") {
        throw new SessionServiceError(
          "FORBIDDEN",
          "The GitHub settings are read by a workspace member",
        );
      }
      return await read(workspaceId, await manages(caller, workspaceId));
    },

    async put(
      caller: Caller,
      workspaceId: string,
      readBody: () => Promise<PutGitHubSettingsRequest>,
    ): Promise<GitHubSettingsResponse> {
      const principal = await requireGitHubConsoleManager(
        authorization,
        caller,
        workspaceId,
        "The GitHub ceiling",
      );
      const body = await readBody();
      const actor = receiptActorOf(caller);
      if (actor === null) throw ACTOR_INACTIVE();
      const result = await store.putCeiling({
        workspaceId,
        ceiling: body.ceiling,
        revision: body.revision,
        updatedBy: principal.id,
        actor,
        requestId: caller.requestId,
      });
      switch (result.outcome) {
        case "stored":
          return await read(workspaceId, true);
        case "revision_conflict":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "The GitHub settings changed since they were read",
          );
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        default:
          throw NOT_FOUND();
      }
    },
  };
}

export type GitHubSettingsService = ReturnType<
  typeof createGitHubSettingsService
>;
