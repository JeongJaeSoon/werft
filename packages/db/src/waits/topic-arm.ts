import {
  type AgentId,
  type ConversationTopicId,
  SLACK_USER_KIND_VALUES,
  type SlackUserKind,
  type WaitId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type ConversationWaitArm,
  type ConversationWaitStore,
  type ConversationWaitTarget,
  expiresAtOnArm,
  waitExpired,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  armingPlaceGone,
  askerReaches,
  heldNow,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { insertAgentActReceipt } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  armWait,
  cancelWait,
  dropOpenEvent,
  isTopicWait,
  recordOf,
  repliesSince,
  type WaitNotices,
  type WaitRecord,
  type WaitRow,
  type WaitTarget,
} from "./wait-store.ts";

// Waits as a conversation's turn arms them in its thread.

/** What arming a wait in a thread asks another domain. */
export type TopicArmParts = {
  tell: WaitNotices;
  tellNoWaitInDm: ConversationWaitStore["tellNoWaitInDm"];
};

/** The wait whose event woke the turn; null for a turn none woke. */
async function wokenByWait(
  db: Database,
  turnId: string,
): Promise<WaitRecord | null> {
  const [row] = rowsOf<WaitRow>(
    await db.execute(sql`
      SELECT w.* FROM inbound_events e
      JOIN agent_waits w ON e.target_kind = 'wait' AND w.id = e.target_id
      WHERE e.conversation_turn_id = ${turnId}::uuid`),
  );
  return row === undefined ? null : recordOf(row);
}

/**
 * Whether a task of the topic's thread goes on with the pull request's
 * reviews by itself: a second wait would answer each of them twice.
 */
async function taskFollowsReviews(
  tx: Database,
  turnId: string,
  target: Extract<ConversationWaitTarget, { pullRequestNumber: number }>,
): Promise<boolean> {
  const found = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM conversation_turns ct
      JOIN conversation_topics tp ON tp.id = ct.topic_id
      JOIN session_links sl ON sl.workspace_id = ct.workspace_id
        AND sl.agent_id = ct.agent_id
        AND sl.channel_id = tp.slack_channel_id
        AND sl.thread_id = tp.slack_thread_ts
        AND sl.closed_at IS NULL AND sl.revoked_at IS NULL
      JOIN agent_waits w ON w.session_id = sl.session_id
        AND w.follows_reviews AND w.state <> 'ended'
        AND w.target_kind = 'pr_review'
        AND w.repository_id = ${target.repositoryId}
        AND w.pull_request_number = ${target.pullRequestNumber}
      WHERE ct.id = ${turnId}::uuid
      LIMIT 1`),
  );
  return found.length > 0;
}

const notHeld = new TxSignal<ConversationWaitArm>("wait_turn_not_held");

export function createPostgresConversationWaitStore(
  db: Database,
  parts: TopicArmParts,
): ConversationWaitStore {
  return {
    askerReaches: (asked) => askerReaches(db, asked),

    async armingOf({ workspaceId, turnId }) {
      const [turn] = rowsOf<{
        mention_ts: string | null;
        author_kind: string | null;
      }>(
        await db.execute(sql`
          SELECT (SELECT e.ts FROM conversation_engagements e
              WHERE e.conversation_turn_id = t.id AND e.kind = 'mention'
              LIMIT 1) AS mention_ts,
            t.slack_subject #>> '{subject,surface,slack_user_kind}'
              AS author_kind
          FROM conversation_turns t
          WHERE t.id = ${turnId}::uuid
            AND t.workspace_id = ${workspaceId}::uuid`),
      );
      if (turn === undefined) return null;
      const woken = await wokenByWait(db, turnId);
      return {
        wokenFor: woken?.askedBy ?? null,
        sourceTs:
          woken !== null && isTopicWait(woken)
            ? woken.place.sourceTs
            : turn.mention_ts,
        authorKind:
          SLACK_USER_KIND_VALUES.find((kind) => kind === turn.author_kind) ??
          (null as SlackUserKind | null),
      };
    },

    arm: (input) =>
      db
        .transaction(async (tx): Promise<ConversationWaitArm> => {
          const refused = (
            reason: Extract<
              ConversationWaitArm,
              { outcome: "refused" }
            >["reason"],
          ) => ({ outcome: "refused" as const, reason });
          const [turn] = rowsOf<{
            workspace_id: WorkspaceId;
            agent_id: AgentId;
            topic_id: ConversationTopicId;
            conversation_id: string;
            sources: unknown;
            team_id: string | null;
            channel_id: string | null;
            thread_key: string | null;
          }>(
            await tx.execute(sql`
              SELECT t.workspace_id, t.agent_id, t.topic_id, t.sources,
                t.conversation_id,
                c.team_id, c.channel_id,
                (SELECT sa.id::text || ':' || tp.slack_channel_id || ':'
                    || tp.slack_thread_ts
                  FROM slack_apps sa
                  WHERE sa.agent_id = t.agent_id AND sa.state = 'created')
                  AS thread_key
              FROM conversation_turns t
              JOIN conversations c ON c.id = t.conversation_id
              JOIN conversation_topics tp ON tp.id = t.topic_id
              WHERE t.id = ${input.armedTurnId}::uuid
                AND t.workspace_id = ${input.workspaceId}::uuid`),
          );
          if (turn === undefined) return { outcome: "unknown_turn" };
          const gone = await armingPlaceGone(tx, input, turn);
          if (gone === "source_deleted") return refused("tool_not_allowed");
          if (gone === "unbound") return refused("audience_unconfirmed");
          // Turned off, or its session started over, while this turn ran.
          const wokenBy = await wokenByWait(tx, input.armedTurnId);
          if (
            wokenBy?.endReason === "cancelled_by_person" ||
            wokenBy?.endReason === "restarted"
          ) {
            return refused("cancelled_by_person");
          }
          if (
            input.target.kind === "pr_review" &&
            (await taskFollowsReviews(tx, input.armedTurnId, input.target))
          ) {
            return refused("task_follows_reviews");
          }
          const now = await dbNow(tx);
          const byWokenTurn = wokenBy !== null;
          const expiresAt = expiresAtOnArm({
            now,
            asked: input.until,
            current: wokenBy?.expiresAt ?? null,
            byWokenTurn,
          });
          if (waitExpired(now, expiresAt)) return refused("past_end");
          // An app being deleted hears of no reply.
          const target: WaitTarget | null =
            input.target.kind !== "slack_reply"
              ? input.target
              : turn.thread_key === null
                ? null
                : { kind: "slack_reply", slackThreadKey: turn.thread_key };
          if (target === null) return refused("audience_unconfirmed");
          const armed = await armWait(tx, {
            id: input.id,
            workspaceId: turn.workspace_id,
            agentId: turn.agent_id,
            place: {
              topicId: turn.topic_id,
              armedTurnId: input.armedTurnId,
              sourceTs: input.sourceTs,
            },
            target,
            baseline:
              target.kind === "slack_reply"
                ? repliesSince(now)
                : input.baseline,
            note: input.note,
            askedBy: input.askedBy,
            expiresAt,
            byWokenTurn,
            // Or a turn that keeps failing would start the count over by
            // waiting on something else.
            failureShapes: wokenBy?.failureShapes ?? [],
            nextCheckAt: new Date(now.getTime() + input.againInMs),
            now,
          });
          if (armed === null || !isTopicWait(armed)) {
            throw new Error("the wait is another workspace's");
          }
          await dropOpenEvent(
            tx,
            armed.workspaceId,
            armed.id,
            "superseded",
            now,
          );
          await parts.tell(tx, armed, { is: "armed" }, now);
          await insertAgentActReceipt(tx, {
            operation: "arm_wait",
            workspaceId: turn.workspace_id,
            agentId: turn.agent_id,
            askedBy: input.askedBy,
            at: { conversationId: turn.conversation_id },
            result: { wait_id: armed.id, waits_for: target.kind },
          });
          // Read last, as the turn's rows come after the marks and the
          // binding; a turn no longer held rolls the writes back.
          if (!(await heldNow(tx, input))) {
            throw notHeld.abort({ outcome: "not_holder" });
          }
          return { outcome: "armed", expiresAt: armed.expiresAt };
        })
        .catch((error) => {
          if (notHeld.caught(error)) return error.value;
          throw error;
        }),

    cancel: ({ workspaceId, topicId, target }) =>
      db.transaction(async (tx) => {
        const open = rowsOf<{ id: WaitId; workspace_id: WorkspaceId }>(
          await tx.execute(sql`
            SELECT id, workspace_id FROM agent_waits
            WHERE workspace_id = ${workspaceId}::uuid
              AND topic_id = ${topicId}::uuid AND state <> 'ended'
              AND target_kind = ${target.kind}
              ${
                target.kind === "slack_reply"
                  ? sql``
                  : sql`AND repository_id = ${target.repositoryId}
                      AND pull_request_number = ${target.pullRequestNumber}`
              }
            FOR UPDATE`),
        );
        const now = await dbNow(tx);
        for (const { id, workspace_id: owner } of open) {
          await cancelWait(tx, owner, id, "agent", now);
          await dropOpenEvent(tx, owner, id, "target_ended", now);
        }
        return open.length;
      }),

    tellNoWaitInDm: parts.tellNoWaitInDm,
  };
}
