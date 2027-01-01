import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import {
  type AuthorStanding,
  isStoredSourceSet,
  type MemoryTurnReach,
  mergeSources,
  type SourceKey,
  type StoredSourceSet,
  sameSource,
  sourceSetOf,
  storedSourceSet,
  type TalkHeld,
  type TalkToldStore,
  type WebTaskDrafted,
  type WebTaskDraftStart,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { memoryLevelsOf } from "../agents/index.ts";
import type { MemoryReaders } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  conversationMemory,
  creditedRequesterKindOf,
  sessionAlias,
  threadOfTalk,
  type WebAddressBox,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { textAuthorsFor } from "../surface/index.ts";
import { keepStartedAddresses } from "./assistant-words.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import { lockedTopicHidden } from "./hidden-conversations.ts";
import { JUDGMENT_BUFFER_TTL_MS } from "./judgment-buffer.ts";
import { handedUnknownMemory } from "./talk-messages.ts";
import { wokenTurns } from "./turn-asks.ts";
import { takeUpdates } from "./work-reads.ts";

/** A web turn whose task its person starts from a draft. */
type DraftingTurn = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  requesterUserId: string;
};

/**
 * The topic's turns up to this one that the draft may be made of, as
 * conversation_turns `ct`: each is given what the ones before it said. One
 * that ended before it called its model saw nothing.
 */
const turnsBehind = ({
  turnId,
  topicId,
}: Pick<DraftingTurn, "turnId" | "topicId">) => sql`
  FROM conversation_turns ct
  JOIN conversation_turns asked ON asked.id = ${turnId}::uuid
    AND (ct.created_at, ct.id) <= (asked.created_at, asked.id)
  WHERE ct.topic_id = ${topicId}::uuid AND ct.origin = 'm2'
    AND NOT (ct.state = 'no_decision' AND NOT EXISTS (
      SELECT 1 FROM conversation_turn_permits p WHERE p.turn_id = ct.id))`;

/** Whether the turn `ct` read other channels, or was told of the agent's work. */
const READ_FROM_OTHERS = sql`(EXISTS (
    SELECT 1 FROM conversation_turn_channel_reads r WHERE r.turn_id = ct.id)
  OR EXISTS (SELECT 1 FROM agent_work_reads w WHERE w.turn_id = ct.id))`;

/**
 * All those turns came from: their own sources, and the Slack messages of the
 * whole DM a turn may have been given beside them while they were kept. Every
 * one counts as read by the draft itself.
 */
async function sourcesBehind(
  db: Database,
  turn: DraftingTurn,
): Promise<StoredSourceSet> {
  const behind = rowsOf<{ sources: unknown }>(
    await db.execute(sql`
      SELECT ct.sources ${turnsBehind(turn)} ORDER BY ct.created_at, ct.id`),
  );
  const beside = rowsOf<{ team_id: string; channel_id: string; ts: string }>(
    await db.execute(sql`
      SELECT i.slack_team_id AS team_id, i.slack_channel_id AS channel_id,
        i.slack_ts AS ts
      FROM conversation_inputs i
      JOIN conversation_topics tp ON tp.id = i.topic_id
      WHERE tp.conversation_id = ${turn.conversationId}::uuid
        AND i.client_message_id IS NULL AND i.slack_ts IS NOT NULL
        AND EXISTS (SELECT 1 ${turnsBehind(turn)}
          AND i.received_at <= coalesce(ct.ended_at, now())
          AND i.received_at >= ct.created_at
            - ${JUDGMENT_BUFFER_TTL_MS} * interval '1 millisecond')
      ORDER BY i.received_at, i.id`),
  );
  const sets = behind.map(({ sources }) => sourceSetOf(sources));
  const merged = mergeSources([
    ...sets.map(({ direct, inherited }) => [...direct, ...inherited]),
    beside.map(
      (row): SourceKey => ({
        inputId: null,
        place: { teamId: row.team_id, channelId: row.channel_id, ts: row.ts },
      }),
    ),
  ]);
  return (
    storedSourceSet({
      direct: merged.keys,
      inherited: [],
      // A turn that names nothing came from something no longer told.
      overflow:
        merged.overflow ||
        sets.some((set) => set.overflow || set.direct.length === 0),
    }) ?? { direct: [], inherited: [], overflow: true }
  );
}

/** `PendingWebTask.drafted` of an `unclear` task. */
export async function webTaskDrafted(
  db: Database,
  turn: DraftingTurn,
): Promise<WebTaskDrafted> {
  const [shown] = rowsOf<{
    body: string;
    accepted_body: string | null;
    sources: unknown;
  }>(
    await db.execute(sql`
      SELECT body, accepted_body, sources FROM web_task_drafts
      WHERE turn_id = ${turn.turnId}::uuid`),
  );
  const readIn = rowsOf<{ id: ConversationTurnId }>(
    await db.execute(sql`
      SELECT ct.id ${turnsBehind(turn)}
        AND ${READ_FROM_OTHERS}
      ORDER BY ct.created_at, ct.id`),
  ).map(({ id }) => id);
  if (shown === undefined) {
    return { shown: null, sources: await sourcesBehind(db, turn), readIn };
  }
  if (!isStoredSourceSet(shown.sources)) {
    throw new Error("A web task's draft names no sources");
  }
  return {
    shown: { body: shown.body, acceptedBody: shown.accepted_body },
    sources: shown.sources,
    readIn,
  };
}

/** The draft its person's DM shows; the first one written stands. */
export async function recordTaskDraft(
  tx: Database,
  turnId: ConversationTurnId,
  draft: {
    readonly body: string;
    readonly repository: string | null;
    readonly sources: StoredSourceSet;
  },
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO web_task_drafts (turn_id, body, repository, sources)
    VALUES (${turnId}::uuid, ${draft.body}, ${draft.repository},
      ${JSON.stringify(draft.sources)}::jsonb)
    ON CONFLICT (turn_id) DO NOTHING`);
}

/**
 * `WebTaskStore.readsItsMemory`, the one place it is judged: the folders whose
 * files those turns, and the DM's sessions they are told of, were handed must
 * all be ones a new session of the DM reads by who reads and wrote its first
 * words. What was handed and not kept is not one of them.
 */
export async function draftMemoryRead(
  db: Database,
  turn: DraftingTurn,
  sources: StoredSourceSet,
  standings: readonly AuthorStanding[],
  readers: MemoryReaders,
): Promise<boolean> {
  return handedMemoryRead(db, turn, sources, standings, readers, sql`true`);
}

/** `draftMemoryRead`, of the DM's sessions `s` that `told` picks. */
async function handedMemoryRead(
  db: Database,
  turn: DraftingTurn,
  sources: StoredSourceSet,
  standings: readonly AuthorStanding[],
  readers: MemoryReaders,
  told: SQL,
): Promise<boolean> {
  const { conversationId } = turn;
  const s = sessionAlias("s");
  const handed = rowsOf<{ folder_ids: string[] | null }>(
    await db.execute(sql`
      SELECT ct.memory_folder_ids AS folder_ids ${turnsBehind(turn)}
      UNION ALL
      SELECT CASE t.memory_access WHEN 'off' THEN '{}'::uuid[]
        ELSE t.memory_folder_ids END
      FROM sessions ${s} JOIN turns t ON t.session_id = ${s}.id
      WHERE (${s}.parent_conversation_id = ${conversationId}::uuid
          OR ${threadOfTalk(s, sql`${conversationId}::uuid`)})
        AND t.started_at IS NOT NULL AND ${told}`),
  );
  if (handed.some(({ folder_ids: ids }) => ids === null)) return false;
  const seen = handed.flatMap(({ folder_ids: ids }) => ids ?? []);
  return readsFolders(db, turn, sources, standings, readers, seen);
}

/** Whether a new session of the DM reads every one of the folders `seen`. */
export async function readsFolders(
  db: Database,
  turn: Pick<
    DraftingTurn,
    "workspaceId" | "agentId" | "conversationId" | "requesterUserId"
  >,
  sources: StoredSourceSet,
  standings: readonly AuthorStanding[],
  readers: MemoryReaders,
  seen: readonly string[],
): Promise<boolean> {
  if (seen.length === 0) return true;
  const { workspaceId, agentId, conversationId, requesterUserId } = turn;
  const [levels] = rowsOf<{
    agent_access: MemoryTurnReach["agentAccess"] | null;
    ceiling: MemoryTurnReach["ceiling"];
  }>(await db.execute(sql`SELECT ${memoryLevelsOf(agentId, workspaceId)}`));
  if (levels === undefined || levels.agent_access === null) return false;
  const kindOf = (userId: string) =>
    creditedRequesterKindOf(db, workspaceId, {
      requesterKind: "user",
      requesterId: userId,
      requesterAuth: null,
    });
  const kinds = [await kindOf(requesterUserId)];
  for (const author of await textAuthorsFor(db, {
    workspaceId,
    sources,
    standings,
  })) {
    if (author.kind === "agent") continue;
    if (author.kind === "user") kinds.push(await kindOf(author.id));
    else {
      kinds.push(
        author.standing === "unrecorded" ? "unknown" : author.standing,
      );
    }
  }
  const read = await conversationMemory(
    db,
    { workspaceId, agentId },
    conversationId,
    {
      agentAccess: levels.agent_access,
      ceiling: levels.ceiling,
      requesterKind: "user",
      askerKind:
        kinds.find((kind) => kind !== null && kind !== "member") ?? null,
    },
    readers,
  );
  const reads = new Set(read.map(({ id }) => id));
  return seen.every((id) => reads.has(id));
}

/** What a DM's turn held when it was handed out, and may give its thread. */
export function createTalkToldStoreWith(
  db: Database,
  readers: MemoryReaders,
): TalkToldStore & {
  keepTold(turnId: ConversationTurnId, held: TalkHeld): Promise<void>;
} {
  return {
    keepTold(turnId, { sources, notes, work }) {
      const listed = storedSourceSet(sources) ?? { direct: [], inherited: [] };
      return db.transaction(async (tx) => {
        // What woke a turn, work handed on or its own plan, may be made of what
        // an earlier turn held; and one handed out again may have read the notes.
        await tx.execute(sql`
          UPDATE conversation_turns ct SET told = jsonb_build_object(
            'sources', ${JSON.stringify(listed)}::jsonb,
            'notes', ${notes}::boolean
              OR coalesce((ct.told->>'notes')::boolean, false)
              OR EXISTS (SELECT 1 FROM ${wokenTurns} woke
                WHERE woke.turn_id = ct.id))
          WHERE ct.id = ${turnId}::uuid`);
        // Told of each, and of none that one not known called for what it came to.
        await takeUpdates(tx, { turnId }, { sessions: work });
      });
    },

    async told(turnId) {
      const [turn] = rowsOf<{
        told: { sources: unknown; notes: boolean } | null;
        topic_id: ConversationTopicId | null;
      }>(
        await db.execute(sql`
          SELECT told, topic_id FROM conversation_turns
          WHERE id = ${turnId}::uuid`),
      );
      if (!turn?.told || turn.topic_id === null) return null;
      if (!isStoredSourceSet(turn.told.sources)) return null;
      const sources = sourceSetOf(turn.told.sources);
      const keys = [...sources.direct, ...sources.inherited];
      // Told of by the message it answered: what it said goes along with that.
      const reading = rowsOf<{ id: ConversationTurnId; sources: unknown }>(
        await db.execute(sql`
          SELECT ct.id, ct.sources
          ${turnsBehind({ turnId, topicId: turn.topic_id })}
            AND ct.id <> asked.id
            AND ${READ_FROM_OTHERS}
          ORDER BY ct.created_at, ct.id`),
      );
      return {
        sources,
        notes: turn.told.notes,
        readIn: reading
          .filter(({ sources: of }) => {
            const { direct, inherited, overflow } = sourceSetOf(of);
            return (
              overflow ||
              [...direct, ...inherited].some((key) =>
                keys.some((each) => sameSource(each, key)),
              )
            );
          })
          .map(({ id }) => id),
      };
    },

    // The talk is told no result of a session whose memory is not known.
    readsItsMemory: (ask, sources, standings) =>
      handedMemoryRead(
        db,
        ask,
        sources,
        standings,
        readers,
        sql`NOT ${handedUnknownMemory(sql`t.session_id`)}`,
      ),
  };
}

/** A person starting the draft their DM shows. */
export function createPostgresWebTaskDrafts(
  db: Database,
  box: WebAddressBox,
): { start: WebTaskDraftStart } {
  return {
    start: (request) =>
      db.transaction(async (tx) => {
        const [draft] = rowsOf<{
          topic_id: ConversationTopicId;
          body: string;
          sources: StoredSourceSet;
          accepted_body: string | null;
          settled: boolean;
        }>(
          await tx.execute(sql`
            SELECT t.topic_id, d.body, d.sources, d.accepted_body,
              t.task_effect IS NOT NULL AS settled
            FROM web_task_drafts d
            JOIN conversation_turns t ON t.id = d.turn_id
            WHERE d.turn_id = ${request.turnId}::uuid
              AND t.workspace_id = ${request.workspaceId}::uuid
              AND t.agent_id = ${request.agentId}::uuid
              AND t.conversation_id = ${request.conversationId}::uuid
              AND t.requester_kind = 'user'
              AND t.requester_id = ${request.requesterUserId.toLowerCase()}
            FOR UPDATE OF d`),
        );
        if (draft === undefined) return "not_found";
        if (await lockedTopicHidden(tx, draft.topic_id)) return "not_found";
        if (draft.accepted_body !== null) {
          return draft.accepted_body === request.text ? "started" : "conflict";
        }
        if (draft.settled || draft.body !== request.draft) return "conflict";
        const deleted = await lockedDeletedSource(tx, {
          workspaceId: request.workspaceId,
          sessionId: null,
          sources: draft.sources,
          throughTurn: null,
        });
        if (deleted !== null) return "conflict";
        await tx.execute(sql`
          UPDATE web_task_drafts
          SET accepted_body = ${request.text}, accepted_at = now()
          WHERE turn_id = ${request.turnId}::uuid`);
        await keepStartedAddresses(tx, box, request.turnId, request.text);
        // Back in the pass that opens a turn's task.
        await tx.execute(sql`
          UPDATE conversation_turns
          SET slack_status_reset_at = NULL, web_effects_due = true
          WHERE id = ${request.turnId}::uuid`);
        await wakeSlack(tx, "turn_ended");
        return "started";
      }),
  };
}
