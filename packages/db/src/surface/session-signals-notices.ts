import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import {
  type SessionSignalCounts,
  type SurfaceOutboxEntry,
  sessionSignalsDmKey,
  sessionSignalsDmReader,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { agents, sessions, slackOutbox } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { agentAdminsInSlack, keepForManagers } from "./agent-admin-dms.ts";
import {
  connectionWaitOffers,
  saidToConnect,
} from "./connection-wait-offers.ts";
import { personNoticeBody, withNoticeNow } from "./person-notices.ts";
import { surelyOpensSession } from "./surely-opens-session.ts";

/**
 * A row as it goes out now: a message of `enqueueSignalDms` stops naming its
 * session once its reader is not sure to open it any more.
 */
export async function withoutClosedSession<
  T extends Pick<
    SurfaceOutboxEntry,
    "agentId" | "body" | "dedupeKey" | "workspaceId"
  >,
>(db: Database, row: T): Promise<T> {
  const userId = sessionSignalsDmReader(row.dedupeKey);
  const { session_id: sessionId, ...body } = row.body;
  if (userId === null || sessionId === undefined) return row;
  const { agentId, workspaceId } = row;
  const opens = await surelyOpensSession(db, {
    sessionId,
    workspaceId,
    agentId,
    userId,
  }).catch(() => false);
  return opens ? row : { ...row, body };
}

/**
 * Claimed rows as they go out now, in the order they were written. A notice to
 * one person has what its people, agent and session are called now. One about
 * work that waits for an account offers to connect it to whom may do so now,
 * and says no more than what stopped it once the work would not go on.
 */
export async function asTheyGoOut<
  T extends Parameters<typeof withoutClosedSession>[1] &
    Pick<SurfaceOutboxEntry, "installationId" | "sessionId"> & { seq: number },
>(db: Database, rows: readonly T[]): Promise<T[]> {
  const going: T[] = [];
  const waitOf = ({ dedupeKey }: T) =>
    /^(?:dm:)?mcp_refused:.*:wait:([0-9a-f-]{36})$/.exec(dedupeKey)?.[1];
  const offers = await connectionWaitOffers(
    db,
    rows.flatMap((row) => waitOf(row) ?? []),
  );
  for (const each of rows) {
    const row = await withNoticeNow(
      db,
      await withoutClosedSession(db, each),
      true,
    );
    const waitId = waitOf(row);
    const offer = offers.get(waitId ?? "");
    going.push(
      waitId === undefined
        ? row
        : {
            ...row,
            body: saidToConnect(
              row.body,
              offer ?? { server: "", again: false },
              offer?.account,
              row.body.locale ?? DEFAULT_USER_LOCALE,
            ),
          },
    );
  }
  return going.sort((a, b) => a.seq - b.seq);
}

/** Raw rows of sent messages to be edited, their notices as they are now. */
export const asTheyAreEdited = (
  db: Database,
  rows: readonly Record<string, unknown>[],
): Promise<Record<string, unknown>[]> =>
  Promise.all(
    rows.map(async (row) => {
      const body = row.body as SurfaceOutboxEntry["body"];
      const install = row.install as { installationId: string } | null;
      if (!body.person_notice || !install) return row;
      const now = {
        workspaceId: row.workspace_id as string,
        installationId: install.installationId,
        sessionId: null,
        body,
      };
      // Slack is asked of no private channel's members for an edit.
      return { ...row, body: (await withNoticeNow(db, now, false)).body };
    }),
  );

/**
 * The direct message to every manager of the session's agent that much was
 * refused or masked in one of its sessions. The session, and so the link to
 * it, is named only to an owner sure to be able to open it. In the caller's
 * transaction; returns the rows it wrote.
 */
export async function enqueueSignalDms(
  tx: Database,
  window: SessionSignalCounts & { sessionId: string; openedAt: Date },
): Promise<number> {
  const { sessionId, openedAt } = window;
  const [agent] = await tx
    .select({ id: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agents, eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!agent) return 0;
  const notice = {
    kind: "session_signals",
    facts: {
      agent: { agent: agent.id },
      session: { session: sessionId },
      connections: window.egress,
      tools: window.refused,
      masked: window.masked,
      since: openedAt.toISOString(),
    },
  } satisfies Notice;
  await keepForManagers(
    tx,
    agent,
    `session_signals:${sessionId}:${openedAt.getTime()}`,
    notice,
  );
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
        ...surfaceOutboxSaid({
          kind: "agent_admin_dm",
          body: {
            tells: "session.signals",
            ...(await personNoticeBody(
              tx,
              { workspaceId: agent.workspaceId, userId: admin.userId, locale },
              notice,
            )),
            locale,
            ...(opens ? { session_id: sessionId } : {}),
          },
        }),
        channelId: admin.slackUserId,
        threadTs: "",
        slackUserId: null,
        sessionId: null,
        sessionLinkId: null,
        dedupeKey: sessionSignalsDmKey(sessionId, admin.userId, openedAt),
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey })
      .returning({ id: slackOutbox.id });
    written += rows.length;
  }
  if (written > 0) await wakeSlack(tx, "outbox");
  return written;
}
