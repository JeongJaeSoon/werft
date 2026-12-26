import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "20261225150248_agent_team_periods";
const T1 = "2026-10-01T00:00:00+00:00";
const T2 = "2026-11-01T00:00:00+00:00";

let client: PGlite;
let before: string;
const workspaceId = randomUUID();
const team = { a: randomUUID(), b: randomUUID(), holding: randomUUID() };
type Team = keyof typeof team;

/** An agent `now` manages, with a receipt for each of these moves. */
async function agent(
  now: Team,
  moves: { at: string; from: Team | null; to: Team | null; status?: string }[],
): Promise<string> {
  const id = randomUUID();
  await client.query(
    "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, $3, gen_random_uuid()::text, 'agent')",
    [id, workspaceId, team[now]],
  );
  for (const { at, from, to, status = "succeeded" } of moves) {
    await client.query(
      `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result, created_at)
       VALUES ($1, $2, 'set_agent_managing_team', $3, $4, $5, $6)`,
      [
        randomUUID(),
        workspaceId,
        JSON.stringify({ resource: { kind: "agent", id } }),
        status,
        JSON.stringify({ from: from && team[from], to: to && team[to] }),
        at,
      ],
    );
  }
  return id;
}

const nameOf = (id: string) =>
  Object.entries(team).find(([, value]) => value === id)?.[0];

/** The agent's periods as `[team, start, end]`, oldest first. */
async function periods(agentId: string) {
  const { rows } = await client.query<{
    team_id: string;
    started: string;
    ended: string;
  }>(
    `SELECT team_id, started_at::text AS started, ended_at::text AS ended
     FROM agent_team_periods WHERE agent_id = $1 ORDER BY started_at`,
    [agentId],
  );
  return rows.map(({ team_id, started, ended }) => [
    nameOf(team_id),
    started,
    ended,
  ]);
}

/** Each agent's last change as `[from, to, at, record]`. */
async function changes() {
  const { rows } = await client.query<{
    agent_id: string;
    from_team_id: string;
    to_team_id: string;
    at: string;
    record: unknown;
  }>(
    `SELECT agent_id, from_team_id, to_team_id, changed_at::text AS at, record
     FROM agent_team_changes`,
  );
  return Object.fromEntries(
    rows.map((row) => [
      row.agent_id,
      [nameOf(row.from_team_id), nameOf(row.to_team_id), row.at, row.record],
    ]),
  );
}

const agents: Record<string, string> = {};

beforeAll(async () => {
  client = new PGlite();
  await client.exec("SET TIME ZONE 'UTC'");
  before = migrationsThrough(MIGRATION, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // An agent's admins and the workspace itself are not what is under test.
  await client.exec("SET session_replication_role = replica");
  for (const [name, id] of Object.entries(team)) {
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name, holds_unassigned) VALUES ($1, $2, $3, $4)",
      [id, workspaceId, name, name === "holding"],
    );
  }
  const ab = { at: T1, from: "a", to: "b" } as const;
  agents.still = await agent("a", []);
  agents.moved = await agent("b", [ab]);
  agents.back = await agent("a", [ab, { at: T2, from: "b", to: "a" }]);
  agents.refused = await agent("a", [{ ...ab, status: "failed" }]);
  agents.assigned = await agent("b", [
    { at: T1, from: "holding", to: "a" },
    { at: T2, from: "a", to: "b" },
  ]);
  agents.wasNone = await agent("b", [
    { at: T1, from: "a", to: null },
    { at: T2, from: null, to: "b" },
  ]);
  agents.unassigned = await agent("holding", []);
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  // Its foreign keys and triggers hold from here on.
  await client.query(
    "SELECT set_config('session_replication_role', $1, false)",
    ["origin"],
  );
  await client.exec(
    "ALTER TABLE agents DISABLE TRIGGER agents_managing_team_keep_one; ALTER TABLE agents DISABLE TRIGGER agents_start_with_admin",
  );
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

const S1 = "2026-10-01 00:00:00+00";
const S2 = "2026-11-01 00:00:00+00";

describe(MIGRATION, () => {
  test.each([
    ["still", [["a", "-infinity", "infinity"]]],
    ["refused", [["a", "-infinity", "infinity"]]],
    [
      "moved",
      [
        ["a", "-infinity", S1],
        ["b", S1, "infinity"],
      ],
    ],
    [
      "back",
      [
        ["a", "-infinity", S1],
        ["b", S1, S2],
        ["a", S2, "infinity"],
      ],
    ],
    // The time with no team is the next team's.
    [
      "assigned",
      [
        ["a", "-infinity", S2],
        ["b", S2, "infinity"],
      ],
    ],
    [
      "wasNone",
      [
        ["a", "-infinity", S1],
        ["b", S1, "infinity"],
      ],
    ],
    ["unassigned", [["holding", "-infinity", "infinity"]]],
  ])("fills the periods of an agent that was: %s", async (name, expected) => {
    expect(await periods(agents[name] ?? "")).toEqual(expected);
  });

  test("remembers the last change of an agent moved before", async () => {
    expect(await changes()).toEqual({
      [agents.moved ?? ""]: ["a", "b", S1, null],
      [agents.back ?? ""]: ["b", "a", S2, null],
      [agents.assigned ?? ""]: ["a", "b", S2, null],
    });
  });

  test("a later change ends the period and starts the next at one moment", async () => {
    const id = agents.still ?? "";
    await client.query(
      "UPDATE agents SET managing_team_id = $2 WHERE id = $1",
      [id, team.b],
    );
    const [first, second, ...rest] = await periods(id);
    expect(rest).toEqual([]);
    expect(first).toEqual(["a", "-infinity", String(second?.[1])]);
    expect(second).toEqual(["b", String(first?.[2]), "infinity"]);
    expect(String(second?.[1])).toStartWith("20");
    expect((await changes())[id]).toEqual(["a", "b", second?.[1], null]);
  });

  test("a later change is looked through anew", async () => {
    const id = agents.back ?? "";
    await client.query(
      `UPDATE agent_team_changes SET record = '{}', connections_reviewed_at = now(),
         repositories_reviewed_at = now(), routines_reviewed_at = now(), keys_reviewed_at = now()
       WHERE agent_id = $1`,
      [id],
    );
    await client.query(
      "UPDATE agents SET managing_team_id = $2 WHERE id = $1",
      [id, team.b],
    );
    const start = (await periods(id)).at(-1)?.[1];
    expect((await changes())[id]).toEqual(["a", "b", start, null]);
    const { rows } = await client.query(
      `SELECT connections_reviewed_at AS c, repositories_reviewed_at AS r,
         routines_reviewed_at AS o, keys_reviewed_at AS k
       FROM agent_team_changes WHERE agent_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ c: null, r: null, o: null, k: null }]);
  });

  test("a write that keeps the team changes no period", async () => {
    const id = agents.moved ?? "";
    const was = await periods(id);
    await client.query(
      "UPDATE agents SET name = 'other', managing_team_id = managing_team_id WHERE id = $1",
      [id],
    );
    expect(await periods(id)).toEqual(was);
  });

  test("the first team of an agent that had none takes the time before it", async () => {
    const id = agents.unassigned ?? "";
    await client.query(
      "UPDATE agents SET managing_team_id = $2 WHERE id = $1",
      [id, team.a],
    );
    expect(await periods(id)).toEqual([["a", "-infinity", "infinity"]]);
  });

  test("a new agent starts with one period", async () => {
    expect(await periods(await newAgent())).toEqual([
      ["b", "-infinity", "infinity"],
    ]);
  });
});

async function newAgent() {
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'w', 'w') ON CONFLICT DO NOTHING",
    [workspaceId],
  );
  return agent("b", []);
}
