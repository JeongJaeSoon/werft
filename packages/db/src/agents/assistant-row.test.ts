import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";

let client: PGlite;
const workspaceId = randomUUID();
const otherWorkspaceId = randomUUID();
const teamId = randomUUID();
const userId = randomUUID();

const insert = (
  kind: "agent" | "assistant",
  team: string | null,
  workspace = workspaceId,
) => {
  const id = randomUUID();
  return client
    .query(
      "INSERT INTO agents (id, workspace_id, managing_team_id, kind, slug, name, github_enabled, packages_enabled, docker_policy) VALUES ($1, $2, $3, $4, gen_random_uuid()::text, 'one', false, false, 'blocked')",
      [id, workspace, team, kind],
    )
    .then(() => id);
};

const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: { constraint?: string }) => error.constraint ?? "no constraint",
  );

const remove = (id: string) =>
  client.query(
    "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
    [id, userId],
  );

beforeAll(async () => {
  client = await migratedPGlite();
  for (const id of [workspaceId, otherWorkspaceId]) {
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1::uuid, $1::text, 'ws')",
      [id],
    );
  }
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'team')",
    [teamId, workspaceId],
  );
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1::uuid, $1::text || '@example.test', 'one')",
    [userId],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [workspaceId, userId],
  );
}, 60_000);

afterAll(() => client.close());

test("a workspace has one assistant, and a new one only after it is deleted", async () => {
  const first = await insert("assistant", null);
  expect(await refusal(insert("assistant", null))).toBe(
    "agents_one_assistant_idx",
  );
  const elsewhere = await insert("assistant", null, otherWorkspaceId);
  await remove(first);
  const second = await insert("assistant", null);
  await remove(second);
  await remove(elsewhere);
});

test("only the assistant is without a managing team", async () => {
  expect(await refusal(insert("agent", null))).toBe(
    "agents_managing_team_id_check",
  );
  expect(await refusal(insert("assistant", teamId))).toBe(
    "agents_managing_team_id_check",
  );
});

test("the assistant has no team period, no manager row and no additional team", async () => {
  const id = await insert("assistant", null);
  const { rows } = await client.query(
    "SELECT 1 FROM agent_team_periods WHERE agent_id = $1",
    [id],
  );
  expect(rows).toEqual([]);
  expect(
    await refusal(
      client.query(
        "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
        [workspaceId, id, userId],
      ),
    ),
  ).toBe("agent_admins_not_of_assistant");
  expect(
    await refusal(
      client.query(
        "INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES ($1, $2, $3)",
        [workspaceId, id, teamId],
      ),
    ),
  ).toBe("agent_admin_teams_not_of_assistant");
  await remove(id);
});

test("an agent never becomes the assistant, nor the assistant an agent", async () => {
  await client.query("BEGIN");
  const agent = await insert("agent", teamId);
  await client.query(
    "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
    [workspaceId, agent, userId],
  );
  await client.query("COMMIT");
  const assistant = await insert("assistant", null);
  expect(
    await refusal(
      client.query(
        "UPDATE agents SET kind = 'assistant', managing_team_id = NULL WHERE id = $1",
        [agent],
      ),
    ),
  ).toBe("agents_keep_kind");
  expect(
    await refusal(
      client.query(
        "UPDATE agents SET kind = 'agent', managing_team_id = $2 WHERE id = $1",
        [assistant, teamId],
      ),
    ),
  ).toBe("agents_keep_kind");
  await remove(assistant);
});
