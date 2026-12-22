import {
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
  type UserId,
  WORKSPACE_MANAGER_ROLES,
} from "@werft-ai/contracts";
import {
  type ApiConnectionStore,
  type Caller,
  lastFour,
  type SecretKey,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import { lockedRole } from "../../access-control/index.ts";
import { lockAgent } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import { agentApiConnections, apiConnections } from "../../schema.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { createApiConnection, putApiConnectionKey } from "./api-connections.ts";

/** Stores each management change and its receipt in the same transaction. */
export function createPostgresApiConnectionStore(
  db: Database,
  secret: SecretKey | null,
): ApiConnectionStore {
  async function checkManager(
    tx: Database,
    caller: Caller,
  ): Promise<{ userId: UserId } | { refused: "actor_inactive" | "outranked" }> {
    const userId = caller.actor?.userId;
    if (!userId) return { refused: "actor_inactive" };
    const role = await lockedRole(tx, caller.ownerId, userId);
    if (role === null) return { refused: "actor_inactive" };
    if (!WORKSPACE_MANAGER_ROLES.some((manager) => manager === role))
      return { refused: "outranked" };
    return { userId: parseUserId(userId) };
  }

  return {
    create(caller, request, rules) {
      return db.transaction(async (tx) => {
        const manager = await checkManager(tx, caller);
        if ("refused" in manager) return manager;
        const id = crypto.randomUUID();
        const workspaceId = parseWorkspaceId(caller.ownerId);
        const result = await createApiConnection(tx, {
          id,
          workspaceId,
          name: request.name,
          subjectKinds: request.subject_kinds ?? [],
          ...rules,
          createdByUserId: manager.userId,
          hosts: request.hosts.map(({ host, port }) => ({
            host,
            port: port ?? 443,
          })),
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
          result: { connection_id: id },
        });
        return { saved: { id } };
      });
    },

    putKey(caller, connectionId, request) {
      if (!secret) return Promise.resolve({ refused: "secret_store_off" });
      return db.transaction(async (tx) => {
        const manager = await checkManager(tx, caller);
        if ("refused" in manager) return manager;
        const workspaceId = parseWorkspaceId(caller.ownerId);
        const subject =
          request.subject.kind === "agent"
            ? {
                kind: "agent" as const,
                agentId: parseAgentId(request.subject.agent_id),
              }
            : request.subject;
        const result = await putApiConnectionKey(tx, secret, {
          workspaceId,
          connectionId,
          subject,
          values: new Map(
            request.fields.map(({ field_no, value }) => [field_no, value]),
          ),
          setByUserId: manager.userId,
        });
        if (result.outcome !== "stored") {
          return {
            refused:
              result.outcome === "subject_not_found"
                ? "not_found"
                : result.outcome,
          };
        }
        const summary = {
          version: result.version,
          fields: request.fields.map(({ field_no, value }) => ({
            field_no,
            last4: lastFour(value),
          })),
        };
        await writeSucceededReceipt(tx, caller, {
          operation: "set_api_connection_key",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            connection_id: connectionId,
            subject: request.subject,
            ...summary,
          },
        });
        return { saved: summary };
      });
    },

    setEnabled(caller, connectionId, agentId, enabled) {
      return db.transaction(async (tx) => {
        const manager = await checkManager(tx, caller);
        if ("refused" in manager) return manager;
        const workspaceId = caller.ownerId;
        if (!(await lockAgent(tx, workspaceId, agentId)))
          return { refused: "not_found" };
        const [connection] = await tx
          .select({ id: apiConnections.id })
          .from(apiConnections)
          .where(
            and(
              eq(apiConnections.workspaceId, workspaceId),
              eq(apiConnections.id, connectionId),
            ),
          )
          .for("share");
        if (!connection) return { refused: "not_found" };
        if (enabled) {
          await tx
            .insert(agentApiConnections)
            .values({
              workspaceId,
              agentId,
              connectionId,
              enabledByUserId: manager.userId,
            })
            .onConflictDoNothing();
        } else {
          await tx
            .delete(agentApiConnections)
            .where(
              and(
                eq(agentApiConnections.workspaceId, workspaceId),
                eq(agentApiConnections.agentId, agentId),
                eq(agentApiConnections.connectionId, connectionId),
              ),
            );
        }
        await writeSucceededReceipt(tx, caller, {
          operation: "set_agent_api_connection",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: { connection_id: connectionId, agent_id: agentId, enabled },
        });
        return { saved: { enabled } };
      });
    },
  };
}
