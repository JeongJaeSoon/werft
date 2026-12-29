import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  isolationLoweredDmKey,
  isolationLoweredDmText,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agents, launchPlans, slackOutbox } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { agentAdminsInSlack } from "./agent-admin-dms.ts";

/**
 * The direct message that sessions of the agent ran at the standard level
 * because the installation has no highest one, to each manager of the agent
 * (`agentAdminsInSlack`), once per person for as long as the agent has not
 * launched at the highest level in between (`isolationLoweredDmKey`). In the
 * caller's transaction; returns the rows it wrote.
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
  const admins = await agentAdminsInSlack(tx, {
    id: input.agentId,
    workspaceId: agent.workspaceId,
  });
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
