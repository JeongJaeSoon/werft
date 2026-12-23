import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { migrationsThrough } from "../testing/migrations-through.ts";
import { agentsWithoutBudget } from "./agents-without-budget.ts";

// The newest migration of release v0.6.16, by name: db:restack renumbers
// migrations and not this file.
const V0_6_16 = "_repository_docker_notices";

let client: PGlite;
let folder: string;
let db: Database;
const workspaceId = randomUUID();
const [kim, left] = [randomUUID(), randomUUID()];

async function agent(
  name: string,
  limit: { cost: number | null; tokens: number | null } | null,
  status = "active",
): Promise<string> {
  const id = randomUUID();
  await fixtureAgent(
    db,
    {
      id,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${id.slice(0, 8)}`,
      name,
    },
    { userId: kim },
  );
  await client.query("UPDATE agents SET status = $2 WHERE id = $1", [
    id,
    status,
  ]);
  if (limit !== null) {
    await client.query(
      `INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd, tokens)
       VALUES ($1, 'agent', $2, $3, $4)`,
      [workspaceId, id, limit.cost, limit.tokens],
    );
  }
  return id;
}

const call = (agentId: string, cost: number, daysAgo: number) =>
  client.query(
    `INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
       root_kind, connection_id, path, model, max_tokens, max_request_bytes,
       state, exchange_id, expires_at, usage, cost_usd, tokens, created_at,
       started_at, ended_at)
     SELECT $1::uuid, $2, $3, convert_to($1::text, 'UTF8'), 'none', 'conn',
       '/v1/messages', 'model', 100, 1000, 'settled', $4,
       t.at + interval '1 minute', '{}', $5, 10, t.at, t.at, t.at
     FROM (SELECT now() - make_interval(days => $6) AS at) t`,
    [randomUUID(), workspaceId, agentId, randomUUID(), cost, daysAgo],
  );

async function admin(id: string, name: string): Promise<void> {
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1::uuid, $1::text || '@example.invalid', $2)",
    [id, name],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [workspaceId, id],
  );
}

beforeAll(async () => {
  const tag = readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith(V0_6_16),
  )?.tag;
  if (tag === undefined) throw new Error("v0.6.16's last migration is gone");
  client = new PGlite();
  folder = migrationsThrough(tag);
  await migrate(drizzle(client), { migrationsFolder: folder });
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'w', 'Acme')",
    [workspaceId],
  );
  await admin(kim, "Kim");
  await admin(left, "Left");
  await client.query(
    "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    [left],
  );
});

afterAll(async () => {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
});

test("on v0.6.16's schema, every agent in use with no dollar budget is listed, the most spent first, with its live admins and its cost since the day", async () => {
  const unset = await agent("unset", null);
  const tokensOnly = await agent("tokens only", { cost: null, tokens: 5_000 });
  const zero = await agent("zero", { cost: 0, tokens: null });
  await agent("budgeted", { cost: 0.5, tokens: null });
  await agent("archived", null, "archived");
  await client.query(
    "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
    [workspaceId, zero, left],
  );
  await call(tokensOnly, 1.25, 3);
  await call(tokensOnly, 40, 31);
  await call(zero, 2, 1);

  const row = (id: string, name: string, costUsd: number) => ({
    workspace: "Acme",
    id,
    name,
    admins: ["Kim"],
    costUsd,
  });
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1_000);
  expect(await agentsWithoutBudget(db, since)).toEqual([
    row(zero, "zero", 2),
    row(tokensOnly, "tokens only", 1.25),
    row(unset, "unset", 0),
  ]);
});
