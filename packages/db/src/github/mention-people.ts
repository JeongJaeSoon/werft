import { GITHUB_LINK_TENANT, scopesForRole } from "@werft-ai/contracts";
import type { GitHubSessionContext, LinkedWriter } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { turnSubmitter } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { githubMentions, linkedAccounts } from "../schema.ts";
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

/** Who wrote the mention, and whether a merge or a close may be done for it now. */
export async function mentionWriterOf(
  db: Database,
  mentionId: string,
  agentId: string,
): Promise<NonNullable<GitHubSessionContext["mention"]> | null> {
  const [mention] = await db
    .select({
      workspaceId: githubMentions.workspaceId,
      authorId: githubMentions.authorId,
      late: githubMentions.late,
      headSha: githubMentions.headSha,
      repositoryId: githubMentions.repositoryId,
      number: githubMentions.number,
    })
    .from(githubMentions)
    .where(eq(githubMentions.id, mentionId));
  if (mention === undefined) return null;
  const { workspaceId, authorId, repositoryId, number } = mention;
  const writer = await linkedWriterOf(db, workspaceId, authorId);
  return {
    authorId,
    permitted:
      writer !== null &&
      (await mayUseAgent(db, { workspaceId, agentId, userId: writer.userId })),
    ...(mention.late
      ? {
          late: {
            unchanged:
              mention.headSha === null ? null : { repositoryId, number },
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
