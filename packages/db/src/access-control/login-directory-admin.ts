import type {
  LoginDirectoryAdminStore,
  LoginDirectoryRecord,
  LoginProviderAudit,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginDirectories,
  loginDirectoryPeople,
  loginProviders,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { leaveCompany, membersToEnd, unreadNews } from "./directory-news.ts";
import {
  lockedProvider,
  type ProviderSecrets,
  unfollow,
} from "./login-providers.ts";
import { writeUserWorkspaceReceipt } from "./login-settings.ts";
import { holdPrimaryOwner } from "./people-locks.ts";
import { toConnectOnceDeleted } from "./sign-in-ways.ts";

async function recordOf(
  db: Database,
  row: typeof loginDirectories.$inferSelect,
): Promise<LoginDirectoryRecord> {
  return {
    kind: row.kind,
    connectedAt: row.connectedAt,
    accountEmail: row.accountEmail,
    heardAt: row.heardAt,
    broken:
      row.brokenAt === null || row.brokenReason === null
        ? null
        : { since: row.brokenAt, reason: row.brokenReason },
    toConfirm:
      row.actsSince === null ? await membersToEnd(db, row.providerId) : null,
  };
}

/** The provider, held on, for its primary owner's change. */
async function providerToFollow(
  tx: Database,
  providerId: string,
  audit: LoginProviderAudit,
) {
  await holdPrimaryOwner(tx, audit);
  const provider = await lockedProvider(tx, providerId);
  if (provider === null) return { outcome: "not_found" } as const;
  return provider.enabled ? provider : ({ outcome: "provider_off" } as const);
}

export function createPostgresLoginDirectoryAdminStore(
  db: Database,
  secrets: ProviderSecrets,
): LoginDirectoryAdminStore {
  return {
    async find(providerId) {
      const [row] = await db
        .select({
          provider: {
            id: loginProviders.id,
            issuer: loginProviders.issuer,
            enabled: loginProviders.enabled,
          },
          directory: loginDirectories,
        })
        .from(loginProviders)
        .leftJoin(
          loginDirectories,
          eq(loginDirectories.providerId, loginProviders.id),
        )
        .where(
          and(eq(loginProviders.id, providerId), notDeleted(loginProviders)),
        );
      if (!row) return null;
      return {
        provider: row.provider,
        directory: row.directory && (await recordOf(db, row.directory)),
      };
    },

    toConnectOnceDeleted: (providerId) => toConnectOnceDeleted(db, providerId),

    setScimToken: ({ providerId, tokenHash, audit }) =>
      db.transaction(async (tx) => {
        const provider = await providerToFollow(tx, providerId, audit);
        if ("outcome" in provider) return provider;
        await tx
          .insert(loginDirectories)
          .values({
            providerId,
            kind: "scim",
            actsSince: DB_NOW,
            connectedBy: audit.userId,
            connectedAt: DB_NOW,
            tokenHash: Buffer.from(tokenHash),
          })
          .onConflictDoUpdate({
            target: loginDirectories.providerId,
            set: { tokenHash: Buffer.from(tokenHash) },
          });
        await writeUserWorkspaceReceipt(tx, audit, "connect_login_directory", {
          provider_id: providerId,
          kind: "scim",
        });
        return { outcome: "stored" };
      }),

    connectGoogle: ({ accountEmail, companyId, ...input }) =>
      secrets.storingRefreshToken(input, async (tx, store) => {
        const { providerId, audit } = input;
        const provider = await providerToFollow(tx, providerId, audit);
        if ("outcome" in provider) return provider;
        await store();
        const connected = {
          connectedBy: audit.userId,
          connectedAt: DB_NOW,
          accountEmail,
          companyId,
          nextCheckAt: DB_NOW,
          brokenAt: null,
          brokenReason: null,
        };
        const [before] = await tx
          .select({ companyId: loginDirectories.companyId })
          .from(loginDirectories)
          .where(eq(loginDirectories.providerId, providerId));
        // Another company's list is a first one: its owner agrees to it anew.
        const anew = before !== undefined && before.companyId !== companyId;
        // Accounts outlast how it was followed.
        const others = await tx.$count(
          loginDirectoryPeople,
          and(
            eq(loginDirectoryPeople.providerId, providerId),
            isNull(loginDirectoryPeople.deletedAt),
            sql`${loginDirectoryPeople.companyId} IS DISTINCT FROM ${companyId}`,
          ),
        );
        const left =
          anew || others > 0 ? await leaveCompany(tx, providerId) : 0;
        await tx
          .insert(loginDirectories)
          .values({ providerId, kind: "google", ...connected })
          .onConflictDoUpdate({
            target: loginDirectories.providerId,
            set: anew ? { ...connected, actsSince: null } : connected,
          });
        await writeUserWorkspaceReceipt(tx, audit, "connect_login_directory", {
          provider_id: providerId,
          kind: "google",
          account_email: accountEmail,
          ...(left > 0 && { members_unlinked: left }),
        });
        return { outcome: "stored" };
      }),

    confirm: ({ providerId, userIds, audit }) =>
      db.transaction(async (tx) => {
        const provider = await providerToFollow(tx, providerId, audit);
        if ("outcome" in provider) return provider;
        const [directory] = await tx
          .select()
          .from(loginDirectories)
          .where(eq(loginDirectories.providerId, providerId))
          .for("update");
        if (!directory) return { outcome: "not_found" };
        // Another tab agreed already.
        if (directory.actsSince !== null) return { outcome: "confirmed" };
        const ends = await membersToEnd(tx, providerId);
        if (
          directory.heardAt === null ||
          (await unreadNews(tx, providerId)) > 0 ||
          ends.some(({ userId }) => !userIds.includes(userId))
        ) {
          return { outcome: "changed" };
        }
        await tx
          .update(loginDirectories)
          .set({ actsSince: DB_NOW })
          .where(eq(loginDirectories.providerId, providerId));
        await writeUserWorkspaceReceipt(tx, audit, "confirm_login_directory", {
          provider_id: providerId,
          user_ids: ends.map(({ userId }) => userId),
        });
        return { outcome: "confirmed" };
      }),

    disconnect: ({ providerId, audit }) =>
      db.transaction(async (tx) => {
        await holdPrimaryOwner(tx, audit);
        if (
          (await lockedProvider(tx, providerId)) === null ||
          !(await unfollow(tx, providerId))
        ) {
          return { outcome: "not_found" };
        }
        await writeUserWorkspaceReceipt(
          tx,
          audit,
          "disconnect_login_directory",
          { provider_id: providerId },
        );
        return { outcome: "disconnected" };
      }),
  };
}
