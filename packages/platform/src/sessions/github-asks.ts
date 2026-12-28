import { ForgeCredentialError } from "../action/ports/forge.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
  GitHubUnavailableError,
} from "../github/ports/github-gate.ts";
import type { SessionOutcomeStore } from "./ports/session-outcomes.ts";

export type GitHubAskDeps = {
  gate: Pick<GitHubGate, "grant">;
  quota: Pick<SessionOutcomeStore, "spend" | "noteRateLimit">;
};

/** Reads GitHub for a session, on the rate-limit budget its other reads share. */
export function createGitHubAsks({ gate, quota }: GitHubAskDeps) {
  /**
   * What GitHub answers; "unknown" when the session may not ask it, null when
   * it could not be asked now.
   */
  return async function asked<T>(
    {
      requests,
      ...work
    }: {
      sessionId: string;
      repositoryId: string;
      purpose: "clone" | "pull_request_read";
      requests: number;
    },
    ask: (grant: GitHubGrant) => Promise<T>,
  ): Promise<T | "unknown" | null> {
    let unit: string | null = null;
    try {
      // Judged as the session's own work on the repository is.
      const grant = await gate.grant({ ...work, actor: null });
      if (grant === null) return "unknown";
      unit = await grant.unit();
      if (!(await quota.spend(unit, requests))) return null;
      return await ask(grant);
    } catch (error) {
      // The session may not see the repository now: nothing to ask again.
      if (error instanceof GitHubGateError) return "unknown";
      if (error instanceof GitHubCallError) {
        if (unit !== null && error.retryAt !== null) {
          await quota.noteRateLimit(unit, {
            limit: error.rateLimit?.limit ?? null,
            pausedUntil: error.retryAt,
          });
        }
        return null;
      }
      if (
        error instanceof ForgeCredentialError ||
        error instanceof GitHubUnavailableError
      ) {
        return null;
      }
      throw error;
    }
  };
}
