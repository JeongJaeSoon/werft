import { randomUUID } from "node:crypto";
import type { EgressDestinationId, WorkspaceRole } from "@werft-ai/contracts";
import {
  type EgressDestinationRecord,
  type EgressDestinationStore,
  MANAGEMENT_ROLES,
  type Principal,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { lockedRole, userDisplayName } from "../access-control/index.ts";
import { unarchivedAgents } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import {
  installationConfig,
  providerConnections,
  workspaceEgressDestinations,
  workspaces,
} from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { insertReceipt, systemReceipt } from "./receipt-writes.ts";

// A workspace's allowed addresses. Every change re-reads the person's role
// under lock and writes its receipt in the same transaction.

const MANAGERS: readonly WorkspaceRole[] =
  MANAGEMENT_ROLES["workspace.manage"] ?? [];

/** Postgres's foreign key violation: the agent went between check and insert. */
const FOREIGN_KEY_VIOLATION = "23503";

const rowColumns = {
  id: workspaceEgressDestinations.id,
  workspaceId: workspaceEgressDestinations.workspaceId,
  agentId: workspaceEgressDestinations.agentId,
  host: workspaceEgressDestinations.host,
  port: workspaceEgressDestinations.port,
  network: workspaceEgressDestinations.network,
  source: workspaceEgressDestinations.source,
  createdByUserId: workspaceEgressDestinations.createdByUserId,
  createdByName: userDisplayName(
    sql`${workspaceEgressDestinations.createdByUserId}`,
  ),
  createdAt: workspaceEgressDestinations.createdAt,
};

type Row = {
  id: string;
  workspaceId: string;
  agentId: string | null;
  host: string;
  port: number;
  network: "public" | "private";
  source: "console" | "env_import";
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

/** What migrate's carry of the installation's EGRESS_ALLOWLIST did. */
export type EgressAllowlistCarry =
  | { outcome: "carried"; workspaces: number; added: number }
  | { outcome: "already_carried" }
  | { outcome: "no_workspace" };

/** What both receipts say of the row: never more than its own columns. */
const receiptResult = (
  row: Pick<Row, "id" | "host" | "port" | "agentId" | "network">,
) => ({
  destination_id: row.id,
  host: row.host,
  port: row.port,
  scope: row.agentId === null ? "workspace" : "agent",
  agent_id: row.agentId,
  network: row.network,
  private_acknowledged: row.network === "private",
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
      if (!(await stillManager(tx, ws, input.actorUserId))) {
        return { outcome: "actor_inactive" as const };
      }
      if (
        agentId !== null &&
        !(await unarchivedAgents(tx, ws, [agentId])).has(agentId)
      ) {
        return { outcome: "agent_not_found" as const };
      }
      const [inserted] = await tx
        .insert(workspaceEgressDestinations)
        .values({
          id: input.id,
          workspaceId: ws,
          agentId,
          host: input.host,
          port: input.port,
          network: input.network,
          createdByUserId: input.actorUserId,
        })
        .onConflictDoNothing()
        .returning({ id: workspaceEgressDestinations.id });
      const [row] = await tx
        .select(rowColumns)
        .from(workspaceEgressDestinations)
        .where(
          and(
            eq(workspaceEgressDestinations.workspaceId, ws),
            agentId === null
              ? isNull(workspaceEgressDestinations.agentId)
              : eq(workspaceEgressDestinations.agentId, agentId),
            eq(workspaceEgressDestinations.host, input.host),
            eq(workspaceEgressDestinations.port, input.port),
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
      const rows = await db
        .select(rowColumns)
        .from(workspaceEgressDestinations)
        .where(
          eq(
            workspaceEgressDestinations.workspaceId,
            workspaceId.toLowerCase(),
          ),
        )
        // The whole workspace's first, then by agent, host and port.
        .orderBy(
          sql`${workspaceEgressDestinations.agentId} NULLS FIRST`,
          asc(workspaceEgressDestinations.host),
          asc(workspaceEgressDestinations.port),
        );
      return rows.map(recordOf);
    },

    async listOfAgent(workspaceId, agentId) {
      const ws = workspaceId.toLowerCase();
      const agent = agentId.toLowerCase();
      if (!(await unarchivedAgents(db, ws, [agent])).has(agent)) return null;
      const rows = await db
        .select(rowColumns)
        .from(workspaceEgressDestinations)
        .where(
          and(
            eq(workspaceEgressDestinations.workspaceId, ws),
            or(
              isNull(workspaceEgressDestinations.agentId),
              eq(workspaceEgressDestinations.agentId, agent),
            ),
          ),
        )
        .orderBy(
          sql`${workspaceEgressDestinations.agentId} NULLS FIRST`,
          asc(workspaceEgressDestinations.host),
          asc(workspaceEgressDestinations.port),
        );
      return rows.map(recordOf);
    },

    add: (input) => addEgressDestination(db, input),

    remove(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await stillManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const [row] = await tx
          .select(rowColumns)
          .from(workspaceEgressDestinations)
          .where(
            and(
              eq(workspaceEgressDestinations.workspaceId, ws),
              eq(workspaceEgressDestinations.id, input.id),
            ),
          )
          .for("update");
        if (row === undefined) return { outcome: "not_found" as const };
        await tx
          .delete(workspaceEgressDestinations)
          .where(eq(workspaceEgressDestinations.id, row.id));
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
        .selectDistinct({ host: workspaceEgressDestinations.host })
        .from(workspaceEgressDestinations)
        .where(
          and(
            eq(
              workspaceEgressDestinations.workspaceId,
              workspaceId.toLowerCase(),
            ),
            isNull(workspaceEgressDestinations.agentId),
          ),
        );
      return rows.map((row) => row.host);
    },

    /**
     * Migrate's one carry of the installation's EGRESS_ALLOWLIST: every
     * entry, as a public address of the whole workspace, into every
     * workspace there is, each with a receipt by `env_import`. The setting
     * it leaves stops a second carry, so a row an admin took away stays
     * away. With no workspace yet it leaves none, and a later migrate
     * carries. Entries arrive as the proxy keeps them: a lower case host
     * without brackets or a trailing dot.
     */
    carryEnvAllowlist(
      entries: readonly { host: string; port: number }[],
    ): Promise<EgressAllowlistCarry> {
      if (entries.length === 0) {
        throw new Error("an empty allowlist carries nothing");
      }
      return db.transaction(async (tx) => {
        // Queued with the installation settings' saves and imports.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('installation_config'))`,
        );
        const [carried] = await tx
          .select({ key: installationConfig.key })
          .from(installationConfig)
          .where(eq(installationConfig.key, EGRESS_ALLOWLIST_CARRIED_KEY));
        if (carried !== undefined) return { outcome: "already_carried" };
        const all = await tx.select({ id: workspaces.id }).from(workspaces);
        if (all.length === 0) return { outcome: "no_workspace" };
        let added = 0;
        for (const { id: workspaceId } of all) {
          const inserted = await tx
            .insert(workspaceEgressDestinations)
            .values(
              entries.map((entry) => ({
                id: randomUUID(),
                workspaceId,
                agentId: null,
                host: entry.host,
                port: entry.port,
                network: "public" as const,
                source: "env_import" as const,
              })),
            )
            .onConflictDoNothing()
            .returning({
              id: workspaceEgressDestinations.id,
              host: workspaceEgressDestinations.host,
              port: workspaceEgressDestinations.port,
              agentId: workspaceEgressDestinations.agentId,
              network: workspaceEgressDestinations.network,
            });
          for (const row of inserted) {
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
          key: EGRESS_ALLOWLIST_CARRIED_KEY,
          value: { workspaces: all.length, added },
        });
        return { outcome: "carried", workspaces: all.length, added };
      });
    },
  };
}
