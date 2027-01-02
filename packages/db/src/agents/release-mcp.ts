import { MCP_TOOL_PREFIX, retiredCatalogServerOf } from "@werft-ai/contracts";
import { mcpDenyOf } from "@werft-ai/platform";
import { and, eq, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, agentVersions } from "../schema.ts";

type ReleaseMcp = {
  agentId: string;
  /** The retired catalog server the card names (`retiredCatalogServerOf`). */
  retired: string | null;
  /**
   * The MCP tools a release from before an agent's blocks were all its own
   * row's denies. Servers a session took since were judged with them
   * (`agentToolRulesOf`); those it took before are read less them
   * (`release_denies_moved`).
   */
  deny: string[];
};

const denyOf = (snapshot: unknown, perTool: unknown): string[] => [
  ...mcpDenyOf(snapshot),
  ...Object.entries((perTool ?? {}) as Record<string, string>).flatMap(
    ([tool, policy]) =>
      tool.startsWith(MCP_TOOL_PREFIX) && policy === "deny" ? [tool] : [],
  ),
];

/**
 * The MCP tools that the release the agent runs on denies, and `releaseId`'s
 * own, by release; one that denies none is left out.
 */
export async function releaseDeniesOf(
  db: Database,
  agentId: string,
  releaseId?: string,
): Promise<{ releaseId: string; deny: string[] }[]> {
  const rows = await db
    .select({
      releaseId: agentReleases.id,
      denied: sql<unknown>`jsonb_build_object('mcp_deny', ${agentReleases.runtimeConfigSnapshot} -> 'mcp_deny')`,
      perTool: sql<unknown>`${agentReleases.policyPins} #> '{tools,per_tool}'`,
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(
      and(
        eq(agentReleases.agentId, agentId),
        or(
          eq(agentReleases.id, agents.activeReleaseId),
          releaseId === undefined ? undefined : eq(agentReleases.id, releaseId),
        ),
      ),
    );
  return rows
    .map((row) => ({
      releaseId: row.releaseId,
      deny: denyOf(row.denied, row.perTool),
    }))
    .filter(({ deny }) => deny.length > 0);
}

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
    deny: denyOf(release.snapshot, pins.tools?.per_tool),
  };
}
