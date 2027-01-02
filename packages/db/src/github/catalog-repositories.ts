import { randomUUID } from "node:crypto";
import type { ReceiptActor } from "@werft-ai/contracts";
import type {
  CatalogRepositoryRow,
  CatalogRepositoryStore,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  notExists,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  holdsRight,
  lockedRole,
  lockManager,
} from "../access-control/index.ts";
import { agentsByUse, agentsNamedTo, usingAgent } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  catalogRepositories,
  sessions,
} from "../schema.ts";
import {
  insertPrincipalReceipt,
  lockSettingsGeneration,
  repositoryNetworkOf,
} from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { keepNumbersByName, removeRepositoryRow } from "./setting-section.ts";

type Row = typeof catalogRepositories.$inferSelect;

function rowOf(row: Row): CatalogRepositoryRow {
  return {
    id: row.id,
    github_repository_id: row.githubRepositoryId,
    owner: row.owner,
    name: row.name,
    url: row.url,
    branch: row.branch,
    source:
      row.source === "seed" || row.source === "selection"
        ? row.source
        : "console",
    version: row.version,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

// As `newSessionGitHubPolicy` and `startRepositoryOf` choose: the row the
// GitHub tab saves, or, of an agent with none, its release's.
const unsaved = sql`${agentGitHubSettings.agentId} IS NULL`;
const agentGitHub = sql`(CASE WHEN ${unsaved} THEN ${agentReleases.policyPins} -> 'github' ELSE jsonb_build_object('repositories', ${agentGitHubSettings.repositories}, 'features', ${agentGitHubSettings.features}) END)`;
const agentRepositoryIds = sql`LATERAL (SELECT jsonb_array_elements_text(coalesce(${agentGitHub} -> 'repositories', '[]'::jsonb)) UNION SELECT ${agentReleases.repositoryId} WHERE ${agentReleases.repositoryId} IS NOT NULL AND ${unsaved}) AS ids(id)`;

/** What agents with GitHub on use, rows of (workspace_id, agent_id, repository_id). */
export const repositoriesOfAgents: SQL = sql`
  SELECT ${agents.workspaceId}, ${agents.id} AS agent_id, ids.id AS repository_id
  FROM ${agents}
  JOIN ${agentReleases} ON ${agentReleases.id} = ${agents.activeReleaseId}
  LEFT JOIN ${agentGitHubSettings} ON ${agentGitHubSettings.agentId} = ${agents.id}
  JOIN ${agentRepositoryIds} ON true
  WHERE ${agents.githubEnabled} AND ${notDeleted(agents)}`;

/** The same whichever agent it is, rows of (workspace_id, repository_id). */
export const agentRepositories: SQL = sql`
  SELECT workspace_id, repository_id FROM (${repositoriesOfAgents}) used`;

const githubAppRows = eq(catalogRepositories.authKind, "github_app");

// The import and every console write take it, so an id is decided by one
// writer at a time. A transaction that also locks an agent, an App or the
// workspace's settings takes this first.
export const lockCatalogWrites = async (tx: Database) => {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('catalog-repositories'))`,
  );
  await lockSettingsGeneration(tx);
};

async function receipt(
  tx: Database,
  input: {
    workspaceId: string;
    actor: ReceiptActor;
    requestId: string | null;
    receiptId?: string;
    operation:
      | "resolve_repository"
      | "set_repository_branch"
      | "import_repository";
    result: Record<string, unknown>;
  },
) {
  await insertPrincipalReceipt(tx, input, {
    id: input.receiptId ?? randomUUID(),
    ownerId: input.workspaceId,
    actor: input.actor,
    operation: input.operation,
    targetRef: {
      resource: { kind: "workspace", id: input.workspaceId },
      workspace_id: input.workspaceId,
    },
    result: input.result,
    status: "succeeded",
  });
}

const auditOf = (row: CatalogRepositoryRow) => ({
  repository_id: row.id,
  repository: `${row.owner}/${row.name}`,
  github_repository_id: row.github_repository_id,
  full_name: `${row.owner}/${row.name}`,
  url: row.url,
  branch: row.branch,
});

type ResolveInput = Parameters<CatalogRepositoryStore["resolve"]>[0];
type ResolveResult = ReturnType<CatalogRepositoryStore["resolve"]>;

/**
 * Ties the console App's repository of that name to GitHub's number of it,
 * unless it is tied already or another row holds the number.
 */
export async function numberRepository(
  db: Database,
  found: { owner: string; name: string; githubId: number },
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockCatalogWrites(tx);
    const [row] = await tx
      .select({ id: catalogRepositories.id })
      .from(catalogRepositories)
      .where(
        and(
          isNull(catalogRepositories.removedAt),
          githubAppRows,
          isNull(catalogRepositories.githubRepositoryId),
          named(found),
          notExists(holding(tx, found.githubId)),
        ),
      );
    if (row === undefined) return;
    await tx
      .update(catalogRepositories)
      .set({ githubRepositoryId: found.githubId })
      .where(eq(catalogRepositories.id, row.id));
  });
}

/**
 * The same for a repository with an App of its own, by its id here. It keeps
 * the number whatever becomes of the console App's row of that repository.
 */
export async function numberOwnAppRepository(
  db: Database,
  found: { id: string; githubId: number },
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockCatalogWrites(tx);
    await keepNumbersByName(tx);
    await tx
      .update(catalogRepositories)
      .set({ githubRepositoryId: found.githubId })
      .where(
        and(
          eq(catalogRepositories.id, found.id),
          isNull(catalogRepositories.removedAt),
          eq(catalogRepositories.authKind, "github_app_explicit"),
          isNull(catalogRepositories.githubRepositoryId),
        ),
      );
  });
}

/**
 * Keeps the numbers known by name from the first start on: whatever another
 * release does to the names after that, each repository stays the one it is.
 */
export const keepRepositoryNumbers = (db: Database): Promise<number> =>
  db.transaction(async (tx) => {
    await lockCatalogWrites(tx);
    return keepNumbersByName(tx);
  });

const named = (repository: { owner: string; name: string }) =>
  sql`lower(${catalogRepositories.owner}) = lower(${repository.owner}) AND lower(${catalogRepositories.name}) = lower(${repository.name})`;

/** GitHub renamed the row's repository: the row takes the name it has now. */
async function renameRow(
  tx: Database,
  row: Row,
  now: { owner: string; name: string; url: string },
  userId: string,
): Promise<Row> {
  await keepNumbersByName(tx);
  const [renamed] = await tx
    .update(catalogRepositories)
    .set({
      owner: now.owner,
      name: now.name,
      url: now.url,
      // A network judged for one git host says nothing of another.
      ...(URL.parse(row.url)?.host === URL.parse(now.url)?.host
        ? {}
        : { network: null }),
      version: sql`${catalogRepositories.version} + 1`,
      updatedAt: sql`now()`,
      updatedBy: userId,
    })
    .where(eq(catalogRepositories.id, row.id))
    .returning();
  if (!renamed) throw new Error("catalog repository update returned no row");
  return renamed;
}

const holding = (tx: Database, githubId: number) =>
  tx
    .select({ id: catalogRepositories.id })
    .from(catalogRepositories)
    .where(
      and(
        isNull(catalogRepositories.removedAt),
        githubAppRows,
        eq(catalogRepositories.githubRepositoryId, githubId),
      ),
    );

/**
 * Takes the names off the rows, for each to take the one GitHub has for it:
 * two that swapped names never hold one name at once.
 */
async function freeNames(tx: Database, rows: readonly Row[]): Promise<void> {
  for (const row of rows) {
    await tx
      .update(catalogRepositories)
      .set({ owner: "", name: String(row.githubRepositoryId) })
      .where(eq(catalogRepositories.id, row.id));
  }
}

export type PostgresCatalogRepositoryStore = CatalogRepositoryStore & {
  resolve(input: ResolveInput, joined?: Database): ResolveResult;
};

export function createPostgresCatalogRepositoryStore(
  db: Database,
): PostgresCatalogRepositoryStore {
  const listActive = async () => {
    const rows = await db
      .select()
      .from(catalogRepositories)
      .where(and(isNull(catalogRepositories.removedAt), githubAppRows))
      .orderBy(asc(catalogRepositories.id));
    return rows.map(rowOf);
  };
  return {
    listActive,

    async listAgentChoosable() {
      const rows = await db
        .select()
        .from(catalogRepositories)
        .where(
          and(
            isNull(catalogRepositories.removedAt),
            inArray(catalogRepositories.authKind, [
              "github_app",
              "github_app_explicit",
            ]),
          ),
        )
        .orderBy(desc(githubAppRows), asc(catalogRepositories.id));
      return rows.map(rowOf);
    },

    // One snapshot: an import committing between two reads would otherwise
    // read as "filled, with no rows".
    readCatalog() {
      return db.transaction(
        async (tx) => {
          const rows = await tx
            .select()
            .from(catalogRepositories)
            .where(githubAppRows)
            .orderBy(asc(catalogRepositories.id));
          if (rows.length === 0) return null;
          // The network only here: what grants read, not what the console
          // lists.
          return rows
            .filter((row) => row.removedAt === null)
            .map((row) => ({ ...rowOf(row), ...repositoryNetworkOf(row) }));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    resolve(input: ResolveInput, joined?: Database) {
      // Under the lock, so two first picks of one repository get one row
      // and two repositories never take the same id. `joined` is a caller's
      // transaction that this one then belongs to; its locks must already
      // follow `lockCatalogWrites` first.
      const run = async (tx: Database) => {
        await lockCatalogWrites(tx);
        // A demotion or a managing-team change committed after the policy's
        // decision on the agent wins.
        const role = await lockedRole(tx, input.workspaceId, input.userId);
        if (role === null) return { outcome: "actor_inactive" as const };
        if (
          !(await holdsRight(tx, input.workspaceId, input.userId, {
            role,
            action: "agent.manage",
            agentId: input.agentId.toLowerCase(),
          }))
        ) {
          return { outcome: "outranked" as const };
        }
        const active = and(
          isNull(catalogRepositories.removedAt),
          githubAppRows,
        );
        const [byId] = await tx
          .select()
          .from(catalogRepositories)
          .where(
            and(
              active,
              eq(
                catalogRepositories.githubRepositoryId,
                input.githubRepositoryId,
              ),
            ),
          );
        const [byName] = await tx
          .select()
          .from(catalogRepositories)
          .where(and(active, named(input)));
        // Another row holds the name: one of another GitHub repository (the
        // one that had it was renamed or deleted), or one never tied to an id
        // beside this repository's own row.
        const holder =
          byName !== undefined &&
          (byId === undefined
            ? byName.githubRepositoryId !== null
            : byName.id !== byId.id)
            ? byName
            : undefined;
        let alsoRenamed: { repository_id: string; renamed_to: string }[] = [];
        if (holder !== undefined) {
          if (input.replaces?.id !== holder.id) {
            return { outcome: "name_held" as const, id: holder.id };
          }
          const { now, next = [] } = input.replaces;
          if (now === null) {
            await removeRepositoryRow(tx, holder.id, input.userId);
          } else {
            const following = [];
            for (const { id, now } of next) {
              const [row] = await tx
                .select()
                .from(catalogRepositories)
                .where(and(active, eq(catalogRepositories.id, id)));
              if (row !== undefined) following.push({ row, now });
            }
            const renames = [{ row: holder, now }, ...following];
            const moving = [
              ...renames.map(({ row }) => row),
              ...(byId === undefined ? [] : [byId]),
            ];
            for (const { now } of renames) {
              const [other] = await tx
                .select({ id: catalogRepositories.id })
                .from(catalogRepositories)
                .where(
                  and(
                    active,
                    named(now),
                    notInArray(
                      catalogRepositories.id,
                      moving.map(({ id }) => id),
                    ),
                  ),
                );
              if (other !== undefined) {
                return { outcome: "name_held" as const, id: other.id };
              }
            }
            await keepNumbersByName(tx);
            await freeNames(tx, moving);
            for (const { row, now } of renames) {
              await renameRow(tx, row, now, input.userId);
            }
            alsoRenamed = following.map(({ row, now }) => ({
              repository_id: row.id,
              renamed_to: `${now.owner}/${now.name}`,
            }));
          }
        }
        const removed =
          holder !== undefined && input.replaces?.now === null
            ? { removed: holder.id }
            : {};
        const replaced =
          holder === undefined
            ? {}
            : {
                replaced_repository_id: holder.id,
                replaced_github_repository_id: holder.githubRepositoryId,
                replaced_renamed_to: input.replaces?.now
                  ? `${input.replaces.now.owner}/${input.replaces.now.name}`
                  : null,
                ...(alsoRenamed.length === 0
                  ? {}
                  : { also_renamed: alsoRenamed }),
              };
        const own = holder === undefined ? byName : undefined;
        if (byId) {
          if (own !== undefined) {
            return {
              outcome: "resolved" as const,
              repository: rowOf(byId),
              created: false,
              changed: false,
            };
          }
          // Renamed on GitHub: the row follows, so sessions clone the new URL.
          const repository = rowOf(
            await renameRow(tx, byId, input, input.userId),
          );
          await receipt(tx, {
            workspaceId: input.workspaceId,
            actor: input.actor,
            requestId: input.requestId,
            receiptId: input.receiptId,
            operation: "resolve_repository",
            result: {
              ...auditOf(repository),
              previous_full_name: `${byId.owner}/${byId.name}`,
              ...replaced,
            },
          });
          return {
            outcome: "resolved" as const,
            repository,
            created: false,
            changed: true,
            ...removed,
          };
        }
        if (own) {
          const [filled] = await tx
            .update(catalogRepositories)
            .set({ githubRepositoryId: input.githubRepositoryId })
            .where(eq(catalogRepositories.id, own.id))
            .returning();
          if (!filled)
            throw new Error("catalog repository update returned no row");
          return {
            outcome: "resolved" as const,
            repository: rowOf(filled),
            created: false,
            changed: false,
          };
        }
        // Removed rows keep their id: none is ever handed out twice.
        const taken = new Set(
          (
            await tx
              .select({ id: catalogRepositories.id })
              .from(catalogRepositories)
          ).map((row) => row.id),
        );
        let id = input.base;
        for (let n = 2; taken.has(id); n += 1) {
          id = `${input.base}-${n}`;
        }
        const [row] = await tx
          .insert(catalogRepositories)
          .values({
            id,
            githubRepositoryId: input.githubRepositoryId,
            owner: input.owner,
            name: input.name,
            url: input.url,
            branch: input.branch,
            source: "selection",
            createdBy: input.userId,
            updatedBy: input.userId,
          })
          .returning();
        if (!row) throw new Error("catalog repository insert returned no row");
        const repository = rowOf(row);
        await receipt(tx, {
          workspaceId: input.workspaceId,
          actor: input.actor,
          requestId: input.requestId,
          receiptId: input.receiptId,
          operation: "resolve_repository",
          result: { ...auditOf(repository), ...replaced },
        });
        return {
          outcome: "resolved" as const,
          repository,
          created: true,
          changed: true,
          ...removed,
        };
      };
      return joined === undefined ? db.transaction(run) : run(joined);
    },

    async agentsUsing(workspaceId, userId) {
      const rows = await db
        .select({
          use: sql<string>`ids.id`,
          agent: usingAgent,
          reviewing: sql<boolean>`${agentGitHub} #>> '{features,review}' IS NOT DISTINCT FROM 'true'`,
        })
        .from(agents)
        .innerJoin(agentReleases, eq(agentReleases.id, agents.activeReleaseId))
        .leftJoin(
          agentGitHubSettings,
          eq(agentGitHubSettings.agentId, agents.id),
        )
        .innerJoin(agentRepositoryIds, sql`true`)
        .where(
          and(
            agentsNamedTo(db, workspaceId, userId),
            eq(agents.githubEnabled, true),
          ),
        )
        .orderBy(asc(agents.name), asc(agents.id));
      const reviewers = agentsByUse(rows.filter((row) => row.reviewing));
      return new Map(
        [...agentsByUse(rows)].map(([id, author]) => [
          id,
          { author, reviewer: reviewers.get(id) ?? [] },
        ]),
      );
    },

    async lastUses(workspaceId) {
      const rows = await db
        .select({
          id: sql<string>`ids.id`,
          at: sql<Date>`max(${sessions.createdAt})`.mapWith(sessions.createdAt),
        })
        .from(sessions)
        .innerJoin(
          sql`LATERAL unnest(${sessions.attachedRepositoryIds} || ${sessions.repositoryId}) AS ids(id)`,
          sql`ids.id IS NOT NULL`,
        )
        .where(eq(sessions.ownerId, workspaceId))
        .groupBy(sql`ids.id`);
      return new Map(rows.map((row) => [row.id, row.at]));
    },

    setBranch(input) {
      return db.transaction(async (tx) => {
        await lockCatalogWrites(tx);
        // A demotion or disable committed after the policy's check wins.
        if (!(await lockManager(tx, input.workspaceId, input.userId))) {
          return { outcome: "actor_inactive" as const };
        }
        const [held] = await tx
          .select()
          .from(catalogRepositories)
          .where(
            and(
              eq(catalogRepositories.id, input.id),
              isNull(catalogRepositories.removedAt),
              githubAppRows,
            ),
          )
          .limit(1);
        if (!held) return { outcome: "not_found" as const };
        if (held.version !== input.version) {
          return { outcome: "revision_conflict" as const };
        }
        const [row] = await tx
          .update(catalogRepositories)
          .set({
            branch: input.branch,
            version: held.version + 1,
            updatedBy: input.userId,
            updatedAt: sql`now()`,
          })
          .where(eq(catalogRepositories.id, input.id))
          .returning();
        if (!row) throw new Error("catalog repository update returned no row");
        const repository = rowOf(row);
        await receipt(tx, {
          workspaceId: input.workspaceId,
          actor: input.actor,
          requestId: input.requestId,
          receiptId: input.receiptId,
          operation: "set_repository_branch",
          result: {
            ...auditOf(repository),
            before: held.branch,
            version: repository.version,
          },
        });
        return { outcome: "stored" as const, repository };
      });
    },
  };
}
