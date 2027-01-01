import { randomUUID } from "node:crypto";
import {
  type BudgetTimeZoneChange,
  INSTALLATION_CONFIG,
  parseRequestId,
  type SessionArchiving,
} from "@werft-ai/contracts";
import {
  addedRedirectHostOverlaps,
  installationConfigActions,
  requireSeen,
  type Seen,
  SessionServiceError,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { lockManager } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import {
  BUDGET_TIME_ZONE_KEY,
  databaseKnowsTimeZone,
  pendingBudgetTimeZoneChange,
  recordBudgetTimeZoneChangeIn,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";
import {
  allowedEgressAddresses,
  PACKAGES_REDIRECT_HOSTS_KEY,
} from "./egress-destinations.ts";
import { lockInstallationConfig } from "./installation-config-lock.ts";
import { secretOwnerWorkspace } from "./installation-settings.ts";
import {
  insertReceipt,
  requestReceipt,
  systemReceipt,
} from "./receipt-writes.ts";
import {
  dropOldSessionArchiving,
  readSavedConfig,
  SESSION_ARCHIVING_KEY,
} from "./retired-config.ts";

/** The owner saving the settings, and the receipt it leaves. */
export type InstallationConfigAudit = {
  userId: string;
  workspaceId: string;
  receiptId: string;
  requestId: string;
};

/**
 * Saved installation settings by key. Values are what the caller checked
 * against the key's rule; a key with no row has none saved.
 */
export interface InstallationConfigStore {
  readAll(): Promise<Record<string, unknown>>;
  /**
   * One transaction for every key. The receipt names only the keys whose
   * value changed, with what each replaced. Package download hosts that
   * would newly overlap an allowed address refuse the whole save: nothing
   * is written, and those entries are answered.
   */
  setValues(input: {
    values: Record<string, unknown>;
    audit: InstallationConfigAudit;
    /**
     * What `values` replaces, as its sender read it, of the keys that hold
     * several values: a change of another is refused (`requireSeen`). Left
     * out, nothing is compared.
     */
    seen?: {
      packages_redirect_hosts: Seen<string[]>;
      session_archiving: Seen<SessionArchiving>;
    };
  }): Promise<{
    changed: boolean;
    redirectOverlaps?: string[];
    /** The budget time zone the database cannot cut months in. */
    unknownTimeZone?: string;
  }>;
  /** The saved budget time zone while it waits for its 1st; else null. */
  budgetTimeZoneChange(): Promise<BudgetTimeZoneChange | null>;
  /**
   * Every workspace's allowed addresses, the whole workspace's and each
   * agent's, once each: what the package download hosts are held apart from.
   */
  allowedAddresses(): Promise<{ host: string; port: number }[]>;
  /**
   * Keeps the value only while the key has no row; true when it did. Its
   * receipt has no actor: nobody in the console made the change.
   */
  importValue(key: string, value: unknown): Promise<boolean>;
}

const OPERATION = "update_installation_config";

/**
 * Takes a scheduled job's turn at `moment` (epoch ms) in a row of its own,
 * which is no setting. True for the one caller of all replicas that moves the
 * row forward to it, and only `apartMs` or more past the turn taken before.
 */
export async function claimScheduledMoment(
  db: Database,
  key: string,
  moment: number,
  apartMs: number,
): Promise<boolean> {
  const taken = await db
    .insert(installationConfig)
    .values({ key, value: moment })
    .onConflictDoUpdate({
      target: installationConfig.key,
      set: { value: moment, updatedAt: DB_NOW },
      setWhere: sql`(${installationConfig.value})::bigint <= ${moment - apartMs}`,
    })
    .returning({ key: installationConfig.key });
  return taken.length > 0;
}

export function createPostgresInstallationConfigStore(
  db: Database,
): InstallationConfigStore {
  return {
    readAll: () => readSavedConfig(db),

    allowedAddresses: () => allowedEgressAddresses(db),

    budgetTimeZoneChange: () => pendingBudgetTimeZoneChange(db),

    setValues({ values, audit, seen }) {
      const keys = Object.keys(values).sort();
      if (keys.length === 0) return Promise.resolve({ changed: false });
      return db.transaction(async (tx) => {
        // Saves queue here, so each receipt names the values it replaced;
        // an absent row has nothing to lock.
        await lockInstallationConfig(tx);
        for (const action of installationConfigActions(keys)) {
          if (
            !(await lockManager(tx, audit.workspaceId, audit.userId, action))
          ) {
            throw new SessionServiceError(
              "FORBIDDEN",
              "This person cannot change installation settings",
            );
          }
        }
        const stored = new Map(Object.entries(await readSavedConfig(tx)));
        if (seen && keys.includes(SESSION_ARCHIVING_KEY)) {
          const { schema, default: unsaved } =
            INSTALLATION_CONFIG.session_archiving;
          // What the console shows where nothing usable is saved.
          const shown = schema.safeParse(stored.get(SESSION_ARCHIVING_KEY));
          requireSeen(
            shown.data ?? unsaved,
            values[SESSION_ARCHIVING_KEY] as SessionArchiving,
            seen.session_archiving,
          );
        }
        // Read under the lock a destination add takes too, so the allowed
        // addresses cannot change between this check and the write.
        if (keys.includes(PACKAGES_REDIRECT_HOSTS_KEY)) {
          const row = stored.get(PACKAGES_REDIRECT_HOSTS_KEY);
          const before = Array.isArray(row) ? (row as string[]) : [];
          const after = values[PACKAGES_REDIRECT_HOSTS_KEY] as string[];
          if (seen) requireSeen(before, after, seen.packages_redirect_hosts);
          const redirectOverlaps = addedRedirectHostOverlaps(
            before,
            after,
            await allowedEgressAddresses(tx),
          );
          if (redirectOverlaps.length > 0) {
            return { changed: false, redirectOverlaps };
          }
        }
        const changedKeys = keys.filter(
          (key) =>
            !stored.has(key) ||
            JSON.stringify(stored.get(key)) !== JSON.stringify(values[key]),
        );
        if (changedKeys.length === 0) return { changed: false };
        if (changedKeys.includes(BUDGET_TIME_ZONE_KEY)) {
          const zone = values[BUDGET_TIME_ZONE_KEY] as string;
          // The runtime's list may name a zone this server's tzdata lacks:
          // saved, every reserve would fail to cut its month.
          if (!(await databaseKnowsTimeZone(tx, zone))) {
            return { changed: false, unknownTimeZone: zone };
          }
          // Read before the zone is written: the month under way keeps the
          // zone in force now, and the saved one cuts from its next 1st.
          await recordBudgetTimeZoneChangeIn(tx);
        }
        if (changedKeys.includes(SESSION_ARCHIVING_KEY))
          await dropOldSessionArchiving(tx);
        for (const key of changedKeys) {
          await tx
            .insert(installationConfig)
            .values({ key, value: values[key], updatedAt: DB_NOW })
            .onConflictDoUpdate({
              target: installationConfig.key,
              set: { value: values[key], updatedAt: DB_NOW },
            });
        }
        await insertReceipt(
          tx,
          requestReceipt({
            id: audit.receiptId,
            ownerId: audit.workspaceId,
            requestId: parseRequestId(audit.requestId),
            operation: OPERATION,
            targetRef: {
              resource: { kind: "workspace", id: audit.workspaceId },
              workspace_id: audit.workspaceId,
            },
            status: "succeeded",
            result: {
              values: Object.fromEntries(
                changedKeys.map((k) => [k, values[k]]),
              ),
              previous: Object.fromEntries(
                changedKeys.map((k) => [k, stored.get(k) ?? null]),
              ),
            },
            actor: {
              principal: { kind: "user", id: audit.userId },
              actor_user_id: audit.userId,
              agent_id: null,
            },
          }),
        );
        return { changed: true };
      });
    },

    importValue(key, value) {
      return db.transaction(async (tx) => {
        // Queued with saves, so a save never records `previous` as nothing
        // while this insert lands under it.
        await lockInstallationConfig(tx);
        // Every reading process tries at start; only the first insert lands.
        const inserted = await tx
          .insert(installationConfig)
          .values({ key, value })
          .onConflictDoNothing()
          .returning({ key: installationConfig.key });
        if (inserted.length === 0) return false;
        // Before the first workspace there is nothing to keep a receipt under.
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId !== null) {
          await insertReceipt(
            tx,
            systemReceipt({
              id: randomUUID(),
              ownerId: workspaceId,
              requestId: null,
              operation: OPERATION,
              targetRef: {
                resource: { kind: "workspace", id: workspaceId },
                workspace_id: workspaceId,
              },
              status: "succeeded",
              result: {
                values: { [key]: value },
                previous: { [key]: null },
                by: "env_import",
              },
            }),
          );
        }
        return true;
      });
    },
  };
}
