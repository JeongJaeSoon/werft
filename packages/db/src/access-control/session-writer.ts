import { type SessionScope, scopesForRole } from "@werft-ai/contracts";
import { type Principal, roleHolds } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { sessionFrozen } from "../sessions/index.ts";
import { sessionsOnlyViewedBy } from "./memory-folder-readers.ts";
import { lockWritePermission } from "./permission-store.ts";
import {
  holdsSession,
  keyReaches,
  type LockedSession,
  lockAgentUsage,
  lockRequester,
  lockSessionReach,
  type Requester,
} from "./requester-locks.ts";
import { behindPrivateChannel } from "./session-shares.ts";

const SCOPES = {
  "session.control": "sessions:control",
  "session.recover": "sessions:recover",
  "session.submit": "sessions:write",
} as const satisfies Record<string, SessionScope>;

/** The act on a session the policy allowed just before its write opened. */
export type SessionWrite = {
  principal: Principal;
  action: keyof typeof SCOPES;
  /** As the policy's `session_act`. */
  act?: "interrupt" | "stop" | "control";
  /** A manager's, with a reason: the session's share does not limit it. */
  justified?: boolean;
};

/**
 * Judges the act again inside its write. Call it before the session row is
 * locked, for the order requester-locks.ts gives, and `refusal` once it is.
 * A principal with no workspace (the system's own, or a caller from before
 * workspaces) has nothing here to lose.
 */
export async function lockSessionWriter(
  tx: Database,
  { principal, action, act, justified = false }: SessionWrite,
): Promise<{
  requester: Requester | null;
  refusal(
    session: LockedSession,
  ): Promise<"actor_inactive" | "not_found" | "view_only" | null>;
  /**
   * Of an `interrupt` that `refusal` let through: the user it lets stop the
   * running turn and nothing else, as they may not control the session. Null
   * for one who may.
   */
  turnOnly(): string | null;
}> {
  const scope = SCOPES[action];
  const requester = await lockRequester(tx, principal, scope);
  let turnOnly: string | null = null;
  return {
    requester,
    turnOnly: () => turnOnly,
    async refusal(session) {
      if (requester === null) return "actor_inactive";
      if (!principal.actor?.workspaceId) return null;
      const { role, userId } = requester;
      if (
        (role !== null && !scopesForRole(role).includes(scope)) ||
        (justified && !roleHolds(role, "session.workspace_list")) ||
        !(await keyReaches(tx, requester, session.agentReleaseId)) ||
        !(await lockWritePermission(tx, session.workspaceId, userId, action))
      ) {
        return "actor_inactive";
      }
      // Before the reach below takes any team (see lockAgentUsage).
      const usage =
        (action === "session.submit" || act === "interrupt") &&
        session.workspaceId !== null &&
        session.agentReleaseId !== null
          ? await lockAgentUsage(
              tx,
              requester,
              session.workspaceId,
              session.agentReleaseId,
            )
          : null;
      const reaches = async (as: SessionWrite["act"]) =>
        (await lockSessionReach(
          tx,
          requester,
          session,
          usage?.allowed === true,
          as === "stop" ? "control" : as,
        )) === "ok";
      // Control first: it takes the agent and its teams, which come before the
      // share both take.
      if (!(await reaches(act === "interrupt" ? "control" : act))) {
        if (act === "interrupt" && (await reaches(act))) {
          turnOnly = userId;
        } else if (!justified || (await behindDoor(tx, session.id, action))) {
          return "not_found";
        }
      }
      // Whoever started it stops it, though they may only view it by now.
      const stopsTheirs =
        (act === "interrupt" || act === "stop") &&
        holdsSession(session, requester);
      if (
        !justified &&
        !stopsTheirs &&
        (await sessionsOnlyViewedBy(tx, [session.id], requester)).size > 0
      ) {
        return "view_only";
      }
      // Whoever may no longer use the agent still stops what they started.
      return action !== "session.submit" || usage === null || usage.allowed
        ? null
        : "actor_inactive";
    },
  };
}

/**
 * `lockSessionReach` for one about to send to the session, or to begin another
 * with its transcript: whoever may only view it (`sessionsOnlyViewedBy`) does
 * neither. A routine is not asked: it writes in channels alone, whose sessions
 * read no team's or person's memory folder. One that writes in a DM or on the
 * console has to be.
 */
export async function lockSessionWriting(
  tx: Database,
  requester: Requester,
  session: LockedSession,
  usage: { allowed: boolean } | null | undefined,
): Promise<"ok" | "not_found" | "view_only"> {
  const uses = usage?.allowed === true;
  const reach = await lockSessionReach(tx, requester, session, uses);
  if (reach !== "ok" || requester.routineId !== null) return reach;
  const viewed = await sessionsOnlyViewedBy(tx, [session.id], requester);
  return viewed.size > 0 ? "view_only" : "ok";
}

// Shut to a reason, except that the owner's end passes it on a frozen
// session, as the policy does.
async function behindDoor(
  tx: Database,
  sessionId: string,
  action: SessionWrite["action"],
): Promise<boolean> {
  const [door] = await tx
    .select({
      behind: behindPrivateChannel,
      frozen: sql<boolean>`(${sessionFrozen()})`,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return (
    door?.behind === true && !(action === "session.control" && door.frozen)
  );
}
