import { randomUUID } from "node:crypto";
import {
  type CredentialLifetimes,
  SIGN_IN_SETTINGS,
  storedWorkspaceSettingsSchema,
  WORKSPACE_SETTINGS,
} from "@werft-ai/contracts";
import { type SettingValueSection, settingsStale } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import { createPostgresAuditRetention } from "./authz-decisions.ts";
import { createPostgresLoginSettingsStore } from "./login-settings.ts";
import { requestAuditOf } from "./request-audit.ts";
import {
  createPostgresAuditSlackTextSetting,
  createPostgresChannelReadingSetting,
  createPostgresNewAgentPackagesSetting,
  createPostgresPersonalMcpReviewSetting,
  createPostgresPublicWebReadSetting,
  createPostgresSharedChannelsSetting,
  createPostgresWebFetchPreflightSetting,
  createPostgresWebSearchSetting,
} from "./workspace-settings.ts";

// This domain's settings as a settings file moves them, each written by the
// screen's own writer: its lock, its merge and its receipt.

async function storedSettings(tx: Database, workspaceId: string) {
  const [row] = await tx
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return (row?.settings ?? {}) as Record<string, unknown>;
}

type StoredSettings = ReturnType<typeof storedWorkspaceSettingsSchema.parse>;

const movable = (
  settings: Record<string, { id: string; move: { file: boolean } }>,
) => Object.values(settings).flatMap(({ id, move }) => (move.file ? [id] : []));

/** A null is a person or a right gone since the read. */
function written(receipt: string | null): string {
  if (receipt === null) throw settingsStale();
  return receipt;
}

/** The achievement judge is `sessions`' to write. */
const workspaceIds = movable(WORKSPACE_SETTINGS).filter(
  (id) => id !== WORKSPACE_SETTINGS.achievement_judge.id,
);

export const workspaceSettingsSection: SettingValueSection<Database> = {
  values: workspaceIds,
  async read(tx, workspaceId) {
    const stored = await storedSettings(tx, workspaceId);
    return new Map(
      Object.entries(stored).filter(([id]) => workspaceIds.includes(id)),
    );
  },
  async write(tx, { principal, workspaceId, userId }, values) {
    const by = { workspaceId, actorUserId: userId, principal };
    const after = {
      ...storedWorkspaceSettingsSchema.parse(
        await storedSettings(tx, workspaceId),
      ),
      ...Object.fromEntries(values),
    } as StoredSettings;
    const any = (...ids: (keyof StoredSettings & string)[]) =>
      ids.some((id) => values.has(id));
    const receipts: string[] = [];
    if (any("web_search", "web_search_domains")) {
      receipts.push(
        written(
          await createPostgresWebSearchSetting(tx).setWebSearch({
            ...by,
            enabled: after.web_search,
            domains: after.web_search_domains,
          }),
        ),
      );
    }
    if (any("public_web_read")) {
      receipts.push(
        written(
          await createPostgresPublicWebReadSetting(tx).setPublicWebRead({
            ...by,
            enabled: after.public_web_read,
          }),
        ),
      );
    }
    if (any("new_agent_packages")) {
      receipts.push(
        written(
          await createPostgresNewAgentPackagesSetting(tx).setNewAgentPackages({
            ...by,
            enabled: after.new_agent_packages,
          }),
        ),
      );
    }
    if (any("web_fetch_preflight")) {
      receipts.push(
        written(
          await createPostgresWebFetchPreflightSetting(tx).setWebFetchPreflight(
            { ...by, enabled: after.web_fetch_preflight },
          ),
        ),
      );
    }
    if (any("personal_mcp_review_all")) {
      receipts.push(
        written(
          await createPostgresPersonalMcpReviewSetting(tx).setReviewAll({
            ...by,
            enabled: after.personal_mcp_review_all,
          }),
        ),
      );
    }
    if (
      any("channel_history_days", "channel_history_posts", "channel_search")
    ) {
      receipts.push(
        written(
          await createPostgresChannelReadingSetting(tx).setChannelReading({
            ...by,
            setting: {
              channel_history_days: after.channel_history_days,
              channel_history_posts: after.channel_history_posts,
              channel_search: after.channel_search,
            },
          }),
        ),
      );
    }
    if (
      any(
        "shared_channel_calls",
        "shared_channel_tools",
        "shared_channel_files",
      )
    ) {
      receipts.push(
        written(
          await createPostgresSharedChannelsSetting(tx).setSharedChannels({
            ...by,
            setting: {
              shared_channel_calls: after.shared_channel_calls,
              shared_channel_tools: after.shared_channel_tools,
              shared_channel_files: after.shared_channel_files,
            },
          }),
        ),
      );
    }
    if (any("audit_retention_days")) {
      const receiptId = randomUUID();
      const saved = await createPostgresAuditRetention(
        tx,
      ).setAuditRetentionDays({
        workspaceId,
        adminUserId: userId,
        principal,
        days: after.audit_retention_days,
        receiptId,
      });
      receipts.push(written(saved ? receiptId : null));
    }
    if (any("audit_slack_text_hidden")) {
      receipts.push(
        written(
          await createPostgresAuditSlackTextSetting(tx).setAuditSlackTextHidden(
            { ...by, hidden: after.audit_slack_text_hidden },
          ),
        ),
      );
    }
    return receipts;
  },
};

export const credentialLifetimesSection: SettingValueSection<Database> = {
  values: movable(SIGN_IN_SETTINGS),
  read: async (tx) =>
    new Map(
      Object.entries(
        await createPostgresLoginSettingsStore(tx).readCredentialLifetimes(),
      ),
    ),
  async write(tx, actor, values) {
    const audit = requestAuditOf(actor);
    await createPostgresLoginSettingsStore(tx).setCredentialLifetimes({
      change: Object.fromEntries(values) as Partial<CredentialLifetimes>,
      audit,
    });
    return [audit.receiptId];
  },
};
