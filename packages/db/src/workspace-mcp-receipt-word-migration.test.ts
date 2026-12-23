import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { type Principal, SecretKey } from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/pglite";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
} from "./extensions/mcp/agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "./extensions/mcp/workspace-mcp.ts";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkspaceMcpEgressStore,
} from "./index.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";
import { makeFixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_agent_workspace_mcp_receipt_word"),
  )?.tag ?? "agent_workspace_mcp_receipt_word";

const NAMES = [
  "gapOff",
  "gapSwap",
  "gapOn",
  "kept",
  "early",
  "after",
  "flipOn",
  "flipOff",
  "failedGap",
  "swing",
  "afterFailed",
] as const;
type Name = (typeof NAMES)[number];

let client: PGlite;
let db: Database;
let before: string;
const workspaceId = randomUUID();
const admin = randomUUID();
const [s1, s2] = [randomUUID(), randomUUID()];
const release = {} as Record<Name, string>;
const agent = {} as Record<Name, string>;
const session = {} as Record<Name, string>;

const nameOf = (id: string) => (id === s1 ? "s1" : id === s2 ? "s2" : id);

async function server(id: string, name: string) {
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools) VALUES ($1, $2, $3, $4, 'none', $5)",
    [
      id,
      workspaceId,
      name,
      `https://${name}.example.com/mcp`,
      JSON.stringify([{ name: "read", description: null }]),
    ],
  );
  await client.query(
    "INSERT INTO workspace_mcp_connections (server_id, subject) VALUES ($1, 'workspace')",
    [id],
  );
}
const onRow = (agentId: string, serverId: string) =>
  client.query(
    "INSERT INTO agent_workspace_mcp_servers (agent_id, workspace_id, server_id, added_by_user_id, added_at) VALUES ($1, $2, $3, $4, '2026-12-01T00:00:00Z')",
    [agentId, workspaceId, serverId, admin],
  );
const offRow = (agentId: string, serverId: string) =>
  client.query(
    "INSERT INTO agent_workspace_mcp_servers_off (agent_id, workspace_id, server_id, turned_off_at) VALUES ($1, $2, $3, '2026-12-01T00:00:00Z')",
    [agentId, workspaceId, serverId],
  );

const listed = (ids: string[]) =>
  JSON.stringify(ids.map((id) => ({ id, name: nameOf(id) })));

async function writeReceipt(
  agentId: string,
  before: string[],
  after: string[],
  at?: string,
  status = "succeeded",
) {
  await client.query(
    `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result, created_at)
     VALUES ($1, $2, 'set_agent_workspace_mcp', $3, $8,
       jsonb_build_object('agent_id', $4::text, 'before', $5::jsonb, 'after', $6::jsonb),
       coalesce($7::timestamptz, now()))`,
    [
      randomUUID(),
      workspaceId,
      JSON.stringify({
        resource: { kind: "agent", id: agentId },
        workspace_id: workspaceId,
      }),
      agentId,
      listed(before),
      listed(after),
      at ?? null,
      status,
    ],
  );
}

// A save by a control-host from before default-on, as v0.6.6 makes it: its
// rows are the servers it reads as on, a save makes them the servers named,
// and its receipt names both lists.
async function olderSave(agentId: string, serverIds: string[], at?: string) {
  const found = await client.query<{ server_id: string }>(
    "SELECT server_id FROM agent_workspace_mcp_servers WHERE agent_id = $1 ORDER BY server_id",
    [agentId],
  );
  await client.query(
    "DELETE FROM agent_workspace_mcp_servers WHERE agent_id = $1 AND NOT (server_id = ANY($2::uuid[]))",
    [agentId, serverIds],
  );
  for (const serverId of serverIds) {
    await client.query(
      "INSERT INTO agent_workspace_mcp_servers (agent_id, workspace_id, server_id, added_by_user_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [agentId, workspaceId, serverId, admin],
    );
  }
  await writeReceipt(
    agentId,
    found.rows.map((row) => row.server_id),
    serverIds,
    at,
  );
}

// A save by this release, the way the Access tab makes it.
const saveHere = (name: Name, serverIds: string[]) =>
  createPostgresAgentWorkspaceMcpStore(db).put({
    workspaceId,
    agentId: agent[name],
    serverIds,
    userId: admin,
    principal: { ownerId: workspaceId } as Principal,
    managerRoles: ["admin"],
  });
const secondsFromNow = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();

const start = async (name: Name) =>
  (await captureWorkspaceMcpStart(db, release[name]))?.servers.map(
    (started) => started.name,
  ) ?? [];
const egressOn = async (name: Name, serverName: string) =>
  (
    await createPostgresWorkspaceMcpEgressStore(db).sessionState({
      sessionId: session[name],
      attemptId: "att_x",
      server: serverName,
    })
  )?.available;
const pairs = async (name: Name) => ({
  on: (
    await client.query<{ server_id: string }>(
      "SELECT server_id FROM agent_workspace_mcp_servers WHERE agent_id = $1",
      [agent[name]],
    )
  ).rows
    .map((row) => nameOf(row.server_id))
    .sort(),
  off: (
    await client.query<{ server_id: string }>(
      "SELECT server_id FROM agent_workspace_mcp_servers_off WHERE agent_id = $1",
      [agent[name]],
    )
  ).rows
    .map((row) => nameOf(row.server_id))
    .sort(),
});
const both = async (name: Name) =>
  (
    await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM agent_workspace_mcp_servers n
       JOIN agent_workspace_mcp_servers_off o USING (agent_id, server_id)
       WHERE agent_id = $1`,
      [agent[name]],
    )
  ).rows[0]?.n;
const tables = async () => ({
  on: (
    await client.query(
      "SELECT * FROM agent_workspace_mcp_servers ORDER BY agent_id, server_id",
    )
  ).rows,
  off: (
    await client.query(
      "SELECT * FROM agent_workspace_mcp_servers_off ORDER BY agent_id, server_id",
    )
  ).rows,
});

// A session started while every server was on for the agent, as one
// started before the save is.
async function sessionOf(name: Name): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal: { ownerId: workspaceId },
    idempotencyKey: randomUUID(),
    payloadHash: "h",
    model: TEST_MODEL,
    repository: "none",
    agentReleaseId: release[name],
    message: "go",
    limits: { storageLimitBytes: 1e15 },
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const id = accepted.response.session_id;
  await client.query(
    "UPDATE sessions SET workspace_id = $1, workspace_mcp_start = $2 WHERE id = $3",
    [
      workspaceId,
      JSON.stringify({
        servers: [s1, s2].map((serverId) => ({
          id: serverId,
          name: nameOf(serverId),
          url: `https://${nameOf(serverId)}.example.com/mcp`,
          tools: [`mcp__${nameOf(serverId)}__read`],
        })),
      }),
      id,
    ],
  );
  return id;
}

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client) as unknown as Database;
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The fixture inserts a release and locks its agent as today's schema has
  // them, with columns later migrations add; those add them only if missing.
  await client.query(
    "ALTER TABLE agent_releases ADD COLUMN instructions_length integer",
  );
  await client.query(
    "ALTER TABLE agents ADD COLUMN security_level text DEFAULT 'standard' NOT NULL",
  );
  await client.query(
    "ALTER TABLE agents ADD COLUMN docker_policy text DEFAULT 'repository' NOT NULL",
  );
  await client.query(
    "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'argon2id$placeholder', 'admin')",
    [admin, `${admin}@example.invalid`],
  );
  for (const name of NAMES) {
    release[name] = await makeFixtureRelease(db, { workspaceId });
    const found = await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [release[name]],
    );
    agent[name] = found.rows[0]?.agent_id ?? "";
  }
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
    [workspaceId, admin],
  );
  await server(s1, "s1");
  await server(s2, "s2");
  // As the off pairs stood once they moved apart: s1 off, s2 on by a row.
  await offRow(agent.gapOff, s1);
  await onRow(agent.gapOff, s2);
  await onRow(agent.gapSwap, s2);
  await offRow(agent.gapOn, s1);
  // An off pair still in the table an earlier control-host reads.
  await offRow(agent.kept, s1);
  await onRow(agent.kept, s1);
  await offRow(agent.early, s1);

  // The gap: migrate has run, an earlier control-host still saves.
  await olderSave(agent.gapOff, []); // turns s2 off
  await olderSave(agent.gapSwap, [s1]); // turns s2 off and s1 on
  await olderSave(agent.gapOn, [s1, s2]); // turns s1 on again
  await olderSave(agent.kept, [s1]); // read s1 as on, saved it unchanged
  // A word older than the off pair it would undo.
  await olderSave(agent.early, [s1], "2026-11-30T00:00:00Z");
  await client.query(
    "DELETE FROM agent_workspace_mcp_servers WHERE agent_id = $1",
    [agent.early],
  );

  // Turned off by this release, then on, off and on again from an earlier
  // console. Each receipt is ten seconds after the one before.
  await saveHere("flipOn", [s2]);
  await olderSave(agent.flipOn, [s1, s2], secondsFromNow(10));
  await olderSave(agent.flipOn, [s2], secondsFromNow(20));
  await olderSave(agent.flipOn, [s1, s2], secondsFromNow(30));
  // Off since the default-on migration, then on and off again from an
  // earlier console: the oldest word is on, the newest off.
  await offRow(agent.flipOff, s1);
  await olderSave(agent.flipOff, [s1], "2026-12-02T00:00:00Z");
  await olderSave(agent.flipOff, [], "2026-12-03T00:00:00Z");
  // A save that failed: its receipt names a change that never happened.
  await offRow(agent.failedGap, s1);
  await onRow(agent.failedGap, s2);
  await writeReceipt(agent.failedGap, [s2], [s1], undefined, "failed");

  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  // An agent with no monthly budget starts no session.
  await client.exec(
    "INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd) SELECT workspace_id, 'agent', id, 1 FROM agents",
  );
  // Starting a session reads columns later migrations add.
  for (const name of NAMES) session[name] = await sessionOf(name);
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

test("a server turned off from an earlier console in the gap is off here, at the start and in the egress", async () => {
  expect(await pairs("gapOff")).toEqual({ on: [], off: ["s1", "s2"] });
  expect(await start("gapOff")).toEqual([]);
  expect(await egressOn("gapOff", "s1")).toBe(false);
  expect(await egressOn("gapOff", "s2")).toBe(false);

  expect(await pairs("gapSwap")).toEqual({ on: ["s1"], off: ["s2"] });
  expect(await start("gapSwap")).toEqual(["s1"]);
  expect(await egressOn("gapSwap", "s1")).toBe(true);
  expect(await egressOn("gapSwap", "s2")).toBe(false);
});

test("a server turned on again from an earlier console in the gap is on here, and in one table only", async () => {
  expect(await pairs("gapOn")).toEqual({ on: ["s1", "s2"], off: [] });
  expect(await start("gapOn")).toEqual(["s1", "s2"]);
  expect(await egressOn("gapOn", "s1")).toBe(true);
  expect(await both("gapOn")).toBe(0);
});

test("an off pair an earlier console read as on and saved unchanged stays off, and leaves the table it reads", async () => {
  expect(await pairs("kept")).toEqual({ on: [], off: ["s1"] });
  expect(await start("kept")).toEqual(["s2"]);
  expect(await egressOn("kept", "s1")).toBe(false);
});

test("a word older than the off pair leaves the pair off", async () => {
  expect(await pairs("early")).toEqual({ on: [], off: ["s1"] });
  expect(await start("early")).toEqual(["s2"]);
});

test("a pair turned off, on, off and on again ends as the newest receipt says, not the oldest", async () => {
  expect(await pairs("flipOn")).toEqual({ on: ["s1", "s2"], off: [] });
  expect(await start("flipOn")).toEqual(["s1", "s2"]);
  expect(await both("flipOn")).toBe(0);
});

test("a pair off, turned on and off again by an earlier console stays off, and the oldest word does not turn it on", async () => {
  expect(await pairs("flipOff")).toEqual({ on: [], off: ["s1"] });
  expect(await start("flipOff")).toEqual(["s2"]);
});

test("a failed save's receipt written before the migration moves no pair", async () => {
  expect(await pairs("failedGap")).toEqual({ on: ["s2"], off: ["s1"] });
  expect(await start("failedGap")).toEqual(["s2"]);
});

test("running the migration again changes nothing", async () => {
  const sql = readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), "utf8");
  const was = await tables();
  for (const statement of sql.split("--> statement-breakpoint")) {
    await client.exec(statement);
  }
  expect(await tables()).toEqual(was);
  expect(was.off).toHaveLength(7);
});

test("after the migration, a save from an earlier console takes effect at once", async () => {
  expect(await start("after")).toEqual(["s1", "s2"]);
  await olderSave(agent.after, [s2]);
  // s1 had no row there, so the earlier console showed it off: no word.
  expect(await pairs("after")).toEqual({ on: ["s2"], off: [] });
  await olderSave(agent.after, []);
  expect(await pairs("after")).toEqual({ on: [], off: ["s2"] });
  expect(await start("after")).toEqual(["s1"]);
  expect(await egressOn("after", "s2")).toBe(false);
  await olderSave(agent.after, [s1, s2]);
  expect(await pairs("after")).toEqual({ on: ["s1", "s2"], off: [] });
  expect(await start("after")).toEqual(["s1", "s2"]);
  expect(await egressOn("after", "s2")).toBe(true);
  expect(await both("after")).toBe(0);
});

test("a save here of the servers already on mends a pair left in both tables", async () => {
  const store = createPostgresAgentWorkspaceMcpStore(db);
  // No receipt: nothing but a row written beside the off pair.
  await onRow(agent.kept, s1);
  expect(await both("kept")).toBe(1);
  const saved = await store.put({
    workspaceId,
    agentId: agent.kept,
    serverIds: [s2],
    userId: admin,
    principal: { ownerId: workspaceId } as Principal,
    managerRoles: ["admin"],
  });
  expect(saved).toMatchObject({ outcome: "saved" });
  expect(await pairs("kept")).toEqual({ on: ["s2"], off: ["s1"] });
  expect(await both("kept")).toBe(0);
  // Saved again unchanged, it writes nothing.
  expect(
    await store.put({
      workspaceId,
      agentId: agent.kept,
      serverIds: [s2],
      userId: admin,
      principal: { ownerId: workspaceId } as Principal,
      managerRoles: ["admin"],
    }),
  ).toEqual({ outcome: "saved", receiptId: null });
});

test("saves from this release and from an earlier console in turn leave the pair as the newest receipt says", async () => {
  await saveHere("swing", [s2]);
  expect(await pairs("swing")).toEqual({ on: ["s2"], off: ["s1"] });
  await olderSave(agent.swing, [s1, s2]);
  expect(await pairs("swing")).toEqual({ on: ["s1", "s2"], off: [] });
  await saveHere("swing", [s2]);
  expect(await pairs("swing")).toEqual({ on: ["s2"], off: ["s1"] });
  await olderSave(agent.swing, [s1, s2]);
  expect(await pairs("swing")).toEqual({ on: ["s1", "s2"], off: [] });
  expect(await start("swing")).toEqual(["s1", "s2"]);
  await olderSave(agent.swing, [s2]);
  expect(await pairs("swing")).toEqual({ on: ["s2"], off: ["s1"] });
  expect(await start("swing")).toEqual(["s2"]);
});

test("a failed save's receipt written after the migration moves no pair", async () => {
  await writeReceipt(agent.afterFailed, [s1, s2], [s2], undefined, "failed");
  expect(await pairs("afterFailed")).toEqual({ on: [], off: [] });
  expect(await start("afterFailed")).toEqual(["s1", "s2"]);
});

test("deleting a server takes its off pairs and its rows", async () => {
  expect(await pairs("gapSwap")).toEqual({ on: ["s1"], off: ["s2"] });
  const store = createPostgresWorkspaceMcpStore(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const deleted = await store.delete({
    actorUserId: admin,
    principal: { ownerId: workspaceId } as Principal,
    workspaceId,
    serverId: s2,
  });
  expect(deleted.outcome).toBe("deleted");
  const left = await client.query<{ n: number }>(
    `SELECT (SELECT count(*) FROM agent_workspace_mcp_servers WHERE server_id = $1)
       + (SELECT count(*) FROM agent_workspace_mcp_servers_off WHERE server_id = $1) AS n`,
    [s2],
  );
  expect(Number(left.rows[0]?.n)).toBe(0);
  expect(await pairs("gapSwap")).toEqual({ on: ["s1"], off: [] });
});
