import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresMemberStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  receipts,
  sessions,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import {
  type AccessCut,
  createPostgresMemberStore as createMemberStoreWith,
} from "./members.ts";

describe("what ends with a person's access ends in the transaction that cuts it", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "admin");
    const member = await person(db, ws, "member");
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: idOf(member),
    });
    return { ws, admin, member, sessionId };
  }

  const disable = (
    onAccessCut: AccessCut,
    w: { admin: Caller; member: Caller },
    receiptId: string,
  ) =>
    createMemberStoreWith(db, onAccessCut).setAccess({
      decision: allowFor(acting(w.admin)),
      actor: acting(w.admin),
      userId: idOf(w.member),
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId,
    });

  const markOf = async (sessionId: string, from: Database = db) => {
    const [row] = await from
      .select({ at: sessions.takeoverRequiredAt })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return row?.at ?? null;
  };

  test("the hook runs after the takeover mark, in the same transaction", async () => {
    const w = await world();
    const seen: unknown[] = [];
    const result = await disable(
      async (tx, userId, workspaceId) => {
        seen.push({
          userId,
          workspaceId,
          marked: (await markOf(w.sessionId, tx)) !== null,
        });
      },
      w,
      randomUUID(),
    );
    expect(result.outcome).toBe("changed");
    expect(seen).toEqual([
      { userId: idOf(w.member), workspaceId: w.ws, marked: true },
    ]);
  });

  test("a hook that throws takes the whole cut back with it", async () => {
    const w = await world();
    const receiptId = randomUUID();
    const cut = disable(
      async () => {
        throw new Error("hook failed");
      },
      w,
      receiptId,
    );
    await expect(cut).rejects.toThrow("hook failed");
    const [membership] = await db
      .select({ disabledAt: memberships.disabledAt })
      .from(memberships)
      .where(
        and(
          eq(memberships.workspaceId, w.ws),
          eq(memberships.userId, idOf(w.member)),
        ),
      );
    expect(membership).toEqual({ disabledAt: null });
    expect(await markOf(w.sessionId)).toBeNull();
    expect(
      await db.select().from(receipts).where(eq(receipts.id, receiptId)),
    ).toEqual([]);
  });

  test("the package's member store disconnects the workspace MCP servers the person connected", async () => {
    const w = await world();
    const serverId = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id: serverId,
      workspaceId: w.ws,
      name: "docs",
      url: "https://mcp.example.invalid/",
      authKind: "bearer",
    });
    await db.insert(workspaceMcpConnections).values({
      serverId,
      subject: "workspace",
      state: "active",
      connectedByUserId: idOf(w.member),
      connectedAt: new Date(),
    });
    const result = await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(w.admin)),
      actor: acting(w.admin),
      userId: idOf(w.member),
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId: randomUUID(),
    });
    expect(result.outcome).toBe("changed");
    const [connection] = await db
      .select({
        state: workspaceMcpConnections.state,
        connectedByUserId: workspaceMcpConnections.connectedByUserId,
        generation: workspaceMcpConnections.generation,
      })
      .from(workspaceMcpConnections)
      .where(eq(workspaceMcpConnections.serverId, serverId));
    expect(connection).toEqual({
      state: "none",
      connectedByUserId: null,
      generation: 1,
    });
  });
});
