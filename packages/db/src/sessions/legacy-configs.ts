import { specSourceSchema } from "@werft-ai/contracts";
import {
  LEGACY_CONFIG_TOKEN,
  ranConfigWithMcp,
  sessionRuntimeConfig,
  withEarlierConfig,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { builtinToolsDenyOf } from "../access-control/index.ts";
import { sessionGitHubMcpOf } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { sessionRepositoryOf } from "./session-repository.ts";
import { sessionWorkspaceMcpOf } from "./workspace-mcp-egress.ts";

/**
 * What `sessions.legacy_runtime_configs` holds once the session is pinned to
 * another release: the config it runs now, as a claim builds it with its MCP
 * servers, ahead of the ones kept before. Read before the pin is written
 * over, in the same transaction. A spec that no longer parses keeps what the
 * row held. The one place a session's configs are gathered for the
 * checkpoints made under them, whoever restores those.
 */
export async function earlierConfigs(
  tx: Database,
  sessionId: string,
): Promise<unknown> {
  const [held] = await tx
    .select({
      id: sessions.id,
      specSource: sessions.specSource,
      platformPrompt: sessions.platformPrompt,
      repositoryMode: sessions.repositoryMode,
      repositoryId: sessions.repositoryId,
      repoUrl: sessions.repoUrl,
      branch: sessions.branch,
      legacy: sessions.legacyRuntimeConfigs,
      callerLimit: sessions.callerLimit,
      agentReleaseId: sessions.agentReleaseId,
      workspaceId: sessions.workspaceId,
      workspaceMcpStart: sessions.workspaceMcpStart,
      githubPolicySource: sessions.githubPolicySource,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (held === undefined) return null;
  const source = specSourceSchema.safeParse(held.specSource);
  if (!source.success) return held.legacy ?? null;
  // What a claim's binding holds of the row, read the way the claim reads
  // it. The limit is pinned when the session is made, so every checkpoint it
  // wrote was digested over the list the limit left.
  // With the servers of the release it holds, read before the pin moves: a
  // server's binding names the release, and the tools are what that release
  // leaves. Not rebuilt later from the release's id, since a workspace server
  // changed or deleted by then would give another list.
  const ran = ranConfigWithMcp(
    sessionRuntimeConfig(
      {
        spec: source.data,
        platformPrompt: held.platformPrompt,
        repository: sessionRepositoryOf(held),
        callerToolsDeny: builtinToolsDenyOf(held.callerLimit),
      },
      LEGACY_CONFIG_TOKEN,
    ),
    {
      workspaceMcp: await sessionWorkspaceMcpOf(tx, held),
      githubMcp: await sessionGitHubMcpOf(tx, held),
    },
  );
  // A digest scheme 1 checkpoint hashed the mode the spec recorded, which a
  // claim no longer runs; it is kept next to the one the session runs.
  const recorded = source.data.permission_mode;
  const kept =
    recorded === ran.permission_mode
      ? held.legacy
      : withEarlierConfig(held.legacy, { ...ran, permission_mode: recorded });
  return withEarlierConfig(kept, ran);
}
