import { randomUUID } from "node:crypto";
import {
  type AchievementJudgeSettings,
  calledModel,
  INSTALLATION_CONFIG,
  type ModelRates,
  outputRetentionDaysSchema,
  parseEgressDestinationId,
  type SettingsPlanLeave,
  WORKSPACE_SETTINGS,
} from "@werft-ai/contracts";
import {
  addedRedirectHostOverlaps,
  credentialSourceOf,
  type EgressEntry,
  egressEntryId,
  egressEntryRulesOf,
  type ModelBilling,
  type SettingListSection,
  type SettingsConnectionEntry,
  type SettingsEntries,
  type SettingsImportAdd,
  type SettingValueSection,
  settingsStale,
  zeroedModelsOfAdd,
} from "@werft-ai/platform";
import { ENTRY_METHODS } from "@werft-ai/system";
import { eq, type SQL, sql } from "drizzle-orm";
import { requestAuditOf } from "../access-control/index.ts";
import {
  BUDGET_TIME_ZONE_KEY,
  databaseKnowsTimeZone,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { providerConnections, workspaces } from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { createPostgresAchievementRuleStore } from "./achievement-rules.ts";
import {
  addEgressDestination,
  allowedEgressAddresses,
  createPostgresEgressDestinationStore,
  PACKAGES_REDIRECT_HOSTS_KEY,
  savedRedirectHosts,
} from "./egress-destinations.ts";
import { createPostgresInstallationConfigStore } from "./installation-config.ts";
import { createPostgresOutputRetentionSetting } from "./output-retention.ts";
import { sealedLast4 } from "./sealed-last4.ts";

// The model connection list as the settings file moves it: how a row reads
// as an entry, and how an added entry is kept and told in its receipt.

type ConnectionRow = typeof providerConnections.$inferSelect;
export type ConnectionAdd = Extract<SettingsImportAdd, { kind: "connection" }>;

/** Every row, disabled ones too: an id is never used again. */
export async function connectionRowsIn(tx: Database): Promise<ConnectionRow[]> {
  return tx.select().from(providerConnections);
}

/** The rows in use, put in a document's entries. */
export function addConnectionEntries(
  entries: SettingsEntries,
  rows: readonly ConnectionRow[],
): void {
  for (const row of rows) {
    if (row.disabledAt !== null) continue;
    entries.connections[row.id] =
      row.definition as SettingsEntries["connections"][string];
    if (row.models.length > 0) {
      entries.connection_models ??= {};
      entries.connection_models[row.id] = { models: [...row.models] };
    }
    // A model the row no longer lists keeps its setting for when it
    // is listed again, but a document names only those the list
    // calls, by the names they are charged under. A
    // `per_token` model with rates is named under `model_rates`
    // alone, which makes it `per_token` again on import.
    const called = new Set(row.models.map(calledModel));
    const listed = Object.entries(row.billingOverrides).filter(([model]) =>
      called.has(model),
    );
    const rated = listed.flatMap(([model, set]) =>
      set.rates === undefined ? [] : [[model, set.rates] as const],
    );
    if (rated.length > 0) {
      entries.connection_model_rates ??= {};
      entries.connection_model_rates[row.id] = Object.fromEntries(rated);
    }
    const billing = listed.filter(
      ([, set]) => set.rates === undefined || set.billing === "none",
    );
    if (billing.length > 0) {
      entries.connection_model_billing ??= {};
      entries.connection_model_billing[row.id] = Object.fromEntries(
        billing.map(([model, set]) => [model, set.billing]),
      );
    }
  }
}

export async function insertConnectionRow(
  tx: Database,
  add: ConnectionAdd,
  kept: {
    createdBy: string | null;
    origin: "import" | "console";
    network: "public" | "private" | null;
  },
): Promise<void> {
  await tx.insert(providerConnections).values({
    id: add.id,
    definition: add.entry,
    credentialSource: "stored",
    ...kept,
    ...(add.models === undefined ? {} : { models: [...add.models.models] }),
    ...(add.modelBilling === undefined && add.modelRates === undefined
      ? {}
      : {
          billingOverrides: sql`(SELECT jsonb_object_agg(e.model, ${overrideOf(sql`e.set ->> 'billing'`, kept.createdBy, sql`e.set -> 'rates'`)}) FROM jsonb_each(${JSON.stringify(importedOverrides(add))}::jsonb) AS e(model, set))`,
        }),
  });
}

/**
 * An added connection's per-model entries: a model with rates is `per_token`
 * unless model_billing names it `none`.
 */
function importedOverrides(
  add: ConnectionAdd,
): Record<string, { billing: ModelBilling; rates?: ModelRates }> {
  const billings = add.modelBilling ?? {};
  const rated = add.modelRates ?? {};
  return Object.fromEntries(
    [...new Set([...Object.keys(billings), ...Object.keys(rated)])].map(
      (model) => {
        const rates = Object.hasOwn(rated, model) ? rated[model] : undefined;
        const billing = billings[model] ?? "per_token";
        return [model, rates === undefined ? { billing } : { billing, rates }];
      },
    ),
  );
}

/**
 * One model's stored charge: `billing`, by whom, at the database's now, and
 * `rates` unless `rates` is SQL null.
 */
export const overrideOf = (
  billing: SQL,
  by: string | null,
  rates: SQL = sql`null::jsonb`,
) =>
  sql`(jsonb_build_object('billing', ${billing}, 'changed_by', ${by}::uuid, 'changed_at', to_jsonb(now())) || CASE WHEN ${rates} IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('rates', ${rates}) END)`;

/**
 * A connection's destination as a receipt keeps it: the endpoint's scheme,
 * host and port, and its host:port as the egress allowlists write it. URL
 * already lowers the host and turns an IDN into punycode; the
 * scheme's port fills a missing one, and the trailing dot and an IPv6
 * address's brackets go. Both are null for a row whose endpoint is no
 * http(s) URL.
 */
export function receiptDestinationOf(endpoint: unknown): {
  endpoint: string | null;
  host_port: string | null;
} {
  if (typeof endpoint !== "string" || !URL.canParse(endpoint)) {
    return { endpoint: null, host_port: null };
  }
  const url = new URL(endpoint);
  // No port of ours to name for a scheme the proxy does not carry.
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { endpoint: null, host_port: null };
  }
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return { endpoint: url.origin, host_port: `${host}:${port}` };
}

/** An added connection as its receipt tells it. */
export function connectionAuditOf(add: ConnectionAdd): Record<string, unknown> {
  const zeroed = zeroedModelsOfAdd(add);
  return {
    connection_id: add.id,
    kind: add.entry.kind,
    ...receiptDestinationOf(add.entry.endpoint),
    credential_source: credentialSourceOf(add.entry),
    ...(add.entry.billing === "none" ? { billing: "none" } : {}),
    ...(add.modelBilling === undefined
      ? {}
      : { model_billing: { ...add.modelBilling } }),
    ...(add.modelRates === undefined
      ? {}
      : { model_rates: { ...add.modelRates } }),
    ...(zeroed.length === 0 ? {} : { zeroed_models: zeroed }),
  };
}

export const connectionsSection: SettingListSection<Database> = {
  list: "connections",
  async read(tx) {
    const sealed = await sealedLast4(tx, "connection");
    const rows = (await connectionRowsIn(tx)).map((row) => {
      const last4 = sealed.get(row.id);
      sealed.delete(row.id);
      // One row at a time, so a disabled one reads too.
      const read: SettingsEntries = { connections: {}, repositories: {} };
      addConnectionEntries(read, [{ ...row, disabledAt: null }]);
      const entry: SettingsConnectionEntry = {
        entry: row.definition as SettingsConnectionEntry["entry"],
        models: read.connection_models?.[row.id],
        modelBilling: read.connection_model_billing?.[row.id],
        modelRates: read.connection_model_rates?.[row.id],
      };
      return {
        id: row.id,
        entry,
        active: row.disabledAt === null,
        need: last4 === undefined ? ("key" as const) : null,
        ...(last4 === undefined ? {} : { last4 }),
      };
    });
    const left = [...sealed.keys()].map((id) => ({
      id,
      entry: null,
      active: false,
      need: null,
    }));
    return [...rows, ...left];
  },
  async write(tx, { principal, workspaceId, userId }, adds) {
    const receipts: string[] = [];
    for (const { id, entry } of adds) {
      const add = {
        kind: "connection" as const,
        id,
        ...(entry as SettingsConnectionEntry),
      };
      await insertConnectionRow(tx, add, {
        createdBy: userId,
        origin: "import",
        network: null,
      });
      receipts.push(
        await writeSucceededReceipt(tx, principal, {
          operation: "import_connection",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: connectionAuditOf(add),
        }),
      );
    }
    return receipts;
  },
};

/** The whole workspace's addresses; an agent's own stay with the agent. */
export const egressSection: SettingListSection<Database> = {
  list: "egress",
  async read(tx, workspaceId) {
    const rows =
      await createPostgresEgressDestinationStore(tx).list(workspaceId);
    // The screen's own lines, once each: two bundles may hold the same one.
    const entries = new Map<string, EgressEntry>();
    for (const row of rows) {
      if (row.agentId !== null) continue;
      const block = row.kind === "block";
      const entry: EgressEntry = {
        kind: row.kind,
        host: row.host,
        port: row.port,
        methods: block ? [] : [...(row.methods ?? ENTRY_METHODS)],
        path_patterns: block ? [] : row.pathPatterns,
      };
      entries.set(egressEntryId(entry), entry);
    }
    return [...entries].map(([id, entry]) => ({
      id,
      entry,
      active: true,
      need: null,
    }));
  },
  async write(tx, { principal, workspaceId, userId }, adds) {
    const receipts: string[] = [];
    for (const { entry, network } of adds) {
      const { kind, host, port, ...rules } = entry as EgressEntry;
      const receiptId = randomUUID();
      const id = parseEgressDestinationId(randomUUID());
      if (id === null) throw new Error("a destination id is not a UUID");
      const added = await addEgressDestination(tx, {
        principal,
        actorUserId: userId,
        workspaceId,
        id,
        agentId: null,
        host,
        port,
        ...(kind === "block"
          ? { kind, network: null, methods: null, pathPatterns: [] }
          : { network: network ?? null, ...egressEntryRulesOf(rules) }),
        receiptId,
      });
      if (added.outcome !== "added") throw settingsStale();
      receipts.push(receiptId);
    }
    return receipts;
  },
};

const OUTPUT_RETENTION: string = WORKSPACE_SETTINGS.output_retention_days.id;

export const outputRetentionSection: SettingValueSection<Database> = {
  values: [OUTPUT_RETENTION],
  async read(tx, workspaceId) {
    const [row] = await tx
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    const stored = (row?.settings ?? {}) as Record<string, unknown>;
    // Null is a choice of its own: never.
    return new Map(
      OUTPUT_RETENTION in stored
        ? [[OUTPUT_RETENTION, stored[OUTPUT_RETENTION]]]
        : [],
    );
  },
  async write(tx, { principal, workspaceId, userId }, values) {
    const receipt = await createPostgresOutputRetentionSetting(
      tx,
    ).setOutputRetentionDays({
      workspaceId,
      actorUserId: userId,
      principal,
      days: outputRetentionDaysSchema.parse(values.get(OUTPUT_RETENTION)),
    });
    if (receipt === null) throw settingsStale();
    return [receipt];
  },
};

const JUDGE: string = WORKSPACE_SETTINGS.achievement_judge.id;

export const achievementJudgeSection: SettingValueSection<Database> = {
  values: [JUDGE],
  async read(tx, workspaceId) {
    const [row] = await tx
      .select({ judge: sql<unknown>`${workspaces.settings} -> ${JUDGE}` })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    return new Map(row?.judge == null ? [] : [[JUDGE, row.judge]]);
  },
  async write(tx, actor, values) {
    const receiptId = randomUUID();
    const saved = await createPostgresAchievementRuleStore(tx).setJudge({
      actor,
      receiptId,
      change: values.get(JUDGE) as AchievementJudgeSettings,
    });
    if (saved.outcome !== "set") throw settingsStale();
    return [receiptId];
  },
};

const configKeys = Object.values(INSTALLATION_CONFIG).flatMap(({ id, move }) =>
  (move as { file: boolean }).file ? [id as string] : [],
);

export const installationConfigSection: SettingValueSection<Database> = {
  values: configKeys,
  read: async (tx) =>
    new Map(
      Object.entries(
        await createPostgresInstallationConfigStore(tx).readAll(),
      ).filter(([key]) => configKeys.includes(key)),
    ),
  async refused(tx, values) {
    const refused = new Map<string, SettingsPlanLeave["reason"]>();
    const zone = values.get(BUDGET_TIME_ZONE_KEY);
    if (typeof zone === "string" && !(await databaseKnowsTimeZone(tx, zone))) {
      refused.set(BUDGET_TIME_ZONE_KEY, "unknown_time_zone");
    }
    const hosts = values.get(PACKAGES_REDIRECT_HOSTS_KEY);
    if (
      hosts !== undefined &&
      addedRedirectHostOverlaps(
        await savedRedirectHosts(tx),
        hosts as string[],
        await allowedEgressAddresses(tx),
      ).length > 0
    ) {
      refused.set(PACKAGES_REDIRECT_HOSTS_KEY, "bad_address");
    }
    return refused;
  },
  async write(tx, actor, values) {
    const audit = requestAuditOf(actor);
    const saved = await createPostgresInstallationConfigStore(tx).setValues({
      values: Object.fromEntries(values),
      audit,
    });
    if (!saved.changed) throw settingsStale();
    return [audit.receiptId];
  },
};
