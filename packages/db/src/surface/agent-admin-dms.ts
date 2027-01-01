import type { Notice } from "@werft-ai/contracts/notices";
import { and, eq, isNull } from "drizzle-orm";
import { hasAgentRelation } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  memberships,
  slackApps,
  slackInstallations,
  users,
} from "../schema.ts";
import { keepNotices } from "./system-notices.ts";

/**
 * Lists the notice in the console for each live manager of the agent, Slack or
 * not. In the caller's transaction.
 */
export async function keepForManagers(
  tx: Database,
  agent: { id: string; workspaceId: string },
  sourceKey: string,
  notice: Notice,
): Promise<void> {
  const managers = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .innerJoin(
      users,
      and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
    )
    .where(
      and(
        eq(memberships.workspaceId, agent.workspaceId),
        isNull(memberships.disabledAt),
        hasAgentRelation(
          tx,
          agent.workspaceId,
          memberships.userId,
          agent.id,
          "manager",
        ),
      ),
    );
  await keepNotices(
    tx,
    managers.map(({ userId }) => ({
      workspaceId: agent.workspaceId,
      userId,
      sourceKey,
      notice,
    })),
  );
}

/**
 * Where each manager of the agent is written to directly: a live member of its
 * workspace whose Slack account is linked in a Slack team the agent's app is
 * installed in, once per person. An agent with no Slack app, and a manager with
 * no linked account, are left out.
 */
export const agentAdminsInSlack = (
  tx: Database,
  agent: { id: string; workspaceId: string },
) =>
  tx
    .selectDistinctOn([memberships.userId], {
      userId: memberships.userId,
      locale: users.locale,
      slackAppId: slackApps.id,
      installationId: slackInstallations.id,
      slackUserId: linkedAccounts.externalUserId,
    })
    .from(slackApps)
    .innerJoin(
      slackInstallations,
      and(
        eq(slackInstallations.appId, slackApps.appId),
        eq(slackInstallations.status, "verified"),
      ),
    )
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, slackApps.workspaceId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, linkedAccounts.workspaceId),
        eq(memberships.userId, linkedAccounts.userId),
        isNull(memberships.disabledAt),
      ),
    )
    .innerJoin(
      users,
      and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
    )
    .where(
      and(
        eq(slackApps.workspaceId, agent.workspaceId),
        eq(slackApps.agentId, agent.id),
        eq(slackApps.kind, "agent"),
        eq(slackApps.state, "created"),
        hasAgentRelation(
          tx,
          agent.workspaceId,
          memberships.userId,
          agent.id,
          "manager",
        ),
      ),
    )
    .orderBy(memberships.userId, slackInstallations.id);
