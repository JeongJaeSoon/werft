import { repoRefOf } from "../../action/ports/forge.ts";
import type { GitHubGate, PrivateRepositories } from "../ports/github-gate.ts";

const ANSWER_WAIT_MS = 3_000;

/** `GitHubGate.privateRepositories` of the repositories given. */
export async function privateRepositoriesOf(
  grant: GitHubGate["grant"],
  sessionId: string,
  repositories: readonly { id: string; url: string }[],
  waitMs = ANSWER_WAIT_MS,
): Promise<PrivateRepositories> {
  const isPrivate = async (repositoryId: string) => {
    const read = await grant({
      sessionId,
      repositoryId,
      purpose: "clone",
      actor: null,
      optional: true,
    });
    return (await read?.api.getRepository())?.private === true;
  };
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
  return { names, every: names.length === repositories.length };
}
