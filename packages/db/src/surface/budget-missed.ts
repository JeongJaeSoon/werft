import type { BudgetMissed } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { readAgentBudget } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { channelInside } from "./slack-channel-left.ts";

/**
 * What a channel's line says kept work from being done, by the agent's budget
 * as it stands or as it `ended` the call; `untold` where the workspace is not
 * known to read the channel alone.
 */
export async function budgetMissedWhy(
  db: Database,
  place: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    channelId: string;
  },
  ended?: "spent" | "short",
): Promise<BudgetMissed["why"]> {
  const [read] = rowsOf<{ inside: boolean }>(
    await db.execute(
      sql`SELECT ${channelInside(
        sql`${place.installationId}::uuid`,
        sql`${place.channelId}::text`,
      )} AS inside`,
    ),
  );
  if (!read?.inside) return "untold";
  if (ended !== undefined) return ended;
  const budget = await readAgentBudget(db, place.workspaceId, place.agentId);
  return budget !== null &&
    budget.limit.costUsd > 0 &&
    budget.usage.costUsd.stopped &&
    !budget.usage.costUsd.short
    ? "spent"
    : "short";
}
