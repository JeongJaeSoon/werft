import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  relationHolds,
  SLACK_FEATURES,
  type SlackFeatureCatalog,
  type UserLocale,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import {
  MEMBER_NOTICE_KINDS,
  MEMBER_NOTICE_TO,
  MEMBER_NOTICE_WINDOW_MS,
  type MemberNotice,
  type MemberNoticeClaim,
  type MemberNoticeInput,
  type MemberNoticeOver,
  type MemberNoticeQueued,
  type MemberNoticeSettle,
  type MemberNoticeSkip,
  type MemberNoticeStore,
  type MemberNoticeTo,
  type NoticeReader,
  noticeOf,
} from "@werft-ai/platform";
import { and, eq, lt, type SQL, sql } from "drizzle-orm";
import { agentUsable } from "../access-control/index.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import { markSecretLinesTold } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { slackInstallations, slackMemberNotices } from "../schema.ts";
import { insertSystemReceipt } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type MemorySecretNoticeDeps,
  memorySecretsToTell,
  type QueuedSecretFiles,
  queueMemorySecretNotices,
} from "./memory-secret-notices.ts";
import {
  noticesNow,
  peopleIn,
  slackAccountsIn,
  surelyOpens,
} from "./notices-now.ts";
import { owedInSlack, toldReceipts } from "./owed-by-receipts.ts";
import {
  approversOfNewScopes,
  appsToApprove,
  askedScopesOf,
  onNewSlackScopes,
} from "./slack-scope-asks.ts";
import { keepMemorySecrets, keepNotices } from "./system-notices.ts";

/** Longer than any send: a try older than this died with its process. */
const SEND_LOST_AFTER_MS = 5 * 60_000;

// Of person `u` and the app's install `i`: whether they are an active member
// of its workspace who may sign in, and the account they have linked in its
// Slack team now.
export const memberNoticeRecipient = sql`
  (u.disabled_at IS NULL AND EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.workspace_id = i.workspace_id AND m.user_id = u.id
      AND m.disabled_at IS NULL AND m.blocked_at IS NULL)) AS member,
  (SELECT la.external_user_id FROM linked_accounts la
   WHERE la.workspace_id = i.workspace_id AND la.user_id = u.id
     AND la.provider = 'slack' AND la.status = 'active'
     AND la.external_tenant = i.team_id
     AND la.external_user_id ~ '^[UW][A-Z0-9]+$') AS linked_id`;
type Recipient = { member: boolean; linked_id: string | null };

/** What a person is in the workspace of notice `n`, now. */
const noticeStanding = sql`
  (SELECT m.role FROM memberships m
   WHERE m.workspace_id = n.workspace_id AND m.user_id = n.user_id) AS role,
  (w.primary_owner_user_id = n.user_id) IS TRUE AS primary`;
type Standing = { role: WorkspaceRole | null; primary: boolean };

/**
 * Why the notice may not go to its person, or be edited, now. Whoever tells or
 * edits one asks this; what an approver may approve is counted besides.
 */
function keptFrom(
  kind: MemberNotice["kind"],
  to: Recipient & Standing & { slack_user_id: string },
): MemberNoticeSkip | null {
  const skip = unreachable(to) ?? misses(MEMBER_NOTICE_TO[kind], to);
  if (skip !== null) return skip;
  return to.linked_id === to.slack_user_id ? null : "account_changed";
}

function misses(
  needed: MemberNoticeTo,
  { role, primary }: Standing,
): MemberNoticeSkip | null {
  switch (needed) {
    case "owner":
      return relationHolds("workspace", role, "owner") ? null : "not_an_admin";
    case "primary_owner":
      return primary ? null : "not_primary_owner";
    case "self":
    case "approver":
      return null;
  }
}

/** The kinds that say what became of their deletion, once that is settled. */
const DELETIONS = [
  "conversation_deletion_scheduled",
  "conversation_deletion_scheduled_yours",
] as const satisfies readonly MemberNotice["kind"][];

const DELETION_KEY = "conversation_deletion:";
/** The source key of the notice of a deletion booked for `after`. */
export const deletionKey = (hiddenId: string, after: Date) =>
  `${DELETION_KEY}${hiddenId}:${after.toISOString()}`;

/** The row the console lists of the deletion that notice `n` is about. */
const listedOf = sql`
  (s.workspace_id = n.workspace_id AND s.source_key = n.source_key
    AND s.user_id = n.user_id AND n.kind IN (${sqlLiterals(DELETIONS)})
    AND s.kind IN ('conversation_deletion', 'your_conversation_deletion'))`;

/**
 * Lists what an earlier release told of a booked deletion and did not list, as
 * it stands now: a message is changed by what is listed of it. Its receipt
 * says who booked it and what names it.
 */
const listEarlierDeletions = (db: Database) =>
  db.execute(sql`
    INSERT INTO system_notices
      (id, workspace_id, user_id, source_key, kind, facts, created_at)
    SELECT gen_random_uuid(), n.workspace_id, n.user_id, n.source_key,
      'conversation_deletion', jsonb_build_object(
        'talk', jsonb_build_object('id', left(b.result ->> 'name_id', 8),
          'agent', jsonb_build_object('agent', '')),
        'hidden', b.result ->> 'hidden_id',
        'by', jsonb_build_object('user', b.actor ->> 'actor_user_id'),
        'reason', coalesce(b.result ->> 'reason', 'written'),
        'at', CASE WHEN h.state = 'deleted' THEN to_json(h.deleted_at)::jsonb
          ELSE b.result -> 'delete_after' END)
        || CASE WHEN h.state = 'deleted' THEN '{"state": "deleted"}'::jsonb
          WHEN h.state IN ('delete_scheduled', 'deleting')
            THEN '{"state": "booked"}'::jsonb
          ELSE jsonb_build_object('state', 'cancelled', 'over', NULL,
            'returned', h.id IS NULL) END,
      n.created_at
    FROM slack_member_notices n
    JOIN LATERAL (
      SELECT r.result, r.actor FROM receipts r
      WHERE r.owner_id = n.workspace_id::text
        AND r.operation = 'schedule_conversation_deletion'
        AND n.source_key = ${DELETION_KEY} || (r.result ->> 'hidden_id') || ':'
          || (r.result ->> 'delete_after')
      LIMIT 1) b ON true
    LEFT JOIN hidden_conversations h ON h.workspace_id = n.workspace_id
      AND h.id::text = b.result ->> 'hidden_id'
    WHERE n.kind = ${DELETIONS[0]}
      AND (n.status = 'pending' OR n.standing_channel_id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM system_notices s WHERE ${listedOf})
    ON CONFLICT DO NOTHING`);

const unreachable = (to: Recipient): MemberNoticeSkip | null => {
  if (!to.member) return "not_a_member";
  return to.linked_id === null ? "not_linked" : null;
};

/** The app a notice goes out by now and its reader; none connected, undefined. */
async function noticeTo(db: Database, workspaceId: string, userId: SQL) {
  const [to] = rowsOf<
    Recipient & { slack_app_id: string; installation_id: string }
  >(
    await db.execute(sql`
      SELECT a.id AS slack_app_id, i.id AS installation_id,
        ${memberNoticeRecipient}
      FROM slack_apps a
      JOIN slack_installations i ON i.app_id = a.app_id
        AND i.workspace_id = a.workspace_id
      JOIN users u ON u.id = ${userId}
      WHERE a.workspace_id = ${workspaceId}::uuid
        AND a.kind = 'link' AND a.state = 'created'
        AND i.status = 'verified' AND i.connected_at IS NOT NULL
      ORDER BY i.connected_at DESC
      LIMIT 1`),
  );
  return to;
}

/** Whether a notice to the person would go out, as things are now. */
export async function noticeReaches(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const to = await noticeTo(db, workspaceId, sql`${userId}::uuid`);
  return to !== undefined && unreachable(to) === null;
}

/**
 * Queues one notice from the workspace's own Slack app to one person, and
 * lists it for them in the console, app or not. It asks Slack nothing and may
 * join the caller's transaction. The one way in for every such notice but an
 * app's last (`takeLastNotice`): who may be told, and that they are told once,
 * is decided here and again as it is sent.
 */
export async function enqueueMemberNotice(
  db: Database,
  input: MemberNoticeInput,
): Promise<MemberNoticeQueued> {
  const { workspaceId, userId, sourceKey } = input;
  const notice = noticeOf(input);
  // To anyone but who booked it, the row of the booking itself says so.
  if (
    input.kind !== "conversation_deletion_cancelled" ||
    notice.kind === "your_deletion_cancelled"
  ) {
    await keepNotices(db, [{ workspaceId, userId, sourceKey, notice }]);
  }
  return queueNotice(db, input);
}

async function queueNotice(
  db: Database,
  input: Omit<MemberNoticeInput, "kind" | "facts"> & {
    kind: MemberNotice["kind"];
    /** As the row keeps them, which a claim may turn into what is said. */
    facts: Record<string, unknown>;
  },
): Promise<MemberNoticeQueued> {
  const to = await noticeTo(db, input.workspaceId, sql`${input.userId}::uuid`);
  if (to === undefined) return "not_connected";
  const skip = unreachable(to);
  const [row] = await db
    .insert(slackMemberNotices)
    .values({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      slackAppId: to.slack_app_id,
      installationId: to.installation_id,
      sourceKey: input.sourceKey,
      kind: input.kind,
      userId: input.userId,
      slackUserId: to.linked_id,
      createdAt: DB_NOW,
      ...(input.delayMs !== undefined && {
        nextAttemptAt: fromDbNow(input.delayMs),
      }),
      ...(skip === null
        ? { status: "pending", facts: input.facts }
        : {
            status: "skipped",
            errorCode: skip,
            facts: {},
            settledAt: DB_NOW,
          }),
    })
    .onConflictDoNothing()
    .returning({ id: slackMemberNotices.id });
  if (row === undefined) return "duplicate";
  return skip === null ? "queued" : "skipped";
}

/** The notice as its message says it now, and whom that mentions. */
async function asSaid(
  db: Database,
  reader: NoticeReader,
  teamId: string,
  notice: Notice,
): Promise<Pick<MemberNoticeClaim, "notice" | "accounts">> {
  const [now = notice] = await noticesNow(
    db,
    reader,
    [notice],
    surelyOpens(db, reader),
  );
  return {
    notice: now,
    accounts: await slackAccountsIn(
      db,
      reader.workspaceId,
      teamId,
      peopleIn([now]),
    ),
  };
}

/**
 * For the transaction in which a person takes the workspace's own app out,
 * before its install ends: whether it was sending notices, and its last one,
 * already taken for the caller to send. That goes to the primary owner, unless
 * they are the one doing it or cannot be reached.
 */
export async function takeLastNotice(
  tx: Database,
  input: {
    workspaceId: string;
    slackAppId: string;
    actorUserId: string | null;
    receiptId: string;
    /** Whether the app's token opened, so that anything can be sent. */
    canSend: boolean;
  },
): Promise<{ wasInstalled: boolean; notice: MemberNoticeClaim | null }> {
  const [to] = rowsOf<
    Recipient & {
      installation_id: string;
      team_id: string;
      workspace_name: string;
      user_id: string | null;
      locale: UserLocale | null;
      by_name: string | null;
    }
  >(
    await tx.execute(sql`
      SELECT i.id AS installation_id, i.team_id, w.name AS workspace_name, u.id AS user_id,
             u.locale, actor.display_name AS by_name, ${memberNoticeRecipient}
      FROM slack_apps a
      JOIN slack_installations i ON i.app_id = a.app_id
        AND i.workspace_id = a.workspace_id
      JOIN workspaces w ON w.id = a.workspace_id
      LEFT JOIN users u ON u.id = w.primary_owner_user_id
      LEFT JOIN users actor ON actor.id = ${input.actorUserId}::uuid
      WHERE a.id = ${input.slackAppId}::uuid
        AND a.workspace_id = ${input.workspaceId}::uuid AND a.kind = 'link'
        AND i.status = 'verified' AND i.connected_at IS NOT NULL
      ORDER BY i.connected_at DESC
      LIMIT 1`),
  );
  if (to === undefined) return { wasInstalled: false, notice: null };
  if (
    !input.canSend ||
    to.user_id === null ||
    to.user_id === input.actorUserId ||
    to.by_name === null ||
    input.actorUserId === null ||
    // It is read as the primary owner's (`MEMBER_NOTICE_TO`), and goes at once.
    !to.member ||
    to.linked_id === null
  ) {
    return { wasInstalled: true, notice: null };
  }
  const said = {
    kind: "app_disconnected",
    facts: { by_name: to.by_name, by_id: input.actorUserId },
  } satisfies MemberNotice;
  const notice = {
    ...said,
    ...(await asSaid(
      tx,
      { workspaceId: input.workspaceId, userId: to.user_id },
      to.team_id,
      noticeOf(said),
    )),
    id: randomUUID(),
    workspaceId: input.workspaceId,
    workspaceName: to.workspace_name,
    slackAppId: input.slackAppId,
    slackUserId: to.linked_id,
    locale: to.locale ?? DEFAULT_USER_LOCALE,
    attempts: 1,
  } satisfies MemberNoticeClaim;
  await tx.insert(slackMemberNotices).values({
    id: notice.id,
    workspaceId: notice.workspaceId,
    slackAppId: notice.slackAppId,
    installationId: to.installation_id,
    sourceKey: `receipt:${input.receiptId}`,
    kind: notice.kind,
    userId: to.user_id,
    slackUserId: notice.slackUserId,
    facts: notice.facts,
    status: "sending",
    attempts: notice.attempts,
    createdAt: DB_NOW,
    attemptedAt: DB_NOW,
  });
  return { wasInstalled: true, notice };
}

/**
 * Ends an install of the workspace's own app whose token Slack takes no
 * longer, with a receipt that names no person. One verified again since
 * `readAt` stays.
 */
export async function endLostInstall(
  tx: Database,
  installationId: string,
  readAt: Date | SQL,
): Promise<void> {
  const [ended] = await tx
    .update(slackInstallations)
    .set({ status: "revoked", revokedAt: DB_NOW })
    .where(
      and(
        eq(slackInstallations.id, installationId),
        eq(slackInstallations.status, "verified"),
        lt(slackInstallations.verifiedAt, readAt),
      ),
    )
    .returning({
      workspaceId: slackInstallations.workspaceId,
      appId: slackInstallations.appId,
      teamId: slackInstallations.teamId,
    });
  if (ended === undefined) return;
  await insertSystemReceipt(tx, {
    id: randomUUID(),
    ownerId: ended.workspaceId,
    requestId: null,
    operation: "disconnect_slack_system_app",
    targetRef: {
      resource: { kind: "workspace", id: ended.workspaceId },
      workspace_id: ended.workspaceId,
    },
    status: "succeeded",
    result: { app_id: ended.appId, team_id: ended.teamId, via: "slack" },
  });
}

/** A notice whose facts are all there but for memory files, named as it is sent. */
type NoticeAsQueued =
  | Exclude<MemberNotice, { kind: "memory_secrets_found" }>
  | { kind: "memory_secrets_found"; facts: QueuedSecretFiles };

/** The notices of the workspaces' own Slack apps, and their one-time sends. */
export function createPostgresMemberNoticeStore(
  db: Database,
  catalog: SlackFeatureCatalog = SLACK_FEATURES,
  /** Left out, no lines of memory files are told of. */
  secrets: MemorySecretNoticeDeps | null = null,
): MemberNoticeStore {
  const close = (
    tx: Database,
    id: string,
    status: "skipped" | "failed",
    errorCode: string,
  ) =>
    tx
      .update(slackMemberNotices)
      .set({ status, errorCode, facts: {}, settledAt: DB_NOW })
      .where(eq(slackMemberNotices.id, id));
  // Whether person `u` sees the agent notice `n` names, as it is sent.
  const agentShown = agentUsable(
    db,
    sql`n.workspace_id`,
    { userId: sql`n.user_id`, keyAgentId: null },
    sql`(n.facts ->> 'agent_id')::uuid`,
  );
  const collecting: Pick<
    MemberNoticeStore,
    "collect" | "collectScopeAsks" | "collectMemorySecrets"
  > = {
    async collect(limit) {
      await listEarlierDeletions(db);
      const owed = rowsOf<{
        workspace_id: string;
        user_id: string;
        source_key: string;
        notice: Exclude<MemberNotice, { kind: "memory_secrets_found" }>;
      }>(
        await db.execute(sql`
          SELECT i.workspace_id, u.id AS user_id,
                 'receipt:' || r.id::text AS source_key,
                 jsonb_build_object('kind', owed.kind, 'facts', owed.facts) AS notice
          FROM slack_apps a
          JOIN slack_installations i ON i.app_id = a.app_id
            AND i.workspace_id = a.workspace_id
          JOIN receipts r ON r.owner_id = i.workspace_id::text
            AND ${toldReceipts}
            AND r.status = 'succeeded'
            AND r.created_at >= greatest(i.connected_at, ${fromDbNow(-MEMBER_NOTICE_WINDOW_MS)})
          ${owedInSlack}
          JOIN users u ON u.id::text = owed.user_id
          WHERE a.kind = 'link' AND a.state = 'created'
            AND i.status = 'verified' AND i.connected_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM slack_member_notices n
              WHERE n.workspace_id = i.workspace_id
                AND n.source_key = 'receipt:' || r.id::text
                AND n.kind = owed.kind AND n.user_id = u.id)
          ORDER BY r.created_at, r.id
          LIMIT ${limit}`),
      );
      let queued = 0;
      for (const row of owed) {
        const put = await enqueueMemberNotice(db, {
          ...row.notice,
          workspaceId: row.workspace_id,
          userId: row.user_id,
          sourceKey: row.source_key,
        });
        if (put === "queued") queued += 1;
      }
      return queued;
    },

    collectScopeAsks: () =>
      onNewSlackScopes(db, catalog, async (tx, scopes) => {
        for (const person of await approversOfNewScopes(tx, catalog, scopes)) {
          await queueNotice(tx, {
            ...person,
            sourceKey: `slack_scopes:${scopes.join(",")}`,
            kind: "slack_apps_to_approve",
            // Counted anew at each try.
            facts: { scopes },
          });
        }
      }),

    collectMemorySecrets: async () => {
      if (secrets === null) return;
      await queueMemorySecretNotices(db, secrets, {
        reaches: (workspaceId, userId) =>
          noticeReaches(db, workspaceId, userId),
        queue: (tx, notice) =>
          queueNotice(tx, { ...notice, kind: "memory_secrets_found" }),
        list: (tx, { facts, ...to }) =>
          keepMemorySecrets(tx, { ...to, ...facts }),
      });
    },
  };

  /** The next notice; of memory files, with what was queued for its facts. */
  const takeNext = () =>
    db.transaction(async (tx) => {
      await tx
        .update(slackMemberNotices)
        .set({
          status: "uncertain",
          errorCode: "send_interrupted",
          facts: {},
          settledAt: DB_NOW,
        })
        .where(
          and(
            eq(slackMemberNotices.status, "sending"),
            sql`${slackMemberNotices.attemptedAt} < ${fromDbNow(-SEND_LOST_AFTER_MS)}`,
          ),
        );
      for (;;) {
        const [row] = rowsOf<
          Recipient &
            Standing & {
              id: string;
              workspace_id: string;
              workspace_name: string;
              team_id: string;
              slack_app_id: string;
              slack_user_id: string;
              user_id: string;
              over: boolean;
              notice:
                | Exclude<NoticeAsQueued, { kind: "slack_apps_to_approve" }>
                | {
                    kind: "slack_apps_to_approve";
                    facts: { scopes: string[] };
                  };
              locale: UserLocale | null;
              connected: boolean;
            }
        >(
          await tx.execute(sql`
              SELECT n.id, n.workspace_id, w.name AS workspace_name,
                     i.team_id, n.slack_app_id, n.slack_user_id, n.user_id, u.locale,
                     ${noticeStanding},
                     jsonb_build_object('kind', n.kind, 'facts',
                       CASE WHEN n.facts ? 'agent_name'
                           AND ${agentShown} IS NOT TRUE
                         THEN n.facts || '{"agent_name": null}'::jsonb
                         ELSE n.facts END) AS notice,
                     (a.state = 'created' AND i.status = 'verified'
                       AND i.connected_at <= n.created_at) IS TRUE AS connected,
                     EXISTS (SELECT 1 FROM system_notices s WHERE ${listedOf}
                       AND s.facts ->> 'state' <> 'booked') AS over,
                     ${memberNoticeRecipient}
              FROM slack_member_notices n
              JOIN workspaces w ON w.id = n.workspace_id
              JOIN slack_apps a ON a.id = n.slack_app_id
              JOIN slack_installations i ON i.id = n.installation_id
              JOIN users u ON u.id = n.user_id
              WHERE n.status = 'pending'
                AND n.next_attempt_at <= clock_timestamp()
                AND n.kind IN (${sqlLiterals(MEMBER_NOTICE_KINDS)})
                -- One naming a scope this build does not ask for is left to
                -- the build that does: only it can count the apps.
                AND (n.kind <> 'slack_apps_to_approve'
                  OR n.facts -> 'scopes' <@ ${JSON.stringify(askedScopesOf(catalog))}::jsonb)
              ORDER BY n.next_attempt_at, n.id
              LIMIT 1
              FOR UPDATE OF n SKIP LOCKED`),
        );
        if (row === undefined) return null;
        if (!row.connected) {
          await close(tx, row.id, "failed", "app_disconnected");
          continue;
        }
        // What they are as it is sent, not as it was queued.
        const skip = keptFrom(row.notice.kind, row);
        if (skip !== null) {
          await close(tx, row.id, "skipped", skip);
          continue;
        }
        if (row.over) {
          await close(tx, row.id, "skipped", "already_settled");
          continue;
        }
        let notice: NoticeAsQueued;
        if (row.notice.kind === "slack_apps_to_approve") {
          const count = await appsToApprove(
            tx,
            catalog,
            row.notice.facts.scopes,
            {
              workspaceId: row.workspace_id,
              userId: row.user_id,
              role: row.role,
            },
          );
          if (count === 0) {
            await close(tx, row.id, "skipped", "nothing_to_approve");
            continue;
          }
          notice = { kind: row.notice.kind, facts: { count } };
        } else {
          notice = row.notice;
        }
        const [taken] = await tx
          .update(slackMemberNotices)
          .set({
            status: "sending",
            attempts: sql`${slackMemberNotices.attempts} + 1`,
            attemptedAt: DB_NOW,
          })
          .where(eq(slackMemberNotices.id, row.id))
          .returning({ attempts: slackMemberNotices.attempts });
        if (!taken) throw new Error(`member notice ${row.id} vanished`);
        const reader = { workspaceId: row.workspace_id, userId: row.user_id };
        const claim = {
          id: row.id,
          workspaceId: row.workspace_id,
          workspaceName: row.workspace_name,
          slackAppId: row.slack_app_id,
          slackUserId: row.slack_user_id,
          locale: row.locale ?? DEFAULT_USER_LOCALE,
          attempts: taken.attempts,
        };
        if (notice.kind === "memory_secrets_found") {
          return { queued: notice, claim, reader, teamId: row.team_id };
        }
        const said = await asSaid(tx, reader, row.team_id, noticeOf(notice));
        return {
          queued: null,
          claim: { ...notice, ...said, ...claim } satisfies MemberNoticeClaim,
        };
      }
    });

  return {
    ...collecting,

    async claim() {
      for (;;) {
        const taken = await takeNext();
        if (taken === null) return null;
        if (taken.queued === null) return taken.claim;
        // Not in that transaction: what the person sees is read on another
        // connection.
        const { queued, claim, reader, teamId } = taken;
        const now =
          secrets &&
          (await memorySecretsToTell(db, secrets, reader, queued.facts));
        if (now === null) {
          await close(db, claim.id, "skipped", "already_settled");
          continue;
        }
        await db
          .update(slackMemberNotices)
          .set({ facts: now.kept })
          .where(eq(slackMemberNotices.id, claim.id));
        const notice = { kind: queued.kind, facts: now.facts };
        const said = await asSaid(db, reader, teamId, noticeOf(notice));
        return { ...notice, ...said, ...claim };
      }
    },

    settle: (claim, result) =>
      db.transaction(async (tx) => {
        if (result.status === "sent") {
          const [told] = await tx
            .select({
              facts: slackMemberNotices.facts,
              workspaceId: slackMemberNotices.workspaceId,
              userId: slackMemberNotices.userId,
              sourceKey: slackMemberNotices.sourceKey,
            })
            .from(slackMemberNotices)
            .where(
              and(
                eq(slackMemberNotices.id, claim.id),
                eq(slackMemberNotices.kind, "memory_secrets_found"),
              ),
            );
          if (told !== undefined) {
            const { facts, ...to } = told;
            const { files = [] } = facts as Partial<QueuedSecretFiles>;
            await markSecretLinesTold(tx, files);
            // Listed once they are told of: until then they are queued anew.
            await keepMemorySecrets(tx, { ...to, files });
          }
        }
        const [settled] = await tx
          .update(slackMemberNotices)
          .set({
            ...settledColumns(result),
            ...(result.status === "sent" &&
              result.channelId !== undefined && {
                standingChannelId: sql`CASE WHEN ${slackMemberNotices.kind} IN (${sqlLiterals(DELETIONS)}) THEN ${result.channelId} END`,
                // Counted anew for its edit.
                attempts: sql`CASE WHEN ${slackMemberNotices.kind} IN (${sqlLiterals(DELETIONS)}) THEN 0 ELSE ${slackMemberNotices.attempts} END`,
              }),
          })
          .where(
            and(
              eq(slackMemberNotices.id, claim.id),
              eq(slackMemberNotices.status, "sending"),
              eq(slackMemberNotices.attempts, claim.attempts),
            ),
          )
          .returning({
            installationId: slackMemberNotices.installationId,
          });
        if (!settled || result.status !== "failed" || !result.disconnected) {
          return;
        }
        // Not an install found working since this try read its token.
        await endLostInstall(
          tx,
          settled.installationId,
          sql`(SELECT n.attempted_at FROM slack_member_notices n
               WHERE n.id = ${claim.id}::uuid)`,
        );
      }),

    claimOver: () =>
      db.transaction(async (tx) => {
        for (;;) {
          const [row] = rowsOf<
            Omit<
              MemberNoticeOver,
              "locale" | "attempts" | "notice" | "accounts"
            > & {
              locale: UserLocale | null;
              to: Recipient & Standing & { slack_user_id: string };
              kind: (typeof DELETIONS)[number];
              notice: Notice;
              reader: NoticeReader;
              team_id: string;
            }
          >(
            await tx.execute(sql`
            SELECT n.id, n.workspace_id AS "workspaceId",
                   w.name AS "workspaceName", n.slack_app_id AS "slackAppId",
                   n.standing_channel_id AS "channelId", n.slack_ts AS "slackTs",
                   u.locale, n.kind, i.team_id, to_jsonb(to_) AS to,
                   jsonb_build_object('kind', s.kind, 'facts', s.facts) AS notice,
                   jsonb_build_object('workspaceId', n.workspace_id,
                     'userId', n.user_id) AS reader
            FROM slack_member_notices n
            JOIN system_notices s ON ${listedOf}
              AND s.facts ->> 'state' <> 'booked'
            JOIN workspaces w ON w.id = n.workspace_id
            JOIN slack_apps a ON a.id = n.slack_app_id
            JOIN slack_installations i ON i.id = n.installation_id
            JOIN users u ON u.id = n.user_id
            CROSS JOIN LATERAL (SELECT ${memberNoticeRecipient},
              ${noticeStanding}, n.slack_user_id) to_
            WHERE n.status = 'sent'
              AND n.standing_channel_id IS NOT NULL
              AND n.next_attempt_at <= clock_timestamp()
              AND a.state = 'created' AND i.status = 'verified'
            ORDER BY n.next_attempt_at, n.id
            LIMIT 1
            FOR UPDATE OF n SKIP LOCKED`),
          );
          if (row === undefined) return null;
          const { to, locale, kind, notice, reader, team_id, ...over } = row;
          if (keptFrom(kind, to) !== null) {
            await tx
              .update(slackMemberNotices)
              .set({ standingChannelId: null })
              .where(eq(slackMemberNotices.id, row.id));
            continue;
          }
          const [taken] = await tx
            .update(slackMemberNotices)
            .set({
              attempts: sql`${slackMemberNotices.attempts} + 1`,
              nextAttemptAt: fromDbNow(SEND_LOST_AFTER_MS),
            })
            .where(eq(slackMemberNotices.id, row.id))
            .returning({ attempts: slackMemberNotices.attempts });
          if (!taken) throw new Error(`member notice ${row.id} vanished`);
          return {
            ...over,
            locale: locale ?? DEFAULT_USER_LOCALE,
            attempts: taken.attempts,
            ...(await asSaid(tx, reader, team_id, notice)),
          };
        }
      }),

    async settleOver({ id, attempts }, retryInMs) {
      await db
        .update(slackMemberNotices)
        .set(
          retryInMs === null
            ? { standingChannelId: null }
            : { nextAttemptAt: fromDbNow(retryInMs) },
        )
        .where(
          and(
            eq(slackMemberNotices.id, id),
            eq(slackMemberNotices.attempts, attempts),
          ),
        );
    },
  };
}

function settledColumns(result: MemberNoticeSettle) {
  switch (result.status) {
    case "pending":
      return {
        status: result.status,
        errorCode: result.errorCode,
        nextAttemptAt: fromDbNow(result.retryInMs),
      };
    case "sent":
      return {
        status: result.status,
        slackTs: result.slackTs,
        errorCode: null,
        facts: {},
        settledAt: DB_NOW,
      };
    default:
      return {
        status: result.status,
        errorCode: result.errorCode,
        facts: {},
        settledAt: DB_NOW,
      };
  }
}
