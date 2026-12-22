import {
  createPostgresAgentStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresGitHubSettingsStore,
  type Database,
} from "@werft-ai/db";
import { lookAroundWatch, type SessionCatalogView } from "@werft-ai/platform";
import { githubAgentContextOn } from "./github-agent-context.ts";

/**
 * Whether a look-around routine's places are still readable, from the stored
 * settings alone: the slack role that runs routines holds no GitHub App key
 * or token.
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
  });
}
