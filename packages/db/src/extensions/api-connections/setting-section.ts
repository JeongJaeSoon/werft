import { randomUUID } from "node:crypto";
import {
  type ApiConnectionFile,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import { type SettingListSection, settingsStale } from "@werft-ai/platform";
import { ENTRY_METHODS } from "@werft-ai/system";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
} from "../../schema.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { createApiConnection } from "./api-connections.ts";

const KEY_OF = "workspace";

/** The workspace's API connections; an agent's own stay with the agent. */
export const apiConnectionsSection: SettingListSection<Database> = {
  list: "api_connections",
  async read(tx, workspaceId) {
    const rows = await tx
      .select()
      .from(apiConnections)
      .where(
        and(
          eq(apiConnections.workspaceId, workspaceId),
          isNull(apiConnections.agentId),
        ),
      )
      .orderBy(asc(apiConnections.name));
    if (rows.length === 0) return [];
    const ids = rows.map(({ id }) => id);
    const hosts = await tx
      .select()
      .from(apiConnectionHosts)
      .where(inArray(apiConnectionHosts.connectionId, ids))
      .orderBy(asc(apiConnectionHosts.host), asc(apiConnectionHosts.port));
    const fields = await tx
      .select()
      .from(apiConnectionFields)
      .where(inArray(apiConnectionFields.connectionId, ids))
      .orderBy(asc(apiConnectionFields.fieldNo));
    const keyed = new Set(
      (
        await tx
          .select({ id: apiConnectionKeys.connectionId })
          .from(apiConnectionKeys)
          .where(
            and(
              inArray(apiConnectionKeys.connectionId, ids),
              eq(apiConnectionKeys.subject, KEY_OF),
            ),
          )
      ).map(({ id }) => id),
    );
    return rows.map((row) => {
      const own = fields.filter(({ connectionId }) => connectionId === row.id);
      const entry = {
        hosts: hosts
          .filter(({ connectionId }) => connectionId === row.id)
          .map(({ host, port }) => ({ host, port })),
        fields: own.map((field) => ({
          field_no: field.fieldNo,
          env_name: field.envName,
          placement: field.placement,
          param_name: field.paramName,
          fake_prefix: field.fakePrefix,
          fake_length: field.fakeLength,
        })),
        methods: [...(row.methods ?? ENTRY_METHODS)],
        path_patterns: row.pathPatterns,
      } satisfies ApiConnectionFile;
      return {
        id: row.name,
        entry,
        active: true,
        need: keyed.has(row.id) ? null : ("key" as const),
      };
    });
  },
  async write(tx, { principal, workspaceId, userId }, adds) {
    const receipts: string[] = [];
    for (const { id: name, entry } of adds) {
      const file = entry as ApiConnectionFile;
      const id = randomUUID();
      const made = await createApiConnection(tx, {
        id,
        workspaceId: parseWorkspaceId(workspaceId),
        agentId: null,
        opensHosts: true,
        name,
        // Judged and put in their kept order with the file; every method is
        // kept as null.
        methods:
          file.methods.length === ENTRY_METHODS.length ? null : file.methods,
        pathPatterns: file.path_patterns,
        createdByUserId: parseUserId(userId),
        hosts: file.hosts,
        fields: file.fields.map((field) => ({
          fieldNo: field.field_no,
          envName: field.env_name,
          placement: field.placement,
          paramName: field.param_name,
          fakePrefix: field.fake_prefix,
          fakeLength: field.fake_length,
        })),
      });
      if (made.outcome !== "created") throw settingsStale();
      receipts.push(
        await writeSucceededReceipt(tx, principal, {
          operation: "create_api_connection",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: { connection_id: id, name, hosts: file.hosts },
        }),
      );
    }
    return receipts;
  },
};
