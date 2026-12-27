import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { memberships, receipts, users, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  agentsWithChannelSearch,
  createPostgresAgentChannelSearchStore,
} from "./channel-search.ts";

let pool: PGlite;
let db: Database;
let ws: string;
let adminId: string;
let agentId: string;

beforeAll(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => pool.close());

beforeEach(async () => {
  [ws, adminId, agentId] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];
  const keeperId = crypto.randomUUID();
  await db.insert(workspaces).values({ id: ws, slug: ws, name: "ws" });
  // A second admin, so the first can be demoted: a workspace keeps one.
  for (const id of [adminId, keeperId]) {
    await db
      .insert(users)
      .values({ id, email: `${id}@example.com`, displayName: "admin" });
    await db
      .insert(memberships)
      .values({ workspaceId: ws, userId: id, role: "admin" });
  }
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: ws,
    managingTeamId: await fixtureTeam(db, ws),
    slug: `agent-${agentId.slice(0, 8)}`,
    name: "agent",
  });
});

const store = () => createPostgresAgentChannelSearchStore(db);
const set = (off: boolean, workspaceId = ws) =>
  store().setOff({
    workspaceId,
    agentId,
    actorUserId: adminId,
    off,
    principal: callerFor(
      {
        kind: "user",
        id: adminId,
        workspace_id: ws,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    ),
  });
const workspaceHas = (on: boolean) =>
  db
    .update(workspaces)
    .set({ settings: { channel_search: on } })
    .where(eq(workspaces.id, ws));
const kept = async () =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "set_agent_channel_search"),
        ),
      )
  ).map((row) => row.result);

test("follows a workspace that never chose, which has it on; a change is kept with before and after, once", async () => {
  expect(await store().read(ws, agentId)).toEqual({
    channel_search_off: false,
    workspace_channel_search: true,
  });
  for (const off of [true, true, false]) {
    expect(await set(off)).toEqual({ outcome: "saved" });
    expect((await store().read(ws, agentId))?.channel_search_off).toBe(off);
  }
  const changes = await kept();
  expect(changes).toHaveLength(2);
  expect(changes).toContainEqual({
    channel_search_off_before: false,
    channel_search_off_after: true,
  });
  expect(changes).toContainEqual({
    channel_search_off_before: true,
    channel_search_off_after: false,
  });
});

test("its Slack app is asked for the search only while the workspace and the agent both have it on", async () => {
  const asked = async () =>
    (await agentsWithChannelSearch(db, [agentId])).length;
  for (const [workspace, off, count] of [
    [true, false, 1],
    [true, true, 0],
    [false, true, 0],
  ] as const) {
    await workspaceHas(workspace);
    await set(off);
    expect(await asked()).toBe(count);
  }
  // The agent's own switch was left on when the workspace turned its off.
  await workspaceHas(true);
  await set(false);
  await workspaceHas(false);
  expect(await asked()).toBe(0);
});

test("[보안] while the workspace has it off, an agent is turned off and never on", async () => {
  await workspaceHas(false);
  expect(await set(true)).toEqual({ outcome: "saved" });
  expect(await set(false)).toEqual({ outcome: "workspace_off" });
  expect(await store().read(ws, agentId)).toEqual({
    channel_search_off: true,
    workspace_channel_search: false,
  });
  expect(await kept()).toHaveLength(1);
  await workspaceHas(true);
  expect(await set(false)).toEqual({ outcome: "saved" });
});

test("[보안] another workspace's agent is none, and an admin who left the admins saves nothing", async () => {
  const other = crypto.randomUUID();
  await db.insert(workspaces).values({ id: other, slug: other, name: "other" });
  expect(await store().read(other, agentId)).toBeNull();
  await db
    .insert(memberships)
    .values({ workspaceId: other, userId: adminId, role: "admin" });
  expect(await set(true, other)).toEqual({ outcome: "not_found" });
  await db
    .update(memberships)
    .set({ role: "member" })
    .where(
      and(eq(memberships.workspaceId, ws), eq(memberships.userId, adminId)),
    );
  expect(await set(true)).toEqual({ outcome: "actor_inactive" });
  expect((await store().read(ws, agentId))?.channel_search_off).toBe(false);
  expect(await kept()).toEqual([]);
});
