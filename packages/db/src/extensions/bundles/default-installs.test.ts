import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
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
  newAgent as makeAgent,
  world as makeWorld,
  type World,
} from "../../testing/default-install-world.ts";
import { idOf, person } from "../../testing/people.ts";
import { createPostgresWorkspaceMcpStore } from "../mcp/workspace-mcp.ts";

describe("default installs reach only agents created after them", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  const world = () => makeWorld(db);
  const newAgent = (w: World) => makeAgent(db, w);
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

  const servers = () =>
    createPostgresWorkspaceMcpStore(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
  const setServerAs = (
    w: World,
    serverId: string,
    on: boolean,
    by: Caller = w.owner,
  ) =>
    servers().setDefaultInstall({
      principal: by,
      actorUserId: idOf(by),
      workspaceId: w.ws,
      serverId,
      defaultInstall: on,
    });
  const setServer = (w: World, serverId: string, on: boolean) =>
    setServerAs(w, serverId, on);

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

  test("a server turned off, and one whose connection is not active, start off for an agent created after; agents that existed keep theirs", async () => {
    const w = await world();
    const open = await server(w, "open", "none");
    const connected = await server(w, "connected", "bearer", "active");
    const signedOut = await server(w, "signed-out", "bearer", "none");
    const neverConnected = await server(w, "never", "bearer");
    const before = await newAgent(w);
    expect(await offOf(before)).toEqual([signedOut, neverConnected].sort());
    const saved = await setServer(w, open, false);
    expect(saved).toMatchObject({
      outcome: "saved",
      receiptId: expect.any(String),
    });
    if (saved.outcome === "saved") {
      expect(saved.record.defaultInstall).toBe(false);
    }
    const after = await newAgent(w);
    expect(await offOf(after)).toEqual(
      [open, signedOut, neverConnected].sort(),
    );
    expect(await offOf(before)).toEqual([signedOut, neverConnected].sort());
    expect(await setServer(w, open, true)).toMatchObject({
      receiptId: expect.any(String),
    });
    expect(await offOf(await newAgent(w))).not.toContain(open);
    expect(await offOf(await newAgent(w))).not.toContain(connected);
  });

  test("a member and a manager of another workspace may not set a server's default install", async () => {
    const w = await world();
    const serverId = await server(w, "open", "none");
    const other = await world();
    const refused = [await person(db, w.ws, "member"), other.owner];
    for (const by of refused) {
      expect((await setServerAs(w, serverId, false, by)).outcome).toBe(
        "actor_inactive",
      );
    }
    const [row] = await db
      .select({ on: workspaceMcpServers.defaultInstall })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, serverId));
    expect(row?.on).toBe(true);
    expect(await offOf(await newAgent(w))).toEqual([]);
    expect((await setServerAs(w, serverId, false)).outcome).toBe("saved");
  });

  test("an unchanged value writes no receipt; a missing server is refused", async () => {
    const w = await world();
    const serverId = await server(w, "open", "none");
    expect(await setServer(w, serverId, true)).toMatchObject({
      outcome: "saved",
      receiptId: null,
    });
    expect((await setServer(w, randomUUID(), false)).outcome).toBe("not_found");
  });
});
