import {
  GITHUB_LINK_TENANT,
  scopesForRole,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import type { GitHubSessionContext, LinkedWriter } from "@werft-ai/platform";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { turnSubmitter } from "../access-control/index.ts";
import { pushesForMention } from "../action/index.ts";
import type { Database } from "../queries.ts";
import { githubMentions, linkedAccounts, turns } from "../schema.ts";
import { mentionIdOf } from "../sessions/index.ts";
import { usageOf } from "../usage/index.ts";

// Who wrote a comment on GitHub is, in Werft: by the number GitHub gives the
// account, never by its login, which can be given up and taken by another.

export async function linkedWriterOf(
  db: Database,
  workspaceId: string,
  authorId: number,
): Promise<LinkedWriter | null> {
  const [link] = await db
    .select({
      userId: linkedAccounts.userId,
      linkedAccountId: linkedAccounts.id,
      linkedAccountRevision: linkedAccounts.revision,
    })
    .from(linkedAccounts)
    .where(
      and(
        eq(linkedAccounts.workspaceId, workspaceId),
        eq(linkedAccounts.provider, "github"),
        eq(linkedAccounts.externalTenant, GITHUB_LINK_TENANT),
        eq(linkedAccounts.externalUserId, String(authorId)),
        eq(linkedAccounts.status, "active"),
      ),
    );
  if (link === undefined) return null;
  // As the turn it asks for would be judged: disabled, or kept from writing.
  const stands = await turnSubmitter(db, workspaceId, link.userId, null, {
    method: "github_link",
    linked_account_id: link.linkedAccountId,
    linked_account_revision: link.linkedAccountRevision,
  });
  return stands === null ? null : link;
}

export async function mayUseAgent(
  db: Database,
  {
    workspaceId,
    agentId,
    userId,
  }: { workspaceId: string; agentId: string; userId: string },
): Promise<boolean> {
  const stands = await turnSubmitter(db, workspaceId, userId, null, null);
  if (stands?.role == null) return false;
  if (!scopesForRole(stands.role).includes("sessions:write")) return false;
  const usage = await usageOf(db, {
    workspaceId,
    agentId,
    who: { userId, role: stands.role, keyAgentId: null },
    lock: false,
  });
  return usage.allowed;
}

/**
 * Who wrote the mention the session works for, and whether a merge or a close
 * may be done for it now. A merge is held to the branch it was asked for into,
 * and past an hour to what it was asked for on, whichever turn of it merges and
 * whenever that began.
 */
export async function mentionWriterOf(
  db: Database,
  {
    sessionId,
    mentionId,
    agentId,
  }: { sessionId: string; mentionId: string; agentId: string },
): Promise<NonNullable<GitHubSessionContext["mention"]> | null> {
  const [mention] = await db
    .select({
      workspaceId: githubMentions.workspaceId,
      authorId: githubMentions.authorId,
      late: sql<boolean>`${githubMentions.calledAt} <= now() - interval '1 hour'`,
      headSha: githubMentions.headSha,
      base: githubMentions.base,
      repositoryId: githubMentions.repositoryId,
      number: githubMentions.number,
    })
    .from(githubMentions)
    .where(eq(githubMentions.id, mentionId));
  if (mention === undefined) return null;
  const { workspaceId, authorId, repositoryId, number, headSha, base } =
    mention;
  const writer = await linkedWriterOf(db, workspaceId, authorId);
  return {
    authorId,
    permitted:
      writer !== null &&
      (await mayUseAgent(db, { workspaceId, agentId, userId: writer.userId })),
    into: base === null ? null : { repositoryId, number, base },
    ...(mention.late
      ? {
          late: {
            read: headSha === null ? null : { repositoryId, number, headSha },
            pushes: await pushesForMention(db, {
              sessionId,
              mentionId,
              repositoryId,
            }),
          },
        }
      : {}),
  };
}

/** A turn starts no later than this after GitHub said its writer may write. */
const SEEN_FOR = sql`interval '1 minute'`;

/** `auth`: the turn goes on for a comment on GitHub, as a person asked. */
const askedOnGitHub = (auth: unknown): string | null =>
  (auth as { unasked?: unknown } | null)?.unasked === true
    ? null
    : mentionIdOf(auth);

/**
 * Whether a turn in line is held until GitHub was asked whether the writer of
 * the comment it goes on for may write to the repository now: the pass over
 * the comments asks (`turnsDue`), and has it started or takes it out of line.
 */
export async function writerUnseen(
  tx: Database,
  requesterAuth: unknown,
): Promise<boolean> {
  const id = askedOnGitHub(requesterAuth);
  if (id === null) return false;
  const [seen] = await tx
    .select({ id: githubMentions.id })
    .from(githubMentions)
    .where(
      and(
        eq(githubMentions.id, id),
        sql`${githubMentions.writerSeenAt} > now() - ${SEEN_FOR}`,
      ),
    );
  return seen === undefined;
}

/**
 * Notes that the attempt is claimed for what a comment on GitHub asked: the
 * first turn of the session that is not over. Its worker leaves each call of
 * the built-in GitHub server to auto mode.
 */
export async function claimedForMention(
  tx: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
): Promise<boolean> {
  const [turn] = await tx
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
  const id = askedOnGitHub(turn?.auth);
  if (id === null) return false;
  const told = await tx
    .update(githubMentions)
    .set({ toldAttemptId: attemptId })
    .where(eq(githubMentions.id, id))
    .returning({ id: githubMentions.id });
  return told.length > 0;
}

/**
 * Whether the turn in line was asked for by a comment on GitHub, and the
 * attempt was claimed for none: the next claim is told.
 */
export async function mentionMissedBy(
  tx: Database,
  turn: { sessionId: string; requesterAuth: unknown },
  attemptId: string,
): Promise<boolean> {
  const id = askedOnGitHub(turn.requesterAuth);
  if (id === null) return false;
  const known = await tx
    .select({ toldAttemptId: githubMentions.toldAttemptId })
    .from(githubMentions)
    .where(
      or(
        eq(githubMentions.id, id),
        eq(githubMentions.sessionId, turn.sessionId),
      ),
    );
  return (
    known.length > 0 && known.every((one) => one.toldAttemptId !== attemptId)
  );
}
