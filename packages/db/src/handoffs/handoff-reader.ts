import type {
  HandoffId,
  HandoffMessageView,
  HandoffView,
  SessionId,
} from "@werft-ai/contracts";
import {
  type HandoffReader,
  publicStatus,
  type SessionViewer,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, not, or, sql } from "drizzle-orm";
import {
  agentsNamedInSessions,
  sessionCostSeenBy,
  sessionVisibleTo,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, handoffMessages, sessions } from "../schema.ts";
import {
  actionableOfSession,
  type SessionSourceParticipation,
  sessionCleanedUp,
} from "../sessions/index.ts";
import { endReasonOf, type HandoffRow } from "./handoff-rows.ts";

type ReceiverSession = NonNullable<HandoffView["receiver"]["session"]>;

/** Whether the viewer sees the session that does the work, and so its words. */
export const receiverSeenBy = (db: Database, viewer: SessionViewer) =>
  and(sessionVisibleTo(db, viewer), not(sessionCleanedUp(sessions.id)));

/** Those of the sessions the viewer sees, each as the work's own. */
async function receiversSeen(
  db: Database,
  viewer: SessionViewer,
  ids: SessionId[],
): Promise<Map<string, ReceiverSession>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: sessions.id,
      status: sessions.status,
      awaitingInput: sql<boolean>`exists (${actionableOfSession(db)})`,
      costUsd: sessions.costUsd,
      costSeen: sql<boolean>`${sessionCostSeenBy(db, viewer)}`,
    })
    .from(sessions)
    .where(and(inArray(sessions.id, ids), receiverSeenBy(db, viewer)));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id as SessionId,
        status: publicStatus(row.status, row.awaitingInput),
        cost_usd: row.costSeen ? row.costUsd.toFixed(6) : null,
      },
    ]),
  );
}

async function messagesOfEach(
  db: Database,
  ids: HandoffId[],
): Promise<Map<HandoffId, HandoffMessageView[]>> {
  const byHandoff = new Map<HandoffId, HandoffMessageView[]>(
    ids.map((id) => [id, []]),
  );
  if (ids.length === 0) return byHandoff;
  const rows = await db
    .select({
      handoffId: handoffMessages.handoffId,
      id: handoffMessages.id,
      kind: handoffMessages.kind,
      body: handoffMessages.body,
      createdAt: handoffMessages.createdAt,
    })
    .from(handoffMessages)
    .where(inArray(handoffMessages.handoffId, ids))
    .orderBy(asc(handoffMessages.handoffId), asc(handoffMessages.sequence));
  for (const { handoffId, id, kind, body, createdAt } of rows) {
    byHandoff.get(handoffId)?.push({
      id,
      kind,
      text: body,
      created_at: createdAt.toISOString(),
    });
  }
  return byHandoff;
}

function viewOf(
  row: {
    handoff: HandoffRow;
    giverName: string | null;
    giverTitle: string | null;
    receiverName: string | null;
  },
  told: ReadonlySet<string>,
  session: ReceiverSession | undefined,
  messages: HandoffMessageView[],
): HandoffView {
  const agent = (id: string, name: string | null) =>
    told.has(id)
      ? { agent_id: id, name }
      : { agent_id: null, name: null, agent_hidden: true as const };
  const { handoff } = row;
  // Work that never got a session is still the giver's alone.
  const readable = session !== undefined || handoff.receiverSessionId === null;
  return {
    id: handoff.id,
    state: handoff.state,
    end_reason: endReasonOf(handoff),
    readable,
    title: readable ? handoff.title : null,
    giver: {
      ...agent(handoff.giverAgentId, row.giverName),
      session_id: handoff.giverSessionId,
      session_title: row.giverTitle,
      turn_id:
        handoff.giverTurnSequence === null
          ? null
          : String(handoff.giverTurnSequence),
    },
    receiver: {
      ...agent(handoff.receiverAgentId, row.receiverName),
      session: session ?? null,
    },
    created_at: handoff.createdAt.toISOString(),
    ended_at: handoff.endedAt?.toISOString() ?? null,
    message_count: messages.length,
    messages: readable ? messages : null,
  };
}

const nameOf = (id: "giver_agent_id" | "receiver_agent_id") =>
  sql<
    string | null
  >`(SELECT a.name FROM agents a WHERE a.id = agent_handoffs.${sql.identifier(id)})`;

/** `servedTitle` is a session's title as its readers are served it. */
export const createPostgresHandoffReader = (
  db: Database,
  servedTitle: SessionSourceParticipation["servedTitle"],
): HandoffReader => ({
  ofSession(sessionId, viewer) {
    return db.transaction(
      async (tx) => {
        const rows = await tx
          .select({
            handoff: agentHandoffs,
            giverName: nameOf("giver_agent_id"),
            giverTitle: sql<
              string | null
            >`${servedTitle("sessions", { db: tx, viewer })}`,
            receiverName: nameOf("receiver_agent_id"),
          })
          .from(agentHandoffs)
          .leftJoin(sessions, eq(sessions.id, agentHandoffs.giverSessionId))
          .where(
            or(
              eq(agentHandoffs.giverSessionId, sessionId),
              eq(agentHandoffs.receiverSessionId, sessionId),
            ),
          )
          .orderBy(asc(agentHandoffs.createdAt), asc(agentHandoffs.id));
        const receivers = await receiversSeen(
          tx,
          viewer,
          rows.flatMap(({ handoff }) => handoff.receiverSessionId ?? []),
        );
        const messages = await messagesOfEach(
          tx,
          rows.map(({ handoff }) => handoff.id),
        );
        const told = await agentsNamedInSessions(
          tx,
          viewer,
          rows.flatMap(({ handoff }) => [
            handoff.giverAgentId,
            handoff.receiverAgentId,
          ]),
        );
        const views = rows.map((row) =>
          viewOf(
            row,
            told,
            receivers.get(row.handoff.receiverSessionId ?? ""),
            messages.get(row.handoff.id) ?? [],
          ),
        );
        const received = views.find(
          (_, at) => rows[at]?.handoff.receiverSessionId === sessionId,
        );
        return {
          received: received ?? null,
          given: views.filter((view) => view !== received),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  },
});
