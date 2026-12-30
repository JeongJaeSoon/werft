import { randomUUID } from "node:crypto";
import {
  addressAskText,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AddressAskCard,
  type AddressAskOutcome,
  type AddressAskStore,
  type EgressLogRoutes,
  egressHostOf,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { maskForReader } from "@werft-ai/system";
import { sql } from "drizzle-orm";
import { memberSignsIn } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import {
  holdAttemptFence,
  type RefusedAddress,
  refusedAddressIn,
  refusedTurnAskedBy,
  runningTurnId,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { originThreadAskedIn, takesFrom } from "./code-channel-links.ts";
import { linkDetached } from "./detached-threads.ts";

type AskedAt = {
  linkId: string;
  slackAppId: string;
  installationId: string;
  channelId: string;
  threadTs: string;
  slackUserId: string;
  locale: UserLocale | null;
};

/**
 * Where the person asked the turn with a message in Slack; null elsewhere, and
 * for one whose sign-in is blocked.
 */
async function askedInSlack(
  db: Database,
  { sessionId, userId }: AddressAskCard,
  sequence: number,
): Promise<AskedAt | null> {
  const [found] = rowsOf<AskedAt>(
    await db.execute(sql`
      SELECT l.id AS "linkId", sa.id AS "slackAppId", i.id AS "installationId",
        l.channel_id AS "channelId", l.thread_id AS "threadTs",
        la.external_user_id AS "slackUserId", u.locale
      FROM turns
      JOIN sessions s ON s.id = turns.session_id AND NOT s.preview
      JOIN session_links l ON l.session_id = turns.session_id
        AND l.role = 'primary' AND l.closed_at IS NULL
        AND NOT ${linkDetached()}
        AND ${takesFrom(sql`l.id`, sql`l.channel_id`, sql`turns.slack_message->>'channel_id'`)}
      JOIN slack_installations i ON i.id = l.installation_id
        AND i.team_id = turns.slack_message->>'team_id'
        AND i.status <> 'revoked'
      JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.agent_id = l.agent_id
      JOIN users u ON u.id = ${userId}::uuid
      JOIN linked_accounts la ON la.workspace_id = l.workspace_id
        AND la.user_id = u.id AND la.provider = 'slack'
        AND la.external_tenant = i.team_id AND la.status = 'active'
        AND ${memberSignsIn(sql`la.workspace_id`, sql`la.user_id`)}
      WHERE turns.session_id = ${sessionId}::uuid
        AND turns.sequence = ${sequence}
      LIMIT 1`),
  );
  if (found === undefined) return null;
  const origin = await originThreadAskedIn(db, found.linkId, {
    sessionId,
    sequence,
  });
  return { ...found, ...origin };
}

/**
 * The session's cards to the person for the address: how many were written,
 * and whether one written since `decidedAt` is in the thread or on its way.
 */
async function earlierCards(
  tx: Database,
  { sessionId }: AddressAskCard,
  to: AskedAt,
  { host, port, decidedAt }: RefusedAddress & { host: string },
): Promise<{ written: number; stands: boolean }> {
  const [found] = rowsOf<{ written: number; stands: boolean }>(
    await tx.execute(sql`
      SELECT count(*)::int AS written, coalesce(bool_or(
        o.status IN ('pending', 'sending', 'sent')
        AND (${decidedAt?.toISOString() ?? null}::timestamptz IS NULL
          OR o.created_at > ${decidedAt?.toISOString() ?? null}::timestamptz)
      ), false) AS stands
      FROM ${slackOutbox} o
      WHERE o.session_id = ${sessionId}::uuid
        AND o.body ->> 'tells' = 'addressAsk'
        AND o.slack_user_id = ${to.slackUserId}
        AND o.body -> 'address_ask' ->> 'host' = ${host}
        AND o.body -> 'address_ask' ->> 'port' = ${String(port)}`),
  );
  return found ?? { written: 0, stands: false };
}

export function createPostgresAddressAskStore(
  db: Database,
  routes: EgressLogRoutes,
): AddressAskStore {
  return {
    async offer(card) {
      const workspaceId = card.workspaceId.toLowerCase();
      const [routed, model] = await Promise.all([
        routes.routed(workspaceId),
        routes.modelEndpoints(workspaceId),
      ]);
      const { packageHosts } = routes;
      return db.transaction<AddressAskOutcome>(async (tx) => {
        if (await holdAttemptFence(tx, card)) return { outcome: "turn_over" };
        const turnId = await runningTurnId(tx, card);
        if (turnId === null) return { outcome: "turn_over" };
        const host = egressHostOf(card.host);
        const refused =
          host === null
            ? null
            : await refusedAddressIn(
                tx,
                {
                  workspaceId,
                  agentId: card.agentId.toLowerCase(),
                  sessionId: card.sessionId,
                  host,
                  port: card.port,
                },
                { routed, model, packageHosts },
              );
        if (host === null || refused === null) {
          return { outcome: "not_refused" };
        }
        const { port, stands } = refused;
        if (
          card.ownTurnsOnly &&
          (await refusedTurnAskedBy(tx, {
            workspaceId,
            agentId: card.agentId.toLowerCase(),
            userId: card.userId,
            address: { host, port },
            sessionId: card.sessionId,
          })) === null
        ) {
          return { outcome: "not_theirs" };
        }
        if (stands === "address_blocked") return { outcome: "blocked" };
        if (stands === "already_allowed") return { outcome: "allowed" };
        if (stands === "not_opened" || stands === "returned") {
          return { outcome: stands };
        }
        // Written by the model and shown on one line, to people.
        const why = maskForReader(card.why.replace(/[\p{Cc}\p{Cs}\s]+/gu, " "));
        if (stands === "asked") return { outcome: "asked", host, port, why };
        const to = await askedInSlack(tx, card, Number(turnId));
        if (to !== null) {
          const earlier = await earlierCards(tx, card, to, {
            ...refused,
            host,
          });
          if (earlier.stands) {
            return { outcome: "shown_before", host, port, why };
          }
          const locale = to.locale ?? DEFAULT_USER_LOCALE;
          const reason = SLACK_NOTICE_MESSAGES[locale].addressAskWhy.replace(
            "{why}",
            () => why,
          );
          const [row] = await tx
            .insert(slackOutbox)
            .values({
              id: randomUUID(),
              workspaceId: card.workspaceId,
              agentId: card.agentId,
              slackAppId: to.slackAppId,
              installationId: to.installationId,
              ...surfaceOutboxSaid({
                kind: "notice",
                body: {
                  tells: "addressAsk",
                  text: `${addressAskText(locale, "addressAsk", { host, port })}\n${reason}`,
                  locale,
                  address_ask: { host, port, why },
                },
              }),
              channelId: to.channelId,
              threadTs: to.threadTs,
              slackUserId: to.slackUserId,
              sessionId: card.sessionId,
              sessionLinkId: to.linkId,
              dedupeKey: `address_ask:${card.sessionId}:${host}:${port}:${card.userId}:${earlier.written}`,
            })
            .onConflictDoNothing({ target: slackOutbox.dedupeKey })
            .returning({ id: slackOutbox.id });
          if (row) await wakeSlack(tx, "outbox");
        }
        return { outcome: "offered", host, port, why };
      });
    },
  };
}
