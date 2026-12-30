import {
  type WorkspaceMcpDefaultFolderStore,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import type { Database } from "../../queries.ts";
import { workspaceMcpConnections } from "../../schema.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { accountOf, connectionOf } from "./workspace-mcp-records.ts";
import {
  heldServer,
  lockedConnection,
  subjectOfReceipt,
} from "./workspace-mcp-rows.ts";
import { stillWriter } from "./workspace-mcp-writer.ts";

/**
 * The folder a connection keeps once it is signed in again as `email`: none
 * when that is known to be another account, which may not see the folder.
 */
export function folderKept(
  connection: Parameters<typeof accountOf>[0] &
    Pick<typeof workspaceMcpConnections.$inferSelect, "defaultFolder">,
  email: string | null,
) {
  const before = accountOf(connection)?.email ?? null;
  return before !== null && email !== null && before !== email
    ? null
    : connection.defaultFolder;
}

export const defaultFolderWrites = (
  db: Database,
): WorkspaceMcpDefaultFolderStore => ({
  setDefaultFolder(input) {
    const ws = input.workspaceId.toLowerCase();
    const { subject, folder } = input;
    const ref = workspaceMcpSubjectRef(subject);
    return db.transaction(async (tx) => {
      if (!(await stillWriter(tx, ws, input, subject))) {
        return { outcome: "actor_inactive" as const };
      }
      const server = await heldServer(tx, ws, input.serverId);
      if (server === null) return { outcome: "not_found" as const };
      const connection = await lockedConnection(tx, server.id, ref);
      if (
        connection?.state !== "active" ||
        connection.generation !== input.generation
      ) {
        return { outcome: "reconnected" as const };
      }
      const before = connection.defaultFolder;
      if ((before?.id ?? null) !== input.expectedId) {
        return { outcome: "stale" as const };
      }
      if (before?.id === folder?.id && before?.name === folder?.name) {
        return { outcome: "saved" as const, receiptId: null };
      }
      await tx
        .update(workspaceMcpConnections)
        .set({ defaultFolder: folder })
        .where(connectionOf(server.id, ref));
      const receiptId = await writeSucceededReceipt(tx, input.principal, {
        operation: "set_mcp_default_folder",
        resource:
          subject.kind === "agent"
            ? { kind: "agent", id: subject.agentId.toLowerCase() }
            : { kind: "workspace", id: ws },
        workspaceId: ws,
        result: {
          server_id: server.id,
          ...subjectOfReceipt(ref),
          name: server.name,
          before,
          after: folder,
        },
      });
      return { outcome: "saved" as const, receiptId };
    });
  },
});
