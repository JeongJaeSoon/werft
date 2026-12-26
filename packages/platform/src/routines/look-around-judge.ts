import type { LookAroundSource, LookAroundUnread } from "@werft-ai/contracts";
import { type RepoRef, repoRefOf } from "../action/ports/forge.ts";
import type { SessionCatalogView } from "../catalog/index.ts";
import type { AgentWorkspaceMcpStore } from "../extensions/ports/agent-workspace-mcp-store.ts";
import { lookAroundPlaceUnread, nextPlaceRead } from "./look-around-reads.ts";
import type { LookAroundWatch } from "./look-around-watch.ts";
import type {
  LookAroundReadStore,
  UnjudgedLookAroundRun,
} from "./ports/look-around-read-store.ts";

/**
 * Judges which of its places each look-around run that is over read, and
 * keeps that with the run, with what its channel is to be told. A run that
 * cannot be judged now, or not yet, is left for the next pass, and is over all
 * the same.
 */
export function lookAroundJudge(deps: {
  store: LookAroundReadStore;
  watched: LookAroundWatch;
  catalog: Pick<SessionCatalogView, "repositories">;
  workspaceMcp: Pick<AgentWorkspaceMcpStore, "list">;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}): (limit: number) => Promise<void> {
  const { store } = deps;
  const repoOf = (source: LookAroundSource): RepoRef | null =>
    "repositoryId" in source &&
    Object.hasOwn(deps.catalog.repositories, source.repositoryId)
      ? repoRefOf(deps.catalog.repositories[source.repositoryId]?.url ?? "")
      : null;

  const judge = async ({ runId, routine, skipped }: UnjudgedLookAroundRun) => {
    const { sources } = routine;
    const servers = sources.some(({ kind }) => kind === "connector")
      ? ((await deps.workspaceMcp.list(routine.workspaceId, routine.agentId)) ??
        [])
      : [];
    const evidence = await store.evidence(runId);
    let off: readonly string[] = [];
    if (skipped) {
      const watched = await deps.watched(routine);
      if ("unreadable" in watched) off = watched.unreadable;
    }
    const judged = sources.map((source) => {
      const repo = repoOf(source);
      const server =
        source.kind === "connector"
          ? (servers.find(
              ({ serverId }) =>
                serverId.toLowerCase() === source.serverId.toLowerCase(),
            )?.name ?? null)
          : null;
      const unread = skipped
        ? off.includes(source.id)
          ? ("turned_off" as const)
          : undefined
        : lookAroundPlaceUnread(source, { repo, server }, evidence);
      return { source, repo, server, unread };
    });
    // Kept once, so not before what a server's tools answered can be known.
    if (
      !skipped &&
      evidence.toolRecords === "coming" &&
      judged.some(({ server, unread }) => server !== null && unread !== null)
    ) {
      return;
    }
    const before = await store.before(runId);
    const card =
      before === null
        ? await store.toldOnCard(routine)
        : new Map<string, LookAroundUnread>();
    await store.keep(
      runId,
      judged.map(({ source, repo, server, unread }) =>
        nextPlaceRead(
          runId,
          {
            sourceId: source.id,
            kind: source.kind,
            name: nameOf(source, repo, server, unread, evidence.channels),
          },
          unread,
          before?.find(({ sourceId }) => sourceId === source.id) ?? {
            unreadRuns: 0,
            notReadRuns: 0,
            told: card.get(source.id) ?? null,
          },
        ),
      ),
    );
  };

  return async (limit) => {
    for (const run of await store.unjudged(limit)) {
      try {
        await judge(run);
      } catch (error) {
        deps.logger.warn("Look-around run's places not judged", {
          routine_id: run.routine.id,
          run_id: run.runId,
          error: error instanceof Error ? error.message : "error",
        });
      }
    }
  };
}

function nameOf(
  source: LookAroundSource,
  repo: RepoRef | null,
  server: string | null,
  unread: ReturnType<typeof lookAroundPlaceUnread>,
  channels: readonly { sourceId: string; name: string | null }[],
): string {
  switch (source.kind) {
    case "past_tasks":
      return "";
    case "connector":
      return server ?? source.serverId;
    case "channel": {
      // Every other reason is given once the channel was seen to be public;
      // one that turned private is not named to people who are not in it.
      if (unread === "private_channel" || unread === "unavailable") return "";
      const name = channels.find(
        ({ sourceId }) => sourceId === source.id,
      )?.name;
      return name ? `#${name}` : "";
    }
    default:
      return repo === null ? source.repositoryId : `${repo.owner}/${repo.name}`;
  }
}
