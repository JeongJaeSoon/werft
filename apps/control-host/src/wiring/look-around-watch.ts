import {
  createPostgresAgentStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresGitHubSettingsStore,
  createPostgresLookAroundMarks,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubConversationReadGate,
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
