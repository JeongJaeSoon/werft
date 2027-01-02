import { randomUUID } from "node:crypto";
import {
  LISTED_NOTICE_KINDS,
  type ListedNotice,
  type Notice,
  noticeTo,
} from "@werft-ai/contracts/notices";
import {
  type MemberNotice,
  type NoticeReader,
  noticeOf,
  type SessionViewer,
  SYSTEM_NOTICE_KEPT_DAYS,
  SYSTEM_NOTICE_WINDOW_MS,
  type SystemNotice,
  type SystemNoticeStore,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { workspaceAdmin } from "../access-control/index.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { systemNotices, users, workspaces } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  memorySecretsToTell,
  type QueuedSecretFiles,
} from "./memory-secret-notices.ts";
import {
  byIdAlone,
  managedAmong,
  noticesNow,
  type OpensSession,
  opensAs,
  withWhatIsLeft,
} from "./notices-now.ts";
import { owedOnWeb, toldReceipts } from "./owed-by-receipts.ts";

/** Of those that ask for nothing, how many a list holds. */
const LISTED = 200;

/** The kinds that may ask for something. */
const MAY_ASK = [
  "member_access_ended",
  "company_accounts_off",
  "company_accounts_unread",
] as const satisfies readonly ListedNotice["kind"][];

const isListed = (notice: Notice): notice is ListedNotice =>
  (LISTED_NOTICE_KINDS as readonly string[]).includes(notice.kind);

export type NoticeToKeep = NoticeReader & {
  sourceKey: string;
  notice: Notice;
  /** When it happened; left out, now. */
  at?: Date | string;
};

/**
 * Lists the notices for their people in the console, each event once. Ones the
 * notices tab does not list are left out. In the caller's transaction.
 */
export async function keepNotices(
  db: Database,
  kept: readonly NoticeToKeep[],
): Promise<void> {
  const rows = kept.flatMap(
    ({ workspaceId, userId, sourceKey, notice, at }) => {
      if (!isListed(notice)) return [];
      return {
        id: randomUUID(),
        workspaceId,
        userId,
        sourceKey,
        kind: notice.kind,
        facts: byIdAlone(notice).facts as Record<string, unknown>,
        createdAt:
          at === undefined ? DB_NOW : sql`${new Date(at).toISOString()}`,
      };
    },
  );
  if (rows.length === 0) return;
  // Who a conversation names may have no account here any more, and what it is
  // told with, a deletion among them, is not to fail for that.
  const known = new Set(
    (
      await db
        .select({ id: users.id })
        .from(users)
        .where(
          inArray(
            users.id,
            rows.map(({ userId }) => userId),
          ),
        )
    ).map(({ id }) => id),
  );
  const theirs = rows.filter(({ userId }) => known.has(userId));
  if (theirs.length === 0) return;
  await db.insert(systemNotices).values(theirs).onConflictDoNothing();
}

/**
 * Lists the memory files their person is told of, by id and by lines: what
 * they are called is looked up as the list is read, as `memorySecretsNow` says.
 * A file whose lines the person has in the list already is left out.
 */
export async function keepMemorySecrets(
  tx: Database,
  {
    files: found,
    ...to
  }: NoticeReader & QueuedSecretFiles & { sourceKey: string },
): Promise<void> {
  const listed = (
    await tx
      .select({ facts: systemNotices.facts })
      .from(systemNotices)
      .where(
        and(
          eq(systemNotices.workspaceId, to.workspaceId),
          eq(systemNotices.userId, to.userId),
          eq(systemNotices.kind, "memory_secrets_found"),
        ),
      )
  ).flatMap(({ facts }) => (facts as QueuedSecretFiles).files);
  const files = found.filter((file) =>
    file.lines.some(
      (line) =>
        !listed.some(
          (one) =>
            one.document_id === file.document_id &&
            one.revision === file.revision &&
            one.lines.includes(line),
        ),
    ),
  );
  if (files.length === 0) return;
  await tx
    .insert(systemNotices)
    .values({
      id: randomUUID(),
      ...to,
      kind: "memory_secrets_found",
      facts: { files },
      createdAt: DB_NOW,
    })
    .onConflictDoNothing();
}

/** The rows with the memory files in them that `viewer` may still change. */
async function memorySecretsNow(
  db: Database,
  reader: NoticeReader,
  viewer: SessionViewer | null,
  rows: readonly SystemNotice[],
): Promise<SystemNotice[]> {
  const now: SystemNotice[] = [];
  for (const row of rows) {
    if (row.notice.kind !== "memory_secrets_found") {
      now.push(row);
      continue;
    }
    const kept = row.notice.facts as unknown as QueuedSecretFiles;
    const said = await memorySecretsToTell(
      db,
      { viewerOf: async () => viewer },
      reader,
      kept,
    );
    if (said === null) continue;
    const { facts } = said;
    const notice = noticeOf({ kind: row.notice.kind, facts }) as ListedNotice;
    now.push({ ...row, notice });
  }
  return now;
}

/** What became of a booked deletion, as the rows told of it hold it. */
type DeletionNow =
  | { state: "cancelled"; byUserId: string | null; returned: boolean }
  | { state: "deleted"; at: Date };

/**
 * Turns every notice of the conversation's booked deletion into what became of
 * it, unread again. Who spoke in it is never told who called it off, and has
 * back what the booking itself took along. Before the booking is ended.
 */
export async function settleDeletionNotices(
  tx: Database,
  { workspaceId, hiddenId }: { workspaceId: string; hiddenId: string },
  now: DeletionNow,
): Promise<void> {
  const facts =
    now.state === "deleted"
      ? { state: now.state, at: now.at.toISOString() }
      : { state: now.state, returned: now.returned };
  const over =
    now.state === "deleted"
      ? {}
      : { over: now.byUserId === null ? null : { user: now.byUserId } };
  await tx
    .update(systemNotices)
    .set({
      facts: sql`${systemNotices.facts} || ${JSON.stringify(facts)}::jsonb
        || CASE ${systemNotices.kind} WHEN 'conversation_deletion'
          THEN ${JSON.stringify(over)}::jsonb
          ELSE CASE WHEN ${now.state === "cancelled"} AND EXISTS (
            SELECT 1 FROM hidden_sessions hs
            WHERE hs.hidden_id = ${hiddenId}::uuid AND hs.by_deletion
              AND left(hs.session_id::text, 8)
                = ${systemNotices.facts} #>> '{talk,id}')
            THEN '{"returned": true}'::jsonb ELSE '{}'::jsonb END END`,
      readAt: null,
    })
    .where(
      and(
        eq(systemNotices.workspaceId, workspaceId),
        inArray(systemNotices.kind, [
          "conversation_deletion",
          "your_conversation_deletion",
        ]),
        sql`split_part(${systemNotices.sourceKey}, ':', 2) = ${hiddenId}`,
        sql`${systemNotices.facts} ->> 'state' = 'booked'`,
      ),
    );
}

/** Has the notices of these booked deletions say when each is carried out now. */
export async function retimeDeletionNotices(
  tx: Database,
  hiddenIds: readonly string[],
): Promise<void> {
  if (hiddenIds.length === 0) return;
  await tx.execute(sql`
    UPDATE system_notices n
    SET facts = n.facts || jsonb_build_object('at', to_json(h.delete_after))
    FROM hidden_conversations h
    WHERE h.id = ANY(${`{${hiddenIds.join(",")}}`}::uuid[])
      AND h.delete_after IS NOT NULL AND n.workspace_id = h.workspace_id
      AND n.kind IN ('conversation_deletion', 'your_conversation_deletion')
      AND split_part(n.source_key, ':', 2) = h.id::text
      AND n.facts ->> 'state' = 'booked'`);
}

const rowOf = {
  id: systemNotices.id,
  kind: systemNotices.kind,
  facts: systemNotices.facts,
  createdAt: systemNotices.createdAt,
  readAt: systemNotices.readAt,
};

const asNotice = ({
  kind,
  facts,
  ...row
}: {
  id: string;
  kind: ListedNotice["kind"];
  facts: Record<string, unknown>;
  createdAt: Date;
  readAt: Date | null;
}): SystemNotice => ({ ...row, notice: { kind, facts } as ListedNotice });

/**
 * What of it is still this person's to read: an owner's while they are one, an
 * agent's while they manage it. Of rows that `noticesNow` has filled in.
 */
async function stillTheirs(
  db: Database,
  reader: NoticeReader,
  rows: SystemNotice[],
): Promise<SystemNotice[]> {
  const agentOf = ({ notice: { facts } }: SystemNotice) =>
    "agent" in facts ? facts.agent.agent : "";
  const [standing] = await db
    .select({
      owner: workspaceAdmin(db, reader.workspaceId, reader.userId),
      primaryOwner: workspaces.primaryOwnerUserId,
    })
    .from(workspaces)
    .where(eq(workspaces.id, reader.workspaceId));
  const askedIn = ({ notice }: SystemNotice) =>
    notice.kind === "address_requests_settled"
      ? notice.facts.asked_in
      : undefined;
  const managed = await managedAmong(
    db,
    reader,
    rows
      .filter((row) => noticeTo(row.notice) === "agent_manager" || askedIn(row))
      .map(agentOf),
  );
  const is = {
    self: true,
    owner: standing?.owner === true,
    primary_owner: standing?.primaryOwner === reader.userId,
    // No notice of theirs is listed: what they may approve is a setup's row.
    approver: false,
  };
  return rows.filter((row) => {
    const manages = managed.has(agentOf(row));
    const asked = askedIn(row);
    if (asked && !asked.opens && !manages) return false;
    const to = noticeTo(row.notice);
    return to === "agent_manager" ? manages : is[to];
  });
}

/** The newest first, as the reader may have them now. */
export async function listSystemNotices(
  db: Database,
  reader: NoticeReader,
  opens: OpensSession,
  /** What the reader sees; left out, no memory file is listed. */
  viewer: SessionViewer | null = null,
): Promise<SystemNotice[]> {
  const theirs = and(
    eq(systemNotices.workspaceId, reader.workspaceId),
    eq(systemNotices.userId, reader.userId),
    // One a newer build wrote waits for a build that has words for it.
    inArray(systemNotices.kind, LISTED_NOTICE_KINDS),
  );
  const newest = await db
    .select(rowOf)
    .from(systemNotices)
    .where(
      and(
        theirs,
        sql`${systemNotices.createdAt} > ${fromDbNow(-SYSTEM_NOTICE_KEPT_DAYS * 86_400_000)}`,
      ),
    )
    .orderBy(desc(systemNotices.createdAt), desc(systemNotices.id))
    .limit(LISTED);
  const have = new Set(newest.map(({ id }) => id));
  const asking = await db
    .select(rowOf)
    .from(systemNotices)
    .where(and(theirs, inArray(systemNotices.kind, [...MAY_ASK])))
    .orderBy(desc(systemNotices.createdAt), desc(systemNotices.id));
  const older = (
    await withWhatIsLeft(
      db,
      reader.workspaceId,
      asking.filter(({ id }) => !have.has(id)).map(asNotice),
    )
  ).filter(({ notice }) => asks(notice));
  const rows = [
    ...(await withWhatIsLeft(
      db,
      reader.workspaceId,
      await memorySecretsNow(db, reader, viewer, newest.map(asNotice)),
    )),
    ...older,
  ];
  const now = await noticesNow(
    db,
    reader,
    rows.map(({ notice }) => notice),
    opens,
  );
  return stillTheirs(
    db,
    reader,
    rows.map((row, index) => ({ ...row, notice: now[index] as ListedNotice })),
  );
}

/** Whether something is left to do about it, as `withWhatIsLeft` found. */
function asks(notice: Notice): boolean {
  switch (notice.kind) {
    case "member_access_ended":
      return (
        (notice.facts.how === "disabled" &&
          (notice.facts.waiting ?? []).length > 0) ||
        (notice.facts.how === "blocked" && notice.facts.waiting === true)
      );
    case "company_accounts_off":
      return (
        notice.facts.waiting?.blocked === true ||
        (notice.facts.waiting?.agents ?? []).length > 0
      );
    case "company_accounts_unread":
      return notice.facts.waiting === true;
    default:
      return false;
  }
}

export async function markNoticesRead(
  db: Database,
  { workspaceId, userId }: NoticeReader,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(systemNotices)
    .set({ readAt: DB_NOW })
    .where(
      and(
        eq(systemNotices.workspaceId, workspaceId),
        eq(systemNotices.userId, userId),
        inArray(systemNotices.id, [...ids]),
        isNull(systemNotices.readAt),
      ),
    );
}

export const createPostgresSystemNoticeStore = (
  db: Database,
): SystemNoticeStore => ({
  list: (reader, viewer) =>
    listSystemNotices(
      db,
      reader,
      opensAs(db, reader.workspaceId, viewer),
      viewer,
    ),
  markRead: (reader, ids) => markNoticesRead(db, reader, ids),
});

/** Lists what the receipts of the last days owe; answers how many. */
export async function collectNoticesOfReceipts(
  db: Database,
  limit: number,
): Promise<number> {
  const owed = rowsOf<{
    workspace_id: string;
    user_id: string;
    source_key: string;
    notice: MemberNotice;
    at: string;
  }>(
    await db.execute(sql`
      SELECT ws.id AS workspace_id, u.id AS user_id,
             'receipt:' || r.id::text AS source_key,
             jsonb_build_object('kind', owed.kind, 'facts', owed.facts) AS notice,
             to_json(r.created_at) AS at
      FROM workspaces ws
      JOIN receipts r ON r.owner_id = ws.id::text
        AND ${toldReceipts}
        AND r.status = 'succeeded'
        AND r.created_at >= ${fromDbNow(-SYSTEM_NOTICE_WINDOW_MS)}
      ${owedOnWeb}
      JOIN users u ON u.id::text = owed.user_id
      WHERE NOT EXISTS (
        SELECT 1 FROM system_notices n
        WHERE n.workspace_id = ws.id AND n.user_id = u.id
          AND n.source_key = 'receipt:' || r.id::text)
      ORDER BY r.created_at, r.id
      LIMIT ${limit}`),
  );
  await keepNotices(
    db,
    owed.map((row) => ({
      workspaceId: row.workspace_id,
      userId: row.user_id,
      sourceKey: row.source_key,
      notice: noticeOf(row.notice),
      at: row.at,
    })),
  );
  return owed.length;
}

/** Drops the old ones that ask for nothing; answers how many. */
export async function dropOldSystemNotices(
  db: Database,
  limit: number,
): Promise<number> {
  const old = lt(
    systemNotices.createdAt,
    fromDbNow(-SYSTEM_NOTICE_KEPT_DAYS * 86_400_000),
  );
  const dropped = await db
    .delete(systemNotices)
    .where(
      inArray(
        systemNotices.id,
        db
          .select({ id: systemNotices.id })
          .from(systemNotices)
          .where(
            and(
              old,
              sql`${systemNotices.kind} NOT IN (${sqlLiterals(MAY_ASK)})`,
            ),
          )
          .limit(limit),
      ),
    )
    .returning({ id: systemNotices.id });
  const mayAsk = await db
    .select({ ...rowOf, workspaceId: systemNotices.workspaceId })
    .from(systemNotices)
    .where(and(old, inArray(systemNotices.kind, [...MAY_ASK])));
  const done: string[] = [];
  for (const workspaceId of new Set(mayAsk.map((row) => row.workspaceId))) {
    const rows = mayAsk.filter((row) => row.workspaceId === workspaceId);
    const left = await withWhatIsLeft(db, workspaceId, rows.map(asNotice));
    done.push(...left.flatMap(({ id, notice }) => (asks(notice) ? [] : [id])));
  }
  if (done.length > 0) {
    await db.delete(systemNotices).where(inArray(systemNotices.id, done));
  }
  return dropped.length + done.length;
}
