import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { EgressLogReadStore } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresEgressLogRead } from "./egress-log-reads.ts";

const SESSIONS = 1_000;
const TURNS_EACH = 10;
const TURNS = SESSIONS * TURNS_EACH;
/** One agent's records: four addresses reached a turn, one refused. */
const REACHED = TURNS * 4;
const PAGE = 100;

type Page = NonNullable<Awaited<ReturnType<EgressLogReadStore["list"]>>>;
type Line = Page["items"][number];
type Query = Omit<
  Parameters<EgressLogReadStore["list"]>[0],
  "workspaceId" | "viewer" | "limit" | "cursor"
>;

/** What one record of the tables says, read plainly. */
type Kept = {
  result: "reached" | "denied";
  host: string;
  route: string;
  session: string;
  turn: string;
  last: string;
  requests: number;
  shown: boolean;
};

// The order and the cursor both lean on the database's own collation, so
// this runs on PostgreSQL where the run has one, else on PGlite.
describe("an agent's access log over tens of thousands of records", () => {
  let db: Database;
  let close: () => Promise<void>;
  let agentId: string;
  let kept: Kept[];
  const workspaceId = randomUUID();
  const reader = randomUUID();
  const owner = randomUUID();

  beforeAll(async () => {
    if (testDatabaseUrl()) {
      const database = await createTempDatabase({ prefix: "egress_log" });
      const pool = new Pool({ connectionString: database.url, max: 2 });
      db = drizzle(pool, { schema }) as unknown as Database;
      close = async () => {
        await pool.end();
        await database.drop();
      };
    } else {
      const client = await migratedPGlite();
      db = drizzlePGlite(client, { schema }) as unknown as Database;
      close = () => client.close();
    }
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    const [release] = await db
      .select({ agentId: schema.agentReleases.agentId })
      .from(schema.agentReleases)
      .where(eq(schema.agentReleases.id, releaseId));
    if (!release) throw new Error("no fixture agent");
    agentId = release.agentId;
    for (const id of [reader, owner]) {
      await db.insert(schema.users).values({
        id,
        email: `${id}@example.com`,
        displayName: "someone",
      });
      await db
        .insert(schema.memberships)
        .values({ workspaceId, userId: id, role: "member" });
    }
    // Whom the agent's sessions are open to but for their owners' own.
    const [agent] = await db
      .select({ teamId: schema.agents.managingTeamId })
      .from(schema.agents)
      .where(eq(schema.agents.id, agentId));
    if (!agent?.teamId) throw new Error("no managing team");
    await db.insert(schema.memberTeamMembers).values({
      id: randomUUID(),
      workspaceId,
      teamId: agent.teamId,
      userId: reader,
    });
    await db.execute(sql`CREATE TABLE seeded AS
      SELECT n, gen_random_uuid() AS id, 'att_' || gen_random_uuid() AS attempt
      FROM generate_series(0, ${SESSIONS - 1}::int) n`);
    await db.execute(sql`
      INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, repository_mode, ${sql.raw(SESSION_PIN_SQL_COLUMNS)})
      SELECT id, ${workspaceId}::text, ${workspaceId}::uuid, ${releaseId}, ${owner}::uuid, 'none', ${sql.raw(sessionPinSqlValues())}
      FROM seeded`);
    // Every third is its owner's alone.
    await db.execute(sql`
      INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision)
      SELECT id, ${workspaceId}::text, ${workspaceId}::uuid,
        CASE WHEN n % 3 = 0 THEN 'private' ELSE 'workspace' END, 1
      FROM seeded`);
    await db.execute(sql`
      INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at)
      SELECT attempt, id, 'exe', 1, 1, 0, 'running', now() FROM seeded`);
    await db.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, attempt_id)
      SELECT id, t, 'hi', 'completed', attempt
      FROM seeded, generate_series(1, ${TURNS_EACH}::int) t`);
    // Names a collation may put in another order than their characters do, one
    // only hidden sessions reached, a registry every turn did, and the rest.
    await db.execute(sql`
      INSERT INTO egress_accesses (id, workspace_id, agent_id, session_id, attempt_id, turn_id, route, route_ref, host, port, network, first_allowed_at, last_at, connections, bytes_sent, bytes_received)
      SELECT gen_random_uuid(), ${workspaceId}::uuid, ${agentId}::uuid, s.id, s.attempt, t.id,
        CASE WHEN k = 0 THEN 'packages' ELSE 'forward' END,
        CASE WHEN k = 0 THEN 'npm' END,
        CASE WHEN k = 0 THEN 'registry.npmjs.org'
          WHEN k = 1 AND s.n % 3 = 0 AND s.n < 60 THEN 'hidden.example.com'
          WHEN k = 1 AND s.n % 50 = 1 THEN (ARRAY['a-b.example.com', 'ab.example.com', 'a.b.example.com'])[1 + t.sequence % 3]
          ELSE 'h' || (((s.n * 10 + t.sequence) * 4 + k) * 7919) % 2000 || '.example.com' END,
        443, 'public', at, at + interval '1 minute', 1 + k, 10, 100
      FROM seeded s JOIN turns t ON t.session_id = s.id,
        generate_series(0, 3) k,
        LATERAL (SELECT '2026-10-01T00:00:00Z'::timestamptz + ((s.n * 31 + t.sequence * 7 + k) % 1440) * interval '1 hour' AS at) w`);
    await db.execute(sql`
      INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port, created_at)
      SELECT gen_random_uuid(), s.id, s.attempt, t.id,
        'd' || (s.n * 7 + t.sequence) % 300 || '.example.com', 443,
        '2026-10-01T00:00:00Z'::timestamptz + ((s.n * 17 + t.sequence) % 1440) * interval '1 hour'
      FROM seeded s JOIN turns t ON t.session_id = s.id`);
    await db.execute(sql`ANALYZE`);
    const shown = sql`s.n % 3 <> 0 AS shown`;
    kept = rowsOf<Kept>(
      await db.execute(sql`
        SELECT 'reached' AS result, a.host, a.route, a.session_id::text AS session,
          a.turn_id::text AS turn, to_char(a.last_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS last,
          a.connections::int AS requests, ${shown}
        FROM egress_accesses a JOIN seeded s ON s.id = a.session_id
        UNION ALL
        SELECT 'denied', d.host, '', d.session_id::text, d.turn_id::text,
          to_char(d.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 0, ${shown}
        FROM egress_denials d JOIN seeded s ON s.id = d.session_id`),
    );
  }, 120_000);

  afterAll(async () => {
    await close();
  }, 60_000);

  const read = async (query: Query & { limit: number; cursor?: string }) => {
    const page = await createPostgresEgressLogRead(db).list({
      agentId,
      ...query,
      workspaceId,
      viewer: { userId: reader, apiKeyId: null, agentIds: [agentId] },
    });
    if (page === null) throw new Error("no such agent");
    return page;
  };
  const nameOf = (line: Line) =>
    [line.host, line.result, line.result === "reached" ? line.route : ""].join(
      " ",
    );

  /** The lines as folding the records one by one makes them, by name. */
  function folded({ result, from, q }: Query) {
    const lines = new Map<
      string,
      { last: string; requests: number; turns: Set<string>; ids: Set<string> }
    >();
    for (const row of kept) {
      if (result !== undefined && row.result !== result) continue;
      if (from !== undefined && row.last < from) continue;
      if (q !== undefined && !`${row.host}:443`.includes(q)) continue;
      const name = `${row.host} ${row.result} ${row.route}`;
      const line = lines.get(name) ?? {
        last: "",
        requests: 0,
        turns: new Set(),
        ids: new Set(),
      };
      lines.set(name, line);
      if (row.last > line.last) line.last = row.last;
      line.requests += row.requests;
      if (!row.shown) continue;
      line.turns.add(row.turn);
      line.ids.add(row.session);
    }
    return lines;
  }

  test.each<[string, Query]>([
    ["no filter", {}],
    ["one result", { result: "denied" }],
    ["a date on", { result: "reached", from: "2026-11-15" }],
    ["part of an address", { q: "b.example.com:44" }],
  ])(
    "[보안] %s: the pages end to end are every line once, with everyone's requests and the reader's own turns and sessions",
    async (_, query) => {
      const walked: Line[] = [];
      let cursor: string | null = null;
      do {
        const page: Page = await read({
          ...query,
          limit: PAGE,
          ...(cursor === null ? {} : { cursor }),
        });
        walked.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor !== null && walked.length < 5_000);
      const expected = folded(query);
      expect(expected.size).toBeGreaterThan(0);
      expect(walked.map(nameOf).sort()).toEqual([...expected.keys()].sort());
      const days = walked.map((line) => line.last_on);
      expect(days).toEqual([...days].sort().reverse());
      const whole = await read({ ...query, limit: 5_000 });
      expect(walked).toEqual(whole.items);
      for (const line of walked) {
        const of = expected.get(nameOf(line));
        if (!of) throw new Error("a line of nothing");
        expect({
          last: line.last_on,
          turns: line.turns,
          sessions: line.sessions?.length,
          ...(line.result === "reached" && { requests: line.requests }),
        }).toEqual({
          last: of.last,
          turns: of.ids.size === 0 ? undefined : of.turns.size,
          sessions: of.ids.size === 0 ? undefined : Math.min(of.ids.size, 3),
          ...(line.result === "reached" && { requests: of.requests }),
        });
        for (const { id } of line.sessions ?? []) {
          expect(of.ids.has(id)).toBe(true);
        }
      }
    },
    120_000,
  );

  test("a line only hidden sessions made has their requests and neither turns nor sessions", async () => {
    const { items } = await read({ q: "hidden.example.com", limit: 10 });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ result: "reached", requests: 400 });
    expect(Object.keys(items[0] ?? {})).not.toContain("turns");
    expect(Object.keys(items[0] ?? {})).not.toContain("sessions");
  });

  test("a page of tens of thousands of records comes back; how long it took is told, not judged", async () => {
    const first = await read({ limit: PAGE });
    const took: string[] = [];
    for (const [name, query] of [
      ["first page", {}],
      ["second page", { cursor: first.nextCursor ?? "" }],
      ["denied only", { result: "denied" }],
      ["last 15 days", { from: "2026-11-15" }],
      ["part of an address", { q: "h12" }],
    ] as const) {
      const before = performance.now();
      const page = await read({ limit: PAGE, ...query });
      took.push(`${name} ${Math.round(performance.now() - before)} ms`);
      expect(page.items.length).toBeGreaterThan(0);
    }
    console.info(
      `egress log, one agent, ${REACHED} reached and ${TURNS} refused, ${testDatabaseUrl() ? "PostgreSQL" : "PGlite"}: ${took.join(", ")}`,
    );
  }, 120_000);
});
