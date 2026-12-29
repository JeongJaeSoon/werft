import {
  type ConversationRouteEffect,
  isChannelThread,
  parseSessionId,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  slackMessageUrl,
} from "@werft-ai/contracts";
import type {
  ConversationRouteStore,
  ConversationRouteTask,
  ConversationRouteTaskThread,
  PendingConversationRoute,
  SecretBox,
  StoredSourceSet,
} from "@werft-ai/platform";
import { asWerftNotice } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import {
  type AskRow,
  adoptSessionParent,
  askedThreadTs,
  askOfTurn,
  askSubjectOf,
  handOffClosing,
  keptTurnWords,
  lockedDeletedSource,
  lockedTopicHidden,
  ownDmTaskOf,
  placeTurnMessage,
  recordRouteEffect,
  releaseKeptTurnRequest,
  threadOfSession,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  columns,
  condition,
  expression,
  holdSessionNowait,
  joinOn,
  lockConversationTurnInput,
  lockSessionWhere,
  openSessionOfConversation,
  orderBy,
  parentIs,
  privateSession,
  releaseParent,
  sessionAlias,
  sessionIsPrivate,
  sessionMatches,
  setTaskClosingIfNone,
  turnInputHanded,
  turnInputHandedAs,
  turnSince,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import { conversationReplyDedupeKey } from "./conversation-replies.ts";
import { stoppedTaskLine, threadOwedStopLine } from "./emergency-stop-hold.ts";
import {
  lateAsksOf,
  lockLateWork,
  tellLateWork,
  workLate,
} from "./late-work.ts";
import { conversationTurnLocale } from "./notice-locale.ts";
import { sessionLinkReservationKey } from "./session-links.ts";
import { emojiAboutTs } from "./slack-emoji-asks.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/**
 * Points the mirror thread at the task, under the thread's unique index;
 * the row and its new `rev` when the pointer line is due (the thread pointed
 * nowhere, or at another task: A→B, and A→B→A twice), null when it already
 * pointed at this task. This is where which task a mirror names is decided.
 */
export async function pointThreadMirror(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    channelId: string;
    threadTs: string;
    sessionId: string;
  },
): Promise<{ id: string; rev: number } | null> {
  const [row] = rowsOf<{ id: string; rev: number }>(
    await tx.execute(sql`
      INSERT INTO task_thread_mirrors AS m (workspace_id, agent_id,
        installation_id, channel_id, thread_ts, session_id)
      VALUES (${input.workspaceId}::uuid, ${input.agentId}::uuid,
        ${input.installationId}::uuid, ${input.channelId}, ${input.threadTs},
        ${input.sessionId}::uuid)
      ON CONFLICT (installation_id, channel_id, thread_ts) DO UPDATE
        SET session_id = EXCLUDED.session_id, rev = m.rev + 1,
          updated_at = now()
        WHERE m.session_id IS DISTINCT FROM EXCLUDED.session_id
      RETURNING m.id, m.rev`),
  );
  return row ?? null;
}

/**
 * One pointer line per change of a mirror thread's task. The row's id is
 * in it: a row its task's delete took away starts again at `rev` 1.
 */
export const taskMirrorDedupeKey = (mirror: { id: string; rev: number }) =>
  `task_mirror:${mirror.id}:${mirror.rev}`;

/** The turn's input is in its task: its own receipt, whoever wrote it. */
const handedInput = (route: PendingConversationRoute) =>
  turnInputHanded(handOf(route));
const handOf = (route: PendingConversationRoute) => ({
  workspaceId: route.workspaceId,
  sessionId: parseSessionId(route.sessionId),
  turnId: route.turnId,
});

/**
 * The task's thread while it is an open task of the turn's own conversation;
 * null otherwise. A DM's is one its person alone sees. In a transaction the
 * session row is held against a close until it ends.
 */
async function openTaskThread(
  executor: Database,
  route: PendingConversationRoute,
  hold = false,
): Promise<Omit<
  Extract<ConversationRouteTask, { kind: "linked" }>,
  "kind"
> | null> {
  const [task] = await openSessionOfConversation<{
    link_id: string;
    channel_id: string;
    thread_id: string;
    opened_by_ts: string;
  }>(
    executor,
    {
      sessionId: parseSessionId(route.sessionId),
      workspaceId: route.workspaceId,
      conversationId: route.conversationId,
    },
    {
      columns: columns(
        sql`sl.id AS link_id, sl.channel_id, sl.thread_id, sl.opened_by_ts`,
      ),
      join: joinOn(sql`JOIN session_links sl ON sl.session_id = s.id
        AND sl.role = 'primary'
        AND sl.closed_at IS NULL AND sl.revoked_at IS NULL
        ${route.dm === null ? sql`` : sql`AND sl.installation_id = ${route.thread.installationId}::uuid AND sl.channel_id = ${route.thread.channelId} AND ${privateSession(sessionAlias("s"))}`}`),
      order: orderBy(sql`ORDER BY sl.created_at DESC LIMIT 1`),
    },
    hold,
  );
  return task === undefined
    ? null
    : {
        linkId: task.link_id,
        channelId: task.channel_id,
        threadTs: task.thread_id,
        openedByTs: task.opened_by_ts,
      };
}

// The DM's own person, when the turn's requester is them.
const dmPersonOf = (route: PendingConversationRoute) =>
  route.dm !== null && route.dm.personUserId === route.requesterUserId
    ? route.dm.personUserId
    : null;

const standaloneOf = (route: PendingConversationRoute, person: string) =>
  ownDmTaskOf(sessionAlias("s"), {
    conversationId: route.conversationId,
    workspaceId: route.workspaceId,
    agentId: route.agentId,
    personUserId: person,
  });

const threadRefOf = (route: PendingConversationRoute) =>
  `${route.thread.channelId}:${route.thread.threadTs}`;

// The link this turn's hand-off bound: opened by the DM message itself.
const ownBindOf = (route: PendingConversationRoute) => sql`
  sl.session_id = ${route.sessionId}::uuid
  AND sl.installation_id = ${route.thread.installationId.toLowerCase()}::uuid
  AND sl.surface_ref = ${threadRefOf(route)}
  AND sl.opened_by_ts = ${route.thread.messageTs}
  AND sl.closed_at IS NULL`;

/**
 * Takes back what a DM hand-off bound for a turn that ends unhanded: the
 * link and, with no link left, the parent and the closing rules it wrote.
 * Kept once any input went in by that link, this turn's or another
 * message's, once the session has a turn made since the bind, or once a
 * Slack row was queued for it; kept too when the link or the session is
 * locked.
 */
async function dropOwnBind(tx: Database, route: PendingConversationRoute) {
  const sessionId = parseSessionId(route.sessionId);
  try {
    // A savepoint, and no waiting: writers take the link and the session in
    // either order (the outbox link first, a notice the session first), so
    // one that holds either now keeps the bind, as a used one is kept.
    await tx.transaction(async (sp) => {
      const [link] = rowsOf<{ id: string }>(
        await sp.execute(sql`
          SELECT sl.id FROM session_links sl WHERE ${ownBindOf(route)}
          FOR NO KEY UPDATE OF sl NOWAIT`),
      );
      if (link === undefined) return;
      await holdSessionNowait(sp, sessionId);
      const dropped = rowsOf(
        await sp.execute(sql`
          DELETE FROM session_links sl
          WHERE sl.id = ${link.id}::uuid
            AND NOT ${handedInput(route)}
            AND NOT ${turnSince(expression(sql`sl.session_id`), expression(sql`sl.created_at`))}
            -- A row queued for it (its work's report): the thread is the session's.
            AND NOT EXISTS (SELECT 1 FROM slack_outbox o
              WHERE o.session_link_id = sl.id)
          RETURNING sl.id`),
      );
      if (dropped.length === 0) return;
      // The closing rules go with it: a hand-off's session has no
      // interpretation, which a task opened as one always has.
      await releaseParent(
        sp,
        { sessionId, conversationId: route.conversationId },
        condition(sql`NOT EXISTS (SELECT 1 FROM session_links
            WHERE session_id = ${route.sessionId}::uuid)
          -- Work of a thread of the DM was its own before the bind.
          AND NOT EXISTS (SELECT 1 FROM conversation_topics
            WHERE session_id = ${route.sessionId}::uuid)`),
      );
    });
  } catch (error) {
    if (findPgError(error, LOCK_NOT_AVAILABLE) === undefined) throw error;
  }
}

const LOCK_NOT_AVAILABLE = "55P03";

/** What another thread is told of work that goes on in a code channel. */
const CODE_CHANNEL_LINES: readonly SlackNoticeMessage[] = [
  "codeChannelRouted",
  "codeChannelInputHeld",
  "codeChannelWokenHeld",
];

const bindRefused = new TxSignal<"gone" | "thread_taken" | "other_parent">(
  "bind_refused",
);

/**
 * What a mention turn's route_to_task decision reads and writes. The thread,
 * the requester, the request and the task are the server's records; the model
 * named the task alone, which is checked again here.
 */
export function createPostgresConversationRoutes(
  db: Database,
  secretKey: SecretBox,
): ConversationRouteStore {
  return {
    async pending(turnId) {
      const [turn] = rowsOf<
        AskRow & {
          workspace_id: string;
          agent_id: string;
          conversation_id: string;
          topic_id: string | null;
          routed_session_id: string | null;
          sources: StoredSourceSet | null;
          trace_context: string | null;
          installation_id: string | null;
          slack_app_id: string | null;
          conversation_kind: string;
          person_user_id: string | null;
          dm_binding_id: string | null;
          thread_ts: string | null;
          floor: boolean;
          stopped: boolean;
          late: boolean;
          about_ts: string | null;
        }
      >(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
            t.routed_session_id, t.sources, t.trace_context,
            t.given_up_at IS NOT NULL AS stopped, ${workLate(sql`t`)} AS late,
            c.kind AS conversation_kind, c.person_user_id,
            (SELECT sb.id FROM surface_bindings sb
              WHERE sb.installation_id = t.slack_installation_id
                AND sb.agent_id = t.agent_id
                -- A DM binding names no channel: one per installation.
                AND sb.surface_kind = 'dm' AND sb.status = 'ready'
                AND sb.revoked_at IS NULL
              ORDER BY sb.created_at DESC LIMIT 1) AS dm_binding_id,
            t.slack_installation_id AS installation_id,
            (SELECT sa.id FROM slack_installations i
              JOIN slack_apps sa ON sa.app_id = i.app_id
              WHERE i.id = t.slack_installation_id
                AND sa.agent_id = t.agent_id) AS slack_app_id,
            ${askedThreadTs} AS thread_ts, tp.floor,
            e.*, ${emojiAboutTs(sql`e`, sql`t.agent_id`)} AS about_ts
          FROM conversation_turns t
          JOIN conversations c ON c.id = t.conversation_id
          JOIN conversation_topics tp ON tp.id = t.topic_id
          -- A person's ask alone hands work on.
          JOIN LATERAL ${askOfTurn()} e ON true
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
            AND t.state = 'decided' AND t.decision = 'route_to_task'
            AND t.task_effect IS NULL`),
      );
      if (
        turn === undefined ||
        turn.routed_session_id === null ||
        turn.topic_id === null ||
        turn.installation_id === null ||
        !turn.thread_ts
      ) {
        return null;
      }
      return {
        turnId,
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        conversationId: turn.conversation_id,
        topicId: turn.topic_id,
        sessionId: turn.routed_session_id,
        thread: {
          installationId: turn.installation_id,
          appId: turn.slack_app_id,
          teamId: turn.team_id,
          channelId: turn.channel_id,
          threadTs: turn.thread_ts,
          messageTs: turn.ts,
          aboutTs: turn.about_ts,
        },
        wokenBy: turn.woken_by,
        requesterUserId: turn.person_id,
        subject: askSubjectOf(turn, turn.installation_id),
        sources: turn.sources,
        dm:
          turn.conversation_kind === "dm" && turn.person_user_id !== null
            ? {
                personUserId: turn.person_user_id,
                surfaceBindingId: turn.dm_binding_id,
              }
            : null,
        floor: turn.floor,
        traceContext: turn.trace_context,
        stopped: turn.stopped,
        late: turn.late,
      } as PendingConversationRoute;
    },

    async handed(route) {
      const [row] = rowsOf<{ handed: boolean }>(
        await db.execute(sql`SELECT ${handedInput(route)} AS handed`),
      );
      return row?.handed === true;
    },

    async sourceDeleted(route) {
      return db.transaction(
        async (tx) =>
          (await lockedDeletedSource(tx, {
            workspaceId: route.workspaceId,
            sessionId: null,
            sources: route.sources,
            throughTurn: null,
          })) !== null || (await lockedTopicHidden(tx, route.topicId)),
      );
    },

    requestText: async (turnId) =>
      (await keptTurnWords(db, secretKey, turnId))?.text ?? null,

    async openTask(route): Promise<ConversationRouteTask | null> {
      const linked = await openTaskThread(db, route);
      if (linked !== null) return { kind: "linked", ...linked };
      const person = dmPersonOf(route);
      if (person === null) return null;
      if (
        await sessionMatches(
          db,
          parseSessionId(route.sessionId),
          standaloneOf(route, person),
        )
      ) {
        return { kind: "standalone" };
      }
      // Bound since the first read, by a run beside this one: a bind is the
      // one way from standalone to linked, and it commits both at once.
      const bound = await openTaskThread(db, route);
      return bound === null ? null : { kind: "linked", ...bound };
    },

    async bindStandalone(route) {
      const person = dmPersonOf(route);
      const bindingId = route.dm?.surfaceBindingId ?? null;
      if (person === null || bindingId === null) return "gone";
      const sessionId = parseSessionId(route.sessionId);
      const installationId = route.thread.installationId.toLowerCase();
      const surfaceRef = threadRefOf(route);
      try {
        return await db.transaction(async (tx) => {
          // The thread's reservation lock, first and alone, as a mention's.
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${sessionLinkReservationKey(installationId, surfaceRef)}, 0))`,
          );
          // Then settle's: a bind and the turn's end never cross.
          await lockConversationTurnInput(tx, {
            workspaceId: route.workspaceId,
            sessionId: route.sessionId,
            turnId: route.turnId,
          });
          const [state] = rowsOf<{ ended: boolean; mine: boolean }>(
            await tx.execute(sql`
              SELECT
                EXISTS (SELECT 1 FROM conversation_turns
                  WHERE id = ${route.turnId}::uuid
                    AND task_effect IS NOT NULL) AS ended,
                EXISTS (SELECT 1 FROM session_links sl
                  WHERE ${ownBindOf(route)}) AS mine`),
          );
          // Ended by a run beside this one: nothing is bound for it.
          if (state?.ended === true) throw bindRefused.abort("gone");
          // Bound by a run beside this one, or before a crash.
          if (state?.mine === true) return "bound" as const;
          const session = await lockSessionWhere(
            tx,
            sessionId,
            standaloneOf(route, person),
          );
          // Read again with the row held: a share changed while this waited
          // for it is not in the locking statement's snapshot.
          if (
            session === undefined ||
            !(await sessionIsPrivate(tx, sessionId))
          ) {
            throw bindRefused.abort("gone");
          }
          const adopted = await adoptSessionParent(tx, route.sessionId, {
            kind: "dm",
            workspaceId: route.workspaceId,
            agentId: route.agentId,
            personUserId: person,
          });
          const parent = await parentIs(tx, sessionId, route.conversationId);
          // Never another conversation's, whatever wrote it.
          if (adopted === "other" || !parent) {
            throw bindRefused.abort("other_parent");
          }
          const inserted = rowsOf<{ id: string }>(
            await tx.execute(sql`
              INSERT INTO session_links (id, workspace_id, owner_id, session_id,
                installation_id, surface_binding_id, surface_ref, channel_id,
                thread_id, opened_by_ts, agent_id, release_id, created_by,
                created_at)
              VALUES (gen_random_uuid(), ${route.workspaceId}::uuid,
                ${route.workspaceId}, ${route.sessionId}::uuid,
                ${installationId}::uuid, ${bindingId}::uuid, ${surfaceRef},
                ${route.thread.channelId}, ${route.thread.threadTs},
                ${route.thread.messageTs}, ${route.agentId}::uuid,
                ${session.agentReleaseId}, ${route.requesterUserId}::uuid,
                -- After any input that went in while this waited for the row.
                clock_timestamp())
              ON CONFLICT DO NOTHING
              RETURNING id`),
          );
          if (inserted.length === 0) throw bindRefused.abort("thread_taken");
          // A task of the DM from here on, under the closing rules a task
          // the DM opens gets; rules already there stay.
          await setTaskClosingIfNone(tx, sessionId, handOffClosing());
          return "bound" as const;
        });
      } catch (error) {
        if (bindRefused.caught(error)) return error.value;
        throw error;
      }
    },

    async settle(
      route,
      effect: ConversationRouteEffect,
      line: SlackNoticeMessage | null,
      mirror: ConversationRouteTaskThread | null,
    ) {
      const late = line === "taskLate" ? await lateAsksOf(db, route) : [];
      return db.transaction(async (tx) => {
        if (line === "taskLate") await lockLateWork(tx, route.topicId);
        // After a hand-off of this turn writing its input, or before it
        // starts: the receipt read below is then the last word.
        await lockConversationTurnInput(tx, {
          workspaceId: route.workspaceId,
          sessionId: route.sessionId,
          turnId: route.turnId,
        });
        // An unhanded end takes back its DM hand-off's bind, whichever run
        // records it.
        if (effect !== "routed" && dmPersonOf(route) !== null) {
          await dropOwnBind(tx, route);
        }
        // Closed since its input went in (a stop before its first turn,
        // say): the effect stands, but no thread is pointed at it. The
        // session before the turn, as an emergency stop takes the two.
        const task =
          mirror === null ? null : await openTaskThread(tx, route, true);
        const [written] = await recordRouteEffect(
          tx,
          route.turnId,
          effect,
          handedInput(route),
          line === "taskLate" ? "late" : null,
        );
        await releaseKeptTurnRequest(tx, route.turnId);
        if (written === undefined) return false;
        if (written.told_late) return true;
        const stopped = stoppedTaskLine(effect, written.stopped_by);
        const told = stopped ?? line;
        if (effect === "routed" && route.floor) {
          await placeTurnMessage(
            tx,
            route.turnId,
            await threadOfSession(tx, route.topicId, route.sessionId),
            "agent",
            turnInputHandedAs(handOf(route)),
          );
        }
        const { thread } = route;
        if (thread.appId === null) return true;
        const lineTs = route.floor ? "" : thread.threadTs;
        if (
          stopped !== null &&
          !(await threadOwedStopLine(tx, route.turnId, {
            ...thread,
            threadTs: lineTs,
            agentId: route.agentId,
          }))
        ) {
          return true;
        }
        if (told === "taskLate") {
          const at = { ...thread, appId: thread.appId };
          await tellLateWork(tx, { ...route, at }, late);
          return true;
        }
        let post: {
          text: SlackNoticeMessage;
          dedupeKey: string;
          link?: string;
        };
        if (task !== null) {
          const pointed = await pointThreadMirror(tx, {
            workspaceId: route.workspaceId,
            agentId: route.agentId,
            installationId: thread.installationId,
            channelId: thread.channelId,
            threadTs: thread.threadTs,
            sessionId: route.sessionId,
          });
          if (pointed === null) return true;
          post = {
            text: isChannelThread(task.threadTs)
              ? "codeChannelRouted"
              : "routeMirror",
            dedupeKey: taskMirrorDedupeKey(pointed),
            link: slackMessageUrl(task.channelId, task.threadTs),
          };
        } else if (told !== null) {
          // One line per turn, as its answer would be.
          post = {
            text: told,
            dedupeKey: conversationReplyDedupeKey(route.turnId),
          };
        } else {
          return true;
        }
        const locale = await conversationTurnLocale(tx, route.turnId);
        await createPostgresSlackOutboxStore(tx).enqueue({
          workspaceId: route.workspaceId,
          agentId: route.agentId,
          appId: thread.appId,
          installationId: thread.installationId,
          kind:
            stopped === null ? "conversation_reply" : "emergency_stop_notice",
          channelId: thread.channelId,
          threadTs: lineTs,
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: asWerftNotice({
            tells: post.text,
            text: SLACK_NOTICE_MESSAGES[locale][post.text],
            locale,
            ...(route.floor && { in_talk: true as const }),
            ...(post.link === undefined ? {} : { link_url: post.link }),
            ...(CODE_CHANNEL_LINES.includes(post.text)
              ? { work_session_id: route.sessionId }
              : {}),
          }),
          dedupeKey: post.dedupeKey,
          // The turn's whole set: a delete of any of it stops the line.
          sources: stopped === null ? route.sources : null,
          // The stop's line is the server's own: a given-up turn's rows are
          // not sent.
          conversationTurnId: stopped === null ? route.turnId : null,
        });
        return true;
      });
    },
  };
}
