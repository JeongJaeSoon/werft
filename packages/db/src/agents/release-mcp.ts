import { retiredCatalogServerOf } from "@werft-ai/contracts";
import { mcpDenyOf } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agentVersions } from "../schema.ts";

type ReleaseMcp = {
  agentId: string;
  /** The retired catalog server the card names (`retiredCatalogServerOf`). */
  retired: string | null;
  perTool: Record<string, string>;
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
    perTool: pins.tools?.per_tool ?? {},
    deny: mcpDenyOf(release.snapshot),
  };
}
