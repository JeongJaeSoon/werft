import type { SkillAgent } from "@werft-ai/platform";
import { and, asc, eq } from "drizzle-orm";
import { agentsByUse, agentsNamedTo, usingAgent } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import { agents, extensionAttachments } from "../../schema.ts";

/** The agents given each skill, by its name, that the person may be told of. */
export async function agentsUsingSkills(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<Map<string, SkillAgent[]>> {
  return agentsByUse(
    await db
      .select({
        use: extensionAttachments.name,
        agent: {
          ...usingAgent,
          pinnedVersionId: extensionAttachments.bundleId,
        },
      })
      .from(extensionAttachments)
      .innerJoin(agents, eq(agents.id, extensionAttachments.agentId))
      .where(
        and(
          eq(extensionAttachments.mode, "required"),
          agentsNamedTo(db, workspaceId, userId),
        ),
      )
      .orderBy(asc(agents.name), asc(agents.id)),
  );
}
