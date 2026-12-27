import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  isolationLoweredDmKey,
  isolationLoweredDmText,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { administers } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  launchPlans,
  linkedAccounts,
  memberships,
  slackApps,
  slackInstallations,
  slackOutbox,
  users,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";

/**
 * The direct message that sessions of the agent ran at the standard level
 * because the installation has no highest one, to each admin of the agent: a
 * live member of its workspace whose Slack account is linked in a Slack team
 * the agent's app is installed in, once per person for as long as the agent
 * has not launched at the highest level in between (`isolationLoweredDmKey`).
 * An agent with no Slack app, and an admin with no linked account, are left
 * out. In the caller's transaction; returns the rows it wrote.
 */
export async function enqueueIsolationLoweredDms(
  tx: Database,
  input: { sessionId: string; agentId: string },
): Promise<number> {
  const [agent] = await tx
    .select({ workspaceId: agents.workspaceId, name: agents.name })
    .from(agents)
    .where(eq(agents.id, input.agentId))
    .limit(1);
  if (!agent) return 0;
  const [lastHighest] = await tx
    .select({ id: launchPlans.id })
    .from(launchPlans)
    .where(
      and(
        eq(launchPlans.agentId, input.agentId),
        eq(launchPlans.runtime, "highest"),
        isNotNull(launchPlans.workerLaunchId),
      ),
    )
    .orderBy(desc(launchPlans.createdAt))
    .limit(1);
  const admins = await tx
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
        eq(slackApps.agentId, input.agentId),
        eq(slackApps.kind, "agent"),
        eq(slackApps.state, "created"),
        administers(tx, agent.workspaceId, memberships.userId, input.agentId),
      ),
    )
    .orderBy(memberships.userId, slackInstallations.id);
  let written = 0;
  for (const admin of admins) {
    const locale = (admin.locale as UserLocale | null) ?? DEFAULT_USER_LOCALE;
    const rows = await tx
      .insert(slackOutbox)
      .values({
        id: randomUUID(),
        workspaceId: agent.workspaceId,
        agentId: input.agentId,
        slackAppId: admin.slackAppId,
        installationId: admin.installationId,
        ...surfaceOutboxSaid({
          kind: "agent_admin_dm",
          body: {
            tells: "isolation.lowered",
            text: isolationLoweredDmText(locale, agent.name),
            locale,
            session_id: input.sessionId,
          },
        }),
        channelId: admin.slackUserId,
        threadTs: "",
        slackUserId: null,
        sessionId: null,
        sessionLinkId: null,
        dedupeKey: isolationLoweredDmKey(
          input.agentId,
          admin.userId,
          lastHighest?.id ?? "none",
        ),
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey })
      .returning({ id: slackOutbox.id });
    written += rows.length;
  }
  if (written > 0) await wakeSlack(tx, "outbox");
  return written;
}
