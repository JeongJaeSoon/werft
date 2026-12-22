import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPublicWebReadSetting } from "../access-control/workspace-settings.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, memberships, receipts, users, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresAgentPublicWebReadStore } from "./public-web-read.ts";

// The two stores that turn public web read on or off. Each writes only for a
// manager of the workspace still in it, and each change leaves a receipt.

let pool: PGlite;
let db: Database;
const ws = crypto.randomUUID();
const other = crypto.randomUUID();
const adminId = crypto.randomUUID();
let agentId: string;
let otherAgentId: string;

const principal = (role: WorkspaceRole = "admin") =>
  callerFor(
    {
      kind: "user",
      id: adminId,
      workspace_id: ws,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

const newAgent = async (workspaceId: string) => {
  const id = crypto.randomUUID();
  await fixtureAgent(db, {
    id,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `agent-${id.slice(0, 8)}`,
    name: "agent",
  });
  return id;
};

const receiptsOf = async (operation: string) =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, operation))
  ).map((row) => row.result);

/** The admin leaves the workspace's managers: a member now. */
const demote = () =>
  db
    .update(memberships)
    .set({ role: "member" })
    .where(
      and(eq(memberships.workspaceId, ws), eq(memberships.userId, adminId)),
    );

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  await db.insert(workspaces).values([
    {
      id: ws,
      slug: "public-web-read",
      name: "public-web-read",
      settings: { web_search: true },
    },
    { id: other, slug: "other", name: "other", settings: {} },
  ]);
  // A second admin, so the first can be demoted: a workspace keeps one.
  const keeperId = crypto.randomUUID();
  await db.insert(users).values([
    { id: adminId, email: "admin@example.com", displayName: "admin" },
    { id: keeperId, email: "keeper@example.com", displayName: "keeper" },
  ]);
  await db.insert(memberships).values([
    { workspaceId: ws, userId: adminId, role: "admin" },
    { workspaceId: ws, userId: keeperId, role: "admin" },
  ]);
  agentId = await newAgent(ws);
  otherAgentId = await newAgent(other);
});

afterEach(async () => {
  await pool.close();
});

const change = () => ({
  workspaceId: ws,
  actorUserId: adminId,
  principal: principal(),
});

describe("one agent's public web read switch", () => {
  test("is off until an admin turns it on; a change leaves a receipt, saving the same value none", async () => {
    const store = createPostgresAgentPublicWebReadStore(db);
    expect(await store.read(ws, agentId)).toEqual({
      public_web_read: false,
      workspace_public_web_read: false,
    });
    const first = await store.set({ ...change(), agentId, enabled: true });
    expect(first.outcome === "saved" && first.receiptId).toBeTruthy();
    expect(await store.set({ ...change(), agentId, enabled: true })).toEqual({
      outcome: "saved",
      receiptId: null,
    });
    expect(await receiptsOf("set_agent_public_web_read")).toEqual([
      { public_web_read_before: false, public_web_read_after: true },
    ]);
    expect((await store.read(ws, agentId))?.public_web_read).toBe(true);
  });

  test("[보안] another workspace's agent is neither read nor changed", async () => {
    const store = createPostgresAgentPublicWebReadStore(db);
    expect(await store.read(ws, otherAgentId)).toBeNull();
    expect(
      await store.set({ ...change(), agentId: otherAgentId, enabled: true }),
    ).toEqual({ outcome: "not_found" });
    const [row] = await db
      .select({ enabled: agents.publicWebRead })
      .from(agents)
      .where(eq(agents.id, otherAgentId));
    expect(row?.enabled).toBe(false);
  });
});

describe("the workspace's public web read switch", () => {
  test("keeps every other setting, leaves a receipt with before and after, and shows on each agent's read", async () => {
    const store = createPostgresPublicWebReadSetting(db);
    expect(
      await store.setPublicWebRead({ ...change(), enabled: true }),
    ).toBeTruthy();
    const [row] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, ws));
    expect(row?.settings).toEqual({
      web_search: true,
      public_web_read: true,
    } as never);
    expect(await receiptsOf("set_public_web_read")).toEqual([
      { public_web_read_before: false, public_web_read_after: true },
    ]);
    expect(
      await createPostgresAgentPublicWebReadStore(db).read(ws, agentId),
    ).toEqual({ public_web_read: false, workspace_public_web_read: true });
  });

  test("[보안] an admin who left the managers saves neither switch", async () => {
    await demote();
    expect(
      await createPostgresPublicWebReadSetting(db).setPublicWebRead({
        ...change(),
        enabled: true,
      }),
    ).toBeNull();
    expect(
      await createPostgresAgentPublicWebReadStore(db).set({
        ...change(),
        agentId,
        enabled: true,
      }),
    ).toEqual({ outcome: "actor_inactive" });
    expect(await receiptsOf("set_public_web_read")).toEqual([]);
    expect(await receiptsOf("set_agent_public_web_read")).toEqual([]);
  });
});
