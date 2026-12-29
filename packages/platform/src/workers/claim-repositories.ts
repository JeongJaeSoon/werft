import type { AdditionalWorkspaceRepository } from "@werft-ai/contracts";
import type { SessionCatalog } from "../catalog/index.ts";
import { own } from "../checkpoints/index.ts";
import type { GitHubGate } from "../github/ports/github-gate.ts";
import type { RepositoryPinStore } from "../sessions/ports/repository-attachments.ts";

/**
 * The repositories besides its own the session's release lets it work on,
 * reached with the attempt's repository `token` on the route named for each.
 * The list is not pinned at the claim: the gate reads the release and catalog
 * again on every fetch. Each one's commit is, for a worker that parses it: the
 * session's pin.
 *
 * One whose pin a worker could not fetch again is left out, whatever the worker
 * parses, rather than fetched at the branch tip unasked. Unless the checkpoint
 * to restore needs its history: left out then, the session could not be opened
 * again, so it is asked for at the same commit once more.
 */
export async function additionalWorkspaceRepositories(
  deps: {
    catalog: SessionCatalog;
    github?: GitHubGate;
    repositoryPins?: RepositoryPinStore;
  },
  sessionId: string,
  token: string,
  pinned: boolean,
): Promise<AdditionalWorkspaceRepository[]> {
  const ids = (await deps.github?.additionalRepositories?.(sessionId)) ?? [];
  const pins =
    pinned && ids.length > 0
      ? await deps.repositoryPins?.list(sessionId)
      : undefined;
  const lost =
    ids.length > 0
      ? await deps.repositoryPins?.restoreFailures(sessionId)
      : undefined;
  const needed =
    pinned && lost && lost.size > 0
      ? await deps.repositoryPins?.neededByCheckpoint(sessionId)
      : undefined;
  return ids.flatMap((id) => {
    const entry = own(deps.catalog.repositories, id);
    const failed = lost?.get(id);
    const commit = pins?.get(id) ?? failed;
    return entry === undefined ||
      (failed !== undefined && needed?.has(id) !== true)
      ? []
      : [
          {
            id,
            url: entry.url,
            branch: entry.branch,
            access: { kind: "egress_token" as const, token },
            ...(commit === undefined ? {} : { commit }),
          },
        ];
  });
}
