import type { SlackUserKind } from "@werft-ai/contracts";
import type { ConversationWaitStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  callerReachesRepository,
  guestTurnClosed,
  heldRequesterKind,
  talkOpenTo,
  turnSubmitter,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { usageOf } from "../usage/index.ts";
import { wokenTurns } from "./turn-asks.ts";

/** Whether a person may use the agent now. A read that fails throws. */
export async function personUsesAgent(
  db: Database,
  asked: { workspaceId: string; agentId: string; userId: string },
): Promise<boolean> {
  const { workspaceId, agentId, userId } = asked;
  const who = await turnSubmitter(db, workspaceId, userId, null, null);
  return (
    who !== null &&
    (await usageOf(db, { workspaceId, agentId, who, lock: false })).allowed
  );
}

/**
 * `ConversationWaitStore.askerReaches`, asked again as what a person asked
 * for in a thread wakes. A read that fails throws: it says nothing of them.
 */
export async function askerReaches(
  db: Database,
  asked: Parameters<ConversationWaitStore["askerReaches"]>[0],
): Promise<boolean> {
  if (!(await personUsesAgent(db, asked))) return false;
  const { repositoryId } = asked;
  return (
    repositoryId === null ||
    callerReachesRepository(db, { ...asked, repositoryId })
  );
}

/** Whom a follow-up is for: the turn that set it and who asked first. */
type FollowUpAsker = {
  armed_turn_id: string;
  asked_by_kind: string;
  asked_by_id: string;
  rearmed_from: string | null;
};

/**
 * Whether the turn is kept now from the person who asked for it: by the guest
 * setting, as Slack said of them when they asked, else as their linked
 * accounts say, or as a team's talk is no longer open to them. A turn a
 * follow-up woke is asked for by whom the follow-up is for, and one a wait or
 * handed work woke by the Werft user it was for. False for any other turn no
 * person asked for.
 */
export async function turnClosedToAsker(
  db: Database,
  turnId: string,
): Promise<boolean> {
  const [turn] = rowsOf<{
    workspace_id: string;
    requester_kind: string;
    requester_id: string;
    slack_kind: SlackUserKind | null;
    woken_by: FollowUpAsker | null;
    team_talk_id: string | null;
  }>(
    await db.execute(sql`
      SELECT t.workspace_id::text AS workspace_id,
        (SELECT c.id::text FROM conversations c
          WHERE c.id = t.conversation_id AND c.kind = 'team') AS team_talk_id,
        coalesce(w.asked_by_kind, t.requester_kind) AS requester_kind,
        coalesce(w.asked_by_id, t.requester_id) AS requester_id,
        t.slack_subject #>> '{subject,surface,slack_user_kind}' AS slack_kind,
        (SELECT to_jsonb(f) FROM conversation_follow_ups f
          WHERE f.woken_turn_id = t.id) AS woken_by
      FROM conversation_turns t
      LEFT JOIN ${wokenTurns} w ON w.turn_id = t.id
      WHERE t.id = ${turnId}::uuid`),
  );
  if (turn === undefined) return false;
  const { workspace_id: workspaceId, woken_by: followUp } = turn;
  // An agent's own turn there, that no person asked for, is held to no one.
  if (
    turn.team_talk_id !== null &&
    turn.requester_kind === "user" &&
    !(await talkOpenTo(db, turn.team_talk_id, turn.requester_id))
  ) {
    return true;
  }
  if (followUp !== null) {
    return followUpClosedToAsker(db, workspaceId, followUp);
  }
  return guestTurnClosed(
    db,
    workspaceId,
    turn.slack_kind ??
      (await heldRequesterKind(db, workspaceId, {
        kind: turn.requester_kind,
        id: turn.requester_id,
      })),
  );
}

/**
 * Who wrote the message of a team's talk the turn answers, by the name they go
 * by now: null for one no person wrote, or with no name. Null for the whole
 * when the turn is of no team's talk.
 */
export async function teamTalkTurn(
  db: Database,
  turnId: string,
): Promise<{ writer: string | null } | null> {
  const [turn] = rowsOf<{ writer: string | null }>(
    await db.execute(sql`
      SELECT u.display_name AS writer
      FROM conversation_turns t
      JOIN conversations c ON c.id = t.conversation_id AND c.kind = 'team'
      LEFT JOIN users u ON t.requester_kind = 'user'
        AND u.id::text = t.requester_id
      WHERE t.id = ${turnId}::uuid`),
  );
  return turn ?? null;
}

/** The Slack user whose message the turn answers; null for any other turn. */
export async function slackAskerOf(
  db: Database,
  turnId: string,
): Promise<string | null> {
  const [turn] = rowsOf<{ slack_user_id: string | null }>(
    await db.execute(sql`
      SELECT t.slack_subject ->> 'slackUserId' AS slack_user_id
      FROM conversation_turns t WHERE t.id = ${turnId}::uuid`),
  );
  return turn?.slack_user_id ?? null;
}

/**
 * The same of a follow-up, by either of whom it is for. One a person set
 * again after a restart is theirs alone.
 */
export const followUpClosedToAsker = async (
  db: Database,
  workspaceId: string,
  followUp: FollowUpAsker,
): Promise<boolean> =>
  (followUp.rearmed_from === null &&
    (await turnClosedToAsker(db, followUp.armed_turn_id))) ||
  guestTurnClosed(
    db,
    workspaceId,
    await heldRequesterKind(db, workspaceId, {
      kind: followUp.asked_by_kind,
      id: followUp.asked_by_id,
    }),
  );
