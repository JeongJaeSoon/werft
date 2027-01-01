import { MCP_TOOL_PREFIX, retiredCatalogServerOf } from "@werft-ai/contracts";
import { mcpDenyOf } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agentVersions } from "../schema.ts";

type ReleaseMcp = {
  agentId: string;
  /** The retired catalog server the card names (`retiredCatalogServerOf`). */
  retired: string | null;
  /**
   * The MCP tools a release from before an agent's blocks were all its own
   * row's denies. They were moved there, and count for a session only until
   * its servers are taken again (`release_denies_moved`).
   */
  deny: string[];
};

// Read off the stored card and pins without the full schemas: a release is
// immutable and was parsed whole when it was made.
export async function releaseMcpOf(
  executor: Database,
  releaseId: string,
): Promise<ReleaseMcp | null> {
  const [release] = await executor
    .select({
      agentId: agentReleases.agentId,
      card: agentVersions.card,
      policyPins: agentReleases.policyPins,
      snapshot: agentReleases.runtimeConfigSnapshot,
    })
    .from(agentReleases)
    .innerJoin(
      agentVersions,
      and(
        eq(agentVersions.id, agentReleases.versionId),
        eq(agentVersions.agentId, agentReleases.agentId),
      ),
    )
    .where(eq(agentReleases.id, releaseId))
    .limit(1);
  if (!release) return null;
  const pins = release.policyPins as {
    tools?: { per_tool?: Record<string, string> };
  };
  return {
    agentId: release.agentId,
    retired: retiredCatalogServerOf(release.card),
    deny: [
      ...mcpDenyOf(release.snapshot),
      ...Object.entries(pins.tools?.per_tool ?? {}).flatMap(([tool, policy]) =>
        tool.startsWith(MCP_TOOL_PREFIX) && policy === "deny" ? [tool] : [],
      ),
    ],
  };
}
