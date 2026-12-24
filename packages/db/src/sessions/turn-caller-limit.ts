import {
  type AuthorizationSubject,
  ROOTED_REQUESTER_METHODS,
} from "@werft-ai/contracts";
import {
  type CallerLimitDimension,
  callerLimitedMessage,
} from "@werft-ai/platform";
import { and, asc, eq } from "drizzle-orm";
import {
  callerRefusalNow,
  recordCallerLimited,
  type SessionStarts,
  turnRowPlace,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { parseTurnSequence } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { sessions, turnContinuations, turns } from "../schema.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

// What the caller limits refuse the requester of turn `turnId` now, on the
// channel that turn came from; a turn carrying a parked one on has the
// parked turn's.
export async function turnCallerRefusal(
  tx: Database,
  sessionId: string,
  turnId: string,
  requesterUserId: string | null,
): Promise<CallerLimitDimension | null> {
  return (await turnCaller(tx, sessionId, turnId, requesterUserId)).dimension;
}

/**
 * What the caller limits refuse now of a turn the platform queues to carry
 * stored turn `fromTurnRowId` on (a parked turn going on, a push's
 * follow-up, an input run again): that turn's requester, on its channel, as
 * an input of theirs would be refused now. A refusal is kept on record the
 * way an input's is; `requestId` is what set the turn off.
 */
export async function carriedTurnRefusal(
  tx: Database,
  notices: SessionThreadNotices,
  sessionId: string,
  fromTurnRowId: number,
  requestId: string,
): Promise<CallerLimitDimension | null> {
  const [from] = await tx
    .select({
      sequence: turns.sequence,
      channel: turns.channel,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(and(eq(turns.id, fromTurnRowId), eq(turns.sessionId, sessionId)))
    .limit(1);
  if (from === undefined) return null;
  const place = await turnRowPlace(tx, async () => [], fromTurnRowId);
  const requesterUserId = place?.requesterUserId ?? null;
  const found = await turnCaller(
    tx,
    sessionId,
    String(from.sequence),
    requesterUserId,
  );
  const { dimension, session, channelId } = found;
  if (dimension === null || session === undefined) return dimension;
  const [release] = await tx
    .select({ agentId: agentIdOfRelease(sessions.agentReleaseId) })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (release?.agentId != null && session.agentReleaseId !== null) {
    const kind = from.channel ?? session.channel ?? "api";
    // The platform queues the turn, so no principal asked; the person it
    // carries on for is the one limited.
    const subject: AuthorizationSubject = {
      principal: null,
      ...(requesterUserId === null ? {} : { actor_user_id: requesterUserId }),
      agent: { agent_id: release.agentId, release_id: session.agentReleaseId },
      surface: {
        kind,
        ...(kind === "slack" && channelId !== null
          ? { channel_id: channelId }
          : {}),
      },
    };
    await recordCallerLimited(tx, {
      subject,
      ownerId: session.ownerId,
      requestId,
      agentId: release.agentId,
      releaseId: session.agentReleaseId,
      sessionId,
    });
  }
  await notices.enqueueCallerLimitedNotice(tx, {
    sessionId,
    requesterAuth: from.requesterAuth,
    dimension,
    onceKey: `${sessionId}:${fromTurnRowId}:${requestId}`,
  });
  return dimension;
}

/**
 * What a session would hold were a turn boundary to pin it to other settings:
 * its release, and the starts it took again for that release.
 */
export type HeldOn = { agentReleaseId: string } & Partial<
  Omit<SessionStarts, "callerLimitDigest">
>;

/**
 * Whether the caller limits would refuse a turn waiting in the session's line
 * if the session held `on`: each turn's requester, on its channel, as an
 * input of theirs to a session holding that would be refused now. The turns
 * were let in against what the session holds, and another release, or
 * servers and settings taken again, may reach what one of their requesters
 * may not. Nothing is refused or recorded here: the turns stay in line.
 */
export async function queuedTurnLimitedOn(
  tx: Database,
  sessionId: string,
  on: HeldOn,
): Promise<boolean> {
  const waiting = await tx
    .select({ id: turns.id, sequence: turns.sequence })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "queued")))
    .orderBy(asc(turns.sequence));
  for (const turn of waiting) {
    const place = await turnRowPlace(tx, async () => [], turn.id);
    const { dimension } = await turnCaller(
      tx,
      sessionId,
      String(turn.sequence),
      place?.requesterUserId ?? null,
      on,
    );
    if (dimension !== null) return true;
  }
  return false;
}

/** What a command's response says of a turn a caller limit held back. */
export function callerLimitedRefusal(dimension: CallerLimitDimension) {
  return { reason_code: "caller_limited" as const, dimension };
}

/** The error a receipt settles with when a caller limit refused its turn. */
export function callerLimitedReceiptError(dimension: CallerLimitDimension) {
  return { code: "FORBIDDEN", message: callerLimitedMessage(dimension) };
}

async function turnCaller(
  tx: Database,
  sessionId: string,
  turnId: string,
  requesterUserId: string | null,
  /** Judged as if the session held this, not what it holds. */
  on?: HeldOn,
) {
  const sequence = parseTurnSequence(turnId);
  if (sequence === null) {
    return { dimension: null, session: undefined, channelId: null };
  }
  const [session] = await tx
    .select({
      ownerId: sessions.ownerId,
      channel: sessions.channel,
      workspaceId: sessions.workspaceId,
      agentReleaseId: sessions.agentReleaseId,
      repositoryId: sessions.repositoryId,
      attachedRepositoryIds: sessions.attachedRepositoryIds,
      mcpStart: sessions.mcpStart,
      workspaceMcpStart: sessions.workspaceMcpStart,
      githubPolicySource: sessions.githubPolicySource,
      githubPolicyStart: sessions.githubPolicyStart,
      callerLimit: sessions.callerLimit,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (session === undefined) {
    return { dimension: null, session, channelId: null };
  }
  // Back along the parks a turn carries on to the input that came in; a
  // turn kept before every turn kept its channel has it in its Slack message.
  let channelId: string | null = null;
  const seen = new Set<number>();
  let [at] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
    .limit(1);
  while (at !== undefined && !seen.has(at.id)) {
    seen.add(at.id);
    const [turn] = await tx
      .select({
        own: turns.callerChannel,
        slack: turns.slackMessage,
        parked: turnContinuations.parkedTurnId,
        auth: turns.requesterAuth,
      })
      .from(turns)
      .leftJoin(turnContinuations, eq(turnContinuations.turnId, turns.id))
      .where(eq(turns.id, at.id))
      .limit(1);
    channelId = turn?.own ?? turn?.slack?.channel_id ?? null;
    if (channelId !== null) break;
    if (turn?.parked != null) {
      at = { id: turn.parked };
      continue;
    }
    // A push follow-up keeps the requester of the turn that pushed, and a
    // woken turn that of the turn that armed the wait, so each is limited on
    // that turn's channel too.
    const carried = rootedCarriedFrom(turn?.auth);
    [at] =
      carried === null
        ? []
        : await tx
            .select({ id: turns.id })
            .from(turns)
            .where(
              and(eq(turns.sessionId, sessionId), eq(turns.sequence, carried)),
            )
            .limit(1);
  }
  const dimension = await callerRefusalNow(
    tx,
    on === undefined ? session : { ...session, ...on },
    { userId: requesterUserId, channelId },
  );
  return { dimension, session, channelId };
}

function rootedCarriedFrom(auth: unknown): number | null {
  if (typeof auth !== "object" || auth === null) return null;
  const { method, carried_from: from } = auth as {
    method?: unknown;
    carried_from?: { turn?: unknown } | null;
  };
  return ROOTED_REQUESTER_METHODS.has(method) && typeof from?.turn === "string"
    ? parseTurnSequence(from.turn)
    : null;
}
