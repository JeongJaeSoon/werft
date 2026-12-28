import { randomUUID } from "node:crypto";
import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnDecision,
  type ConversationTurnId,
  type ConversationTurnState,
  DEFAULT_USER_LOCALE,
  type TaskProposalId,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ChannelIntroductionDraft,
  type ChannelIntroductionTurnStore,
  channelIntroductionStep,
  type DueChannelIntroduction,
  placeSource,
  type StoredSourceSet,
  type SurfaceOutboxBody,
  storedSourceSet,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import {
  createPostgresConversationStore,
  insertTurnPermitIn,
  linkIntroductionThread,
  lockedDeletedSource,
  openIntroductionProposals,
  shareAgentRow,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { conversationTopics, conversationTurns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  joinedIntroductions,
  moveWaiting,
  placeOfIntroduction,
} from "./channel-introductions.ts";
import { beginShadowDay, lockForShadowDay } from "./conversation-rollout.ts";
import { heardListen } from "./dm-rows.ts";
import { cardLocale, noticeLocale } from "./notice-locale.ts";
import { carriedPublishPart, markNoticeCarried } from "./publish-notices.ts";
import { slackChannelNoticeOwed } from "./slack-channel-notices.ts";
import { hearsEmoji } from "./slack-emoji-asks.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";

/** One introduction's post: the same turn twice enqueues once. */
export const channelIntroductionDedupeKey = (turnId: ConversationTurnId) =>
  `channel_introduction:${turnId}`;

/** The one greeting a channel is given when its team has no budget. */
export const channelIntroductionGreetingKey = (intro: {
  installationId: string;
  channelId: string;
}) => `introduction_greeting:${intro.installationId}:${intro.channelId}`;

type Row = {
  installation_id: string;
  channel_id: string;
  workspace_id: string;
  agent_id: string;
  team_id: string;
  state: DueChannelIntroduction["state"];
  created_at: Date | string;
  inviter_slack_user_id: string | null;
  emoji: boolean | null;
  quiet: boolean;
  fixed_language: UserLocale | null;
  inviter_language: UserLocale | null;
  queued_at: Date | string;
  updated_at: Date | string;
  attempt: number;
  turn_id: ConversationTurnId | null;
  conversation_id: ConversationId | null;
  topic_id: ConversationTopicId | null;
};

const ms = (at: Date | string) => new Date(at).getTime();

const dueOf = (row: Row): DueChannelIntroduction => ({
  installationId: row.installation_id,
  channelId: row.channel_id,
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  teamId: row.team_id,
  state: row.state,
  invitedAt: ms(row.created_at),
  invited: row.inviter_slack_user_id !== null,
  emoji: row.emoji === true,
  quiet: row.quiet,
  fixedLanguage: row.fixed_language,
  inviterLanguage: row.inviter_language,
  queuedAt: ms(row.queued_at),
  changedAt: ms(row.updated_at),
  attempt: Number(row.attempt),
  turnId: row.turn_id,
  conversationId: row.conversation_id,
  topicId: row.topic_id,
});

// The row still as the pass read it: its state, try and turn.
const asRead = (intro: DueChannelIntroduction): SQL => sql`
  installation_id = ${intro.installationId}::uuid
  AND channel_id = ${intro.channelId}
  AND state = ${intro.state} AND attempt = ${intro.attempt}
  AND turn_id IS NOT DISTINCT FROM ${intro.turnId}::uuid`;

const lockAsRead = async (tx: Database, intro: DueChannelIntroduction) =>
  rowsOf<{
    drafts: ChannelIntroductionDraft[] | null;
    conversation_id: ConversationId | null;
    topic_id: ConversationTopicId | null;
  }>(
    await tx.execute(sql`
      SELECT drafts, conversation_id, topic_id FROM channel_introductions
      WHERE ${asRead(intro)}
      FOR UPDATE`),
  )[0];

// Whether its channel is still one to introduce, read as its invite was, and
// whether it hears mentions alone now; null when it is no longer one.
async function stillIntroduced(
  tx: Database,
  intro: DueChannelIntroduction,
): Promise<{ quiet: boolean } | null> {
  const place = await placeOfIntroduction(
    tx,
    intro.installationId,
    intro.channelId,
  );
  return place !== null && channelIntroductionStep(place) === "queued"
    ? { quiet: place.quiet }
    : null;
}

async function withdraw(tx: Database, intro: DueChannelIntroduction) {
  await tx.execute(sql`
    UPDATE channel_introductions
    SET state = 'withdrawn', updated_at = now()
    WHERE ${asRead(intro)}`);
}

/**
 * The introductions' rows as their pass moves them. Its turn is the agent's
 * own, root none, in a topic of the channel's conversation that has no Slack
 * thread until its post goes out. `noticeText`: the line a channel hears when
 * the agent starts reading every message of it; a post to a channel still
 * owed it ends with it, and the channel is not told it apart. `openForMs`:
 * how long the tasks it offers stay open once posted, as the installation
 * says for a thread's proposals. `greetingText`: what a team with no budget
 * has its channel told, with no turn behind it. Both are written in the
 * introduction's language.
 */
export function createPostgresChannelIntroductionTurns(
  db: Database,
  options: {
    noticeText: (locale: UserLocale) => string;
    openForMs: () => Promise<number>;
    greetingText: (
      agentName: string,
      locale: UserLocale,
      emoji: boolean,
    ) => string;
  },
): ChannelIntroductionTurnStore {
  return {
    async joined(limit) {
      for (const { installationId, channelId } of await joinedIntroductions(
        db,
        limit,
      )) {
        await db.transaction((tx) =>
          moveWaiting(tx, installationId, channelId, "awaiting_join"),
        );
      }
    },

    async due(limit, after) {
      const from =
        after === undefined
          ? sql``
          : sql`AND (ci.installation_id, ci.channel_id) > (${after.installationId}::uuid, ${after.channelId})`;
      const rows = rowsOf<Row>(
        await db.execute(sql`
          SELECT ci.installation_id, ci.channel_id, ci.workspace_id,
            ci.agent_id, i.team_id, ci.state, ci.created_at,
            ci.inviter_slack_user_id, ci.queued_at,
            ci.updated_at, ci.attempt, ci.turn_id, ci.conversation_id,
            ci.topic_id,
            (SELECT ${hearsEmoji(sql`sa`)} FROM slack_apps sa
              WHERE sa.app_id = i.app_id AND sa.agent_id = ci.agent_id) AS emoji,
            coalesce(b.external_shared OR ${heardListen("b")} <> 'free', false)
              AS quiet,
            ${noticeLocale(
              sql`(SELECT a.active_release_id FROM agents a WHERE a.id = ci.agent_id)`,
              sql`NULL`,
            )} AS fixed_language,
            (SELECT u.locale FROM linked_accounts la
              JOIN users u ON u.id = la.user_id
              WHERE la.workspace_id = ci.workspace_id
                AND la.provider = 'slack' AND la.status <> 'revoked'
                AND la.external_tenant = i.team_id
                AND la.external_user_id = ci.inviter_slack_user_id)
              AS inviter_language
          FROM channel_introductions ci
          JOIN slack_installations i ON i.id = ci.installation_id
          LEFT JOIN surface_bindings b
            ON b.installation_id = ci.installation_id
            AND b.external_surface_id = ci.channel_id AND b.revoked_at IS NULL
          -- One queued for a channel the agent no longer has asks Slack nothing.
          WHERE (ci.state IN ('turn_queued', 'posting')
              OR (ci.state = 'queued' AND b.id IS NOT NULL)) ${from}
          ORDER BY ci.installation_id, ci.channel_id
          LIMIT ${limit}`),
      );
      return rows.map(dueOf);
    },

    async close(intro, to) {
      const closed = rowsOf(
        await db.execute(sql`
          UPDATE channel_introductions SET state = ${to}, updated_at = now()
          WHERE ${asRead(intro)}
          RETURNING channel_id`),
      );
      return closed.length > 0;
    },

    async requeue(intro) {
      const queued = rowsOf(
        await db.execute(sql`
          UPDATE channel_introductions SET state = 'queued', updated_at = now()
          WHERE ${asRead(intro)} AND state = 'turn_queued'
          RETURNING channel_id`),
      );
      return queued.length > 0;
    },

    placeAtomic: (intro) =>
      db.transaction(async (tx) => {
        const locked = await lockAsRead(tx, intro);
        if (locked === undefined) return null;
        // As the row stands under its lock, not as the pass read it: a pass
        // that read it alongside another takes the topic the other wrote.
        if (locked.conversation_id !== null && locked.topic_id !== null) {
          return {
            conversationId: locked.conversation_id,
            topicId: locked.topic_id,
          };
        }
        const conversation = await createPostgresConversationStore(
          tx,
        ).findOrCreateConversation({
          kind: "channel",
          workspaceId: intro.workspaceId,
          agentId: intro.agentId,
          teamId: intro.teamId,
          channelId: intro.channelId,
        });
        const topicId = randomUUID() as ConversationTopicId;
        await tx.insert(conversationTopics).values({
          id: topicId,
          workspaceId: intro.workspaceId,
          agentId: intro.agentId,
          conversationId: conversation.id,
          conversationKind: "channel",
        });
        await tx.execute(sql`
          UPDATE channel_introductions
          SET conversation_id = ${conversation.id}::uuid,
            topic_id = ${topicId}::uuid
          WHERE ${asRead(intro)}`);
        return { conversationId: conversation.id, topicId };
      }),

    wakeAtomic: ({ intro, sources: read, turn }) =>
      db.transaction(async (tx) => {
        const startsShadowDay = await lockForShadowDay(tx, intro.agentId);
        // As the agent's own turn of a judgment takes them: the agent's row,
        // the posts' marks, the channel's binding, then its own row.
        const agent = await shareAgentRow(tx, intro.agentId);
        const written = read.map(({ ts, slackUserId }) => ({
          place: { teamId: intro.teamId, channelId: intro.channelId, ts },
          writer: { kind: "slack_user" as const, id: slackUserId },
        }));
        const sources = storedSourceSet({
          direct: written.map(({ place }) => placeSource(place)),
          inherited: [],
          overflow: false,
        });
        const deleted = await lockedDeletedSource(tx, {
          workspaceId: intro.workspaceId,
          sessionId: null,
          sources,
          throughTurn: null,
        });
        const live = await stillIntroduced(tx, intro);
        if ((await lockAsRead(tx, intro)) === undefined) {
          return { outcome: "moved" as const };
        }
        if (agent.stopped || live === null) {
          await withdraw(tx, intro);
          return { outcome: "withdrawn" as const };
        }
        if (deleted !== null) return { outcome: "source_deleted" as const };
        await recordSlackPostAuthors(tx, intro.workspaceId, written);
        // The guest check passed for this channel: a new agent's day of
        // listening starts once, before its turn is written, from when the
        // channel could be heard: the invite of a public channel, the approval
        // of a private one.
        if (startsShadowDay) {
          await beginShadowDay(tx, intro, new Date(intro.queuedAt));
        }
        const scope = {
          workspaceId: intro.workspaceId,
          agentId: intro.agentId,
          conversationId: intro.conversationId,
          topicId: intro.topicId,
        };
        await tx.insert(conversationTurns).values({
          id: turn.turnId,
          ...scope,
          origin: "m2",
          state: "running",
          // No one asks: the agent's own turn, charged as root none.
          requesterKind: "agent",
          requesterId: intro.agentId,
          sources,
          releaseId: turn.releaseId,
          slackInstallationId: intro.installationId,
        });
        const issued = await insertTurnPermitIn(
          tx,
          { ...turn, ...scope },
          { kind: "none" },
        );
        if (issued.outcome !== "issued") {
          throw new Error(
            `introduction turn permit not written: ${issued.outcome}`,
          );
        }
        await tx.execute(sql`
          UPDATE channel_introductions
          SET state = 'turn_queued', turn_id = ${turn.turnId}::uuid,
            attempt = attempt + 1, updated_at = now()
          WHERE ${asRead(intro)}`);
        return {
          outcome: "issued" as const,
          turnId: turn.turnId,
          expiresAt: issued.expiresAt,
          place: issued.place,
        };
      }),

    async turnOf(turnId) {
      const [row] = rowsOf<{
        state: ConversationTurnState;
        decision: ConversationTurnDecision | null;
      }>(
        await db.execute(sql`
          SELECT state, decision FROM conversation_turns
          WHERE id = ${turnId}::uuid`),
      );
      return row ?? null;
    },

    postAtomic: (intro) =>
      db.transaction(async (tx) => {
        // The agent's row, then its app (the publish part it may carry), then
        // the channel's binding: as the app's delete takes them.
        await shareAgentRow(tx, intro.agentId);
        const carried = await carriedPublishPart(tx, intro);
        const live = await stillIntroduced(tx, intro);
        const locked = await lockAsRead(tx, intro);
        if (
          locked === undefined ||
          intro.state !== "turn_queued" ||
          intro.turnId === null
        ) {
          return "moved";
        }
        if (live === null) {
          await withdraw(tx, intro);
          return "withdrawn";
        }
        // Switched off while its turn ran: its words are not posted, nor its
        // tasks offered; the pass greets the channel instead.
        if (live.quiet) return "quiet";
        const [turn] = rowsOf<{
          answer_text: string | null;
          sources: StoredSourceSet | null;
          slack_app_id: string | null;
          locale: UserLocale | null;
        }>(
          await tx.execute(sql`
            SELECT t.answer_text, t.sources,
              (SELECT sa.id FROM slack_installations i
                JOIN slack_apps sa ON sa.app_id = i.app_id
                WHERE i.id = t.slack_installation_id
                  AND sa.agent_id = t.agent_id) AS slack_app_id,
              ${noticeLocale(
                sql`coalesce(t.release_id, (SELECT a.active_release_id FROM agents a WHERE a.id = t.agent_id))`,
                sql`NULL`,
              )} AS locale
            FROM conversation_turns t
            WHERE t.id = ${intro.turnId}::uuid AND t.state = 'decided'
              AND t.decision = 'introduce' AND t.given_up_at IS NULL`),
        );
        if (
          turn?.answer_text == null ||
          turn.slack_app_id === null ||
          locked.drafts === null
        ) {
          await withdraw(tx, intro);
          return "withdrawn";
        }
        const owed = await slackChannelNoticeOwed(tx, intro);
        const locale =
          cardLocale(turn.locale, turn.answer_text, intro.inviterLanguage) ??
          DEFAULT_USER_LOCALE;
        await createPostgresSlackOutboxStore(tx).enqueue({
          workspaceId: intro.workspaceId,
          agentId: intro.agentId,
          appId: turn.slack_app_id,
          installationId: intro.installationId,
          kind: "channel_introduction",
          channelId: intro.channelId,
          threadTs: "",
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: {
            text: turn.answer_text,
            proposals: locked.drafts.map((draft) => ({
              proposal_id: randomUUID() as TaskProposalId,
              title: draft.title,
              goal: draft.goal,
            })),
            ...(owed ? { notice: options.noticeText(locale) } : {}),
            ...(carried === null ? {} : { publish: carried.publish }),
            locale,
          },
          dedupeKey: channelIntroductionDedupeKey(intro.turnId),
          sources: turn.sources,
          conversationTurnId: intro.turnId,
        });
        if (carried !== null) {
          await markNoticeCarried(
            tx,
            carried.appId,
            channelIntroductionDedupeKey(intro.turnId),
          );
        }
        await tx.execute(sql`
          UPDATE channel_introductions SET state = 'posting', updated_at = now()
          WHERE ${asRead(intro)}`);
        return "posting";
      }),

    greetAtomic: (intro, locale) =>
      db.transaction(async (tx) => {
        // As the wake takes them: the agent's day of listening, its row, the
        // channel's binding, then its own row.
        const startsShadowDay = await lockForShadowDay(tx, intro.agentId);
        const agent = await shareAgentRow(tx, intro.agentId);
        const carried = await carriedPublishPart(tx, intro);
        const live = await stillIntroduced(tx, intro);
        if (
          (intro.state !== "queued" && intro.state !== "turn_queued") ||
          (await lockAsRead(tx, intro)) === undefined
        ) {
          return "moved";
        }
        const [said] = rowsOf<{
          name: string;
          slack_app_id: string | null;
          emoji: boolean | null;
        }>(
          await tx.execute(sql`
            SELECT a.name,
              (SELECT ${hearsEmoji(sql`sa`)} FROM slack_installations i
                JOIN slack_apps sa ON sa.app_id = i.app_id
                WHERE i.id = ${intro.installationId}::uuid
                  AND sa.agent_id = a.id) AS emoji,
              (SELECT sa.id FROM slack_installations i
                JOIN slack_apps sa ON sa.app_id = i.app_id
                WHERE i.id = ${intro.installationId}::uuid
                  AND sa.agent_id = a.id) AS slack_app_id
            FROM agents a WHERE a.id = ${intro.agentId}::uuid`),
        );
        if (agent.stopped || live === null || !said?.slack_app_id) {
          await withdraw(tx, intro);
          return "withdrawn";
        }
        if (startsShadowDay) {
          await beginShadowDay(tx, intro, new Date(intro.queuedAt));
        }
        const owed = await slackChannelNoticeOwed(tx, intro);
        await createPostgresSlackOutboxStore(tx).enqueue({
          workspaceId: intro.workspaceId,
          agentId: intro.agentId,
          appId: said.slack_app_id,
          installationId: intro.installationId,
          kind: "channel_introduction",
          channelId: intro.channelId,
          threadTs: "",
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: {
            text: options.greetingText(said.name, locale, said.emoji === true),
            ...(owed ? { notice: options.noticeText(locale) } : {}),
            ...(carried === null ? {} : { publish: carried.publish }),
            locale,
          },
          dedupeKey: channelIntroductionGreetingKey(intro),
        });
        if (carried !== null) {
          await markNoticeCarried(
            tx,
            carried.appId,
            channelIntroductionGreetingKey(intro),
          );
        }
        await tx.execute(sql`
          UPDATE channel_introductions
          SET state = 'greeted', updated_at = now()
          WHERE ${asRead(intro)}`);
        return "greeted";
      }),

    placedAtomic: async (intro) => {
      const openForMs = await options.openForMs();
      return db.transaction(async (tx) => {
        const locked = await lockAsRead(tx, intro);
        if (
          locked?.conversation_id == null ||
          intro.state !== "posting" ||
          intro.turnId === null ||
          intro.topicId === null
        ) {
          return "moved";
        }
        const [post] = rowsOf<{
          status: string;
          slack_ts: string | null;
          body: SurfaceOutboxBody;
        }>(
          await tx.execute(sql`
            SELECT status, slack_ts, body FROM slack_outbox
            WHERE dedupe_key = ${channelIntroductionDedupeKey(intro.turnId)}
              AND installation_id = ${intro.installationId}::uuid`),
        );
        if (
          post === undefined ||
          post.status === "failed" ||
          post.status === "voided_by_delete"
        ) {
          await tx.execute(sql`
            UPDATE channel_introductions
            SET state = 'expired', updated_at = now()
            WHERE ${asRead(intro)}`);
          return "expired";
        }
        if (post.status !== "sent" || post.slack_ts === null) return "waiting";
        // Its topic takes the post as its thread, unless a reply to it was
        // taken first under a topic of its own, which then holds it.
        try {
          const placement = {
            topicId: intro.topicId,
            teamId: intro.teamId,
            channelId: intro.channelId,
            ts: post.slack_ts,
          };
          await tx.transaction((sp) => linkIntroductionThread(sp, placement));
        } catch (error) {
          if (!findPgError(error, "23505")) throw error;
        }
        // Its tasks are started in the thread the post is, under whichever
        // topic holds it.
        const [thread] = rowsOf<{ id: ConversationTopicId }>(
          await tx.execute(sql`
            SELECT id FROM conversation_topics
            WHERE slack_team_id = ${intro.teamId}
              AND slack_channel_id = ${intro.channelId}
              AND slack_thread_ts = ${post.slack_ts}`),
        );
        const [turn] = rowsOf<{ sources: StoredSourceSet | null }>(
          await tx.execute(sql`
            SELECT sources FROM conversation_turns
            WHERE id = ${intro.turnId}::uuid`),
        );
        const offered = post.body.proposals ?? [];
        await openIntroductionProposals(tx, {
          workspaceId: intro.workspaceId,
          agentId: intro.agentId,
          conversationId: locked.conversation_id,
          topicId: thread?.id ?? intro.topicId,
          turnId: intro.turnId,
          team: { teamId: intro.teamId, channelId: intro.channelId },
          postTs: post.slack_ts,
          proposals: offered.flatMap(({ proposal_id }, index) => {
            const draft = locked.drafts?.[index];
            return draft === undefined
              ? []
              : [
                  {
                    id: proposal_id,
                    draft: {
                      goal: draft.goal,
                      doneWhen: draft.doneWhen,
                      repository: draft.repository,
                    },
                  },
                ];
          }),
          sources: turn?.sources ?? null,
          openForMs,
        });
        await tx.execute(sql`
          UPDATE channel_introductions
          SET state = 'posted', posted_ts = ${post.slack_ts}, updated_at = now()
          WHERE ${asRead(intro)}`);
        return "posted";
      });
    },
  };
}
