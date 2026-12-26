import type { PushReasonCode, PushRefusal } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  NOT_FOUND,
} from "../../access-control/index.ts";
import type { SessionCatalog } from "../../catalog/index.ts";
import type { GitHubConnectionResolver } from "../../github/index.ts";
import { additionalRepositoryAllowed } from "../../sessions/index.ts";
import { repoRefOf } from "../ports/forge.ts";
import type { PushTargets } from "../ports/push-targets.ts";
import { type PushActor, requireGitHubWrite } from "./push-decision.ts";

const refused = (refusal: PushRefusal, reasonCode?: PushReasonCode) => ({
  status: "refused" as const,
  refusal,
  reasonCode,
});

/**
 * What a session's push is judged on before its commits are: who asks, that
 * the repository is the session's or one its release allows, and that the
 * agent's settings push to it.
 */
export function createSessionPushPolicy(deps: {
  authorization: AuthorizationPolicy;
  targets: PushTargets;
  catalog: SessionCatalog;
  installations?: Pick<GitHubConnectionResolver, "installed">;
}) {
  const { catalog } = deps;
  return async (actor: PushActor, sessionId: string, repositoryId: string) => {
    await requireGitHubWrite(deps.authorization, actor, sessionId);
    const session = await deps.targets.findSession(actor.ownerId, sessionId);
    if (session === null) throw NOT_FOUND();
    // Said here, before the stop the deletion left; the gate refuses the push.
    if (session.agentDeleted) return refused("github_refused", "agent_deleted");
    if (session.stopped) return refused("session_stopped");
    const entry = Object.hasOwn(catalog.repositories, repositoryId)
      ? catalog.repositories[repositoryId]
      : undefined;
    if (entry === undefined) return refused("no_repository");
    const { policyApproval } = session;
    if (
      (repositoryId !== session.repositoryId &&
        additionalRepositoryAllowed(catalog, session, repositoryId) === null) ||
      session.push !== "allow" ||
      policyApproval === null
    ) {
      return refused("repository_not_allowed");
    }
    if (entry.auth?.kind === "github_app" && deps.installations !== undefined) {
      const repo = repoRefOf(entry.url);
      if (
        repo === null ||
        (await deps.installations.installed(repositoryId, "author", repo)) !==
          true
      ) {
        return refused("github_refused");
      }
    }
    return { status: "ok" as const, session, entry, policyApproval };
  };
}

export type SessionPushPolicy = ReturnType<typeof createSessionPushPolicy>;
