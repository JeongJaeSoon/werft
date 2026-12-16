import { randomUUID } from "node:crypto";
import {
  canonicalJson,
  canonicalJsonOfJson,
  connectionKindSchema,
  ENDED_SESSION_STATUSES,
  isRecord,
  type ModelRates,
  type ReceiptActor,
  type ReceiptOperation,
  storedWorkspaceSettingsSchema,
} from "@werft-ai/contracts";
import {
  type CatalogRepositoryConfig,
  connectionNetworkOf,
  credentialSourceOf,
  type ExistingSettings,
  type ExistingSettingsEntry,
  MANAGEMENT_ROLES,
  type ModelBilling,
  modelBillingOf,
  PRICE_VERSION,
  paidModelsZeroed,
  planSettingsImport,
  receiptActorOf,
  repositoryAuthKindOf,
  repositoryNameOf,
  type SecretKey,
  type SettingsConsoleResult,
  type SettingsDocumentStore,
  type SettingsEntries,
  type SettingsImportAdd,
  type SettingsImportPlan,
  type SettingsImportResult,
  type SettingsKind,
  type SettingsSeedDecision,
  type SettingsSeedResult,
  type SnapshotLookup,
  type StoredModelBilling,
  snapshotCarryFor,
  storedModelRates,
  type TeamActor,
  zeroedModelsOfAdd,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, ne, type SQL, sql } from "drizzle-orm";
import { lockPeople } from "../access-control/index.ts";
import { lockCatalogWrites } from "../github/catalog-repositories.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  attempts,
  catalogRepositories,
  conversationCalls,
  installationConfig,
  providerConnections,
  providerUsage,
  secretValues,
  settingsGeneration,
} from "../schema.ts";
import { writeSecretInTx } from "../secrets/secret-values.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  raiseSettingsGeneration,
  rebindCarriedPushes,
  secretOwnerWorkspace,
} from "./installation-settings.ts";
import {
  insertReceipt,
  principalReceipt,
  systemReceipt,
} from "./receipt-writes.ts";

const PURPOSE = "settings_credential";

type RepositoryRow = typeof catalogRepositories.$inferSelect;

/** The row as its settings entry: what the file would have spelled. */
function repositoryEntryOf(row: RepositoryRow): unknown {
  const auth =
    row.authKind === "github_app" ? { kind: "github_app" } : row.auth;
  return {
    url: row.url,
    branch: row.branch,
    ...(auth === null ? {} : { auth }),
  };
}

/** Each stored value's last four characters, by `<kind>:<id>`. */
async function storedLast4(
  tx: Database,
  workspaceId: string | null,
): Promise<Map<string, string>> {
  if (workspaceId === null) return new Map();
  const rows = await tx
    .select({ ownerRef: secretValues.ownerRef, last4: secretValues.last4 })
    .from(secretValues)
    .where(
      and(
        eq(secretValues.workspaceId, workspaceId),
        eq(secretValues.purpose, PURPOSE),
      ),
    );
  return new Map(rows.map((row) => [row.ownerRef, row.last4]));
}

async function existingIn(
  tx: Database,
  workspaceId: string | null,
): Promise<ExistingSettings> {
  const values = await storedLast4(tx, workspaceId);
  const entryOf = (
    kind: string,
    id: string,
    entry: unknown,
    active: boolean,
  ): [string, ExistingSettingsEntry] => [
    id,
    { entry, active, has_value: values.has(`${kind}:${id}`) },
  ];
  return {
    connections: new Map(
      (await tx.select().from(providerConnections)).map((row) => {
        const [id, existing] = entryOf(
          "connection",
          row.id,
          row.definition,
          row.disabledAt === null,
        );
        return [id, existing];
      }),
    ),
    repositories: new Map(
      (await tx.select().from(catalogRepositories)).map((row) =>
        entryOf(
          "repository",
          row.id,
          repositoryEntryOf(row),
          row.removedAt === null,
        ),
      ),
    ),
    stored_values: new Set(values.keys()),
  };
}

async function insertRow(
  tx: Database,
  add: SettingsImportAdd,
  createdBy: string | null,
  origin: "import" | "console" = "import",
  network: "public" | "private" | null = null,
): Promise<void> {
  const source = credentialSourceOf(add.entry);
  switch (add.kind) {
    case "connection":
      await tx.insert(providerConnections).values({
        id: add.id,
        definition: add.entry,
        credentialSource: "stored",
        origin,
        createdBy,
        network,
        ...(add.models === undefined ? {} : { models: [...add.models.models] }),
        ...(add.modelBilling === undefined && add.modelRates === undefined
          ? {}
          : {
              billingOverrides: sql`(SELECT jsonb_object_agg(e.model, ${overrideOf(sql`e.set ->> 'billing'`, createdBy, sql`e.set -> 'rates'`)}) FROM jsonb_each(${JSON.stringify(importedOverrides(add))}::jsonb) AS e(model, set))`,
            }),
      });
      return;
    case "repository": {
      const authKind = repositoryAuthKindOf(add.entry);
      const { owner, name } = repositoryNameOf(add.entry);
      const own = authKind !== "github_app";
      await tx.insert(catalogRepositories).values({
        id: add.id,
        owner,
        name,
        url: add.entry.url,
        branch: add.entry.branch,
        authKind,
        auth: own
          ? (add.entry.auth as Record<string, unknown> | undefined)
          : null,
        credentialSource: own ? source : null,
        // The console App's rows hold no GitHub id until a pick fills it,
        // which the table takes from a seeded row only.
        source: authKind === "github_app" ? "seed" : origin,
        createdBy,
        updatedBy: createdBy,
        network,
      });
      return;
    }
  }
}

/**
 * An added connection's per-model entries: a model with rates is `per_token`
 * with them, whether or not model_billing names it too.
 */
function importedOverrides(
  add: Extract<SettingsImportAdd, { kind: "connection" }>,
): Record<string, { billing: ModelBilling; rates?: ModelRates }> {
  const billings = add.modelBilling ?? {};
  const rated = add.modelRates ?? {};
  return Object.fromEntries(
    [...new Set([...Object.keys(billings), ...Object.keys(rated)])].map(
      (model) => {
        const rates = Object.hasOwn(rated, model) ? rated[model] : undefined;
        const billing = billings[model] ?? "per_token";
        return [
          model,
          rates === undefined ? { billing } : { billing: "per_token", rates },
        ];
      },
    ),
  );
}

/** What modelBillingOf reads of a held connection row. */
function billingOf(
  held: HeldRow,
  overrides: Readonly<Record<string, StoredModelBilling>> | undefined,
) {
  const entry = held.entry as {
    billing?: ModelBilling | undefined;
    endpoint?: unknown;
  };
  return {
    billing: entry.billing,
    billingOverrides: Object.fromEntries(
      Object.entries(overrides ?? {}).map(([model, set]) => [
        model,
        set.billing,
      ]),
    ),
    rates: storedModelRates(overrides),
    network: connectionNetworkOf({
      network: held.network,
      endpoint: entry.endpoint,
    }),
  };
}

/**
 * One model's stored charge: `billing`, by whom, at the database's now, and
 * `rates` unless `rates` is SQL null.
 */
const overrideOf = (
  billing: SQL,
  by: string | null,
  rates: SQL = sql`null::jsonb`,
) =>
  sql`(jsonb_build_object('billing', ${billing}, 'changed_by', ${by}::uuid, 'changed_at', to_jsonb(now())) || CASE WHEN ${rates} IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('rates', ${rates}) END)`;

const OPERATIONS = {
  connection: "import_connection",
  repository: "import_repository",
} as const;

/**
 * A connection's destination as a receipt keeps it: the endpoint without
 * userinfo, query or fragment, and its host:port as the egress allowlists
 * write it. URL already lowers the host and turns an IDN into punycode; the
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
  // Userinfo cannot be written without an @, so text with none of these is
  // kept as written; any other is the parser's own spelling, which also
  // catches what parses as empty (`https://:@host`, a bare `?`).
  const bare = !/[@?#]/.test(endpoint);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return { endpoint: bare ? endpoint : url.href, host_port: `${host}:${port}` };
}

function auditOf(add: SettingsImportAdd): Record<string, unknown> {
  const credential_source = credentialSourceOf(add.entry);
  switch (add.kind) {
    case "connection": {
      const zeroed = zeroedModelsOfAdd(add);
      return {
        connection_id: add.id,
        kind: add.entry.kind,
        ...receiptDestinationOf(add.entry.endpoint),
        credential_source,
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
    case "repository": {
      const entry: CatalogRepositoryConfig = add.entry;
      const { owner, name } = repositoryNameOf(entry);
      return {
        repository_id: add.id,
        repository: `${owner}/${name}`,
        // A row of this document has no GitHub id until a pick fills it.
        github_repository_id: null,
        url: entry.url,
        branch: entry.branch,
        auth_kind: repositoryAuthKindOf(entry),
        credential_source,
        source: "settings_document",
      };
    }
  }
}

export function createPostgresSettingsDocumentStore(
  db: Database,
  /** Null when the secret store is off: no console write seals a value. */
  key: SecretKey | null = null,
): SettingsDocumentStore {
  return {
    ...listRowsIn(db),
    ...consoleWrites(db, key),
    exportEntries() {
      return db.transaction(
        async (tx) => {
          const last4 = await storedLast4(tx, await secretOwnerWorkspace(tx));
          const entries: SettingsEntries = {
            connections: {},
            connection_models: {},
            repositories: {},
          };
          for (const row of await tx.select().from(providerConnections)) {
            if (row.disabledAt !== null) continue;
            entries.connections[row.id] =
              row.definition as SettingsEntries["connections"][string];
            if (row.models.length > 0) {
              entries.connection_models ??= {};
              entries.connection_models[row.id] = { models: [...row.models] };
            }
            // A model the row no longer lists keeps its setting for when it
            // is listed again, but a document names only listed ones. A
            // model with rates is named under `model_rates` alone, which
            // makes it `per_token` again on import.
            const listed = Object.entries(row.billingOverrides).filter(
              ([model]) => row.models.includes(model),
            );
            const rated = listed.flatMap(([model, set]) =>
              set.rates === undefined ? [] : [[model, set.rates] as const],
            );
            if (rated.length > 0) {
              entries.connection_model_rates ??= {};
              entries.connection_model_rates[row.id] =
                Object.fromEntries(rated);
            }
            const billing = listed.filter(([, set]) => set.rates === undefined);
            if (billing.length > 0) {
              entries.connection_model_billing ??= {};
              entries.connection_model_billing[row.id] = Object.fromEntries(
                billing.map(([model, set]) => [model, set.billing]),
              );
            }
          }
          for (const row of await tx.select().from(catalogRepositories)) {
            if (row.removedAt !== null) continue;
            entries.repositories[row.id] = repositoryEntryOf(
              row,
            ) as CatalogRepositoryConfig;
          }
          return { entries, last4 };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async connectionUse({ connectionId }) {
      const result = await db.execute<{
        agents: string;
        sessions: string;
        judge_named: boolean;
      }>(sql`
        SELECT
          (SELECT count(*) FROM agents a
             JOIN agent_releases r
               ON r.agent_id = a.id AND r.id = a.active_release_id
            WHERE a.status = 'active' AND r.connection_id = ${connectionId}
          ) AS agents,
          (SELECT count(*) FROM sessions s
            WHERE s.status NOT IN (${sqlLiterals(ENDED_SESSION_STATUSES)})
              AND s.runtime_spec -> 'connection' ->> 'id' = ${connectionId}
          ) AS sessions,
          EXISTS (
            SELECT 1 FROM workspaces w
             WHERE w.settings -> 'achievement_judge' ->> 'connection_id' = ${connectionId}
          ) AS judge_named`);
      const [row] = rowsOf<{
        agents: string;
        sessions: string;
        judge_named: boolean;
      }>(result);
      return {
        agents: Number(row?.agents ?? 0),
        sessions: Number(row?.sessions ?? 0),
        judgeNamed: row?.judge_named === true,
      };
    },

    importEntries(entries, options) {
      return db.transaction(async (tx) => {
        // The repository writers' order: their advisory lock, then the
        // generation, then rows.
        await lockCatalogWrites(tx);
        return importIn(tx, entries, options);
      });
    },

    decideSeed() {
      return db.transaction(async (tx) => {
        await lockCatalogWrites(tx);
        return decideSeedIn(tx);
      });
    },

    async seedEntries(steps) {
      try {
        return await db.transaction(async (tx): Promise<SettingsSeedResult> => {
          await lockCatalogWrites(tx);
          const decision = await decideSeedIn(tx);
          if (decision.outcome !== "empty") return decision;
          const plans: SettingsImportPlan[] = [];
          const receipt_ids: string[] = [];
          for (const [index, step] of steps.entries()) {
            const result = await importIn(tx, step.entries, {
              dryRun: false,
              actor: null,
            });
            if (result.outcome === "actor_inactive") {
              throw new Error("the seed has no actor to lose");
            }
            const { outcome, receipt_ids: ids, ...plan } = result;
            if (outcome === "refused") {
              throw seedRefused.abort({ ...plan, outcome, step: index });
            }
            plans.push(plan);
            receipt_ids.push(...ids);
          }
          await tx
            .update(settingsGeneration)
            .set({ seedDecidedAt: sql`now()` });
          return { outcome: "applied", steps: plans, receipt_ids };
        });
      } catch (error) {
        if (seedRefused.caught(error)) return error.value;
        throw error;
      }
    },
  };
}

/** Rolls the seed's earlier steps back with the refused one. */
const seedRefused = new TxSignal<
  Extract<SettingsSeedResult, { outcome: "refused" }>
>("seed_refused");

/** Under `lockCatalogWrites`, which holds the generation row. */
async function decideSeedIn(tx: Database): Promise<SettingsSeedDecision> {
  const [generation] = await tx
    .select({ decidedAt: settingsGeneration.seedDecidedAt })
    .from(settingsGeneration);
  if (generation?.decidedAt) {
    return { outcome: "decided", decided_at: generation.decidedAt };
  }
  // A connection row, disabled ones too. Repositories alone do not count:
  // the document's connections still seed an installation that holds only
  // repository rows.
  const [row] = rowsOf<{ held: boolean }>(
    await tx.execute(
      sql`SELECT EXISTS (SELECT 1 FROM ${providerConnections}) AS held`,
    ),
  );
  if (row?.held !== true) return { outcome: "empty" };
  await tx.update(settingsGeneration).set({ seedDecidedAt: sql`now()` });
  return { outcome: "not_empty" };
}

/** The import under `lockCatalogWrites`, taken by the caller. */
async function importIn(
  tx: Database,
  entries: SettingsEntries,
  options: {
    dryRun: boolean;
    actor: TeamActor | null;
    repositoryNetworks?: ReadonlyMap<string, "public" | "private">;
  },
): Promise<SettingsImportResult> {
  const { actor } = options;
  if (actor !== null && !(await liveSettingsManager(tx, actor))) {
    return { outcome: "actor_inactive" as const };
  }
  const workspaceId = await secretOwnerWorkspace(tx);
  const plan = planSettingsImport(entries, await existingIn(tx, workspaceId));
  if (plan.conflicts.length > 0) {
    return { ...plan, outcome: "refused" as const, receipt_ids: [] };
  }
  if (options.dryRun) {
    return { ...plan, outcome: "dry_run" as const, receipt_ids: [] };
  }
  const receiptActor: ReceiptActor | null =
    actor === null ? null : receiptActorOf(actor.principal);
  const receipt_ids: string[] = [];
  for (const add of plan.add) {
    const network =
      add.kind === "repository"
        ? (options.repositoryNetworks?.get(add.id) ?? null)
        : null;
    await insertRow(tx, add, actor?.userId ?? null, "import", network);
    const target = actor?.workspaceId ?? workspaceId;
    // Before bootstrap there is no workspace to keep a receipt for.
    if (target === null) continue;
    const id = randomUUID();
    await insertReceipt(
      tx,
      principalReceipt(actor?.principal, {
        id,
        ownerId: actor?.principal.ownerId ?? target,
        actor: receiptActor,
        operation: OPERATIONS[add.kind],
        targetRef: {
          resource: { kind: "workspace", id: target },
          workspace_id: target,
        },
        result: { ...auditOf(add), ...(network === null ? {} : { network }) },
        status: "succeeded",
      }),
    );
    receipt_ids.push(id);
  }
  return { ...plan, outcome: "applied" as const, receipt_ids };
}

async function liveSettingsManager(
  tx: Database,
  actor: TeamActor,
): Promise<boolean> {
  return liveIn(tx, actor, SETTINGS_MANAGERS);
}

const SETTINGS_MANAGERS =
  MANAGEMENT_ROLES["installation.settings.manage"] ?? [];

async function liveIn(
  tx: Database,
  actor: TeamActor,
  roles: readonly string[],
): Promise<boolean> {
  const [me] = await lockPeople(tx, actor.workspaceId, [actor.userId]);
  return me?.live === true && roles.includes(me.role);
}

/** Who may write each kind. */
const WRITERS: Record<SettingsKind, readonly string[]> = {
  connection: SETTINGS_MANAGERS,
  repository: MANAGEMENT_ROLES["workspace.manage"] ?? [],
};

/** A held connection row's destination for its receipt. */
const endpointOf = (entry: unknown) =>
  receiptDestinationOf((entry as { endpoint?: unknown } | null)?.endpoint);

type HeldRow = {
  entry: unknown;
  credentialSource: string | null;
  disabled: boolean;
  /** A connection's, when its row says one. */
  network?: "public" | "private" | null;
};

/** What a held connection is kept as, for its receipt; nothing when unsaid. */
const networkOf = (held: HeldRow) =>
  held.network === "public" || held.network === "private"
    ? { network: held.network }
    : {};

/** The row under its lock, as an entry, or null. */
/**
 * A locked connection of a kind this build no longer runs (an older replica
 * may still write one): it takes no key, models or enabling, only disabling,
 * so no replica that still reads it is handed it again.
 */
function removedKind(held: HeldRow): boolean {
  return !connectionKindSchema.safeParse(
    (held.entry as { kind?: unknown }).kind,
  ).success;
}

async function heldRow(
  tx: Database,
  kind: SettingsKind,
  id: string,
): Promise<HeldRow | null> {
  switch (kind) {
    case "connection": {
      const [row] = await tx
        .select()
        .from(providerConnections)
        .where(eq(providerConnections.id, id))
        .for("update");
      return row
        ? {
            entry: row.definition,
            credentialSource: row.credentialSource,
            disabled: row.disabledAt !== null,
            network: row.network,
          }
        : null;
    }
    case "repository": {
      const [row] = await tx
        .select()
        .from(catalogRepositories)
        .where(
          and(
            eq(catalogRepositories.id, id),
            ne(catalogRepositories.authKind, "github_app"),
          ),
        )
        .for("update");
      return row
        ? {
            entry: repositoryEntryOf(row),
            credentialSource: row.credentialSource,
            disabled: row.removedAt !== null,
          }
        : null;
    }
  }
}

function ownStoredOf(kind: SettingsKind, id: string, held: HeldRow): boolean {
  const auth = isRecord(held.entry) ? held.entry.auth : undefined;
  return (
    held.credentialSource === "stored" &&
    isRecord(auth) &&
    auth.stored === `${kind}:${id}`
  );
}

async function consoleReceipt(
  tx: Database,
  actor: TeamActor,
  operation: ReceiptOperation,
  result: Record<string, unknown>,
): Promise<string> {
  return writeSucceededReceipt(tx, actor.principal, {
    operation,
    resource: { kind: "workspace", id: actor.workspaceId },
    workspaceId: actor.workspaceId,
    result,
  });
}

/**
 * The actor's workspace judge takes a new decision model while it names
 * none, so setting one up is enough to judge. One write that checks and
 * sets: a judge a person saved meanwhile is read again once that save
 * commits (the row lock), and is never overwritten. Lock order after the
 * catalog lock and the people: the workspace row, as a judge save takes it.
 */
async function judgeWithFirstDecisionModel(
  tx: Database,
  actor: TeamActor,
  connectionId: string,
): Promise<void> {
  const result = await tx.execute(sql`
    UPDATE workspaces
       SET settings = jsonb_set(settings, '{achievement_judge}',
             coalesce(nullif(settings -> 'achievement_judge', 'null'::jsonb), '{}'::jsonb)
               || jsonb_build_object('connection_id', ${connectionId}::text))
     WHERE id = ${actor.workspaceId}
       AND settings -> 'achievement_judge' ->> 'connection_id' IS NULL
    RETURNING settings -> 'achievement_judge' AS judge`);
  const [row] = rowsOf<{ judge: unknown }>(result);
  if (row === undefined) return;
  await consoleReceipt(tx, actor, "set_achievement_judge", {
    achievement_judge:
      storedWorkspaceSettingsSchema.shape.achievement_judge.parse(row.judge),
    source: "console",
  });
}

const CREATED: Record<SettingsKind, ReceiptOperation> = {
  connection: "create_connection",
  repository: "add_repository",
};
const DISABLED: Record<SettingsKind, ReceiptOperation> = {
  connection: "disable_connection",
  repository: "remove_repository",
};
const TARGET: Record<SettingsKind, string> = {
  connection: "connection_id",
  repository: "repository_id",
};

function consoleWrites(
  db: Database,
  key: SecretKey | null,
): Pick<
  SettingsDocumentStore,
  | "create"
  | "setValue"
  | "setConnectionModels"
  | "setConnectionModelBilling"
  | "disable"
  | "enableConnection"
> {
  const sealIn = async (
    tx: Database,
    owner: { kind: SettingsKind; id: string },
    value: string,
    actor: TeamActor,
  ): Promise<boolean> => {
    if (key === null) {
      throw new Error("the secret store is off: no value can be stored");
    }
    const workspaceId = await secretOwnerWorkspace(tx);
    if (workspaceId === null) {
      throw new Error("no workspace yet to keep a stored value under");
    }
    const changed = await writeSecretInTx(
      tx,
      key,
      {
        workspaceId,
        owner: { kind: owner.kind, id: owner.id },
        purpose: PURPOSE,
      },
      value,
      actor.userId,
    );
    if (owner.kind === "repository") {
      await rebindCarriedPushes(tx, owner.id);
    }
    return changed;
  };

  /** The locks, then the actor's role for `kind`, then `write`. */
  const asWriter = (
    kind: SettingsKind,
    actor: TeamActor,
    write: (tx: Database) => Promise<SettingsConsoleResult>,
  ): Promise<SettingsConsoleResult> =>
    db.transaction(async (tx) => {
      // The import's order: the repository writers' lock, the generation, rows.
      await lockCatalogWrites(tx);
      if (!(await liveIn(tx, actor, WRITERS[kind]))) {
        return { outcome: "actor_inactive" as const };
      }
      return write(tx);
    });

  return {
    create(add, value, actor, registered) {
      return asWriter(add.kind, actor, async (tx) => {
        const plan = planSettingsImport(
          {
            connections:
              add.kind === "connection" ? { [add.id]: add.entry } : {},
            repositories:
              add.kind === "repository" ? { [add.id]: add.entry } : {},
          },
          await existingIn(tx, await secretOwnerWorkspace(tx)),
        );
        // Anything but one add: the id was ever taken, or a value is
        // already sealed under it.
        if (plan.add.length !== 1) {
          return { outcome: "conflict" as const, reason: "already_exists" };
        }
        if (credentialSourceOf(add.entry) !== "stored") {
          throw new Error("a console entry stores its own value");
        }
        await insertRow(
          tx,
          add,
          actor.userId,
          "console",
          registered?.network ?? null,
        );
        await sealIn(tx, add, value, actor);
        const receiptId = await consoleReceipt(tx, actor, CREATED[add.kind], {
          ...auditOf(add),
          source: "console",
          // What the row is held to from now on, and that the actor said a
          // private endpoint is theirs.
          ...(registered === undefined
            ? {}
            : {
                network: registered.network,
                ...(registered.acknowledgedPrivate
                  ? { acknowledged_private: true }
                  : {}),
              }),
        });
        if (
          add.kind === "connection" &&
          add.entry.kind === "openai_decisions"
        ) {
          await judgeWithFirstDecisionModel(tx, actor, add.id);
        }
        return { outcome: "done" as const, receiptId };
      });
    },

    setValue(owner, value, actor) {
      return asWriter(owner.kind, actor, async (tx) => {
        const held = await heldRow(tx, owner.kind, owner.id);
        if (held === null) return { outcome: "not_found" as const };
        if (owner.kind === "connection" && removedKind(held)) {
          return { outcome: "conflict" as const, reason: "kind_unsupported" };
        }
        // A disabled connection without a value (one moved off env or
        // Secrets Manager while off) takes its first, or it could never be
        // enabled again.
        if (
          held.disabled &&
          (owner.kind !== "connection" ||
            (await storedLast4(tx, await secretOwnerWorkspace(tx))).has(
              `connection:${owner.id}`,
            ))
        ) {
          return { outcome: "conflict" as const, reason: "disabled" };
        }
        if (!ownStoredOf(owner.kind, owner.id, held)) {
          return { outcome: "conflict" as const, reason: "not_stored" };
        }
        // The value it already held: the generation stays, so no other
        // replica reads the settings again for it.
        if (await sealIn(tx, owner, value, actor)) {
          await raiseSettingsGeneration(tx);
        }
        const receiptId = await consoleReceipt(
          tx,
          actor,
          "set_settings_credential",
          {
            [TARGET[owner.kind]]: owner.id,
            last4: value.slice(-4),
          },
        );
        return { outcome: "done" as const, receiptId };
      });
    },

    setConnectionModels(id, models, actor) {
      return asWriter("connection", actor, async (tx) => {
        const held = await heldRow(tx, "connection", id);
        if (held === null) return { outcome: "not_found" as const };
        if (removedKind(held)) {
          return { outcome: "conflict" as const, reason: "kind_unsupported" };
        }
        if (held.disabled) {
          return { outcome: "conflict" as const, reason: "disabled" };
        }
        const [stored] = await tx
          .select({
            models: providerConnections.models,
            overrides: providerConnections.billingOverrides,
          })
          .from(providerConnections)
          .where(eq(providerConnections.id, id));
        // The list it already holds: no row write, so its trigger leaves
        // the generation and no other replica reads the settings again.
        const same =
          canonicalJsonOfJson(stored?.models ?? null) ===
          canonicalJsonOfJson(models.models);
        if (!same) {
          await tx
            .update(providerConnections)
            .set({ models: [...models.models] })
            .where(eq(providerConnections.id, id));
        }
        // A connection that charges nothing for a priced model it now lists
        // says so, as setting that model's charge would.
        const zeroedModels = paidModelsZeroed(
          models.models,
          billingOf(held, stored?.overrides),
        );
        const receiptId = await consoleReceipt(
          tx,
          actor,
          "set_connection_models",
          {
            connection_id: id,
            models: [...models.models],
            ...(zeroedModels.length === 0
              ? {}
              : { zeroed_models: zeroedModels }),
          },
        );
        return { outcome: "done" as const, receiptId, zeroedModels };
      });
    },

    setConnectionModelBilling(id, set, actor) {
      return asWriter("connection", actor, async (tx) => {
        const held = await heldRow(tx, "connection", id);
        if (held === null) return { outcome: "not_found" as const };
        if (removedKind(held)) {
          return { outcome: "conflict" as const, reason: "kind_unsupported" };
        }
        if (held.disabled) {
          return { outcome: "conflict" as const, reason: "disabled" };
        }
        const [stored] = await tx
          .select({
            models: providerConnections.models,
            overrides: providerConnections.billingOverrides,
          })
          .from(providerConnections)
          .where(eq(providerConnections.id, id));
        if (!(stored?.models ?? []).includes(set.model)) {
          return { outcome: "conflict" as const, reason: "model_not_listed" };
        }
        const before = billingOf(held, stored?.overrides);
        const previous = modelBillingOf(set.model, before).billing;
        const previousRates = stored?.overrides?.[set.model]?.rates;
        // What the definition says already, with no rates, is no setting of
        // its own: the model is charged as that and the price data say again.
        const own =
          set.rates !== undefined ||
          set.billing !== (before.billing ?? "per_token");
        const rates =
          set.rates === undefined
            ? undefined
            : sql`${JSON.stringify(set.rates)}::jsonb`;
        await tx
          .update(providerConnections)
          .set({
            billingOverrides: own
              ? sql`${providerConnections.billingOverrides} || jsonb_build_object(${set.model}::text, ${overrideOf(sql`${set.billing}::text`, actor.userId, rates)})`
              : sql`${providerConnections.billingOverrides} - ${set.model}::text`,
          })
          .where(eq(providerConnections.id, id));
        const zeroedModels = paidModelsZeroed([set.model], {
          ...before,
          billingOverrides: {
            ...before.billingOverrides,
            [set.model]: set.billing,
          },
        });
        const receiptId = await consoleReceipt(
          tx,
          actor,
          "set_connection_model_billing",
          {
            connection_id: id,
            model: set.model,
            billing: set.billing,
            ...(set.rates === undefined ? {} : { rates: set.rates }),
            previous,
            ...(previousRates === undefined
              ? {}
              : { previous_rates: previousRates }),
            ...(zeroedModels.length === 0
              ? {}
              : { warning: "paid_model_zeroed", zeroed_models: zeroedModels }),
          },
        );
        return { outcome: "done" as const, receiptId, zeroedModels };
      });
    },

    disable(owner, actor) {
      return asWriter(owner.kind, actor, async (tx) => {
        const held = await heldRow(tx, owner.kind, owner.id);
        if (held === null) return { outcome: "not_found" as const };
        if (held.disabled) {
          return { outcome: "conflict" as const, reason: "disabled" };
        }
        const at = sql`now()`;
        switch (owner.kind) {
          case "connection":
            await tx
              .update(providerConnections)
              .set({ disabledAt: at, disabledBy: actor.userId })
              .where(eq(providerConnections.id, owner.id));
            break;
          case "repository":
            await tx
              .update(catalogRepositories)
              .set({
                removedAt: at,
                removedBy: actor.userId,
                updatedBy: actor.userId,
                updatedAt: at,
              })
              .where(eq(catalogRepositories.id, owner.id));
            break;
        }
        const receiptId = await consoleReceipt(
          tx,
          actor,
          DISABLED[owner.kind],
          {
            [TARGET[owner.kind]]: owner.id,
            ...(owner.kind === "connection"
              ? { ...endpointOf(held.entry), ...networkOf(held) }
              : {}),
            source: "console",
          },
        );
        return { outcome: "done" as const, receiptId };
      });
    },

    enableConnection(id, actor) {
      return asWriter("connection", actor, async (tx) => {
        const held = await heldRow(tx, "connection", id);
        if (held === null) return { outcome: "not_found" as const };
        if (removedKind(held)) {
          return { outcome: "conflict" as const, reason: "kind_unsupported" };
        }
        if (!held.disabled) {
          return { outcome: "conflict" as const, reason: "not_disabled" };
        }
        // A re-import finds its connection by what it is, so two live rows
        // holding one definition would make the match depend on which of
        // them is usable at the moment.
        const mine = canonicalJson(held.entry);
        for (const other of await tx
          .select()
          .from(providerConnections)
          .where(
            and(
              ne(providerConnections.id, id),
              isNull(providerConnections.disabledAt),
            ),
          )) {
          if (canonicalJson(other.definition) === mine) {
            return {
              outcome: "conflict" as const,
              reason: "definition_active",
            };
          }
        }
        const values = await storedLast4(tx, await secretOwnerWorkspace(tx));
        if (!values.has(`connection:${id}`)) {
          return { outcome: "conflict" as const, reason: "needs_value" };
        }
        await tx
          .update(providerConnections)
          .set({ disabledAt: null, disabledBy: null })
          .where(eq(providerConnections.id, id));
        const receiptId = await consoleReceipt(tx, actor, "enable_connection", {
          connection_id: id,
          ...endpointOf(held.entry),
          ...networkOf(held),
          source: "console",
        });
        return { outcome: "done" as const, receiptId };
      });
    },
  };
}

function listRowsIn(
  db: Database,
): Pick<SettingsDocumentStore, "carryOperatorPrivate" | "listRows"> {
  return {
    carryOperatorPrivate(id) {
      return db.transaction(async (tx) => {
        await lockCatalogWrites(tx);
        // Only a row with no network yet: one a person registered, or one
        // another replica carried a moment ago, stays as it is.
        const [row] = await tx
          .update(providerConnections)
          .set({ network: "private" })
          .where(
            and(
              eq(providerConnections.id, id),
              isNull(providerConnections.network),
            ),
          )
          .returning({ definition: providerConnections.definition });
        if (row === undefined) return { outcome: "unchanged" as const };
        const workspaceId = await secretOwnerWorkspace(tx);
        // Before bootstrap there is no workspace to keep a receipt for.
        if (workspaceId === null) {
          return { outcome: "carried" as const, receiptId: null };
        }
        const receiptId = randomUUID();
        await insertReceipt(
          tx,
          systemReceipt({
            id: receiptId,
            ownerId: workspaceId,
            actor: null,
            operation: OPERATIONS.connection,
            targetRef: {
              resource: { kind: "workspace", id: workspaceId },
              workspace_id: workspaceId,
            },
            result: {
              connection_id: id,
              kind: (row.definition as { kind?: unknown }).kind ?? null,
              ...endpointOf(row.definition),
              network: "private",
              by: "env_import",
            },
            status: "succeeded",
            requestId: null,
          }),
        );
        return { outcome: "carried" as const, receiptId };
      });
    },

    listRows(kind) {
      return db.transaction(
        async (tx) => {
          const last4 = await storedLast4(tx, await secretOwnerWorkspace(tx));
          const value = (id: string) => last4.get(`${kind}:${id}`) ?? null;
          switch (kind) {
            case "connection":
              return (
                await tx
                  .select()
                  .from(providerConnections)
                  .orderBy(asc(providerConnections.id))
              ).map((row) => ({
                id: row.id,
                entry: row.definition,
                origin: row.origin,
                last4: value(row.id),
                createdAt: row.createdAt,
                disabledAt: row.disabledAt,
                network: row.network,
                models: row.models,
                billingOverrides: row.billingOverrides,
              }));
            case "repository":
              return (
                await tx
                  .select()
                  .from(catalogRepositories)
                  .where(ne(catalogRepositories.authKind, "github_app"))
                  .orderBy(asc(catalogRepositories.id))
              ).map((row) => ({
                id: row.id,
                entry: repositoryEntryOf(row),
                origin:
                  row.source === "console"
                    ? ("console" as const)
                    : ("import" as const),
                last4: value(row.id),
                createdAt: row.createdAt,
                disabledAt: row.removedAt,
              }));
          }
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },
  };
}

/**
 * The start pass's reads and writes of a repository's network: the console
 * App's rows and those with their own credential alike, since each is
 * granted by its git host.
 */
export function createRepositoryNetworkCarry(db: Database): {
  /** Every repository not removed whose network is not written yet. */
  unjudged(): Promise<Array<{ id: string; url: string }>>;
  carryOperatorPrivate(
    id: string,
  ): Promise<{ outcome: "carried" | "unchanged"; receiptId?: string | null }>;
} {
  return {
    async unjudged() {
      return db
        .select({ id: catalogRepositories.id, url: catalogRepositories.url })
        .from(catalogRepositories)
        .where(
          and(
            isNull(catalogRepositories.removedAt),
            isNull(catalogRepositories.network),
          ),
        )
        .orderBy(asc(catalogRepositories.id));
    },
    carryOperatorPrivate(id) {
      return db.transaction(async (tx) => {
        await lockCatalogWrites(tx);
        // Only a row with no network yet, as for a connection.
        const [row] = await tx
          .update(catalogRepositories)
          .set({ network: "private" })
          .where(
            and(
              eq(catalogRepositories.id, id),
              isNull(catalogRepositories.removedAt),
              isNull(catalogRepositories.network),
            ),
          )
          .returning({ url: catalogRepositories.url });
        if (row === undefined) return { outcome: "unchanged" as const };
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId === null) {
          return { outcome: "carried" as const, receiptId: null };
        }
        const receiptId = randomUUID();
        await insertReceipt(
          tx,
          systemReceipt({
            id: receiptId,
            ownerId: workspaceId,
            actor: null,
            operation: OPERATIONS.repository,
            targetRef: {
              resource: { kind: "workspace", id: workspaceId },
              workspace_id: workspaceId,
            },
            result: {
              repository_id: id,
              host: URL.parse(row.url)?.host ?? null,
              network: "private",
              by: "env_import",
            },
            status: "succeeded",
            requestId: null,
          }),
        );
        return { outcome: "carried" as const, receiptId };
      });
    },
  };
}

/**
 * The installation setting that says migrate carried the LiteLLM
 * snapshot's rates into the operator's own. No installation setting reads
 * it: an unknown key is passed over.
 */
export const MODEL_RATES_CARRIED_KEY = "model_rates_carried";

/** What migrate's carry of the snapshot's rates did. */
export type ModelRatesCarry =
  | {
      outcome: "carried";
      connections: number;
      models: number;
      /** Listed models left out for their prompt-length tiers. */
      notCarried: number;
      /** Calls the snapshot priced whose connection or asked-for name is unknown. */
      unlinked: number;
    }
  | { outcome: "already_carried" };

async function modelRatesCarried(tx: Database): Promise<boolean> {
  const [carried] = await tx
    .select({ key: installationConfig.key })
    .from(installationConfig)
    .where(eq(installationConfig.key, MODEL_RATES_CARRIED_KEY));
  return carried !== undefined;
}

/**
 * The names calls asked for by connection, each with the names the answers
 * gave, from every call the snapshot priced. A session's call reaches its
 * connection through its attempt's release.
 */
async function snapshotAnswers(db: Database) {
  const rows = rowsOf<{
    connection_id: string | null;
    asked: string | null;
    answered: string | null;
    calls: number | string;
  }>(
    await db.execute(sql`
      SELECT r.connection_id, u.request_model AS asked, u.model AS answered, count(*) AS calls
        FROM ${providerUsage} u
        JOIN ${attempts} a ON a.id = u.attempt_id
        LEFT JOIN ${agentReleases} r ON r.id = a.agent_release_id
       WHERE u.priced_by = 'litellm'
       GROUP BY 1, 2, 3
      UNION ALL
      SELECT c.connection_id, c.model, c.usage ->> 'model', count(*)
        FROM ${conversationCalls} c
       WHERE c.priced_by = 'litellm'
       GROUP BY 1, 2, 3`),
  );
  const answered = new Map<string, Map<string, string[]>>();
  let unlinked = 0;
  for (const row of rows) {
    if (row.connection_id === null || row.asked === null) {
      unlinked += Number(row.calls);
      continue;
    }
    if (row.answered === null || row.answered === row.asked) continue;
    const byAsked = answered.get(row.connection_id) ?? new Map();
    answered.set(row.connection_id, byAsked);
    byAsked.set(row.asked, [...(byAsked.get(row.asked) ?? []), row.answered]);
  }
  return { answered, unlinked };
}

/**
 * Migrate's one carry of the snapshot's rates into the operator's own, on
 * every connection of a kind this release runs, disabled ones too, as
 * snapshotCarryFor plans it. Each carried model is `per_token` with the
 * rates, no person, and the snapshot's PRICE_VERSION in `carried_from`. A
 * model the operator set keeps its entry: the entries are read under the
 * lock every settings write takes, older images' included. Each connection
 * written gets a receipt by `price_snapshot_carry`, and the setting it
 * leaves stops a second carry, so rates an admin takes away stay away.
 */
export async function carrySnapshotModelRates(
  db: Database,
  lookup?: SnapshotLookup,
): Promise<ModelRatesCarry> {
  if (await modelRatesCarried(db)) return { outcome: "already_carried" };
  // Before the lock: no index narrows the call ledgers to the snapshot's
  // calls, and the pass over them holds no settings write back.
  const { answered, unlinked } = await snapshotAnswers(db);
  return db.transaction(async (tx): Promise<ModelRatesCarry> => {
    await lockCatalogWrites(tx);
    if (await modelRatesCarried(tx)) return { outcome: "already_carried" };
    const rows = await tx
      .select({
        id: providerConnections.id,
        definition: providerConnections.definition,
        models: providerConnections.models,
        overrides: providerConnections.billingOverrides,
      })
      .from(providerConnections)
      .orderBy(asc(providerConnections.id));
    const workspaceId = await secretOwnerWorkspace(tx);
    let connections = 0;
    let models = 0;
    let notCarried = 0;
    for (const row of rows) {
      const entry = row.definition as { kind?: unknown; billing?: unknown };
      const kind = connectionKindSchema.safeParse(entry.kind);
      // The judge's models are always priced from the tables.
      if (!kind.success || kind.data === "openai_decisions") continue;
      const plan = snapshotCarryFor(
        {
          billing: entry.billing === "none" ? "none" : undefined,
          models: row.models ?? [],
          set: new Set(Object.keys(row.overrides ?? {})),
        },
        answered.get(row.id) ?? new Map(),
        lookup,
      );
      notCarried += plan.notCarried.length;
      const carried = Object.keys(plan.rates).length;
      if (carried === 0) continue;
      const entries = sql`(SELECT jsonb_object_agg(e.key, ${overrideOf(sql`'per_token'::text`, null, sql`e.value`)} || jsonb_build_object('carried_from', ${PRICE_VERSION}::text)) FROM jsonb_each(${JSON.stringify(plan.rates)}::jsonb) AS e)`;
      await tx
        .update(providerConnections)
        .set({
          billingOverrides: sql`${providerConnections.billingOverrides} || ${entries}`,
        })
        .where(eq(providerConnections.id, row.id));
      connections += 1;
      models += carried;
      if (workspaceId === null) continue;
      await insertReceipt(
        tx,
        systemReceipt({
          id: randomUUID(),
          ownerId: workspaceId,
          actor: null,
          operation: "set_connection_model_billing",
          targetRef: {
            resource: { kind: "workspace", id: workspaceId },
            workspace_id: workspaceId,
          },
          result: {
            connection_id: row.id,
            billing: "per_token",
            rates: plan.rates,
            carried_from: PRICE_VERSION,
            by: "price_snapshot_carry",
          },
          status: "succeeded",
          requestId: null,
        }),
      );
    }
    await tx.insert(installationConfig).values({
      key: MODEL_RATES_CARRIED_KEY,
      value: { connections, models, not_carried: notCarried },
    });
    return { outcome: "carried", connections, models, notCarried, unlinked };
  });
}
