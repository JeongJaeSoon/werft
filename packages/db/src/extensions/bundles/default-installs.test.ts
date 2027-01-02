import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentMcpServerSettings,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import {
  newAgent,
  type World,
  world,
} from "../../testing/default-install-world.ts";

describe("what a new agent starts with", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function server(
    w: World,
    name: string,
    authKind: "none" | "bearer",
    connection: "active" | "none" | null = null,
  ) {
    const id = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id,
      workspaceId: w.ws,
      name,
      url: `https://${name}.example.com/mcp`,
      authKind,
    });
    if (connection !== null) {
      await db.insert(workspaceMcpConnections).values({
        serverId: id,
        subject: "workspace",
        state: connection,
        connectedAt: connection === "active" ? new Date() : null,
      });
    }
    return id;
  }

  const offOf = async (agentId: string) =>
    (
      await db
        .select({ serverId: agentMcpServerSettings.serverId })
        .from(agentMcpServerSettings)
        .where(
          and(
            eq(agentMcpServerSettings.agentId, agentId),
            eq(agentMcpServerSettings.state, "off"),
          ),
        )
    )
      .map((row) => row.serverId)
      .sort();

  test("a server whose connection is not active starts off for a new agent, and every other on", async () => {
    const w = await world(db);
    await server(w, "open", "none");
    await server(w, "connected", "bearer", "active");
    const signedOut = await server(w, "signed-out", "bearer", "none");
    const neverConnected = await server(w, "never", "bearer");
    expect(await offOf(await newAgent(db, w))).toEqual(
      [signedOut, neverConnected].sort(),
    );
  });
});
