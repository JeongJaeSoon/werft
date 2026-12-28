import { randomUUID } from "node:crypto";
import { ASSISTANT_NAMES, DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import type { AssistantStore } from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { agentUsable, lockManager } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  agentUsage,
  agentUsageTargets,
  agentVersions,
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { newCharacter } from "./agent-character.ts";

const assistantOf = (workspaceId: string) =>
  and(
    eq(agents.workspaceId, workspaceId),
    eq(agents.kind, "assistant"),
    notDeleted(agents),
  );

/** The agent's monthly budget, written by the module that keeps budgets. */
export type AssistantBudget = {
  /** The amount as a budget keeps it. */
  stored(usd: number): number;
  save(
    tx: Database,
    workspaceId: string,
    agentId: string,
    usd: number,
  ): Promise<unknown>;
};

export function createPostgresAssistantStore(
  db: Database,
  budget: AssistantBudget,
): AssistantStore {
  return {
    async find(workspaceId, userId) {
      const [row] = await db
        .select({
          agentId: agents.id,
          usable: agentUsable(
            db,
            workspaceId,
            { userId, keyAgentId: null },
            agents.id,
          ).mapWith(Boolean),
        })
        .from(agents)
        .where(assistantOf(workspaceId))
        .limit(1);
      return row ?? null;
    },

    turnOn(input) {
      const { workspaceId, userId } = input;
      const teamIds = input.usage.teamIds.map((id) => id.toLowerCase()).sort();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, userId))) {
          return { outcome: "actor_inactive" };
        }
        const teams =
          teamIds.length === 0 || !teamIds.every((id) => UUID.test(id))
            ? []
            : await tx
                .select({ id: memberTeams.id })
                .from(memberTeams)
                .where(
                  and(
                    eq(memberTeams.workspaceId, workspaceId),
                    inArray(memberTeams.id, teamIds),
                    isNull(memberTeams.archivedAt),
                  ),
                )
                .orderBy(asc(memberTeams.id))
                .for("share");
        if (teams.length !== teamIds.length) {
          return { outcome: "team_not_found" };
        }
        const [owner] = await tx
          .select({ locale: users.locale })
          .from(workspaces)
          .innerJoin(users, eq(users.id, workspaces.primaryOwnerUserId))
          .where(eq(workspaces.id, workspaceId));
        const agentId = randomUUID();
        const inserted = await tx
          .insert(agents)
          .values({
            id: agentId,
            workspaceId,
            kind: "assistant",
            slug: `assistant-${agentId.slice(0, 8)}`,
            name: ASSISTANT_NAMES[owner?.locale ?? DEFAULT_USER_LOCALE],
            ...(await newCharacter(tx, { workspaceId }, agentId)),
            managingTeamId: null,
            githubEnabled: false,
            packagesEnabled: false,
            dockerPolicy: "blocked",
            memoryAccess: "read_write",
            createdBy: userId,
          })
          .onConflictDoNothing()
          .returning({ id: agents.id });
        if (inserted.length === 0) return { outcome: "already_on" };
        const budgetUsd = budget.stored(input.monthlyBudgetUsd);
        if (budgetUsd > 0) {
          await budget.save(tx, workspaceId, agentId, budgetUsd);
        }
        await tx.insert(agentVersions).values({
          id: randomUUID(),
          agentId,
          versionNo: 1,
          card: input.card,
          contentSha256: input.contentSha256,
          createdBy: userId,
        });
        await tx.insert(agentUsage).values({
          agentId,
          workspaceId,
          scope: input.usage.scope,
          updatedBy: userId,
        });
        if (teamIds.length > 0) {
          await tx.insert(agentUsageTargets).values(
            teamIds.map((teamId) => ({
              agentId,
              workspaceId,
              teamId,
              createdBy: userId,
            })),
          );
        }
        await writeSucceededReceipt(tx, input.principal, {
          operation: "create_agent",
          resource: { kind: "agent", id: agentId },
          workspaceId,
          result: {
            assistant: true,
            usage: { scope: input.usage.scope, team_ids: teamIds },
            monthly_budget_usd: budgetUsd,
          },
        });
        return { outcome: "turned_on", agentId };
      });
    },
  };
}
