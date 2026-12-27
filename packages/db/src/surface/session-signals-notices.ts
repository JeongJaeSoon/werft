import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  type SessionSignalCounts,
  sessionSignalsDmKey,
  sessionSignalsDmText,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { surelyOpensSession } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { agents, sessions, slackOutbox } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { agentAdminsInSlack } from "./agent-admin-dms.ts";

/**
 * The direct message to every admin of the session's agent that much was
 * refused or masked in one of its sessions. The session, and so the link to
 * it, is named only to an admin sure to be able to open it. In the caller's
 * transaction; returns the rows it wrote.
 */
export async function enqueueSignalDms(
  tx: Database,
  window: SessionSignalCounts & { sessionId: string; openedAt: Date },
): Promise<number> {
  const { sessionId, openedAt } = window;
  const [agent] = await tx
    .select({
      id: agents.id,
      workspaceId: agents.workspaceId,
      name: agents.name,
    })
    .from(sessions)
    .innerJoin(agents, eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!agent) return 0;
  let written = 0;
  for (const admin of await agentAdminsInSlack(tx, agent)) {
    const locale = (admin.locale as UserLocale | null) ?? DEFAULT_USER_LOCALE;
    const opens = await surelyOpensSession(tx, {
      sessionId,
      workspaceId: agent.workspaceId,
      agentId: agent.id,
      userId: admin.userId,
    });
    const rows = await tx
      .insert(slackOutbox)
      .values({
        id: randomUUID(),
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        slackAppId: admin.slackAppId,
        installationId: admin.installationId,
        kind: "agent_admin_dm",
        channelId: admin.slackUserId,
        threadTs: "",
        slackUserId: null,
        sessionId: null,
        sessionLinkId: null,
        body: {
          text: sessionSignalsDmText(locale, agent.name, openedAt, window),
          locale,
          ...(opens ? { session_id: sessionId } : {}),
        },
        dedupeKey: sessionSignalsDmKey(sessionId, admin.userId, openedAt),
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey })
      .returning({ id: slackOutbox.id });
    written += rows.length;
  }
  if (written > 0) await wakeSlack(tx, "outbox");
  return written;
}
