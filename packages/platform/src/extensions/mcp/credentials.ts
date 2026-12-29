import type {
  WorkspaceMcpCredential,
  WorkspaceMcpCredentialStore,
  WorkspaceMcpRecordNetwork,
  WorkspaceMcpRefreshDecision,
  WorkspaceMcpRefreshInput,
  WorkspaceMcpSubject,
} from "../ports/workspace-mcp-store.ts";
import {
  refreshTokens,
  scopeWidens,
  type WorkspaceMcpRemoteDeps,
  WorkspaceMcpRemoteError,
} from "./remote.ts";
import { serviceAccountTokens } from "./service-account.ts";

/** Refresh when the access token has at most this left. */
const REFRESH_AHEAD_MS = 60_000;
/** A failed refresh is not tried again for this long. */
const REFRESH_BACKOFF_MS = 30_000;

export function createWorkspaceMcpCredentials({
  store,
  remoteFor,
  now,
}: {
  store: WorkspaceMcpCredentialStore;
  remoteFor: (server: {
    url: string;
    network: WorkspaceMcpRecordNetwork;
  }) => WorkspaceMcpRemoteDeps;
  now: () => Date;
}) {
  function decideRefresh(at: Date) {
    return async (
      input: WorkspaceMcpRefreshInput,
    ): Promise<WorkspaceMcpRefreshDecision> => {
      const { connection } = input.server;
      const expiresAt = connection.accessExpiresAt;
      if (
        expiresAt === null ||
        expiresAt.getTime() - at.getTime() > REFRESH_AHEAD_MS
      ) {
        return { kind: "keep" };
      }
      const { serviceAccountKey: key, refreshToken } = input;
      const { client } = input.oauth;
      const pin = input.oauth;
      const renew =
        key !== null
          ? () =>
              serviceAccountTokens(remoteFor(input.server), {
                pin,
                key,
                now: at,
              })
          : refreshToken !== null && client !== null
            ? () =>
                refreshTokens(remoteFor(input.server), {
                  pin,
                  client,
                  clientSecret: input.clientSecret,
                  refreshToken,
                  now: at,
                })
            : null;
      if (renew === null) {
        return expiresAt.getTime() <= at.getTime()
          ? { kind: "reauth", reason: "expired", dropClient: false }
          : { kind: "keep" };
      }
      const failedAt = connection.refreshFailedAt;
      // Waiting out an earlier failure writes nothing, so the retry stays
      // due 30 s after that failure however often the route asks.
      if (
        failedAt !== null &&
        at.getTime() - failedAt.getTime() < REFRESH_BACKOFF_MS
      ) {
        return { kind: "keep" };
      }
      try {
        const tokens = await renew();
        if (
          tokens.scope !== null &&
          scopeWidens(tokens.scope, connection.grantedScope)
        ) {
          return { kind: "reauth", reason: "scope_widened", dropClient: false };
        }
        return {
          kind: "store",
          tokens,
          grantedScope: tokens.scope ?? connection.grantedScope,
        };
      } catch (error) {
        if (!(error instanceof WorkspaceMcpRemoteError)) throw error;
        // Held or refused for where it would go, not failed: nothing was
        // sent, so no back-off is written and the caller is told why.
        if (
          error.reason === "installation_hosts_pending" ||
          error.reason === "address_not_allowed"
        ) {
          throw error;
        }
        if (error.oauthError === "invalid_grant") {
          return { kind: "reauth", reason: "invalid_grant", dropClient: false };
        }
        if (error.oauthError === "invalid_client") {
          return {
            kind: "reauth",
            reason: "invalid_client",
            dropClient: key === null && client?.registration === "dcr",
          };
        }
        // A refusal that has outlasted the token is not worth waiting out:
        // say so on the connection instead of leaving it active. A service
        // account's key is still good after it, and needs no person.
        return key === null &&
          failedAt !== null &&
          expiresAt.getTime() <= at.getTime()
          ? { kind: "reauth", reason: "expired", dropClient: false }
          : { kind: "backoff" };
      }
    };
  }

  /**
   * The credential to send a server's calls with, refreshed first when the
   * access token is about to expire. Null when there is none to use.
   */
  async function credentialFor(
    workspaceId: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
  ): Promise<WorkspaceMcpCredential | null> {
    const credential = await store.credentialOf(workspaceId, serverId, subject);
    if (credential?.kind !== "oauth") return credential;
    const at = now();
    if (
      credential.expiresAt === null ||
      credential.expiresAt.getTime() - at.getTime() > REFRESH_AHEAD_MS
    ) {
      return credential;
    }
    await store.refresh(workspaceId, serverId, subject, decideRefresh(at));
    const fresh = await store.credentialOf(workspaceId, serverId, subject);
    if (
      fresh?.kind === "oauth" &&
      fresh.expiresAt !== null &&
      fresh.expiresAt <= at
    ) {
      return null;
    }
    return fresh;
  }

  return { credentialFor };
}
