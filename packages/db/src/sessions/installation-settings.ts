import {
  type CatalogProviderConfig,
  type CatalogRepositoryConfig,
  catalogProviderSchema,
  catalogRepositorySchema,
  type InstallationSettingsStore,
  type ModelBilling,
  type ModelRateBook,
  type SecretBox,
  type SecretOwnerRef,
  type StoredOwnerKind,
  storedModelBillings,
  storedModelRates,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  catalogRepositories,
  providerConnections,
  type SettingsCredentialSource,
  settingsGeneration,
  workspaces,
} from "../schema.ts";
import {
  openSecretsOf,
  secretTransaction,
  transactionWithKeys,
  writeSecretInTx,
} from "../secrets/index.ts";

const PURPOSE = "settings_credential";

type RepositoryRow = typeof catalogRepositories.$inferSelect;

function repositoryConfigOf(row: RepositoryRow): unknown {
  return {
    url: row.url,
    branch: row.branch,
    ...(row.auth === null ? {} : { auth: row.auth }),
  };
}

function ownStoredRef(
  kind: StoredOwnerKind,
  id: string,
  source: SettingsCredentialSource | null,
  auth: { stored?: string | undefined } | undefined,
): string | null | false {
  const stored = auth?.stored;
  if (stored === undefined) return source === "stored" ? false : null;
  return source === "stored" && stored === `${kind}:${id}` ? stored : false;
}

async function generationIn(tx: Database): Promise<number> {
  const [row] = await tx
    .select({ generation: settingsGeneration.generation })
    .from(settingsGeneration)
    .where(eq(settingsGeneration.id, 1));
  return row?.generation ?? 0;
}

/**
 * `settings_generation` as stored now: one row read without a lock, so it
 * waits on no settings writer and no claim.
 */
export function readSettingsGeneration(db: Database): Promise<number> {
  return generationIn(db);
}

/**
 * For a write the row triggers do not see, a stored value's: every replica
 * reads the settings again before its next provider grant. Under
 * `lockSettingsGeneration`, taken by the caller.
 */
export async function raiseSettingsGeneration(tx: Database): Promise<void> {
  await tx
    .update(settingsGeneration)
    .set({ generation: sql`${settingsGeneration.generation} + 1` })
    .where(eq(settingsGeneration.id, 1));
}

/**
 * Taken by every settings writer before it locks a settings row: each row
 * write raises the generation through its trigger, so two writers that
 * lock rows first would take the generation in opposite orders.
 */
export async function lockSettingsGeneration(tx: Database): Promise<void> {
  await tx
    .select({ id: settingsGeneration.id })
    .from(settingsGeneration)
    .for("update");
}

async function ownsStoredValue(
  tx: Database,
  owner: { kind: StoredOwnerKind; id: string },
): Promise<boolean> {
  // The installation catalog MCP is retired: no row owns an `mcp:` value.
  if (owner.kind === "mcp") return false;
  const ref = `${owner.kind}:${owner.id}`;
  const rows =
    owner.kind === "connection"
      ? await tx
          .select({ id: providerConnections.id })
          .from(providerConnections)
          .where(
            and(
              eq(providerConnections.id, owner.id),
              eq(providerConnections.credentialSource, "stored"),
              sql`${providerConnections.definition}->'auth'->>'stored' = ${ref}`,
            ),
          )
          .for("update")
      : await tx
          .select({ id: catalogRepositories.id })
          .from(catalogRepositories)
          .where(
            and(
              eq(catalogRepositories.id, owner.id),
              eq(catalogRepositories.credentialSource, "stored"),
              sql`${catalogRepositories.auth}->>'stored' = ${ref}`,
            ),
          )
          .for("update");
  return rows.length > 0;
}

/** Installation-owned secrets are kept under the oldest workspace. */
export async function secretOwnerWorkspace(
  tx: Database,
): Promise<string | null> {
  const [workspace] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .orderBy(asc(workspaces.createdAt), asc(workspaces.id))
    .limit(1);
  return workspace?.id ?? null;
}

/**
 * A repository row's network, for what grants read. A value a later image
 * wrote in another spelling says nothing.
 */
export function repositoryNetworkOf(row: { network: string | null }): {
  network?: "public" | "private";
} {
  return row.network === "public" || row.network === "private"
    ? { network: row.network }
    : {};
}

const nameKey = ({ owner, name }: { owner: string; name: string }) =>
  `${owner}/${name}`.toLowerCase();

/**
 * By id, the number of each repository with a credential of its own that has
 * none yet: the one the console App's first repository of its name has, of
 * those not removed before it was registered. Once any such repository of that
 * name is numbered, the others ask GitHub: one was registered again, for what
 * has the name now.
 */
async function numbersByName(tx: Database): Promise<Map<string, number>> {
  const rows = await tx
    .select({
      id: catalogRepositories.id,
      url: catalogRepositories.url,
      owner: catalogRepositories.owner,
      name: catalogRepositories.name,
      authKind: catalogRepositories.authKind,
      githubId: catalogRepositories.githubRepositoryId,
      createdAt: catalogRepositories.createdAt,
      removedAt: catalogRepositories.removedAt,
    })
    .from(catalogRepositories)
    .orderBy(asc(catalogRepositories.createdAt));
  const own = rows.filter(
    (row) =>
      row.authKind !== "github_app" &&
      URL.parse(row.url)?.host === "github.com",
  );
  const numbered = new Set(
    own.filter((row) => row.githubId !== null).map(nameKey),
  );
  return new Map(
    own.flatMap((row) => {
      const githubId = rows.find(
        (one) =>
          one.authKind === "github_app" &&
          one.githubId !== null &&
          nameKey(one) === nameKey(row) &&
          (one.removedAt === null || one.removedAt > row.createdAt),
      )?.githubId;
      return githubId == null ||
        row.githubId !== null ||
        row.removedAt !== null ||
        numbered.has(nameKey(row))
        ? []
        : [[row.id, githubId] as const];
    }),
  );
}

/**
 * Writes those numbers on the repositories' own rows. Before every write that
 * changes which repository the console App's row of a name is, or adds or
 * removes a row, so that none changes a number once known.
 */
export async function keepNumbersByName(tx: Database): Promise<void> {
  for (const [id, githubId] of await numbersByName(tx)) {
    await tx
      .update(catalogRepositories)
      .set({ githubRepositoryId: githubId })
      .where(eq(catalogRepositories.id, id));
  }
}

export function createPostgresInstallationSettingsStore(
  db: Database,
  /** Null when the secret store is off: no stored value is read or set. */
  box: SecretBox | null,
): InstallationSettingsStore {
  return {
    read(options) {
      return transactionWithKeys(
        db,
        options?.openStored ? box : null,
        async (tx, keys) => {
          // First: a row read below is never older than this generation.
          const generation = await generationIn(tx);
          const invalid: string[] = [];
          const refs: string[] = [];
          const connections: Array<{
            id: string;
            provider: CatalogProviderConfig;
            models: string[];
            network?: "public" | "private";
            billingOverrides: Record<string, ModelBilling>;
            modelRates: ModelRateBook;
          }> = [];
          for (const row of await tx
            .select()
            .from(providerConnections)
            .where(isNull(providerConnections.disabledAt))
            .orderBy(asc(providerConnections.id))) {
            const parsed = catalogProviderSchema.safeParse(row.definition);
            const ref = parsed.success
              ? ownStoredRef(
                  "connection",
                  row.id,
                  row.credentialSource,
                  parsed.data.auth,
                )
              : false;
            if (!parsed.success || ref === false) {
              invalid.push(`connection:${row.id}`);
              continue;
            }
            if (ref !== null) refs.push(ref);
            // A list a later image wrote in another shape offers nothing.
            const models = Array.isArray(row.models)
              ? row.models.filter(
                  (model): model is string =>
                    typeof model === "string" && model !== "",
                )
              : [];
            connections.push({
              id: row.id,
              provider: parsed.data,
              models,
              // A value a later image wrote in another spelling says nothing.
              ...(row.network === "public" || row.network === "private"
                ? { network: row.network }
                : {}),
              billingOverrides: storedModelBillings(row.billingOverrides),
              modelRates: storedModelRates(row.billingOverrides),
            });
          }
          const repositories: Array<{
            id: string;
            repository: CatalogRepositoryConfig;
            network?: "public" | "private";
            githubId?: number;
          }> = [];
          const byName = await numbersByName(tx);
          for (const row of await tx
            .select()
            .from(catalogRepositories)
            .where(
              and(
                isNull(catalogRepositories.removedAt),
                ne(catalogRepositories.authKind, "github_app"),
              ),
            )
            .orderBy(asc(catalogRepositories.id))) {
            const parsed = catalogRepositorySchema.safeParse(
              repositoryConfigOf(row),
            );
            const ref = parsed.success
              ? ownStoredRef(
                  "repository",
                  row.id,
                  row.credentialSource,
                  parsed.data.auth,
                )
              : false;
            if (!parsed.success || ref === false) {
              invalid.push(`repository:${row.id}`);
              continue;
            }
            if (ref !== null) refs.push(ref);
            const githubId = row.githubRepositoryId ?? byName.get(row.id);
            repositories.push({
              id: row.id,
              repository: parsed.data,
              ...repositoryNetworkOf(row),
              ...(githubId === undefined ? {} : { githubId }),
            });
          }
          // `mcp_servers` is not read: the installation catalog MCP is
          // retired (0304), and its values are never opened.
          let stored = new Map<string, string>();
          const notOpened = new Set<string>();
          if (keys !== null && refs.length > 0) {
            const workspaceId = await secretOwnerWorkspace(tx);
            if (workspaceId !== null) {
              stored = await openSecretsOf(
                tx,
                keys,
                workspaceId,
                PURPOSE,
                refs as SecretOwnerRef[],
                notOpened,
              );
            }
          }
          return {
            generation,
            connections,
            repositories,
            stored,
            notOpened,
            invalid,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    putStoredValue(owner, value, updatedBy) {
      if (box === null) {
        return Promise.reject(
          new Error("the secret store is off: no value can be stored"),
        );
      }
      return secretTransaction(db, box, async (tx, keys) => {
        await lockSettingsGeneration(tx);
        // A value is bound to the destination of the row it names; with no
        // such row, a row made later on that id would take it.
        if (!(await ownsStoredValue(tx, owner))) {
          throw new Error(
            `${owner.kind}:${owner.id} is no settings row that stores its own value`,
          );
        }
        const workspaceId = await secretOwnerWorkspace(tx);
        if (workspaceId === null) {
          throw new Error("no workspace yet to keep a stored value under");
        }
        const changed = await writeSecretInTx(
          tx,
          keys,
          { workspaceId, owner, purpose: PURPOSE },
          value,
          updatedBy,
        );
        if (changed) await raiseSettingsGeneration(tx);
      });
    },
  };
}
