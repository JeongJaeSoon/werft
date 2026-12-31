import { isDeepStrictEqual } from "node:util";
import {
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type ApiConnectionRules,
  type ApiConnectionStore,
  type Caller,
  type KeysAtHand,
  requireSeen,
  roleHolds,
  type SecretBox,
} from "@werft-ai/platform";
import { and, eq, isNull } from "drizzle-orm";
import { holdsRight, lockedRole } from "../../access-control/index.ts";
import { lockAgent } from "../../agents/index.ts";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { apiConnectionHosts, apiConnections } from "../../schema.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import {
  connectionTransaction,
  createApiConnection,
  deleteApiConnection,
  putApiConnectionKey,
} from "./api-connections.ts";
import { listAgentApiConnections, listApiConnections } from "./list.ts";
import {
  type CredentialRoutes,
  NO_CREDENTIAL_ROUTES,
  takenByCredential,
} from "./requests.ts";

/** Stores each management change and its receipt in the same transaction. */
export function createPostgresApiConnectionStore(
  db: Database,
  box: SecretBox | null,
  /** The addresses Werft carries its own credentials to for a workspace. */
  routesOf: (workspaceId: string) => Promise<CredentialRoutes> = async () =>
    NO_CREDENTIAL_ROUTES,
): ApiConnectionStore {
  // The right is read again inside the write's transaction: a person removed
  // from the agent's managers meanwhile changes nothing.
  async function authorize(
    tx: Database,
    caller: Caller,
    agentId: string | null,
  ): Promise<
    | { userId: UserId; workspaceAdmin: boolean }
    | { refused: "actor_inactive" | "outranked" | "not_found" }
  > {
    const userId = caller.actor?.userId;
    if (!userId) return { refused: "actor_inactive" };
    const role = await lockedRole(tx, caller.ownerId, userId);
    if (role === null) return { refused: "actor_inactive" };
    const holds = await holdsRight(tx, caller.ownerId, userId, {
      role,
      // An agent's own connection is one of its settings.
      action: agentId === null ? "api_connection.manage" : "agent.manage",
      agentId,
    });
    if (!holds) return { refused: "outranked" };
    if (agentId !== null && !(await lockAgent(tx, caller.ownerId, agentId)))
      return { refused: "not_found" };
    return {
      userId: parseUserId(userId),
      workspaceAdmin: roleHolds(role, "api_connection.manage"),
    };
  }

  /** The connection at this level, locked, as a receipt names it. */
  async function connectionAt(
    tx: Database,
    workspaceId: string,
    agentId: string | null,
    connectionId: string,
    lock: "share" | "update",
  ) {
    const [connection] = await tx
      .select({
        name: apiConnections.name,
        methods: apiConnections.methods,
        pathPatterns: apiConnections.pathPatterns,
        followsAllowed: apiConnections.followsAllowed,
      })
      .from(apiConnections)
      .where(
        and(
          eq(apiConnections.workspaceId, workspaceId),
          agentId === null
            ? isNull(apiConnections.agentId)
            : eq(apiConnections.agentId, agentId),
          eq(apiConnections.id, connectionId),
        ),
      )
      .for(lock);
    if (!connection) return null;
    const hosts = await tx
      .select({
        host: apiConnectionHosts.host,
        port: apiConnectionHosts.port,
      })
      .from(apiConnectionHosts)
      .where(eq(apiConnectionHosts.connectionId, connectionId))
      .orderBy(apiConnectionHosts.host, apiConnectionHosts.port);
    const { name, ...rules } = connection;
    return { named: { name, hosts }, rules };
  }

  /** Seals the connection's key, with the receipt that names no value of it. */
  async function saveKey(
    tx: Database,
    caller: Caller,
    keys: KeysAtHand,
    of: {
      workspaceId: WorkspaceId;
      agentId: string | null;
      connectionId: string;
      named: { name: string; hosts: { host: string; port: number }[] };
      values: ReadonlyMap<number, string>;
      userId: UserId;
    },
  ) {
    const { workspaceId, agentId, connectionId } = of;
    const result = await putApiConnectionKey(tx, keys, {
      workspaceId,
      connectionId,
      subject:
        agentId === null
          ? { kind: "workspace" }
          : { kind: "agent", agentId: parseAgentId(agentId) },
      values: of.values,
      setByUserId: of.userId,
    });
    if (result.outcome === "stored") {
      await writeSucceededReceipt(tx, caller, {
        operation: "set_api_connection_key",
        resource: { kind: "workspace", id: workspaceId },
        workspaceId,
        result: {
          connection_id: connectionId,
          ...(agentId === null ? {} : { agent_id: agentId }),
          ...of.named,
          version: result.version,
        },
      });
    }
    return result;
  }

  return {
    async create(caller, agentId, request, rules) {
      const values = new Map(
        request.fields.flatMap(({ field_no, value }) =>
          value === undefined ? [] : [[field_no, value] as const],
        ),
      );
      if (values.size > 0 && !box) return { refused: "secret_store_off" };
      const routes = await routesOf(caller.ownerId);
      return connectionTransaction(db, box, async (tx, keys) => {
        const actor = await authorize(tx, caller, agentId);
        if ("refused" in actor) return actor;
        const id = crypto.randomUUID();
        const workspaceId = parseWorkspaceId(caller.ownerId);
        const hosts = request.hosts.map(({ host, port }) => ({
          host,
          port: port ?? 443,
        }));
        for (const address of hosts) {
          if (
            await takenByCredential(tx, routes, {
              workspaceId,
              agentId,
              address,
            })
          )
            return { refused: "credential_route_host" };
        }
        const result = await createApiConnection(tx, {
          id,
          workspaceId,
          agentId: agentId === null ? null : parseAgentId(agentId),
          // Opening an address is a workspace owner's to do.
          opensHosts: actor.workspaceAdmin,
          name: request.name,
          ...rules,
          createdByUserId: actor.userId,
          hosts,
          fields: request.fields.map((field) => ({
            fieldNo: field.field_no,
            envName: field.env_name,
            placement: field.placement,
            paramName: field.placement === "header" ? field.param_name : null,
            fakePrefix: field.fake_prefix ?? "",
            fakeLength: field.fake_length ?? null,
          })),
        });
        if (result.outcome !== "created") return { refused: result.outcome };
        await writeSucceededReceipt(tx, caller, {
          operation: "create_api_connection",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            connection_id: id,
            ...(agentId === null ? {} : { agent_id: agentId }),
            name: request.name,
            hosts,
          },
        });
        if (values.size > 0 && keys) {
          const kept = await saveKey(tx, caller, keys, {
            workspaceId,
            agentId,
            connectionId: id,
            named: { name: request.name, hosts },
            values,
            userId: actor.userId,
          });
          // Thrown, so the connection is not left behind without its key.
          if (kept.outcome !== "stored")
            throw new Error(`the key was not stored: ${kept.outcome}`);
        }
        return { saved: { id } };
      });
    },

    setRules(caller, connectionId, change, seen) {
      return db.transaction(async (tx) => {
        const actor = await authorize(tx, caller, null);
        if ("refused" in actor) return actor;
        const workspaceId = parseWorkspaceId(caller.ownerId);
        const held = await connectionAt(
          tx,
          workspaceId,
          null,
          connectionId,
          "update",
        );
        if (!held) return { refused: "not_found" };
        const { rules: before, named } = held;
        const merged = { ...before, ...change };
        const rules = {
          ...merged,
          // One held to paths goes with no other request, whatever is allowed.
          followsAllowed:
            merged.followsAllowed && merged.pathPatterns.length === 0,
        };
        requireSeen<ApiConnectionRules>(before, rules, seen);
        if (isDeepStrictEqual(before, rules)) {
          return { saved: { id: connectionId } };
        }
        await tx
          .update(apiConnections)
          .set({
            ...rules,
            rulesSetAt: DB_NOW,
            rulesSetByUserId: actor.userId,
          })
          .where(eq(apiConnections.id, connectionId));
        await writeSucceededReceipt(tx, caller, {
          operation: "update_api_connection",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            connection_id: connectionId,
            ...named,
            ...Object.fromEntries(
              (
                [
                  ["methods", "methods"],
                  ["path_patterns", "pathPatterns"],
                  ["follows_allowed", "followsAllowed"],
                ] as const
              )
                .filter(
                  ([, key]) => !isDeepStrictEqual(before[key], rules[key]),
                )
                .flatMap(([name, key]) => [
                  [name, rules[key]],
                  [`${name}_before`, before[key]],
                ]),
            ),
          },
        });
        return { saved: { id: connectionId } };
      });
    },

    putKey(caller, agentId, connectionId, request) {
      return connectionTransaction(db, box, async (tx, keys) => {
        if (!keys) return { refused: "secret_store_off" };
        const actor = await authorize(tx, caller, agentId);
        if ("refused" in actor) return actor;
        const workspaceId = parseWorkspaceId(caller.ownerId);
        const held = await connectionAt(
          tx,
          workspaceId,
          agentId,
          connectionId,
          "share",
        );
        if (!held) return { refused: "not_found" };
        const { named } = held;
        const result = await saveKey(tx, caller, keys, {
          workspaceId,
          agentId,
          connectionId,
          named,
          values: new Map(
            request.fields.map(({ field_no, value }) => [field_no, value]),
          ),
          userId: actor.userId,
        });
        if (result.outcome !== "stored") {
          return {
            refused:
              result.outcome === "fields_mismatch" ||
              result.outcome === "invalid_value"
                ? result.outcome
                : "not_found",
          };
        }
        return { saved: { version: result.version } };
      });
    },

    remove(caller, agentId, connectionId) {
      return db.transaction(async (tx) => {
        const actor = await authorize(tx, caller, agentId);
        if ("refused" in actor) return actor;
        const workspaceId = parseWorkspaceId(caller.ownerId);
        const held = await connectionAt(
          tx,
          workspaceId,
          agentId,
          connectionId,
          "update",
        );
        if (!held) return { refused: "not_found" };
        await deleteApiConnection(tx, workspaceId, connectionId);
        await writeSucceededReceipt(tx, caller, {
          operation: "delete_api_connection",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            connection_id: connectionId,
            ...(agentId === null ? {} : { agent_id: agentId }),
            ...held.named,
          },
        });
        return { saved: { id: connectionId } };
      });
    },

    list: async (workspaceId) =>
      listApiConnections(db, workspaceId, await routesOf(workspaceId)),
    listForAgent: async (agent) =>
      listAgentApiConnections(db, agent, await routesOf(agent.workspaceId)),
  };
}
