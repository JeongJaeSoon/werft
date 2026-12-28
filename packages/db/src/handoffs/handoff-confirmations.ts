import {
  authorizationSubjectSchema,
  type SessionId,
  WRITES_TO_AGENT,
  writingToAgent,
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
import { ownAccountOf, spendCallApproval } from "../sessions/index.ts";
import { ownAccountsHeldIn, ownAccountsReadIn } from "./own-account-reads.ts";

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
  const rows = await db
    .select({
      tool: pendingRequests.tool,
      input: sql<unknown>`${pendingRequests.payload} -> 'input'`,
      subject: pendingRequests.allowSubject,
    })
    .from(approvalSpends)
    .innerJoin(
      pendingRequests,
      eq(pendingRequests.requestId, approvalSpends.requestId),
    )
    .where(
      and(
        eq(approvalSpends.sessionId, sessionId),
        eq(pendingRequests.sessionId, sessionId),
        // Only narrows the read: `writingToAgent` below is what tells.
        inArray(pendingRequests.tool, [...WRITES_TO_AGENT]),
      ),
    );
  if (rows.length === 0) return new Set();
  const handoffs = await db
    .select({ id: agentHandoffs.id })
    .from(agentHandoffs)
    .where(
      and(
        eq(agentHandoffs.giverSessionId, sessionId as SessionId),
        eq(agentHandoffs.receiverAgentId, agentId),
      ),
    );
  const taken = new Set<string>(handoffs.map(({ id }) => id));
  // The agent an allow is for is the one its card named.
  const named = ({ tool, input }: (typeof rows)[number]) => {
    const shown = writingToAgent(tool ?? "", input);
    if (shown === null) return false;
    return "agent_id" in shown
      ? shown.agent_id.toLowerCase() === agentId
      : taken.has(shown.handoff_id.toLowerCase());
  };
  return new Set(rows.filter(named).map(({ subject }) => giverOf(subject)));
}

export function createHandoffConfirmationStore(
  db: Database,
  /** What the session or DM topic holds of a person's accounts was not read. */
  onUnread: (
    held: { sessionId: string } | { topicId: string },
    error: unknown,
  ) => void,
): HandoffConfirmationStore {
  /** Whose own accounts the session used or was told from, or may have. */
  async function usersOf(sessionId: string): Promise<string[]> {
    try {
      return await ownAccountsHeldIn(db, sessionId);
    } catch (error) {
      onUnread({ sessionId }, error);
      const [session] = await db
        .select({ startedBy: sessions.createdByUserId })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return [session?.startedBy ?? ""];
    }
  }

  return {
    async readOwnAccounts(topicId) {
      try {
        return (await ownAccountsReadIn(db, [topicId])).length > 0;
      } catch (error) {
        onUnread({ topicId }, error);
        return true;
      }
    },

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
        // A text a card would mask or alter was refused before this.
        shownHash: asked.inputHash,
        askedInAuto: true,
      });
      // One kept for the session's later calls was not given this one.
      if (approval.kind !== "spent") return null;
      const userId = giverOf(approval.allow.subject);
      const [request] = await db
        .select({ payload: pendingRequests.payload })
        .from(pendingRequests)
        .where(eq(pendingRequests.requestId, approval.allow.requestId));
      const shown = writingToAgent(
        asked.tool,
        (request?.payload as { input?: unknown } | undefined)?.input,
      );
      return userId === null || shown === null ? null : { userId, shown };
    },
  };
}
