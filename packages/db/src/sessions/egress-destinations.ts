import { randomUUID } from "node:crypto";
import type {
  EgressDestinationId,
  EgressEntryMethod,
  WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type EgressDestinationRecord,
  type EgressDestinationStore,
  MANAGEMENT_ROLES,
  type Principal,
  redirectHostOverlaps,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { lockedRole, userDisplayName } from "../access-control/index.ts";
import { unarchivedAgents } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  catalogRepositories,
  egressBundleEntries,
  egressBundlePlaces,
  egressBundles,
  installationConfig,
  providerConnections,
  workspaceEgressDestinations,
  workspaces,
} from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { placedFor, plainAllow } from "./egress-bundle-match.ts";
import { insertReceipt, systemReceipt } from "./receipt-writes.ts";

// A workspace's allowed addresses, kept as bundle entries: the whole
// workspace's in its bundle "default", one agent's in "agent:<agent id>",
// each placed there alone. Every change re-reads the person's role under lock
// and writes its receipt in the same transaction.

const MANAGERS: readonly WorkspaceRole[] =
  MANAGEMENT_ROLES["workspace.manage"] ?? [];

/** Postgres's foreign key violation: the agent went between check and insert. */
const FOREIGN_KEY_VIOLATION = "23503";

/**
 * The transaction setting this store's removal sets before it takes the old
 * table's row: the old table's delete trigger reads it and leaves the other
 * bundles' entries for the address alone. The migration that made the
 * trigger names the same setting and value.
 */
export const EGRESS_DELETE_SOURCE = {
  setting: "werft.egress_delete_source",
  bundleApi: "bundle_api",
} as const;

/** The bundle that holds the rows of the whole workspace or of one agent. */
export const bundleNameOf = (agentId: string | null): string =>
  agentId === null ? "default" : `agent:${agentId}`;

type EntryInsert = typeof egressBundleEntries.$inferInsert;

/**
 * Every entry is written through here. An allow may name methods and paths,
 * which the proxy holds each request to. No API takes a block yet, and the
 * console lists none, so a block naming one is refused: nobody could see or
 * remove it.
 */
export async function insertEgressBundleEntries(
  tx: Database,
  entries: readonly EntryInsert[],
) {
  for (const entry of entries) {
    if (
      entry.kind === "block" &&
      (entry.methods != null || (entry.pathPatterns?.length ?? 0) > 0)
    ) {
      throw new Error("a block entry names no method or path yet");
    }
  }
  return tx
    .insert(egressBundleEntries)
    .values([...entries])
    .onConflictDoNothing()
    .returning({
      id: egressBundleEntries.id,
      host: egressBundleEntries.host,
      port: egressBundleEntries.port,
      network: egressBundleEntries.network,
    });
}

/** The bundle of the place, made and placed there on its first entry. */
export async function placedBundle(
  tx: Database,
  workspaceId: string,
  agentId: string | null,
): Promise<string> {
  const name = bundleNameOf(agentId);
  const [made] = await tx
    .insert(egressBundles)
    .values({ id: randomUUID(), workspaceId, name })
    .onConflictDoNothing()
    .returning({ id: egressBundles.id });
  if (made !== undefined) {
    await tx
      .insert(egressBundlePlaces)
      .values({ bundleId: made.id, workspaceId, agentId });
    return made.id;
  }
  const [found] = await tx
    .select({ id: egressBundles.id })
    .from(egressBundles)
    .where(
      and(
        eq(egressBundles.workspaceId, workspaceId),
        eq(egressBundles.name, name),
      ),
    );
  if (found === undefined) throw new Error("the bundle is not readable");
  return found.id;
}

const rowColumns = {
  id: egressBundleEntries.id,
  workspaceId: egressBundleEntries.workspaceId,
  agentId: egressBundlePlaces.agentId,
  host: egressBundleEntries.host,
  port: egressBundleEntries.port,
  // Every row read here is an allow, which the check gives a network.
  network: sql<"public" | "private">`${egressBundleEntries.network}`,
  source: egressBundleEntries.source,
  methods: egressBundleEntries.methods,
  pathPatterns: egressBundleEntries.pathPatterns,
  createdByUserId: egressBundleEntries.createdByUserId,
  createdByName: userDisplayName(sql`${egressBundleEntries.createdByUserId}`),
  createdAt: egressBundleEntries.createdAt,
};

/**
 * Every allow, narrowed to methods or paths or not: what the console lists
 * and removes, and what a check that shuts more the more it counts reads.
 */
const anyAllow = eq(egressBundleEntries.kind, "allow");

const isPlain = (row: Pick<Row, "methods" | "pathPatterns">): boolean =>
  row.methods === null && row.pathPatterns.length === 0;

/** The entries with their places, as the console's rows. */
const placedRows = (db: Database) =>
  db
    .select(rowColumns)
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    );

const rowOrder = [
  sql`${egressBundlePlaces.agentId} NULLS FIRST`,
  asc(egressBundleEntries.host),
  asc(egressBundleEntries.port),
  // The rows of one host:port, the earliest first.
  asc(egressBundleEntries.createdAt),
  asc(egressBundleEntries.id),
];

type Row = {
  id: string;
  workspaceId: string;
  agentId: string | null;
  host: string;
  port: number;
  network: "public" | "private";
  source: "console" | "env_import";
  methods: EgressEntryMethod[] | null;
  pathPatterns: string[];
  createdByUserId: string | null;
  createdByName: string | null;
  createdAt: Date;
};

const recordOf = (row: Row): EgressDestinationRecord => ({
  id: row.id as EgressDestinationId,
  workspaceId: row.workspaceId,
  agentId: row.agentId,
  host: row.host,
  port: row.port,
  network: row.network,
  source: row.source,
  methods: row.methods,
  pathPatterns: row.pathPatterns,
  createdBy:
    row.createdByUserId === null || row.createdByName === null
      ? null
      : { userId: row.createdByUserId, displayName: row.createdByName },
  createdAt: row.createdAt,
});

/**
 * The installation setting that says migrate carried EGRESS_ALLOWLIST in.
 * No installation setting reads it: an unknown key is passed over.
 */
export const EGRESS_ALLOWLIST_CARRIED_KEY = "egress_allowlist_carried";
/** The same for the API's carry of EGRESS_PRIVATE_ALLOWLIST at its start. */
export const EGRESS_PRIVATE_ALLOWLIST_CARRIED_KEY =
  "egress_private_allowlist_carried";

/** What a carry of one of the installation's forward lists did. */
export type EgressAllowlistCarry =
  | {
      outcome: "carried";
      workspaces: number;
      added: number;
      /** With a judge: each entry (its index) left out somewhere, and why. */
      refused?: readonly { entry: number; reason: string }[];
    }
  | { outcome: "already_carried" }
  | { outcome: "no_workspace" };

/**
 * Why a carry leaves an entry out of one workspace, null to carry it. Built
 * once per carry on its transaction, so it reads what the installation's
 * settings hold under the carry's lock.
 */
export type EgressCarryJudge = (
  tx: Database,
) => (
  workspaceId: string,
  entry: { host: string; port: number },
) => Promise<string | null>;

/** What both receipts say of the row: never more than its own columns. */
const receiptResult = (
  row: Pick<
    Row,
    "id" | "host" | "port" | "agentId" | "network" | "methods" | "pathPatterns"
  >,
) => ({
  destination_id: row.id,
  host: row.host,
  port: row.port,
  scope: row.agentId === null ? "workspace" : "agent",
  agent_id: row.agentId,
  network: row.network,
  private_acknowledged: row.network === "private",
  methods: row.methods,
  path_patterns: row.pathPatterns,
});

/** Whether the person is still an owner or admin, read under lock. */
export async function stillManager(
  tx: Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const role = await lockedRole(tx, workspaceId, userId);
  return role !== null && MANAGERS.includes(role);
}

async function writeReceipt(
  tx: Database,
  principal: Principal,
  operation: "allow_egress_destination" | "remove_egress_destination",
  row: Row,
): Promise<void> {
  await writeSucceededReceipt(tx, principal, {
    operation,
    resource: { kind: "workspace", id: row.workspaceId },
    workspaceId: row.workspaceId,
    result: receiptResult(row),
  });
}

function isForeignKeyViolation(error: unknown): boolean {
  for (let at: unknown = error; at instanceof Error; at = at.cause) {
    if ((at as { code?: unknown }).code === FOREIGN_KEY_VIOLATION) return true;
  }
  return false;
}

/** The installation config key the package download hosts are saved under. */
export const PACKAGES_REDIRECT_HOSTS_KEY = "packages_redirect_hosts";

/**
 * Every workspace's allowed addresses, the whole workspace's and each
 * agent's, once each: what the package download hosts are held apart from.
 * One allowed for some methods or paths only is an allowed address too.
 */
export function allowedEgressAddresses(
  db: Database,
): Promise<{ host: string; port: number }[]> {
  return db
    .selectDistinct({
      host: egressBundleEntries.host,
      port: egressBundleEntries.port,
    })
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    )
    .where(anyAllow);
}

/**
 * Each workspace's allowed addresses, public and private, the whole
 * workspace's and each agent's, once per workspace: what is judged again as
 * the console would judge it now.
 */
export function allowedEgressAddressesByWorkspace(
  db: Database,
): Promise<{ workspaceId: string; host: string; port: number }[]> {
  return db
    .selectDistinct({
      workspaceId: egressBundleEntries.workspaceId,
      host: egressBundleEntries.host,
      port: egressBundleEntries.port,
    })
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    )
    .where(anyAllow);
}

/** The saved package download hosts; none while nothing is saved. */
export async function savedRedirectHosts(tx: Database): Promise<string[]> {
  const [row] = await tx
    .select({ value: installationConfig.value })
    .from(installationConfig)
    .where(eq(installationConfig.key, PACKAGES_REDIRECT_HOSTS_KEY));
  return Array.isArray(row?.value) ? (row.value as string[]) : [];
}

/**
 * The store's `add`, on `db` or inside a caller's transaction, so a caller
 * can close what asked for the address in the same commit. Its work runs in
 * a savepoint there: an agent deleted under the insert answers
 * agent_not_found and leaves the caller's transaction usable.
 */
export async function addEgressDestination(
  db: Database,
  input: Parameters<EgressDestinationStore["add"]>[0],
): ReturnType<EgressDestinationStore["add"]> {
  const ws = input.workspaceId.toLowerCase();
  const agentId = input.agentId?.toLowerCase() ?? null;
  try {
    return await db.transaction(async (tx) => {
      // Queued with the installation settings' saves, so a package download
      // host and an allowed address saved at once never both stand.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('installation_config'))`,
      );
      if (!(await stillManager(tx, ws, input.actorUserId))) {
        return { outcome: "actor_inactive" as const };
      }
      if (
        agentId !== null &&
        !(await unarchivedAgents(tx, ws, [agentId])).has(agentId)
      ) {
        return { outcome: "agent_not_found" as const };
      }
      if (
        redirectHostOverlaps(await savedRedirectHosts(tx), [input]).length > 0
      ) {
        return { outcome: "packages_redirect_host" as const };
      }
      const bundleId = await placedBundle(tx, ws, agentId);
      const methods = input.methods ?? null;
      const pathPatterns = input.pathPatterns ?? [];
      const [inserted] = await insertEgressBundleEntries(tx, [
        {
          id: input.id,
          bundleId,
          workspaceId: ws,
          host: input.host,
          port: input.port,
          network: input.network,
          methods,
          pathPatterns,
          createdByUserId: input.actorUserId,
        },
      ]);
      // The row of the same methods and patterns, as the unique key reads it.
      const [row] = await placedRows(tx).where(
        and(
          eq(egressBundleEntries.bundleId, bundleId),
          anyAllow,
          eq(egressBundleEntries.host, input.host),
          eq(egressBundleEntries.port, input.port),
          methods === null
            ? isNull(egressBundleEntries.methods)
            : eq(egressBundleEntries.methods, methods),
          eq(egressBundleEntries.pathPatterns, pathPatterns),
        ),
      );
      if (row === undefined) throw new Error("the destination is not readable");
      if (inserted === undefined) {
        return { outcome: "existing" as const, record: recordOf(row) };
      }
      await writeReceipt(tx, input.principal, "allow_egress_destination", row);
      return { outcome: "added" as const, record: recordOf(row) };
    });
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return { outcome: "agent_not_found" as const };
    }
    throw error;
  }
}

export function createPostgresEgressDestinationStore(db: Database) {
  const store: EgressDestinationStore = {
    async list(workspaceId) {
      const rows = await placedRows(db)
        .where(
          and(
            eq(egressBundleEntries.workspaceId, workspaceId.toLowerCase()),
            anyAllow,
          ),
        )
        // The whole workspace's first, then by agent, host and port.
        .orderBy(...rowOrder);
      return rows.map(recordOf);
    },

    async listOfAgent(workspaceId, agentId) {
      const ws = workspaceId.toLowerCase();
      const agent = agentId.toLowerCase();
      if (!(await unarchivedAgents(db, ws, [agent])).has(agent)) return null;
      const rows = await placedRows(db)
        .where(
          and(
            eq(egressBundleEntries.workspaceId, ws),
            anyAllow,
            placedFor(agent),
          ),
        )
        .orderBy(...rowOrder);
      return rows.map(recordOf);
    },

    add: (input) => addEgressDestination(db, input),

    remove(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const [row] = await placedRows(tx)
          .where(
            and(
              eq(egressBundleEntries.workspaceId, ws),
              eq(egressBundleEntries.id, input.id),
              anyAllow,
            ),
          )
          .for("update", { of: egressBundleEntries });
        if (row === undefined) return { outcome: "not_found" as const };
        await tx
          .delete(egressBundleEntries)
          .where(eq(egressBundleEntries.id, row.id));
        // An older image still running reads the old table: its row of the
        // same place goes too. Named as this store's, so the old table's
        // trigger leaves the other bundles' entries for the address. The
        // old table holds whole addresses alone, so a row narrowed to
        // methods or paths has none there, and the whole address's stays.
        if (isPlain(row)) {
          await tx.execute(
            sql`SELECT set_config(${EGRESS_DELETE_SOURCE.setting}, ${EGRESS_DELETE_SOURCE.bundleApi}, true)`,
          );
          await tx
            .delete(workspaceEgressDestinations)
            .where(
              and(
                eq(workspaceEgressDestinations.workspaceId, ws),
                row.agentId === null
                  ? isNull(workspaceEgressDestinations.agentId)
                  : eq(workspaceEgressDestinations.agentId, row.agentId),
                eq(workspaceEgressDestinations.host, row.host),
                eq(workspaceEgressDestinations.port, row.port),
              ),
            );
        }
        await writeReceipt(
          tx,
          input.principal,
          "remove_egress_destination",
          row,
        );
        return { outcome: "removed" as const };
      });
    },

    async connectionEndpoints() {
      const rows = await db
        .select({
          endpoint: sql<unknown>`${providerConnections.definition} -> 'endpoint'`,
        })
        .from(providerConnections);
      return rows.flatMap(({ endpoint }) =>
        typeof endpoint === "string" ? [endpoint] : [],
      );
    },

    async repositoryUrls() {
      const rows = await db
        .select({ url: catalogRepositories.url })
        .from(catalogRepositories)
        .where(isNull(catalogRepositories.removedAt));
      return rows.map(({ url }) => url);
    },
  };
  return {
    ...store,

    /**
     * The hosts allowed to the whole workspace: what a skill's gate compares
     * a script's hosts with. A row for one agent is left out, since the
     * skill may run on any other.
     */
    async workspaceHosts(workspaceId: string): Promise<string[]> {
      const rows = await db
        .selectDistinct({ host: egressBundleEntries.host })
        .from(egressBundleEntries)
        .innerJoin(
          egressBundlePlaces,
          eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
        )
        .where(
          and(
            eq(egressBundleEntries.workspaceId, workspaceId.toLowerCase()),
            plainAllow,
            placedFor(null),
          ),
        );
      return rows.map((row) => row.host);
    },

    /**
     * Every workspace's allowed addresses, the whole workspace's and each
     * agent's, once each: what the package download hosts are held apart
     * from.
     */
    allowedAddresses: () => allowedEgressAddresses(db),

    /**
     * One carry of an installation's forward list: migrate's of
     * EGRESS_ALLOWLIST as public addresses, the API's of
     * EGRESS_PRIVATE_ALLOWLIST as private ones. Every entry, as an address
     * of the whole workspace, into every workspace there is, each with a
     * receipt by `env_import`. The setting it leaves, one per list, stops a
     * second carry, so a row an admin took away stays away. With no
     * workspace yet it leaves none, and a later start carries. Entries arrive
     * as the proxy kept them: a lower case host without brackets or a
     * trailing dot. `judge` leaves an entry out of each workspace it refuses.
     */
    carryEnvAllowlist(
      entries: readonly { host: string; port: number }[],
      network: "public" | "private" = "public",
      judge?: EgressCarryJudge,
    ): Promise<EgressAllowlistCarry> {
      if (entries.length === 0) {
        throw new Error("an empty allowlist carries nothing");
      }
      const carriedKey =
        network === "public"
          ? EGRESS_ALLOWLIST_CARRIED_KEY
          : EGRESS_PRIVATE_ALLOWLIST_CARRIED_KEY;
      return db.transaction(async (tx) => {
        // Queued with the installation settings' saves and imports.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('installation_config'))`,
        );
        const [carried] = await tx
          .select({ key: installationConfig.key })
          .from(installationConfig)
          .where(eq(installationConfig.key, carriedKey));
        if (carried !== undefined) return { outcome: "already_carried" };
        const all = await tx.select({ id: workspaces.id }).from(workspaces);
        if (all.length === 0) return { outcome: "no_workspace" };
        const refusal = judge?.(tx);
        const refused = new Map<string, { entry: number; reason: string }>();
        let added = 0;
        for (const { id: workspaceId } of all) {
          const kept: { host: string; port: number }[] = [];
          for (const [index, entry] of entries.entries()) {
            const reason = (await refusal?.(workspaceId, entry)) ?? null;
            if (reason === null) kept.push(entry);
            else refused.set(`${index}:${reason}`, { entry: index, reason });
          }
          if (kept.length === 0) continue;
          const bundleId = await placedBundle(tx, workspaceId, null);
          const inserted = await insertEgressBundleEntries(
            tx,
            kept.map((entry) => ({
              id: randomUUID(),
              bundleId,
              workspaceId,
              host: entry.host,
              port: entry.port,
              network,
              source: "env_import" as const,
            })),
          );
          for (const row of inserted.map((one) => ({
            ...one,
            agentId: null,
            network,
            methods: null,
            pathPatterns: [],
          }))) {
            await insertReceipt(
              tx,
              systemReceipt({
                id: randomUUID(),
                ownerId: workspaceId,
                requestId: null,
                operation: "allow_egress_destination",
                targetRef: {
                  resource: { kind: "workspace", id: workspaceId },
                  workspace_id: workspaceId,
                },
                status: "succeeded",
                result: { ...receiptResult(row), by: "env_import" },
              }),
            );
          }
          added += inserted.length;
        }
        await tx.insert(installationConfig).values({
          key: carriedKey,
          value: { workspaces: all.length, added },
        });
        return {
          outcome: "carried",
          workspaces: all.length,
          added,
          ...(refusal === undefined ? {} : { refused: [...refused.values()] }),
        };
      });
    },
  };
}
