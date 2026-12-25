import { randomUUID } from "node:crypto";
import {
  GITHUB_CEILING_DEFAULT,
  GITHUB_SETTINGS,
  type GitHubCeiling,
  type GitHubPackagesAllowEntry,
  type RepositoryCeiling,
} from "@werft-ai/contracts";
import {
  type CatalogRepositoryConfig,
  credentialSourceOf,
  receiptActorOf,
  repositoryAuthKindOf,
  repositoryNameOf,
  type SettingListSection,
  type SettingValueSection,
  settingsStale,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { requestAuditOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  catalogRepositories,
  githubPackagesSettings,
  githubWorkspaceSettings,
} from "../schema.ts";
import { sealedLast4 } from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { createPostgresGitHubPackagesStore } from "./github-packages.ts";
import { createPostgresGitHubSettingsStore } from "./github-settings.ts";

// The repository list as the settings file moves it, and every write of its
// rows a settings screen makes: only this folder writes the table.

export type RepositoryRow = typeof catalogRepositories.$inferSelect;

/** The row as its settings entry: what the file would have spelled. */
export function repositoryEntryOf(row: RepositoryRow): unknown {
  const auth =
    row.authKind === "github_app" ? { kind: "github_app" } : row.auth;
  return {
    url: row.url,
    branch: row.branch,
    ...(auth === null ? {} : { auth }),
  };
}

/** Every row, removed ones too: an id is never used again. */
export async function repositoryRowsIn(tx: Database): Promise<RepositoryRow[]> {
  return tx.select().from(catalogRepositories);
}

export async function insertRepositoryRow(
  tx: Database,
  add: { id: string; entry: CatalogRepositoryConfig },
  kept: {
    createdBy: string | null;
    origin: "import" | "console";
    network: "public" | "private" | null;
  },
): Promise<void> {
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
    auth: own ? (add.entry.auth as Record<string, unknown> | undefined) : null,
    credentialSource: own ? credentialSourceOf(add.entry) : null,
    // The console App's rows hold no GitHub id until a pick fills it, which
    // the table takes from a seeded row only.
    source: authKind === "github_app" ? "seed" : kept.origin,
    createdBy: kept.createdBy,
    updatedBy: kept.createdBy,
    network: kept.network,
  });
}

/** An added repository as its receipt tells it. */
export function repositoryAuditOf(add: {
  id: string;
  entry: CatalogRepositoryConfig;
}): Record<string, unknown> {
  const { owner, name } = repositoryNameOf(add.entry);
  return {
    repository_id: add.id,
    repository: `${owner}/${name}`,
    // A row of this document has no GitHub id until a pick fills it.
    github_repository_id: null,
    url: add.entry.url,
    branch: add.entry.branch,
    auth_kind: repositoryAuthKindOf(add.entry),
    credential_source: credentialSourceOf(add.entry),
    source: "settings_document",
  };
}

export async function removeRepositoryRow(
  tx: Database,
  id: string,
  removedBy: string,
): Promise<void> {
  const at = sql`now()`;
  await tx
    .update(catalogRepositories)
    .set({ removedAt: at, removedBy, updatedBy: removedBy, updatedAt: at })
    .where(eq(catalogRepositories.id, id));
}

/** Every repository not removed whose network is not written yet. */
export async function unjudgedRepositories(
  db: Database,
): Promise<Array<{ id: string; url: string }>> {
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
}

/** The row's URL when it was held to `private` now; only one with no network yet is. */
export async function holdRepositoryPrivate(
  tx: Database,
  id: string,
): Promise<string | undefined> {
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
  return row?.url;
}

export const repositoriesSection: SettingListSection<Database> = {
  list: "repositories",
  async read(tx) {
    const sealed = await sealedLast4(tx, "repository");
    const rows = (await repositoryRowsIn(tx)).map((row) => {
      const last4 = sealed.get(row.id);
      sealed.delete(row.id);
      const entry = repositoryEntryOf(row) as CatalogRepositoryConfig;
      return {
        id: row.id,
        entry,
        active: row.removedAt === null,
        need:
          credentialSourceOf(entry) === "stored" && last4 === undefined
            ? ("private_key" as const)
            : null,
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
    for (const { id, entry, network = null } of adds) {
      const add = { id, entry: entry as CatalogRepositoryConfig };
      await insertRepositoryRow(tx, add, {
        createdBy: userId,
        origin: "import",
        network,
      });
      receipts.push(
        await writeSucceededReceipt(tx, principal, {
          operation: "import_repository",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            ...repositoryAuditOf(add),
            ...(network === null ? {} : { network }),
          },
        }),
      );
    }
    return receipts;
  },
};

const FEATURES: string = GITHUB_SETTINGS.github_ceiling.id;
const REPOSITORIES: string = GITHUB_SETTINGS.github_repository_ceiling.id;
const PACKAGES: string = GITHUB_SETTINGS.github_packages_allowlist.id;

const ceilingRow = async (tx: Database, workspaceId: string) =>
  (
    await tx
      .select({
        ceiling: githubWorkspaceSettings.ceiling,
        repositoryCeiling: githubWorkspaceSettings.repositoryCeiling,
        revision: githubWorkspaceSettings.revision,
      })
      .from(githubWorkspaceSettings)
      .where(eq(githubWorkspaceSettings.workspaceId, workspaceId))
  )[0];

export const githubCeilingSection: SettingValueSection<Database> = {
  values: [FEATURES, REPOSITORIES],
  async read(tx, workspaceId) {
    const row = await ceilingRow(tx, workspaceId);
    return new Map(
      row === undefined
        ? []
        : [
            [FEATURES, row.ceiling],
            [REPOSITORIES, row.repositoryCeiling],
          ],
    );
  },
  async write(tx, actor, values) {
    const row = await ceilingRow(tx, actor.workspaceId);
    const audit = requestAuditOf(actor);
    const by = receiptActorOf(actor.principal);
    if (by === null) throw settingsStale();
    const saved = await createPostgresGitHubSettingsStore(tx).putCeiling({
      workspaceId: actor.workspaceId,
      ceiling: (values.get(FEATURES) ??
        row?.ceiling ??
        GITHUB_CEILING_DEFAULT) as GitHubCeiling,
      ...(values.has(REPOSITORIES)
        ? {
            repositoryCeiling: values.get(REPOSITORIES) as RepositoryCeiling,
          }
        : {}),
      revision: row?.revision ?? 0,
      updatedBy: actor.userId,
      actor: by,
      requestId: audit.requestId,
      receiptId: audit.receiptId,
    });
    if (saved.outcome !== "stored") throw settingsStale();
    return [audit.receiptId];
  },
};

const packagesRow = async (tx: Database, workspaceId: string) =>
  (
    await tx
      .select({
        allowlist: githubPackagesSettings.allowlist,
        revision: githubPackagesSettings.revision,
      })
      .from(githubPackagesSettings)
      .where(eq(githubPackagesSettings.workspaceId, workspaceId))
  )[0];

export const githubPackagesSection: SettingValueSection<Database> = {
  values: [PACKAGES],
  async read(tx, workspaceId) {
    const row = await packagesRow(tx, workspaceId);
    return new Map(row === undefined ? [] : [[PACKAGES, row.allowlist]]);
  },
  async write(tx, { principal, workspaceId }, values) {
    const receiptId = randomUUID();
    // The token is not touched, so no key opens it.
    const saved = await createPostgresGitHubPackagesStore(
      tx,
      null,
    ).putAllowlist({
      workspaceId,
      allowlist: values.get(PACKAGES) as GitHubPackagesAllowEntry[],
      revision: (await packagesRow(tx, workspaceId))?.revision ?? 0,
      audit: { principal, receiptId },
    });
    if (saved.outcome !== "stored") throw settingsStale();
    return [receiptId];
  },
};
