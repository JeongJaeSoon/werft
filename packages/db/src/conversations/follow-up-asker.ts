import type { FollowUpAskedBy } from "@werft-ai/platform";
import { turnSubmitter } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { usageOf } from "../usage/index.ts";

/**
 * Whether the person a follow-up is for may use its agent now, days after they
 * asked: as one who calls it is judged. Someone no longer active in the
 * workspace may not. A Slack user with no linked account is no one's team.
 */
export async function followUpAskerReaches(
  db: Database,
  asked: { workspaceId: string; agentId: string; askedBy: FollowUpAskedBy },
): Promise<boolean> {
  const { workspaceId, agentId, askedBy } = asked;
  const who =
    askedBy.kind === "user"
      ? await turnSubmitter(db, workspaceId, askedBy.id, null, null)
      : { userId: null, role: null, keyAgentId: null };
  if (who === null) return false;
  return (await usageOf(db, { workspaceId, agentId, who, lock: false }))
    .allowed;
}
