import { randomUUID } from "node:crypto";
import { userLocaleSchema } from "@werft-ai/contracts";
import {
  messagePlaceRef,
  type SessionLinkRecord,
  type SessionLinkStore,
} from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { lockedThreadHiding } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, slackOutbox } from "../schema.ts";
import {
  lastCutOffTurn,
  lockSessionForControl,
  privateSession,
  sessionAlias,
  sessionMadeUnderKey,
  stopJoiningSession,
  turnOfOrigin,
  turnsForStatus,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { holdWaitsOfStop } from "../waits/index.ts";
import { lockChannelKind, narrowLinkedSession } from "./channel-scope.ts";
import {
  markCutTurnsTold,
  slackSessionStopParticipation,
} from "./channel-stop.ts";
import { hideJoiningSession } from "./hidden-threads.ts";
import { closingReportMode } from "./link-posting.ts";
import { closeProgressLines } from "./muted-lines.ts";
import { reservationHold } from "./session-link-openers.ts";

const t = sessionLinks;

const columns = {
  id: t.id,
  workspaceId: t.workspaceId,
  installationId: t.installationId,
  surfaceBindingId: t.surfaceBindingId,
  surfaceRef: t.surfaceRef,
  channelId: t.channelId,
  threadId: t.threadId,
  openedByTs: t.openedByTs,
  agentId: t.agentId,
  releaseId: t.releaseId,
  sessionId: t.sessionId,
  createdBy: t.createdBy,
  revokedAt: t.revokedAt,
};

// The thread's open link: closed ones stay as its history. A revoked link is
// open, so its thread stays blocked.
const openByKey = (installationId: string, surfaceRef: string) =>
  and(
    eq(t.installationId, installationId.toLowerCase()),
    eq(t.surfaceRef, surfaceRef),
    isNull(t.closedAt),
  );

// The open link of the code channel the thread's work moved to: a message in
// the thread is still to that work.
const movedFrom = (installationId: string, surfaceRef: string) =>
  and(
    isNull(t.closedAt),
    sql`${t.id} IN (
      SELECT cc.link_id FROM session_links ol
      JOIN code_channels cc ON cc.origin_link_id = ol.id AND cc.state = 'open'
      WHERE ol.installation_id = ${installationId.toLowerCase()}::uuid
        AND ol.surface_ref = ${surfaceRef})`,
  );

/**
 * The advisory lock one reservation of a thread at a time holds, a mention's
 * and a DM hand-off's bind alike. The installation id is lowercased first.
 */
export const sessionLinkReservationKey = (
  installationId: string,
  surfaceRef: string,
) => `session_links:${installationId}:${surfaceRef}`;

/**
 * The session a thread's links hold for its readers: the open link's, else
 * the newest closed one's (newest `created_at`, then id). None when that link
 * is revoked, which keeps the thread blocked, or never learned a session.
 */
export async function threadLinkSession(
  db: Database,
  thread: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    channelId: string;
    threadTs: string;
  },
): Promise<string | null> {
  if (!UUID.test(thread.installationId)) return null;
  const [link] = await db
    .select({
      id: t.id,
      workspaceId: t.workspaceId,
      sessionId: t.sessionId,
      revokedAt: t.revokedAt,
    })
    .from(t)
    .where(
      and(
        eq(t.workspaceId, thread.workspaceId),
        eq(t.agentId, thread.agentId),
        eq(t.installationId, thread.installationId.toLowerCase()),
        eq(t.channelId, thread.channelId),
        eq(t.threadId, thread.threadTs),
      ),
    )
    .orderBy(sql`${t.closedAt} IS NULL DESC`, desc(t.createdAt), desc(t.id))
    .limit(1);
  if (link === undefined || link.revokedAt !== null) return null;
  return (
    link.sessionId ??
    sessionMadeUnderKey(db, { principal: link.workspaceId, key: link.id })
  );
}

export function createPostgresSessionLinkStore(db: Database): SessionLinkStore {
  return {
    async find(installationId, surfaceRef) {
      if (!UUID.test(installationId)) return null;
      const [row] = await db
        .select(columns)
        .from(t)
        .where(openByKey(installationId, surfaceRef))
        .limit(1);
      if (row !== undefined) return row;
      const [moved] = await db
        .select(columns)
        .from(t)
        .where(movedFrom(installationId, surfaceRef))
        .limit(1);
      return moved ?? null;
    },

    async closedSessions(installationId, surfaceRef) {
      if (!UUID.test(installationId)) return [];
      const rows = await db
        .select({ sessionId: t.sessionId })
        .from(t)
        .where(
          and(
            eq(t.installationId, installationId.toLowerCase()),
            eq(t.surfaceRef, surfaceRef),
            isNotNull(t.closedAt),
            isNotNull(t.sessionId),
          ),
        );
      return rows.flatMap(({ sessionId }) =>
        sessionId === null ? [] : [sessionId],
      );
    },

    reserve(input) {
      return db.transaction(async (tx) => {
        const installationId = input.installationId.toLowerCase();
        // No row lock covers a link that is not there yet; this lock lets one
        // reservation of the thread at a time look and insert. Taken first,
        // with nothing else held, so it orders after no other lock.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${sessionLinkReservationKey(installationId, input.surfaceRef)}, 0))`,
        );
        const open = async () => {
          for (const by of [openByKey, movedFrom]) {
            const [link] = await tx
              .select(columns)
              .from(t)
              .where(by(installationId, input.surfaceRef))
              .limit(1)
              .for("update");
            if (link !== undefined) return [link];
          }
          return [];
        };
        const [held] = await open();
        if (held) return { link: held, reserved: false };
        const [inserted] = await tx
          .insert(t)
          .values({
            id: randomUUID(),
            workspaceId: input.workspaceId,
            ownerId: input.workspaceId,
            installationId,
            surfaceBindingId: input.surfaceBindingId,
            surfaceRef: input.surfaceRef,
            channelId: input.channelId,
            threadId: input.threadId,
            openedByTs: input.openedByTs,
            agentId: input.agentId,
            releaseId: input.releaseId,
            createdBy: input.createdBy,
          })
          // No target, so the open-only unique is an arbiter: a writer that
          // skipped the lock is a conflict here, not an error.
          .onConflictDoNothing()
          .returning(columns);
        if (inserted) return { link: inserted, reserved: true };
        // That writer's insert has committed: ON CONFLICT waited for it.
        const [theirs] = await open();
        if (!theirs) {
          throw new Error(`session link ${input.surfaceRef} vanished`);
        }
        return { link: theirs, reserved: false };
      });
    },

    async attachSession(linkId, sessionId) {
      await db.transaction(async (tx) => {
        const [link] = await tx
          .select({
            installationId: t.installationId,
            channelId: t.channelId,
            threadTs: t.threadId,
          })
          .from(t)
          .where(eq(t.id, linkId));
        // A conversion of the channel, running or done, is not missed: one
        // that made the channel private while this session was being made
        // narrows it here. One that made it public leaves it to the channel's
        // members, never wider than it was made.
        if (link?.installationId && link.channelId) {
          await lockChannelKind(tx, link.installationId, link.channelId);
        }
        // Stopped in any install of the channel's Slack team, as one stop
        // covers them all.
        const [stopped] = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM ${t} l
            JOIN slack_installations li ON li.id = l.installation_id
            JOIN surface_bindings b ON b.external_surface_id = l.channel_id
              AND b.agent_id = l.agent_id
            JOIN slack_installations bi ON bi.id = b.installation_id
            WHERE l.id = ${linkId}::uuid
              AND coalesce(bi.team_id, bi.id::text)
                = coalesce(li.team_id, li.id::text)
              AND b.emergency_stopped_at IS NOT NULL`),
        );
        const hiddenId = link ? await lockedThreadHiding(tx, link) : null;
        // The session as a control takes it (its launch, then the row),
        // before the link's key to it, which a claim of its worker would
        // otherwise wait on in the other order.
        if (stopped || hiddenId !== null) {
          await lockSessionForControl(tx, {
            sessionId: sessionId.toLowerCase(),
            attempt: 0,
          });
        }
        const attached = await tx
          .update(t)
          .set({ sessionId: sessionId.toLowerCase() })
          .where(and(eq(t.id, linkId), isNull(t.sessionId)))
          .returning({ id: t.id });
        if (attached.length === 0) return;
        if (stopped) {
          const joining = sessionId.toLowerCase();
          await holdWaitsOfStop(tx, sql`w.session_id = ${joining}::uuid`, () =>
            stopJoiningSession(tx, joining, slackSessionStopParticipation),
          );
        }
        // An admin hid the thread as this session was being made: it is
        // hidden with it, and stopped as the rest were.
        if (hiddenId !== null)
          await hideJoiningSession(tx, sessionId.toLowerCase(), hiddenId);
        // A turn a stop cut before this thread held the session, the
        // channel on again or not, is never told here as a failure.
        await markCutTurnsTold(tx, sessionId.toLowerCase());
        await narrowLinkedSession(tx, linkId, sessionId.toLowerCase());
      });
      return read(linkId);
    },

    openedSession(link) {
      // The session is made under the link's id as its idempotency key.
      return sessionMadeUnderKey(db, {
        principal: link.workspaceId,
        key: link.id,
      });
    },

    slackTurn(sessionId, message) {
      return turnOfOrigin(db, sessionId, messagePlaceRef(message));
    },

    async cutOffTurn(link) {
      const cut = await lastCutOffTurn(db, link.sessionId);
      if (cut === null) return null;
      const o = slackOutbox;
      // slackTurnDedupeKey of a failed turn, under the link's own row.
      const [posted] = await db
        .select({
          ts: o.slackTs,
          locale: sql<string | null>`${o.body}->>'locale'`,
        })
        .from(o)
        .where(
          and(
            eq(o.sessionLinkId, link.id.toLowerCase()),
            eq(o.sessionId, link.sessionId.toLowerCase()),
            eq(o.kind, "failure_notice"),
            sql`${o.dedupeKey} = 'failure:' || ${o.sessionLinkId}::text || ':' || ${cut.sequence}::text`,
            isNotNull(o.slackTs),
          ),
        )
        .limit(1);
      return {
        turnId: cut.sequence,
        reason: cut.reason,
        notice:
          posted?.ts == null
            ? null
            : {
                ts: posted.ts,
                // A row from before its language reads English.
                locale: userLocaleSchema.safeParse(posted.locale).data ?? "en",
              },
      };
    },

    async statusOf(link) {
      const [row] = await db
        .select({ muted: t.muted })
        .from(t)
        .where(
          and(
            eq(t.id, link.id.toLowerCase()),
            eq(t.sessionId, link.sessionId.toLowerCase()),
          ),
        )
        .limit(1);
      return {
        muted: row?.muted ?? false,
        ...(await turnsForStatus(db, link.sessionId)),
      };
    },

    async setMuted(link, muted) {
      return db.transaction(async (tx) => {
        const [changed] = await tx
          .update(t)
          .set({ muted, revision: sql`${t.revision} + 1` })
          .where(
            and(
              eq(t.id, link.id.toLowerCase()),
              eq(t.sessionId, link.sessionId.toLowerCase()),
              ne(t.muted, muted),
            ),
          )
          .returning({
            agentId: t.agentId,
            channelId: t.channelId,
            threadTs: t.threadId,
          });
        if (changed === undefined) return false;
        if (muted) {
          await closeProgressLines(tx, changed, {
            id: link.id.toLowerCase(),
            sessionId: link.sessionId.toLowerCase(),
          });
        }
        return true;
      });
    },

    async closeUnlessPrivate(link) {
      await db.execute(sql`
        UPDATE session_links l SET closed_at = now(),
          closed_reason = 'abandoned',
          report_mode = ${closingReportMode(sql.raw("l"))}
        FROM sessions s
        WHERE l.id = ${link.id}::uuid AND l.closed_at IS NULL
          AND s.id = ${link.sessionId}::uuid
          AND NOT ${privateSession(sessionAlias("s"))}`);
      const [row] = await db
        .select({ closedAt: t.closedAt })
        .from(t)
        .where(eq(t.id, link.id));
      return row !== undefined && row.closedAt !== null;
    },

    openingHold: (link) => reservationHold(db, link),

    async reopen(linkId, openedByTs) {
      await db
        .update(t)
        .set({ openedByTs })
        .where(and(eq(t.id, linkId), isNull(t.sessionId)));
      return read(linkId);
    },
  };

  async function read(linkId: string): Promise<SessionLinkRecord> {
    const [row] = await db
      .select(columns)
      .from(t)
      .where(eq(t.id, linkId))
      .limit(1);
    if (!row) throw new Error(`session link ${linkId} not found`);
    return row;
  }
}
