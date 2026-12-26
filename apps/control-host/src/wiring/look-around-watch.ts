import {
  createPostgresAgentStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresGitHubSettingsStore,
  createPostgresLookAroundMarks,
  createPostgresLookAroundReads,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubConversationReadGate,
  lookAroundJudge,
  lookAroundWatch,
  readLookAroundMarks,
  type SessionCatalogView,
} from "@werft-ai/platform";
import { githubAgentContextOn } from "./github-agent-context.ts";

/**
 * Whether a look-around routine's places are still readable, and their marks
 * of change, from the database alone: the slack role that runs routines holds
 * no GitHub App key or token.
 */
export function wireLookAroundWatch(deps: {
  db: Database;
  catalog: Pick<SessionCatalogView, "repositories">;
}) {
  return lookAroundWatch({
    agents: githubAgentContextOn(
      deps.db,
      createPostgresAgentStore(deps.db),
      createPostgresGitHubSettingsStore(deps.db),
    ),
    catalog: deps.catalog,
    workspaceMcp: createPostgresAgentWorkspaceMcpStore(deps.db),
    marks: createPostgresLookAroundMarks(deps.db),
  });
}

/** What a pass over the routines needs of it: the watch, and the judge of what a run read. */
export function wireLookAroundRuns(
  deps: Parameters<typeof wireLookAroundWatch>[0] & {
    logger: Pick<StructuredLogger, "warn">;
  },
) {
  const watched = wireLookAroundWatch(deps);
  return {
    watched,
    judgeLookAroundRuns: lookAroundJudge({
      store: createPostgresLookAroundReads(deps.db),
      watched,
      catalog: deps.catalog,
      workspaceMcp: createPostgresAgentWorkspaceMcpStore(deps.db),
      logger: deps.logger,
    }),
  };
}

const MARKS_PASS_MS = 30_000;

/** The api role's half: reads the marks that `wireLookAroundWatch` compares. */
export function startLookAroundMarks(deps: {
  db: Database;
  github: Pick<GitHubConversationReadGate, "conversationRead">;
  logger: Pick<StructuredLogger, "warn">;
}): void {
  const store = createPostgresLookAroundMarks(deps.db);
  let running = false;
  const pass = async () => {
    if (running) return;
    running = true;
    try {
      await readLookAroundMarks({ ...deps, store });
    } catch (error) {
      deps.logger.warn("Look-around marks not read", {
        error: error instanceof Error ? error.name : "unknown",
      });
    } finally {
      running = false;
    }
  };
  setInterval(() => void pass(), MARKS_PASS_MS).unref();
}
