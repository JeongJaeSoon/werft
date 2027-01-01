import {
  type ConversationId,
  type ConversationInputId,
  type ConversationKind,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationScopeKey,
  type EngagementKind,
  type ScopeKey,
  scopeKeyOf,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  type ContextFragment,
  type ContextFragmentSource,
  type ContextRead,
  type ConversationKey,
  type ConversationTaskDraft,
  type JudgmentContexts,
  judgmentContexts,
  type SourceKey,
  type SummaryFoldContexts,
  sourceSetOf,
  storedSourceSet,
  summaryFoldContexts,
  TALK_RECENT_MESSAGES,
  TALK_THREADS_TOLD,
  type TalkMessage,
  type TalkRecordStore,
  type TopicTurnContexts,
  talkMessageSources,
  topicTurnContexts,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  leftJoinSession,
  sessionAlias,
  sessionHiddenByAdmin,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresChannelSummaryStore } from "./channel-summaries.ts";
import { lockedDeletedSource } from "./deleted-sources.ts";
import {
  topicHidden,
  topicHiddenAt,
  topicIdHidden,
} from "./hidden-conversations.ts";
import {
  ANSWER_DELETED,
  answersForLaterTurns,
  inputTexts,
  leftForLaterTurns,
  POSTS_OF_TURN,
} from "./input-texts.ts";
import { leftItsThread } from "./session-work.ts";
import { heldOf, talkMessages, talkThreads } from "./talk-messages.ts";
import { talkStretches } from "./topic-summaries.ts";

/** The conversation columns a fragment's scope is read off. */
type ConversationColumns = {
  workspace_id: string;
  agent_id: string;
  kind: ConversationKind;
  team_id: string | null;
  channel_id: string | null;
  person_user_id: string | null;
  managing_team_id: string | null;
};

/** What names the conversation of a row. */
function keyOfRow(row: ConversationColumns): ConversationKey {
  const of = { workspaceId: row.workspace_id, agentId: row.agent_id };
  switch (row.kind) {
    case "channel":
      return {
        ...of,
        kind: "channel",
        teamId: row.team_id as string,
        channelId: row.channel_id as string,
      };
    case "dm":
      return {
        ...of,
        kind: "dm",
        personUserId: row.person_user_id as string,
      };
    case "team":
      return {
        ...of,
        kind: "team",
        managingTeamId: row.managing_team_id as string,
      };
  }
}

/** The scope of the conversation row a fragment hangs off. */
const scopeOfRow = (row: ConversationColumns): ScopeKey =>
  conversationScopeKey(keyOfRow(row));

const conversationColumns = (alias: string) => {
  const c = sql.raw(alias);
  return sql`${c}.workspace_id, ${c}.agent_id, ${c}.kind, ${c}.team_id,
    ${c}.channel_id, ${c}.person_user_id, ${c}.managing_team_id`;
};

/** The one conversation `c` of its kind that `key` names. */
function rowOfKey(key: ConversationKey): SQL {
  switch (key.kind) {
    case "channel":
      return sql`c.team_id = ${key.teamId} AND c.channel_id = ${key.channelId}`;
    case "dm":
      return sql`c.person_user_id = ${key.personUserId}::uuid`;
    case "team":
      return sql`c.managing_team_id = ${key.managingTeamId}::uuid`;
  }
}

/** A judgment call's context, read through the assembler. */
export function createPostgresJudgmentContexts(db: Database): JudgmentContexts {
  return judgmentContexts(createPostgresContextFragmentSource(db));
}

/** What a summary fold reads, through the assembler. */
export function createPostgresSummaryFoldContexts(
  db: Database,
): SummaryFoldContexts {
  return summaryFoldContexts(createPostgresContextFragmentSource(db));
}

/** A topic turn's context, through the assembler, and its delete checks. */
export function createPostgresTopicTurnContexts(
  db: Database,
  sharingNow: Parameters<typeof topicTurnContexts>[1],
  postTexts?: Parameters<typeof topicTurnContexts>[2],
): TopicTurnContexts {
  return topicTurnContexts(
    createPostgresContextFragmentSource(db),
    sharingNow,
    postTexts,
  );
}

export function createPostgresContextFragmentSource(
  db: Database,
): ContextFragmentSource {
  return {
    async conversationOf(ref: {
      workspaceId: string;
      agentId: string;
      conversationId: ConversationId;
    }): Promise<ConversationKey | null> {
      const [row] = rowsOf<ConversationColumns>(
        await db.execute(sql`
          SELECT ${conversationColumns("c")} FROM conversations c
          WHERE c.id = ${ref.conversationId}::uuid
            AND c.workspace_id = ${ref.workspaceId}::uuid
            AND c.agent_id = ${ref.agentId}::uuid`),
      );
      return row === undefined ? null : keyOfRow(row);
    },

    async channelHeard(channel) {
      const [row] = rowsOf<{
        external_shared: boolean;
        external_shared_at: Date | string | null;
      }>(
        await db.execute(sql`
          SELECT b.external_shared, b.external_shared_at
          FROM surface_bindings b
          JOIN slack_installations i ON i.id = b.installation_id
          WHERE b.agent_id = ${channel.agentId}::uuid AND b.surface = 'slack'
            AND b.external_surface_id = ${channel.channelId}
            AND b.status = 'ready'
            AND i.workspace_id = ${channel.workspaceId}::uuid
            AND i.team_id = ${channel.teamId} AND i.status = 'verified'`),
      );
      return row === undefined
        ? null
        : {
            externalShared: row.external_shared,
            sharingObservedAt:
              row.external_shared_at === null
                ? null
                : new Date(row.external_shared_at),
          };
    },

    async recordsDeletedAt(ref: {
      workspaceId: string;
      agentId: string;
      conversationId: ConversationId;
      topicId: ConversationTopicId;
    }): Promise<Date | null> {
      const [row] = rowsOf<{ records_deleted_at: Date | string | null }>(
        await db.execute(sql`
          SELECT GREATEST(c.records_deleted_at, (
            SELECT max(d.marked_at)
            FROM conversation_topics t
            JOIN deleted_sources d ON d.workspace_id = t.workspace_id
              AND d.team_id = t.slack_team_id
              AND d.channel_id = t.slack_channel_id
            JOIN slack_outbox o ON o.channel_id = d.channel_id
              AND o.slack_ts = d.ts
            JOIN conversation_turns ct ON ct.id = o.conversation_turn_id
            WHERE t.id = ${ref.topicId}::uuid AND ct.conversation_id = c.id
              -- A turn that decided nothing left its thread a notice instead.
              AND ct.state = 'decided' AND ${POSTS_OF_TURN}
          ), (
            -- A talk goes on from a summary that names none of its messages:
            -- any of its DM's deleted since may be in what it was told.
            SELECT max(d.marked_at)
            FROM conversation_topics t
            JOIN deleted_sources d ON d.workspace_id = t.workspace_id
              AND d.team_id = t.slack_team_id
              AND d.channel_id = t.slack_channel_id
            WHERE t.conversation_id = c.id AND EXISTS (
              SELECT 1 FROM conversation_topics f
              WHERE f.id = ${ref.topicId}::uuid AND f.floor
                AND f.conversation_id = c.id)
          ), (
            -- Nor does it go on knowing of a thread an owner hid since.
            SELECT max(${topicHiddenAt(sql`t.id`)})
            FROM conversation_topics t
            WHERE t.conversation_id = c.id AND NOT t.floor AND EXISTS (
              SELECT 1 FROM conversation_topics f
              WHERE f.id = ${ref.topicId}::uuid AND f.floor
                AND f.conversation_id = c.id)
          )) AS records_deleted_at
          FROM conversations c
          WHERE c.id = ${ref.conversationId}::uuid
            AND c.workspace_id = ${ref.workspaceId}::uuid
            AND c.agent_id = ${ref.agentId}::uuid`),
      );
      return row?.records_deleted_at == null
        ? null
        : new Date(row.records_deleted_at);
    },

    anyDeleted(
      workspaceId: string,
      sources: readonly SourceKey[],
    ): Promise<boolean> {
      return db.transaction(
        async (tx) =>
          (await lockedDeletedSource(tx, {
            workspaceId,
            sessionId: null,
            sources: storedSourceSet({
              direct: [...sources],
              inherited: [],
              overflow: false,
            }),
            throughTurn: null,
          })) !== null,
      );
    },

    read(
      key: ConversationKey,
      options?: { topicId?: ConversationTopicId; turnId?: ConversationTurnId },
    ): Promise<ContextRead> {
      return db.transaction(async (tx) => {
        const [conversation] = rowsOf<ConversationColumns & { id: string }>(
          await tx.execute(sql`
            SELECT c.id, ${conversationColumns("c")} FROM conversations c
            WHERE c.workspace_id = ${key.workspaceId}::uuid
              AND c.agent_id = ${key.agentId}::uuid
              AND c.kind = ${key.kind} AND ${rowOfKey(key)}`),
        );
        if (conversation === undefined) return { fragments: [], unreadable: 0 };
        if (conversation.kind === "team") {
          return options?.topicId === undefined
            ? { fragments: [], unreadable: 0 }
            : teamTalkRead(tx, conversation, options.topicId, options.turnId);
        }
        const fragments: ContextFragment[] = [];
        let summaryVersion: number | undefined;

        if (
          conversation.person_user_id !== null &&
          options?.topicId !== undefined &&
          (await isFloor(tx, conversation.id, options.topicId))
        ) {
          return talkRead(
            tx,
            {
              ...conversation,
              personUserId: conversation.person_user_id,
            },
            options.topicId,
            options.turnId,
          );
        }

        // Every agent of the channel reads its one summary.
        if (conversation.kind === "channel") {
          const place = {
            workspaceId: conversation.workspace_id,
            teamId: conversation.team_id as string,
            channelId: conversation.channel_id as string,
          };
          const summary =
            await createPostgresChannelSummaryStore(tx).read(place);
          summaryVersion = summary?.version ?? 0;
          const scope = scopeKeyOf({ kind: "channel", ...place });
          for (const line of summary?.lines ?? []) {
            fragments.push({
              kind: "channel_summary_line",
              scope,
              sources: line.sources.map((source) => ({
                inputId: source.inputId,
                place: {
                  teamId: source.teamId,
                  channelId: source.channelId,
                  ts: source.ts,
                },
              })),
              lineId: line.id,
              sourceAt: line.sources.map((source) => source.at),
              text: line.text,
              writtenByAgentId: line.writtenByAgentId,
              writtenAt: line.writtenAt,
            });
          }
        }

        // An engagement is the conversation's through its session's parent
        // or its conversation turn's conversation; a channel one must be of
        // a message in that channel too, and of no session that left its
        // thread there.
        const engagements = rowsOf<
          ConversationColumns & {
            engagement_kind: EngagementKind;
            session_id: string | null;
            conversation_turn_id: ConversationTurnId | null;
            created_at: Date | string;
            e_team_id: string;
            e_channel_id: string;
            ts: string;
          }
        >(
          await tx.execute(sql`
            SELECT e.kind AS engagement_kind, e.session_id,
              e.conversation_turn_id, e.created_at,
              e.team_id AS e_team_id, e.channel_id AS e_channel_id, e.ts,
              ${conversationColumns("c")}
            FROM conversation_engagements e
            ${leftJoinSession("e.session_id")}
            LEFT JOIN conversation_turns ct ON ct.id = e.conversation_turn_id
            JOIN conversations c
              ON c.id = COALESCE(s.parent_conversation_id, ct.conversation_id)
            WHERE c.id = ${conversation.id}::uuid
              AND e.workspace_id = c.workspace_id AND e.agent_id = c.agent_id
              AND (c.kind = 'dm'
                OR (e.team_id = c.team_id AND e.channel_id = c.channel_id
                  AND NOT ${leftItsThread(sessionAlias("s"))}))
              AND NOT ${topicIdHidden(sql`ct.topic_id`)}
              AND NOT ${sessionHiddenByAdmin(sql`e.session_id`)}
            ORDER BY e.created_at, e.ts`),
        );
        for (const row of engagements) {
          fragments.push({
            kind: "engagement",
            scope: scopeOfRow(row),
            sources: [
              {
                inputId: null,
                place: {
                  teamId: row.e_team_id,
                  channelId: row.e_channel_id,
                  ts: row.ts,
                },
              },
            ],
            engagementKind: row.engagement_kind,
            target:
              row.session_id !== null
                ? { kind: "session", sessionId: row.session_id }
                : {
                    kind: "conversation_turn",
                    turnId: row.conversation_turn_id as ConversationTurnId,
                  },
            at: new Date(row.created_at),
          });
        }

        // A topic's earlier answers: its own turns' only, each judged by
        // every source it came from. A turn an owner deleted is no row.
        if (options?.topicId !== undefined) {
          const turns = rowsOf<
            ConversationColumns & {
              turn_id: ConversationTurnId;
              sources: unknown;
              told: unknown;
              ended_at: Date | string;
            }
          >(
            await tx.execute(sql`
              SELECT ct.id AS turn_id, ct.sources, ct.told, ct.ended_at,
                ${conversationColumns("c")}
              FROM conversation_turns ct
              JOIN conversations c ON c.id = ct.conversation_id
              WHERE c.id = ${conversation.id}::uuid
                AND ct.topic_id = ${options.topicId}::uuid
                AND ct.workspace_id = c.workspace_id
                AND ct.agent_id = c.agent_id
                AND ct.state = 'decided' AND ct.ended_at IS NOT NULL
                AND NOT ${ANSWER_DELETED}
              ORDER BY ct.ended_at, ct.id`),
          );
          const answers = await answersForLaterTurns(
            tx,
            turns.map((row) => row.turn_id),
          );
          for (const row of turns) {
            const answer = answers.get(row.turn_id);
            if (answer === undefined) continue;
            const set = sourceSetOf(row.sources);
            // Past its list, a deleted source would not be seen.
            if (set.overflow) continue;
            fragments.push({
              kind: "conversation_turn",
              scope: scopeOfRow(row),
              sources: [...set.direct, ...set.inherited],
              turnId: row.turn_id,
              answer: answer.text,
              posted: answer.posted,
              held: heldOf(row.told),
              endedAt: new Date(row.ended_at),
            });
          }
          // A thread has one proposal open at a time, but for an introduction's
          // post, whose open tasks all opened together: the first offered.
          const [proposal] = rowsOf<
            ConversationColumns & {
              proposal_id: TaskProposalId;
              draft: ConversationTaskDraft | null;
              opened_at: Date | string;
              source_ts: string;
            }
          >(
            await tx.execute(sql`
              SELECT p.id AS proposal_id,
                CASE WHEN NOT ${ANSWER_DELETED}
                  THEN ${leftForLaterTurns(sql`p.draft`)} END AS draft,
                p.opened_at, p.source_ts,
                ${conversationColumns("c")}
              FROM task_proposals p
              JOIN conversations c ON c.id = p.conversation_id
              JOIN conversation_turns ct ON ct.id = p.turn_id
              WHERE c.id = ${conversation.id}::uuid
                AND p.topic_id = ${options.topicId}::uuid
                AND p.agent_id = c.agent_id
                AND p.state = 'open' AND p.expires_at > now()
              ORDER BY p.opened_at DESC, p.seq LIMIT 1`),
          );
          if (proposal !== undefined && conversation.kind === "channel") {
            fragments.push({
              kind: "open_proposal",
              scope: scopeOfRow(proposal),
              sources: [
                {
                  inputId: null,
                  place: {
                    teamId: conversation.team_id as string,
                    channelId: conversation.channel_id as string,
                    ts: proposal.source_ts,
                  },
                },
              ],
              proposalId: proposal.proposal_id,
              draft: proposal.draft,
              openedAt: new Date(proposal.opened_at),
            });
          }
        }

        // A buffered message is the conversation's through its topic. One
        // whose time is up and not yet purged is not read.
        const buffered = rowsOf<
          ConversationColumns & {
            input_id: ConversationInputId;
            requester_kind: string;
            requester_id: string;
            received_at: Date | string;
            body_edited_at: Date | string | null;
            slack_team_id: string;
            slack_channel_id: string;
            slack_ts: string;
          }
        >(
          // Read before the bodies: an edit in between leaves an edit time
          // older than the body, which only drops a line made from it.
          await tx.execute(sql`
            SELECT i.id AS input_id, i.requester_kind, i.requester_id,
              i.received_at, i.body_edited_at,
              i.slack_team_id, i.slack_channel_id, i.slack_ts,
              ${conversationColumns("c")}
            FROM conversation_inputs i
            JOIN conversation_topics t ON t.id = i.topic_id
            JOIN conversations c ON c.id = t.conversation_id
            WHERE c.id = ${conversation.id}::uuid
              AND i.agent_id = c.agent_id
              AND i.buffer_expires_at > now()
              AND NOT ${topicHidden("t")}
            ORDER BY i.received_at, i.id`),
        );
        const texts = await inputTexts(
          tx,
          buffered.map((row) => row.input_id),
        );
        let unreadable = 0;
        for (const row of buffered) {
          const body = texts.get(row.input_id);
          if (body === undefined) {
            unreadable += 1;
            continue;
          }
          fragments.push({
            kind: "buffered_message",
            scope: scopeOfRow(row),
            sources: [
              {
                inputId: row.input_id,
                place: {
                  teamId: row.slack_team_id,
                  channelId: row.slack_channel_id,
                  ts: row.slack_ts,
                },
              },
            ],
            inputId: row.input_id,
            body,
            editedAt:
              row.body_edited_at === null ? null : new Date(row.body_edited_at),
            poster: { kind: row.requester_kind, id: row.requester_id },
            receivedAt: new Date(row.received_at),
          });
        }

        const kept = await withoutDeletedSources(
          tx,
          conversation.workspace_id,
          fragments,
        );
        return {
          fragments: kept,
          unreadable: unreadable + fragments.length - kept.length,
          ...(summaryVersion === undefined ? {} : { summaryVersion }),
        };
      });
    },
  };
}

async function isFloor(
  tx: Database,
  conversationId: string,
  topicId: ConversationTopicId,
): Promise<boolean> {
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversation_topics tp
        WHERE tp.id = ${topicId}::uuid AND tp.floor
          AND tp.conversation_id = ${conversationId}::uuid`),
    ).length > 0
  );
}

/** What a DM's own talk is gone on with from, for its person alone. */
async function talkRead(
  tx: Database,
  conversation: ConversationColumns & { id: string; personUserId: string },
  topicId: ConversationTopicId,
  before: ConversationTurnId | undefined,
): Promise<ContextRead> {
  const scope = scopeOfRow(conversation);
  // The messages first: one summed up meanwhile is then told twice, not lost.
  const messages = await talkMessages(
    tx,
    { floorTopicId: topicId },
    {
      limit: TALK_RECENT_MESSAGES,
      newest: true,
      ...(before === undefined ? {} : { before }),
    },
  );
  const stretches = await talkStretches(tx, topicId);
  // Every turn is told of these, whatever it is about: one that needs what work
  // called for by one not known to be a member came to looks it up. Nor is it
  // told a title made of the work's words.
  const threads = (await talkThreads(tx, conversation, TALK_THREADS_TOLD)).map(
    (thread) =>
      thread.unknownCaller === undefined
        ? thread
        : {
            ...thread,
            result: null,
            ...(!thread.namedByPerson && { title: null, titleSources: [] }),
            sources: thread.namedByPerson ? thread.titleSources : [],
          },
  );
  const { workspace_id: workspaceId } = conversation;
  // Every mark lock at once, in their one order: the two below take no other.
  await deletedAmong(tx, workspaceId, [
    ...messages.flatMap(talkMessageSources),
    ...threads.flatMap(({ sources }) => sources),
  ]);
  const keptMessages = await messagesNotDeleted(tx, workspaceId, messages);
  const keptThreads = await withoutDeletedSources(tx, workspaceId, threads);
  return {
    // No sources of its own: a mark of any message it sums up removes it.
    fragments: [
      ...stretches.map(
        (stretch): ContextFragment => ({
          kind: "talk_summary",
          scope,
          sources: [],
          stretch,
        }),
      ),
      ...keptThreads.map(
        (thread): ContextFragment => ({
          kind: "talk_thread",
          scope,
          sources:
            thread.result === null ? thread.titleSources : thread.sources,
          thread,
        }),
      ),
      ...keptMessages.map(
        (message): ContextFragment => ({
          kind: "talk_message",
          scope,
          sources: talkMessageSources(message),
          message,
        }),
      ),
    ],
    unreadable:
      messages.length -
      keptMessages.length +
      threads.length -
      keptThreads.length,
  };
}

/**
 * What a team's talk is gone on with from: its latest messages, each with who
 * wrote it, and none of what came of its work.
 */
async function teamTalkRead(
  tx: Database,
  conversation: ConversationColumns & { id: string },
  topicId: ConversationTopicId,
  before: ConversationTurnId | undefined,
): Promise<ContextRead> {
  const messages = await talkMessages(
    tx,
    { floorTopicId: topicId },
    {
      limit: TALK_RECENT_MESSAGES,
      newest: true,
      ...(before === undefined ? {} : { before }),
    },
  );
  const kept = await messagesNotDeleted(
    tx,
    conversation.workspace_id,
    messages,
  );
  const writers = await messageWriters(
    tx,
    kept.map(({ id }) => id),
  );
  return {
    fragments: kept.map((message): ContextFragment => {
      const writer = writers.get(message.id);
      return {
        kind: "talk_message",
        scope: scopeOfRow(conversation),
        sources: talkMessageSources(message),
        message:
          message.said === null || writer === undefined
            ? message
            : { ...message, said: `${writer}: ${message.said}` },
      };
    }),
    unreadable: messages.length - kept.length,
  };
}

/** Who wrote each of the messages, by the name they go by now. */
async function messageWriters(
  tx: Database,
  ids: readonly ConversationInputId[],
): Promise<Map<ConversationInputId, string>> {
  if (ids.length === 0) return new Map();
  return new Map(
    rowsOf<{ id: ConversationInputId; name: string }>(
      await tx.execute(sql`
        SELECT i.id, u.display_name AS name
        FROM conversation_inputs i
        JOIN users u ON u.id::text = i.requester_id
        WHERE i.id = ANY(${`{${ids.join(",")}}`}::uuid[])
          AND i.requester_kind = 'user' AND u.display_name IS NOT NULL`),
    ).map(({ id, name }) => [id, name]),
  );
}

/**
 * The messages none of whose sources Slack deleted. An answer that read one
 * deleted since goes alone: what the person wrote did not come from it.
 */
async function messagesNotDeleted(
  tx: Database,
  workspaceId: string,
  messages: readonly TalkMessage[],
): Promise<TalkMessage[]> {
  const withSources = (message: TalkMessage) => ({
    message,
    sources: talkMessageSources(message),
  });
  const told = messages.map(withSources);
  const kept = await withoutDeletedSources(tx, workspaceId, told);
  const left = told.map((each) =>
    kept.includes(each) ? each : withSources({ ...each.message, answer: null }),
  );
  return (await withoutDeletedSources(tx, workspaceId, left)).map(
    ({ message }) => message,
  );
}

/** What a DM's record holds, for the DM's own turns. */
export function createPostgresTalkRecordStore(db: Database): TalkRecordStore {
  return {
    page({ workspaceId, conversationId, turnId, limit, ...at }) {
      return db.transaction(async (tx) => {
        const messages = await talkMessages(
          tx,
          { conversationId },
          { limit: limit + 1, newest: true, before: turnId, ...at },
        );
        // Oldest first: the one past the limit is the first.
        const asked = messages.slice(-limit);
        return {
          messages: await messagesNotDeleted(tx, workspaceId, asked),
          olderThan: messages.length > limit ? (asked[0]?.id ?? null) : null,
        };
      });
    },
  };
}

/**
 * Drops each fragment with a source Slack deleted. The first call takes every
 * source's mark lock, in the one order lockedDeletedSource keeps, and finds
 * whether any is deleted at all; only then is each fragment judged, under locks
 * this transaction already holds.
 */
export async function withoutDeletedSources<T extends { sources: SourceKey[] }>(
  tx: Database,
  workspaceId: string,
  fragments: T[],
): Promise<T[]> {
  const all = fragments.flatMap((fragment) => fragment.sources);
  if ((await deletedAmong(tx, workspaceId, all)) === null) return fragments;
  const kept: T[] = [];
  for (const fragment of fragments) {
    if ((await deletedAmong(tx, workspaceId, fragment.sources)) === null) {
      kept.push(fragment);
    }
  }
  return kept;
}

const deletedAmong = (tx: Database, workspaceId: string, direct: SourceKey[]) =>
  lockedDeletedSource(tx, {
    workspaceId,
    sessionId: null,
    sources: storedSourceSet({ direct, inherited: [], overflow: false }),
    throughTurn: null,
  });
