import type { GitHubAppRole } from "@werft-ai/contracts";
import {
  type GitHubConnectionChoice,
  gitHubConnectionUse,
  onlyGitHubConnection,
  pinnedGitHubConnection,
} from "../../access-control/index.ts";
import {
  ForgeCredentialError,
  type RepoRef,
  repoKeyOf,
} from "../../action/ports/forge.ts";
import type {
  ClaimPinAudit,
  GitHubPinStore,
} from "../ports/github-app-store.ts";
import type {
  GitHubConnection,
  GitHubConnectionSource,
  GitHubConnections,
  RegisteredGitHubConnection,
} from "../ports/github-gate.ts";

export type GitHubConnectionResolver = ReturnType<
  typeof createGitHubConnectionResolver
>;

/**
 * Picks a repository's connection from its pin, or, with none, from the one
 * console connection of the role that reaches it. Never falls back to
 * another connection than the pinned one.
 */
export function createGitHubConnectionResolver(deps: {
  connections: GitHubConnections;
  /** Null when the API runs without a database for pins (tests). */
  pins: Pick<GitHubPinStore, "get" | "pinFirst"> | null;
}) {
  const { connections, pins } = deps;

  async function reaching(
    candidates: readonly RegisteredGitHubConnection[],
    repo: RepoRef,
  ): Promise<RegisteredGitHubConnection[] | { retryable: boolean }> {
    const answers = await Promise.allSettled(
      candidates.map((candidate) => candidate.connection.installed(repo)),
    );
    // One connection GitHub did not answer for might be the one reaching it:
    // choosing among the others could pick a second App.
    const failed = answers.filter(
      (answer) => answer.status === "rejected" || answer.value === null,
    );
    if (failed.length > 0) {
      return {
        retryable: failed.every(
          (answer) =>
            answer.status === "rejected" &&
            answer.reason instanceof ForgeCredentialError &&
            answer.reason.retryable,
        ),
      };
    }
    return candidates.filter(
      (_, index) =>
        (answers[index] as PromiseFulfilledResult<boolean>).value === true,
    );
  }

  return {
    /**
     * `pin`: leave the first pin when one connection reaches an unpinned
     * repository (a token issue does; a read for a badge does not).
     * `claim`: the pin is a claim's, for its commit author, and is audited
     * with the session rather than counted as a first mint.
     */
    async resolve(
      repositoryId: string,
      role: GitHubAppRole,
      repo: RepoRef,
      options: {
        pin: boolean;
        /** The role's source the caller already read, so it is read once. */
        source?: GitHubConnectionSource | null;
        claim?: ClaimPinAudit;
      },
    ): Promise<GitHubConnectionChoice> {
      const source =
        options.source === undefined
          ? connections(repositoryId, role)
          : options.source;
      if (source === null) return { kind: "none" };
      if (source.kind === "fixed") {
        return gitHubConnectionUse(source.connection, null);
      }
      const { candidates } = source;
      const pin = pins === null ? null : await pins.get(repositoryId, role);
      if (pin !== null) return pinnedGitHubConnection(candidates, pin);
      if (candidates.length === 0) return { kind: "none" };
      const only = onlyGitHubConnection(await reaching(candidates, repo));
      if ("kind" in only) return only;
      if (!options.pin || pins === null) {
        return gitHubConnectionUse(only.connection, only.id);
      }
      const target = {
        repositoryId,
        role,
        connectionId: only.id,
        appId: only.appId,
      };
      const { pin: kept, created } = await pins.pinFirst(
        options.claim === undefined
          ? { ...target, pinnedBy: "first_mint" }
          : { ...target, pinnedBy: "claim", audit: options.claim },
      );
      const pinnedBy = options.claim === undefined ? "first_mint" : "claim";
      if (kept === null) {
        return {
          kind: "unreachable",
          pinState: "pinned_unreachable",
          connectionId: only.id,
        };
      }
      if (!created) return pinnedGitHubConnection(candidates, kept);
      return gitHubConnectionUse(only.connection, only.id, pinnedBy);
    },

    /**
     * Whether the role's App reaches the repository: the pinned connection's
     * answer, or with no pin true when exactly one connection reaches it and
     * false when none does. Null when GitHub did not answer, several reach
     * it, or no connection serves the role.
     */
    async installed(
      repositoryId: string,
      role: GitHubAppRole,
      repo: RepoRef,
    ): Promise<boolean | null> {
      const source = connections(repositoryId, role);
      if (source === null) return null;
      if (source.kind === "fixed") {
        return source.connection.installed(repo).catch(() => null);
      }
      const pin = pins === null ? null : await pins.get(repositoryId, role);
      if (pin !== null) {
        if (pin.connectionId === null) return false;
        const found = source.candidates.find(
          ({ id }) => id === pin.connectionId,
        );
        return found === undefined || found.appId !== pin.appId
          ? null
          : found.connection.installed(repo).catch(() => null);
      }
      if (source.candidates.length === 0) return null;
      const reached = await reaching(source.candidates, repo);
      if (!Array.isArray(reached)) return null;
      return reached.length === 0 ? false : reached.length === 1 ? true : null;
    },

    /**
     * `installed` for several repositories of one role, asking each
     * connection once about all the repositories that can reach it. The same
     * answers as `installed`; a connection GitHub did not answer for leaves
     * its repositories null, and no repository falls back to a lookup of its
     * own.
     */
    async installedMany(
      role: GitHubAppRole,
      items: readonly { repositoryId: string; repo: RepoRef }[],
    ): Promise<Map<string, boolean | null>> {
      type Plan =
        | { kind: "answer"; answer: boolean | null }
        | { kind: "one"; connection: GitHubConnection }
        | {
            kind: "candidates";
            candidates: readonly RegisteredGitHubConnection[];
          };
      const plans = new Map<string, Plan>();
      const asked = new Map<GitHubConnection, RepoRef[]>();
      const ask = (connection: GitHubConnection, repo: RepoRef) =>
        asked.set(connection, [...(asked.get(connection) ?? []), repo]);
      for (const { repositoryId, repo } of items) {
        const source = connections(repositoryId, role);
        if (source === null) {
          plans.set(repositoryId, { kind: "answer", answer: null });
        } else if (source.kind === "fixed") {
          ask(source.connection, repo);
          plans.set(repositoryId, {
            kind: "one",
            connection: source.connection,
          });
        } else {
          const pin = pins === null ? null : await pins.get(repositoryId, role);
          if (pin !== null) {
            const found =
              pin.connectionId === null
                ? undefined
                : source.candidates.find(({ id }) => id === pin.connectionId);
            if (pin.connectionId === null) {
              plans.set(repositoryId, { kind: "answer", answer: false });
            } else if (found === undefined || found.appId !== pin.appId) {
              plans.set(repositoryId, { kind: "answer", answer: null });
            } else {
              ask(found.connection, repo);
              plans.set(repositoryId, {
                kind: "one",
                connection: found.connection,
              });
            }
          } else if (source.candidates.length === 0) {
            plans.set(repositoryId, { kind: "answer", answer: null });
          } else {
            for (const candidate of source.candidates) {
              ask(candidate.connection, repo);
            }
            plans.set(repositoryId, {
              kind: "candidates",
              candidates: source.candidates,
            });
          }
        }
      }
      const replies = new Map<
        GitHubConnection,
        ReadonlyMap<string, boolean | null> | null
      >();
      await Promise.all(
        [...asked].map(async ([connection, repos]) =>
          replies.set(
            connection,
            await connection.installedOn(repos).catch(() => null),
          ),
        ),
      );
      const replyFor = (connection: GitHubConnection, repo: RepoRef) =>
        replies.get(connection)?.get(repoKeyOf(repo)) ?? null;
      const result = new Map<string, boolean | null>();
      for (const { repositoryId, repo } of items) {
        const plan = plans.get(repositoryId);
        if (plan === undefined || plan.kind === "answer") {
          result.set(repositoryId, plan?.answer ?? null);
        } else if (plan.kind === "one") {
          result.set(repositoryId, replyFor(plan.connection, repo));
        } else {
          const answers = plan.candidates.map((candidate) =>
            replyFor(candidate.connection, repo),
          );
          // One connection GitHub did not answer for might be the one
          // reaching it, as in `reaching`.
          const reached = answers.filter((answer) => answer === true).length;
          result.set(
            repositoryId,
            answers.includes(null)
              ? null
              : reached === 0
                ? false
                : reached === 1
                  ? true
                  : null,
          );
        }
      }
      return result;
    },
  };
}
