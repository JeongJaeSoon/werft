import type { WorkspaceRole } from "@werft-ai/contracts";
import type {
  AuditSlackTextSettingStore,
  PersonalMcpReviewSettingStore,
  PublicWebReadSettingStore,
  SlackGuestSetting,
  SlackGuestSettingStore,
  WebFetchPreflightSettingStore,
  WebSearchSettingStore,
} from "@werft-ai/platform";
import { MANAGEMENT_ROLES } from "@werft-ai/platform";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockActorAccount } from "./people-locks.ts";

// Holds the actor's membership under a share lock: the same lock offboarding
// takes, so a manager disabled mid-request cannot still write a setting.
export async function lockManager(
  tx: Database,
  workspaceId: string,
  actorUserId: string,
  roles: readonly WorkspaceRole[] = MANAGEMENT_ROLES["workspace.manage"] ?? [],
): Promise<boolean> {
  await lockActorAccount(tx, actorUserId);
  const manager = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, actorUserId),
        inArray(memberships.role, [...roles]),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    )
    .limit(1)
    .for("share", { of: memberships });
  return manager.length > 0;
}

export function createPostgresSlackGuestSetting(
  db: Database,
): SlackGuestSetting & SlackGuestSettingStore {
  return {
    // Anything but a stored `true` is the default: off.
    async enabled(workspaceId) {
      const [row] = await db
        .select({
          enabled: sql<boolean>`coalesce(${workspaces.settings} -> 'slack_guest_enabled' = 'true'::jsonb, false)`,
        })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      return row?.enabled === true;
    },

    async setSlackGuestEnabled({ workspaceId, actorUserId, enabled }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return false;
        const rows = await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{slack_guest_enabled}', to_jsonb(${enabled}::boolean))`,
          })
          .where(eq(workspaces.id, workspaceId))
          .returning({ id: workspaces.id });
        return rows.length > 0;
      });
    },
  };
}

export function createPostgresAuditSlackTextSetting(
  db: Database,
): AuditSlackTextSettingStore {
  return {
    async setAuditSlackTextHidden({
      workspaceId,
      actorUserId,
      principal,
      hidden,
    }) {
      return db.transaction(async (tx) => {
        const roles = MANAGEMENT_ROLES["audit_slack_text.manage"] ?? [];
        if (!(await lockManager(tx, workspaceId, actorUserId, roles))) {
          return null;
        }
        // The row lock a transfer of the primary owner waits for.
        const [before] = await tx
          .select({
            hidden: sql<boolean>`coalesce(${workspaces.settings} -> 'audit_slack_text_hidden' = 'true'::jsonb, false)`,
            primaryOwnerUserId: workspaces.primaryOwnerUserId,
          })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (before?.primaryOwnerUserId !== actorUserId) return null;
        await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{audit_slack_text_hidden}', to_jsonb(${hidden}::boolean))`,
          })
          .where(eq(workspaces.id, workspaceId));
        return writeSucceededReceipt(tx, principal, {
          operation: "set_audit_slack_text",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            audit_slack_text_hidden_before: before.hidden,
            audit_slack_text_hidden_after: hidden,
          },
        });
      });
    },
  };
}

export function createPostgresWebFetchPreflightSetting(
  db: Database,
): WebFetchPreflightSettingStore {
  return {
    async setWebFetchPreflight({
      workspaceId,
      actorUserId,
      principal,
      enabled,
    }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const rows = await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{web_fetch_preflight}', to_jsonb(${enabled}::boolean))`,
          })
          .where(eq(workspaces.id, workspaceId))
          .returning({ id: workspaces.id });
        if (rows.length === 0) return null;
        return writeSucceededReceipt(tx, principal, {
          operation: "set_web_fetch_preflight",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: { web_fetch_preflight: enabled },
        });
      });
    },
  };
}

export function createPostgresWebSearchSetting(
  db: Database,
): WebSearchSettingStore {
  return {
    async setWebSearch({
      workspaceId,
      actorUserId,
      principal,
      enabled,
      domains,
    }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const [before] = await tx
          .select({
            enabled: sql<boolean>`coalesce(${workspaces.settings} -> 'web_search' = 'true'::jsonb, false)`,
            domains: sql<unknown>`${workspaces.settings} -> 'web_search_domains'`,
          })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (before === undefined) return null;
        await tx
          .update(workspaces)
          .set({
            settings: sql`${workspaces.settings} || jsonb_build_object('web_search', ${enabled}::boolean, 'web_search_domains', ${JSON.stringify(domains)}::jsonb)`,
          })
          .where(eq(workspaces.id, workspaceId));
        return writeSucceededReceipt(tx, principal, {
          operation: "set_web_search",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            web_search_before: before.enabled,
            web_search_after: enabled,
            web_search_domains_before: before.domains ?? null,
            web_search_domains_after: domains,
          },
        });
      });
    },
  };
}

export function createPostgresPublicWebReadSetting(
  db: Database,
): PublicWebReadSettingStore {
  return {
    async setPublicWebRead({ workspaceId, actorUserId, principal, enabled }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const [before] = await tx
          .select({
            enabled: sql<boolean>`coalesce(${workspaces.settings} -> 'public_web_read' = 'true'::jsonb, false)`,
          })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (before === undefined) return null;
        await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{public_web_read}', to_jsonb(${enabled}::boolean))`,
          })
          .where(eq(workspaces.id, workspaceId));
        return writeSucceededReceipt(tx, principal, {
          operation: "set_public_web_read",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            public_web_read_before: before.enabled,
            public_web_read_after: enabled,
          },
        });
      });
    },
  };
}

export function createPostgresPersonalMcpReviewSetting(
  db: Database,
): PersonalMcpReviewSettingStore {
  return {
    async reviewAll(workspaceId) {
      const [row] = await db
        .select({
          on: sql<boolean>`coalesce(${workspaces.settings} -> 'personal_mcp_review_all' = 'true'::jsonb, false)`,
        })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      return row?.on === true;
    },

    async setReviewAll({ workspaceId, actorUserId, principal, enabled }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const rows = await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{personal_mcp_review_all}', to_jsonb(${enabled}::boolean))`,
          })
          .where(eq(workspaces.id, workspaceId))
          .returning({ id: workspaces.id });
        if (rows.length === 0) return null;
        return writeSucceededReceipt(tx, principal, {
          operation: "set_personal_mcp_review_all",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: { personal_mcp_review_all: enabled },
        });
      });
    },
  };
}
