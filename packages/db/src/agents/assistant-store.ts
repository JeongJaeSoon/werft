import { randomUUID } from "node:crypto";
import { ASSISTANT_NAMES, DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import type { AssistantStore } from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  agentUsable,
  insertAgentUsage,
  lockManager,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  agentVersions,
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { insertUsageTargets } from "../usage/index.ts";
import { ASSISTANT_CHARACTER } from "./agent-character.ts";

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
    of: { kind: "agent"; agentId: string },
    limit: { costUsd: number },
  ): Promise<unknown>;
};

/**
 * A transaction that can make the key an assistant's web addresses are kept
 * with, where there is none yet. `work` may run more than once.
 */
export type WithAddressKey = <T>(
  work: (tx: Database, keepKey: () => Promise<void>) => Promise<T>,
) => Promise<T>;

export function createPostgresAssistantStore(
  db: Database,
  budget: AssistantBudget,
  withAddressKey: WithAddressKey,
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

    async turnOn(input) {
      const { workspaceId, userId } = input;
      const teamIds = input.usage.teamIds.map((id) => id.toLowerCase()).sort();
      return withAddressKey(async (tx, keepKey) => {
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
            characterKind: ASSISTANT_CHARACTER.kind,
            characterColor: ASSISTANT_CHARACTER.color,
            // Its trigger gives it one that is nobody's.
            managingTeamId: sql`NULL`,
            githubEnabled: false,
            packagesEnabled: false,
            dockerPolicy: "blocked",
            memoryAccess: "read_write",
            createdBy: userId,
          })
          .onConflictDoNothing()
          .returning({ id: agents.id });
        if (inserted.length === 0) return { outcome: "already_on" };
        await keepKey();
        const costUsd = budget.stored(input.monthlyBudgetUsd);
        if (costUsd > 0) {
          const of = { kind: "agent", agentId } as const;
          await budget.save(tx, workspaceId, of, { costUsd });
        }
        await tx.insert(agentVersions).values({
          id: randomUUID(),
          agentId,
          versionNo: 1,
          card: input.card,
          contentSha256: input.contentSha256,
          createdBy: userId,
        });
        await insertAgentUsage(tx, {
          agentId,
          workspaceId,
          scope: input.usage.scope,
          updatedBy: userId,
        });
        await insertUsageTargets(tx, { workspaceId, agentId, userId }, teamIds);
        await writeSucceededReceipt(tx, input.principal, {
          operation: "create_agent",
          resource: { kind: "agent", id: agentId },
          workspaceId,
          result: {
            assistant: true,
            usage: { scope: input.usage.scope, team_ids: teamIds },
            monthly_budget_usd: costUsd,
          },
        });
        return { outcome: "turned_on", agentId };
      });
    },
  };
}
