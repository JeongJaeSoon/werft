import { GITHUB_LINK_TENANT, scopesForRole } from "@werft-ai/contracts";
import type { LinkedWriter } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import { turnSubmitter } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { githubMentions, linkedAccounts } from "../schema.ts";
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
): Promise<{ authorId: number; permitted: boolean } | null> {
  const [mention] = await db
    .select({
      workspaceId: githubMentions.workspaceId,
      authorId: githubMentions.authorId,
    })
    .from(githubMentions)
    .where(eq(githubMentions.id, mentionId));
  if (mention === undefined) return null;
  const { workspaceId, authorId } = mention;
  const writer = await linkedWriterOf(db, workspaceId, authorId);
  return {
    authorId,
    permitted:
      writer !== null &&
      (await mayUseAgent(db, { workspaceId, agentId, userId: writer.userId })),
  };
}
