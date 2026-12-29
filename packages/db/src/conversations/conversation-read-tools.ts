import {
  CONVERSATION_READ_TOOL_VALUES,
  CONVERSATION_TURN_THREAD_READ_LIMIT,
  CONVERSATION_TURN_TOOL_CALL_LIMIT,
  type ConversationDecision,
  type ConversationTopicId,
  type ConversationTurnDecision,
  type ConversationTurnId,
  ENDED_ADMISSION_STATES,
  type GitHubPullRequestOutcomeState,
  normalizeSessionTitle,
  SCHEDULED_WORK_TOOL,
} from "@werft-ai/contracts";
import {
  type ConversationReadToolStore,
  type ConversationRoutineDraft,
  type ConversationTaskDraft,
  type ConversationToolTurn,
  holdsLease,
  placeSource,
  readSources,
  type SessionViewer,
  type SourcePlace,
  sourceSetOf,
  storedSourceSet,
  withDirectSources,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  sessionVisibleTo,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { recordChannelFindings } from "../routines/index.ts";
import {
  firstTurnSources,
  fromSessions,
  newestEventsCursor,
  privateSession,
  sessionAlias,
  sessionCleanedUp,
  shareScopeOf,
  toldSession,
  type WebAddressBox,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  recordIntroductionDrafts,
  recordSlackPostAuthors,
  threadLinkSession,
  touchSlackPostAuthors,
} from "../surface/index.ts";
import { keepAnsweredAddresses } from "./assistant-words.ts";
import { lockedTurnReadDeleted } from "./conversation-turns.ts";
import {
  directSourceDeletedAt,
  lockedDeletedSource,
  servedTitle,
} from "./deleted-sources.ts";
import { turnAskedTs } from "./engagements.ts";
import { inHiddenThreads, topicIdHidden } from "./hidden-conversations.ts";
import {
  ANSWER_DELETED,
  answersForLaterTurns,
  leftForLaterTurns,
  POST_DELETED,
  TAKEN_BY_SLACK,
} from "./input-texts.ts";
import { progressAskers } from "./progress-askers.ts";
import { leaseHeldUnder } from "./runtime-tokens.ts";
import { leftItsThread } from "./session-work.ts";
import {
  dmTaskHere,
  standaloneTaskOf,
  unlinkedDmTaskOf,
} from "./standalone-tasks.ts";
import {
  type ToolTurnRow,
  toolTurnColumns,
  toolTurnOf,
  toolTurnTables,
} from "./tool-turn.ts";
import {
  recordTurnRepositoryRead,
  tallyRepositoryRead,
} from "./turn-repository-reads.ts";

// What the turn keeps of a spawn_task decision: the model's reading alone.
const taskDraftOf = (
  decision: Extract<
    ConversationDecision,
    { tool: "spawn_task" | "propose_task" }
  >,
): ConversationTaskDraft => ({
  goal: decision.goal,
  doneWhen: decision.done_when,
  repository: decision.repository ?? null,
  ...(decision.tool === "propose_task"
    ? { changes: decision.changes }
    : decision.unclear && { unclear: true }),
});

const routineDraftOf = (
  decision: Extract<ConversationDecision, { tool: "propose_routine" }>,
  sources: ConversationRoutineDraft["sources"],
): ConversationRoutineDraft => {
  const { time_zone: timeZone } = decision;
  if (timeZone === undefined) {
    throw new Error("A routine's draft is written with no time zone settled");
  }
  return {
    name: normalizeSessionTitle(decision.name),
    instructions: decision.instructions,
    schedule: decision.schedule,
    timeZone,
    runTokenMax: decision.run_token_max ?? null,
    resultsIn:
      decision.results_in === "unsaid" || sources !== undefined
        ? undefined
        : decision.results_in,
    sources,
  };
};

type AdmitRow = ToolTurnRow & {
  state: string;
  lease_id: string | null;
  runtime_id: string | null;
  runtime_token_id: string | null;
  lease_expires_at: Date | string | null;
  tool_calls: number;
  thread_reads: number;
};

/** What a turn with no one to see for may name: nothing a guest is kept from. */
const seenByNoOne = (s: SQL) =>
  sql`(${shareScopeOf("sessions")} IN ('workspace', 'private_channel') AND NOT ${s}.closed_to_guests)`;

/** The viewer sees it, or no one to see for does, and so does every asker. */
const seenByAll = (
  db: Database,
  s: SQL,
  viewer: SessionViewer | null,
  askers: readonly SessionViewer[] = [],
) =>
  sql.join(
    [
      viewer === null ? seenByNoOne(s) : sessionVisibleTo(db, viewer),
      ...askers.map((asker) => sessionVisibleTo(db, asker)),
    ],
    sql` AND `,
  );

/** The session the turn's own thread holds. */
const threadSessionOf = async (
  db: Database,
  { workspaceId, agentId, installationId, thread }: ConversationToolTurn,
) =>
  thread === null || installationId === null
    ? null
    : threadLinkSession(db, {
        workspaceId,
        agentId,
        installationId,
        channelId: thread.channelId,
        threadTs: thread.ts,
      });

/**
 * A task's title as a turn may say it on in the channel: none of one told of
 * other channels, which may name what was read there.
 */
export const taskTitle = (s: SQL) =>
  sql`CASE WHEN NOT (${toldSession(s)}) THEN ${servedTitle("sessions")} END`;

/** The task's open thread in a conversation's channel or DM. */
const threadHere = (
  s: SQL,
  { installationId, place }: ConversationToolTurn,
) => sql`(SELECT l.thread_id FROM session_links l
  WHERE l.session_id = ${s}.id AND l.role = 'primary'
    AND l.closed_at IS NULL AND l.revoked_at IS NULL
    AND l.installation_id = ${installationId}::uuid
    AND l.channel_id = ${(place.kind === "channel" ? place.channelId : place.channel?.channelId) ?? null}::text)`;

/** How the newest pull request the task opened stands. */
const newestPullRequest = (s: SQL) =>
  sql`(SELECT o.state FROM session_outcomes o
  WHERE o.session_id = ${s}.id AND o.type = 'github_pull_request'
  ORDER BY o.created_at DESC, o.id DESC LIMIT 1)`;

/** Every source of a stored set, as directSourceDeletedAt reads direct ones. */
const allSources = (sources: string) =>
  sql.raw(
    `jsonb_build_object('direct', COALESCE(${sources} -> 'direct', '[]'::jsonb) || COALESCE(${sources} -> 'inherited', '[]'::jsonb))`,
  );

/** The tools kept by name on a turn's permit as what it read. */
const NAMED_READS: readonly string[] = [
  ...CONVERSATION_READ_TOOL_VALUES,
  SCHEDULED_WORK_TOOL,
];

/**
 * The read tools' side of the database. A call is admitted, and counted, in
 * one transaction holding the turn's permit, so every API process holds a
 * turn to the same counts.
 */
export function createPostgresConversationReadToolStore(
  db: Database,
  /** For an answer of the assistant's. */
  box?: WebAddressBox,
): ConversationReadToolStore {
  return {
    async toolTurn(turnId) {
      const [row] = rowsOf<ToolTurnRow>(
        await db.execute(sql`
          SELECT ${toolTurnColumns()} FROM ${toolTurnTables}
          WHERE t.id = ${turnId}::uuid`),
      );
      return row === undefined ? null : toolTurnOf(turnId, row);
    },

    askersOf: (turn) => progressAskers(db, turn),

    threadHoldsTask: async (turn) => (await threadSessionOf(db, turn)) !== null,

    admit(input) {
      return db.transaction(async (tx) => {
        const [row] = rowsOf<AdmitRow>(
          await tx.execute(sql`
            SELECT q.state, q.lease_id, q.runtime_id, q.runtime_token_id,
              q.lease_expires_at, p.tool_calls, p.thread_reads,
              ${toolTurnColumns()}
            FROM ${toolTurnTables}
            JOIN conversation_turn_queue q ON q.turn_id = t.id
            JOIN conversation_turn_permits p ON p.turn_id = q.turn_id
            WHERE q.turn_id = ${input.turnId}::uuid
            FOR UPDATE OF p`),
        );
        if (row === undefined) return { outcome: "unknown_turn" };
        if (
          row.state !== "leased" ||
          row.lease_id !== input.leaseId ||
          row.runtime_id !== input.runtimeId ||
          !holdsLease(row.runtime_token_id, input.token)
        ) {
          return { outcome: "not_holder" };
        }
        if (
          row.lease_expires_at === null ||
          new Date(row.lease_expires_at).getTime() <= input.now.getTime()
        ) {
          return { outcome: "lease_expired" };
        }
        // A turn ends on one decision: no tool call after it. Its own
        // statement, as one written while this waited on the permit reads as
        // running in the statement that took it. None after its agent's
        // delete either, answered as of a turn an emergency stop ended.
        const [turn] = rowsOf<{ state: string; stopped: boolean }>(
          await tx.execute(sql`
            SELECT ct.state, ${workspaceStoppedOf(
              sql`ct.workspace_id`,
              sql`ct.agent_id`,
            )} AS stopped
            FROM conversation_turns ct
            WHERE ct.id = ${input.turnId}::uuid`),
        );
        if (turn?.state !== "running" || turn.stopped) {
          return { outcome: "not_holder" };
        }
        const toolCalls = row.tool_calls + 1;
        const readsThread =
          input.tool === "read_thread" &&
          toolCalls <= CONVERSATION_TURN_TOOL_CALL_LIMIT &&
          row.thread_reads < CONVERSATION_TURN_THREAD_READ_LIMIT;
        const admitted =
          toolCalls <= CONVERSATION_TURN_TOOL_CALL_LIMIT &&
          (input.tool !== "read_thread" || readsThread);
        // A decision tool counts the same, but only the name of a tool that
        // tells the turn of its agent's own work is what the turn read.
        const named = admitted && NAMED_READS.includes(input.tool);
        // The call past the limit is counted too, which is how the turn's end
        // knows the server refused one. Only an admitted read's name is kept,
        // once; a permit from before the names were kept stays null.
        await tx.execute(sql`
          UPDATE conversation_turn_permits
          SET tool_calls = ${toolCalls},
            thread_reads = thread_reads + ${readsThread ? 1 : 0},
            read_tools = CASE
              WHEN ${named} AND read_tools IS NOT NULL
                AND NOT ${input.tool} = ANY(read_tools)
              THEN array_append(read_tools, ${input.tool}::text)
              ELSE read_tools END
          WHERE turn_id = ${input.turnId}::uuid`);
        if (toolCalls > CONVERSATION_TURN_TOOL_CALL_LIMIT) {
          return { outcome: "tool_call_limit" };
        }
        if (input.tool === "read_thread" && !readsThread) {
          return { outcome: "thread_read_limit" };
        }
        return { outcome: "admitted", turn: toolTurnOf(input.turnId, row) };
      });
    },

    async recordDecision(input) {
      const { turnId, leaseId, runtimeId, decision, sources, token } = input;
      // A read that joined the sources after the check takes it all again:
      // checking under the turn's row lock would turn the lock order round.
      // Each read is a counted tool call, so the sources settle.
      for (let attempt = 0; ; attempt++) {
        const recorded = await db.transaction(async (tx) => {
          // The deleted-read check, its mark locks before any row's.
          const read = await lockedTurnReadDeleted(tx, turnId);
          // The permit before the turn, as the turn's end takes them.
          await tx.execute(sql`
            SELECT 1 FROM conversation_turn_permits
            WHERE turn_id = ${turnId}::uuid FOR UPDATE`);
          const [turn] = rowsOf<{ state: string; sources: unknown }>(
            await tx.execute(sql`
              SELECT state, sources FROM conversation_turns
              WHERE id = ${turnId}::uuid AND origin = 'm2'
              FOR UPDATE`),
          );
          // The first decision of the turn is its decision.
          if (read === null || turn?.state !== "running") {
            return { outcome: "turn_not_held" as const };
          }
          // The lease or permit ran out, or the agent was deleted, since the
          // call was admitted, read in a statement after the locks: one that
          // waited on them reads the clock from before (db-clock.ts).
          const [held] = rowsOf<{ held: boolean }>(
            await tx.execute(sql`
              SELECT p.expires_at > clock_timestamp() AND EXISTS (
                SELECT 1 FROM conversation_turn_queue q
                WHERE q.turn_id = p.turn_id AND q.state = 'leased'
                  AND q.lease_id = ${leaseId}::uuid
                  AND q.runtime_id = ${runtimeId}::uuid
                  AND ${leaseHeldUnder(sql.raw("q.runtime_token_id"), token)}
                  AND q.lease_expires_at > clock_timestamp()
              ) AND NOT ${workspaceStoppedOf(
                sql`ct.workspace_id`,
                sql`ct.agent_id`,
              )} AS held
              FROM conversation_turn_permits p
              JOIN conversation_turns ct ON ct.id = p.turn_id
              WHERE p.turn_id = ${turnId}::uuid`),
          );
          if (held?.held !== true) return { outcome: "turn_not_held" as const };
          if (
            JSON.stringify(read.sources ?? null) !==
            JSON.stringify(turn.sources ?? null)
          ) {
            return null;
          }
          const state: "decided" | "voided_by_delete" = read.deleted
            ? "voided_by_delete"
            : "decided";
          await tx.execute(
            state === "decided"
              ? sql`
                UPDATE conversation_turns
                SET state = 'decided', decision = ${decision.tool},
                  decision_reason = ${decision.reason},
                  answer_text = ${
                    // A reply's answer, or the words a proposal is posted with.
                    decision.tool === "reply" ||
                    decision.tool === "propose_task" ||
                    decision.tool === "propose_routine" ||
                    decision.tool === "introduce"
                      ? decision.body
                      : null
                  },
                  routine_draft = ${
                    decision.tool === "propose_routine"
                      ? JSON.stringify(routineDraftOf(decision, sources))
                      : null
                  }::jsonb,
                  task_draft = ${
                    decision.tool === "spawn_task" ||
                    decision.tool === "propose_task"
                      ? JSON.stringify(taskDraftOf(decision))
                      : null
                  }::jsonb,
                  routed_session_id = ${
                    decision.tool === "route_to_task" ? decision.task_id : null
                  }::uuid,
                  ended_at = clock_timestamp()
                WHERE id = ${turnId}::uuid`
              : sql`
                UPDATE conversation_turns
                SET state = 'voided_by_delete', ended_at = clock_timestamp()
                WHERE id = ${turnId}::uuid`,
          );
          if (state === "decided" && "body" in decision) {
            await keepAnsweredAddresses(tx, box, turnId, decision.body);
          }
          // An introduction's tasks are its own row's, beside its words.
          if (state === "decided" && decision.tool === "introduce") {
            await recordIntroductionDrafts(tx, turnId, decision.proposals);
          }
          if (state === "decided" && decision.tool === "report_channel") {
            await recordChannelFindings(tx, turnId, decision.findings);
          }
          // The Slack role acts on it once the turn's queue row ends, which
          // wakes it: a pass before that finds the turn still leased.
          return { outcome: "recorded" as const, state };
        });
        if (recorded !== null) return recorded;
        if (attempt >= CONVERSATION_TURN_TOOL_CALL_LIMIT) {
          throw new Error(
            `Conversation turn ${turnId}'s sources did not settle`,
          );
        }
      }
    },

    async channelBinding(turn) {
      if (turn.place.kind !== "channel" || turn.installationId === null) {
        return null;
      }
      // Bound as the turn was when it was raised, but for what it listens
      // to: a binding that hears less since is still the agent's channel.
      // The tables' checks make the rest of it: a revoked row is not
      // `ready`, a stopped channel is off, a revoked install is not
      // `verified`, and an install's channel has one row that is not revoked.
      // Heard as a turn is raised: an active agent in a channel not archived.
      const [row] = rowsOf<{
        channel_id: string;
        external_shared: boolean;
        external_shared_at: Date | string | null;
      }>(
        await db.execute(sql`
          SELECT b.external_surface_id AS channel_id, b.external_shared,
            b.external_shared_at
          FROM surface_bindings b
          JOIN slack_installations i ON i.id = b.installation_id
          JOIN agents a ON a.id = b.agent_id
          JOIN conversations c ON c.id = ${turn.conversationId}::uuid
          WHERE b.agent_id = ${turn.agentId}::uuid AND b.surface = 'slack'
            AND b.external_surface_id = ${turn.place.channelId}
            AND b.installation_id = ${turn.installationId}::uuid
            AND b.status = 'ready' AND b.mode = 'on'
            AND b.membership = 'joined'
            AND i.status = 'verified'
            AND a.status = 'active' AND c.channel_state = 'active'`),
      );
      if (row === undefined) return null;
      return {
        channelId: row.channel_id,
        externalShared: row.external_shared,
        sharingObservedAt:
          row.external_shared_at === null
            ? null
            : new Date(row.external_shared_at),
      };
    },

    async askedAtTop(turnId) {
      const [row] = rowsOf<{ at_top: boolean | null }>(
        await db.execute(sql`
          SELECT tp.floor OR ${turnAskedTs(sql`t`)} = tp.slack_thread_ts AS at_top
          FROM conversation_turns t
          JOIN conversation_topics tp ON tp.id = t.topic_id
          WHERE t.id = ${turnId}::uuid`),
      );
      return row?.at_top === true;
    },

    recordRepositoryRead(turnId, place) {
      return recordTurnRepositoryRead(db, { turnId, place });
    },

    tallyRepositoryRead(tool, outcome) {
      return tallyRepositoryRead(db, tool, outcome);
    },

    async closeThreadReads(turnId) {
      await db.execute(sql`
        UPDATE conversation_turn_permits
        SET thread_reads = GREATEST(thread_reads, ${CONVERSATION_TURN_THREAD_READ_LIMIT})
        WHERE turn_id = ${turnId}::uuid`);
    },

    async closeRepositoryReads(turnId) {
      await db.execute(sql`
        UPDATE conversation_turn_permits
        SET repository_reads_closed_at = COALESCE(repository_reads_closed_at, now())
        WHERE turn_id = ${turnId}::uuid`);
    },

    async repositoryReadsClosed(turnId) {
      const [row] = rowsOf<{ closed: boolean }>(
        await db.execute(sql`
          SELECT repository_reads_closed_at IS NOT NULL AS closed
          FROM conversation_turn_permits
          WHERE turn_id = ${turnId}::uuid`),
      );
      return row?.closed === true;
    },

    addDirectSources(turnId, keys, written) {
      return db.transaction(async (tx) => {
        const [of] = rowsOf<{ workspace_id: string }>(
          await tx.execute(sql`
            SELECT workspace_id FROM conversation_turns
            WHERE id = ${turnId}::uuid`),
        );
        if (of === undefined) return false;
        // The marks before the rows, as every write naming a message takes
        // them: no author is kept for a post being deleted.
        await lockedDeletedSource(tx, {
          workspaceId: of.workspace_id,
          sessionId: null,
          sources: storedSourceSet({
            direct: written.map(({ place }) => placeSource(place)),
            inherited: [],
            overflow: false,
          }),
          throughTurn: null,
        });
        const [turn] = rowsOf<{ sources: unknown }>(
          await tx.execute(sql`
            SELECT sources FROM conversation_turns
            WHERE id = ${turnId}::uuid AND origin = 'm2' AND state = 'running'
            FOR UPDATE`),
        );
        // An ended turn's sources are what it ended with.
        if (turn === undefined) return false;
        await recordSlackPostAuthors(tx, of.workspace_id, written);
        await touchSlackPostAuthors(tx, of.workspace_id, keys);
        const stored = storedSourceSet(
          withDirectSources(sourceSetOf(turn.sources), readSources(keys)),
        );
        await tx.execute(sql`
          UPDATE conversation_turns
          SET sources = ${stored === null ? null : JSON.stringify(stored)}::jsonb
          WHERE id = ${turnId}::uuid`);
        return true;
      });
    },

    async readTooMuch(turnId) {
      const [row] = rowsOf<{ sources: unknown }>(
        await db.execute(sql`
          SELECT sources FROM conversation_turns WHERE id = ${turnId}::uuid`),
      );
      return sourceSetOf(row?.sources).overflow;
    },

    async markInternalRead(turnId) {
      const marked = rowsOf(
        await db.execute(sql`
          UPDATE conversation_turn_permits p SET read_internal = true
          FROM conversation_turns ct
          WHERE p.turn_id = ${turnId}::uuid AND ct.id = p.turn_id
            AND ct.state = 'running'
          RETURNING p.turn_id`),
      );
      return marked.length > 0;
    },

    async markNotesRead(turnId) {
      // Nothing kept is held to be notes already.
      await db.execute(sql`
        UPDATE conversation_turns SET told = jsonb_set(told, '{notes}', 'true')
        WHERE id = ${turnId}::uuid AND told IS NOT NULL`);
    },

    async withheldAmong(workspaceId, places) {
      if (places.length === 0) return [];
      const hidden = await inHiddenThreads(db, workspaceId, places);
      // No mark lock: a read that misses a delete under way withholds the
      // message on the next one, and the turn's sources hold it from now.
      const rows = rowsOf<{ team_id: string; channel_id: string; ts: string }>(
        await db.execute(sql`
          SELECT team_id, channel_id, ts FROM deleted_sources
          WHERE workspace_id = ${workspaceId}::uuid
            AND (team_id, channel_id, ts) IN (${sql.join(
              places.map(
                (place) =>
                  sql`(${place.teamId}::text, ${place.channelId}::text, ${place.ts}::text)`,
              ),
              sql`, `,
            )})`),
      );
      return [
        ...hidden.map(({ teamId, channelId, ts }) => ({
          teamId,
          channelId,
          ts,
        })),
        ...rows.map(
          (row): SourcePlace => ({
            teamId: row.team_id,
            channelId: row.channel_id,
            ts: row.ts,
          }),
        ),
      ];
    },

    endedTurns({ turn, topicOnly, limit }) {
      return db.transaction(async (tx) => {
        const rows = rowsOf<{
          id: ConversationTurnId;
          topic_id: ConversationTopicId | null;
          ended_at: Date | string;
          decision: ConversationTurnDecision | null;
          decision_reason: string | null;
          sources: unknown;
        }>(
          await tx.execute(sql`
            SELECT ct.id, ct.topic_id, ct.ended_at, ct.decision,
              ${leftForLaterTurns(sql`ct.decision_reason`)} AS decision_reason,
              ct.sources
            -- In order before a deleted message is looked for, so that is asked
            -- of the newest until enough are found, not of every turn there is:
            -- OFFSET 0 keeps the planner from merging the two, and CASE from
            -- joining what it asks.
            FROM (
              SELECT ct.* FROM conversation_turns ct
              WHERE ct.conversation_id = ${turn.conversationId}::uuid
                AND ct.workspace_id = ${turn.workspaceId}::uuid
                AND ct.agent_id = ${turn.agentId}::uuid
                AND ct.origin = 'm2'
                AND ct.state IN ('decided', 'no_decision')
                AND ct.ended_at IS NOT NULL
                AND ct.id <> ${turn.turnId}::uuid
                -- One that read a channel for a look-around said nothing here.
                AND NOT EXISTS (SELECT 1 FROM look_around_channels lc
                  WHERE lc.turn_id = ct.id)
                ${topicOnly ? sql`AND ct.topic_id = ${turn.topicId}::uuid` : sql``}
              ORDER BY ct.ended_at DESC, ct.id DESC OFFSET 0
            ) ct
            WHERE CASE
              WHEN ${topicIdHidden(sql`ct.topic_id`)} THEN false
              -- Past its list, a deleted source would not be seen.
              WHEN COALESCE(ct.sources ? 'overflow', false) THEN false
              WHEN ${directSourceDeletedAt(allSources("ct.sources"), sql`ct.workspace_id`)} IS NOT NULL THEN false
              ELSE NOT ${ANSWER_DELETED} END
            ORDER BY ct.ended_at DESC, ct.id DESC
            LIMIT ${limit}`),
        );
        const answers = await answersForLaterTurns(
          tx,
          rows.map((row) => row.id),
        );
        return rows.map((row) => {
          const set = sourceSetOf(row.sources);
          const answer = answers.get(row.id);
          return {
            turnId: row.id,
            topicId: row.topic_id,
            endedAt: new Date(row.ended_at),
            decision: row.decision,
            reason: row.decision_reason,
            answer: answer?.text ?? null,
            posted: answer?.posted ?? false,
            sources: [...set.direct, ...set.inherited],
          };
        });
      });
    },

    async openTasks({ turn, viewer, askers, limit }) {
      // Qualified by the table's own name: sessionVisibleTo reads it so.
      const s = sessionAlias("sessions");
      const visible = seenByAll(db, s, viewer, askers);
      // A DM's person also sees their standalone sessions there.
      const person =
        turn.place.kind === "dm" &&
        turn.requester.kind === "user" &&
        turn.requester.id === turn.place.personUserId
          ? turn.place.personUserId
          : null;
      // A DM's task is reported in its own DM thread: one in another DM (the
      // person's Slack account before a relink) is not this DM's to hand to. A
      // message from the web is written in no Slack DM: any of them is.
      const ofConversation =
        turn.place.kind === "dm"
          ? turn.installationId === null
            ? sql`(${s}.parent_conversation_id = ${turn.conversationId}::uuid AND ${privateSession(s)})`
            : sql`(${unlinkedDmTaskOf(s, turn.conversationId)} OR (${s}.parent_conversation_id = ${turn.conversationId}::uuid AND ${dmTaskHere(s, turn.installationId, turn.place.channel?.channelId ?? null)}))`
          : sql`(${s}.parent_conversation_id = ${turn.conversationId}::uuid AND NOT ${leftItsThread(s)})`;
      const mine =
        person === null
          ? ofConversation
          : sql`(${ofConversation} OR ${standaloneTaskOf(s, {
              workspaceId: turn.workspaceId,
              agentId: turn.agentId,
              personUserId: person,
            })})`;
      const rows = rowsOf<{
        id: string;
        title: string | null;
        title_sources: unknown;
        status: string;
        created_at: Date | string;
        thread_ts: string | null;
        closed_to_guests: boolean;
        pull_request: GitHubPullRequestOutcomeState | null;
      }>(
        await db.execute(sql`
          SELECT ${s}.id, ${taskTitle(s)} AS title,
            CASE WHEN ${s}.title_source IN ('derived', 'generated') THEN (
              ${firstTurnSources("sessions")}
            ) END AS title_sources,
            ${s}.status, ${s}.created_at, ${s}.closed_to_guests,
            ${threadHere(s, turn)} AS thread_ts,
            ${newestPullRequest(s)} AS pull_request
          ${fromSessions("sessions")}
          WHERE ${s}.workspace_id = ${turn.workspaceId}::uuid
            AND ${mine}
            AND ${s}.admission_state NOT IN (${sqlLiterals(ENDED_ADMISSION_STATES)})
            AND ${visible}
            AND NOT ${sessionCleanedUp(sql`${s}.id`)}
          ORDER BY ${s}.created_at DESC, ${s}.id DESC
          LIMIT ${limit}`),
      );
      return rows.map((row) => {
        const set = sourceSetOf(row.title_sources);
        // Past its list, a deleted source of the title would not be seen.
        const shown = row.title !== null && !set.overflow;
        return {
          sessionId: row.id,
          title: shown ? row.title : null,
          titleSources: shown ? [...set.direct, ...set.inherited] : [],
          status: row.status,
          createdAt: new Date(row.created_at),
          threadTs: row.thread_ts,
          closedToGuests: row.closed_to_guests,
          pullRequest: row.pull_request,
        };
      });
    },

    async threadTask({ turn, viewer, askers, events }) {
      const sessionId = await threadSessionOf(db, turn);
      if (sessionId === null) return null;
      // Seen by the viewer as openTasks sees it, ended or not.
      const s = sessionAlias("sessions");
      const visible = seenByAll(db, s, viewer, askers);
      const [row] = rowsOf<{
        id: string;
        owner_id: string;
        title: string | null;
        title_sources: unknown;
        status: string;
        created_at: Date | string;
        told: boolean;
        ended: boolean;
      }>(
        await db.execute(sql`
          SELECT ${s}.id, ${s}.owner_id, ${taskTitle(s)} AS title,
            (${toldSession(s)}) AS told,
            ${s}.admission_state IN (${sqlLiterals(ENDED_ADMISSION_STATES)}) AS ended,
            CASE WHEN ${s}.title_source IN ('derived', 'generated') THEN (
              ${firstTurnSources("sessions")}
            ) END AS title_sources,
            ${s}.status, ${s}.created_at
          ${fromSessions("sessions")}
          WHERE ${s}.id = ${sessionId}::uuid
            AND ${s}.workspace_id = ${turn.workspaceId}::uuid
            ${turn.place.kind === "dm" ? sql`` : sql`AND NOT ${leftItsThread(s)}`}
            AND ${visible}
            AND NOT ${sessionCleanedUp(sql`${s}.id`)}`),
      );
      if (row === undefined) return null;
      const set = sourceSetOf(row.title_sources);
      const shown = row.title !== null && !set.overflow;
      return {
        sessionId: row.id,
        ownerId: row.owner_id,
        told: row.told,
        ended: row.ended,
        title: shown ? row.title : null,
        titleSources: shown ? [...set.direct, ...set.inherited] : [],
        status: row.status,
        createdAt: new Date(row.created_at),
        eventsAfter: await newestEventsCursor(db, row.id, events),
      };
    },

    async unseenTasks({ turn, people: [first = null, ...rest], since }) {
      const threadSession = await threadSessionOf(db, turn);
      const s = sessionAlias("sessions");
      const rows = rowsOf<{ id: string; created_at: Date | string }>(
        await db.execute(sql`
          SELECT ${s}.id, ${s}.created_at
          ${fromSessions("sessions")}
          WHERE ${s}.workspace_id = ${turn.workspaceId}::uuid
            AND (${s}.id = ${threadSession}::uuid
              OR (${s}.parent_conversation_id = ${turn.conversationId}::uuid
                AND (${s}.admission_state NOT IN (${sqlLiterals(ENDED_ADMISSION_STATES)})
                  OR ${s}.updated_at >= ${since.toISOString()}::timestamptz)))
            AND (${seenByAll(db, s, first, rest)}
              ${turn.place.kind === "dm" ? sql`` : sql`AND NOT ${leftItsThread(s)}`}
              AND NOT ${sessionCleanedUp(sql`${s}.id`)}) IS NOT TRUE`),
      );
      return rows.map((row) => ({
        sessionId: row.id,
        createdAt: new Date(row.created_at),
      }));
    },

    async postedReplies({ turn, sessionId, turnIds }) {
      if (turn.thread === null || turnIds.length === 0) return [];
      // The outbox key of a turn's reply (adapters' slackTurnDedupeKey).
      const keys = turnIds.map(
        (id) => sql`'reply:' || l.id::text || ':' || ${id}::text`,
      );
      const rows = rowsOf<{ text: string }>(
        await db.execute(sql`
          SELECT o.body ->> 'text' AS text
          FROM session_links l
          JOIN slack_outbox o ON o.dedupe_key IN (${sql.join(keys, sql`, `)})
          WHERE l.session_id = ${sessionId}::uuid
            AND l.workspace_id = ${turn.workspaceId}::uuid
            AND l.channel_id = ${turn.thread.channelId}
            AND l.thread_id = ${turn.thread.ts}
            AND ${TAKEN_BY_SLACK}`),
      );
      return rows.map((row) => row.text);
    },

    async deletedReplyTurns({ sessionId, turnIds }) {
      if (turnIds.length === 0) return [];
      const rows = rowsOf<{ turn_id: string }>(
        await db.execute(sql`
          SELECT DISTINCT o.sources_turn::text AS turn_id
          FROM slack_outbox o
          WHERE o.session_id = ${sessionId}::uuid
            AND o.kind IN ('reply', 'failure_notice')
            AND o.sources_turn::text IN (${sql.join(
              turnIds.map((id) => sql`${id}`),
              sql`, `,
            )})
            AND ${POST_DELETED}`),
      );
      return rows.map((row) => row.turn_id);
    },

    async previousTurn({ workspaceId, topicId, turnId }) {
      const [row] = rowsOf<{
        id: ConversationTurnId;
        ended_at: Date | string | null;
        sources: unknown;
        read_internal: boolean;
        told_notes: boolean;
      }>(
        await db.execute(sql`
          SELECT id, ended_at, sources,
            coalesce((told->>'notes')::boolean, true) AS told_notes,
            EXISTS (SELECT 1 FROM conversation_turn_permits p
              WHERE p.turn_id = conversation_turns.id
                AND p.read_internal) AS read_internal
          FROM conversation_turns
          WHERE topic_id = ${topicId}::uuid
            AND workspace_id = ${workspaceId}::uuid
            AND origin = 'm2'
            AND id <> ${turnId}::uuid
          ORDER BY created_at DESC, id DESC
          LIMIT 1`),
      );
      if (row === undefined) return null;
      const set = sourceSetOf(row.sources);
      return {
        turnId: row.id,
        ended: row.ended_at !== null,
        sources: [...set.direct, ...set.inherited],
        overflow: set.overflow,
        readInternal: row.read_internal,
        toldNotes: row.told_notes,
      };
    },

    async earlierReads(turnId) {
      // A try refused its place ran nothing and holds a number all the same:
      // the latest that read, not the one just before.
      const [row] = rowsOf<{ read_tools: string[] }>(
        await db.execute(sql`
          SELECT p.read_tools
          FROM conversation_turn_queue q
          JOIN conversation_turn_queue e ON e.input_id = q.input_id
            AND e.attempt < q.attempt
          JOIN conversation_turn_permits p ON p.turn_id = e.turn_id
          WHERE q.turn_id = ${turnId}::uuid
            AND p.read_tools && ARRAY[${sqlLiterals(CONVERSATION_READ_TOOL_VALUES)}]
          ORDER BY e.attempt DESC
          LIMIT 1`),
      );
      // Read again with no argument, which the others take.
      const again: readonly string[] = CONVERSATION_READ_TOOL_VALUES;
      return (row?.read_tools ?? []).filter((tool) => again.includes(tool));
    },
  };
}
