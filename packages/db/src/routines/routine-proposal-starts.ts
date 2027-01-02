import { randomUUID } from "node:crypto";
import {
  type AnswerChannelsRead,
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  type LookAroundSource,
  normalizeSessionTitle,
  type TaskProposalId,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  ClosedTaskProposal,
  ConversationRoutineDraft,
  RoutineCreateInput,
  RoutineDraftSource,
  RoutineProposalStartStore,
  StartableRoutineProposal,
  SurfaceRoutineProposalCard,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { updatesHeld } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { agentTeamChanges } from "../schema.ts";
import { turnToldOfUpdate } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lostRight } from "./routine-rights.ts";
import { CREATE_OPERATION, insertRoutine } from "./routine-store.ts";
import { lockedTeamStands } from "./team-change-routines.ts";

export async function openRoutineProposal(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    conversationId: ConversationId;
    topicId: ConversationTopicId;
    turnId: ConversationTurnId;
    installationId: string;
    channelId: string;
    threadTs: string | null;
    draft: ConversationRoutineDraft;
    foundBySearch: AnswerChannelsRead | null;
    nowMs: number;
    openForMs: number;
  },
) {
  const proposalId = randomUUID();
  await tx.execute(sql`
    INSERT INTO routine_proposals (id, workspace_id, agent_id,
      conversation_id, topic_id, turn_id, installation_id, channel_id,
      thread_ts, draft, found_by_search, state, opened_at, expires_at)
    VALUES (${proposalId}::uuid, ${input.workspaceId}::uuid,
      ${input.agentId}::uuid, ${input.conversationId}::uuid,
      ${input.topicId}::uuid, ${input.turnId}::uuid,
      ${input.installationId}::uuid, ${input.channelId},
      ${input.threadTs}, ${JSON.stringify(input.draft)}::jsonb,
      ${input.foundBySearch && JSON.stringify(input.foundBySearch)}::jsonb,
      'open',
      ${new Date(input.nowMs).toISOString()}::timestamptz,
      ${new Date(input.nowMs + input.openForMs).toISOString()}::timestamptz)`);
  return proposalId;
}

/** Ends the open proposal a turn made: its [Start] does nothing from here. */
export async function expireRoutineProposalOf(
  tx: Database,
  turnId: ConversationTurnId,
): Promise<void> {
  await tx.execute(sql`
    UPDATE routine_proposals SET state = 'expired'
    WHERE turn_id = ${turnId}::uuid AND state = 'open'`);
}

/** Deletes what the turns `turns` names proposed. */
export async function deleteRoutineProposalsOf(
  tx: Database,
  turns: SQL,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM routine_proposals WHERE turn_id IN (${turns})`);
}

type ProposalRow = {
  id: string;
  workspace_id: string;
  agent_id: string;
  topic_id: string;
  turn_id: ConversationTurnId;
  installation_id: string;
  channel_id: string;
  thread_ts: string | null;
  draft: ConversationRoutineDraft;
  found_by_search: AnswerChannelsRead | null;
  state: "open" | "started" | "expired";
  past: boolean;
};

// The place as the routine keeps it, under an id of its own: its name is the
// card's alone.
function watchedSource(source: RoutineDraftSource): LookAroundSource {
  const id = randomUUID();
  if (source.kind === "past_tasks") return { id, kind: source.kind };
  if (source.kind === "connector") {
    return { id, kind: source.kind, serverId: source.serverId };
  }
  return { id, kind: source.kind, repositoryId: source.repositoryId };
}

/**
 * Routine drafts' proposals as a [Start] press and the expiry pass move
 * them. The proposal's row lock orders presses: two at once make one
 * routine. Its expiry is read on the database's clock, as the pass reads it.
 */
export function createPostgresRoutineProposalStarts(db: Database): {
  expireDue(input: {
    limit: number;
    dryRun: boolean;
  }): Promise<{ expired: ClosedTaskProposal[] }>;
} & RoutineProposalStartStore {
  return {
    async startable(workspaceId, proposalId) {
      const [row] = rowsOf<
        Pick<ProposalRow, "id" | "workspace_id" | "agent_id" | "turn_id"> &
          Pick<ProposalRow, "channel_id" | "draft"> & {
            card_thread_ts: string | null;
            external_shared: boolean | null;
            external_shared_at: Date | string | null;
            team_changed_at: string | null;
            state: StartableRoutineProposal["state"];
            closed_to_guests: boolean;
            card: {
              text: string;
              routine_proposal?: SurfaceRoutineProposalCard;
              locale?: UserLocale;
            } | null;
          }
      >(
        await db.execute(sql`
          SELECT p.id, p.workspace_id, p.agent_id, p.turn_id, p.channel_id,
            p.draft,
            CASE WHEN p.state = 'open' AND p.expires_at <= now()
              THEN 'expired' ELSE p.state END AS state,
            ${turnToldOfUpdate(sql`p.turn_id`)} AS closed_to_guests,
            o.body AS card,
            -- A card in a DM's own talk is pressed as the thread under it.
            coalesce(nullif(o.thread_ts, ''), o.slack_ts) AS card_thread_ts,
            b.external_shared, b.external_shared_at,
            c.changed_at::text AS team_changed_at
          FROM routine_proposals p
          LEFT JOIN ${agentTeamChanges} c ON c.agent_id = p.agent_id
          LEFT JOIN surface_bindings b ON b.installation_id = p.installation_id
            AND b.external_surface_id = p.channel_id AND b.revoked_at IS NULL
          LEFT JOIN slack_outbox o ON o.conversation_turn_id = p.turn_id
            AND o.kind = 'routine_proposal'
          WHERE p.id = ${proposalId}::uuid
            AND p.workspace_id = ${workspaceId}::uuid`),
      );
      if (row === undefined) return null;
      return {
        id: row.id,
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        turnId: row.turn_id,
        channelId: row.channel_id,
        cardThreadTs: row.card_thread_ts,
        externalShared: row.external_shared === true,
        sharingObservedAt:
          row.external_shared_at === null
            ? null
            : new Date(row.external_shared_at),
        draft: row.draft,
        teamChangedAt: row.team_changed_at,
        state: row.state,
        closedToGuests: row.closed_to_guests,
        card: row.card?.routine_proposal
          ? {
              text: row.card.text,
              draft: row.card.routine_proposal,
              locale: row.card.locale,
            }
          : null,
      };
    },

    start: (input) =>
      db.transaction(async (tx) => {
        const [proposal] = rowsOf<ProposalRow>(
          await tx.execute(sql`
            SELECT *, expires_at <= now() AS past FROM routine_proposals
            WHERE id = ${input.proposalId}::uuid
              AND workspace_id = ${input.workspaceId}::uuid
            FOR UPDATE`),
        );
        if (proposal === undefined) {
          throw new Error("routine proposal store: proposal lost");
        }
        if (proposal.state === "started") return "already_started";
        if (proposal.state === "expired") return "expired";
        if (proposal.past) {
          await tx.execute(sql`
            UPDATE routine_proposals SET state = 'expired'
            WHERE id = ${proposal.id}::uuid`);
          return "expired";
        }
        const lost = await lostRight(
          tx,
          {
            workspaceId: proposal.workspace_id,
            agentId: proposal.agent_id,
            userId: input.createdByUserId,
          },
          ["session.submit"],
        );
        if (lost !== null) return "refused";
        if (
          !(await lockedTeamStands(tx, proposal.agent_id, input.teamChangedAt))
        ) {
          return "team_changed";
        }
        const { draft } = proposal;
        const told = await updatesHeld(tx, {
          sessions: [],
          turns: [proposal.turn_id],
        });
        const made = {
          toldUpdates: told.map((update) => ({
            work_id: update.id,
            channel_ids: update.channels,
            told_words: update.words,
          })),
          id: randomUUID(),
          workspaceId: proposal.workspace_id,
          agentId: proposal.agent_id,
          createdByUserId: input.createdByUserId,
          name: normalizeSessionTitle(draft.name),
          instructions: draft.instructions,
          foundBySearch: proposal.found_by_search,
          schedule: input.schedule,
          timeZone: input.timeZone,
          installationId: proposal.installation_id,
          channelId: proposal.channel_id,
          threadTs: proposal.thread_ts,
          talk: null,
          runTokenMax: draft.runTokenMax,
          kind: draft.sources === undefined ? "task" : "look_around",
          sources: draft.sources?.map(watchedSource) ?? null,
          nextRunAt: input.nextRunAt,
        } satisfies RoutineCreateInput;
        const routine = await insertRoutine(tx, made, input.audit.principal);
        await writeSucceededReceipt(tx, input.audit.principal, {
          id: input.audit.receiptId,
          operation: CREATE_OPERATION,
          resource: { kind: "routine", id: routine.id },
          workspaceId: routine.workspaceId,
          result: {
            routine_id: routine.id,
            name: routine.name,
            schedule_kind: routine.schedule.kind,
            time_zone: routine.timeZone,
            channel_id: routine.channelId,
            thread_ts: routine.threadTs,
            run_token_max: routine.runTokenMax,
            routine_proposal_id: proposal.id,
          },
        });
        await tx.execute(sql`
          UPDATE routine_proposals SET state = 'started',
            started_by_user_id = ${input.createdByUserId}::uuid,
            started_at = now(), routine_id = ${routine.id}::uuid
          WHERE id = ${proposal.id}::uuid`);
        return "started";
      }),

    async expireDue({ limit, dryRun }) {
      const due = sql`
        SELECT id FROM routine_proposals
        WHERE state = 'open' AND expires_at <= now()
        ORDER BY expires_at, id LIMIT ${limit}`;
      const rows = rowsOf<
        Pick<ProposalRow, "id" | "workspace_id" | "agent_id" | "topic_id"> &
          Pick<ProposalRow, "turn_id"> & { expires_at: Date | string }
      >(
        await db.execute(
          dryRun
            ? sql`SELECT p.id, p.workspace_id, p.agent_id, p.topic_id,
                p.turn_id, p.expires_at
              FROM routine_proposals p WHERE p.id IN (${due})`
            : sql`UPDATE routine_proposals p SET state = 'expired'
              WHERE p.id IN (${due} FOR UPDATE SKIP LOCKED)
              RETURNING p.id, p.workspace_id, p.agent_id, p.topic_id,
                p.turn_id, p.expires_at`,
        ),
      );
      const earliest = [...rows].sort(
        (a, b) =>
          new Date(a.expires_at).getTime() - new Date(b.expires_at).getTime(),
      );
      return {
        expired: earliest.map((row) => ({
          proposalId: row.id as TaskProposalId,
          workspaceId: row.workspace_id,
          agentId: row.agent_id,
          topicId: row.topic_id as ClosedTaskProposal["topicId"],
          turnId: row.turn_id,
          routineRunId: null,
        })),
      };
    },
  };
}
