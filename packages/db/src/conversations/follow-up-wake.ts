import type {
  BindingListen,
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import {
  type DueFollowUp,
  type FollowUpDropReason,
  type FollowUpLine,
  type FollowUpRecord,
  type FollowUpStore,
  type FollowUpTryRead,
  type FollowUpWake,
  type FollowUpWakeInput,
  placeSource,
  type StoredSourceSet,
  sameSource,
  sourceSetOf,
  storedSourceSet,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { conversationTurnPermits, conversationTurns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { heardListen } from "../surface/index.ts";
import {
  insertTurnPermitIn,
  shareAgentRow,
} from "./conversation-call-store.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { conversationTurnHoldsPlace } from "./turn-sources.ts";

// How a due follow-up wakes: the one place its conditions are judged, and
// the writes that end one with no turn (a deleted post, a closed app).

/**
 * Whether a follow-up woke the turn, in SQL: the turn it names, or a try of
 * it in the thread's line that a later try took its place on the row.
 */
export const wokenByFollowUp = (turnId: SQL) => sql`(EXISTS (
    SELECT 1 FROM conversation_follow_ups woke
    WHERE woke.woken_turn_id = ${turnId})
  OR EXISTS (
    SELECT 1 FROM conversation_turn_queue tried
    JOIN conversation_follow_ups woke ON woke.id = tried.input_id
    WHERE tried.turn_id = ${turnId}))`;

/**
 * The post the follow-up that woke the turn rests on, as a SQL value: what a
 * proposal of the woken turn is made from. Null for a turn none woke.
 */
export const followUpSourceOfTurn = (turnId: SQL) => sql<string | null>`(
  SELECT woke.source_ts FROM conversation_follow_ups woke
  WHERE woke.woken_turn_id = ${turnId})`;

const dropped = (reason: FollowUpDropReason) =>
  sql`state = 'dropped', note = NULL, ended_at = now(), end_reason = ${reason}`;

/**
 * Drops the pending follow-ups that rest on a post Slack deleted: the post
 * their arming turn answered, or one it read. In the mark's transaction.
 */
export async function dropFollowUpsOfSource(
  tx: Database,
  mark: { workspaceId: string; teamId: string; channelId: string; ts: string },
): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_follow_ups f SET ${dropped("source_deleted")}
    WHERE f.state = 'pending' AND f.workspace_id = ${mark.workspaceId}::uuid
      AND EXISTS (SELECT 1 FROM conversations c
        WHERE c.id = f.conversation_id AND c.team_id = ${mark.teamId}
          AND c.channel_id = ${mark.channelId})
      AND (f.source_ts = ${mark.ts} OR EXISTS (
        SELECT 1 FROM conversation_turns ct
        WHERE ct.id = f.armed_turn_id AND ct.sources IS NOT NULL
          AND ${conversationTurnHoldsPlace(mark)}))`);
}

/**
 * Drops an agent's pending follow-ups once its Slack app is closed: no
 * channel is left to wake in, and their notes go now, not at their time.
 */
export async function dropFollowUpsOfAgent(
  tx: Database,
  agent: { workspaceId: string; agentId: string },
): Promise<number> {
  return rowsOf(
    await tx.execute(sql`
      UPDATE conversation_follow_ups SET ${dropped("channel_unreachable")}
      WHERE state = 'pending' AND workspace_id = ${agent.workspaceId}::uuid
        AND agent_id = ${agent.agentId}::uuid
      RETURNING id`),
  ).length;
}

type Seen = {
  agent_id: string;
  conversation_id: ConversationId;
  topic_id: ConversationTopicId;
  armed_turn_id: string;
  source_ts: string;
  kind: string;
  channel_state: string;
  team_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
};

type Binding = {
  installation_id: string;
  listen: BindingListen;
  live: boolean;
  status: string;
  mode: string;
  surface_kind: string | null;
  membership: string | null;
  external_shared: boolean;
  stopped: boolean;
  install: string;
};

function wake(db: Database, input: FollowUpWakeInput): Promise<FollowUpWake> {
  return db.transaction(async (tx): Promise<FollowUpWake> => {
    // Read unlocked, for what the locks below are of. Its own row is locked
    // last and judged again there: a deleted post's mark and a closing app
    // hold theirs before they reach a follow-up.
    const [seen] = rowsOf<Seen>(
      await tx.execute(sql`
        SELECT f.agent_id, f.conversation_id, f.topic_id, f.armed_turn_id,
          f.source_ts, c.kind, c.channel_state, c.team_id, c.channel_id,
          tp.slack_thread_ts AS thread_ts
        FROM conversation_follow_ups f
        JOIN conversations c ON c.id = f.conversation_id
        JOIN conversation_topics tp ON tp.id = f.topic_id
        WHERE f.id = ${input.id}::uuid
          AND f.workspace_id = ${input.workspaceId}::uuid
          AND f.state = 'pending' AND f.due_at <= now()`),
    );
    if (seen === undefined) return { outcome: "gone" };
    // As the agent's own turn of a judgment takes them: the agent's row,
    // the posts' marks, the channel's binding.
    const { stopped } = await shareAgentRow(tx, seen.agent_id);
    const [armed] = rowsOf<{ state: string; sources: StoredSourceSet | null }>(
      await tx.execute(sql`
        SELECT state, sources FROM conversation_turns
        WHERE id = ${seen.armed_turn_id}::uuid`),
    );
    // What the woken turn starts from: all its arming turn read, and the
    // post that turn answered.
    const read = sourceSetOf(armed?.sources ?? null);
    const answered =
      seen.team_id === null || seen.channel_id === null
        ? null
        : placeSource({
            teamId: seen.team_id,
            channelId: seen.channel_id,
            ts: seen.source_ts,
          });
    const sources = storedSourceSet({
      ...read,
      direct:
        answered === null ||
        read.direct.some((key) => sameSource(key, answered))
          ? read.direct
          : [...read.direct, answered],
    });
    const deleted = await lockedDeletedSource(tx, {
      workspaceId: input.workspaceId,
      sessionId: null,
      sources,
      throughTurn: null,
    });
    const [agent] = rowsOf<{ status: string; rollout: string }>(
      await tx.execute(sql`
        SELECT status, conversation_rollout AS rollout FROM agents
        WHERE id = ${seen.agent_id}::uuid
          AND workspace_id = ${input.workspaceId}::uuid`),
    );
    // The channel's bindings of the agent, held as an admin's change of one
    // waits: the live one, and one a stop still holds.
    const bindings = rowsOf<Binding>(
      await tx.execute(sql`
        SELECT b.installation_id, ${heardListen("b")} AS listen,
          b.revoked_at IS NULL AS live,
          b.status,
          b.mode, b.surface_kind, b.membership, b.external_shared,
          b.emergency_stopped_at IS NOT NULL AS stopped, i.status AS install
        FROM surface_bindings b
        JOIN slack_installations i ON i.id = b.installation_id
        WHERE b.agent_id = ${seen.agent_id}::uuid AND b.surface = 'slack'
          AND b.external_surface_id = ${seen.channel_id}
          AND i.team_id = ${seen.team_id}
          AND (b.revoked_at IS NULL OR b.emergency_stopped_at IS NOT NULL)
        ORDER BY b.id
        FOR SHARE OF b`),
    );
    const [mine] = rowsOf<{ woken_turn_id: ConversationTurnId | null }>(
      await tx.execute(sql`
        SELECT woken_turn_id FROM conversation_follow_ups
        WHERE id = ${input.id}::uuid AND state = 'pending'
          AND due_at <= now()
        FOR UPDATE`),
    );
    if (mine === undefined) return { outcome: "gone" };
    // A turn written for it and not queued is its writer's while that
    // writer's claim holds; past it the writer is gone.
    const [unqueued] =
      mine.woken_turn_id === null
        ? []
        : rowsOf<{ held: boolean | null }>(
            await tx.execute(sql`
              SELECT t.slack_status_claimed_at >=
                now() - ${input.claimMs} * interval '1 millisecond' AS held
              FROM conversation_turns t
              WHERE t.id = ${mine.woken_turn_id}::uuid AND t.state = 'running'
                AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
                  WHERE q.turn_id = t.id)`),
          );
    if (unqueued?.held === true) return { outcome: "wait", on: "writer" };

    const drop = async (
      reason: FollowUpDropReason,
      line: FollowUpLine | null = null,
    ): Promise<FollowUpWake> => {
      if (!input.dryRun) {
        await tx.execute(sql`
          UPDATE conversation_follow_ups SET ${dropped(reason)}
          WHERE id = ${input.id}::uuid`);
      }
      return { outcome: "dropped", reason, line };
    };
    // What may yet change is waited for while the follow-up is in time.
    const waitOr = (
      on: "arming_turn" | "asker",
      reason: FollowUpDropReason,
    ): Promise<FollowUpWake> | FollowUpWake =>
      input.late ? drop(reason) : { outcome: "wait", on };

    // It lives only once its arming turn ended with a decision.
    if (armed?.state === "running" || armed?.state === "received") {
      return waitOr("arming_turn", "arming_turn_unfinished");
    }
    if (armed?.state !== "decided") return drop("arming_turn_unfinished");
    if (deleted !== null) return drop("source_deleted");
    // `stopped`: an emergency stop of the agent or of its whole workspace.
    if (
      agent?.status !== "active" ||
      stopped ||
      input.block === "agent_stopped"
    ) {
      return drop("agent_stopped");
    }
    if (bindings.some((binding) => binding.stopped)) {
      return drop("agent_stopped");
    }
    if (input.block === "no_admin") return drop("no_admin");
    const live = bindings.find((binding) => binding.live);
    if (
      seen.kind !== "channel" ||
      seen.channel_state !== "active" ||
      live === undefined ||
      live.status !== "ready" ||
      live.mode !== "on" ||
      live.install === "revoked" ||
      (live.membership !== null && live.membership !== "joined") ||
      live.external_shared
    ) {
      return drop("channel_unreachable");
    }
    // A private channel's wakes for one who is in it now, and never on a
    // guess: a caller that asked no one wakes none there.
    if (live.surface_kind === "private_channel" && input.asker !== "member") {
      return input.asker === "not_member"
        ? drop("channel_unreachable")
        : waitOr("asker", "channel_unreachable");
    }
    if (agent.rollout !== "on") return drop("conversation_off");
    if (input.block === "budget_refused") return drop("budget_refused");
    if (input.late) {
      return drop(
        "server_down",
        seen.channel_id === null || !seen.thread_ts
          ? null
          : {
              installationId: live.installation_id,
              channelId: seen.channel_id,
              threadTs: seen.thread_ts,
            },
      );
    }
    const { turn } = input;
    if (input.dryRun || turn === null) return { outcome: "would_wake" };

    if (unqueued !== undefined && mine.woken_turn_id !== null) {
      // Taken over: the same turn under this writer's permit and claim, so
      // the token its writer minted opens nothing.
      const turnId = mine.woken_turn_id;
      await tx
        .update(conversationTurns)
        .set({ releaseId: turn.releaseId, slackStatusClaimedAt: sql`now()` })
        .where(eq(conversationTurns.id, turnId));
      const [permit] = await tx
        .update(conversationTurnPermits)
        .set({
          tokenHash: turn.tokenHash,
          connectionId: turn.connectionId,
          model: turn.model,
          maxTokens: turn.maxTokens,
          maxRequestBytes: turn.maxRequestBytes,
          expiresAt: fromDbNow(turn.ttlMs),
        })
        .where(eq(conversationTurnPermits.turnId, turnId))
        .returning({ expiresAt: conversationTurnPermits.expiresAt });
      if (!permit) throw new Error("turn permit row missing on take-over");
      return {
        outcome: "issued",
        turnId,
        expiresAt: permit.expiresAt,
        place: "channel",
        listen: live.listen,
      };
    }
    const scope = {
      workspaceId: input.workspaceId,
      agentId: seen.agent_id,
      conversationId: seen.conversation_id,
      topicId: seen.topic_id,
    };
    await tx.insert(conversationTurns).values({
      id: turn.turnId,
      ...scope,
      origin: "m2",
      state: "running",
      // No one asks now: the agent's own turn, charged as root none.
      requesterKind: "agent",
      requesterId: seen.agent_id,
      sources,
      releaseId: turn.releaseId,
      slackInstallationId: live.installation_id,
      // Its writer's until queued: no pass ends it in between.
      slackStatusClaimedAt: sql`now()`,
    });
    await tx.execute(sql`
      UPDATE conversation_follow_ups SET woken_turn_id = ${turn.turnId}::uuid
      WHERE id = ${input.id}::uuid`);
    const issued = await insertTurnPermitIn(
      tx,
      { ...turn, ...scope },
      { kind: "none" },
    );
    if (issued.outcome !== "issued") {
      throw new Error(`follow-up turn permit not written: ${issued.outcome}`);
    }
    return {
      outcome: "issued",
      turnId: turn.turnId,
      expiresAt: issued.expiresAt,
      place: issued.place,
      listen: live.listen,
    };
  });
}

/** The store's half that wakes: `recordOf` reads a follow-up's row. */
export function followUpWakes<Row>(
  db: Database,
  recordOf: (row: Row) => FollowUpRecord,
): Pick<FollowUpStore, "due" | "tryOf" | "wakeAtomic" | "wokenAtomic"> {
  return {
    async due(limit, after) {
      // By the millisecond a record keeps of its time, so a page's last
      // record says where the next begins.
      const from =
        after === undefined
          ? sql``
          : sql`AND (date_trunc('milliseconds', f.due_at), f.id) > (
              timestamptz 'epoch' + ${after.dueAt} * interval '1 millisecond',
              ${after.id}::uuid)`;
      const rows = rowsOf<
        Row & {
          channel_id: string | null;
          binding_installation_id: string | null;
          binding_private: boolean | null;
        }
      >(
        await db.execute(sql`
          SELECT f.*, c.channel_id,
            b.installation_id AS binding_installation_id,
            b.private AS binding_private
          FROM conversation_follow_ups f
          JOIN conversations c ON c.id = f.conversation_id
          LEFT JOIN LATERAL (
            SELECT b.installation_id,
              b.surface_kind = 'private_channel' AS private
            FROM surface_bindings b
            JOIN slack_installations i ON i.id = b.installation_id
            WHERE b.agent_id = f.agent_id AND b.surface = 'slack'
              AND b.external_surface_id = c.channel_id
              AND i.team_id = c.team_id AND b.revoked_at IS NULL
            ORDER BY b.id
            LIMIT 1) b ON true
          WHERE f.state = 'pending' AND f.due_at <= now() ${from}
          ORDER BY date_trunc('milliseconds', f.due_at), f.id
          LIMIT ${limit}`),
      );
      return rows.map(
        (row): DueFollowUp => ({
          followUp: recordOf(row),
          channelId: row.channel_id,
          binding:
            row.binding_installation_id === null
              ? null
              : {
                  installationId: row.binding_installation_id,
                  private: row.binding_private === true,
                },
        }),
      );
    },

    async tryOf(id) {
      const [row] = rowsOf<{
        turn_id: ConversationTurnId;
        attempt: number;
        queue_state: string;
        state: string;
        end_reason: string | null;
      }>(
        await db.execute(sql`
          SELECT q.turn_id::text AS turn_id, q.attempt, q.state AS queue_state,
            t.state,
            CASE WHEN t.state = 'voided_by_delete' THEN 'voided_by_delete'
              ELSE coalesce(t.end_reason, q.outcome->>'reason') END AS end_reason
          FROM conversation_turn_queue q
          JOIN conversation_turns t ON t.id = q.turn_id
          WHERE q.input_id = ${id}::uuid
          ORDER BY q.attempt DESC
          LIMIT 1`),
      );
      if (row === undefined) return null;
      const state: FollowUpTryRead["state"] =
        row.state === "decided"
          ? "decided"
          : row.state === "running" || row.state === "received"
            ? "running"
            : "no_decision";
      return {
        turnId: row.turn_id,
        attempt: Number(row.attempt),
        state,
        // Waiting there, or out to a runtime: either way the line holds it.
        queued: row.queue_state === "queued" || row.queue_state === "leased",
        endReason: row.end_reason,
      };
    },

    wakeAtomic: (input) => wake(db, input),

    async wokenAtomic(input) {
      const woken = rowsOf(
        await db.execute(sql`
          UPDATE conversation_follow_ups
          SET state = 'woken', note = NULL, ended_at = now(),
            woken_turn_id = ${input.turnId}::uuid
          WHERE id = ${input.id}::uuid AND state = 'pending'
          RETURNING id`),
      );
      return woken.length > 0;
    },
  };
}
