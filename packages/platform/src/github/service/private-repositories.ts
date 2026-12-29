import { repoRefOf } from "../../action/ports/forge.ts";
import type { GitHubApi } from "../../action/ports/github-api.ts";
import type { PrivateRepositories } from "../ports/github-gate.ts";

const ANSWER_WAIT_MS = 3_000;

/**
 * `GitHubGate.privateRepositories` of the repositories given, each asked for
 * through `read`. Of none, not every one is private.
 */
export async function privateRepositoriesOf(
  read: (
    repositoryId: string,
  ) => Promise<{ api: Pick<GitHubApi, "getRepository"> } | null>,
  repositories: readonly { id: string; url: string }[],
  waitMs = ANSWER_WAIT_MS,
): Promise<PrivateRepositories> {
  const isPrivate = async (repositoryId: string) =>
    (await (await read(repositoryId))?.api.getRepository())?.private === true;
  const signal = AbortSignal.timeout(waitMs);
  const late = new Promise<false>((resolve) => {
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });
  const known = await Promise.all(
    repositories.map(({ id }) =>
      Promise.race([isPrivate(id).catch(() => false), late]),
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
