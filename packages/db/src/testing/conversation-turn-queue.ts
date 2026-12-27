// Test fixtures only: the rows a queued turn stands on, for the turn queue's
// contract over the database.
import { randomUUID } from "node:crypto";
import {
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  type ConversationTurnOrigin,
  conversationInputIdSchema,
} from "@werft-ai/contracts";
import type {
  ConversationRuntimeToken,
  QueuedConversationTurn,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import type { Database } from "../queries.ts";
import { requestReplyJudgment } from "../surface/m1-judgments.ts";
import { fixtureAgent } from "./fixture-agent.ts";
import { fixtureTeam } from "./fixture-team.ts";

const TEAM = "T0QUEUE";
const CHANNEL = "C0QUEUE";

/**
 * A workspace, an agent and a channel conversation, and a maker of turns:
 * each a `conversation_turns` row, in a new thread's topic unless given one.
 */
export async function conversationTurnQueueFixture(db: Database) {
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const userId = randomUUID();
  await db.execute(
    sql`INSERT INTO workspaces (id, slug, name) VALUES (${workspaceId}::uuid, ${`ws-${workspaceId.slice(0, 8)}`}, 'ws')`,
  );
  await db.execute(
    sql`INSERT INTO users (id, email, display_name) VALUES (${userId}::uuid, ${`${userId}@example.invalid`}, 'u')`,
  );
  const team = await fixtureTeam(db, workspaceId);
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: team,
    slug: "agent",
    name: "agent",
    status: "active",
  });
  const store = createPostgresConversationStore(db);
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  let threads = 0;
  const newTopic = async (): Promise<ConversationTopicId> => {
    threads += 1;
    const topic = await store.findOrCreateThreadTopic(conversation.id, {
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs: `1700000000.${String(threads).padStart(6, "0")}`,
    });
    return topic.id;
  };

  return {
    async turn(
      sameTopicAs?: QueuedConversationTurn,
      origin: Exclude<ConversationTurnOrigin, "web_input"> = "m2",
    ): Promise<QueuedConversationTurn> {
      const topicId = sameTopicAs?.scope.topic_id ?? (await newTopic());
      const turnId = randomUUID() as ConversationTurnId;
      const [requesterKind, requesterId] =
        origin === "m2" ? ["user", userId] : ["routine", randomUUID()];
      await db.execute(sql`
        INSERT INTO conversation_turns (id, workspace_id, agent_id,
          conversation_id, topic_id, origin, state, requester_kind,
          requester_id)
        VALUES (${turnId}::uuid, ${workspaceId}::uuid, ${agentId}::uuid,
          ${conversation.id}::uuid, ${topicId}::uuid, ${origin}, 'running',
          ${requesterKind}, ${requesterId})`);
      return {
        turn_id: turnId,
        scope: {
          workspace_id: workspaceId,
          agent_id: agentId,
          conversation_id: conversation.id,
          topic_id: topicId,
        },
        model: "claude-haiku-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: {
            kind: "egress_token",
            token: ["wec", randomUUID()].join("_"),
          },
        },
        call: { max_tokens: 1_024 },
        input: { id: randomUUID(), text: "hello" },
        fresh_input: { id: randomUUID(), text: "context and hello" },
      };
    },

    /**
     * A live runtime token of `seat`, its row in the table. The enrolled
     * token the seat had is marked taken back and nothing else: its leases
     * stand, which an enrolment would have ended.
     */
    async token(
      seat: string,
      origin: ConversationRuntimeToken["origin"],
    ): Promise<ConversationRuntimeToken> {
      const id = randomUUID();
      const enrolled = origin === "enrolled";
      if (enrolled) {
        await db.execute(sql`
          UPDATE conversation_runtime_tokens
          SET revoked_at = now(), revoke_reason = 'reenrolled'
          WHERE seat = ${seat} AND origin = 'enrolled' AND revoked_at IS NULL`);
      }
      await db.execute(sql`
        INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin,
          enrolled_via, runtime_id)
        VALUES (${id}::uuid, ${seat}, decode(md5(${id}), 'hex'), ${origin},
          ${enrolled ? "socket" : null}, ${enrolled ? randomUUID() : null}::uuid)`);
      return { id, seat, origin };
    },

    /** The token's runtime asked for a turn at `at`. */
    async asked(token: ConversationRuntimeToken, at: Date): Promise<void> {
      await db.execute(sql`
        UPDATE conversation_runtime_tokens
        SET reported_at = ${at.toISOString()}::timestamptz
        WHERE id = ${token.id}::uuid`);
    },

    /** The token marked taken back and nothing else: its leases stand. */
    async takeBack(token: ConversationRuntimeToken): Promise<void> {
      await db.execute(sql`
        UPDATE conversation_runtime_tokens
        SET revoked_at = now(), revoke_reason = 'operator'
        WHERE id = ${token.id}::uuid`);
    },
  };
}

/** A reply in the turn's thread, held for M1's judgment: its input's id. */
export async function heldReply(
  db: Database,
  turn: QueuedConversationTurn,
): Promise<ConversationInputId> {
  await db.execute(
    sql`UPDATE agents SET conversation_rollout = 'shadow' WHERE id = ${turn.scope.agent_id}::uuid`,
  );
  const inputId = conversationInputIdSchema.parse(randomUUID());
  const ts = `1700000900.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`;
  await db.execute(sql`
    INSERT INTO conversation_inputs (
      id, workspace_id, agent_id, topic_id, seq, slack_team_id,
      slack_channel_id, slack_ts, requester_kind, requester_id, body,
      buffer_expires_at
    )
    SELECT ${inputId}::uuid, ${turn.scope.workspace_id}::uuid,
      ${turn.scope.agent_id}::uuid, ${turn.scope.topic_id}::uuid,
      COALESCE(MAX(i.seq), 0) + 1, ${TEAM}, ${CHANNEL}, ${ts},
      'slack_user', 'U0REPLY', 'a reply', now() + interval '10 minutes'
    FROM conversation_inputs i
    WHERE i.topic_id = ${turn.scope.topic_id}::uuid`);
  await db.transaction((tx) =>
    requestReplyJudgment(tx, {
      workspaceId: turn.scope.workspace_id,
      agentId: turn.scope.agent_id,
      teamId: TEAM,
      channelId: CHANNEL,
      ts,
      topicId: turn.scope.topic_id,
      inputId,
      sessionId: null,
      heldAs: "m1",
      rule: { decision: "reply", reason: "default_reply" },
    }),
  );
  return inputId;
}
