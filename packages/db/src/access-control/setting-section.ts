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
import { createPostgresOutputRetentionSetting } from "./output-retention.ts";
import { requestAuditOf } from "./request-audit.ts";
import {
  createPostgresAuditSlackTextSetting,
  createPostgresChannelReadingSetting,
  createPostgresNewAgentPackagesSetting,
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
    /** The values the file names among `ids`; null when it names none. */
    const named = <Id extends keyof StoredSettings & string>(...ids: Id[]) =>
      any(...ids)
        ? (Object.fromEntries(
            ids.flatMap((id) => (values.has(id) ? [[id, values.get(id)]] : [])),
          ) as Partial<Pick<StoredSettings, Id>>)
        : null;
    const receipts: string[] = [];
    const webSearch = named("web_search", "web_search_domains");
    if (webSearch) {
      const saved = await createPostgresWebSearchSetting(tx).setWebSearch({
        ...by,
        change: webSearch,
      });
      receipts.push(written(saved?.receiptId ?? null));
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
    const channelReading = named(
      "channel_history_days",
      "channel_history_posts",
      "channel_search",
    );
    if (channelReading) {
      const saved = await createPostgresChannelReadingSetting(
        tx,
      ).setChannelReading({ ...by, change: channelReading });
      receipts.push(written(saved?.receiptId ?? null));
    }
    const sharedChannels = named(
      "shared_channel_calls",
      "shared_channel_tools",
      "shared_channel_files",
    );
    if (sharedChannels) {
      const saved = await createPostgresSharedChannelsSetting(
        tx,
      ).setSharedChannels({ ...by, change: sharedChannels });
      receipts.push(written(saved?.receiptId ?? null));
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
    if (any("output_retention_days")) {
      receipts.push(
        written(
          await createPostgresOutputRetentionSetting(tx).setOutputRetentionDays(
            { ...by, days: after.output_retention_days },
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
