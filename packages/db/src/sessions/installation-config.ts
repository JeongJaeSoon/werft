import { randomUUID } from "node:crypto";
import { type BudgetTimeZoneChange, parseRequestId } from "@werft-ai/contracts";
import {
  addedRedirectHostOverlaps,
  installationConfigActions,
  MANAGEMENT_ROLES,
  PRIMARY_OWNER_ACTIONS,
  SessionServiceError,
} from "@werft-ai/platform";
import { inArray, sql } from "drizzle-orm";
import { lockManager, lockPrimaryOwner } from "../access-control/index.ts";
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
import { secretOwnerWorkspace } from "./installation-settings.ts";
import {
  insertReceipt,
  requestReceipt,
  systemReceipt,
} from "./receipt-writes.ts";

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
 * The key a setting was saved under before it was renamed. Rows are never
 * deleted, so an installation that saved the old key keeps its value until it
 * saves the new one, which then wins.
 */
export const INSTALLATION_CONFIG_LEGACY_KEYS: Readonly<
  Partial<Record<string, string>>
> = {
  conversation_cells: "conversation_slots",
};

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
    async readAll() {
      const rows = await db
        .select({
          key: installationConfig.key,
          value: installationConfig.value,
        })
        .from(installationConfig);
      return Object.fromEntries(rows.map((row) => [row.key, row.value]));
    },

    allowedAddresses: () => allowedEgressAddresses(db),

    budgetTimeZoneChange: () => pendingBudgetTimeZoneChange(db),

    setValues({ values, audit }) {
      const keys = Object.keys(values).sort();
      if (keys.length === 0) return Promise.resolve({ changed: false });
      return db.transaction(async (tx) => {
        for (const action of installationConfigActions(keys)) {
          if (
            !(await lockManager(
              tx,
              audit.workspaceId,
              audit.userId,
              MANAGEMENT_ROLES[action] ?? [],
            )) ||
            (PRIMARY_OWNER_ACTIONS.has(action) &&
              !(await lockPrimaryOwner(tx, audit.workspaceId, audit.userId)))
          ) {
            throw new SessionServiceError(
              "FORBIDDEN",
              "This person cannot change installation settings",
            );
          }
        }
        // Saves queue here, so each receipt names the values it replaced;
        // an absent row has nothing to lock.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('installation_config'))`,
        );
        const legacyKeys = keys.flatMap(
          (key) => INSTALLATION_CONFIG_LEGACY_KEYS[key] ?? [],
        );
        const rows = await tx
          .select({
            key: installationConfig.key,
            value: installationConfig.value,
          })
          .from(installationConfig)
          .where(inArray(installationConfig.key, [...keys, ...legacyKeys]));
        const stored = new Map(rows.map((row) => [row.key, row.value]));
        // What a reader applied before this save: the key's own row, else the
        // row of the key it was saved under before its rename.
        const appliedBefore = (key: string): unknown => {
          if (stored.has(key)) return stored.get(key);
          const legacy = INSTALLATION_CONFIG_LEGACY_KEYS[key];
          return legacy === undefined ? undefined : stored.get(legacy);
        };
        // Read under the lock a destination add takes too, so the allowed
        // addresses cannot change between this check and the write.
        if (keys.includes(PACKAGES_REDIRECT_HOSTS_KEY)) {
          const before = appliedBefore(PACKAGES_REDIRECT_HOSTS_KEY);
          const redirectOverlaps = addedRedirectHostOverlaps(
            Array.isArray(before) ? (before as string[]) : [],
            values[PACKAGES_REDIRECT_HOSTS_KEY] as string[],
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
        for (const key of changedKeys) {
          await tx
            .insert(installationConfig)
            .values({ key, value: values[key] })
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
                changedKeys.map((k) => [k, appliedBefore(k) ?? null]),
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
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('installation_config'))`,
        );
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
