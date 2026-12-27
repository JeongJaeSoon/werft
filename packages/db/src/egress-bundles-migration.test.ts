import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const BUNDLES = (
  JSON.parse(
    readFileSync(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
  ) as { entries: { tag: string }[] }
).entries.find((entry) => entry.tag.endsWith("_egress_bundles"))?.tag;

let client: PGlite;
let before: string;
const ws = randomUUID();
const otherWs = randomUUID();
const userId = randomUUID();
let agentA: string;
let agentB: string;
type Old = {
  id: string;
  workspace: string;
  agent: string | null;
  host: string;
  port: number;
  network: "public" | "private";
  source: "console" | "env_import";
  by: string | null;
};
let rows: Old[];

beforeAll(async () => {
  if (BUNDLES === undefined) throw new Error("no egress bundles migration");
  client = new PGlite();
  before = migrationsThrough(BUNDLES, { exclusive: true });
  const db = drizzle(client) as unknown as Database;
  await migrate(drizzle(client), { migrationsFolder: before });
  for (const [id, slug] of [
    [ws, "egress"],
    [otherWs, "other"],
  ] as const) {
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)",
      [id, slug],
    );
  }
  const agent = async () => {
    const id = randomUUID();
    await fixtureAgent(db, {
      id,
      workspaceId: ws,
      managingTeamId: await fixtureTeam(db, ws),
      slug: `agent-${id.slice(0, 8)}`,
      name: "agent",
    });
    return id;
  };
  agentA = await agent();
  agentB = await agent();
  const old = (
    workspace: string,
    agent: string | null,
    host: string,
    over: Partial<Old> = {},
  ): Old => ({
    id: randomUUID(),
    workspace,
    agent,
    host,
    port: 443,
    network: "public",
    source: "console",
    by: userId,
    ...over,
  });
  rows = [
    old(ws, null, "docs.example.com", { source: "env_import", by: null }),
    old(ws, null, "wiki.corp.example", { port: 8443, network: "private" }),
    old(ws, agentA, "docs.example.com", { network: "private" }),
    old(ws, agentA, "pypi.org"),
    old(ws, agentB, "files.example.com"),
    old(otherWs, null, "docs.example.com"),
  ];
  for (const row of rows) {
    await client.query(
      "INSERT INTO workspace_egress_destinations (id, workspace_id, agent_id, host, port, network, source, created_by_user_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '2026-12-01T00:00:00Z')",
      [
        row.id,
        row.workspace,
        row.agent,
        row.host,
        row.port,
        row.network,
        row.source,
        row.by,
      ],
    );
  }
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("moving the allowed addresses into bundles", () => {
  test("each row is an allow of every method and path, in its place's bundle, with its id", async () => {
    const { rows: moved } = await client.query<{
      id: string;
      workspace: string;
      bundle: string;
      places: number;
      place: string | null;
      kind: string;
      host: string;
      port: number;
      methods: string[] | null;
      path_patterns: string[];
      network: string;
      source: string;
      by: string | null;
      created_at: Date;
    }>(
      `SELECT e.id, e.workspace_id AS workspace, b.name AS bundle,
         (SELECT count(*)::int FROM egress_bundle_places p WHERE p.bundle_id = b.id) AS places,
         (SELECT p.agent_id FROM egress_bundle_places p WHERE p.bundle_id = b.id LIMIT 1) AS place,
         e.kind, e.host, e.port, e.methods, e.path_patterns, e.network, e.source,
         e.created_by_user_id AS by, e.created_at
       FROM egress_bundle_entries e JOIN egress_bundles b ON b.id = e.bundle_id
       WHERE b.workspace_id = e.workspace_id`,
    );
    const byId = new Map(moved.map((row) => [row.id, row]));
    expect(moved).toHaveLength(rows.length);
    for (const row of rows) {
      expect(byId.get(row.id)).toEqual({
        id: row.id,
        workspace: row.workspace,
        bundle: row.agent === null ? "default" : `agent:${row.agent}`,
        places: 1,
        place: row.agent,
        kind: "allow",
        host: row.host,
        port: row.port,
        methods: null,
        path_patterns: [],
        network: row.network,
        source: row.source,
        by: row.by,
        created_at: new Date("2026-12-01T00:00:00Z"),
      });
    }
  });

  test("one bundle per place and workspace; another workspace's stays its own", async () => {
    const { rows: bundles } = await client.query<{
      workspace: string;
      name: string;
      entries: number;
    }>(
      "SELECT b.workspace_id AS workspace, b.name, count(e.id)::int AS entries FROM egress_bundles b LEFT JOIN egress_bundle_entries e ON e.bundle_id = b.id GROUP BY b.id",
    );
    const key = (row: { workspace: string; name: string }) =>
      `${row.workspace} ${row.name}`;
    const sorted = <T extends { workspace: string; name: string }>(all: T[]) =>
      [...all].sort((a, b) => (key(a) < key(b) ? -1 : 1));
    expect(sorted(bundles)).toEqual(
      sorted([
        { workspace: ws, name: "default", entries: 2 },
        { workspace: ws, name: `agent:${agentA}`, entries: 2 },
        { workspace: ws, name: `agent:${agentB}`, entries: 1 },
        { workspace: otherWs, name: "default", entries: 1 },
      ]),
    );
  });

  test("the old table goes later with its trigger and function, and takes no entry along", async () => {
    const { rows: old } = await client.query<{ names: number }>(
      `SELECT (SELECT count(*) FROM pg_class WHERE relname = 'workspace_egress_destinations')::int
         + (SELECT count(*) FROM pg_trigger WHERE tgname = 'workspace_egress_destinations_removed')::int
         + (SELECT count(*) FROM pg_proc WHERE proname = 'egress_destination_removed')::int AS names`,
    );
    expect(old[0]?.names).toBe(0);
    const { rows: entries } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM egress_bundle_entries",
    );
    expect(entries[0]?.n).toBe(rows.length);
  });
});
