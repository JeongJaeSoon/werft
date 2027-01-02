import { MCP_TOOL_PREFIX, retiredCatalogServerOf } from "@werft-ai/contracts";
import { mcpDenyOf } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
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

type ReadRelease = { id: string; denied: unknown; perTool: unknown };

/**
 * A column of a read of `agents`: what the release each runs on, those it ran
 * on before (`release_denies_standing`) and `releaseId` say of MCP tools.
 * `releaseDeniesIn` reads it.
 */
export const releaseToolsOf = (releaseId?: string) =>
  sql<ReadRelease[] | null>`(
    SELECT jsonb_agg(jsonb_build_object('id', r.id,
      'denied', jsonb_build_object('mcp_deny',
        r.runtime_config_snapshot -> 'mcp_deny'),
      'perTool', r.policy_pins #> '{tools,per_tool}'))
    FROM ${agentReleases} r
    WHERE r.agent_id = ${agents.id}
      AND (r.id IN (${agents.activeReleaseId}, ${releaseId ?? null}::text)
        OR r.id = ANY (${agents.releaseDeniesStanding})))`;

/** The MCP tools each release denies; one that denies none is left out. */
export const releaseDeniesIn = (
  read: readonly ReadRelease[] | null | undefined,
): { releaseId: string; deny: string[] }[] =>
  (read ?? [])
    .map(({ id, denied, perTool }) => ({
      releaseId: id,
      deny: denyOf(denied, perTool),
    }))
    .filter(({ deny }) => deny.length > 0);

/**
 * `release_denies_standing` once the agent leaves the release it runs on: with
 * that one, where it denies a tool. The next one says nothing of it.
 */
export async function deniesStandingAfter(
  tx: Database,
  agent: { activeReleaseId: string | null; releaseDeniesStanding: string[] },
): Promise<string[]> {
  const { activeReleaseId: left, releaseDeniesStanding: standing } = agent;
  if (left === null || standing.includes(left)) return standing;
  const release = await releaseMcpOf(tx, left);
  return release?.deny.length ? [...standing, left] : standing;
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
