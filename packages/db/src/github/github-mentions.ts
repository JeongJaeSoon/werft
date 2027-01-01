import { randomUUID } from "node:crypto";
import type { AgentUsageScope } from "@werft-ai/contracts";
import type {
  GitHubMention,
  GitHubMentionOutcome,
  GitHubMentionStore,
  MentionItem,
  NamedAgent,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  agentUsage,
  catalogRepositories,
  githubApps,
  githubMentionReads,
  githubMentions,
  linkedAccounts,
  sessions,
  workspaceMcpServers,
} from "../schema.ts";
import { insertUnlinkedReceipt, mentionsBegin } from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { linkedWriterOf, mayUseAgent } from "./mention-people.ts";

/** Past what one is worked on for; a replica that died has it tried again. */
const HELD_FOR = sql`now() + interval '5 minutes'`;
const READ_FOR = sql`now() + interval '2 minutes'`;

/** Told where the comment is, or worth no word there: nothing was refused. */
const WENT_WELL: ReadonlySet<GitHubMentionOutcome> = new Set([
  "answered",
  "no_reply",
  "stopped",
]);

/** What was said there for one of these named no agent. */
const NAMED_NO_AGENT: readonly GitHubMentionOutcome[] = [
  "not_linked",
  "no_agent_use",
  "unknown_agent",
  "which_agent",
  "late",
  "told_before",
];

export const mentionsOnItem = ({ githubRepositoryId, number }: MentionItem) =>
  and(
    eq(githubMentions.githubRepositoryId, githubRepositoryId),
    eq(githubMentions.number, number),
  );

export const mentionOf = (
  row: typeof githubMentions.$inferSelect,
): GitHubMention => {
  const {
    outcome: _outcome,
    answers: _answers,
    base: _base,
    heard: _heard,
    writerSeenAt: _writerSeenAt,
    toldAttemptId: _toldAttemptId,
    nextTryAt: _nextTryAt,
    asksStop: _asksStop,
    meantAgentId: _meantAgentId,
    receivedAt: _receivedAt,
    settledAt: _settledAt,
    ...mention
  } = row;
  return mention;
};

/** Moves a mention on. One settled before stays as it is. */
export async function moveMention(
  tx: Database,
  id: string,
  change: Partial<
    Pick<
      typeof githubMentions.$inferSelect,
      | "state"
      | "agentId"
      | "sessionId"
      | "turnSequence"
      | "answerId"
      | "asksChange"
    >
  > & { nextTryAt: Date | SQL; attempts?: number | SQL },
): Promise<void> {
  await tx
    .update(githubMentions)
    .set(change)
    .where(and(eq(githubMentions.id, id), isNotNull(githubMentions.nextTryAt)));
}

/** Who asked, where, and what came of it; never what the comment says. */
async function recordMention(
  tx: Database,
  mention: GitHubMention,
  outcome: GitHubMentionOutcome,
  agentId: string | null,
): Promise<void> {
  const { workspaceId, sessionId, turnSequence, authorId } = mention;
  const [writer] = await tx
    .select({ userId: linkedAccounts.userId })
    .from(linkedAccounts)
    .where(
      and(
        eq(linkedAccounts.workspaceId, workspaceId),
        eq(linkedAccounts.provider, "github"),
        eq(linkedAccounts.externalUserId, String(authorId)),
        eq(linkedAccounts.status, "active"),
      ),
    );
  await insertUnlinkedReceipt(tx, {
    id: randomUUID(),
    ownerId: workspaceId,
    operation: "github_mention",
    targetRef:
      sessionId === null
        ? {
            resource:
              agentId === null
                ? { kind: "workspace", id: workspaceId }
                : { kind: "agent", id: agentId },
            workspace_id: workspaceId,
          }
        : {
            session_id: sessionId,
            turn_id: turnSequence === null ? null : String(turnSequence),
            request_id: null,
          },
    status: WENT_WELL.has(outcome) ? "succeeded" : "failed",
    result: {
      outcome,
      agent_id: agentId,
      repository_id: mention.repositoryId,
      number: mention.number,
      source: mention.source,
      comment_id: mention.commentId,
      github_user_id: authorId,
      github_login: mention.authorLogin,
    },
    actor:
      writer === undefined
        ? null
        : {
            principal: { kind: "user", id: writer.userId },
            actor_user_id: writer.userId,
            agent_id: null,
          },
    requestId: null,
    error: null,
  });
}

/** Whether GitHub's webhook has told of each kind of text there of late. */
const TOLD_OF_ALL = sql<boolean>`(
  SELECT count(DISTINCT d.event) = 3 FROM github_webhook_deliveries d
  JOIN catalog_repositories r ON r.id = ${githubMentionReads.repositoryId}
  WHERE d.workspace_id = ${githubMentionReads.workspaceId} AND d.failure IS NULL
    AND d.event IN ('issues', 'issue_comment', 'pull_request_review_comment')
    AND lower(d.repository) = lower(r.owner || '/' || r.name)
    AND d.received_at > now() - interval '7 days')`;

/** Ends a mention, and records it. One that moved on since stays as it is. */
export async function settleMention(
  tx: Database,
  mention: GitHubMention,
  outcome: GitHubMentionOutcome,
  told: { agentId?: string | null; answerId?: number | null } = {},
): Promise<void> {
  const agentId = told.agentId ?? mention.agentId;
  const settled = await tx
    .update(githubMentions)
    .set({
      state: "settled",
      outcome,
      settledAt: DB_NOW,
      nextTryAt: null,
      agentId,
      ...(told.answerId == null ? {} : { answerId: told.answerId }),
    })
    .where(
      and(
        eq(githubMentions.id, mention.id),
        eq(githubMentions.state, mention.state),
        isNotNull(githubMentions.nextTryAt),
      ),
    )
    .returning({ id: githubMentions.id });
  if (settled.length > 0) await recordMention(tx, mention, outcome, agentId);
}

/** In the order they were written: GitHub's times are whole seconds. */
const writingOrder = (m: SQL) =>
  sql`(${m}.called_at, ${m}.comment_id, ${m}.id)`;

/** Of the mentions on one issue or pull request, those before this one. */
export const writtenBefore = ({ id }: Pick<GitHubMention, "id">) =>
  sql`${writingOrder(sql.raw('"github_mentions"'))}
    < (SELECT me.called_at, me.comment_id, me.id
      FROM ${githubMentions} me WHERE me.id = ${id}::uuid)`;

/** `e` is on the issue or pull request of `github_mentions`, and not over. */
const onItsItem = (e: SQL) => sql`
  ${e}.github_repository_id = ${githubMentions.githubRepositoryId}
    AND ${e}.number = ${githubMentions.number}
    AND ${e}.workspace_id = ${githubMentions.workspaceId}
    AND ${e}.next_try_at IS NOT NULL`;

/**
 * Whether `github_mentions` waits for an earlier one on its issue or pull
 * request: one nothing was decided of yet, or for one that waits for a
 * session itself, any that does. What a session has is not waited for, so a
 * stop reaches it; nor does a stop that names an agent wait for a call for
 * another one, or for what was written after such a call and waits for it.
 */
const afterAnother = sql`EXISTS (
  SELECT 1 FROM ${githubMentions} e
  WHERE ${onItsItem(sql.raw("e"))}
    AND ((e.state = 'received'
        AND NOT (coalesce(${githubMentions.asksStop}, false)
          AND ${githubMentions.meantAgentId} IS NOT NULL
          AND EXISTS (SELECT 1 FROM ${githubMentions} o
            WHERE ${onItsItem(sql.raw("o"))} AND o.state = 'received'
              AND o.meant_agent_id <> ${githubMentions.meantAgentId}
              AND ${writingOrder(sql.raw("o"))} <= ${writingOrder(sql.raw("e"))})))
      OR (e.state = 'waiting' AND ${githubMentions.state} = 'waiting'))
    AND ${writingOrder(sql.raw("e"))} < ${writingOrder(sql.raw('"github_mentions"'))})`;

/** What of the mentions no session is needed for. */
export function createMentionRows(
  db: Database,
): Omit<
  GitHubMentionStore,
  | "before"
  | "turnsDue"
  | "withdraw"
  | "holder"
  | "guests"
  | "turnsLeft"
  | "hand"
  | "startedSession"
  | "started"
  | "turnEnd"
  | "asked"
  | "answering"
> {
  return {
    async begins() {
      const [row] = rowsOf<{ begins: boolean }>(
        await db.execute(sql`SELECT ${mentionsBegin} AS begins`),
      );
      return row?.begins === true;
    },

    async callable(workspaceId) {
      const rows = await db
        .select({
          workspaceId: agents.workspaceId,
          id: agents.id,
          name: agents.name,
          scope: agentUsage.scope,
        })
        .from(agents)
        .leftJoin(agentUsage, eq(agentUsage.agentId, agents.id))
        .where(
          and(
            workspaceId === undefined
              ? undefined
              : eq(agents.workspaceId, workspaceId),
            eq(agents.status, "active"),
            eq(agents.githubEnabled, true),
            isNotNull(agents.activeReleaseId),
            notDeleted(agents),
            sql`NOT ${workspaceStoppedOf(sql`${agents.workspaceId}`)}`,
          ),
        )
        .orderBy(asc(agents.workspaceId), asc(agents.createdAt));
      const by = new Map<string, NamedAgent[]>();
      for (const { workspaceId: of, id, name, scope } of rows) {
        const agent = {
          id,
          name,
          scope: (scope ?? "workspace") as AgentUsageScope,
        };
        by.set(of, [...(by.get(of) ?? []), agent]);
      }
      return [...by].map(([of, named]) => ({ workspaceId: of, agents: named }));
    },

    async appOf(connectionId) {
      const [app] = await db
        .select({ workspaceId: githubApps.workspaceId, slug: githubApps.slug })
        .from(githubApps)
        .where(
          and(
            sql`${githubApps.id}::text = ${connectionId}`,
            notDeleted(githubApps),
          ),
        );
      return app ?? null;
    },

    async follow(repositories, whole) {
      const listed = JSON.stringify(
        repositories.map(({ workspaceId, repositoryId }) => ({
          workspace_id: workspaceId,
          repository_id: repositoryId,
        })),
      );
      const rows = sql`jsonb_to_recordset(${listed}::jsonb)
        AS l(workspace_id uuid, repository_id text)`;
      await db.transaction(async (tx) => {
        if (whole) {
          await tx.execute(sql`
            DELETE FROM ${githubMentionReads} k WHERE NOT EXISTS (
              SELECT 1 FROM ${rows} WHERE l.workspace_id = k.workspace_id
                AND l.repository_id = k.repository_id)`);
        }
        await tx.execute(sql`
          INSERT INTO ${githubMentionReads} (workspace_id, repository_id)
          SELECT DISTINCT l.workspace_id, l.repository_id FROM ${rows}
          ON CONFLICT DO NOTHING`);
      });
    },

    readsDue: (limit) =>
      db.transaction(async (tx) => {
        const due = await tx
          .select({
            workspaceId: githubMentionReads.workspaceId,
            repositoryId: githubMentionReads.repositoryId,
            startedAt: githubMentionReads.startedAt,
            item: githubMentionReads.itemsSince,
            comment: githubMentionReads.commentsSince,
            line: githubMentionReads.linesSince,
            signalled: TOLD_OF_ALL,
          })
          .from(githubMentionReads)
          .where(sql`${githubMentionReads.nextReadAt} <= now()`)
          .orderBy(githubMentionReads.nextReadAt)
          .limit(limit)
          .for("update", { of: githubMentionReads, skipLocked: true });
        for (const at of due) {
          await tx
            .update(githubMentionReads)
            .set({ nextReadAt: READ_FOR, readingSince: DB_NOW })
            .where(readAt(at));
        }
        return due.map(({ item, comment, line, ...reading }) => ({
          ...reading,
          since: { item, comment, line },
        }));
      }),

    async readDone(at, nextReadAt, found) {
      await db
        .update(githubMentionReads)
        .set({
          // Told of something while it was read: once more, from where it is.
          nextReadAt: sql`CASE WHEN ${githubMentionReads.signalledAt} > ${githubMentionReads.readingSince}
            THEN now() ELSE ${nextReadAt.toISOString()}::timestamptz END`,
          readingSince: null,
          ...(found === undefined
            ? {}
            : {
                itemsSince: found.since.item,
                commentsSince: found.since.comment,
                linesSince: found.since.line,
                appSlug: found.slug,
              }),
        })
        .where(readAt(at));
    },

    async signalled(workspaceIds, githubRepositoryId) {
      if (workspaceIds.length === 0) return false;
      const told = await db
        .update(githubMentionReads)
        .set({
          signalledAt: DB_NOW,
          nextReadAt: sql`CASE WHEN ${githubMentionReads.readingSince} > now() - interval '2 minutes'
            THEN ${githubMentionReads.nextReadAt} ELSE now() END`,
        })
        .where(
          and(
            inArray(githubMentionReads.workspaceId, [...workspaceIds]),
            sql`${githubMentionReads.repositoryId} IN (
              SELECT r.id FROM ${catalogRepositories} r
              WHERE r.github_repository_id = ${githubRepositoryId})`,
          ),
        )
        .returning({ repositoryId: githubMentionReads.repositoryId });
      return told.length > 0;
    },

    async calledAt(repositoryId) {
      const [read] = await db
        .select({
          workspaceId: githubMentionReads.workspaceId,
          slug: sql<string>`${githubMentionReads.appSlug}`,
        })
        .from(githubMentionReads)
        .where(
          and(
            eq(githubMentionReads.repositoryId, repositoryId),
            isNotNull(githubMentionReads.appSlug),
          ),
        )
        .limit(1);
      return read ?? null;
    },

    async take(place, author, call) {
      const taken = await db
        .insert(githubMentions)
        .values({
          id: randomUUID(),
          ...place,
          authorId: author.id,
          authorLogin: author.login,
          calledAt: call.at,
          headSha: call.headSha,
          base: call.base,
        })
        .onConflictDoNothing()
        .returning({ id: githubMentions.id });
      return taken.length > 0;
    },

    due: (limit) =>
      db.transaction(async (tx) => {
        const due = await tx
          .select()
          .from(githubMentions)
          .where(
            and(
              sql`${githubMentions.nextTryAt} <= now()`,
              sql`NOT ${workspaceStoppedOf(sql`${githubMentions.workspaceId}`)}`,
              // One nobody looked at yet is, to tell what its turn is after.
              sql`(${githubMentions.state} = 'working' OR NOT ${afterAnother}
                OR (${githubMentions.state} = 'received' AND ${githubMentions.asksStop} IS NULL))`,
              // One held back past its day is told so: it begins nothing.
              sql`(${githubMentions.state} = 'working' OR ${mentionsBegin}
                OR ${githubMentions.calledAt} < now() - interval '1 day')`,
            ),
          )
          .orderBy(githubMentions.nextTryAt)
          .limit(limit)
          .for("update", { skipLocked: true });
        if (due.length > 0) {
          await tx
            .update(githubMentions)
            .set({ nextTryAt: HELD_FOR })
            .where(
              inArray(
                githubMentions.id,
                due.map(({ id }) => id),
              ),
            );
        }
        return due.map(mentionOf);
      }),

    itsTurn: ({ id }, { asksStop, named, agentId }) =>
      db.transaction(async (tx) => {
        const mine = eq(githubMentions.id, id);
        await tx
          .update(githubMentions)
          .set({ asksStop, meantAgentId: named })
          .where(mine);
        const [now] = await tx
          .select({ free: sql<boolean>`NOT ${afterAnother}` })
          .from(githubMentions)
          .where(mine);
        if (now?.free !== true) return false;
        // With nothing before it undecided, whom it is for changes no more.
        if (named === null && !asksStop) {
          await tx
            .update(githubMentions)
            .set({ meantAgentId: agentId })
            .where(mine);
        }
        return true;
      }),

    async again(id, at, failed) {
      await moveMention(db, id, {
        nextTryAt: at,
        ...(failed ? { attempts: sql`${githubMentions.attempts} + 1` } : {}),
      });
    },

    settle: (mention, outcome, told) =>
      db.transaction((tx) => settleMention(tx, mention, outcome, told)),

    async calledOff(mention, agentId) {
      const [one] = await db
        .select({ id: githubMentions.id })
        .from(githubMentions)
        .where(
          and(
            mentionsOnItem(mention),
            eq(githubMentions.workspaceId, mention.workspaceId),
            eq(githubMentions.outcome, "stopped"),
            isNull(githubMentions.answerId),
            agentId === null ? undefined : eq(githubMentions.agentId, agentId),
            lte(githubMentions.calledAt, mention.calledAt),
            gte(githubMentions.settledAt, mention.calledAt),
            ne(githubMentions.id, mention.id),
          ),
        )
        .limit(1);
      return one !== undefined;
    },

    async passedBy(mention, agentId) {
      const rows = await db
        .select()
        .from(githubMentions)
        .where(
          and(
            mentionsOnItem(mention),
            eq(githubMentions.workspaceId, mention.workspaceId),
            eq(githubMentions.state, "received"),
            eq(githubMentions.meantAgentId, agentId),
            eq(githubMentions.asksStop, false),
            writtenBefore(mention),
          ),
        );
      return rows.map(mentionOf);
    },

    async willBegin(id, heard) {
      await db
        .update(githubMentions)
        .set({ heard, writerSeenAt: DB_NOW })
        .where(eq(githubMentions.id, id));
    },

    async writerSeen(id, sessionId) {
      await db
        .update(githubMentions)
        .set({ writerSeenAt: DB_NOW })
        .where(eq(githubMentions.id, id));
      // Its worker asks for the turn it was held from.
      await notifyAfterCommit(db, "session_events", sessionId);
    },

    async writtenThrough(workspaceId, { id, clientId }) {
      const [app] = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM ${githubApps} a WHERE a.workspace_id = ${workspaceId}::uuid
            AND (a.app_id = ${id}::bigint OR a.client_id = ${clientId}::text)
          UNION ALL
          SELECT 1 FROM ${workspaceMcpServers} m
          WHERE m.workspace_id = ${workspaceId}::uuid
            AND m.oauth #>> '{client,clientId}' = ${clientId}::text
          LIMIT 1`),
      );
      return app !== undefined;
    },

    async told(mention, { sequence, answerId }) {
      await moveMention(db, mention.id, {
        turnSequence: sequence,
        answerId,
        attempts: 0,
        nextTryAt: DB_NOW,
      });
    },

    async posted(id, key, answerId) {
      await db
        .update(githubMentions)
        .set({
          answers: sql`${githubMentions.answers} || jsonb_build_object(${String(key)}::text, ${answerId}::bigint)`,
        })
        .where(eq(githubMentions.id, id));
    },

    async toldBefore(item, reason) {
      const [told] = await db
        .select({ id: githubMentions.id })
        .from(githubMentions)
        .where(and(mentionsOnItem(item), eq(githubMentions.outcome, reason)))
        .limit(1);
      return told !== undefined;
    },

    linkedWriter: (workspaceId, authorId) =>
      linkedWriterOf(db, workspaceId, authorId),
    mayUse: (input) => mayUseAgent(db, input),

    async agentOfAnswer(workspaceId, of) {
      const [row] =
        "mentionId" in of
          ? await db
              .select({ agentId: githubMentions.agentId })
              .from(githubMentions)
              .where(
                and(
                  eq(githubMentions.id, of.mentionId),
                  eq(githubMentions.workspaceId, workspaceId),
                  // Still worked on, or not answered with a refusal's words.
                  sql`coalesce(${githubMentions.outcome}, 'answered')
                    NOT IN (${sqlLiterals(NAMED_NO_AGENT)})`,
                ),
              )
          : await db
              .select({ agentId: agentIdOfRelease(sessions.agentReleaseId) })
              .from(sessions)
              .where(
                and(
                  eq(sessions.id, of.sessionId),
                  eq(sessions.workspaceId, workspaceId),
                ),
              );
      return row?.agentId ?? null;
    },

    async lastCalled(item) {
      const [row] = await db
        .select({ agentId: githubMentions.agentId })
        .from(githubMentions)
        .where(
          and(
            mentionsOnItem(item),
            eq(githubMentions.workspaceId, item.workspaceId),
            isNotNull(githubMentions.agentId),
            inArray(githubMentions.outcome, [...WENT_WELL]),
          ),
        )
        .orderBy(desc(githubMentions.settledAt))
        .limit(1);
      return row?.agentId ?? null;
    },

    waits: (mention, to, at) =>
      moveMention(db, mention.id, { state: "waiting", ...to, nextTryAt: at }),
  };
}

const readAt = (at: { workspaceId: string; repositoryId: string }) =>
  and(
    eq(githubMentionReads.workspaceId, at.workspaceId),
    eq(githubMentionReads.repositoryId, at.repositoryId),
  );
