import { storedWorkspaceSettingsSchema } from "@werft-ai/contracts";
import type {
  AuditChatTextSettingStore,
  ChannelReadingSettingStore,
  GitHubSetupSkipSettingStore,
  NewAgentPackagesSettingStore,
  PersonalMcpReviewSettingStore,
  PublicWebReadSettingStore,
  RenameWorkspaceResult,
  RoleAction,
  SharedChannelsSettingStore,
  SlackGuestSetting,
  SlackGuestSettingStore,
  WebFetchPreflightSettingStore,
  WebSearchSettingStore,
  WorkspaceNameStore,
} from "@werft-ai/platform";
import { guestUse, PRIMARY_OWNER_ACTIONS, roleHolds } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockedRole, lockPrimaryOwner } from "./people-locks.ts";
import { notifyPermissionChange } from "./permission-store.ts";

// Holds the actor's membership under a share lock: the same lock offboarding
// takes, so a manager disabled mid-request cannot still write a setting.
export async function lockManager(
  tx: Database,
  workspaceId: string,
  actorUserId: string,
  action: RoleAction = "workspace.manage",
): Promise<boolean> {
  const role = await lockedRole(tx, workspaceId, actorUserId);
  const primaryOwner =
    PRIMARY_OWNER_ACTIONS.has(action) &&
    (await lockPrimaryOwner(tx, workspaceId, actorUserId));
  return roleHolds(role, action, primaryOwner);
}

// The row lock rechecks the condition after a concurrent save, so the
// connection a person picked while this waited is never overwritten.
export async function setJudgeIfUnset(
  tx: Database,
  workspaceId: string,
  connectionId: string,
) {
  const result = await tx.execute(sql`
    UPDATE workspaces
       SET settings = jsonb_set(settings, '{achievement_judge}',
             coalesce(nullif(settings -> 'achievement_judge', 'null'::jsonb), '{}'::jsonb)
               || jsonb_build_object('connection_id', ${connectionId}::text))
     WHERE id = ${workspaceId}
       AND settings -> 'achievement_judge' ->> 'connection_id' IS NULL
    RETURNING settings -> 'achievement_judge' AS judge`);
  return rowsOf<{ judge: unknown }>(result)[0];
}

/** Whether the guest setting of `w`, an alias of workspaces, was ever written. */
export const guestsWereOn = sql`w.settings ? 'slack_guest_enabled'`;

export function createPostgresSlackGuestSetting(
  db: Database,
): SlackGuestSetting & SlackGuestSettingStore {
  return {
    // Anything but a stored `true` is the default: off.
    async enabled(workspaceId) {
      if (!guestUse.open) return false;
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
            settings: sql`jsonb_set(${workspaces.settings}, '{slack_guest_enabled}', to_jsonb(${enabled}::boolean), ${enabled}::boolean)`,
          })
          .where(eq(workspaces.id, workspaceId))
          .returning({ id: workspaces.id });
        if (rows.length > 0) await notifyPermissionChange(tx, workspaceId);
        return rows.length > 0;
      });
    },
  };
}

export function createPostgresAuditSlackTextSetting(
  db: Database,
): AuditChatTextSettingStore {
  return {
    async setAuditSlackTextHidden({
      workspaceId,
      actorUserId,
      principal,
      hidden,
    }) {
      return db.transaction(async (tx) => {
        const role = await lockedRole(tx, workspaceId, actorUserId);
        // Not lockManager: its share lock on this row, raised to an update
        // lock below, would deadlock two saves. A transfer waits on this one.
        const [before] = await tx
          .select({
            hidden: sql<boolean>`coalesce(${workspaces.settings} -> 'audit_slack_text_hidden' = 'true'::jsonb, false)`,
            primaryOwnerUserId: workspaces.primaryOwnerUserId,
          })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        const primary = before?.primaryOwnerUserId === actorUserId;
        if (!before || !roleHolds(role, "audit_slack_text.manage", primary)) {
          return null;
        }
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

export function createPostgresNewAgentPackagesSetting(
  db: Database,
): NewAgentPackagesSettingStore {
  return {
    async setNewAgentPackages({
      workspaceId,
      actorUserId,
      principal,
      enabled,
    }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const [before] = await tx
          .select({ enabled: newAgentPackages })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (before === undefined) return null;
        await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{new_agent_packages}', to_jsonb(${enabled}::boolean))`,
          })
          .where(eq(workspaces.id, workspaceId));
        return writeSucceededReceipt(tx, principal, {
          operation: "set_new_agent_packages",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            new_agent_packages_before: before.enabled,
            new_agent_packages_after: enabled,
          },
        });
      });
    },
  };
}

export function createPostgresGitHubSetupSkipSetting(
  db: Database,
): GitHubSetupSkipSettingStore {
  return {
    async setGitHubSetupSkipped({
      workspaceId,
      actorUserId,
      principal,
      skipped,
    }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const [before] = await tx
          .select({
            skipped: sql<boolean>`coalesce(${workspaces.settings} -> 'github_setup_skipped' = 'true'::jsonb, false)`,
          })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (before === undefined) return null;
        await tx
          .update(workspaces)
          .set({
            settings: sql`jsonb_set(${workspaces.settings}, '{github_setup_skipped}', to_jsonb(${skipped}::boolean))`,
          })
          .where(eq(workspaces.id, workspaceId));
        return writeSucceededReceipt(tx, principal, {
          operation: "set_github_setup_skipped",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            github_setup_skipped_before: before.skipped,
            github_setup_skipped_after: skipped,
          },
        });
      });
    },
  };
}

/** The setting as a column of `workspaces`; a workspace without it is off. */
export const newAgentPackages = sql<boolean>`coalesce(${workspaces.settings} -> 'new_agent_packages' = 'true'::jsonb, false)`;

export function createPostgresWorkspaceNameStore(
  db: Database,
): WorkspaceNameStore {
  return {
    async rename({ workspaceId, actorUserId, principal, name, expectedName }) {
      return db.transaction(async (tx): Promise<RenameWorkspaceResult> => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) {
          return { outcome: "not_found" };
        }
        const [before] = await tx
          .select({ name: workspaces.name })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (before === undefined) return { outcome: "not_found" };
        if (before.name !== expectedName) return { outcome: "stale" };
        if (before.name === name) {
          return { outcome: "renamed", receiptId: null };
        }
        await tx
          .update(workspaces)
          .set({ name })
          .where(eq(workspaces.id, workspaceId));
        const receiptId = await writeSucceededReceipt(tx, principal, {
          operation: "rename_workspace",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: { name_before: before.name, name_after: name },
        });
        return { outcome: "renamed", receiptId };
      });
    },
  };
}

export function createPostgresChannelReadingSetting(
  db: Database,
): ChannelReadingSettingStore {
  return {
    async setChannelReading({ workspaceId, actorUserId, principal, setting }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const [row] = await tx
          .select({ settings: workspaces.settings })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (row === undefined) return null;
        const before = storedWorkspaceSettingsSchema.parse(row.settings);
        await tx
          .update(workspaces)
          .set({
            settings: sql`${workspaces.settings} || ${JSON.stringify(setting)}::jsonb`,
          })
          .where(eq(workspaces.id, workspaceId));
        return writeSucceededReceipt(tx, principal, {
          operation: "set_channel_reading",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            channel_history_days_before: before.channel_history_days,
            channel_history_days_after: setting.channel_history_days,
            channel_history_posts_before: before.channel_history_posts,
            channel_history_posts_after: setting.channel_history_posts,
            channel_search_before: before.channel_search,
            channel_search_after: setting.channel_search,
          },
        });
      });
    },
  };
}

export function createPostgresSharedChannelsSetting(
  db: Database,
): SharedChannelsSettingStore {
  return {
    async setSharedChannels({ workspaceId, actorUserId, principal, setting }) {
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, workspaceId, actorUserId))) return null;
        const [row] = await tx
          .select({ settings: workspaces.settings })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (row === undefined) return null;
        const before = storedWorkspaceSettingsSchema.parse(row.settings);
        await tx
          .update(workspaces)
          .set({
            settings: sql`${workspaces.settings} || ${JSON.stringify(setting)}::jsonb`,
          })
          .where(eq(workspaces.id, workspaceId));
        return writeSucceededReceipt(tx, principal, {
          operation: "set_shared_channels",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            shared_channel_calls_before: before.shared_channel_calls,
            shared_channel_calls_after: setting.shared_channel_calls,
            shared_channel_tools_before: before.shared_channel_tools,
            shared_channel_tools_after: setting.shared_channel_tools,
            shared_channel_files_before: before.shared_channel_files,
            shared_channel_files_after: setting.shared_channel_files,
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
