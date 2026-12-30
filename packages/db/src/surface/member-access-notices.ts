import { randomUUID } from "node:crypto";
import type { MemberAccessNotice, MemberNotice } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackMemberNotices } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { enqueueMemberNotice } from "./member-notices.ts";

type Company = Extract<MemberNotice, { kind: "company_accounts_off" }>["facts"];

/** How long news of a provider's accounts waits for more of it, to be told as one. */
const GATHERED_MS = 2 * 60_000;

/** The owners who can sign in, `userId` left out, with that person's name. */
async function ownersBeside(
  tx: Database,
  workspaceId: string,
  userId: string | null,
) {
  return rowsOf<{ id: string; member_name: string }>(
    await tx.execute(sql`
      SELECT m.user_id::text AS id,
        (SELECT p.display_name FROM users p WHERE p.id = ${userId}::uuid) AS member_name
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${workspaceId}::uuid AND m.role = 'owner'
        AND m.user_id IS DISTINCT FROM ${userId}::uuid AND m.blocked_at IS NULL
        AND m.disabled_at IS NULL AND u.disabled_at IS NULL
      ORDER BY m.user_id`),
  );
}

async function providerName(tx: Database, providerId: string): Promise<string> {
  const [provider] = rowsOf<{ name: string }>(
    await tx.execute(sql`
      SELECT display_name AS name FROM login_providers
      WHERE id = ${providerId}::uuid`),
  );
  return provider?.name ?? "";
}

/**
 * Tells the workspace's other owners what Slack, or the provider named, did to
 * a member's access.
 */
export async function tellOwnersOfAccess(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  notice: MemberAccessNotice,
  providerId: string | null,
): Promise<void> {
  const owners = await ownersBeside(tx, workspaceId, userId);
  if (providerId !== null) {
    const name = owners[0]?.member_name ?? "";
    return gather(tx, workspaceId, providerId, owners, {
      disabled: notice.how === "disabled" ? [name] : [],
      blocked: notice.how === "blocked" ? [name] : [],
      unmatched: [],
      invites: notice.how === "disabled" ? notice.invites : 0,
      agents: notice.how === "disabled" ? notice.agents : [],
    });
  }
  const sourceKey = `member_access:${randomUUID()}`;
  for (const owner of owners) {
    await enqueueMemberNotice(tx, {
      workspaceId,
      userId: owner.id,
      sourceKey,
      kind: "member_access_ended",
      facts: { ...notice, member_name: owner.member_name },
    });
  }
}

/** Tells the owners of an account that is off and may be more than one member's. */
export const tellOwnersOfUnmatched = async (
  tx: Database,
  news: { workspaceId: string; providerId: string; account: string },
): Promise<void> =>
  gather(
    tx,
    news.workspaceId,
    news.providerId,
    await ownersBeside(tx, news.workspaceId, null),
    {
      disabled: [],
      blocked: [],
      unmatched: [news.account],
      invites: 0,
      agents: [],
    },
  );

/** Tells the owners a provider's accounts have not been read since `since`. */
export async function tellOwnersOfBreak(
  tx: Database,
  broken: { workspaceId: string; providerId: string; since: Date },
): Promise<void> {
  const { workspaceId, providerId } = broken;
  const sourceKey = `company_accounts_unread:${randomUUID()}`;
  const provider_name = await providerName(tx, providerId);
  for (const owner of await ownersBeside(tx, workspaceId, null)) {
    await enqueueMemberNotice(tx, {
      workspaceId,
      userId: owner.id,
      sourceKey,
      kind: "company_accounts_unread",
      facts: {
        provider_id: providerId,
        provider_name,
        since: broken.since.toISOString(),
      },
    });
  }
}

/** Adds the news to what is still to be told of the provider, or starts it. */
async function gather(
  tx: Database,
  workspaceId: string,
  providerId: string,
  owners: { id: string }[],
  news: Omit<Company, "provider_id" | "provider_name">,
): Promise<void> {
  const provider_name = await providerName(tx, providerId);
  // Two accounts read at once would otherwise each start one.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`company_accounts:${providerId}`}))`,
  );
  for (const owner of owners) {
    const [waiting] = await tx
      .select({ id: slackMemberNotices.id, facts: slackMemberNotices.facts })
      .from(slackMemberNotices)
      .where(
        and(
          eq(slackMemberNotices.workspaceId, workspaceId),
          eq(slackMemberNotices.userId, owner.id),
          eq(slackMemberNotices.kind, "company_accounts_off"),
          eq(slackMemberNotices.status, "pending"),
          sql`${slackMemberNotices.facts} ->> 'provider_id' = ${providerId}`,
        ),
      )
      .for("update");
    if (waiting === undefined) {
      await enqueueMemberNotice(tx, {
        workspaceId,
        userId: owner.id,
        sourceKey: `company_accounts:${randomUUID()}`,
        kind: "company_accounts_off",
        facts: { provider_id: providerId, provider_name, ...news },
        delayMs: GATHERED_MS,
      });
      continue;
    }
    const told = waiting.facts as Company;
    await tx
      .update(slackMemberNotices)
      .set({
        facts: {
          ...told,
          disabled: [...told.disabled, ...news.disabled],
          blocked: [...told.blocked, ...news.blocked],
          unmatched: [...told.unmatched, ...news.unmatched],
          agents: [...told.agents, ...news.agents],
          invites: told.invites + news.invites,
        } satisfies Company,
      })
      .where(eq(slackMemberNotices.id, waiting.id));
  }
}
