import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";

let client: PGlite;
const workspaceId = randomUUID();
const team = { a: randomUUID(), b: randomUUID(), holding: randomUUID() };
type Team = keyof typeof team;

/** A new agent that `now` manages. */
async function agent(now: Team): Promise<string> {
  const id = randomUUID();
  await client.query(
    "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, $3, gen_random_uuid()::text, 'agent')",
    [id, workspaceId, team[now]],
  );
  return id;
}

const move = (id: string, to: Team) =>
  client.query("UPDATE agents SET managing_team_id = $2 WHERE id = $1", [
    id,
    team[to],
  ]);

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

/** The agent's last change as `[from, to, at, record]`. */
async function change(agentId: string) {
  const { rows } = await client.query<{
    from_team_id: string;
    to_team_id: string;
    at: string;
    record: unknown;
  }>(
    `SELECT from_team_id, to_team_id, changed_at::text AS at, record
     FROM agent_team_changes WHERE agent_id = $1`,
    [agentId],
  );
  return rows.map((row) => [
    nameOf(row.from_team_id),
    nameOf(row.to_team_id),
    row.at,
    row.record,
  ]);
}

beforeAll(async () => {
  client = await migratedPGlite();
  await client.exec("SET TIME ZONE 'UTC'");
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'w', 'w')",
    [workspaceId],
  );
  for (const [name, id] of Object.entries(team)) {
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name, holds_unassigned) VALUES ($1, $2, $3, $4)",
      [id, workspaceId, name, name === "holding"],
    );
  }
  // An agent's managers are not what is under test.
  await client.exec(
    "ALTER TABLE agents DISABLE TRIGGER agents_managing_team_keep_one; ALTER TABLE agents DISABLE TRIGGER agents_start_with_admin",
  );
});

afterAll(() => client.close());

describe("the periods a team managed an agent", () => {
  test("a new agent starts with one period", async () => {
    const id = await agent("b");
    expect(await periods(id)).toEqual([["b", "-infinity", "infinity"]]);
    expect(await change(id)).toEqual([]);
  });

  test("a change ends the period and starts the next at one moment", async () => {
    const id = await agent("a");
    await move(id, "b");
    const [first, second, ...rest] = await periods(id);
    expect(rest).toEqual([]);
    expect(first).toEqual(["a", "-infinity", String(second?.[1])]);
    expect(second).toEqual(["b", String(first?.[2]), "infinity"]);
    expect(String(second?.[1])).toStartWith("20");
    expect(await change(id)).toEqual([["a", "b", second?.[1], null]]);
  });

  test("a second change is looked through anew", async () => {
    const id = await agent("b");
    await move(id, "a");
    await client.query(
      `UPDATE agent_team_changes SET record = '{}', connections_reviewed_at = now(),
         repositories_reviewed_at = now(), routines_reviewed_at = now(), keys_reviewed_at = now()
       WHERE agent_id = $1`,
      [id],
    );
    await move(id, "b");
    const start = (await periods(id)).at(-1)?.[1];
    expect(await change(id)).toEqual([["a", "b", start, null]]);
    const { rows } = await client.query(
      `SELECT connections_reviewed_at AS c, repositories_reviewed_at AS r,
         routines_reviewed_at AS o, keys_reviewed_at AS k
       FROM agent_team_changes WHERE agent_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ c: null, r: null, o: null, k: null }]);
  });

  test("a write that keeps the team changes no period", async () => {
    const id = await agent("a");
    await move(id, "b");
    const was = await periods(id);
    await client.query(
      "UPDATE agents SET name = 'other', managing_team_id = managing_team_id WHERE id = $1",
      [id],
    );
    expect(await periods(id)).toEqual(was);
  });

  test("the first team of an agent that had none takes the time before it", async () => {
    const id = await agent("holding");
    await move(id, "a");
    expect(await periods(id)).toEqual([["a", "-infinity", "infinity"]]);
  });
});
