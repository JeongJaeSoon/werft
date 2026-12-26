// Test scene only: an overheard post's turn whose runtime, busy with turns
// out, asks again only past its leaseBy, over the queue, the turn's end and
// its channel's tally as the api and the endings pass call them. One body for
// PGlite and PostgreSQL.
import { randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_LEASE_MS,
  conversationCallKeySchema,
  conversationInputIdSchema,
  conversationJudgmentIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  hashConversationCallToken,
  OVERHEARD_FRESH_MS,
  type SecretKey,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { createPostgresConversationTurnQueue } from "../conversations/conversation-turn-queue.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresJudgmentAnswers } from "../surface/judgment-answers.ts";
import { conversationTurnQueueFixture } from "./conversation-turn-queue.ts";

const TEAM = "T0QUEUE";
const CHANNEL = "C0QUEUE";
// The turns the runtime has out, with no room to ask for another.
const OUT = 2;
// How old the post is when its turn is queued.
const POST_AGE_MS = 100_000;

/** What the scene saw, for its test to compare. */
export type StaleOverheardTurnScene = {
  issued: string;
  /** Turns out when the overheard turn was queued. */
  out: number;
  /** The turn at its leaseBy to the millisecond, the runtime not yet asking. */
  atLeaseBy: unknown;
  /** What the runtime's next ask, past it, was handed. */
  offered: string | null;
  /** The turn a millisecond past its leaseBy. */
  past: unknown;
  ended: string;
  /** The answer's write, and the same write again. */
  written: boolean[];
  answer: string | null;
  staleCount: number[];
  /** What Slack was left to send for the turn. */
  outbox: number;
};

export async function staleOverheardTurnScene(
  db: Database,
  key: SecretKey,
): Promise<StaleOverheardTurnScene> {
  const fixture = await conversationTurnQueueFixture(db);
  const queue = createPostgresConversationTurnQueue(db, key);
  const calls = createPostgresConversationCalls(db);
  const now = new Date("2026-11-24T00:00:00.000Z");
  const at = (ms: number) => new Date(now.getTime() + ms);
  const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
  const lease = (ms: number) =>
    queue.lease({
      runtimeId,
      now: at(ms),
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });

  let out = 0;
  for (let i = 0; i < OUT; i += 1) {
    await queue.enqueue(await fixture.turn(), {
      inputId: conversationInputIdSchema.parse(randomUUID()),
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: `U0OUT${i}` },
      takeBy: at(30_000),
      now,
    });
    if ((await lease(0)) !== null) out += 1;
  }

  // A channel post M1 chose to answer, its turn issued as the api issues it.
  const place = await fixture.turn();
  const { workspace_id, agent_id, conversation_id, topic_id } = place.scope;
  const postTs = ((now.getTime() - POST_AGE_MS) / 1000).toFixed(6);
  await db.execute(
    sql`UPDATE agents SET conversation_rollout = 'on' WHERE id = ${agent_id}::uuid`,
  );
  const installationId = randomUUID();
  const appId = `A${installationId.slice(0, 8).toUpperCase()}`;
  await db.execute(sql`
    INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
    VALUES (${installationId}::uuid, ${workspace_id}::uuid, ${appId}, ${TEAM})`);
  await db.execute(sql`
    INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status, m1_judgments_per_hour)
    VALUES (${randomUUID()}::uuid, ${workspace_id}::uuid, ${agent_id}::uuid,
      'slack', ${installationId}::uuid, ${CHANNEL}, 'public_channel', 'on',
      'free', '{}', 'full', 'ready', 12)`);
  const judgmentId = conversationJudgmentIdSchema.parse(randomUUID());
  await db.execute(sql`
    INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs,
      prompt_version, outcome, decision, reason, judged_at, target_ts)
    VALUES (${judgmentId}::uuid, ${workspace_id}::uuid, ${agent_id}::uuid,
      ${conversation_id}::uuid, 'buffer_m1', ${TEAM}, ${CHANNEL},
      ARRAY[${postTs}], 3, 'judged', 'speak', 'needs_agent', now(), ${postTs})`);
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  const issued = await calls.issueUnsolicitedTurnAtomic({
    judgmentId,
    turnId,
    tokenHash: hashConversationCallToken(randomUUID()),
    workspaceId: workspace_id,
    agentId: agent_id,
    conversationId: conversation_id,
    topicId: topic_id,
    teamId: TEAM,
    channelId: CHANNEL,
    sources: [postTs],
    releaseId: null,
    connectionId: "conn-messages",
    path: "/v1/messages",
    model: "claude-haiku-5",
    maxTokens: 256,
    maxRequestBytes: 4_096,
    callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
    ttlMs: 180_000,
  });
  const leaseBy = new Date(now.getTime() - POST_AGE_MS + OVERHEARD_FRESH_MS);
  await queue.enqueue(
    { ...place, turn_id: turnId },
    {
      inputId: conversationInputIdSchema.parse(randomUUID()),
      attempt: 1,
      priorityClass: "overheard",
      requester: { kind: "agent", id: agent_id },
      takeBy: at(30_000),
      now,
      leaseBy,
    },
  );

  const atLeaseBy = await queue.outcome(turnId, leaseBy);
  const offered = await lease(leaseBy.getTime() - now.getTime() + 1);
  const past = await queue.outcome(turnId, new Date(leaseBy.getTime() + 1));
  // As the endings pass ends it: the turn, then its judgment's answer.
  const ended = await calls.endTurnAtomic({ turnId });
  const answers = createPostgresJudgmentAnswers(db);
  const written = [
    await answers.ended(turnId, true),
    await answers.ended(turnId, true),
  ];
  const [judgment] = rowsOf<{ answer: string | null }>(
    await db.execute(
      sql`SELECT answer FROM conversation_judgments WHERE id = ${judgmentId}::uuid`,
    ),
  );
  const tallies = rowsOf<{ stale: number }>(
    await db.execute(sql`
      SELECT stale_count::int AS stale FROM judgment_channel_tallies
      WHERE agent_id = ${agent_id}::uuid AND slack_channel_id = ${CHANNEL}`),
  );
  const [outbox] = rowsOf<{ rows: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS rows FROM slack_outbox
      WHERE workspace_id = ${workspace_id}::uuid`),
  );
  return {
    issued: issued.outcome,
    out,
    atLeaseBy,
    offered: offered?.turn_id ?? null,
    past,
    ended: ended.ended,
    written,
    answer: judgment?.answer ?? null,
    staleCount: tallies.map((row) => row.stale),
    outbox: outbox?.rows ?? 0,
  };
}
