import { randomBytes } from "node:crypto";
import {
  agentStatusSchema,
  type BindingListen,
  CONVERSATION_TURN_MODEL_CALL_LIMIT,
  CONVERSATION_TURN_TOOL_CALL_LIMIT,
  type ConversationCallRefusedBy,
  type ConversationTurnCallRefusal,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import {
  type BudgetChoice,
  type BudgetRoot,
  CarriedInboundChanged,
  CHANNEL_LIMITED_CLASS,
  CONVERSATION_CALL_LIMIT_VALUES,
  CONVERSATION_CALL_LIMITS,
  type ConversationCallIssue,
  type ConversationCallIssueInput,
  type ConversationCallStore,
  type ConversationTurnCallAuthorization,
  type ConversationTurnPermitInput,
  type ConversationTurnPermitIssue,
  type ConversationUnsolicitedTurnIssue,
  type ConversationWebInputTurnIssue,
  chooseBudgetAccount,
  placeSource,
  type StoredSourceSet,
  storedSourceSet,
  webInputTurnRefusal,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  agentWorkspaceStopHolds,
  talkOpenTo,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import { releaseSnapshotOf } from "../agents/index.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import {
  callOfExchangeIn,
  conversationCallOfKeyIn,
  createPostgresCallLedger,
  holdConversationCallLimitsIn,
  insertIssuedCallIn,
  insertTurnCallIn,
  lockBudgetCall,
  providerRefused,
  requesterUserOf,
  reserveBudgetIn,
  turnCallOfExchangeIn,
  turnCallsAskedAgainIn,
  unknownPriceJudgeIn,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  conversationEngagements,
  conversations,
  conversationTopics,
  conversationTurnPermits,
  conversationTurns,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  conversationReplyDedupeKey,
  handedPostTaken,
  heardListen,
  openSlackRequestMark,
  recordSlackPostAuthors,
  takeJudgmentForTurn,
} from "../surface/index.ts";
import { TxSignal } from "../tx-abort.ts";
import { budgetWaitHasSeatIn } from "./budget-waits.ts";
import { tellPlaceFreed } from "./conversation-turn-queue.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { topicHiddenNow } from "./hidden-conversations.ts";
import { tellTalkOfTurn } from "./talk-notices.ts";

const CALL_LIMITS = {
  values: CONVERSATION_CALL_LIMIT_VALUES,
  max: CONVERSATION_CALL_LIMITS,
  channelClass: CHANNEL_LIMITED_CLASS,
};

/** Takes back what a turn call held when its permit ran out meanwhile. */
const turnPermitLapsed = new TxSignal("turn_permit_lapsed");

function issueIn(
  db: Database,
  input: ConversationCallIssueInput,
): Promise<ConversationCallIssue> {
  return db.transaction(async (tx): Promise<ConversationCallIssue> => {
    if (input.conversationId !== null) {
      // Two issues of one key and attempt take it in turn, so the later one
      // reads the earlier one's row below whatever its account holds.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('conversation_call_key'), hashtext(${`${input.agentId}:${input.callKey}:${input.attempt}`}))`,
      );
    }
    await lockBudgetCall(tx, input.callId);
    if (input.conversationId !== null) {
      // Before the conversation's checks: a replay is one even once the
      // buffer has dropped the topic its call named.
      const [taken] = await conversationCallOfKeyIn(tx, input);
      if (taken) return { outcome: "already_issued" };
    }
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.id, input.agentId),
          eq(agents.workspaceId, input.workspaceId),
          isNull(agents.deletedAt),
        ),
      )
      .limit(1);
    if (!agent) return { outcome: "unknown_agent" };
    const requesterUserId = requesterUserOf(input.root);
    // One of no conversation is under no limit of a channel or a topic.
    if (input.conversationId !== null) {
      const [conversation] = await tx
        .select({ kind: conversations.kind })
        .from(conversations)
        .where(
          and(
            eq(conversations.id, input.conversationId),
            eq(conversations.agentId, input.agentId),
            eq(conversations.workspaceId, input.workspaceId),
          ),
        );
      if (!conversation) return { outcome: "unknown_conversation" };
      if (input.topicId !== null) {
        const [topic] = await tx
          .select({ id: conversationTopics.id })
          .from(conversationTopics)
          .where(
            and(
              eq(conversationTopics.id, input.topicId),
              eq(conversationTopics.conversationId, input.conversationId),
            ),
          )
          .for("key share");
        if (!topic) return { outcome: "unknown_conversation" };
      }
      const limited = await holdConversationCallLimitsIn(
        tx,
        {
          agentId: input.agentId,
          conversationId: input.conversationId,
          conversationKind: conversation.kind,
          topicId: input.topicId,
          callClass: input.callClass,
        },
        CALL_LIMITS,
      );
      if (limited) return limited;
    }
    const choice = chooseBudgetAccount(input.root, agent.id);
    const judge = unknownPriceJudgeIn(tx, {
      agentId: input.agentId,
      pricedBy: input.pricedBy,
    });
    const reserved = await reserveBudgetIn(
      tx,
      {
        callId: input.callId,
        workspaceId: input.workspaceId,
        choice,
        reserve: input.reserve,
        unmetered: input.unmetered,
      },
      judge.admits,
    );
    if (reserved.outcome === "refused") {
      return {
        outcome: "refused",
        rootKind: choice.rootKind,
        accountId: reserved.accountId,
        by: reserved.by ?? "budget",
      };
    }
    // A fresh id under its own lock: nothing else reserved it.
    if (reserved.outcome !== "reserved") {
      throw new Error(
        `conversation call ${input.callId}: its id was already reserved`,
      );
    }
    const row = await insertIssuedCallIn(tx, {
      id: input.callId,
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      tokenHash: input.tokenHash,
      rootKind: choice.rootKind,
      requesterUserId,
      connectionId: input.connectionId,
      path: input.path,
      model: input.model,
      maxTokens: input.maxTokens,
      maxRequestBytes: input.maxRequestBytes,
      reservePricedBy: input.pricedBy,
      createdAt: judge.createdAt(),
      expiresAt: fromDbNow(input.ttlMs),
      conversationId: input.conversationId,
      topicId: input.topicId,
      callClass: input.callClass,
      releaseId: input.releaseId,
      callKey: input.callKey,
      attempt: input.attempt,
    });
    if (!row) throw new Error("conversation call row missing after insert");
    return { outcome: "issued", expiresAt: row.expiresAt };
  });
}

/**
 * Locks, in the one order every writer of a conversation call takes them:
 * an issue's lock on its key and attempt first, then budget-accounts.ts's
 * call lock, then this call's row, then its limit keys' locks
 * (holdConversationCallLimitsIn), then the reservation row and the account
 * row (the budget ledger's own order). The issue holds the account row while
 * it inserts the call's row, which no one can wait on before it commits. It
 * key-share locks the call's topic before that, so the buffer does not drop
 * the topic in between. A first grant takes the call's limit keys' locks and
 * then the call's row, never an account.
 */
/**
 * The agent's row, shared, before anything else a turn's issue locks: a
 * change of its rollout and an approval of its channel lock it before the
 * binding, and each waits for the turn or the turn for it. Says whether an
 * emergency stop of the agent holds, read under that share: the stop writes
 * the row, so it waits for a turn written first and ends it, and a turn
 * after it reads the stop here. One of the agent's whole workspace is read
 * the same way, under a share of the workspace's row, taken before the
 * agent's.
 */
export async function shareAgentRow(tx: Database, agentId: string) {
  const workspaceStopped = await agentWorkspaceStopHolds(tx, agentId);
  const [agent] = await tx
    .select({ stoppedAt: agents.emergencyStoppedAt })
    .from(agents)
    .where(eq(agents.id, agentId))
    .for("share");
  if (agent == null) return { stopped: false };
  return { stopped: agent.stoppedAt !== null || workspaceStopped };
}

/** Takes back a mention's turn whose message another turn engaged first. */
const mentionEngaged = new TxSignal("mention_engaged");

/** Takes back an unasked turn whose judgment another one took first. */
const judgmentTaken = new TxSignal("judgment_taken");

/** A DM conversation of an agent with one-to-one conversations off. */
const dmOffIn = (conversationId: string) =>
  sql<boolean>`NOT ${agents.dmEnabled} AND EXISTS (
    SELECT 1 FROM conversations c
    WHERE c.id = ${conversationId}::uuid AND c.kind = 'dm')`;

/**
 * Why a turn cannot be written in its scope, or null when it can: the agent,
 * its conversation, and the topic, held so that the buffer does not drop it,
 * nor a hide miss the turn, before the turn holds it.
 */
export async function turnScopeIn(
  tx: Database,
  input: Pick<
    ConversationTurnPermitInput,
    "workspaceId" | "agentId" | "conversationId" | "topicId"
  >,
): Promise<Exclude<ConversationTurnPermitIssue, { outcome: "issued" }> | null> {
  const [agent] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, input.agentId),
        eq(agents.workspaceId, input.workspaceId),
        isNull(agents.deletedAt),
      ),
    )
    .limit(1);
  if (!agent) return { outcome: "unknown_agent" };
  const [conversation] = await tx
    .select({
      id: conversations.id,
      teamId: conversations.teamId,
      channelId: conversations.channelId,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, input.conversationId),
        eq(conversations.agentId, input.agentId),
        eq(conversations.workspaceId, input.workspaceId),
      ),
    );
  if (!conversation) return { outcome: "unknown_conversation" };
  // An emergency stop holds the channel's binding while it ends the turns
  // there: a turn written first is ended by it, and one after it finds the
  // channel stopped.
  const bindings = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      SELECT emergency_stopped_at IS NOT NULL AS stopped
      FROM surface_bindings
      WHERE agent_id = ${input.agentId}::uuid
        AND external_surface_id = ${conversation.channelId}
        AND installation_id IN (
          SELECT id FROM slack_installations
          WHERE team_id = ${conversation.teamId})
        AND (revoked_at IS NULL OR emergency_stopped_at IS NOT NULL)
      ORDER BY id
      FOR SHARE`),
  );
  if (bindings.some((binding) => binding.stopped))
    return { outcome: "channel_stopped" };
  const [topic] = await tx
    .select({ id: conversationTopics.id })
    .from(conversationTopics)
    .where(
      and(
        eq(conversationTopics.id, input.topicId),
        eq(conversationTopics.conversationId, input.conversationId),
      ),
    )
    .for("key share");
  if (!topic) return { outcome: "unknown_conversation" };
  // Nothing starts in one an owner hid, nor says why.
  return (await topicHiddenNow(tx, input.topicId))
    ? { outcome: "channel_stopped" }
    : null;
}

/** Raises what each request of a turn may carry, and so what each reserves. */
export async function allowTurnRequestBytes(
  db: Database,
  turnId: ConversationTurnId,
  bytes: number,
): Promise<void> {
  await db
    .update(conversationTurnPermits)
    .set({
      maxRequestBytes: sql`greatest(${conversationTurnPermits.maxRequestBytes}, ${bytes}::int)`,
    })
    .where(eq(conversationTurnPermits.turnId, turnId));
}

/** The permit of a turn written in `tx`. */
export async function insertTurnPermitIn(
  tx: Database,
  input: ConversationTurnPermitInput,
  root: BudgetRoot,
): Promise<ConversationTurnPermitIssue> {
  const [permit] = await tx
    .insert(conversationTurnPermits)
    .values({
      turnId: input.turnId,
      tokenHash: input.tokenHash,
      rootKind: chooseBudgetAccount(root, null).rootKind,
      requesterUserId: requesterUserOf(root),
      connectionId: input.connectionId,
      path: input.path,
      model: input.model,
      maxTokens: input.maxTokens,
      maxRequestBytes: input.maxRequestBytes,
      callKey: input.callKey,
      expiresAt: fromDbNow(input.ttlMs),
    })
    .returning({ expiresAt: conversationTurnPermits.expiresAt });
  if (!permit) throw new Error("turn permit row missing after insert");
  // The conversation's kind says what the turn may decide.
  const [conversation] = await tx
    .select({ kind: conversations.kind })
    .from(conversations)
    .where(eq(conversations.id, input.conversationId));
  if (conversation === undefined) {
    throw new Error(`conversation ${input.conversationId} is gone`);
  }
  return {
    outcome: "issued",
    expiresAt: permit.expiresAt,
    place: conversation.kind,
  };
}

/**
 * The posts a mention's turn carries beside its own, taken in the turn's
 * transaction by the domain that owns them: what a first try carried, or
 * those a try again moves from the try it follows.
 */
export type MentionTurnCarried = (
  tx: Database,
  turn: {
    workspaceId: string;
    agentId: string;
    teamId: string;
    channelId: string;
    turnId: ConversationTurnId;
    carried?: NonNullable<
      Parameters<ConversationCallStore["issueMentionTurnAtomic"]>[0]["carried"]
    >;
    retryOf?: ConversationTurnId;
  },
) => Promise<void>;

export function createPostgresConversationCalls(
  db: Database,
  options: { mentionCarried?: MentionTurnCarried } = {},
): ConversationCallStore {
  return {
    ...createPostgresCallLedger(db, { unknownEnded: tellPlaceFreed }),
    providerRefused: (call) => providerRefused(db, call),
    issueAtomic: (input) => issueIn(db, input),

    async countMalformed({ callId }) {
      await db.execute(sql`
        INSERT INTO judgment_channel_tallies (
          workspace_id, agent_id, slack_team_id, slack_channel_id,
          malformed_count, updated_at
        )
        SELECT c.workspace_id, c.agent_id, v.team_id, v.channel_id, 1, now()
        FROM conversation_calls c
        JOIN conversations v ON v.id = c.conversation_id
        WHERE c.id = ${callId}::uuid
          AND v.team_id IS NOT NULL AND v.channel_id IS NOT NULL
        ON CONFLICT (agent_id, slack_team_id, slack_channel_id) DO UPDATE SET
          malformed_count = judgment_channel_tallies.malformed_count + 1,
          updated_at = EXCLUDED.updated_at`);
    },

    issueMentionTurnAtomic(input) {
      const { message } = input;
      // The mentions and replies it carries are its sources too: one deleted
      // before the answer is sent voids it, as the answer is theirs as well.
      const first = storedSourceSet({
        direct: [
          placeSource(message),
          ...(input.carried?.posts ?? []).map((ts) =>
            placeSource({
              teamId: message.teamId,
              channelId: message.channelId,
              ts,
            }),
          ),
        ],
        inherited: [],
        overflow: false,
      });
      return db
        .transaction(async (tx) => {
          const { stopped } = await shareAgentRow(tx, input.agentId);
          const refused = await turnScopeIn(tx, input);
          if (refused !== null) return refused;
          // The agent as a whole stopped: no turn, as in a stopped channel.
          if (stopped) return { outcome: "channel_stopped" as const };
          // A try again carries nothing: it answers what the try it follows
          // held, so it holds that try's sources.
          const [followed] =
            input.retryOf === undefined
              ? []
              : await tx
                  .select({
                    sources: conversationTurns.sources,
                    inputPosts: conversationTurns.inputPosts,
                    traceContext: conversationTurns.traceContext,
                  })
                  .from(conversationTurns)
                  .where(eq(conversationTurns.id, input.retryOf));
          const sources = followed?.sources ?? first;
          // The message's mark lock first: a delete under way is waited for
          // and refuses the turn, and one after it finds the turn holding it.
          const deleted = await lockedDeletedSource(tx, {
            workspaceId: input.workspaceId,
            sessionId: null,
            sources,
            throughTurn: null,
          });
          // A post a first try carries, deleted since it was read: the turn
          // is written again without it, its mention looked at again.
          if (
            deleted !== null &&
            input.carried !== undefined &&
            deleted.ts !== message.ts
          ) {
            throw new CarriedInboundChanged(
              `Slack post ${deleted.ts} a turn carries was deleted`,
            );
          }
          if (deleted !== null) return { outcome: "source_deleted" as const };
          await recordSlackPostAuthors(tx, input.workspaceId, input.written);
          // A first try is taken only under the agent's rollout on; a try
          // again is written only while it still is. Shared, as a change of
          // the rollout writes the agent's row: one waits for the other.
          if (input.retryOf === undefined) {
            const [agent] = await tx
              .select({
                rollout: agents.conversationRollout,
                dmOff: dmOffIn(input.conversationId),
              })
              .from(agents)
              .where(eq(agents.id, input.agentId))
              .for("share");
            // The receive path read it on without a lock. Lowered since, the
            // mention is looked at again and takes the way the rollout now
            // gives it, never a turn that started after the lowering; so
            // too a DM once one-to-one conversations are off.
            if (agent?.rollout !== "on" || agent.dmOff) {
              throw new CarriedInboundChanged(
                "The agent's rollout or its DMs went off before its mention's turn",
              );
            }
          }
          if (input.retryOf !== undefined) {
            const [agent] = await tx
              .select({
                status: agents.status,
                rollout: agents.conversationRollout,
                dmOff: dmOffIn(input.conversationId),
              })
              .from(agents)
              .where(eq(agents.id, input.agentId))
              .for("share");
            // A DM's try with one-to-one conversations off goes as one under
            // a rollout off: let go, nothing said.
            if (agent?.rollout !== "on" || agent.dmOff)
              return { outcome: "rollout_off" as const };
            if (agent.status !== "active")
              return { outcome: "agent_inactive" as const };
            // The try it follows must still be ended as its pass read it,
            // read after the binding's lock, so after any stop: one a stop
            // ended (the channel on again since, or the binding above would
            // refuse) or one the queue forgot, its end no longer known,
            // leaves no try to follow it.
            const [before] = rowsOf<{ followed: boolean }>(
              await tx.execute(sql`
                SELECT state = 'ended'
                  AND coalesce(outcome ->> 'reason', '')
                    NOT IN ('emergency_stopped', 'dm_turned_off')
                  -- Nor one whose last line another pass wrote.
                  AND NOT EXISTS (SELECT 1 FROM slack_outbox o
                    WHERE o.dedupe_key = ${conversationReplyDedupeKey(input.retryOf)}) AS followed
                FROM conversation_turn_queue
                WHERE turn_id = ${input.retryOf}::uuid`),
            );
            if (before?.followed !== true)
              return { outcome: "channel_stopped" as const };
          }
          await tx.insert(conversationTurns).values({
            id: input.turnId,
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            conversationId: input.conversationId,
            topicId: input.topicId,
            origin: "m2",
            state: "running",
            requesterKind: "user",
            requesterId: input.requesterUserId,
            sources,
            inputPosts:
              input.retryOf === undefined
                ? input.carried && [...input.carried.posts]
                : followed?.inputPosts,
            releaseId: input.releaseId,
            slackInstallationId: input.installationId,
            slackSubject: input.surfaceSubject ?? null,
            // Its writer's until queued: no pass ends it in between.
            slackStatusClaimedAt: sql`now()`,
            traceContext:
              input.retryOf === undefined
                ? (input.traceContext ?? null)
                : (followed?.traceContext ?? null),
          });
          // A retry of the event, or two passes at once, meets the first
          // turn's engagement: this turn goes back with the transaction.
          const [engaged] =
            input.retryOf === undefined
              ? await tx
                  .insert(conversationEngagements)
                  .values({
                    workspaceId: input.workspaceId,
                    agentId: input.agentId,
                    teamId: message.teamId,
                    channelId: message.channelId,
                    ts: message.ts,
                    kind: "mention",
                    conversationTurnId: input.turnId,
                  })
                  .onConflictDoNothing()
                  .returning({ ts: conversationEngagements.ts })
              : // A try again moves the engagement off the try it follows,
                // once: a second pass finds it moved and takes this one back.
                await tx
                  .update(conversationEngagements)
                  .set({ conversationTurnId: input.turnId })
                  .where(
                    and(
                      eq(conversationEngagements.agentId, input.agentId),
                      eq(conversationEngagements.teamId, message.teamId),
                      eq(conversationEngagements.channelId, message.channelId),
                      eq(conversationEngagements.ts, message.ts),
                      eq(conversationEngagements.kind, "mention"),
                      eq(
                        conversationEngagements.conversationTurnId,
                        input.retryOf,
                      ),
                    ),
                  )
                  .returning({ ts: conversationEngagements.ts });
          if (engaged === undefined) throw mentionEngaged.abort();
          if (input.retryOf === undefined) {
            await openSlackRequestMark(tx, {
              workspaceId: input.workspaceId,
              agentId: input.agentId,
              teamId: message.teamId,
              channelId: message.channelId,
              askTs: message.ts,
            });
          }
          // The posts released with the mention, its one turn's too: a mention
          // among them is engaged by it, so its other event finds it taken. As
          // a reply: the turn's mention, which its readers take it by, stays
          // the one it was written for. Their owner takes them, in this
          // transaction.
          if (input.carried !== undefined || input.retryOf !== undefined) {
            if (options.mentionCarried === undefined) {
              if (input.carried !== undefined) {
                throw new Error("this store takes no posts a mention carries");
              }
            } else {
              await options.mentionCarried(tx, {
                workspaceId: input.workspaceId,
                agentId: input.agentId,
                teamId: message.teamId,
                channelId: message.channelId,
                turnId: input.turnId,
                ...(input.retryOf !== undefined
                  ? { retryOf: input.retryOf }
                  : input.carried === undefined
                    ? {}
                    : { carried: input.carried }),
              });
            }
          }
          if (input.retryOf !== undefined) {
            // The try it follows no longer holds the thread's "processing":
            // this one does, until it ends.
            await tx
              .update(conversationTurns)
              .set({ slackStatusResetAt: sql`now()` })
              .where(
                and(
                  eq(conversationTurns.id, input.retryOf),
                  isNull(conversationTurns.slackStatusResetAt),
                ),
              );
          }
          return insertTurnPermitIn(tx, input, {
            kind: "user",
            userId: input.requesterUserId,
          });
        })
        .catch((error: unknown) => {
          if (mentionEngaged.caught(error)) {
            return { outcome: "duplicate" as const };
          }
          throw error;
        });
    },

    issueWebInputTurnAtomic(input) {
      const sources = storedSourceSet({
        direct: [{ inputId: input.inputId, place: null }],
        inherited: [],
        overflow: false,
      });
      return db.transaction(
        async (tx): Promise<ConversationWebInputTurnIssue> => {
          const { stopped } = await shareAgentRow(tx, input.agentId);
          const refused = await turnScopeIn(tx, input);
          if (refused !== null) return refused;
          // The agent or its whole workspace stopped: no turn.
          if (stopped) return { outcome: "agent_inactive" };
          // No channel's: its web input would need the channel's binding and
          // listening judged, which no web path does yet. No binding's
          // emergency stop is read for a DM or a team's talk either: the stop
          // is a Slack place's, and the agent as a whole stops by its status.
          const [conversation] = await tx
            .select({ kind: conversations.kind })
            .from(conversations)
            .where(eq(conversations.id, input.conversationId));
          if (conversation === undefined || conversation.kind === "channel") {
            return { outcome: "unknown_conversation" };
          }
          const inTeam = conversation.kind === "team";
          // The agent's row is held above, so its team stays as read here.
          if (
            inTeam &&
            !(await talkOpenTo(tx, input.conversationId, input.requesterUserId))
          ) {
            return { outcome: "talk_closed" };
          }
          // The input's row first: a second start of it waits here and then
          // finds the first one's turn.
          const [taken] = rowsOf(
            await tx.execute(sql`
              SELECT 1 FROM conversation_inputs
              WHERE id = ${input.inputId}::uuid
                AND topic_id = ${input.topicId}::uuid
                AND agent_id = ${input.agentId}::uuid
                AND requester_kind = 'user'
                AND requester_id = ${input.requesterUserId.toLowerCase()}
                AND client_message_id IS NOT NULL
              FOR UPDATE`),
          );
          if (taken === undefined) return { outcome: "unknown_input" };
          const ofInput = JSON.stringify({
            direct: [{ input_id: input.inputId }],
          });
          if (input.requeue === true) {
            // The permit, then the turn, as a turn's end takes them.
            const [unused] = rowsOf(
              await tx.execute(sql`
                SELECT 1 FROM conversation_turn_permits
                WHERE turn_id = ${input.turnId}::uuid AND calls = 0
                FOR UPDATE`),
            );
            const [unqueued] = rowsOf(
              await tx.execute(sql`
                SELECT 1 FROM conversation_turns t
                WHERE t.id = ${input.turnId}::uuid AND t.state = 'running'
                  AND t.requeued_at IS NULL AND t.origin = 'm2'
                  AND t.slack_installation_id IS NULL
                  AND t.topic_id = ${input.topicId}::uuid
                  AND t.sources @> ${ofInput}::jsonb
                  -- A try is followed only once queued: none follows this one.
                  AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
                    WHERE q.turn_id = t.id)
                FOR UPDATE`),
            );
            if (unused === undefined || unqueued === undefined) {
              return { outcome: "duplicate" };
            }
          } else {
            // Each try of the input is its next turn, under the input's lock,
            // and the queue numbers them so: the try followed is the newest
            // when its attempt is how many there are. None for a first.
            const [tries] = rowsOf<{
              written: number;
              followed: number | null;
            }>(
              await tx.execute(sql`
                SELECT count(*)::int AS written,
                  (SELECT q.attempt FROM conversation_turn_queue q
                    WHERE q.turn_id = ${input.retryOf ?? null}::uuid
                      AND q.input_id = ${input.inputId}::uuid) AS followed
                FROM conversation_turns
                WHERE topic_id = ${input.topicId}::uuid AND origin = 'm2'
                  AND sources @> ${ofInput}::jsonb`),
            );
            const written = Number(tries?.written ?? 0);
            if (
              input.retryOf === undefined
                ? written > 0
                : tries?.followed == null || Number(tries.followed) !== written
            ) {
              return { outcome: "duplicate" };
            }
          }
          // Under the share of the agent's row taken first: a change of the
          // rollout, the status or the one-to-one setting writes that row,
          // so one waits for the other.
          const [agent] = await tx
            .select({
              rollout: agents.conversationRollout,
              status: agents.status,
              dmEnabled: agents.dmEnabled,
            })
            .from(agents)
            .where(eq(agents.id, input.agentId));
          // In the order the start judged before writing, where the
          // release, its connection and the text passed.
          const refusal = webInputTurnRefusal({
            agent:
              agent === undefined
                ? null
                : {
                    status: agentStatusSchema.parse(agent.status),
                    rollout: agent.rollout,
                    dmEnabled: inTeam || agent.dmEnabled,
                  },
            release: true,
            connection: true,
            tooLong: false,
          });
          if (
            refusal === "unknown_agent" ||
            refusal === "dm_off" ||
            refusal === "rollout_off"
          ) {
            return { outcome: refusal };
          }
          if (refusal !== null) return { outcome: "agent_inactive" };
          if (input.requeue === true) {
            // The token its writer minted went nowhere: the new one replaces
            // it, so the old one opens nothing.
            await tx
              .update(conversationTurns)
              .set({ requeuedAt: DB_NOW })
              .where(eq(conversationTurns.id, input.turnId));
            const [permit] = await tx
              .update(conversationTurnPermits)
              .set({
                tokenHash: input.tokenHash,
                expiresAt: fromDbNow(input.ttlMs),
              })
              .where(eq(conversationTurnPermits.turnId, input.turnId))
              .returning({ expiresAt: conversationTurnPermits.expiresAt });
            if (!permit) throw new Error("turn permit row missing on requeue");
            return {
              outcome: "issued",
              expiresAt: permit.expiresAt,
              place: conversation.kind,
            };
          }
          await tx.insert(conversationTurns).values({
            id: input.turnId,
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            conversationId: input.conversationId,
            topicId: input.topicId,
            origin: "m2",
            state: "running",
            requesterKind: "user",
            requesterId: input.requesterUserId,
            sources,
            releaseId: input.releaseId,
          });
          return insertTurnPermitIn(tx, input, {
            kind: "user",
            userId: input.requesterUserId,
          });
        },
      );
    },

    issueUnsolicitedTurnAtomic(input) {
      const { retryOf } = input;
      const first = storedSourceSet({
        direct: input.sources.map((ts) =>
          placeSource({ teamId: input.teamId, channelId: input.channelId, ts }),
        ),
        inherited: [],
        overflow: false,
      });
      return db
        .transaction(async (tx): Promise<ConversationUnsolicitedTurnIssue> => {
          // Before the scope: a record of `shadow`, or of a post overheard on
          // the agent's first day, kept no topic for a turn.
          const { stopped } = await shareAgentRow(tx, input.agentId);
          const [before] = await tx
            .select({
              rollout: agents.conversationRollout,
              onlyListened: sql<boolean>`${agents.conversationShadowSince} IS NOT NULL
                AND EXISTS (SELECT 1 FROM conversation_judgments j
                  WHERE j.id = ${input.judgmentId}::uuid
                    AND j.grade = 'buffer_m1')`,
            })
            .from(agents)
            .where(eq(agents.id, input.agentId));
          if (
            before !== undefined &&
            (before.rollout !== "on" || before.onlyListened)
          ) {
            return { outcome: "rollout_off" };
          }
          const refused = await turnScopeIn(tx, input);
          if (refused !== null) return refused;
          // The agent or its whole workspace stopped: no turn, as in a
          // stopped channel.
          if (stopped) return { outcome: "channel_stopped" };
          // A try again answers what the try it follows held, and follows
          // only one its topic's place was refused to whose end its queue
          // still knows, not one a stop ended: else another pass moved on.
          let sources = first;
          let inputPosts: string[] | null = [...input.sources];
          if (retryOf !== undefined) {
            const [followed] = rowsOf<{
              sources: StoredSourceSet | null;
              input_posts: string[] | null;
            }>(
              await tx.execute(sql`
                SELECT t.sources, t.input_posts FROM conversation_turns t
                JOIN conversation_turn_queue q ON q.turn_id = t.id
                JOIN conversation_turn_permits p ON p.turn_id = t.id
                WHERE t.id = ${retryOf}::uuid AND t.state = 'no_decision'
                  AND p.refusal = 'concurrency' AND q.state = 'ended'
                  AND coalesce(q.outcome ->> 'reason', '') NOT IN
                    ('emergency_stopped', 'rollout_lowered', 'dm_turned_off')`),
            );
            if (followed?.sources == null) return { outcome: "duplicate" };
            sources = followed.sources;
            inputPosts = followed.input_posts;
          }
          // The posts' mark locks first, as a mention's turn takes its own: a
          // delete under way refuses the turn, one after it finds it.
          const deleted = await lockedDeletedSource(tx, {
            workspaceId: input.workspaceId,
            sessionId: null,
            sources,
            throughTurn: null,
          });
          if (deleted !== null) return { outcome: "source_deleted" };
          // Only under the rollout on; `shadow` judges for the record alone.
          const [agent] = await tx
            .select({
              rollout: agents.conversationRollout,
              status: agents.status,
            })
            .from(agents)
            .where(eq(agents.id, input.agentId))
            .for("share");
          if (agent?.rollout !== "on") return { outcome: "rollout_off" };
          // Still heard as the buffer hears it: an active agent in a channel
          // not archived.
          const [heard] = await tx
            .select({ state: conversations.channelState })
            .from(conversations)
            .where(eq(conversations.id, input.conversationId));
          if (agent.status !== "active" || heard?.state !== "active") {
            return { outcome: "no_binding" };
          }
          // The channel's live binding, held as an owner's change of it waits.
          // It still listens to what was judged: a batch's posts only while
          // it hears every post, a reply held for its own judgment (engaged,
          // or of work done) also while it hears mentions and their threads.
          const hears = heardListen("b");
          const [binding] = rowsOf<{
            installation_id: string;
            listen: BindingListen;
          }>(
            await tx.execute(sql`
              SELECT b.installation_id, ${hears} AS listen
              FROM surface_bindings b
              JOIN slack_installations i ON i.id = b.installation_id
              WHERE b.agent_id = ${input.agentId}::uuid AND b.surface = 'slack'
                AND b.external_surface_id = ${input.channelId}
                AND i.team_id = ${input.teamId}
                AND b.revoked_at IS NULL AND b.status = 'ready'
                AND b.mode = 'on'
                AND (${hears} = 'free' OR (${hears} = 'mention' AND EXISTS (
                  SELECT 1 FROM conversation_judgments j
                  WHERE j.id = ${input.judgmentId}::uuid
                    AND j.grade IN ('m1_engaged', 'm1', 'm1_to_task'))))
                AND NOT b.external_shared AND b.emergency_stopped_at IS NULL
              ORDER BY b.id
              LIMIT 1
              FOR SHARE OF b`),
          );
          if (binding === undefined) return { outcome: "no_binding" };
          // An agent a person's emoji gave the post to took it up: its answer
          // is the one. Until then this turn's own waits in the outbox.
          const handed = rowsOf(
            await tx.execute(sql`
              SELECT 1 FROM conversation_judgments j
              WHERE j.id = ${input.judgmentId}::uuid AND ${handedPostTaken({
                workspaceId: sql`j.workspace_id`,
                teamId: sql`j.slack_team_id`,
                channelId: sql`j.slack_channel_id`,
                ts: sql`j.target_ts`,
              })}`),
          );
          if (handed.length > 0) return { outcome: "handed" };
          await tx.insert(conversationTurns).values({
            id: input.turnId,
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            conversationId: input.conversationId,
            topicId: input.topicId,
            origin: "m2",
            state: "running",
            // No one asked: the agent's own turn, charged as root none.
            requesterKind: "agent",
            requesterId: input.agentId,
            sources,
            inputPosts,
            releaseId: input.releaseId,
            slackInstallationId: binding.installation_id,
            // Its writer's until queued: no pass ends it in between.
            slackStatusClaimedAt: sql`now()`,
          });
          const taken = await takeJudgmentForTurn(tx, input);
          if (taken.length === 0) throw judgmentTaken.abort();
          const permit = await insertTurnPermitIn(tx, input, { kind: "none" });
          return permit.outcome === "issued"
            ? { ...permit, listen: binding.listen }
            : permit;
        })
        .catch((error: unknown) => {
          if (judgmentTaken.caught(error)) {
            return { outcome: "duplicate" as const };
          }
          throw error;
        });
    },

    // The permit's connection whatever its turn's state: the grant below
    // judges the turn, its limits and its account.
    async peekTurnCall(input) {
      const [row] = await db
        .select({ connectionId: conversationTurnPermits.connectionId })
        .from(conversationTurnPermits)
        .where(
          and(
            eq(conversationTurnPermits.tokenHash, input.tokenHash),
            // No call goes out for a turn of an emergency-stopped workspace,
            // or of a deleted agent.
            sql`NOT EXISTS (SELECT 1 FROM conversation_turns ct
              WHERE ct.id = ${conversationTurnPermits.turnId}
                AND ${workspaceStoppedOf(sql`ct.workspace_id`, sql`ct.agent_id`)})`,
          ),
        )
        .limit(1);
      return row ?? null;
    },

    authorizeTurnCallAtomic(input) {
      const granted = db.transaction(
        async (tx): Promise<ConversationTurnCallAuthorization> => {
          const p = conversationTurnPermits;
          const t = conversationTurns;
          // Every call of one turn takes the permit's row in turn, so each
          // is numbered once and a turn's end waits for a call being written.
          const [permit] = await tx
            .select({
              turnId: p.turnId,
              rootKind: p.rootKind,
              requesterUserId: p.requesterUserId,
              connectionId: p.connectionId,
              path: p.path,
              model: p.model,
              maxTokens: p.maxTokens,
              maxRequestBytes: p.maxRequestBytes,
              callKey: p.callKey,
              calls: p.calls,
              waiting: p.budgetWaiting,
              expiresAt: p.expiresAt,
              workspaceId: t.workspaceId,
              agentId: t.agentId,
              conversationId: t.conversationId,
              topicId: t.topicId,
              releaseId: t.releaseId,
              releaseSnapshot: releaseSnapshotOf(t.releaseId),
            })
            .from(p)
            .innerJoin(t, eq(t.id, p.turnId))
            .where(eq(p.tokenHash, input.tokenHash))
            .for("update", { of: p });
          if (!permit) return { outcome: "invalid_token" };
          // Read after the lock, not in its statement (db-clock.ts).
          const now = await dbNow(tx);
          // Its own statement: a turn ended while this waited on the permit
          // reads as running in the statement that took it.
          const [turn] = await tx
            .select({
              state: t.state,
              stopped: workspaceStoppedOf(
                sql`${t.workspaceId}`,
                sql`${t.agentId}`,
              ),
            })
            .from(t)
            .where(eq(t.id, permit.turnId));
          // A decided turn's engine still closes it: its provider calls only,
          // as a tool call on it is refused (admit), and none once it ends or
          // its agent is deleted, a regrant of one under way included (an
          // emergency stop ends it).
          if (
            turn === undefined ||
            turn.stopped ||
            (turn.state !== "running" && turn.state !== "decided")
          ) {
            return { outcome: "invalid_token" };
          }
          // The proxy's regrant of a call already made on the permit.
          const [again] = await turnCallOfExchangeIn(tx, {
            exchangeId: input.exchangeId,
            turnId: permit.turnId,
          });
          if (again) return { outcome: "ok", turnId: permit.turnId, ...again };
          if (permit.expiresAt <= now) return { outcome: "invalid_token" };
          const [taken] = await callOfExchangeIn(tx, input.exchangeId);
          if (taken) return { outcome: "invalid_token" };
          // The server's own count of the turn's calls, behind the runtime's:
          // one past it is refused before anything is held. A call the proxy
          // asked again is one the engine never saw end, and is left out.
          if (
            permit.calls >= CONVERSATION_TURN_MODEL_CALL_LIMIT &&
            permit.calls - (await turnCallsAskedAgainIn(tx, permit.turnId)) >=
              CONVERSATION_TURN_MODEL_CALL_LIMIT
          ) {
            await tx
              .update(p)
              .set({
                refusal: "turn_limit",
                refusedBudgetHeld: null,
                budgetWaiting: null,
                waitedOnProvider: false,
              })
              .where(eq(p.turnId, permit.turnId));
            return { outcome: "turn_limited", turnId: permit.turnId };
          }
          const held = input.reserveFor(permit);
          if (held === null) return { outcome: "unavailable" };
          const [conversation] = await tx
            .select({ kind: conversations.kind })
            .from(conversations)
            .where(eq(conversations.id, permit.conversationId));
          if (!conversation) return { outcome: "invalid_token" };
          await lockBudgetCall(tx, input.callId);
          const refuse = (
            refusal: ConversationTurnCallRefusal,
            refusedBy: ConversationCallRefusedBy | null = null,
            unknownPriceToo: boolean | null = null,
            refusedReserveCostUsd: number | null = null,
            refusedBudgetLeftUsd: number | null = null,
            refusedBudgetHeld: true | null = null,
            budgetWaiting: true | null = null,
          ) =>
            tx
              .update(p)
              .set({
                refusal,
                refusedBy,
                unknownPriceToo,
                refusedReserveCostUsd,
                refusedBudgetLeftUsd,
                refusedBudgetHeld,
                budgetWaiting,
              })
              .where(eq(p.turnId, permit.turnId));
          const limited = await holdConversationCallLimitsIn(
            tx,
            {
              agentId: permit.agentId,
              conversationId: permit.conversationId,
              conversationKind: conversation.kind,
              topicId: permit.topicId,
              callClass: "m2",
              conversationTurnId: permit.turnId,
            },
            CALL_LIMITS,
          );
          if (limited) {
            await refuse("concurrency");
            return { ...limited, turnId: permit.turnId };
          }
          // The agent's account, as an issue chooses it; a deleted agent
          // has none.
          const [agent] = await tx
            .select({ id: agents.id })
            .from(agents)
            .where(and(eq(agents.id, permit.agentId), isNull(agents.deletedAt)))
            .limit(1);
          const choice: BudgetChoice = {
            rootKind: permit.rootKind,
            owner:
              agent === undefined ? null : { kind: "agent", agentId: agent.id },
          };
          const judge = unknownPriceJudgeIn(tx, {
            agentId: permit.agentId,
            pricedBy: held.pricedBy,
          });
          const reserved = await reserveBudgetIn(
            tx,
            {
              callId: input.callId,
              workspaceId: permit.workspaceId,
              choice,
              reserve: held.reserve,
              unmetered: held.unmetered,
            },
            judge.admits,
          );
          if (reserved.outcome === "refused") {
            // Kept as a budget refusal: the permit's refusal values are
            // what an older image reads and its CHECK holds. What refused
            // it goes beside, for the thread's notice and the turn list.
            const short =
              reserved.limitBy?.reason === "reserve" ||
              reserved.limitBy?.reason === "held"
                ? reserved.limitBy
                : null;
            const heldByOthers = short?.reason === "held";
            const waits =
              input.waitsForBudget === true &&
              heldByOthers &&
              reserved.alsoBy === undefined &&
              // One that waits already keeps its seat.
              (permit.waiting === true ||
                (await budgetWaitHasSeatIn(tx, permit, now)));
            // Kept from the first wait on, so that a turn whose time runs
            // out while its call waits ends on it too; a wait's later asks
            // write nothing more.
            if (!waits || permit.waiting !== true) {
              await refuse(
                "budget",
                reserved.limitBy?.reason === "zero"
                  ? "budget_zero"
                  : (reserved.by ?? "budget"),
                reserved.alsoBy === "unknown_price_tokens",
                short?.reserveCostUsd,
                short?.leftUsd,
                heldByOthers ? true : null,
                waits ? true : null,
              );
            }
            if (waits) return { outcome: "budget_held", turnId: permit.turnId };
            return {
              outcome: "refused",
              turnId: permit.turnId,
              rootKind: choice.rootKind,
              accountId: reserved.accountId,
              by: reserved.by ?? "budget",
              ...(heldByOthers ? { held: true as const } : {}),
              ...(reserved.amounts === undefined
                ? {}
                : { amounts: reserved.amounts }),
            };
          }
          if (reserved.outcome !== "reserved") {
            throw new Error(
              `conversation call ${input.callId}: its id was already reserved`,
            );
          }
          // The lock waits above may have outlived the permit.
          if (permit.expiresAt <= (await dbNow(tx)))
            throw turnPermitLapsed.abort();
          const row = await insertTurnCallIn(tx, {
            id: input.callId,
            workspaceId: permit.workspaceId,
            agentId: permit.agentId,
            // No token stands for one call of a turn: the permit does.
            tokenHash: randomBytes(32),
            rootKind: choice.rootKind,
            requesterUserId: permit.requesterUserId,
            connectionId: permit.connectionId,
            path: permit.path,
            model: permit.model,
            maxTokens: permit.maxTokens,
            maxRequestBytes: permit.maxRequestBytes,
            reservePricedBy: held.pricedBy,
            state: "in_flight",
            createdAt: judge.createdAt(),
            exchangeId: input.exchangeId,
            startedAt: DB_NOW,
            expiresAt: permit.expiresAt,
            conversationId: permit.conversationId,
            topicId: permit.topicId,
            callClass: "m2",
            releaseId: permit.releaseId,
            callKey: permit.callKey,
            attempt: permit.calls + 1,
            conversationTurnId: permit.turnId,
          });
          if (!row)
            throw new Error("conversation call row missing after insert");
          // The call goes to its provider: the turn waits on it no longer.
          await tx
            .update(p)
            .set({
              calls: permit.calls + 1,
              waitedOnProvider: false,
              // Its wait for the budget is over: the turn did not end on it.
              ...(permit.waiting === true
                ? {
                    budgetWaiting: null,
                    refusal: null,
                    refusedBy: null,
                    unknownPriceToo: null,
                    refusedReserveCostUsd: null,
                    refusedBudgetLeftUsd: null,
                    refusedBudgetHeld: null,
                  }
                : {}),
            })
            .where(eq(p.turnId, permit.turnId));
          return { outcome: "ok", turnId: permit.turnId, ...row };
        },
      );
      return granted.catch((error: unknown) => {
        if (turnPermitLapsed.caught(error)) {
          return { outcome: "invalid_token" as const };
        }
        throw error;
      });
    },

    async boundTurnPermitAtomic({ turnId, until }) {
      await db
        .update(conversationTurnPermits)
        .set({
          expiresAt: sql`LEAST(${conversationTurnPermits.expiresAt}, ${until.toISOString()}::timestamptz)`,
        })
        .where(eq(conversationTurnPermits.turnId, turnId));
    },

    endTurnAtomic({ turnId, limitReached, endedFor }) {
      return db.transaction(async (tx) => {
        const p = conversationTurnPermits;
        // The permit first, as a call on it takes it.
        const [permit] = await tx
          .select({ refusal: p.refusal, toolCalls: p.toolCalls })
          .from(p)
          .where(eq(p.turnId, turnId))
          .for("update");
        const refusal = permit?.refusal ?? null;
        // The refused call is counted too: past the limit means one was.
        const toolCallRefused =
          (permit?.toolCalls ?? 0) > CONVERSATION_TURN_TOOL_CALL_LIMIT;
        const [turn] = await tx
          .select({ state: conversationTurns.state })
          .from(conversationTurns)
          .where(
            and(
              eq(conversationTurns.id, turnId),
              eq(conversationTurns.origin, "m2"),
            ),
          )
          .for("update");
        if (!turn) {
          return { ended: "gone" as const, state: null, refusal, limit: null };
        }
        // A decided turn's permit took its last provider calls: it ends here.
        await tx
          .update(p)
          .set({ expiresAt: sql`LEAST(${p.expiresAt}, ${DB_NOW})` })
          .where(eq(p.turnId, turnId));
        if (turn.state !== "running") {
          return {
            ended: "already_ended" as const,
            state: turn.state,
            refusal,
            limit: null,
          };
        }
        const limit = limitReached?.(refusal, toolCallRefused) ?? null;
        const end = endedFor?.(refusal) ?? null;
        await tx
          .update(conversationTurns)
          .set({
            state: "no_decision",
            endedAt: DB_NOW,
            limitReached: limit?.limit ?? null,
            limitReachedBy: limit?.by ?? null,
            endReason: end?.reason ?? null,
            endDetail: end?.detail ?? null,
          })
          .where(eq(conversationTurns.id, turnId));
        // Its thread's failure line is the Slack role's to post.
        await wakeSlack(tx, "turn_ended");
        // One refused before it was queued told of itself nowhere else.
        await tellTalkOfTurn(tx, turnId);
        return {
          ended: "recorded" as const,
          state: "no_decision" as const,
          refusal,
          limit,
        };
      });
    },
  };
}
