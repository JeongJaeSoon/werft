import { type RequesterAuth, requesterAuthSchema } from "@werft-ai/contracts";
import { eq } from "drizzle-orm";
import { endedByUpdateLine } from "../action/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentReleases, turns } from "../schema.ts";
import { agentsNamedIn } from "./agent-names.ts";
import { agentsMdAtHandOut } from "./agents-md-turns.ts";
import { type AskerKindParticipation, askerNow } from "./asker-now.ts";
import { contextCoverage } from "./context-gap.ts";
import { cancelQueuedInput } from "./control-unit-of-work.ts";
import {
  deliveredTurnInput,
  type InputSources,
  workLeftUnsaved,
} from "./cut-off-input.ts";
import {
  type CutTurnRequesterParticipation,
  requesterStands,
} from "./cut-turn-retry.ts";
import { type AttemptRow, leaseHeld, type SessionRow } from "./fence.ts";
import { memoryAccessNow } from "./memory-turns.ts";
import { agentIsDeleted } from "./runnable-gates.ts";
import { settleStatus } from "./session-events.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

export type HandoffSources = InputSources &
  Pick<SessionPlaceParticipation, "place" | "companyOnly"> &
  CutTurnRequesterParticipation &
  AskerKindParticipation & {
    /**
     * What others' own sessions posted in the session's threads since the last
     * turn its engine holds: one the save has (`through`), or one this attempt
     * ran. Else the posts of its own, of any earlier turn, that an emergency
     * stop kept from its thread.
     */
    threadPosts: (
      tx: Database,
      turn: { sessionId: string; sequence: number },
      held: { attemptId: string; through: number },
    ) => Promise<string | null>;
  };

/**
 * A turn that a wait or another agent's words began, with the person it
 * carries on as they are now, not as they were when they asked: `turn` keeps
 * it, for all that reads their kind while it runs, and `judged` is what they
 * are judged on.
 */
async function wokenTurnNow(
  tx: Database,
  sources: AskerKindParticipation,
  workspaceId: string | null,
  turn: typeof turns.$inferSelect,
) {
  const auth = requesterAuthSchema.safeParse(turn.requesterAuth).data;
  if (auth?.method === "slack_link" && auth.via !== undefined) {
    const { root, known } = await askerNow(
      tx,
      workspaceId,
      {
        requester_kind: turn.requesterKind,
        requester_id: turn.requesterId,
        requester_auth: auth,
        via: [],
      },
      sources,
    );
    // Unknown, they are judged as in a message of their own.
    if (!known || root.requester_auth === auth) return { turn, judged: turn };
    const requesterAuth = root.requester_auth;
    await tx.update(turns).set({ requesterAuth }).where(eq(turns.id, turn.id));
    const now = { ...turn, requesterAuth };
    return { turn: now, judged: now };
  }
  if (auth?.method !== "wait" && auth?.method !== "follow_up") {
    return { turn, judged: turn };
  }
  const now = await askerNow(tx, workspaceId, auth.root, sources);
  if (now.root === auth.root) return { turn, judged: turn };
  const requesterAuth: RequesterAuth = { ...auth, root: now.root };
  await tx.update(turns).set({ requesterAuth }).where(eq(turns.id, turn.id));
  return {
    turn: { ...turn, requesterAuth },
    judged: { ...turn, requesterAuth: { ...auth, root: now.judged } },
  };
}

/**
 * What goes ahead of every input while another organization shares, or is
 * invited to, a Slack channel the session answers in. Said each turn: a
 * restored engine may not hold the one it was said in before.
 */
const SHARED_CHANNEL_LINE =
  "The Slack channel your answers go to is shared with another organization, or an invitation to one is pending. Do not put into your answers what you read elsewhere before it was shared.";

async function answersOutside(
  tx: Database,
  sources: HandoffSources,
  session: SessionRow,
): Promise<boolean> {
  if (session.agentReleaseId === null) return false;
  const [release] = await tx
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId));
  if (release === undefined) return false;
  const place = await sources.place(tx, {
    sessionId: session.id,
    agentId: release.agentId,
    parentConversationId: session.parentConversationId,
  });
  return place === "external";
}

/** Recheck the first delivery under the session lock. A redelivery repeats
 * the same attempt's decision, including its original memory access.
 */
export async function prepareTurnHandoff(
  tx: Database,
  sources: HandoffSources,
  {
    session,
    attempt,
    turn: queued,
    redelivery,
    now,
  }: {
    session: SessionRow;
    attempt: AttemptRow;
    turn: typeof turns.$inferSelect;
    redelivery: boolean;
    now: Date;
  },
) {
  const { turn, judged } = redelivery
    ? { turn: queued, judged: queued }
    : await wokenTurnNow(tx, sources, session.workspaceId, queued);
  const { checkpointedTurn } = await contextCoverage(tx, session);
  const delivered = await deliveredTurnInput(
    tx,
    {
      turn,
      attemptId: attempt.id,
      workspaceId: session.workspaceId,
      redelivery,
      unsaved: await workLeftUnsaved(tx, session),
    },
    sources,
  );
  const named = await agentsNamedIn(tx, session.id, [delivered.message]);
  delivered.message = named(delivered.message);
  for (const line of [
    await sources.threadPosts(tx, turn, {
      attemptId: attempt.id,
      through: Math.max(
        checkpointedTurn ?? 0,
        session.contextResetTurnSequence ?? 0,
      ),
    }),
    await endedByUpdateLine(tx, turn),
  ]) {
    if (line !== null) delivered.message = `${line}\n\n${delivered.message}`;
  }
  if (await answersOutside(tx, sources, session)) {
    delivered.message = `${SHARED_CHANNEL_LINE}\n\n${delivered.message}`;
  }
  const memoryAccess = redelivery
    ? null
    : await memoryAccessNow(
        tx,
        {
          session,
          turn,
          prepended:
            delivered.record?.prependSkipReason === null
              ? delivered.record.prependedTurn
              : null,
        },
        sources,
      );
  const preface = await agentsMdAtHandOut(tx, session, turn, attempt.id);
  const revoked =
    !redelivery &&
    session.workspaceId !== null &&
    (turn.requesterKind !== null || turn.actorId !== null) &&
    !(await requesterStands(tx, session, judged, sources));
  // A source deletion can hold the input read past the end of the lease.
  if (!leaseHeld(attempt, await dbNow(tx))) return "lease_expired";
  if (!revoked) return { delivered, memoryAccess, preface };
  // One queued before deletions ended what waits lost no permission.
  await cancelQueuedInput(
    tx,
    session.id,
    (await agentIsDeleted(tx, session.agentReleaseId))
      ? { by: "agent deletion", now }
      : { by: "permission revocation", turnId: turn.id, now },
  );
  await settleStatus(tx, { sessionId: session.id, now });
  await notifyAfterCommit(tx, "session_events", session.id);
  return "revoked";
}
