import {
  type HandoffId,
  type SessionId,
  WRITES_TO_AGENT,
  writingToAgent,
} from "@werft-ai/contracts";
import type { HandoffConfirmationStore, WrittenTo } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentHandoffs,
  agentReleases,
  approvalSpends,
  pendingRequests,
  sessions,
} from "../schema.ts";
import {
  allowGiverOf,
  isAssistantSession,
  ownAccountOf,
  spendCallApproval,
} from "../sessions/index.ts";
import { isPiece } from "./handoff-rows.ts";
import { ownAccountsHeldIn, ownAccountsReadIn } from "./own-account-reads.ts";

/** What a session writes to: an agent, or a piece of its own work. */
type Written = { agentId: string } | { piece: HandoffId | "new" };

/** Null for a handoff that is not the session's own. */
async function writtenTo(
  db: Database,
  sessionId: string,
  to: WrittenTo,
): Promise<Written | null> {
  if ("agentId" in to) {
    const [own] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .where(
        and(eq(sessions.id, sessionId), eq(agentReleases.agentId, to.agentId)),
      );
    return own === undefined ? to : { piece: "new" };
  }
  const [handoff] = await db
    .select()
    .from(agentHandoffs)
    .where(
      and(
        eq(agentHandoffs.id, to.handoffId),
        eq(agentHandoffs.giverSessionId, sessionId as SessionId),
      ),
    );
  if (handoff === undefined) return null;
  return isPiece(handoff)
    ? { piece: handoff.id }
    : { agentId: handoff.receiverAgentId };
}

/**
 * Who allowed the session to write there: each allow was used for it. Another
 * agent is allowed once. Each piece of its own work is a session of its own,
 * so an allow for one is none for the next.
 */
async function allowedBy(
  db: Database,
  sessionId: string,
  to: Written,
): Promise<Set<string | null>> {
  if ("piece" in to && to.piece === "new") return new Set();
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
  const handoffs =
    "piece" in to
      ? [{ id: to.piece }]
      : await db
          .select({ id: agentHandoffs.id })
          .from(agentHandoffs)
          .where(
            and(
              eq(agentHandoffs.giverSessionId, sessionId as SessionId),
              eq(agentHandoffs.receiverAgentId, to.agentId),
            ),
          );
  const taken = new Set<string>(handoffs.map(({ id }) => id));
  // What an allow is for is what its card named.
  const named = ({ tool, input }: (typeof rows)[number]) => {
    const shown = writingToAgent(tool ?? "", input);
    if (shown === null) return false;
    if ("agent_id" in shown) {
      return "agentId" in to && shown.agent_id.toLowerCase() === to.agentId;
    }
    return "handoff_id" in shown && taken.has(shown.handoff_id.toLowerCase());
  };
  return new Set(
    rows.filter(named).map(({ subject }) => allowGiverOf(subject)),
  );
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
      if (await isAssistantSession(db, sessionId)) return false;
      const own = await ownAccountOf(db, sessionId);
      if (own === null) return false;
      // One disconnected since was used all the same.
      return own.connected || (await usersOf(sessionId)).length > 0;
    },

    async awaiting(sessionId, to) {
      // What it hands on is done where only its person looks, on their accounts.
      if (await isAssistantSession(db, sessionId)) return [];
      const users = await usersOf(sessionId);
      if (users.length === 0) return [];
      const written = await writtenTo(db, sessionId, to);
      if (written === null) return [];
      const allowed = await allowedBy(db, sessionId, written);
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
      const userId = allowGiverOf(approval.allow.subject);
      const [request] = await db
        .select({ payload: pendingRequests.payload })
        .from(pendingRequests)
        .where(eq(pendingRequests.requestId, approval.allow.requestId));
      const shown = writingToAgent(
        asked.tool,
        (request?.payload as { input?: unknown } | undefined)?.input,
      );
      const { requestId } = approval.allow;
      return userId === null || shown === null
        ? null
        : { userId, requestId, shown };
    },
  };
}
