import {
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  type HandoffEndReason,
} from "@werft-ai/contracts";
import {
  type DueInThread,
  type FollowUpRecord,
  type FollowUpWake,
  type FollowUpWakeInput,
  handoffReturnsInput,
  handoffWakeMove,
  quotedAgent,
  RETURNS_LATE_MS,
  returnsAtOnce,
  TURN_NOT_RUN_AGAIN_MS,
  wokenConversationTurn,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { turnSubmitter } from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  type AnswersNotForAll,
  anyToldOfChannels,
  giveUpReturn,
  recordWake,
  settleWake,
  type TopicReturns,
  topicReturnsDue,
  untoldReturns,
  writtenIn,
} from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { type AskerKindParticipation, askerNow } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { usageOf } from "../usage/index.ts";
import {
  type BoundRow,
  bindingInChannel,
  boundOf,
  lockWokenPlace,
  type WokenPlace,
  writeWokenTurn,
} from "./follow-up-wake.ts";
import { lockedTopicHidden } from "./hidden-conversations.ts";
import { slackPlaceOf } from "./turn-asks.ts";
import { takeWords } from "./work-reads.ts";

// What wakes an agent in a conversation's thread with what the agents it
// handed work to wrote back. It runs in the Slack role, as the waits armed in
// threads do.

/** What came back to a thread, as the turn it wakes is judged and written. */
export type DueTopicReturns = DueInThread & {
  returns: TopicReturns;
  /** What the turn starts from. */
  text: string;
};

export type TopicReturnsJudged =
  | Extract<
      FollowUpWake,
      { outcome: "issued" | "wait" | "would_wake" | "gone" }
    >
  /** No turn is told of it: what waited for the giver's word ended. */
  | { outcome: "given_up" };

const turnOver = (turnId: SQL) => sql`NOT EXISTS (
  SELECT 1 FROM conversation_turns t
  WHERE t.id = ${turnId} AND t.state IN ('received', 'running'))`;

/** Ends an owner decided: the turn is not brought back. */
const STOPPED: ReadonlySet<string | null> = new Set([
  "emergency_stopped",
  "rollout_lowered",
  "dm_turned_off",
]);

type EndedWake = {
  turn_id: string;
  failures: number;
  /** Null once the conversation's records are deleted. */
  state: string | null;
  end_reason: string | null;
  ended_at: Date | string | null;
  first_woken_at: Date | string;
};

function endOf({ state, end_reason: endReason }: EndedWake) {
  if (state === null || STOPPED.has(endReason)) return "stopped";
  // A post it read was deleted: the next is told what is left of the words.
  if (endReason === "voided_by_delete") return "not_run";
  return wokenConversationTurn({ decided: state === "decided", endReason });
}

type GiverTopic = Pick<
  FollowUpRecord,
  "workspaceId" | "agentId" | "topicId" | "armedTurnId"
>;

export function createPostgresTopicHandoffWakes(
  db: Database,
  parts: AskerKindParticipation & {
    answersNotForAll: AnswersNotForAll;
    /** Tells the topic's thread that what came back was not brought there. */
    tellUnconfirmed(tx: Database, topic: GiverTopic): Promise<void>;
    /** Tells it that what came back waits for the agent's budget. */
    tellBudget(tx: Database, topic: GiverTopic): Promise<void>;
    /** Has that tell, of the turn's, that it will not be brought after all. */
    tellGaveUp(tx: Database, turnId: string): Promise<void>;
  },
) {
  async function dueInThread(returns: TopicReturns): Promise<DueTopicReturns> {
    const { workspaceId, giverAgentId, conversationId, topicId } = returns;
    const [row] = rowsOf<BoundRow>(
      await db.execute(sql`
        SELECT c.channel_id, b.* FROM conversations c
        LEFT JOIN ${bindingInChannel(sql`${giverAgentId}::uuid`)}
        WHERE c.id = ${conversationId}::uuid`),
    );
    const told = returnsAtOnce(returns);
    return {
      ...(row === undefined
        ? { channelId: null, binding: null }
        : boundOf(row)),
      returns: { ...returns, ...told },
      followUp: {
        id: returns.try.inputId,
        workspaceId,
        agentId: giverAgentId,
        conversationId: conversationId as ConversationId,
        topicId: topicId as ConversationTopicId,
        askedBy: { kind: "user", id: returns.asker.userId },
        dueAt: Date.now(),
      },
      text: handoffReturnsInput(
        told,
        (message) => message.length <= CONVERSATION_TURN_TEXT_MAX,
        // Only the engine is given it: nobody reads what a turn started from.
        ({ receiverAgentName }) => quotedAgent(receiverAgentName),
      ),
    };
  }

  return {
    due: async (): Promise<DueTopicReturns[]> =>
      Promise.all(
        (
          await topicReturnsDue(db, {
            turnOver,
            lateAfterMs: RETURNS_LATE_MS,
            answersNotForAll: parts.answersNotForAll,
          })
        ).map(dueInThread),
      ),

    /**
     * Judges the place again under its locks, and writes the turn that takes
     * what came back. What may yet change is waited for until it is late.
     */
    judge: (
      { returns }: DueTopicReturns,
      input: Pick<FollowUpWakeInput, "block" | "asker" | "sharing" | "turn">,
    ): Promise<TopicReturnsJudged> =>
      db.transaction(async (tx): Promise<TopicReturnsJudged> => {
        const { workspaceId, giverAgentId, topicId, asker } = returns;
        // Said as why: it is not told of twice.
        let unconfirmed = false;
        const giveUp = async (
          reason: HandoffEndReason = "giver_stopped",
        ): Promise<TopicReturnsJudged> => {
          for (const one of returns.back) await giveUpReturn(tx, one, reason);
          if (!unconfirmed) await parts.tellGaveUp(tx, returns.giverTurnId);
          return { outcome: "given_up" };
        };
        // What the budget keeps comes however late there is room for it.
        const budgetShort = input.block === "budget_refused";
        const late = returns.late && !budgetShort;
        const waitFor = (
          on: Extract<FollowUpWake, { outcome: "wait" }>["on"],
        ): Promise<TopicReturnsJudged> | TopicReturnsJudged =>
          late ? giveUp() : { outcome: "wait", on };

        const [at] = rowsOf<
          Pick<WokenPlace, "kind" | "channel_state" | "team_id" | "channel_id">
        >(
          await tx.execute(sql`
            SELECT p.kind, c.channel_state, p.team_id, p.channel_id
            FROM conversation_topics tp
            JOIN conversations c ON c.id = tp.conversation_id
            JOIN ${slackPlaceOf(sql`tp.id`)} p ON true
            WHERE tp.id = ${topicId}::uuid`),
        );
        if (at === undefined) return giveUp();
        const thread = {
          workspaceId,
          agent_id: giverAgentId,
          conversation_id: returns.conversationId as ConversationId,
          topic_id: topicId as ConversationTopicId,
        };
        const giverTopic: GiverTopic = {
          workspaceId,
          agentId: giverAgentId,
          topicId: thread.topic_id,
          armedTurnId: returns.giverTurnId as ConversationTurnId,
        };
        const place = await lockWokenPlace(
          tx,
          workspaceId,
          {
            ...thread,
            ...at,
            armed_turn_id: returns.giverTurnId,
            source_ts: returns.sourceTs,
          },
          returns.back.map(({ sources }) => sources),
        );
        // The topic after the queue the place took, as a hide takes them.
        if (await lockedTopicHidden(tx, topicId)) return giveUp();
        const back = await untoldReturns(
          tx,
          returns.back,
          parts.answersNotForAll,
        );
        // Taken, moved on or emptied since: read again in the next pass.
        if (back === null) return { outcome: "gone" };
        // Not of a word that came back, which its delete empties: the post
        // that asked, or one the giver's turn had read.
        if (place.deleted) return giveUp();
        const { live } = place;
        // Before the binding is looked at: a stop of the channel turns it off.
        if (place.stopped) return waitFor("connection");
        if (live === null) return giveUp();
        if (at.kind === "channel") {
          if (live.shared_since || input.sharing === "external") {
            return giveUp();
          }
          if (input.sharing === null) {
            if (late) {
              await parts.tellUnconfirmed(tx, giverTopic);
              unconfirmed = true;
            }
            return waitFor("sharing");
          }
          if (
            live.surface_kind === "private_channel" &&
            input.asker !== "member"
          ) {
            return input.asker === "not_member"
              ? giveUp("asker_gone")
              : waitFor("asker");
          }
        }
        // What Slack says the person is now: they may ask no more of the agent
        // than they could by calling it themselves.
        const { judged, known } = await askerNow(
          tx,
          workspaceId,
          {
            requester_kind: "user",
            requester_id: asker.userId,
            requester_auth: asker.auth,
            via: [],
          },
          parts,
        );
        if (!known) return waitFor("asker");
        const who = await turnSubmitter(
          tx,
          workspaceId,
          asker.userId,
          null,
          judged.requester_auth,
        );
        if (who === null) return giveUp("asker_gone");
        const usage = await usageOf(tx, {
          workspaceId,
          agentId: giverAgentId,
          who,
          lock: false,
        });
        if (!usage.allowed) return giveUp("asker_gone");
        // A pause, the rollout, the budget or the provider: any may be put right.
        if (!place.active || place.rollout !== "on" || input.block !== null) {
          if (place.active && place.rollout === "on" && budgetShort) {
            await parts.tellBudget(tx, giverTopic);
          }
          return waitFor("connection");
        }
        if (input.turn === null) return { outcome: "would_wake" };
        const issued = await writeWokenTurn(
          tx,
          thread,
          { armedTurnId: returns.giverTurnId, sources: place.sources, live },
          input.turn,
          // Only what a person asked for is handed on: the answer is theirs.
          { kind: "user", userId: asker.userId },
        );
        const { turnId } = issued;
        await recordWake(tx, {
          turnId,
          told: returns.back,
          back,
          try: returns.try,
        });
        // The turn is told the titles of the others too.
        const named = [...returns.back, ...returns.others].map(({ id }) => id);
        if (await anyToldOfChannels(tx, named)) {
          await inheritChannelReads(tx, returns.giverTurnId, turnId);
        }
        await inheritWorkReads(tx, returns.giverTurnId, turnId);
        await takeWords(tx, { turnId }, writtenIn(back));
        return issued;
      }),

    /** Settles what became of the turns woken before; how many it did. */
    async settleEnded(): Promise<{ again: number; given_up: number }> {
      const ended = rowsOf<EndedWake>(
        await db.execute(sql`
          SELECT k.turn_id, k.failures, t.state, t.ended_at,
            coalesce(t.end_reason, (SELECT q.outcome ->> 'reason'
              FROM conversation_turn_queue q WHERE q.turn_id = t.id))
              AS end_reason,
            (SELECT min(first.created_at) FROM handoff_wakes first
              WHERE first.input_id = k.input_id) AS first_woken_at
          FROM handoff_wakes k
          LEFT JOIN conversation_turns t ON t.id = k.turn_id
          WHERE k.state = 'open' AND ${turnOver(sql`k.turn_id`)}
          ORDER BY k.created_at`),
      );
      const settled = { again: 0, given_up: 0 };
      if (ended.length === 0) return settled;
      const now = await dbNow(db);
      for (const wake of ended) {
        const to = handoffWakeMove({
          end: endOf(wake),
          failures: wake.failures,
          now,
          endedAt: new Date(wake.ended_at ?? now),
          firstWokenAt: new Date(wake.first_woken_at),
          againInMs: TURN_NOT_RUN_AGAIN_MS,
        });
        if (to === null) continue;
        const moved = await db.transaction((tx) =>
          settleWake(tx, wake.turn_id, to),
        );
        if (moved && to.state !== "taken") settled[to.state] += 1;
      }
      return settled;
    },
  };
}

// What the giver's turn read of other channels, and of the agent's other work,
// is behind what came back of it: the woken turn answers for those reads as
// for its own, so that they are judged again before its answer is posted.

async function inheritChannelReads(
  tx: Database,
  fromTurnId: string,
  toTurnId: ConversationTurnId,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO conversation_turn_channel_reads
      (turn_id, team_id, channel_id, channel_name, method, since, until, posts,
        refused, read_at)
    SELECT ${toTurnId}::uuid, team_id, channel_id, channel_name, method, since,
      until, posts, refused, read_at
    FROM conversation_turn_channel_reads
    WHERE turn_id = ${fromTurnId}::uuid
      AND (refused IS NULL OR refused = 'withheld')`);
}

/** Work of the same channel too: who reads there is asked of it as well. */
async function inheritWorkReads(
  tx: Database,
  fromTurnId: string,
  toTurnId: ConversationTurnId,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO agent_work_reads
      (turn_id, work_id, channel_ids, told_words, of_update, read_at)
    SELECT ${toTurnId}::uuid, work_id, channel_ids, told_words, of_update,
      read_at
    FROM agent_work_reads WHERE turn_id = ${fromTurnId}::uuid`);
}
