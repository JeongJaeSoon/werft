import { createHash } from "node:crypto";
import type { WorkspaceMcpIconStore } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { workspaceMcpServerIcons, workspaceMcpServers } from "../../schema.ts";
import { notDeleted } from "../../soft-delete.ts";
import { heldServer } from "./workspace-mcp-rows.ts";

export async function dropIcon(tx: Database, serverId: string): Promise<void> {
  await tx
    .delete(workspaceMcpServerIcons)
    .where(eq(workspaceMcpServerIcons.serverId, serverId));
}

export const iconStore = (db: Database): WorkspaceMcpIconStore => ({
  saveIcon: (workspaceId, serverId, icon) =>
    db.transaction(async (tx) => {
      const server = await heldServer(tx, workspaceId, serverId);
      if (server === null) return;
      if (icon === null) return dropIcon(tx, server.id);
      const { contentType, bytes } = icon;
      const version = createHash("sha256")
        .update(bytes)
        .digest("hex")
        .slice(0, 16);
      const stored = { contentType, bytes, version };
      await tx
        .insert(workspaceMcpServerIcons)
        .values({ serverId: server.id, ...stored })
        .onConflictDoUpdate({
          target: workspaceMcpServerIcons.serverId,
          set: { ...stored, updatedAt: DB_NOW },
          // The same icon at every read of the tools writes nothing.
          setWhere: sql`${workspaceMcpServerIcons.version} <> ${version}`,
        });
    }),

  async readIcon(workspaceId, serverId) {
    const [row] = await db
      .select({
        contentType: workspaceMcpServerIcons.contentType,
        bytes: workspaceMcpServerIcons.bytes,
        version: workspaceMcpServerIcons.version,
      })
      .from(workspaceMcpServerIcons)
      .innerJoin(
        workspaceMcpServers,
        eq(workspaceMcpServers.id, workspaceMcpServerIcons.serverId),
      )
      .where(
        and(
          eq(workspaceMcpServers.workspaceId, workspaceId.toLowerCase()),
          eq(workspaceMcpServers.id, serverId.toLowerCase()),
          notDeleted(workspaceMcpServers),
        ),
      );
    return row ?? null;
  },
});
