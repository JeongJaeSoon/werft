import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MemoryAccess, WorkspaceRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createMemoryAccessService,
  type Principal,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, memberships, receipts, users, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresMemoryAccessStore } from "./access-settings.ts";

// PostgreSQL where a database is given (CI's integration job), PGlite
// anywhere else.
const ENGINE = testDatabaseUrl() ? "PostgreSQL" : "PGlite";
const LEVELS = ["off", "read_only", "read_write"] as const;

let db: Database;
let close = async () => {};

beforeEach(async () => {
  if (ENGINE === "PGlite") {
    const client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    close = () => client.close();
    return;
  }
  const database = await createTempDatabase({ prefix: "memory_access_it" });
  const pool = new Pool({ connectionString: database.url, max: 4 });
  db = drizzlePostgres(pool, { schema }) as unknown as Database;
  close = async () => {
    await pool.end();
    await database.drop();
  };
}, 60_000);

afterEach(() => close());

const store = () => createPostgresMemoryAccessStore(db);

async function workspace() {
  const id = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "Acme" });
  return id;
}

async function person(workspaceId: string, role: WorkspaceRole) {
  const id = crypto.randomUUID();
  await db.insert(users).values({
    id,
    email: `${id}@example.test`,
    passwordHash: "x",
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId: id, role });
  return id;
}

/** An agent whose own owner is `adminUserId`, when given. */
async function agent(workspaceId: string, adminUserId?: string) {
  const id = crypto.randomUUID();
  await fixtureAgent(
    db,
    {
      id,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${id.slice(0, 8)}`,
      name: "agent",
    },
    adminUserId === undefined ? undefined : { userId: adminUserId },
  );
  return id;
}

const principalOf = (workspaceId: string, userId: string): Principal => ({
  ownerId: workspaceId,
  requestId: crypto.randomUUID(),
  actor: {
    principal: { kind: "user", id: userId },
    userId,
    workspaceId,
    apiKeyId: null,
  },
});

const setAgent = (
  workspaceId: string,
  agentId: string,
  userId: string,
  access: MemoryAccess,
) =>
  store().setAgentAccess({
    workspaceId,
    agentId,
    access,
    principal: principalOf(workspaceId, userId),
  });

const setCeiling = (
  workspaceId: string,
  userId: string,
  ceiling: MemoryAccess,
) =>
  store().setCeiling({
    workspaceId,
    actorUserId: userId,
    principal: principalOf(workspaceId, userId),
    ceiling,
  });

async function receiptsOf(operation: string, workspaceId: string) {
  return db
    .select({
      operation: receipts.operation,
      targetRef: receipts.targetRef,
      result: receipts.result,
      actor: receipts.actor,
    })
    .from(receipts)
    .where(
      and(eq(receipts.operation, operation), eq(receipts.ownerId, workspaceId)),
    )
    .orderBy(receipts.createdAt);
}

describe(`memory settings (${ENGINE})`, () => {
  test("each agent setting under each ceiling: taken up to the ceiling, refused above it", async () => {
    const ws = await workspace();
    const admin = await person(ws, "owner");
    const agentId = await agent(ws);
    const table: string[] = [];
    for (const ceiling of LEVELS) {
      expect((await setCeiling(ws, admin, ceiling)).outcome).toBe("saved");
      for (const setting of LEVELS) {
        const result = await setAgent(ws, agentId, admin, setting);
        table.push(`${setting} under ${ceiling}: ${result.outcome}`);
      }
    }
    expect(table).toEqual([
      "off under off: saved",
      "read_only under off: above_ceiling",
      "read_write under off: above_ceiling",
      "off under read_only: saved",
      "read_only under read_only: saved",
      "read_write under read_only: above_ceiling",
      "off under read_write: saved",
      "read_only under read_write: saved",
      "read_write under read_write: saved",
    ]);
  });

  test("a change writes one receipt with the value before and after; saving the same value writes none", async () => {
    const ws = await workspace();
    const admin = await person(ws, "owner");
    const agentId = await agent(ws);

    const first = await setAgent(ws, agentId, admin, "read_write");
    expect(first).toEqual({ outcome: "saved", receiptId: expect.any(String) });
    expect(await setAgent(ws, agentId, admin, "read_write")).toEqual({
      outcome: "saved",
      receiptId: null,
    });
    expect(await receiptsOf("set_agent_memory_access", ws)).toEqual([
      {
        operation: "set_agent_memory_access",
        targetRef: {
          resource: { kind: "agent", id: agentId },
          workspace_id: ws,
        },
        result: {
          memory_access_before: "off",
          memory_access_after: "read_write",
        },
        actor: expect.objectContaining({ actor_user_id: admin }),
      },
    ]);

    expect(await setCeiling(ws, admin, "read_only")).toEqual({
      outcome: "saved",
      receiptId: expect.any(String),
    });
    expect(await setCeiling(ws, admin, "read_only")).toEqual({
      outcome: "saved",
      receiptId: null,
    });
    expect(await setCeiling(ws, admin, "read_write")).toEqual({
      outcome: "saved",
      receiptId: expect.any(String),
    });
    expect(
      (await receiptsOf("set_memory_ceiling", ws)).map((row) => [
        row.targetRef,
        row.result,
      ]),
    ).toEqual([
      [
        { resource: { kind: "workspace", id: ws }, workspace_id: ws },
        {
          access_ceiling_before: "read_write",
          access_ceiling_after: "read_only",
        },
      ],
      [
        { resource: { kind: "workspace", id: ws }, workspace_id: ws },
        {
          access_ceiling_before: "read_only",
          access_ceiling_after: "read_write",
        },
      ],
    ]);
  });

  test("lowering the ceiling leaves the agent's setting; the setting cannot be saved again above it, and raising the ceiling gives it back", async () => {
    const ws = await workspace();
    const admin = await person(ws, "owner");
    const agentId = await agent(ws);
    await setAgent(ws, agentId, admin, "read_write");

    await setCeiling(ws, admin, "off");
    expect(await store().agentAccess(ws, agentId)).toEqual({
      memoryAccess: "read_write",
      ceiling: "off",
    });
    expect(await setAgent(ws, agentId, admin, "read_write")).toEqual({
      outcome: "above_ceiling",
      ceiling: "off",
    });

    await setCeiling(ws, admin, "read_write");
    expect(await store().agentAccess(ws, agentId)).toEqual({
      memoryAccess: "read_write",
      ceiling: "read_write",
    });
    expect(await receiptsOf("set_agent_memory_access", ws)).toHaveLength(1);
  });

  test("the setting is saved by an owner or the agent's own manager, under the lock; no one else, and no deleted agent", async () => {
    const ws = await workspace();
    const member = await person(ws, "member");
    const agentAdmin = await person(ws, "member");
    const agentId = await agent(ws, agentAdmin);

    expect(await setAgent(ws, agentId, member, "read_write")).toEqual({
      outcome: "outranked",
    });
    expect(await setAgent(ws, agentId, agentAdmin, "read_write")).toEqual({
      outcome: "saved",
      receiptId: expect.any(String),
    });

    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, agentAdmin));
    expect(await setAgent(ws, agentId, agentAdmin, "off")).toEqual({
      outcome: "actor_inactive",
    });

    const admin = await person(ws, "owner");
    await db
      .update(agents)
      .set({ deletedAt: sql`now()`, deletedBy: admin, status: "archived" })
      .where(eq(agents.id, agentId));
    expect(await setAgent(ws, agentId, admin, "off")).toEqual({
      outcome: "not_found",
    });
    expect(await store().agentAccess(ws, agentId)).toBeNull();
    const [row] = await db
      .select({ memoryAccess: agents.memoryAccess })
      .from(agents)
      .where(eq(agents.id, agentId));
    expect(row?.memoryAccess).toBe("read_write");
  });

  test("the ceiling is saved by an active workspace owner only", async () => {
    const ws = await workspace();
    expect(await setCeiling(ws, await person(ws, "member"), "off")).toEqual({
      outcome: "actor_inactive",
    });
    const other = await workspace();
    expect(await setCeiling(ws, await person(other, "owner"), "off")).toEqual({
      outcome: "actor_inactive",
    });
    expect(await store().ceiling(ws)).toBe("read_write");
    expect(await receiptsOf("set_memory_ceiling", ws)).toEqual([]);
  });

  test("an agent's setting is read beside its own workspace's ceiling, whatever other workspaces saved", async () => {
    const [one, two] = [await workspace(), await workspace()];
    const [inOne, inTwo] = [await agent(one), await agent(two)];
    const ceilings = async () => [
      (await store().agentAccess(one, inOne))?.ceiling,
      (await store().agentAccess(two, inTwo))?.ceiling,
    ];
    await setCeiling(one, await person(one, "owner"), "off");
    expect(await ceilings()).toEqual(["off", "read_write"]);
    await setCeiling(two, await person(two, "owner"), "read_only");
    expect(await ceilings()).toEqual(["off", "read_only"]);
  });

  test("an owner of another workspace reading this agent's setting is not found", async () => {
    const ws = await workspace();
    const agentId = await agent(ws);
    expect(
      (await setAgent(ws, agentId, await person(ws, "owner"), "read_only"))
        .outcome,
    ).toBe("saved");
    const service = createMemoryAccessService({
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
          }),
        },
      }),
      store: store(),
    });
    const adminOf = async (workspaceId: string) =>
      callerFor(
        userPrincipal(await person(workspaceId, "owner"), workspaceId, "owner"),
        { kind: "web" },
        crypto.randomUUID(),
      );
    const read = async (workspaceId: string) => {
      try {
        return await service.getAgentMemoryAccess(
          await adminOf(workspaceId),
          agentId,
        );
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(await read(ws)).toEqual({
      memory_access: "read_only",
      workspace_ceiling: "read_write",
    });
    expect(await read(await workspace())).toBe("NOT_FOUND");
  });
});
