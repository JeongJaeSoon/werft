import type { WorkspaceMcpRecordNetwork } from "../ports/workspace-mcp-store.ts";
import { askToRevoke, type WorkspaceMcpRemoteDeps } from "./remote.ts";
import type { WorkspaceMcpServiceDeps } from "./service.ts";

/** Tells services to revoke the tokens that stored changes set aside. */
export function createTokenRevoker(
  deps: Pick<WorkspaceMcpServiceDeps, "tokenRevocations" | "logger">,
  remoteFor: (server: {
    url: string;
    network: WorkspaceMcpRecordNetwork;
  }) => WorkspaceMcpRemoteDeps,
) {
  const store = deps.tokenRevocations;

  /** One try, at `id` or the next due: null where there was none to ask. */
  async function tryOne(id?: string): Promise<boolean | null> {
    const tried = await store?.claim(id);
    if (!store || !tried) return null;
    const { oauth, hint, ...sealed } = tried.revocation;
    const outcome =
      oauth.client === null
        ? "refused"
        : await askToRevoke(remoteFor(tried.server), {
            ...sealed,
            pin: oauth,
            client: oauth.client,
            hint,
          }).catch(() => "later" as const);
    await store.settle(tried, outcome);
    if (outcome !== "revoked") {
      deps.logger?.warn("A workspace MCP token was not revoked", {
        server_id: tried.server.id,
        outcome,
      });
    }
    return outcome === "revoked";
  }

  return {
    /**
     * Whether the service revoked the token, or null where there was none to
     * ask. One it could not be asked about is tried again later.
     */
    revokeBooked: async (id: string | null) =>
      id === null ? null : tryOne(id),
    /** Those due now, one after another. A failure is logged. */
    async revokeDue(): Promise<void> {
      try {
        while ((await tryOne()) !== null);
      } catch (error) {
        deps.logger?.warn(
          "MCP tokens waiting to be revoked were not all tried",
          {
            error: error instanceof Error ? error.name : "error",
          },
        );
      }
    },
  };
}
