import { scopesForRole } from "@werft-ai/contracts";
import {
  createPostgresEgressAllowRequestStore,
  type Database,
  signInBlocked,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  callerFor,
  egressAllowAsk,
  type LinkedAccountStore,
  reasonCodeOf,
  SessionServiceError,
} from "@werft-ai/platform";
import type { AddressAsker } from "./chat-slack.ts";

/**
 * What a press of [Ask to allow] does: the linked person who pressed is judged
 * as they would be in the console, whoever the card was made for, and the
 * request is the console's own.
 */
export function slackAddressAsker(deps: {
  db: Database;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  authorization: AuthorizationPolicy;
}): AddressAsker {
  const ask = egressAllowAsk({
    authorization: deps.authorization,
    store: createPostgresEgressAllowRequestStore(deps.db),
  });
  return {
    async ask({ agentId, workspaceId, teamId, slackUserId, host, port, why }) {
      const linked = await deps.links.resolveLinkedSubject({
        provider: "slack",
        externalTenant: teamId,
        externalUserId: slackUserId,
      });
      if (linked.status !== "linked" || linked.workspaceId !== workspaceId) {
        return "refused";
      }
      const { userId, role } = linked;
      // Their role stays, and the policy goes by it.
      if (await signInBlocked(deps.db, userId)) return "refused";
      const caller = callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role,
          scopes: [...scopesForRole(role)],
        },
        { kind: "web" },
        crypto.randomUUID(),
      );
      try {
        const { outcome } = await ask(caller, agentId, {
          host,
          port,
          note: why,
        });
        return outcome === "already_requested" ? "asked_before" : "asked";
      } catch (error) {
        if (!(error instanceof SessionServiceError)) throw error;
        const reason = reasonCodeOf(error.details);
        if (reason === "already_allowed") return "allowed";
        if (reason === "address_blocked") return "blocked";
        if (reason === "not_denied") return "not_denied";
        if (reason === "packages_redirect_host" || reason === "host_invalid") {
          return "not_allowable";
        }
        if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND") {
          return "refused";
        }
        throw error;
      }
    },
  };
}
