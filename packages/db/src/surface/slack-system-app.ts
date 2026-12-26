import { randomUUID } from "node:crypto";
import type {
  ReceiptOperation,
  SLACK_SYSTEM_NOTICE_STATUS_VALUES,
  SlackSystemApp,
} from "@werft-ai/contracts";
import {
  receiptActorOf,
  type SecretBox,
  SecretDecryptError,
  type SurfaceAppActor,
  type SurfaceSystemAppStore,
} from "@werft-ai/platform";
import { and, eq, lt, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { DB_NOW, DB_NOW_EPOCH_MS, parseDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  slackApps,
  slackInstallations,
  slackInstallStates,
  workspaces,
} from "../schema.ts";
import {
  deleteSecretInTx,
  readSecretInTx,
  secretTransaction,
  writeSecretInTx,
} from "../secrets/index.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  endLostInstall,
  memberNoticeRecipient,
  takeLastNotice,
} from "./member-notices.ts";
import { actorRefusal, secretSlot, slackAppSecretRef } from "./slack-apps.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "./slack-installations.ts";

type NoticeStatus = (typeof SLACK_SYSTEM_NOTICE_STATUS_VALUES)[number];

const NOT_INSTALLED = {
  state: "not_installed",
  install: null,
  recipients: null,
  last_notice: null,
  reaches_you: false,
} as const satisfies Omit<SlackSystemApp, "config_token">;

// A live install of the workspace's own app, joined to it: an app with no
// `connected_at` was never installed to send notices.
const liveInstall = and(
  eq(slackInstallations.appId, slackApps.appId),
  eq(slackInstallations.workspaceId, slackApps.workspaceId),
  eq(slackInstallations.status, "verified"),
  sql`${slackInstallations.connectedAt} IS NOT NULL`,
);
const systemApp = and(
  eq(slackApps.kind, "link"),
  eq(slackApps.state, "created"),
);

async function writeReceipt(
  tx: Database,
  operation: Extract<
    ReceiptOperation,
    "install_slack_system_app" | "disconnect_slack_system_app"
  >,
  workspaceId: string,
  actor: SurfaceAppActor,
  result: Record<string, unknown>,
): Promise<string> {
  const principal = actor?.principal ?? null;
  const id = randomUUID();
  await insertPrincipalReceipt(tx, principal, {
    id,
    ownerId: workspaceId,
    operation,
    targetRef: {
      resource: { kind: "workspace", id: workspaceId },
      workspace_id: workspaceId,
    },
    status: "succeeded",
    // Ids and scopes only: no token is ever in it.
    result,
    actor: principal && receiptActorOf(principal),
  });
  return id;
}

export function createPostgresSlackSystemAppStore(
  db: Database,
  box: SecretBox,
): SurfaceSystemAppStore {
  return {
    async describe(workspaceId, userId) {
      const [row] = rowsOf<{
        installation_id: string;
        status: string;
        team_id: string;
        // Drivers differ on raw timestamps, so they come as epoch seconds.
        connected_at: string;
        revoked_at: string | null;
        installed_by: string | null;
      }>(
        await db.execute(sql`
          SELECT i.id AS installation_id, i.status, i.team_id,
                 extract(epoch FROM i.connected_at)::text AS connected_at,
                 extract(epoch FROM i.revoked_at)::text AS revoked_at,
                 u.display_name AS installed_by
          FROM slack_apps a
          JOIN slack_installations i ON i.app_id = a.app_id
            AND i.workspace_id = a.workspace_id
          LEFT JOIN users u ON u.id = i.connected_by
          WHERE a.workspace_id = ${workspaceId}::uuid
            AND a.kind = 'link' AND a.state = 'created'
            AND a.bot_token_ref IS NOT NULL
            AND i.status <> 'pending' AND i.connected_at IS NOT NULL
          ORDER BY i.connected_at DESC
          LIMIT 1`),
      );
      // A disconnect drops the token; one Slack stopped taking is still there.
      if (row === undefined) return NOT_INSTALLED;
      const connected = row.status === "verified";
      const [last] = rowsOf<{ at: string; status: NoticeStatus }>(
        await db.execute(sql`
          SELECT extract(epoch FROM coalesce(n.settled_at, n.created_at))::text AS at,
                 CASE WHEN n.settled_at IS NULL THEN 'sending' ELSE n.status END AS status
          FROM slack_member_notices n
          WHERE n.workspace_id = ${workspaceId}::uuid AND n.status <> 'skipped'
          ORDER BY n.created_at DESC, n.id DESC
          LIMIT 1`),
      );
      const [reach] = connected
        ? rowsOf<{ active: number; reachable: number; you: boolean }>(
            await db.execute(sql`
              SELECT count(*)::int AS active,
                     count(linked_id)::int AS reachable,
                     coalesce(bool_or(id = ${userId}::uuid AND linked_id IS NOT NULL), false) AS you
              FROM (
                SELECT u.id, ${memberNoticeRecipient}
                FROM slack_installations i
                JOIN memberships mm ON mm.workspace_id = i.workspace_id
                JOIN users u ON u.id = mm.user_id
                WHERE i.id = ${row.installation_id}::uuid
              ) people
              WHERE member`),
          )
        : [];
      return {
        state: connected ? "connected" : "disconnected",
        install: {
          team_id: row.team_id,
          team_name: null,
          installed_at: isoOf(row.connected_at),
          installed_by: row.installed_by,
          disconnected_at:
            row.revoked_at === null ? null : isoOf(row.revoked_at),
        },
        recipients: reach
          ? { active: reach.active, reachable: reach.reachable }
          : null,
        last_notice: last ? { at: isoOf(last.at), status: last.status } : null,
        reaches_you: reach?.you ?? false,
      };
    },

    async installs(workspaceId) {
      const rows = await db
        .select({
          installationId: slackInstallations.id,
          workspaceId: slackApps.workspaceId,
          slackAppId: slackApps.id,
          teamId: slackInstallations.teamId,
          readAt: DB_NOW_EPOCH_MS,
        })
        .from(slackApps)
        .innerJoin(slackInstallations, liveInstall)
        .where(
          and(
            systemApp,
            workspaceId === undefined
              ? undefined
              : eq(slackApps.workspaceId, workspaceId),
          ),
        );
      return rows.map((row) => ({ ...row, readAt: parseDbNow(row.readAt) }));
    },

    async naming(workspaceId) {
      const [row] = await db
        .select({ name: workspaces.name, slug: workspaces.slug })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId));
      return row ?? null;
    },

    async issueState(stateHash, state, now) {
      await db
        .delete(slackInstallStates)
        .where(lt(slackInstallStates.expiresAt, now));
      await db.insert(slackInstallStates).values({ stateHash, ...state });
    },

    async consumeState(stateHash) {
      // One DELETE: of two requests with the same state, one gets the row.
      const [row] = await db
        .delete(slackInstallStates)
        .where(eq(slackInstallStates.stateHash, stateHash))
        .returning();
      if (!row || row.agentId !== null) return null;
      return {
        workspaceId: row.workspaceId,
        slackAppId: row.slackAppId,
        actorUserId: row.actorUserId,
        teamId: row.teamId,
        redirectUrl: row.redirectUrl,
        expiresAt: row.expiresAt,
      };
    },

    install(input) {
      const { workspaceId, actor } = input;
      return secretTransaction(db, box, async (tx, keys) => {
        const refused = await actorRefusal(tx, workspaceId, null, actor);
        if (refused) return { outcome: refused };
        const app = await lockedSystemApp(tx, workspaceId);
        if (!app?.appId || app.id !== input.slackAppId) {
          return { outcome: "not_created" as const };
        }
        const install = { appId: app.appId, teamId: input.teamId };
        const registered = await registerSlackInstallation(tx, {
          ...install,
          workspaceId,
        });
        if (registered.outcome === "workspace_conflict") {
          return { outcome: "workspace_conflict" as const };
        }
        const verified = await verifySlackInstallation(tx, {
          ...install,
          botUserId: input.botUserId,
        });
        if (verified.outcome !== "verified") {
          throw new Error(
            `Slack app ${app.id} was not installed: ${verified.outcome}`,
          );
        }
        await tx
          .update(slackInstallations)
          .set({ connectedBy: actor?.principal.actor?.userId ?? null })
          .where(eq(slackInstallations.id, verified.installation.id));
        await writeSecretInTx(
          tx,
          keys,
          secretSlot(app, "slack_bot_token"),
          input.botToken,
          null,
        );
        await tx
          .update(slackApps)
          .set({
            botTokenRef: slackAppSecretRef(app.id, "slack_bot_token"),
            botScopes: [...input.scopes],
            updatedAt: DB_NOW,
          })
          .where(eq(slackApps.id, app.id));
        return {
          outcome: "installed" as const,
          receiptId: await writeReceipt(
            tx,
            "install_slack_system_app",
            workspaceId,
            actor,
            {
              slack_app_id: app.id,
              app_id: app.appId,
              team_id: input.teamId,
              scopes: [...input.scopes],
            },
          ),
        };
      });
    },

    disconnect({ workspaceId, actor }) {
      return secretTransaction(db, box, async (tx, keys) => {
        const refused = await actorRefusal(tx, workspaceId, null, actor);
        if (refused) return { outcome: refused };
        const app = await lockedSystemApp(tx, workspaceId);
        if (!app?.appId || app.botTokenRef === null) {
          return { outcome: "not_created" as const };
        }
        const slot = secretSlot(app, "slack_bot_token");
        let botToken: string | null = null;
        try {
          botToken = await readSecretInTx(tx, keys, slot);
        } catch (error) {
          // Sealed under another key: dropped all the same.
          if (!(error instanceof SecretDecryptError)) throw error;
        }
        const receiptId = await writeReceipt(
          tx,
          "disconnect_slack_system_app",
          workspaceId,
          actor,
          { slack_app_id: app.id, app_id: app.appId },
        );
        const { notice: lastNotice } = await takeLastNotice(tx, {
          workspaceId,
          slackAppId: app.id,
          actorUserId: actor?.principal.actor?.userId ?? null,
          receiptId,
          canSend: botToken !== null,
        });
        await deleteSecretInTx(tx, slot);
        await tx
          .update(slackApps)
          .set({ botTokenRef: null, botScopes: null, updatedAt: DB_NOW })
          .where(eq(slackApps.id, app.id));
        // Nothing was ever read through this install, so nothing it brought
        // in waits to be deleted, as an agent's app leaves behind.
        await tx
          .update(slackInstallations)
          .set({
            status: "revoked",
            revokedAt: sql`coalesce(${slackInstallations.revokedAt}, ${DB_NOW})`,
          })
          .where(
            and(
              eq(slackInstallations.workspaceId, workspaceId),
              eq(slackInstallations.appId, app.appId),
            ),
          );
        return {
          outcome: "disconnected" as const,
          botToken,
          lastNotice,
          receiptId,
        };
      });
    },

    lost(install) {
      return db.transaction((tx) =>
        endLostInstall(tx, install.installationId, install.readAt),
      );
    },
  };
}

const isoOf = (epochSeconds: string) =>
  new Date(Number(epochSeconds) * 1000).toISOString();

async function lockedSystemApp(tx: Database, workspaceId: string) {
  if (!UUID.test(workspaceId)) return undefined;
  // NO KEY UPDATE: a notice being queued holds the app's key share.
  const [app] = await tx
    .select()
    .from(slackApps)
    .where(and(eq(slackApps.workspaceId, workspaceId), systemApp))
    .for("no key update");
  return app;
}
