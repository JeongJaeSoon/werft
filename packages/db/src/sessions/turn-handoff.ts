import { type RequesterAuth, requesterAuthSchema } from "@werft-ai/contracts";
import { eq } from "drizzle-orm";
import { failedActionsLine } from "../action/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentReleases, turns } from "../schema.ts";
import { agentsMdAtHandOut } from "./agents-md-turns.ts";
import { type AskerKindParticipation, askerNow } from "./asker-now.ts";
import { cancelQueuedInput } from "./control-unit-of-work.ts";
import { deliveredTurnInput, type InputSources } from "./cut-off-input.ts";
import {
  type CutTurnRequesterParticipation,
  requesterStands,
} from "./cut-turn-retry.ts";
import { type AttemptRow, leaseHeld, type SessionRow } from "./fence.ts";
import type { MemoryReaders } from "./memory-audience.ts";
import {
  handedOther,
  heldByWorker,
  memoryNow,
  NO_MEMORY,
} from "./memory-turns.ts";
import { agentIsDeleted } from "./runnable-gates.ts";
import { settleStatus } from "./session-events.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

export type HandoffSources = InputSources &
  Pick<SessionPlaceParticipation, "place"> &
  MemoryReaders &
  CutTurnRequesterParticipation &
  AskerKindParticipation;

/**
 * A woken turn with the person it carries on as they are now, not as they
 * were when it was queued: `turn` keeps it, for all that reads their kind
 * while it runs, and `judged` is what they are judged on.
 */
async function wokenTurnNow(
  tx: Database,
  sources: AskerKindParticipation,
  workspaceId: string | null,
  turn: typeof turns.$inferSelect,
) {
  const auth = requesterAuthSchema.safeParse(turn.requesterAuth).data;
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

/**
 * What goes ahead of an input whose session was handed memory before that this
 * turn is not: the engine's transcript still lists its files. Said each turn,
 * as SHARED_CHANNEL_LINE is.
 */
export const WITHDRAWN_MEMORY_LINE =
  "Some of the memory you were given earlier in this session is not given to you now: the people who read your answers are not the ones it is for. Do not use it, and do not mention its files, their names or descriptions, or that it exists.";

/** Recheck the first delivery under the session lock. A redelivery repeats
 * the same attempt's decision, including the memory it was handed. A turn that
 * reads other memory than the attempt's worker holds is `other_memory`: that
 * worker goes, and the next one takes it.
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
  const delivered = await deliveredTurnInput(
    tx,
    {
      turn,
      attemptId: attempt.id,
      workspaceId: session.workspaceId,
      redelivery,
    },
    sources,
  );
  const failed = await failedActionsLine(tx, turn);
  if (failed !== null) {
    delivered.message = `${failed}\n\n${delivered.message}`;
  }
  if (await answersOutside(tx, sources, session)) {
    delivered.message = `${SHARED_CHANNEL_LINE}\n\n${delivered.message}`;
  }
  const memory = redelivery
    ? null
    : await memoryNow(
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
  const held =
    memory === null ? "same" : await heldByWorker(tx, attempt.id, memory);
  if (held === "other") return "other_memory";
  if (
    memory?.withdrawn ??
    (await handedOther(tx, session.id, turn.memoryFolderIds ?? []))
  ) {
    delivered.message = `${WITHDRAWN_MEMORY_LINE}\n\n${delivered.message}`;
  }
  const preface = await agentsMdAtHandOut(tx, session, turn, attempt.id);
  const revoked =
    !redelivery &&
    session.workspaceId !== null &&
    (turn.requesterKind !== null || turn.actorId !== null) &&
    !(await requesterStands(tx, session, judged, sources));
  // A source deletion can hold the input read past the end of the lease.
  if (!leaseHeld(attempt, await dbNow(tx))) return "lease_expired";
  if (!revoked) {
    // A worker that was handed none reads none, whatever the turn may.
    const handed = held === "none" ? NO_MEMORY : memory;
    return { delivered, memory: handed, preface };
  }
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
