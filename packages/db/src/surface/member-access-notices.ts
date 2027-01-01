import { randomUUID } from "node:crypto";
import {
  type MemberAccessNotice,
  type MemberNotice,
  noticeOf,
} from "@werft-ai/platform";
import { and, desc, eq, sql } from "drizzle-orm";
import type { HeldAs } from "../access-control/index.ts";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { slackMemberNotices, systemNotices } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { enqueueMemberNotice } from "./member-notices.ts";
import { byIdAlone } from "./notices-now.ts";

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
    await gather(
      tx,
      workspaceId,
      providerId,
      owners,
      notice.how === "disabled"
        ? {
            disabled: [name],
            disabled_ids: [userId],
            invites: notice.invites,
            agents: notice.agents,
            agent_ids: notice.agent_ids ?? [],
          }
        : notice.how === "blocked"
          ? {
              blocked: [name],
              blocked_ids: [userId],
              ...(notice.primary_owner && {
                blocked_primary_owner: name,
                blocked_primary_owner_id: userId,
              }),
            }
          : {},
    );
    return;
  }
  const sourceKey = `member_access:${randomUUID()}`;
  for (const owner of owners) {
    await enqueueMemberNotice(tx, {
      workspaceId,
      userId: owner.id,
      sourceKey,
      kind: "member_access_ended",
      facts: { ...notice, member_name: owner.member_name, member_id: userId },
    });
  }
}

type AccountNews = {
  workspaceId: string;
  providerId: string;
  account: string;
  userId: string;
};

/** Tells the owners of an account that could not be said to be a member's. */
export async function tellOwnersOfUnmatched(
  tx: Database,
  news: AccountNews,
  as: "unmatched" | "held_off",
): Promise<void> {
  const owners = await ownersBeside(tx, news.workspaceId, null);
  await gather(tx, news.workspaceId, news.providerId, owners, {
    [as]: [news.account],
    address_ids: { [news.account]: news.userId },
  });
}

/**
 * Tells the owners of an account that is not taken for the member's who has
 * the address; false when the workspace has none.
 */
export async function tellOwnersOfHeldAddress(
  tx: Database,
  { workspaceId, providerId, account, userId }: AccountNews,
  as: HeldAs | "primary_owner",
  stuck: boolean,
): Promise<boolean> {
  const owners = await ownersBeside(tx, workspaceId, null);
  await gather(tx, workspaceId, providerId, owners, {
    [as]: [account],
    stuck: stuck ? [account] : [],
    address_ids: { [account]: userId },
  });
  return owners.length > 0;
}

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

type News = Omit<Company, "provider_id" | "provider_name">;
const NO_NEWS: News = {
  disabled: [],
  blocked: [],
  unmatched: [],
  held: [],
  held_off: [],
  unlinked: [],
  unlinked_off: [],
  primary_owner: [],
  renamed: [],
  unnumbered: [],
  sign_in_changed: [],
  stuck: [],
  invites: 0,
  agents: [],
  disabled_ids: [],
  blocked_ids: [],
  agent_ids: [],
  address_ids: {},
};

/** Adds the news to what is still to be told of the provider, or starts it. */
async function gather(
  tx: Database,
  workspaceId: string,
  providerId: string,
  owners: { id: string }[],
  said: Partial<News>,
): Promise<void> {
  const news = { ...NO_NEWS, ...said };
  const provider_name = await providerName(tx, providerId);
  // Two accounts read at once would otherwise each start one.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`company_accounts:${providerId}`}))`,
  );
  const notice = {
    kind: "company_accounts_off",
    facts: { provider_id: providerId, provider_name, ...news },
  } as const;
  const key = `company_accounts:${providerId}:`;
  for (const { id: userId } of owners) {
    const [waiting] = await tx
      .select({
        id: slackMemberNotices.id,
        sourceKey: slackMemberNotices.sourceKey,
        facts: slackMemberNotices.facts,
      })
      .from(slackMemberNotices)
      .where(
        and(
          eq(slackMemberNotices.workspaceId, workspaceId),
          eq(slackMemberNotices.userId, userId),
          eq(slackMemberNotices.kind, notice.kind),
          eq(slackMemberNotices.status, "pending"),
          sql`${slackMemberNotices.facts} ->> 'provider_id' = ${providerId}`,
        ),
      )
      .for("update");
    // One nobody is sent in Slack gathers as long in the console's list.
    const [listed] = await tx
      .select({ id: systemNotices.id, facts: systemNotices.facts })
      .from(systemNotices)
      .where(
        and(
          eq(systemNotices.workspaceId, workspaceId),
          eq(systemNotices.userId, userId),
          eq(systemNotices.kind, notice.kind),
          waiting === undefined
            ? sql`starts_with(${systemNotices.sourceKey}, ${key})
                AND ${systemNotices.createdAt} > ${fromDbNow(-GATHERED_MS)}`
            : eq(systemNotices.sourceKey, waiting.sourceKey),
        ),
      )
      .orderBy(desc(systemNotices.createdAt))
      .limit(1);
    if (waiting === undefined && listed === undefined) {
      await enqueueMemberNotice(tx, {
        ...notice,
        workspaceId,
        userId,
        sourceKey: `${key}${randomUUID()}`,
        delayMs: GATHERED_MS,
      });
      continue;
    }
    if (listed !== undefined) {
      await tx
        .update(systemNotices)
        .set({
          facts: joined(listed.facts, byIdAlone(noticeOf(notice)).facts),
          readAt: null,
        })
        .where(eq(systemNotices.id, listed.id));
    }
    if (waiting !== undefined) {
      const facts = joined(numbered(waiting.facts as Company), notice.facts);
      await tx
        .update(slackMemberNotices)
        .set({ facts })
        .where(eq(slackMemberNotices.id, waiting.id));
    }
  }
}

/** One an earlier release began has names alone: the next ids keep their place. */
const numbered = (facts: Company): Company => ({
  ...facts,
  disabled_ids: facts.disabled_ids ?? facts.disabled.map(() => ""),
  blocked_ids: facts.blocked_ids ?? facts.blocked.map(() => ""),
  agent_ids: facts.agent_ids ?? facts.agents.map(() => ""),
  address_ids: facts.address_ids ?? {},
});

const isLookup = (one: unknown): one is object =>
  typeof one === "object" && one !== null && !Array.isArray(one);

/** Every list, lookup and count with the other's too; anything else as last told. */
function joined(
  told: Record<string, unknown>,
  more: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries({ ...told, ...more }).map(([key, last]) => {
      const [one, other] = [told[key], more[key]];
      if (Array.isArray(one) && Array.isArray(other)) {
        return [key, [...one, ...other]];
      }
      if (isLookup(one) && isLookup(other)) return [key, { ...one, ...other }];
      return typeof one === "number" && typeof other === "number"
        ? [key, one + other]
        : [key, last];
    }),
  );
}
