import { repoRefOf } from "../../action/ports/forge.ts";
import type { GitHubApi } from "../../action/ports/github-api.ts";
import type { PrivateRepositories } from "../ports/github-gate.ts";

const ANSWER_WAIT_MS = 3_000;

/**
 * How long GitHub's answer on a repository stands, so the longest a session
 * goes on taking one made public for private (the docs name it).
 */
export const VISIBILITY_KNOWN_MS = 2 * 60_000;
/** How long a repository GitHub did not answer for is not asked about again. */
const UNANSWERED_KNOWN_MS = 15_000;

type Read = (
  repositoryId: string,
) => Promise<{ api: Pick<GitHubApi, "getRepository"> } | null>;
type Repository = { id: string; url: string };

/**
 * Whether a repository is private, each asked for through a session's `read` no
 * more often than the answer stands. GitHub's answer is every session's; that
 * one's read got none is its own alone.
 */
export function knownVisibility(now: () => number = Date.now) {
  const known = new Map<string, { until: number; private: Promise<boolean> }>();
  return (
    sessionId: string,
    read: Read,
    { id, url }: Repository,
  ): Promise<boolean> => {
    const at = now();
    for (const [key, { until }] of known) if (until <= at) known.delete(key);
    const unanswered = `${sessionId} ${url}`;
    const held = known.get(url) ?? known.get(unanswered);
    if (held !== undefined) return held.private;
    const answer = {
      until: at + VISIBILITY_KNOWN_MS,
      private: read(id)
        .then((found) => found?.api.getRepository())
        .then((repository) => {
          if (repository === undefined) throw new Error("No App reads it");
          return repository.private === true;
        })
        .catch(() => {
          known.delete(url);
          known.set(unanswered, {
            until: at + UNANSWERED_KNOWN_MS,
            private: Promise.resolve(false),
          });
          return false;
        }),
    };
    known.set(url, answer);
    return answer.private;
  };
}

/**
 * `GitHubGate.privateRepositories` of the repositories given, each as
 * `isPrivate` says. Of none, not every one is private.
 */
export async function privateRepositoriesOf(
  isPrivate: (repository: Repository) => Promise<boolean>,
  repositories: readonly Repository[],
  waitMs = ANSWER_WAIT_MS,
): Promise<PrivateRepositories> {
  const signal = AbortSignal.timeout(waitMs);
  const late = new Promise<false>((resolve) => {
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });
  const known = await Promise.all(
    repositories.map((repository) =>
      Promise.race([isPrivate(repository), late]),
    ),
  );
  const names = repositories.flatMap(({ url }, i) => {
    const repo = known[i] ? repoRefOf(url) : null;
    return repo === null
      ? []
      : [`${new URL(url).host}/${repo.owner}/${repo.name}`];
  });
  return {
    names,
    every: names.length > 0 && names.length === repositories.length,
  };
}
