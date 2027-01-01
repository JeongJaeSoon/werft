import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import {
  type Caller,
  callerFor,
  createAgentProactiveService,
  createAuthorizationPolicy,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

let client: PGlite;
let db: Database;
let service: ReturnType<typeof createAgentProactiveService>;
const workspaceId = randomUUID();
let agentId: string;
const people = {
  admin: randomUUID(),
  agentAdmin: randomUUID(),
  teamMember: randomUUID(),
  otherTeamMember: randomUUID(),
  disabled: randomUUID(),
};

async function person(id: string, role: WorkspaceRole, disabled = false) {
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [id, `u-${id.slice(0, 8)}@example.invalid`],
  );
  await client.query(
    `INSERT INTO memberships (workspace_id, user_id, role, disabled_at)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END)`,
    [workspaceId, id, role, disabled],
  );
}

const web = (userId: string, role: WorkspaceRole): Caller =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );

// An owner's own key, on the API: whoever holds it is no console
// session.
const adminKey = (): Caller =>
  callerFor(
    {
      kind: "api_key",
      id: randomUUID(),
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: [...scopesForRole("owner")],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: people.admin },
  );

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
  );
  await person(people.admin, "owner");
  await person(people.agentAdmin, "member");
  await person(people.teamMember, "member");
  await person(people.otherTeamMember, "member");
  await person(people.disabled, "owner", true);
  agentId = await fixtureAgent(
    db,
    {
      id: randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "proposer",
      name: "Proposer",
    },
    { userId: people.agentAdmin },
  );
  await joinFixtureTeam(db, workspaceId, people.teamMember);
  const otherTeam = randomUUID();
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'other')",
    [otherTeam, workspaceId],
  );
  await client.query(
    "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, $4, 'manager')",
    [randomUUID(), workspaceId, otherTeam, people.otherTeamMember],
  );
  await client.query(
    "INSERT INTO conversation_runtime_reports (id, turns_at_once, reported_at) VALUES (true, 1, now())",
  );
  service = createAgentProactiveService({
    authorization: createAuthorizationPolicy({
      identity: schema.createDatabaseIdentityReader(db),
      agents: schema.createDatabaseAgentAuthority(db),
    }),
    store: schema.createPostgresAgentProactiveStore(db),
  });
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function proactiveEnabled() {
  const { rows } = await client.query<{ on: boolean }>(
    "SELECT proactive_enabled AS on FROM agents WHERE id = $1",
    [agentId],
  );
  return rows[0]?.on;
}

async function refusal(work: Promise<unknown>) {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof SessionServiceError)) {
    throw error ?? new Error("no refusal");
  }
  return {
    code: error.code,
    reason: (error.details as { reason_code?: string } | undefined)
      ?.reason_code,
  };
}

describe("who reads and changes an agent's speaking first", () => {
  const ALLOWED = {
    "a workspace owner": web(people.admin, "owner"),
    "a manager of the agent": web(people.agentAdmin, "member"),
    "a member of the managing team": web(people.teamMember, "member"),
  };
  // Outside the agent, a person is not told it exists.
  const REFUSED: [string, Caller, "NOT_FOUND" | "FORBIDDEN"][] = [
    [
      "a member of another team",
      web(people.otherTeamMember, "member"),
      "NOT_FOUND",
    ],
    ["a disabled account", web(people.disabled, "owner"), "FORBIDDEN"],
    ["an API key", adminKey(), "FORBIDDEN"],
  ];

  test.each(Object.entries(ALLOWED))(
    "%s reads it and turns it off and on",
    async (_who, caller) => {
      await client.query(
        "UPDATE agents SET proactive_enabled = true, conversation_rollout = 'on' WHERE id = $1",
        [agentId],
      );
      expect(await service.read(caller, agentId)).toEqual({
        state: "on",
        listening_until: null,
        can_manage: true,
        switches_mention_path: false,
        unavailable: null,
      });
      expect((await service.set(caller, agentId, false)).state).toBe("off");
      expect(await proactiveEnabled()).toBe(false);
      expect((await service.set(caller, agentId, true)).state).toBe("on");
      expect(await proactiveEnabled()).toBe(true);
    },
  );

  test.each(REFUSED)(
    "%s is refused both and nothing changes",
    async (_who, caller, readCode) => {
      await client.query(
        "UPDATE agents SET proactive_enabled = true, conversation_rollout = 'on' WHERE id = $1",
        [agentId],
      );
      const read = await refusal(service.read(caller, agentId));
      const write = await refusal(service.set(caller, agentId, false));

      expect([read.code, write.code]).toEqual([readCode, "FORBIDDEN"]);
      expect(await proactiveEnabled()).toBe(true);
    },
  );

  test("an agent of another workspace is not found", async () => {
    expect(
      await refusal(service.read(web(people.admin, "owner"), randomUUID())),
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("what a reader is told", () => {
  test("a person's off switch says that turning on raises it, and a missing runtime says why it cannot", async () => {
    await client.query(
      "UPDATE agents SET proactive_enabled = true, conversation_rollout = 'shadow', conversation_shadow_since = NULL WHERE id = $1",
      [agentId],
    );
    await client.query("DELETE FROM conversation_runtime_reports");
    const admin = web(people.admin, "owner");

    expect(await service.read(admin, agentId)).toEqual({
      state: "off",
      listening_until: null,
      can_manage: true,
      switches_mention_path: true,
      unavailable: "conversation_runtime_missing",
    });
    expect(await refusal(service.set(admin, agentId, true))).toEqual({
      code: "REVISION_CONFLICT",
      reason: "conversation_runtime_missing",
    });
    expect(await proactiveEnabled()).toBe(true);
  });

  test("the first day says when it ends", async () => {
    await client.query(
      "UPDATE agents SET proactive_enabled = true, conversation_rollout = 'shadow', conversation_shadow_since = '2026-12-22T05:10:00Z' WHERE id = $1",
      [agentId],
    );
    expect(
      await service.read(web(people.admin, "owner"), agentId),
    ).toMatchObject({
      state: "listening",
      listening_until: "2026-12-23T05:10:00.000Z",
    });
  });
});
