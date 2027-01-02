import type {
  AdditionalWorkspaceRepository,
  WorkerCapabilities,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import type { SessionCatalog } from "../catalog/index.ts";
import { own } from "../checkpoints/index.ts";
import type { GitHubGate } from "../github/ports/github-gate.ts";
import type { RepositoryPinStore } from "../sessions/ports/repository-attachments.ts";
import type { WorkerBinding } from "./ports/worker-unit-of-work.ts";

type ClaimRepositoryDeps = {
  catalog: SessionCatalog;
  github?: GitHubGate;
  repositoryPins?: RepositoryPinStore;
};

/**
 * The size, as GitHub reports it, from which a session's repository is fetched
 * without the contents of old files. Below it the fetch is short anyway, and
 * commands that read old contents would only get slower.
 */
export const LARGE_REPOSITORY_KILOBYTES = 200_000;
const SIZE_WAIT_MS = 3_000;
/** A repository hardly changes size, and a session may be claimed every turn. */
const SIZE_KEPT_MS = 60 * 60_000;
const sizes = new WeakMap<
  GitHubGate,
  Map<string, { kilobytes: number; until: number }>
>();

/** The repositories a claim hands its worker, reached with `token`. */
export async function claimRepositories(
  deps: ClaimRepositoryDeps,
  { sessionId, repository }: Pick<WorkerBinding, "sessionId" | "repository">,
  token: string,
  capabilities: WorkerCapabilities | undefined,
): Promise<{
  repository: WorkspaceDescriptor["repository"];
  additional: AdditionalWorkspaceRepository[];
}> {
  const [large, additional] = await Promise.all([
    capabilities?.contents_on_demand === true &&
      repository !== null &&
      isLargeRepository(deps.github, sessionId, repository.url),
    additionalWorkspaceRepositories(
      deps,
      sessionId,
      token,
      capabilities?.repository_pins === true,
    ),
  ]);
  return {
    repository: repository && {
      ...repository,
      ...(large && { contents_on_demand: true }),
    },
    additional,
  };
}

/** False too when GitHub does not tell the size of the session's repository. */
async function isLargeRepository(
  github: GitHubGate | undefined,
  sessionId: string,
  url: string,
): Promise<boolean> {
  if (github === undefined) return false;
  const kept = sizes.get(github) ?? new Map();
  sizes.set(github, kept);
  const size = async (): Promise<number | undefined> => {
    const last = kept.get(url);
    if (last !== undefined && last.until > Date.now()) return last.kilobytes;
    const grant = await github.grant({
      sessionId,
      purpose: "clone",
      actor: null,
      optional: true,
    });
    const kilobytes = (await grant?.api.getRepository())?.sizeKilobytes;
    if (kilobytes !== undefined) {
      kept.set(url, { kilobytes, until: Date.now() + SIZE_KEPT_MS });
    }
    return kilobytes;
  };
  const signal = AbortSignal.timeout(SIZE_WAIT_MS);
  const late = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const known = await Promise.race([size().catch(() => undefined), late]);
  return known !== undefined && known >= LARGE_REPOSITORY_KILOBYTES;
}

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
async function additionalWorkspaceRepositories(
  deps: ClaimRepositoryDeps,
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
