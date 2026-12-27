import { randomUUID } from "node:crypto";
import type {
  AgentId,
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  InboundDropReason,
  SlackUserKind,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  type DueThreadWait,
  type InboundEvent,
  inboundDedupeKey,
  nextFailureShapes,
  outcomeSeenIn,
  type ThreadWaitJudged,
  type ThreadWaitWakeStore,
  TURN_NOT_RUN_AGAIN_MS,
  waitExpired,
  waitTurnInput,
  wakeVerdict,
  wokenConversationTurn,
  wokenTurnsFailed,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import {
  type BoundRow,
  bindingInChannel,
  boundOf,
  leftForLaterTurns,
  lockWokenPlace,
  personPostedAt,
  releaseKeptTurnRequest,
  repliesBecame,
  writeWokenTurn,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  calledAfterStopAt,
  heldByStop,
  lastWoken,
  threadCalledSinceStop,
  waitHeldByStop,
} from "./stop-holds.ts";
import { askerReaches } from "./topic-arm.ts";
import {
  dropOpenEvent,
  isTopicWait,
  moveWait,
  recordOf,
  repliesSince,
  type TopicWait,
  timestamp,
  type WaitNotices,
  type WaitRow,
} from "./wait-store.ts";
import {
  endWait,
  holdWait,
  lockOpenWait,
  staysHeldForBudget,
} from "./wait-wakes.ts";

// What wakes the waits armed in a conversation's thread. The API's pass reads
// GitHub for them as for any wait; this half runs in the Slack role, which
// may ask Slack who is in the channel and who shares it.

/** The wait with where it is, as `lockWokenPlace` judges a place. */
type Placed = WaitRow & {
  topic_id: ConversationTopicId;
  armed_turn_id: string;
  source_ts: string;
  conversation_id: ConversationId;
  kind: string;
  channel_state: string;
  team_id: string | null;
  channel_id: string | null;
};

const placeTables = sql`agent_waits w
  JOIN conversation_topics tp ON tp.id = w.topic_id
  JOIN conversations c ON c.id = tp.conversation_id`;

/** Whether the turn (`turnId`) has not ended yet. */
const turnOpen = (turnId: ReturnType<typeof sql>) => sql`EXISTS (
  SELECT 1 FROM conversation_turns t
  WHERE t.id = ${turnId} AND t.state IN ('received', 'running'))`;

type EndedTurn = {
  id: ConversationTurnId;
  created_at: Date | string;
  state: string;
  end_reason: string | null;
};

const endOf = (turn: EndedTurn) =>
  wokenConversationTurn({
    decided: turn.state === "decided",
    endReason: turn.end_reason,
  });

/**
 * The turn the wait last woke, or the one a wait woke that armed this one
 * since: a woken turn may arm a wait of its own beside the one that woke it.
 * The turn that armed one a person armed again after a restart is no part.
 */
async function lastWokenTurn(
  tx: Database,
  wait: TopicWait,
): Promise<EndedTurn | undefined> {
  const [turn] = rowsOf<EndedTurn>(
    await tx.execute(sql`
      SELECT t.id, t.created_at, t.state,
        coalesce(t.end_reason, (SELECT q.outcome ->> 'reason'
          FROM conversation_turn_queue q WHERE q.turn_id = t.id)) AS end_reason
      FROM agent_waits w
      JOIN conversation_turns t ON t.id IN (${lastWoken},
        CASE WHEN w.asker_root IS NULL THEN w.armed_turn_id END)
      WHERE w.id = ${wait.id}::uuid
        AND EXISTS (SELECT 1 FROM inbound_events e
          WHERE e.conversation_turn_id = t.id AND e.target_kind = 'wait')
      ORDER BY t.created_at DESC LIMIT 1`),
  );
  return turn;
}

/** Null for a wait for a reply. */
const repositoryOf = ({ target }: TopicWait) =>
  target.kind === "slack_reply" ? null : target.repositoryId;

/**
 * The first post after the baseline in the thread of `w`, a wait for a reply
 * that is to be read; an older image's row names no author and is skipped.
 */
const firstReply = sql`LATERAL (
  SELECT e.id, e.app_id, e.event_id, e.status, e.received_at, e.author_user_id
  FROM slack_inbound_events e
  WHERE e.conversation_key = w.slack_thread_key
    AND e.from_bot IS NOT TRUE AND e.author_user_id IS NOT NULL
    AND e.received_at > to_timestamp((w.baseline ->> 'since')::float8 / 1000)
  ORDER BY e.received_at, e.id LIMIT 1) e`;

/** Has a wait for a reply take the posts after `at` alone. */
const readRepliesSince = (tx: Database, id: WaitId, at: Date) =>
  tx.execute(sql`
    UPDATE agent_waits SET baseline = ${JSON.stringify(repliesSince(at))}::jsonb
    WHERE id = ${id}::uuid`);

type JudgeInput = Parameters<ThreadWaitWakeStore["judge"]>[0];

const settled = (as: "waiting" | "held" | "ended") =>
  ({ outcome: "settled", as }) as const;

export function createPostgresThreadWaitWakes(
  db: Database,
  parts: { tell: WaitNotices },
): ThreadWaitWakeStore {
  /** Judges the wait for its place: what ends or keeps it, or null to go on. */
  async function placeVerdict(
    tx: Database,
    wait: TopicWait,
    place: Awaited<ReturnType<typeof lockWokenPlace>>,
    seen: Placed,
    input: JudgeInput,
  ): Promise<
    | { end: "place_gone" | "channel_shared" | "asker_gone" }
    | { outcome: "wait"; on: "sharing" | "asker" | "connection" }
    | null
  > {
    if (place.deleted) return { end: "place_gone" };
    // Paused or stopped: judged again once that is lifted.
    const { live } = place;
    if (
      !place.active ||
      place.stopped ||
      input.block === "agent_stopped" ||
      input.block === "no_admin"
    ) {
      return { outcome: "wait", on: "connection" };
    }
    if (live === null) return { end: "place_gone" };
    // A share heard since the caller asked counts too.
    if (live.external_shared || input.sharing === "external") {
      return { end: "channel_shared" };
    }
    if (input.sharing === null) return { outcome: "wait", on: "sharing" };
    if (live.surface_kind === "private_channel" && input.asker !== "member") {
      return input.asker === "not_member"
        ? { end: "asker_gone" }
        : { outcome: "wait", on: "asker" };
    }
    const reaches = await askerReaches(tx, {
      workspaceId: wait.workspaceId,
      agentId: wait.agentId,
      channelId: seen.channel_id ?? "",
      userId: wait.askedBy.id,
      repositoryId: repositoryOf(wait),
    });
    return reaches ? null : { end: "asker_gone" };
  }

  /** The wait whose woken turn ended without waiting again. */
  async function afterWokenTurn(
    tx: Database,
    wait: TopicWait,
    turn: EndedTurn,
    shapes: readonly string[],
    now: Date,
  ): Promise<ThreadWaitJudged> {
    // The wait has it tried again, as another turn.
    await releaseKeptTurnRequest(tx, turn.id);
    const end = endOf(turn);
    if (end === "budget") {
      const held = { reason: "budget", cause: "budget" } as const;
      return settled(await holdWait(tx, wait, held, shapes, parts, now));
    }
    const failed = end === "failed";
    await moveWait(tx, wait.workspaceId, wait.id, {
      to: "waiting",
      nextCheckAt: failed
        ? now
        : new Date(now.getTime() + TURN_NOT_RUN_AGAIN_MS),
      failureShapes: failed
        ? nextFailureShapes(shapes, { kind: "turn_failed" })
        : shapes,
    });
    return settled("waiting");
  }

  /**
   * A wait a stop held, once a person called the agent in its thread at
   * `calledAt`: read anew as things stand now, its failures counted from the
   * start. Replies up to the call were that turn's to read.
   */
  async function goOnAfterStop(
    tx: Database,
    { workspaceId, id, target }: TopicWait,
    calledAt: Date,
    now: Date,
  ): Promise<ThreadWaitJudged> {
    if (target.kind === "slack_reply") {
      await dropOpenEvent(tx, workspaceId, id, "superseded", now);
      await readRepliesSince(tx, id, calledAt);
    }
    await moveWait(tx, workspaceId, id, {
      to: "waiting",
      nextCheckAt: now,
      failureShapes: [],
    });
    return settled("waiting");
  }

  /** A held wait whose reason may have passed: back to waiting, read anew. */
  async function resumeHeld(
    tx: Database,
    wait: TopicWait,
    personAt: Date | null,
    budgetTakes: boolean,
    now: Date,
  ): Promise<ThreadWaitJudged> {
    const { heldAt } = wait;
    if (heldAt === null) throw new Error(`held wait ${wait.id} says not when`);
    if (wait.heldReason === "budget") {
      if (await staysHeldForBudget(tx, wait, budgetTakes, now)) {
        return { outcome: "gone" };
      }
      const resumed = { is: "resumed", from: "budget", heldAt, now } as const;
      await parts.tell(tx, wait, resumed, now);
    } else if (personAt === null || personAt <= heldAt) {
      return { outcome: "gone" };
    }
    await moveWait(tx, wait.workspaceId, wait.id, {
      to: "waiting",
      nextCheckAt: now,
    });
    return settled("waiting");
  }

  /** A wait whose thing happened: wakes the agent, or says why not. */
  async function judgeHappened(
    tx: Database,
    wait: TopicWait,
    seen: Placed,
    place: Awaited<ReturnType<typeof lockWokenPlace>>,
    shapes: readonly string[],
    input: JudgeInput,
    now: Date,
  ): Promise<ThreadWaitJudged> {
    const events = createPostgresInboundEventStore(tx);
    const { open: event } = await events.ofWait(wait.workspaceId, wait.id);
    if (event === null) throw new Error(`wait ${wait.id} has no event`);
    if (!input.repositoryStands) {
      await endWait(tx, wait, "repository_gone", parts, now);
      return settled("ended");
    }
    const woken = await lastWokenTurn(tx, wait);
    const end = woken === undefined ? null : endOf(woken);
    const armedIt = woken?.id === wait.place.armedTurnId;
    // Arming a wait did not finish that turn's work: how it ended counts now.
    const counted =
      armedIt && (end === "done" || end === "failed")
        ? nextFailureShapes(shapes, {
            kind: end === "done" ? "turn_done" : "turn_failed",
          })
        : shapes;
    // One that armed the wait before it was refused has not held it for that.
    const refused =
      woken !== undefined &&
      armedIt &&
      end === "budget" &&
      (wait.heldAt === null || wait.heldAt < new Date(woken.created_at));
    // What a turn that did not run was woken for was counted then.
    const failureShapes =
      end === "budget" || end === "not_run"
        ? counted
        : nextFailureShapes(counted, outcomeSeenIn(event.kind, event.facts));
    const verdict = wakeVerdict({
      now,
      expiresAt: wait.expiresAt,
      place: "open",
      budgetTakesAgentWork: input.block !== "budget_refused",
      refusedBy: refused ? "budget" : null,
      failureShapes,
      turnsFailed: wokenTurnsFailed(counted),
    });
    if (verdict.outcome === "end") throw new Error("judged past its end date");
    if (verdict.outcome === "hold") {
      const { reason } = verdict;
      const held = { reason, cause: refused ? ("budget" as const) : null };
      // The event stays received, to be judged again with the shape it has.
      return settled(await holdWait(tx, wait, held, shapes, parts, now));
    }
    if (input.block === "provider_refused") {
      return { outcome: "wait", on: "connection" };
    }
    if (input.turn === null || place.live === null) {
      return { outcome: "would_wake" };
    }
    const issued = await writeWokenTurn(
      tx,
      { ...seen, workspaceId: wait.workspaceId },
      {
        armedTurnId: wait.place.armedTurnId,
        sources: place.sources,
        live: place.live,
      },
      input.turn,
    );
    await events.settle(wait.workspaceId, event.id, {
      state: "delivered",
      turn: { conversationTurnId: issued.turnId },
      now,
    });
    await moveWait(tx, wait.workspaceId, wait.id, {
      to: "waking",
      now,
      failureShapes,
    });
    return issued;
  }

  const judge = (input: JudgeInput) =>
    db.transaction(async (tx): Promise<ThreadWaitJudged> => {
      const gone = { outcome: "gone" } as const;
      const workspaceId = input.workspaceId as WorkspaceId;
      // Read unlocked, for what the locks are of; the wait's own row is
      // locked last, as whoever arms one locks them.
      const [seen] = rowsOf<Placed & { person_at: Date | string | null }>(
        await tx.execute(sql`
          SELECT w.*, tp.conversation_id, c.kind, c.channel_state, c.team_id,
            c.channel_id,
            ${personPostedAt(sql`w.agent_id`, sql`w.topic_id`)} AS person_at
          FROM ${placeTables}
          WHERE w.id = ${input.waitId}::uuid
            AND w.workspace_id = ${workspaceId}::uuid`),
      );
      if (seen === undefined) return gone;
      const place = await lockWokenPlace(tx, workspaceId, seen);
      const wait = await lockOpenWait(tx, workspaceId, input.waitId);
      if (wait === null || !isTopicWait(wait)) return gone;
      const now = await dbNow(tx);
      const woken =
        wait.state === "waking" ? await lastWokenTurn(tx, wait) : undefined;
      if (wait.state === "waking") {
        if (woken === undefined) {
          throw new Error(`wait ${wait.id} has no woken turn`);
        }
        if (woken.state === "running" || woken.state === "received") {
          return gone;
        }
        if (endOf(woken) === "done") {
          await endWait(tx, wait, "done", parts, now);
          return settled("ended");
        }
      }
      let calledAt: Date | null = null;
      if (heldByStop(wait)) {
        // Before its place is judged: nothing is said of it while it is held.
        if (waitExpired(now, wait.expiresAt)) {
          await endWait(tx, wait, "expired", parts, now);
          return settled("ended");
        }
        calledAt = await calledAfterStopAt(tx, wait, seen.channel_id ?? "");
        if (calledAt === null) return gone;
      }
      const verdict = await placeVerdict(tx, wait, place, seen, input);
      if (verdict !== null) {
        if (!("end" in verdict)) return verdict;
        await endWait(tx, wait, verdict.end, parts, now);
        return settled("ended");
      }
      const personAt =
        seen.person_at === null ? null : new Date(seen.person_at);
      // A person writing starts the count of failures over.
      const shapes =
        personAt !== null && personAt > (wait.wokenAt ?? wait.createdAt)
          ? []
          : wait.failureShapes;
      if (woken !== undefined) {
        return afterWokenTurn(tx, wait, woken, shapes, now);
      }
      if (waitExpired(now, wait.expiresAt)) {
        await endWait(tx, wait, "expired", parts, now);
        return settled("ended");
      }
      if (place.rollout !== "on") return { outcome: "wait", on: "connection" };
      if (calledAt !== null) return goOnAfterStop(tx, wait, calledAt, now);
      if (wait.state === "held") {
        const takes = input.block !== "budget_refused";
        return resumeHeld(tx, wait, personAt, takes, now);
      }
      // Its arming turn first, as that one's reply goes before this turn's.
      if (
        wait.nextCheckAt !== null ||
        place.armedState === "running" ||
        place.armedState === "received"
      ) {
        return gone;
      }
      return judgeHappened(tx, wait, seen, place, shapes, input, now);
    });

  return {
    judge,

    async replies(limit, after) {
      const rows = rowsOf<{
        wait_id: WaitId;
        workspace_id: WorkspaceId;
        agent_id: string;
        reply_id: string;
        team_id: string;
        author_user_id: string;
        installation_id: string | null;
        kind: SlackUserKind | null;
      }>(
        await db.execute(sql`
          SELECT w.id AS wait_id, w.workspace_id, w.agent_id,
            e.id AS reply_id, tp.slack_team_id AS team_id, e.author_user_id,
            i.id AS installation_id, k.kind
          FROM agent_waits w
          JOIN agents a ON a.id = w.agent_id
          JOIN conversation_topics tp ON tp.id = w.topic_id
          JOIN ${firstReply} ON true
          LEFT JOIN slack_installations i ON i.app_id = e.app_id
            AND i.team_id = tp.slack_team_id
          LEFT JOIN slack_people_kinds k ON k.installation_id = i.id
            AND k.slack_user_id = e.author_user_id
          WHERE w.state = 'waiting' AND w.target_kind = 'slack_reply'
            AND w.next_check_at <= now() AND w.expires_at > now()
            AND e.status <> 'received'
            AND a.status = 'active'
            AND NOT ${workspaceStoppedOf(sql`w.workspace_id`)}
            ${
              after === undefined
                ? sql``
                : sql`AND (w.created_at, w.id) > (SELECT p.created_at, p.id
                    FROM agent_waits p WHERE p.id = ${after.waitId}::uuid)`
            }
          ORDER BY w.created_at, w.id
          LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        waitId: row.wait_id,
        workspaceId: row.workspace_id,
        replyId: row.reply_id,
        author: {
          workspaceId: row.workspace_id,
          teamId: row.team_id,
          slackUserId: row.author_user_id,
          kind: row.kind,
          installs:
            row.installation_id === null
              ? []
              : [
                  {
                    installationId: row.installation_id,
                    agentId: row.agent_id,
                  },
                ],
          ask: row.kind === null && row.installation_id !== null,
        },
      }));
    },

    takeReply: ({ workspaceId, waitId, replyId }, author) =>
      db.transaction(async (tx) => {
        const wait = await lockOpenWait(tx, workspaceId, waitId);
        const now = await dbNow(tx);
        if (
          wait === null ||
          !isTopicWait(wait) ||
          wait.state !== "waiting" ||
          wait.nextCheckAt === null ||
          wait.nextCheckAt > now
        ) {
          return "gone";
        }
        // Armed again since it was read: another reply is its first then.
        const [reply] = rowsOf<{
          app_id: string;
          event_id: string;
          received_ms: number;
        }>(
          await tx.execute(sql`
            SELECT e.app_id, e.event_id,
              ceil(extract(epoch FROM e.received_at) * 1000)::float8
                AS received_ms
            FROM agent_waits w JOIN ${firstReply} ON true
            WHERE w.id = ${wait.id}::uuid AND e.id = ${replyId}::uuid`),
        );
        if (reply === undefined) return "gone";
        const person = author === "member";
        const became = person
          ? await repliesBecame(
              tx,
              wait.place.topicId,
              new Date(wait.baseline.since ?? 0),
            )
          : null;
        if (became === "open") return "later";
        const events = createPostgresInboundEventStore(tx);
        const { ended } = await events.ofWait(workspaceId, wait.id);
        const event = await events.record({
          id: randomUUID(),
          workspaceId,
          agentId: wait.agentId,
          source: "slack",
          kind: "slack_reply",
          dedupeKey: inboundDedupeKey({
            source: "slack",
            armNumber: ended,
            appId: reply.app_id,
            eventId: reply.event_id,
          }),
          target: { kind: "wait", id: wait.id },
          originRef: replyId,
          facts: {},
          now,
        });
        if (event === null) throw new Error(`wait ${wait.id}: event refused`);
        const drop = (reason: InboundDropReason) =>
          events.settle(workspaceId, event.id, {
            state: "dropped",
            reason,
            now,
          });
        if (!person) {
          await drop("not_a_person");
          await readRepliesSince(tx, wait.id, new Date(reply.received_ms));
          return "not_a_person";
        }
        if (became === "turn") {
          await drop("already_a_turn");
          await endWait(tx, wait, "done", parts, now);
          return "already_a_turn";
        }
        await tx.execute(sql`
          UPDATE agent_waits SET next_check_at = NULL
          WHERE id = ${wait.id}::uuid`);
        return "taken";
      }),

    async due(limit, after) {
      const now = timestamp(await dbNow(db));
      const rows = rowsOf<
        Placed &
          BoundRow & {
            agent_id: AgentId;
            note_handed: string | null;
            event_id: string | null;
            event_kind: InboundEvent["kind"] | null;
            event_facts: InboundEvent["facts"] | null;
          }
      >(
        await db.execute(sql`
          SELECT w.*, tp.conversation_id, c.kind, c.channel_state, c.team_id,
            c.channel_id, b.*, ${leftForLaterTurns(sql`w.note`)} AS note_handed,
            ev.id AS event_id, ev.kind AS event_kind, ev.facts AS event_facts
          FROM ${placeTables}
          JOIN agents a ON a.id = w.agent_id
          JOIN conversation_turns ct ON ct.id = w.armed_turn_id
          LEFT JOIN ${bindingInChannel(sql`w.agent_id`)}
          LEFT JOIN inbound_events ev ON ev.target_id = w.id
            AND ev.state = 'received'
          WHERE w.state <> 'ended'
            AND ((${waitHeldByStop} AND w.expires_at <= ${now})
              OR (a.status = 'active'
                AND NOT ${workspaceStoppedOf(sql`w.workspace_id`)}
                AND CASE w.state
                  WHEN 'waking' THEN NOT ${turnOpen(lastWoken)}
                  ELSE w.expires_at <= ${now} OR CASE
                    WHEN w.state = 'waiting' THEN w.next_check_at IS NULL
                      AND ct.state NOT IN ('received', 'running')
                    WHEN w.held_reason = 'budget' THEN w.next_check_at <= ${now}
                    WHEN w.held_reason = 'emergency_stopped'
                      THEN ${threadCalledSinceStop()}
                    ELSE ${personPostedAt(sql`w.agent_id`, sql`w.topic_id`)} > w.held_at
                  END
                END))
            ${
              after === undefined
                ? sql``
                : sql`AND (w.created_at, w.id) > (SELECT p.created_at, p.id
                    FROM agent_waits p WHERE p.id = ${after.waitId}::uuid)`
            }
          ORDER BY w.created_at, w.id
          LIMIT ${limit}`),
      );
      const at = Date.now();
      return rows.flatMap((row): DueThreadWait[] => {
        const wait = recordOf(row);
        if (!isTopicWait(wait)) return [];
        const repositoryId = repositoryOf(wait);
        return [
          {
            ...boundOf(row),
            waitId: wait.id as WaitId,
            repositoryId,
            followUp: {
              // Each event wakes one turn in the thread's line.
              id: row.event_id ?? wait.id,
              workspaceId: wait.workspaceId,
              agentId: wait.agentId,
              conversationId: row.conversation_id,
              topicId: row.topic_id,
              askedBy: wait.askedBy,
              dueAt: at,
            },
            text:
              row.event_kind === null || row.event_facts === null
                ? ""
                : waitTurnInput(
                    {
                      repositoryId,
                      note: row.note_handed,
                      createdAt: wait.createdAt,
                    },
                    { kind: row.event_kind, facts: row.event_facts },
                    "conversation",
                  ),
          },
        ];
      });
    },
  };
}
