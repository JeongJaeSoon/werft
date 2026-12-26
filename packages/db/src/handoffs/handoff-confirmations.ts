import {
  authorizationSubjectSchema,
  isRecord,
  type SessionId,
  WRITES_TO_AGENT,
} from "@werft-ai/contracts";
import type { HandoffConfirmationStore, WrittenTo } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentHandoffs,
  approvalSpends,
  pendingRequests,
  sessions,
} from "../schema.ts";
import {
  ownAccountOf,
  ownAccountsUsedIn,
  spendCallApproval,
} from "../sessions/index.ts";

/** The person an allow was given by; null for one that names none. */
function giverOf(subject: unknown): string | null {
  const read = authorizationSubjectSchema.safeParse(subject);
  if (!read.success) return null;
  const { actor_user_id, principal } = read.data;
  return actor_user_id ?? (principal?.kind === "user" ? principal.id : null);
}

/** The agent the session writes to; null for a handoff that is not its own. */
async function receiverOf(
  db: Database,
  sessionId: string,
  to: WrittenTo,
): Promise<string | null> {
  if ("agentId" in to) return to.agentId;
  const [handoff] = await db
    .select({ agentId: agentHandoffs.receiverAgentId })
    .from(agentHandoffs)
    .where(
      and(
        eq(agentHandoffs.id, to.handoffId),
        eq(agentHandoffs.giverSessionId, sessionId as SessionId),
      ),
    );
  return handoff?.agentId ?? null;
}

/** Who allowed the session to write to the agent: each allow was used for it. */
async function allowedBy(
  db: Database,
  sessionId: string,
  agentId: string,
): Promise<Set<string | null>> {
  const input = sql`${pendingRequests.payload} -> 'input'`;
  const rows = await db
    .select({ subject: pendingRequests.allowSubject })
    .from(approvalSpends)
    .innerJoin(
      pendingRequests,
      eq(pendingRequests.requestId, approvalSpends.requestId),
    )
    .where(
      and(
        eq(approvalSpends.sessionId, sessionId),
        eq(pendingRequests.sessionId, sessionId),
        inArray(pendingRequests.tool, [...WRITES_TO_AGENT]),
        sql`(${input} ->> 'agent_id' = ${agentId} OR ${input} ->> 'handoff_id' IN (
          SELECT h.id::text FROM ${agentHandoffs} h
          WHERE h.giver_session_id = ${sessionId}::uuid
            AND h.receiver_agent_id = ${agentId}::uuid))`,
      ),
    );
  return new Set(rows.map(({ subject }) => giverOf(subject)));
}

export function createHandoffConfirmationStore(
  db: Database,
  /** The session's use of its person's accounts could not be read. */
  onUnread: (sessionId: string, error: unknown) => void,
): HandoffConfirmationStore {
  /** Whose own accounts the session used, or may have. */
  async function usersOf(sessionId: string): Promise<string[]> {
    try {
      return await ownAccountsUsedIn(db, sessionId);
    } catch (error) {
      onUnread(sessionId, error);
      const [session] = await db
        .select({ startedBy: sessions.createdByUserId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return [session?.startedBy ?? ""];
    }
  }

  return {
    async mayAsk(sessionId) {
      const own = await ownAccountOf(db, sessionId);
      if (own === null) return false;
      // One disconnected since was used all the same.
      return own.connected || (await usersOf(sessionId)).length > 0;
    },

    async awaiting(sessionId, to) {
      const users = await usersOf(sessionId);
      if (users.length === 0) return [];
      const agentId = await receiverOf(db, sessionId, to);
      if (agentId === null) return [];
      const allowed = await allowedBy(db, sessionId, agentId);
      return users.filter((user) => !allowed.has(user));
    },

    async spend(call, asked) {
      const approval = await spendCallApproval(db, {
        ...call,
        ...asked,
        askedInAuto: true,
      });
      // One kept for the session's later calls was not given this one.
      if (approval.kind !== "spent") return null;
      const userId = giverOf(approval.allow.subject);
      const [request] = await db
        .select({ payload: pendingRequests.payload })
        .from(pendingRequests)
        .where(eq(pendingRequests.requestId, approval.allow.requestId));
      const shown = (request?.payload as { input?: unknown } | undefined)
        ?.input;
      return userId === null || !isRecord(shown) ? null : { userId, shown };
    },
  };
}
