import { policyPinsSchema } from "@werft-ai/contracts";
import { deriveReleaseId } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases } from "../schema.ts";

/**
 * A copy of the release `from` that names a repository, and with `github` a
 * pin, as an installation's releases from before the agent's GitHub settings
 * had a row of their own do. No request makes one any more. It is stored under
 * the id it hashes to; a pin this build cannot read is hashed as it is.
 */
export async function pinnedRelease(
  db: Pick<Database, "select" | "insert">,
  from: string,
  pinned: { repositoryId?: string; github?: unknown },
): Promise<string> {
  const [release] = await db
    .select()
    .from(agentReleases)
    .where(eq(agentReleases.id, from));
  if (!release) throw new Error(`no release ${from}`);
  const repositoryId = pinned.repositoryId ?? release.repositoryId;
  const pins = {
    ...(release.policyPins as Record<string, unknown>),
    ...(pinned.github === undefined ? {} : { github: pinned.github }),
  };
  const read = policyPinsSchema.safeParse(pins);
  const policyPins = read.success ? read.data : pins;
  const id = deriveReleaseId({
    agent_id: release.agentId,
    card_sha256: release.cardSha256,
    connection_id: release.connectionId,
    repository_id: repositoryId,
    runtime_config_snapshot: release.runtimeConfigSnapshot,
    effective_tools: release.effectiveTools,
    policy_pins: policyPins,
    instructions_snapshot: release.instructionsSnapshot,
  } as Parameters<typeof deriveReleaseId>[0]);
  await db.insert(agentReleases).values({
    ...release,
    id,
    repositoryId,
    policyPins,
    createdAt: sql`clock_timestamp()`,
  });
  return id;
}
