import { randomUUID } from "node:crypto";
import {
  type AgentOwnConnections,
  ALLOWED_BY_PUBLIC_WEB_READ,
  type EgressDestinationId,
  type EgressEntryMethod,
} from "@werft-ai/contracts";
import {
  type EgressDestinationRecord,
  type EgressDestinationStore,
  egressHostsOpening,
  type Principal,
  redirectHostOverlaps,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  lockManager,
  presentTeamSince,
  userDisplayName,
} from "../access-control/index.ts";
import { unarchivedAgents } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  catalogRepositories,
  egressAccesses,
  egressBundleEntries,
  egressBundlePlaces,
  egressBundles,
  installationConfig,
  providerConnections,
} from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { placedFor, plainAllow } from "./egress-bundle-match.ts";
import { lockInstallationConfig } from "./installation-config-lock.ts";

// A workspace's allowed addresses, kept as bundle entries: the whole
// workspace's in its bundle "default", one agent's in "agent:<agent id>",
// each placed there alone. Every change re-reads the person's role under lock
// and writes its receipt in the same transaction.

/** Postgres's foreign key violation: the agent went between check and insert. */
const FOREIGN_KEY_VIOLATION = "23503";

/** The bundle that holds the rows of the whole workspace or of one agent. */
export const bundleNameOf = (agentId: string | null): string =>
  agentId === null ? "default" : `agent:${agentId}`;

type EntryInsert = typeof egressBundleEntries.$inferInsert;

/**
 * Every entry is written through here. An allow may name methods and paths,
 * which the proxy holds each request to. A block names the whole address: the
 * API takes none narrowed and the console could not show one, so it is
 * refused here too.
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

// Made as it is read: `userDisplayName` is not there yet as modules load.
const rowColumns = () => ({
  id: egressBundleEntries.id,
  workspaceId: egressBundleEntries.workspaceId,
  agentId: egressBundlePlaces.agentId,
  host: egressBundleEntries.host,
  port: egressBundleEntries.port,
  kind: egressBundleEntries.kind,
  network: egressBundleEntries.network,
  source: egressBundleEntries.source,
  methods: egressBundleEntries.methods,
  pathPatterns: egressBundleEntries.pathPatterns,
  createdByUserId: egressBundleEntries.createdByUserId,
  createdByName: userDisplayName(sql`${egressBundleEntries.createdByUserId}`),
  createdAt: egressBundleEntries.createdAt,
});

/**
 * Every allow, narrowed to methods or paths or not: what the console lists
 * and removes, and what a check that shuts more the more it counts reads.
 */
const anyAllow = eq(egressBundleEntries.kind, "allow");

/** The entries with their places, as the console's rows. */
const placedRows = (db: Database) =>
  db
    .select(rowColumns())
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
  kind: "allow" | "block";
  network: "public" | "private" | null;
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
  kind: row.kind,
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

/** What both receipts say of the row: never more than its own columns. */
const receiptResult = (
  row: Pick<
    Row,
    | "id"
    | "host"
    | "port"
    | "agentId"
    | "kind"
    | "network"
    | "methods"
    | "pathPatterns"
  >,
) => ({
  ...(row.kind === "block" ? { kind: row.kind } : {}),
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

async function writeReceipt(
  tx: Database,
  principal: Principal,
  operation: "allow_egress_destination" | "remove_egress_destination",
  row: Row,
  { preset, receiptId }: { preset?: string; receiptId?: string } = {},
): Promise<void> {
  await writeSucceededReceipt(tx, principal, {
    ...(receiptId === undefined ? {} : { id: receiptId }),
    operation,
    resource: { kind: "workspace", id: row.workspaceId },
    workspaceId: row.workspaceId,
    result: {
      ...receiptResult(row),
      ...(preset === undefined ? {} : { preset }),
    },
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
 * Whether a block shuts host:port for the whole workspace or, when one is
 * named, for that agent: its own block or a wildcard's above it.
 */
export async function egressBlocked(
  db: Database,
  workspaceId: string,
  agentId: string | null,
  host: string,
  port: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: egressBundleEntries.id })
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    )
    .where(
      and(
        eq(egressBundleEntries.workspaceId, workspaceId.toLowerCase()),
        eq(egressBundleEntries.kind, "block"),
        inArray(egressBundleEntries.host, egressHostsOpening(host)),
        eq(egressBundleEntries.port, port),
        placedFor(agentId?.toLowerCase() ?? null),
      ),
    )
    .limit(1);
  return row !== undefined;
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
      await lockInstallationConfig(tx);
      if (!(await lockManager(tx, ws, input.actorUserId))) {
        return { outcome: "actor_inactive" as const };
      }
      if (
        agentId !== null &&
        !(await unarchivedAgents(tx, ws, [agentId])).has(agentId)
      ) {
        return { outcome: "agent_not_found" as const };
      }
      const kind = input.kind ?? "allow";
      // A block shuts the address, so it never clashes with a download host.
      if (
        kind === "allow" &&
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
          kind,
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
          eq(egressBundleEntries.kind, kind),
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
      await writeReceipt(
        tx,
        input.principal,
        "allow_egress_destination",
        row,
        input,
      );
      return { outcome: "added" as const, record: recordOf(row) };
    });
  } catch (error) {
    if (isForeignKeyViolation(error)) {
      return { outcome: "agent_not_found" as const };
    }
    throw error;
  }
}

const ownAddressOf = (row: Row): AgentOwnConnections["addresses"][number] => ({
  id: row.id,
  host: row.host,
  port: row.port,
  network: row.network,
  methods: row.methods,
  path_patterns: row.pathPatterns,
});

/** The addresses allowed for this agent alone. */
export async function agentOwnAddresses(
  db: Database,
  agent: { workspaceId: string; agentId: string },
): Promise<AgentOwnConnections["addresses"]> {
  const rows = await placedRows(db)
    .where(
      and(
        eq(egressBundleEntries.workspaceId, agent.workspaceId),
        eq(egressBundlePlaces.agentId, agent.agentId),
        anyAllow,
      ),
    )
    .orderBy(...rowOrder);
  return rows.map(ownAddressOf);
}

/**
 * Removes those of the agent's own allowed addresses that `ids` names, and
 * answers which. An address blocked for the agent stays blocked.
 */
export async function cutAgentAddresses(
  tx: Database,
  agent: { workspaceId: string; agentId: string },
  ids: readonly string[],
): Promise<AgentOwnConnections["addresses"]> {
  const cut = await placedRows(tx)
    .where(
      and(
        eq(egressBundleEntries.workspaceId, agent.workspaceId),
        eq(egressBundlePlaces.agentId, agent.agentId),
        inArray(egressBundleEntries.id, [...ids]),
        anyAllow,
      ),
    )
    .orderBy(...rowOrder)
    .for("update", { of: egressBundleEntries });
  if (cut.length === 0) return [];
  await tx.delete(egressBundleEntries).where(
    inArray(
      egressBundleEntries.id,
      cut.map((row) => row.id),
    ),
  );
  return cut.map(ownAddressOf);
}

/**
 * The UTC date the agent last reached a name that each row's host opens, by
 * that host and the port. Read from the access log, so nothing is written for
 * it on the way out. The log names one row at most of those a name falls
 * under, so the date goes to them all. What public web read alone opened is
 * no row's.
 */
async function lastUses(
  db: Database,
  workspaceId: string,
  agentId: string,
  presentTeamOnly: boolean,
): Promise<Map<string, string>> {
  const reached = await db
    .select({
      host: egressAccesses.host,
      port: egressAccesses.port,
      on: sql<string>`to_char(max(${egressAccesses.lastAt}) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
    })
    .from(egressAccesses)
    .where(
      and(
        eq(egressAccesses.workspaceId, workspaceId),
        eq(egressAccesses.agentId, agentId),
        eq(egressAccesses.route, "forward"),
        sql`${egressAccesses.allowedBy} IS DISTINCT FROM ${ALLOWED_BY_PUBLIC_WEB_READ}`,
        presentTeamOnly
          ? sql`${egressAccesses.lastAt} >= ${presentTeamSince(sql`${agentId}::uuid`)}`
          : undefined,
      ),
    )
    .groupBy(egressAccesses.host, egressAccesses.port);
  const used = new Map<string, string>();
  for (const { host, port, on } of reached)
    for (const opening of egressHostsOpening(host)) {
      const at = `${opening}:${port}`;
      if (on > (used.get(at) ?? "")) used.set(at, on);
    }
  return used;
}

export function createPostgresEgressDestinationStore(db: Database) {
  const store: EgressDestinationStore = {
    async list(workspaceId) {
      const rows = await placedRows(db)
        .where(eq(egressBundleEntries.workspaceId, workspaceId.toLowerCase()))
        // The whole workspace's first, then by agent, host and port.
        .orderBy(...rowOrder);
      return rows.map(recordOf);
    },

    async listOfAgent({ workspaceId, agentId, presentTeamOnly = false }) {
      const ws = workspaceId.toLowerCase();
      const agent = agentId.toLowerCase();
      if (!(await unarchivedAgents(db, ws, [agent])).has(agent)) return null;
      const rows = await placedRows(db)
        .where(and(eq(egressBundleEntries.workspaceId, ws), placedFor(agent)))
        .orderBy(...rowOrder);
      const used = await lastUses(db, ws, agent, presentTeamOnly);
      return rows.map((row) => ({
        ...recordOf(row),
        ...(row.kind === "block"
          ? {}
          : { lastUsedOn: used.get(`${row.host}:${row.port}`) ?? null }),
      }));
    },

    add: (input) => addEgressDestination(db, input),

    remove(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const [row] = await placedRows(tx)
          .where(
            and(
              eq(egressBundleEntries.workspaceId, ws),
              eq(egressBundleEntries.id, input.id),
            ),
          )
          .for("update", { of: egressBundleEntries });
        if (row === undefined) return { outcome: "not_found" as const };
        await tx
          .delete(egressBundleEntries)
          .where(eq(egressBundleEntries.id, row.id));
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
  };
}
