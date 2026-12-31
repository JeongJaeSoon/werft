import {
  type ConversationId,
  type LookAroundItem,
  type LookAroundSource,
  type LookAroundTargetKey,
  type LookAroundTargetState,
  type LookAroundWithdrawnReason,
  parseSessionId,
  type SurfaceChannelKind,
  type TaskProposalId,
  type TaskProposalState,
} from "@werft-ai/contracts";
import {
  type ConversationTaskDraft,
  EMPTY_SOURCE_SET,
  LOOK_AROUND_CHANNEL_SHARED_CODE,
  LOOK_AROUND_SHARING_UNCONFIRMED_CODE,
  type LookAroundProposalStore,
  lookAroundProposalSkip,
  lookAroundTargetKey,
  OUTSIDERS_PRESENT_CODE,
  OUTSIDERS_UNCONFIRMED_CODE,
  placeSource,
  type SourceSet,
  type StartableTaskProposal,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
  type TaskProposalStore,
  targetItemOf,
  type WerftMcpCall,
  withDirectSources,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { madeBy } from "../deletion-records.ts";
import {
  causeIsLookAround,
  causeOfTurn,
  routineOfTurn,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  lookAroundKeptFrom,
  noteUnreadTarget,
  routineNameShownTo,
} from "../routines/index.ts";
import {
  agentReleases,
  agents,
  routines,
  sessions,
  slackInstallations,
  turns,
} from "../schema.ts";
import { UNPOSTED_REASONS_SQL } from "../schema-shared.ts";
import {
  closedTaskReasonOf,
  latestTurnSources,
  updateWorkClosedToGuests,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { postInHidden, proposalOfHidden } from "./hidden-conversations.ts";
import {
  homeOf,
  keptFromGuests,
  liveHome,
  lookAroundChannel,
  lookedAtChannels,
} from "./look-around-channels.ts";
import { itemProposedIn } from "./open-proposals-here.ts";
import { lockSlackSourceMark } from "./source-mark-lock.ts";

// The places an item of each kind is found in.
const ITEM_SOURCES: Record<
  LookAroundItem["kind"],
  readonly LookAroundSource["kind"][]
> = {
  issue: ["issues", "code"],
  pull_request: ["issues", "code"],
  workflow: ["ci"],
  task: ["past_tasks"],
  connector_item: ["connector"],
  message: ["channel"],
};

async function agentOfSession(db: Database, sessionId: string) {
  const [agent] = await db
    .select({ workspaceId: agents.workspaceId, agentId: agents.id })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return agent;
}

/** Whether the session's first turn is a run of its agent's look-around routine. */
async function openedByLookAround(db: Database, { sessionId }: WerftMcpCall) {
  const session = await agentOfSession(db, sessionId);
  if (session === undefined) return false;
  const cause = await causeOfTurn(db, { sessionId, turn: { sequence: 1 } });
  return causeIsLookAround(db, cause, session.agentId);
}

/**
 * The look-around run the call's attempt is running a turn of, read from its
 * grant alone: the session's agent and its workspace, the routine the running
 * turn's cause names (one of that agent's look-around routines, in that
 * workspace), and its run. Null for any other turn, and between turns.
 */
async function lookAroundRunOf(db: Database, call: WerftMcpCall) {
  const session = await agentOfSession(db, call.sessionId);
  if (session === undefined) return null;
  const [running] = await db
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, call.sessionId),
        eq(turns.attemptId, call.attemptId),
        eq(turns.status, "running"),
      ),
    )
    .limit(1);
  if (running === undefined) return null;
  const cause = await causeOfTurn(db, {
    sessionId: call.sessionId,
    turn: { sequence: running.sequence },
  });
  if (!(await causeIsLookAround(db, cause, session.agentId))) return null;
  const run = await routineOfTurn(db, {
    sessionId: call.sessionId,
    agentId: session.agentId,
    cause,
  });
  if (run.routine_run_id === undefined) return null;
  const [routine] = await db
    .select({ sources: routines.sources, teamId: slackInstallations.teamId })
    .from(routines)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, routines.installationId),
    )
    .where(
      and(
        eq(routines.id, run.routine_id),
        eq(routines.workspaceId, session.workspaceId),
        eq(routines.agentId, session.agentId),
        eq(routines.kind, "look_around"),
      ),
    )
    .limit(1);
  if (routine === undefined) return null;
  return {
    workspaceId: session.workspaceId,
    agentId: session.agentId,
    routineId: run.routine_id,
    runId: run.routine_run_id,
    teamId: routine.teamId,
    sources: routine.sources ?? [],
  };
}

/** Withdraws the open look-around proposal, if `where` holds of it too. */
async function withdrawForTargetWhere(
  db: Database,
  input: { proposalId: TaskProposalId; reason: LookAroundWithdrawnReason },
  where: SQL,
): Promise<boolean> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE task_proposals p SET state = 'withdrawn', ended_at = now(),
        withdrawn_reason = ${input.reason}
      FROM routine_runs rr
      WHERE p.id = ${input.proposalId}::uuid AND p.source_kind = 'look_around'
        AND p.state = 'open' AND rr.id = p.routine_run_id AND ${where}
      RETURNING p.id`),
  );
  return rows.length > 0;
}

/** Withdraws the agent's open look-around proposal for its target. */
export function withdrawLookAroundForTarget(
  db: Database,
  input: Parameters<TaskProposalStore["withdrawForTarget"]>[0],
): Promise<boolean> {
  return withdrawForTargetWhere(
    db,
    input,
    sql`p.agent_id = ${input.agentId}::uuid`,
  );
}

/**
 * A look-around proposal's target as a press of its [Start] reads it again:
 * its routine's places now, and its state when proposed. Null for none of
 * the agent's.
 */
export async function lookAroundTargetOf(
  db: Database,
  input: { proposalId: TaskProposalId; agentId: string },
): Promise<{
  scope: { workspaceId: string; agentId: string; sources: LookAroundSource[] };
  target: LookAroundTargetKey;
  proposedState: LookAroundTargetState | null;
} | null> {
  const [row] = rowsOf<{
    workspace_id: string;
    agent_id: string;
    sources: LookAroundSource[] | null;
    target_key: LookAroundTargetKey;
    target_state: LookAroundTargetState | null;
  }>(
    await db.execute(sql`
      SELECT p.workspace_id, p.agent_id, r.sources, p.target_key,
        p.target_state
      FROM task_proposals p
      JOIN routine_runs rr ON rr.id = p.routine_run_id
      JOIN routines r ON r.id = rr.routine_id
        AND r.workspace_id = p.workspace_id AND r.agent_id = p.agent_id
      WHERE p.id = ${input.proposalId}::uuid
        AND p.agent_id = ${input.agentId}::uuid
        AND p.source_kind = 'look_around'`),
  );
  if (row === undefined) return null;
  return {
    scope: {
      workspaceId: row.workspace_id,
      agentId: row.agent_id,
      sources: row.sources ?? [],
    },
    target: row.target_key,
    proposedState: row.target_state,
  };
}

/** Whether `taskId` is a task (a session) of the agent, in its workspace. */
export async function lookAroundTaskSeen(
  db: Database,
  workspaceId: string,
  agentId: string,
  taskId: string,
): Promise<boolean> {
  const [seen] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(
      and(
        eq(sessions.id, taskId),
        eq(agents.id, agentId),
        eq(agents.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  return seen !== undefined;
}

/**
 * A look-around run's proposals, one row each in `task_proposals` and
 * nothing else: no post, no other table. `openForMs`: how long a proposal
 * opened now stays open, as the installation says.
 */
export function createPostgresLookAroundProposals(
  db: Database,
  options: { openForMs: () => Promise<number> },
): LookAroundProposalStore {
  return {
    openedByLookAround: (call) => openedByLookAround(db, call),
    lookAroundRun: (call) => lookAroundRunOf(db, call),

    targetsDue: async (routine, input) =>
      rowsOf<{
        id: TaskProposalId;
        target_key: LookAroundTargetKey;
        target_state: LookAroundTargetState | null;
      }>(
        await db.execute(sql`
          WITH due AS (
            SELECT p.id FROM task_proposals p
            JOIN routine_runs rr ON rr.id = p.routine_run_id
            WHERE rr.routine_id = ${routine.routineId}::uuid
              AND p.workspace_id = ${routine.workspaceId}::uuid
              AND p.source_kind = 'look_around' AND p.state = 'open'
              AND p.id <> ${input.except}::uuid
            ORDER BY p.target_checked_at NULLS FIRST, p.opened_at, p.id
            LIMIT ${input.limit}
            FOR UPDATE OF p SKIP LOCKED)
          UPDATE task_proposals p SET target_checked_at = now()
          FROM due WHERE p.id = due.id
          RETURNING p.id, p.target_key, p.target_state`),
      ).map((row) => ({
        proposalId: row.id,
        target: row.target_key,
        proposedState: row.target_state,
      })),

    withdrawForTarget: (routine, input) =>
      withdrawForTargetWhere(
        db,
        input,
        sql`p.workspace_id = ${routine.workspaceId}::uuid
          AND rr.routine_id = ${routine.routineId}::uuid`,
      ),

    propose: async (call, input) => {
      const openForMs = await options.openForMs();
      return db.transaction(async (tx) => {
        const run = await lookAroundRunOf(tx, call);
        if (run === null) {
          return { outcome: "refused", reason: "not_look_around" };
        }
        const source = run.sources.find((s) => s.id === input.sourceId);
        if (source === undefined) {
          return { outcome: "refused", reason: "unknown_source" };
        }
        if (!ITEM_SOURCES[input.item.kind].includes(source.kind)) {
          return { outcome: "refused", reason: "item_not_of_source" };
        }
        const post =
          source.kind === "channel" && input.item.kind === "message"
            ? {
                workspaceId: run.workspaceId,
                teamId: run.teamId,
                channelId: source.channelId,
                ts: input.item.ts,
              }
            : null;
        const target = lookAroundTargetKey(source.id, input.item);
        // Two calls about one target judge it in turn.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`task_proposals:${run.agentId}:${target}`}, 0))`,
        );
        if (post !== null) {
          // A deletion of the post marks it under this lock, then withdraws
          // what rests on it: it is seen here, or it sees this row.
          await tx.execute(lockSlackSourceMark(post));
          const gone = rowsOf(
            await tx.execute(sql`
              SELECT 1 FROM deleted_sources
              WHERE (workspace_id, team_id, channel_id, ts) =
                (${post.workspaceId}::uuid, ${post.teamId}, ${post.channelId},
                 ${post.ts})
              UNION ALL SELECT 1 WHERE ${postInHidden({
                workspaceId: sql`${post.workspaceId}::uuid`,
                teamId: sql`${post.teamId}`,
                channelId: sql`${post.channelId}`,
                ts: sql`${post.ts}`,
                agentId: sql`${run.agentId}::uuid`,
              })}`),
          );
          if (gone.length > 0) {
            return { outcome: "refused", reason: "item_gone" };
          }
        }
        const rows = rowsOf<{
          target_key: LookAroundTargetKey;
          state: TaskProposalState;
          expires_at: Date | string;
          started_at: Date | string | null;
          undated_changes: string | null;
          open_work: boolean;
          now: Date | string;
        }>(
          // A press whose task never opened started nothing.
          await tx.execute(sql`
            SELECT p.target_key, p.state, p.expires_at, p.undated_changes,
              CASE WHEN p.started_session_id IS NOT NULL
                THEN p.started_at END AS started_at,
              p.started_session_id IS NOT NULL
                AND ${closedTaskReasonOf(sql`p.started_session_id`)} IS NULL
                AS open_work,
              n.now
            FROM (SELECT now() AS now) n
            LEFT JOIN task_proposals p
              ON p.workspace_id = ${run.workspaceId}::uuid
              AND p.agent_id = ${run.agentId}::uuid
              AND p.target_key = ${target}`),
        );
        const now = new Date(rows[0]?.now ?? Date.now()).getTime();
        const reason = lookAroundProposalSkip({
          target,
          // One read as later than now is taken as now.
          change: { ...input.change, at: Math.min(input.change.at, now) },
          now,
          proposals: rows.flatMap((row) =>
            row.target_key === null
              ? []
              : [
                  {
                    target: row.target_key,
                    state: row.state,
                    expiresAt: new Date(row.expires_at).getTime(),
                    startedAt:
                      row.started_at === null
                        ? null
                        : new Date(row.started_at).getTime(),
                    undated: row.undated_changes,
                  },
                ],
          ),
          openWork: rows
            .filter((row) => row.open_work)
            .map((row) => ({ target: row.target_key })),
        });
        if (reason === "change_unread") {
          await noteUnreadTarget(tx, run.runId, target);
        }
        if (reason !== null) return { outcome: "skipped", reason };
        const item = targetItemOf(target, [source]);
        const [place] = rowsOf<{ channel_id: string }>(
          await tx.execute(sql`
            SELECT CASE WHEN ${keptFromGuests()}
              THEN ${homeOf()} ELSE r.channel_id END AS channel_id
            FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
            WHERE rr.id = ${run.runId}::uuid`),
        );
        if (
          item !== null &&
          place?.channel_id != null &&
          (await itemProposedIn(
            tx,
            {
              agentId: run.agentId,
              teamId: run.teamId,
              channelId: place.channel_id,
            },
            { item },
          ))
        ) {
          return { outcome: "skipped", reason: "open_proposal" };
        }
        const [opened] = rowsOf<{ expires_at: Date | string }>(
          await tx.execute(sql`
            INSERT INTO task_proposals (
              id, workspace_id, agent_id, source_kind, routine_run_id,
              target_key, target_state, undated_changes, importance, draft,
              state, opened_at, expires_at
            ) VALUES (
              ${input.proposalId}::uuid, ${run.workspaceId}::uuid,
              ${run.agentId}::uuid, 'look_around', ${run.runId}::uuid,
              ${target}, ${input.targetState}, ${input.change.undated},
              ${input.importance},
              ${JSON.stringify(input.draft)}::jsonb, 'open',
              now(), now() + ${openForMs} * interval '1 millisecond'
            )
            RETURNING expires_at`),
        );
        if (opened === undefined) throw new Error("task proposal not written");
        // As a thread's proposal keeps its own: its deletion withdraws it.
        if (post !== null) {
          await tx.execute(sql`
            INSERT INTO task_proposal_sources (
              proposal_id, workspace_id, team_id, channel_id, ts
            ) VALUES (${input.proposalId}::uuid, ${run.workspaceId}::uuid,
              ${post.teamId}, ${post.channelId}, ${post.ts})`);
        }
        return { outcome: "opened", expiresAt: new Date(opened.expires_at) };
      });
    },
  };
}

/**
 * Withdraws the open proposals whose card, or the post it was to go under,
 * did not go up: nobody saw them, and an open one would keep a later run from
 * proposing the same thing. So is one for the agent's home channel while there
 * is none to post in, and one kept from where it would go
 * (`lookAroundKeptFrom`). One for its routine's own channel held back for who
 * shares it stays, as does any whose send may have reached Slack:
 * `missing_ts` is one Slack took without naming its post.
 */
export async function withdrawUnpostedLookArounds(db: Database): Promise<void> {
  await db.execute(sql`
    UPDATE task_proposals p SET state = 'withdrawn', ended_at = now(),
      withdrawn_reason = CASE
        WHEN o.status = 'voided_by_delete' THEN 'target_gone'
        WHEN o.error_code IN (${LOOK_AROUND_CHANNEL_SHARED_CODE},
          ${OUTSIDERS_PRESENT_CODE}) THEN 'home_outsiders'
        WHEN o.error_code IN (${LOOK_AROUND_SHARING_UNCONFIRMED_CODE},
          ${OUTSIDERS_UNCONFIRMED_CODE}) THEN 'home_unconfirmed'
        WHEN o.error_code = 'is_archived' AND ${keptFromGuests()}
          THEN 'home_archived'
        ELSE 'unposted' END
    FROM slack_outbox o, routine_runs rr, routines r
    WHERE p.source_kind = 'look_around' AND p.state = 'open'
      AND rr.id = p.routine_run_id AND r.id = rr.routine_id
      AND o.dedupe_key IN ('look_around_proposal:' || p.id::text,
        'look_around_post:' || p.routine_run_id::text)
      AND o.status IN ('failed', 'voided_by_delete')
      AND coalesce(o.error_code, '') <> 'missing_ts'
      AND (${keptFromGuests()} OR coalesce(o.error_code, '') NOT IN (
        ${LOOK_AROUND_CHANNEL_SHARED_CODE},
        ${LOOK_AROUND_SHARING_UNCONFIRMED_CODE}))`);
  await db.execute(sql`
    UPDATE task_proposals p SET state = 'withdrawn', ended_at = now(),
      withdrawn_reason =
        CASE WHEN ${homeOf()} IS NULL THEN 'no_home' ELSE 'home_off' END
    FROM routine_runs rr, routines r
    WHERE p.source_kind = 'look_around' AND p.state = 'open'
      AND p.expires_at > now()
      AND rr.id = p.routine_run_id AND rr.state <> 'open'
      AND r.id = rr.routine_id
      AND ${keptFromGuests()} AND ${liveHome} IS NULL
      AND NOT EXISTS (SELECT 1 FROM slack_outbox o
        WHERE o.dedupe_key IN ('look_around_proposal:' || p.id::text,
          'look_around_post:' || p.routine_run_id::text))`);
  // What keeps the poster, which runs after this, from writing its row.
  await db.execute(sql`
    UPDATE task_proposals p SET state = 'withdrawn', ended_at = now(),
      withdrawn_reason = 'unposted'
    FROM routine_runs rr
    JOIN routines r ON r.id = rr.routine_id
    LEFT JOIN slack_outbox post
      ON post.dedupe_key = 'look_around_post:' || rr.id::text
    WHERE p.source_kind = 'look_around' AND p.state = 'open'
      AND p.expires_at > now()
      AND rr.id = p.routine_run_id AND rr.state <> 'open'
      AND (post.id IS NULL OR post.status = 'sent')
      AND NOT EXISTS (SELECT 1 FROM slack_outbox card
        WHERE card.dedupe_key = 'look_around_proposal:' || p.id::text)
      AND ${lookAroundKeptFrom(sql`CASE WHEN ${keptFromGuests()}
        THEN coalesce(post.channel_id, ${liveHome}) ELSE r.channel_id END`)}`);
}

/**
 * The ids, as a subquery, of the look-around proposals opened by `upTo` that
 * went up in the channel or are to.
 */
export const lookAroundProposalsIn = (
  place: { agentId: string; teamId: string; channelId: string },
  upTo: string,
) => sql`(
  SELECT p.id FROM task_proposals p
  JOIN routine_runs rr ON rr.id = p.routine_run_id
  JOIN routines r ON r.id = rr.routine_id
  JOIN slack_installations i ON i.id = r.installation_id
  WHERE p.source_kind = 'look_around' AND p.agent_id = ${place.agentId}::uuid
    AND i.team_id = ${place.teamId}
    AND ${place.channelId}::text = ${lookAroundChannel()}
    ${madeBy("p.opened_at", upTo)})`;

/** Deletes the look-around proposals among `ids`, a subquery, alone. */
export const deleteProposalRows = async (tx: Database, ids: SQL) =>
  rowsOf<{ id: string; run_id: string }>(
    await tx.execute(sql`
      DELETE FROM task_proposals p
      WHERE p.source_kind = 'look_around' AND p.id IN ${ids}
      RETURNING p.id, p.routine_run_id AS run_id`),
  );

/**
 * Withdraws, in an emergency stop's transaction, the open proposals of the
 * agents `covered` picks (over aliases `p` and its routine `r`) whose card is
 * not on its way to Slack: none goes up once it is turned on again. With
 * `channelId`, only those that go up in that channel, wherever their routine
 * is. Run before the stop cancels its unsent posts: a card's writer holds the
 * proposal, so its row is there to cancel once this has waited for it.
 */
export async function withdrawStoppedLookArounds(
  tx: Database,
  covered: SQL,
  channelId?: string,
): Promise<void> {
  const goesUpThere =
    channelId === undefined
      ? sql``
      : sql`AND ${channelId} = CASE WHEN ${keptFromGuests()}
          THEN coalesce((SELECT post.channel_id FROM slack_outbox post
            WHERE post.dedupe_key =
              'look_around_post:' || p.routine_run_id::text), ${liveHome})
          ELSE r.channel_id END`;
  await tx.execute(sql`
    UPDATE task_proposals p SET state = 'withdrawn', ended_at = now(),
      withdrawn_reason = 'unposted'
    FROM routine_runs rr, routines r
    WHERE p.source_kind = 'look_around' AND p.state = 'open'
      AND rr.id = p.routine_run_id AND r.id = rr.routine_id
      AND ${covered} ${goesUpThere}
      AND NOT EXISTS (SELECT 1 FROM slack_outbox card
        WHERE card.dedupe_key = 'look_around_proposal:' || p.id::text
          AND (card.status IN ('sending', 'sent', 'uncertain')
            OR card.error_code = 'missing_ts'))`);
}

/**
 * Where a look-around proposal `p` stands, as a subquery of one row or none:
 * its routine, its card in Slack, and the conversation of the card's channel,
 * which its task is opened under and judged on. No row for a thread's
 * proposal or with no such conversation. Before its card is sent there is
 * none either, but for one that never went up: its place is its routine's
 * channel, with no card, unless it is kept from there (`lookAroundKeptFrom`).
 */
export const lookAroundPlace = () => sql`(
  SELECT r.id AS routine_id, r.name AS routine_name,
    ${routineNameShownTo("r")} AS routine_name_shown_to, r.state AS routine_state,
    i.id AS installation_id, i.team_id, c.channel_id, card.slack_ts AS card_ts,
    card.thread_ts AS card_thread_ts, c.id AS conversation_id,
    ${keptFromGuests()} AS closed_to_guests,
    ${lookedAtChannels} AS looked_at
  FROM routine_runs rr
  JOIN routines r ON r.id = rr.routine_id
    AND r.agent_id = p.agent_id AND r.workspace_id = p.workspace_id
  LEFT JOIN slack_outbox card
    ON card.dedupe_key = 'look_around_proposal:' || p.id::text
    AND card.agent_id = p.agent_id AND card.status = 'sent'
    AND card.slack_ts IS NOT NULL
  JOIN slack_installations i
    ON i.id = coalesce(card.installation_id, r.installation_id)
  JOIN conversations c ON c.agent_id = p.agent_id AND c.team_id = i.team_id
    AND c.channel_id = coalesce(card.channel_id, r.channel_id)
  WHERE rr.id = p.routine_run_id AND (card.id IS NOT NULL
    OR p.withdrawn_reason IN (${UNPOSTED_REASONS_SQL})
      AND NOT ${lookAroundKeptFrom(sql`c.channel_id`)}))`;

/**
 * What the turns that read a look-around run's channels read, as one set
 * however many posts that is; null for nothing.
 */
export async function lookAroundRead(
  db: Database,
  runId: string,
): Promise<StoredSourceSet | null> {
  const sets = rowsOf<{ sources: StoredSourceSet }>(
    await db.execute(sql`
      SELECT t.sources FROM look_around_channels lc
      JOIN conversation_turns t ON t.id = lc.turn_id
      WHERE lc.run_id = ${runId}::uuid AND lc.state = 'read'
        AND t.sources IS NOT NULL`),
  ).map(({ sources }) => sources);
  if (sets.length === 0) return null;
  return {
    direct: sets.flatMap(({ direct }) => direct),
    inherited: sets.flatMap(({ inherited }) => inherited),
    ...(sets.some(({ overflow }) => overflow) && { overflow: true as const }),
  };
}

/**
 * What proposals of a look-around run came from: what its session did, and the
 * posts they are about.
 */
export async function lookAroundSources(
  db: Database,
  runId: string,
  proposalIds: readonly TaskProposalId[],
): Promise<SourceSet> {
  const [run] = rowsOf<{ session_id: string | null }>(
    await db.execute(sql`
      SELECT session_id FROM routine_runs WHERE id = ${runId}::uuid`),
  );
  const posts = rowsOf<{ team_id: string; channel_id: string; ts: string }>(
    await db.execute(sql`
      SELECT team_id, channel_id, ts FROM task_proposal_sources
      WHERE proposal_id IN (${sql.join(
        proposalIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
      ORDER BY team_id, channel_id, ts`),
  );
  return withDirectSources(
    run?.session_id == null
      ? EMPTY_SOURCE_SET
      : sourceSetOf(
          await latestTurnSources(db, parseSessionId(run.session_id)),
        ),
    posts.map((post) =>
      placeSource({
        teamId: post.team_id,
        channelId: post.channel_id,
        ts: post.ts,
      }),
    ),
  );
}

/** What the channel reads of a look-around's draft: never how its task ends. */
export const offered = (draft: ConversationTaskDraft) =>
  draft.offer ?? draft.goal;

/**
 * A look-around proposal as a press of its card's [Start] reads it. Null
 * where `lookAroundPlace` has no card.
 */
export async function lookAroundStartable(
  db: Database,
  input: { proposalId: TaskProposalId; agentId: string },
): Promise<StartableTaskProposal | null> {
  const [row] = rowsOf<{
    id: TaskProposalId;
    workspace_id: string;
    agent_id: string;
    draft: ConversationTaskDraft;
    state: TaskProposalState;
    routine_run_id: string;
    started_by_user_id: string | null;
    started_session_id: string | null;
    start_post_ts: string | null;
    past_expiry: boolean;
    withdrawn_reason: LookAroundWithdrawnReason | null;
    release_id: string | null;
    installation_id: string;
    team_id: string;
    channel_id: string;
    card_ts: string;
    card_thread_ts: string;
    conversation_id: ConversationId;
    closed_to_guests: boolean;
    run_purged: boolean;
    looked_at: { id: string }[];
    told_in: string[] | null;
    binding_id: string | null;
    surface_kind: SurfaceChannelKind | null;
  }>(
    await db.execute(sql`
      SELECT p.id, p.workspace_id, p.agent_id, p.draft, p.state,
        p.routine_run_id, p.started_by_user_id, p.started_session_id, p.start_post_ts,
        p.expires_at <= now() AS past_expiry, p.withdrawn_reason,
        a.active_release_id AS release_id, l.*,
        EXISTS (SELECT 1 FROM routine_runs rr
          JOIN session_cleanups k ON k.session_id = rr.session_id
          WHERE rr.id = p.routine_run_id
            AND k.state IN ('purging', 'purged')) AS run_purged,
        (SELECT CASE WHEN ${updateWorkClosedToGuests(sql`rr.session_id`)}
            THEN ran.told_channel_ids ELSE '{}' END
          FROM routine_runs rr LEFT JOIN sessions ran ON ran.id = rr.session_id
          WHERE rr.id = p.routine_run_id) AS told_in,
        b.id AS binding_id,
        b.surface_kind
      FROM task_proposals p
      JOIN LATERAL ${lookAroundPlace()} l ON true
      JOIN agents a ON a.id = p.agent_id
      LEFT JOIN LATERAL (
        SELECT sb.id, sb.surface_kind FROM surface_bindings sb
        WHERE sb.installation_id = l.installation_id
          AND sb.agent_id = p.agent_id AND sb.status = 'ready'
          AND sb.external_surface_id = l.channel_id
        ORDER BY sb.created_at DESC LIMIT 1) b ON true
      WHERE p.id = ${input.proposalId}::uuid
        AND p.agent_id = ${input.agentId}::uuid AND l.card_ts IS NOT NULL
        AND NOT ${proposalOfHidden()}`),
  );
  if (row === undefined) return null;
  const sources = await lookAroundSources(db, row.routine_run_id, [row.id]);
  return {
    proposalId: row.id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    topicId: null,
    turnId: null,
    lookAround: {
      cardTs: row.card_ts,
      startPostTs: row.start_post_ts,
      pastExpiry: row.past_expiry,
      withdrawnReason: row.withdrawn_reason,
      closedToGuests: row.closed_to_guests,
      runPurged: row.run_purged,
      channels:
        row.told_in === null
          ? null
          : [
              ...new Set([
                ...row.looked_at.map(({ id }) => id),
                ...row.told_in,
              ]),
            ],
      read: await lookAroundRead(db, row.routine_run_id),
    },
    draft: row.draft,
    offered: offered(row.draft),
    state: row.state,
    startedByUserId: row.started_by_user_id,
    startedSessionId: row.started_session_id,
    startReplyTs: null,
    siblingSessionId: null,
    sourceTs: row.card_ts,
    sources: storedSourceSet(sources),
    sourcesOverflow: sources.overflow,
    repositoryReads: [],
    releaseId: row.release_id,
    thread: {
      installationId: row.installation_id,
      surfaceBindingId: row.binding_id,
      teamId: row.team_id,
      channelId: row.channel_id,
      // A card in its run's list is in that post's thread.
      threadTs: row.card_thread_ts === "" ? row.card_ts : row.card_thread_ts,
    },
    shareScope:
      row.surface_kind === "private_channel" ? "private_channel" : null,
  };
}
