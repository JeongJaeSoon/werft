import { randomUUID } from "node:crypto";
import type { McpServerFile } from "@werft-ai/contracts";
import {
  fileToolDefault,
  mcpServerNeed,
  type SettingListSection,
  settingsStale,
  startingToolDefault,
  WORKSPACE_MCP_WORKSPACE,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { workspaceMcpConnections, workspaceMcpServers } from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { mcpAddressInReceipt } from "./receipt-addresses.ts";
import { acceptedOf, inLayerOrder, layersOf } from "./workspace-mcp-records.ts";

const serversIn = (tx: Database, workspaceId: string) =>
  tx
    .select()
    .from(workspaceMcpServers)
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
      ),
    );

/**
 * The workspace's MCP servers as a settings file moves them: never a
 * credential, an OAuth client or a tool list, which are another
 * installation's. An added one is `unchecked`, asked nothing and used by
 * nothing until a manager connects it here.
 */
export const mcpServersSection: SettingListSection<Database> = {
  list: "mcp_servers",
  async read(tx, workspaceId) {
    const rows = await serversIn(tx, workspaceId);
    return rows.map((row) => {
      const entry = {
        url: row.url,
        auth_kind: row.authKind as McpServerFile["auth_kind"],
        accepted_auth_kinds: acceptedOf(row).sort(),
        connection_layers: [
          ...layersOf(row),
        ] as McpServerFile["connection_layers"],
        ...(row.toolDefault === "read_only" &&
        startingToolDefault(row.url) !== "read_only"
          ? { tool_default: row.toolDefault }
          : {}),
        tools: {
          ...row.toolChoices,
          // Off here until an owner turns it on, so off there too.
          ...Object.fromEntries(
            Object.keys(row.toolsOff).map((name) => [name, "block"]),
          ),
        } as McpServerFile["tools"],
      } satisfies McpServerFile;
      return {
        id: row.name,
        entry,
        active: true,
        need: row.network === "unchecked" ? mcpServerNeed(entry) : null,
      };
    });
  },
  async write(tx, { principal, workspaceId, userId }, adds) {
    // The lock registering a server takes: no name is taken in between.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace_mcp_servers:${workspaceId.toLowerCase()}`}, 0))`,
    );
    const taken = new Set(
      (await serversIn(tx, workspaceId)).map(({ name }) => name),
    );
    const receipts: string[] = [];
    for (const { id: name, entry } of adds) {
      if (taken.has(name)) throw settingsStale();
      const file = entry as McpServerFile;
      const id = randomUUID();
      const accepted =
        file.auth_kind === "none" ? null : [...file.accepted_auth_kinds].sort();
      const layers = inLayerOrder(file.connection_layers);
      await tx.insert(workspaceMcpServers).values({
        id,
        workspaceId,
        name,
        url: file.url,
        authKind: file.auth_kind,
        acceptedAuthKinds: accepted,
        connectionLayers: layers,
        network: "unchecked",
        oauth: null,
        toolDefault: fileToolDefault(file),
        toolChoices: file.tools,
        createdByUserId: userId,
      });
      await tx.insert(workspaceMcpConnections).values({
        serverId: id,
        subject: workspaceMcpSubjectRef(WORKSPACE_MCP_WORKSPACE),
      });
      receipts.push(
        await writeSucceededReceipt(tx, principal, {
          operation: "create_workspace_mcp_server",
          resource: { kind: "workspace", id: workspaceId },
          workspaceId,
          result: {
            server_id: id,
            name,
            ...mcpAddressInReceipt(file.url),
            auth_kind: file.auth_kind,
            ...(accepted === null ? {} : { accepted_auth_kinds: accepted }),
            connection_layers: layers,
            network: "unchecked",
          },
        }),
      );
    }
    return receipts;
  },
};
