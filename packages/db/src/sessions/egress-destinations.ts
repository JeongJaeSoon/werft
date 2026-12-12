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
import { providerConnections, workspaceEgressDestinations } from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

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
  createdBy:
    row.createdByUserId === null || row.createdByName === null
      ? null
      : { userId: row.createdByUserId, displayName: row.createdByName },
  createdAt: row.createdAt,
});

/** What both receipts say of the row: never more than its own columns. */
const receiptResult = (row: Row) => ({
  destination_id: row.id,
  host: row.host,
  port: row.port,
  scope: row.agentId === null ? "workspace" : "agent",
  agent_id: row.agentId,
  network: row.network,
  private_acknowledged: row.network === "private",
});

async function stillManager(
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

export function createPostgresEgressDestinationStore(
  db: Database,
): EgressDestinationStore {
  return {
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
}
