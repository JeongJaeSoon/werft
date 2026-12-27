import { randomUUID } from "node:crypto";
import type { ConversationInputId } from "@werft-ai/contracts";
import {
  CarriedInboundChanged,
  type InboundInputReceipt,
  InboundPostTaken,
  placeSource,
  storedSourceSet,
  type TurnInputTopic,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turnRequester } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  endCarriedEvent,
  openSlackRequestMark,
  requestReplyJudgment,
} from "../surface/index.ts";
import { turnGoneUntaken } from "./conversation-turn-queue.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { noteProposalReply } from "./task-proposals.ts";
import { lockSessionForSources, recordSourceInput } from "./turn-sources.ts";

/**
 * Takes the Slack message a turn came from as the next input of its topic,
 * the input's requester the turn's, and records how the agent took it. A
 * message taken already keeps its row. Runs in the transaction that inserts
 * the turn, so the two exist together or not at all; the inbox completion
 * runs it again only for a turn made before that.
 */
/**
 * Throws when Slack deleted a post a turn carries, taking its mark lock as
 * the head's own check does: the turn is undone, and the head, looked at
 * again, leaves the post out.
 */
export async function refuseDeletedCarried(
  tx: Database,
  place: { workspaceId: string; teamId: string },
  channelId: string,
  tss: readonly string[],
): Promise<void> {
  if (tss.length === 0) return;
  const deleted = await lockedDeletedSource(tx, {
    workspaceId: place.workspaceId,
    sessionId: null,
    sources: storedSourceSet({
      direct: tss.map((ts) =>
        placeSource({ teamId: place.teamId, channelId, ts }),
      ),
      inherited: [],
      overflow: false,
    }),
    throughTurn: null,
  });
  if (deleted !== null) {
    throw new CarriedInboundChanged(
      `Slack post ${deleted.ts} a turn carries was deleted`,
    );
  }
}

/**
 * The posts a mention's turn carries beside its own, taken in the turn's
 * transaction: a mention among them engaged by the turn as a reply, so
 * its other event finds it taken and the turn's readers keep the mention it
 * was written for; each inbox row ended with it. A try again moves them from
 * the try it follows: a turn that ended moves none. Something another turn
 * took, or Slack deleted, since it was read undoes the turn.
 */
export async function takeMentionCarried(
  tx: Database,
  turn: {
    workspaceId: string;
    agentId: string;
    teamId: string;
    channelId: string;
    turnId: string;
    carried?: {
      posts: readonly string[];
      mentions: readonly string[];
      inboundEventIds: readonly string[];
    };
    retryOf?: string;
  },
): Promise<void> {
  if (turn.retryOf !== undefined) {
    await tx.execute(sql`
      UPDATE conversation_engagements SET conversation_turn_id = ${turn.turnId}::uuid
      WHERE agent_id = ${turn.agentId}::uuid
        AND kind = 'reply'
        AND conversation_turn_id = ${turn.retryOf}::uuid`);
    return;
  }
  if (turn.carried === undefined) return;
  await refuseDeletedCarried(tx, turn, turn.channelId, turn.carried.posts);
  for (const ts of turn.carried.mentions) {
    const engaged = rowsOf(
      await tx.execute(sql`
        INSERT INTO conversation_engagements (
          workspace_id, agent_id, team_id, channel_id, ts, kind,
          conversation_turn_id
        ) VALUES (
          ${turn.workspaceId}::uuid, ${turn.agentId}::uuid, ${turn.teamId},
          ${turn.channelId}, ${ts}, 'reply', ${turn.turnId}::uuid
        )
        ON CONFLICT DO NOTHING
        RETURNING ts`),
    );
    if (engaged.length === 0) {
      throw new CarriedInboundChanged(
        `Slack post ${ts} a turn carries is another turn's`,
      );
    }
  }
  for (const id of turn.carried.inboundEventIds) {
    await endCarriedEvent(tx, turn, id);
  }
}

export async function takeSlackTurnInput(
  tx: Database,
  place: { workspaceId: string; agentId: string; teamId: string },
  input: InboundInputReceipt &
    Pick<TurnInputTopic, "carried" | "ownInboundEventId">,
): Promise<void> {
  // The session before the topic, in the turn's insert and the inbox's
  // completion alike.
  await lockSessionForSources(tx, input.turn.sessionId);
  // One taker per topic at a time, so the topic's highest number plus one
  // is free.
  const topic = await tx.execute(sql`
    SELECT id FROM conversation_topics
    WHERE id = ${input.topicId}::uuid
      AND workspace_id = ${place.workspaceId}::uuid
      AND agent_id = ${place.agentId}::uuid
    FOR NO KEY UPDATE`);
  if (rowsOf(topic).length === 0) {
    throw new Error(`topic ${input.topicId} is no topic of the event's agent`);
  }
  const turn = await turnRequester(tx, {
    sessionId: input.turn.sessionId,
    sequence: input.turn.sequence,
    workspaceId: place.workspaceId,
  });
  if (turn === undefined) {
    throw new Error(
      `turn ${input.turn.sequence} of session ${input.turn.sessionId} is missing`,
    );
  }
  if (
    (turn.requester_kind !== "user" && turn.requester_kind !== "slack_bot") ||
    turn.requester_id === null
  ) {
    throw new Error(`turn ${turn.id} has no Slack requester`);
  }
  const own = { kind: turn.requester_kind, id: turn.requester_id };
  await refuseDeletedCarried(
    tx,
    place,
    input.channelId,
    (input.carried ?? []).map((post) => post.ts),
  );
  // The rest of a bound thread's replies taken as this one turn, each under its own poster, all in the order they were posted, so the
  // topic numbers them so. Each inbox row ends with the turn: a row another
  // claim holds, or one ended since, undoes the turn, and the head looks
  // again.
  const posts = [
    { ts: input.ts, requester: own, inboundEventId: null, judgment: true },
    ...(input.carried ?? []).map((post) => ({ ...post, judgment: false })),
  ].sort((a, b) => slackTsOrder(a.ts, b.ts));
  for (const post of posts) {
    await takePost(
      tx,
      place,
      input,
      turn.id,
      post.ts,
      post.requester,
      post.judgment ? input.judgment : undefined,
      // The claim's own post: the lead, unless another claim's reply leads.
      post.ts === input.ts && input.ownInboundEventId === undefined,
    );
    if (post.inboundEventId !== null) {
      await endCarriedEvent(tx, place, post.inboundEventId);
    }
  }
  if (input.ownInboundEventId !== undefined) {
    await endCarriedEvent(tx, place, input.ownInboundEventId);
  }
}

/** Slack's order of two message ts, `<seconds>.<micros>`, past a double's digits. */
function slackTsOrder(a: string, b: string): number {
  const [aSec = "0", aMicro = "0"] = a.split(".");
  const [bSec = "0", bMicro = "0"] = b.split(".");
  const by = (x: string, y: string) =>
    BigInt(x) < BigInt(y) ? -1 : BigInt(x) > BigInt(y) ? 1 : 0;
  return by(aSec, bSec) || by(aMicro.padEnd(6, "0"), bMicro.padEnd(6, "0"));
}

/** One post of the turn: its topic's input, its source, its engagement. */
async function takePost(
  tx: Database,
  place: { workspaceId: string; agentId: string; teamId: string },
  input: InboundInputReceipt,
  turnId: string,
  ts: string,
  requester: { kind: string; id: string },
  judgment: InboundInputReceipt["judgment"] | undefined,
  own: boolean,
): Promise<void> {
  // A reply held for its work's judgment (`m1_to_task`) before its turn: the
  // turn takes that row, the turn's text and requester now the post's own in
  // the turn. Any other held row, or one a batch has, stays the buffer's.
  await tx.execute(sql`
    UPDATE conversation_inputs SET turn_id = ${turnId}::bigint,
      requester_kind = ${requester.kind},
      requester_id = ${requester.id},
      body = NULL, buffer_expires_at = NULL
    WHERE agent_id = ${place.agentId}::uuid
      AND slack_team_id = ${place.teamId}
      AND slack_channel_id = ${input.channelId}
      AND slack_ts = ${ts}
      AND buffer_expires_at IS NOT NULL AND turn_id IS NULL
      AND judgment_batch_id IS NULL AND EXISTS (
        SELECT 1 FROM conversation_judgments j
        WHERE j.input_id = conversation_inputs.id
          AND j.grade = 'm1_to_task')`);
  // A reply an unasked turn answered (its work closing, or By The Way, the
  // reply only asking) is not the session's too, by the post, its held row
  // gone since or not. An issue still writing its turn holds the post's mark,
  // which this append's deleted-source check took before, so it is seen
  // committed or not at all. The throw undoes this turn and the event is seen
  // again, answered. A By The Way turn that ended with no reply, or that no
  // runtime took and none can take now, leaves the post to the session.
  const answered = rowsOf<{ turn_id: string | null }>(
    await tx.execute(sql`
      SELECT j.turn_id FROM conversation_judgments j
      WHERE j.agent_id = ${place.agentId}::uuid
        AND j.slack_team_id = ${place.teamId}
        AND j.slack_channel_id = ${input.channelId}
        AND j.target_ts = ${ts}
        AND j.grade = 'm1_to_task' AND j.turn_id IS NOT NULL
        AND NOT (j.task_reply_kind IS NOT DISTINCT FROM 'btw'
          AND ((j.answer IS NOT NULL AND j.answer <> 'replied')
            OR ${turnGoneUntaken(sql`j.turn_id`)}))`),
  );
  if (answered.some((row) => row.turn_id !== null)) {
    const why = `Slack post ${ts} was answered by an unasked turn; the session does not take it`;
    // A carried one answered since it was read: the turn is written again
    // without it.
    throw own ? new Error(why) : new CarriedInboundChanged(why);
  }
  await tx.execute(sql`
    INSERT INTO conversation_inputs (
      id, workspace_id, agent_id, topic_id, seq,
      slack_team_id, slack_channel_id, slack_ts,
      requester_kind, requester_id, turn_id
    )
    SELECT ${randomUUID()}::uuid, ${place.workspaceId}::uuid,
      ${place.agentId}::uuid, ${input.topicId}::uuid,
      COALESCE(MAX(i.seq), 0) + 1,
      ${place.teamId}, ${input.channelId}, ${ts},
      ${requester.kind}, ${requester.id},
      ${turnId}::bigint
    FROM conversation_inputs i WHERE i.topic_id = ${input.topicId}::uuid
    ON CONFLICT (agent_id, slack_team_id, slack_channel_id, slack_ts)
      DO NOTHING`);
  // The row this insert or an earlier take of the message wrote.
  const [taken] = rowsOf<{ id: ConversationInputId; turn_id: string | null }>(
    await tx.execute(sql`
      SELECT id, turn_id FROM conversation_inputs
      WHERE agent_id = ${place.agentId}::uuid
        AND slack_team_id = ${place.teamId}
        AND slack_channel_id = ${input.channelId}
        AND slack_ts = ${ts}`),
  );
  // A post another turn took since it was read (a claim that lost its lease,
  // its post carried by another's turn meanwhile, then came back): this turn
  // is undone, not a second answer.
  if (taken?.turn_id != null && String(taken.turn_id) !== String(turnId)) {
    const why = `Slack post ${ts} a turn takes is another turn's`;
    // The turn's own post ends there; a carried one leaves the turn to be
    // written again without it.
    throw own ? new InboundPostTaken(why) : new CarriedInboundChanged(why);
  }
  // A person's post, asking or only read; another bot's mention
  // (`slack_bot`) is no one's answer to a proposal.
  if (requester.kind === "user" || requester.kind === "slack_user") {
    await noteProposalReply(tx, { topicId: input.topicId, ts });
  }
  if (taken !== undefined && judgment !== undefined) {
    await requestReplyJudgment(tx, {
      workspaceId: place.workspaceId,
      agentId: place.agentId,
      teamId: place.teamId,
      channelId: input.channelId,
      ts,
      topicId: input.topicId,
      inputId: taken.id,
      sessionId: input.turn.sessionId,
      rule: judgment.rule,
    });
  }
  if (taken !== undefined) {
    await recordSourceInput(tx, {
      sessionId: input.turn.sessionId,
      inputId: taken.id,
      place: {
        teamId: place.teamId,
        channelId: input.channelId,
        ts,
      },
    });
  }
  await tx.execute(sql`
    INSERT INTO conversation_engagements (
      workspace_id, agent_id, team_id, channel_id, ts, kind, session_id
    ) VALUES (
      ${place.workspaceId}::uuid, ${place.agentId}::uuid, ${place.teamId},
      ${input.channelId}, ${ts}, ${input.engagement},
      ${input.turn.sessionId}::uuid
    )
    ON CONFLICT DO NOTHING`);
  // A person's own post the turn answers shows where the work stands.
  if (own && requester.kind !== "slack_bot") {
    await openSlackRequestMark(tx, {
      workspaceId: place.workspaceId,
      agentId: place.agentId,
      teamId: place.teamId,
      channelId: input.channelId,
      askTs: ts,
    });
  }
}
