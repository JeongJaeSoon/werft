import {
  CLOSING_ADMISSION_STATES,
  type RequesterAuth,
  TURN_PERMISSION_REVOKED_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  type BudgetRoot,
  budgetRootOfTurn,
  type GitHubMention,
  type GitHubMentionStore,
  type MentionHolder,
  type MentionItem,
  type MentionTurnEnd,
  type MentionTurnLeft,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  turnRowPlace,
  workspaceStopHolds,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { notifyAfterCommit } from "../commit-notices.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { newTurnSources } from "../conversations/index.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import {
  commitsPushedFor,
  createMentionRows,
  endWorkOf,
  giveMentioned,
  mentionOf,
  mentionsOnItem,
  moveMention,
  settleMention,
  writtenBefore,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import { githubMentions, sessions, turns } from "../schema.ts";
import {
  type AskerKindParticipation,
  askerNow,
  type CutTurnRequesterParticipation,
  cancelQueuedInput,
  cancelTurnsOfWait,
  expression,
  lastTurnSequence,
  lastTurnStatus,
  mentionIdOf,
  mentionsBegin,
  queueUnsentTurn,
  requesterRootOf,
  requesterStands,
  revokedTurn,
  sessionOutOfSight,
  sessionRests,
  settleStatus,
  turnAwaitsInput,
  turnCallerRefusal,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { wokenTurnCause } from "./held-cause.ts";
import { sessionIdle } from "./woken-session-turns.ts";

// A comment on GitHub as the turn of a session: which session has the issue
// or pull request, whether it may take a turn now, and how that turn ended.

export type MentionTurnParts = CutTurnRequesterParticipation &
  AskerKindParticipation;

/**
 * How the session `s` stands for one more turn, but for its hiding. Made as it
 * is used: the modules it is made of import each other.
 */
const standsNow = () => sql<"open" | "busy" | "stopped" | "ended">`CASE
  WHEN s.source_deleted_at IS NOT NULL
    OR s.admission_state IN (${sqlLiterals(CLOSING_ADMISSION_STATES)}) THEN 'ended'
  WHEN s.takeover_required_at IS NOT NULL OR s.admission_state <> 'active'
    OR ${turnAwaitsInput(sql`s.id`)} OR ${sessionRests(sql`s.id`)} THEN 'stopped'
  WHEN NOT ${sessionIdle(sql`s.id`)} THEN 'busy'
  WHEN coalesce(${lastTurnStatus(sql`s.id`)}
    IN ('interrupted', 'cancelled', 'outcome_unknown'), false)
    -- One taken out of line for its asker's sake stopped no work.
    AND NOT EXISTS (SELECT 1 FROM turns lt WHERE lt.session_id = s.id
      AND lt.status = 'cancelled'
      AND lt.terminal_reason = ${TURN_PERMISSION_REVOKED_REASON}
      AND lt.sequence = (${lastTurnSequence(expression(sql`s.id`), "mt")})) THEN 'stopped'
  ELSE 'open' END`;

/** The sessions `github_work` rows name, newest work first, as they stand. */
async function worksOf(
  db: Database,
  { workspaceId, githubRepositoryId, number }: MentionItem,
  role: "holder" | "guest",
): Promise<MentionHolder[]> {
  const rows = rowsOf<{
    session_id: string;
    agent_id: string;
    owner_id: string;
    has_it: boolean;
    stands: Exclude<MentionHolder["stands"], "hidden">;
  }>(
    await db.execute(sql`
      SELECT * FROM (
        SELECT DISTINCT ON (k.agent_id) k.session_id, k.agent_id, s.owner_id,
          (k.ended_at IS NULL) AS has_it, k.started_at, ${standsNow()} AS stands
        FROM github_work k JOIN sessions s ON s.id = k.session_id
        WHERE k.workspace_id = ${workspaceId}::uuid
          AND k.github_repository_id = ${githubRepositoryId}
          AND k.pull_request_number = ${number} AND k.role = ${role}
        ORDER BY k.agent_id, k.ended_at IS NULL DESC, k.started_at DESC) one
      ORDER BY has_it DESC, started_at DESC`),
  );
  return await Promise.all(
    rows.map(async ({ session_id: sessionId, stands, ...row }) => ({
      sessionId,
      agentId: row.agent_id,
      hasPart: row.has_it,
      stands: (await sessionOutOfSight(db, row.owner_id, sessionId))
        ? "hidden"
        : stands,
    })),
  );
}

/**
 * A wait on a commit of the pull request's branch is one on the pull request
 * too. What a later comment asked for is not among them.
 */
async function turnsLeftOn(
  db: Database,
  mention: GitHubMention,
): Promise<MentionTurnLeft[]> {
  const { workspaceId, githubRepositoryId, repositoryId, number } = mention;
  const rows = rowsOf<{
    session_id: string;
    agent_id: string;
    owner_id: string;
    sequence: number;
    wait_id: string | null;
  }>(
    await db.execute(sql`
      SELECT DISTINCT k.session_id, k.agent_id, s.owner_id, t.sequence,
        w.id AS wait_id
      FROM github_work k JOIN sessions s ON s.id = k.session_id
      JOIN turns t ON t.session_id = s.id
        AND t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)})
      LEFT JOIN agent_waits w ON w.session_id = s.id
        AND w.id = (t.requester_auth ->> 'wait_id')::uuid
      LEFT JOIN ${githubMentions} ON ${githubMentions.id} =
        (t.requester_auth -> 'root' ->> 'mention_id')::uuid
      WHERE k.workspace_id = ${workspaceId}::uuid
        AND k.github_repository_id = ${githubRepositoryId}
        AND k.pull_request_number = ${number} AND k.ended_at IS NOT NULL
        AND (${githubMentions.id} IS NULL OR ${writtenBefore(mention)})
        AND (${mentionsOnItem(mention)} OR (w.repository_id = ${repositoryId}
          AND (w.pull_request_number = ${number}
            OR (w.pull_request_number = 0
              AND w.commit_sha IN ${commitsPushedFor(sql`k`)}))))
      ORDER BY t.sequence`),
  );
  const seen = await Promise.all(
    rows.map(async ({ session_id: sessionId, owner_id, ...row }) =>
      (await sessionOutOfSight(db, owner_id, sessionId))
        ? []
        : [
            {
              sessionId,
              agentId: row.agent_id,
              sequence: row.sequence,
              waitId: row.wait_id,
            },
          ],
    ),
  );
  return seen.flat();
}

/**
 * Takes the turns the wait woke and that have not started out of the session's
 * line. False where there is none.
 */
export async function dropWokenTurns(
  db: Database,
  at: { sessionId: string; waitId: string },
): Promise<boolean> {
  const { sessionId } = at;
  return await transactionWithBindingRetry(db, async (tx) => {
    await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .for("update");
    const now = await dbNow(tx);
    const dropped = await cancelTurnsOfWait(tx, { ...at, now });
    if (dropped.length === 0) return false;
    await settleStatus(tx, { sessionId, now });
    await notifyAfterCommit(tx, "session_events", sessionId);
    return true;
  });
}

/** The requester of the session's first turn: whose work it has always been. */
async function firstAsker(tx: Database, sessionId: string) {
  const [first] = await tx
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence))
    .limit(1);
  return first;
}

/** Whose budget the session's work is spent from. */
export async function budgetRootOfSession(
  db: Database,
  sessionId: string,
): Promise<BudgetRoot> {
  const first = await firstAsker(db, sessionId);
  return (first && budgetRootOfTurn(first)) ?? { kind: "none" };
}

/** The person who first asked for the session's work; null for no person. */
export async function askerOfSession(
  db: Database,
  sessionId: string,
): Promise<string | null> {
  const first = await firstAsker(db, sessionId);
  if (first === undefined) return null;
  const root = requesterRootOf(first);
  return root.requester_kind === "user" ? root.requester_id : null;
}

/** Whether the turn the session runs, or runs next, goes on for a mention. */
export async function worksForMention(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [turn] = await db
    .select({ auth: turns.requesterAuth })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.status, [...UNFINISHED_TURN_STATUSES]),
      ),
    )
    .orderBy(asc(turns.sequence))
    .limit(1);
  return mentionIdOf(turn?.auth) !== null;
}

/** The turn `t` goes on for the mention `id`, or for what such a turn awaited. */
const turnFor = (id: string) =>
  sql`t.requester_auth -> 'root' ->> 'mention_id' = ${id}`;

/** What was asked for: a turn nobody asked for, `t`, answers no comment. */
const asked = sql`(t.requester_auth ->> 'unasked') IS DISTINCT FROM 'true'`;

/** The turn the attempt runs, where somebody asked for it. */
async function runningTurn(
  db: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
) {
  const t = alias(turns, "t");
  const [turn] = await db
    .select({
      sequence: t.sequence,
      auth: t.requesterAuth,
      woken: sql<boolean>`${t.requesterAuth} ->> 'method' = 'wait'`,
    })
    .from(t)
    .where(
      and(
        eq(t.sessionId, sessionId),
        eq(t.attemptId, attemptId),
        eq(t.status, "running"),
        asked,
      ),
    );
  return turn;
}

/** How soon before a turn may start its mention's writer is asked of. */
const SEEN_LATELY = sql`now() - interval '30 seconds'`;

export function createMentionStoreWith(
  db: Database,
  parts: MentionTurnParts,
): GitHubMentionStore {
  return {
    ...createMentionRows(db),

    async holder(item) {
      const [now] = await worksOf(db, item, "holder");
      return now ?? null;
    },

    guests: (item) => worksOf(db, item, "guest"),

    turnsLeft: (mention) => turnsLeftOn(db, mention),

    async before(mention) {
      const rows = await db
        .select({ row: githubMentions, ownerId: sessions.ownerId })
        .from(githubMentions)
        .innerJoin(sessions, eq(sessions.id, githubMentions.sessionId))
        .where(
          and(
            mentionsOnItem(mention),
            eq(githubMentions.workspaceId, mention.workspaceId),
            inArray(githubMentions.state, ["waiting", "working"]),
            writtenBefore(mention),
          ),
        );
      const seen = await Promise.all(
        rows.map(async ({ row, ownerId }) =>
          (await sessionOutOfSight(db, ownerId, row.sessionId ?? ""))
            ? []
            : [mentionOf(row)],
        ),
      );
      return seen.flat();
    },

    async turnsDue(limit) {
      const t = alias(turns, "t");
      const due = await db
        .select({
          row: githubMentions,
          sessionId: t.sessionId,
          turnId: t.id,
          queuedAt: t.createdAt,
          first: sql<boolean>`t.requester_auth ->> 'method' = 'github_mention'
            AND t.requester_auth -> 'carried_from' IS NULL`,
        })
        .from(t)
        .innerJoin(
          githubMentions,
          sql`${githubMentions.id} = (t.requester_auth -> 'root' ->> 'mention_id')::uuid`,
        )
        .where(
          and(
            eq(t.status, "queued"),
            asked,
            sql`coalesce(${githubMentions.writerSeenAt} <= ${SEEN_LATELY}, true)`,
            sql`NOT EXISTS (SELECT 1 FROM turns e
              WHERE e.session_id = t.session_id AND e.sequence < t.sequence
                AND e.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))`,
            sql`NOT ${workspaceStoppedOf(sql`${githubMentions.workspaceId}`)}`,
          ),
        )
        .orderBy(asc(t.id))
        .limit(limit);
      return due.map(({ row, ...turn }) => ({
        ...turn,
        heard: row.heard,
        mention: mentionOf(row),
      }));
    },

    withdraw: ({ mention, sessionId, turnId }, outcome) =>
      transactionWithBindingRetry(db, async (tx) => {
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
          .for("update");
        const [turn] = await tx
          .select({ id: turns.id })
          .from(turns)
          .where(and(eq(turns.id, turnId), eq(turns.status, "queued")));
        if (turn === undefined) return false;
        const now = await dbNow(tx);
        await cancelQueuedInput(tx, {
          sessionId,
          now,
          ...revokedTurn(turnId),
        });
        await settleStatus(tx, { sessionId, now });
        await notifyAfterCommit(tx, "session_events", sessionId);
        if (outcome === "again") {
          await moveMention(tx, mention.id, {
            state: "received",
            sessionId: null,
            turnSequence: null,
            nextTryAt: DB_NOW,
          });
        } else await settleMention(tx, mention, outcome);
        return true;
      }),

    hand: (mention, { sessionId, message, asksChange }) =>
      transactionWithBindingRetry(db, async (tx) => {
        // The workspace before the session, as its emergency stop locks them.
        const stopped = await workspaceStopHolds(
          tx,
          mention.workspaceId,
          "share",
        );
        const [session] = await tx
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.id, sessionId),
              eq(sessions.workspaceId, mention.workspaceId),
            ),
          )
          .for("update");
        if (session === undefined) return { outcome: "ended" };
        const [asks] = await tx
          .select({ id: githubMentions.id })
          .from(githubMentions)
          .where(
            and(
              eq(githubMentions.id, mention.id),
              eq(githubMentions.state, mention.state),
            ),
          )
          .for("update");
        // Called off meanwhile: whoever did so has settled it.
        if (asks === undefined) return { outcome: "ended" };
        if (await sessionOutOfSight(tx, session.ownerId, sessionId)) {
          return { outcome: "hidden" };
        }
        const [at] = rowsOf<{
          stands: "open" | "busy" | "stopped" | "ended";
          begins: boolean;
          agent_id: string | null;
        }>(
          await tx.execute(sql`
            SELECT ${standsNow()} AS stands, ${mentionsBegin} AS begins,
              ${agentIdOfRelease(sql`s.agent_release_id`)} AS agent_id
            FROM sessions s WHERE s.id = ${sessionId}::uuid`),
        );
        if (at === undefined || at.agent_id === null) {
          return { outcome: "ended" };
        }
        if (at.stands !== "open") return { outcome: at.stands };
        if (stopped || !at.begins) return { outcome: "busy" };
        const first = await firstAsker(tx, sessionId);
        if (first === undefined) return { outcome: "ended" };
        // On the permission of whoever first asked for the work, as it is now.
        const { root, judged } = await askerNow(
          tx,
          session.workspaceId,
          requesterRootOf(first),
          parts,
        );
        const stands = await requesterStands(
          tx,
          session,
          {
            actorId: null,
            requesterKind: judged.requester_kind,
            requesterId: judged.requester_id,
            requesterAuth: judged.requester_auth,
          },
          parts,
        );
        const place = await turnRowPlace(tx, async () => [], first.id);
        if (
          !stands ||
          (await turnCallerRefusal(
            tx,
            sessionId,
            String(first.sequence),
            place?.requesterUserId ?? null,
          )) !== null
        ) {
          return { outcome: "not_permitted" };
        }
        const requesterAuth: RequesterAuth = {
          method: "github_mention",
          mention_id: mention.id,
          root: { ...root, mention_id: mention.id },
          ...(asksChange ? { asks_change: true as const } : {}),
        };
        const sequence = await queueUnsentTurn(tx, {
          sessionId,
          agentId: at.agent_id,
          requesterAuth,
          message,
          sources: await newTurnSources(tx, { sessionId, slackMessage: null }),
        });
        await moveMention(tx, mention.id, {
          state: "working",
          agentId: at.agent_id,
          sessionId,
          turnSequence: sequence,
          asksChange,
          attempts: 0,
          nextTryAt: DB_NOW,
        });
        return { outcome: "queued", sequence };
      }),

    async startedSession({ id, workspaceId }) {
      const [row] = rowsOf<{ id: string; begun: boolean }>(
        await db.execute(sql`
          SELECT s.id, t.terminal_reason
            IS DISTINCT FROM ${TURN_PERMISSION_REVOKED_REASON} AS begun
          FROM github_mentions m
          JOIN sessions s ON s.workspace_id = m.workspace_id
            AND s.created_at >= m.received_at
          JOIN turns t ON t.session_id = s.id AND t.sequence = 1
          WHERE m.id = ${id}::uuid AND m.workspace_id = ${workspaceId}::uuid
            AND t.requester_auth ->> 'method' = 'github_mention'
            AND t.requester_auth ->> 'mention_id' = ${id}
          LIMIT 1`),
      );
      return row === undefined ? null : { sessionId: row.id, begun: row.begun };
    },

    started: (
      mention,
      { sessionId, agentId, asksChange, role, onPullRequest },
    ) =>
      db.transaction(async (tx) => {
        const { workspaceId, repositoryId, githubRepositoryId, number } =
          mention;
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
          .for("update");
        if (role !== null) {
          // The row of a session that is over, before a pass has ended it.
          for (const one of await worksOf(tx, mention, role)) {
            if (one.stands !== "ended") continue;
            await endWorkOf(tx, one.sessionId, mention, await dbNow(tx));
          }
          await giveMentioned(tx, {
            workspaceId,
            agentId,
            sessionId,
            repositoryId,
            githubRepositoryId,
            pullRequestNumber: number,
            role,
            follow: onPullRequest,
          });
        }
        await moveMention(tx, mention.id, {
          state: "working",
          agentId,
          sessionId,
          turnSequence: 1,
          asksChange,
          attempts: 0,
          nextTryAt: DB_NOW,
        });
      }),

    async turnEnd({ id, sessionId, turnSequence, answerId }) {
      if (sessionId === null || turnSequence === null) {
        throw new Error(`mention ${id} is of no turn`);
      }
      const told = answerId !== null;
      const [turn] = rowsOf<{
        sequence: number;
        status: string;
        cause: string | null;
        answers: Record<string, number>;
      }>(
        await db.execute(sql`
          SELECT t.sequence, t.status, ${wokenTurnCause} AS cause, m.answers
          FROM turns t JOIN github_mentions m ON m.id = ${id}::uuid
          WHERE t.session_id = ${sessionId}::uuid AND ${turnFor(id)}
            AND ${
              told
                ? sql`t.sequence > ${turnSequence}`
                : // One cut off and run again by itself is the later one.
                  sql`t.sequence >= ${turnSequence} AND t.requester_auth ->> 'method' <> 'wait'`
            }
            AND ${asked}
          ORDER BY t.sequence ${told ? sql`ASC` : sql`DESC`} LIMIT 1`),
      );
      if (turn === undefined) {
        const [left] = rowsOf<{ waits: boolean; answered: boolean }>(
          await db.execute(sql`
            SELECT m.answers <> '{}'::jsonb AS answered,
              EXISTS (SELECT 1 FROM agent_waits w JOIN turns t
                ON t.session_id = w.session_id AND t.sequence = w.armed_turn_sequence
                WHERE w.session_id = ${sessionId}::uuid AND w.state <> 'ended'
                  -- One that only follows the pull request was asked by nobody.
                  AND NOT (w.unasked OR (w.follows_reviews AND w.note IS NULL))
                  AND ${turnFor(id)}) AS waits
            FROM github_mentions m WHERE m.id = ${id}::uuid`),
        );
        return left?.waits === true
          ? { outcome: "waits" }
          : { outcome: "over", answered: left?.answered === true };
      }
      const { sequence, answers } = turn;
      const key = told ? sequence : turnSequence;
      const outcome = outcomeOf(turn);
      return outcome === "running"
        ? { outcome }
        : { outcome, sequence, key, posted: answers[key] ?? null };
    },

    async asked(call) {
      return mentionIdOf((await runningTurn(db, call))?.auth) !== null;
    },

    async answering(call) {
      const { sessionId } = call;
      const turn = await runningTurn(db, call);
      const id = mentionIdOf(turn?.auth);
      if (turn === undefined || id === null) return null;
      const [found] = await db
        .select({
          row: githubMentions,
          agentId: sql<
            string | null
          >`(SELECT ${agentIdOfRelease(sql`s.agent_release_id`)}
            FROM sessions s WHERE s.id = ${sessionId}::uuid)`,
        })
        .from(githubMentions)
        .where(
          and(eq(githubMentions.id, id), isNotNull(githubMentions.nextTryAt)),
        );
      if (found === undefined) return null;
      const { row, agentId } = found;
      // The session it started may run before the row names it.
      const mention = { ...mentionOf(row), sessionId, agentId };
      const key =
        mention.answerId !== null || turn.woken
          ? turn.sequence
          : (mention.turnSequence ?? turn.sequence);
      return { mention, key, posted: row.answers[key] ?? null };
    },
  };
}

function outcomeOf(turn: {
  status: string;
  cause: string | null;
}): Exclude<MentionTurnEnd["outcome"], "waits" | "over"> {
  const { status, cause } = turn;
  switch (status) {
    case "completed":
    case "failed":
      return cause === null ? "ended" : cause === "failed" ? cause : "refused";
    case "interrupted":
    case "cancelled":
      return "stopped";
    case "outcome_unknown":
      return "failed";
    default:
      return "running";
  }
}
