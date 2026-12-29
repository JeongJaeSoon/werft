// Test fixtures only: workspace members, member teams, and the cast of the
// agent caller-limit and usage tests, written through the stores.
import { randomUUID } from "node:crypto";
import {
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AgentService,
  type Caller,
  callerFor,
  type TeamActor,
} from "@werft-ai/platform";
import { createPostgresTeamStore } from "../access-control/member-teams.ts";
import type { Database } from "../queries.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { joinFixtureTeam } from "./fixture-team.ts";
import { fixtureRelease } from "./spec-pins.ts";

/** A new user holding `role` in the workspace, as a web caller. */
export async function person(
  db: Database,
  workspaceId: string,
  role: WorkspaceRole,
  userId: string = randomUUID(),
): Promise<Caller> {
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: role,
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  return callerFor(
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
}

export const idOf = (caller: Caller) => caller.actor?.userId ?? "";

/** An owner of a new workspace, inside its `fixtureRelease`'s agent. */
export async function newWorkspaceAdmin(db: Database): Promise<Caller> {
  const workspaceId = randomUUID();
  await fixtureRelease(db, workspaceId);
  const admin = await person(db, workspaceId, "admin");
  await joinFixtureTeam(db, workspaceId, idOf(admin));
  return admin;
}

export type KeyOwner = Omit<Caller, "actor"> & { admin: Caller };

/**
 * A key of a new workspace, whose sessions and input are no person's, and the
 * workspace's `admin`, who answers what they ask: no key does.
 */
export async function newKeyOwner(db: Database): Promise<KeyOwner> {
  const admin = await newWorkspaceAdmin(db);
  const { actor: _, ...key } = callerFor(
    {
      kind: "api_key",
      id: admin.ownerId,
      owner_id: admin.ownerId,
      workspace_id: admin.ownerId,
      scopes: [...SESSION_SCOPE_VALUES],
    },
    { kind: "api" },
    randomUUID(),
  );
  return { ...key, admin };
}

/** A new member of the workspace, on its fixture team; their user id. */
export async function teamPerson(
  db: Database,
  workspaceId: string,
): Promise<string> {
  const userId = idOf(await person(db, workspaceId, "member"));
  await joinFixtureTeam(db, workspaceId, userId);
  return userId;
}

/** A new owner of the workspace, as a change of its settings names one. */
export const newAdmin = async (db: Database, workspaceId: string) => ({
  userId: idOf(await person(db, workspaceId, "admin")),
});

export const acting = (caller: Caller): TeamActor => ({
  principal: caller,
  workspaceId: caller.ownerId,
  userId: idOf(caller),
});

export async function newTeam(db: Database, by: Caller): Promise<string> {
  const result = await createPostgresTeamStore(db).create({
    actor: acting(by),
    receiptId: randomUUID(),
    teamId: randomUUID(),
    name: `team-${randomUUID()}`,
  });
  if (result.outcome !== "created") throw new Error(result.outcome);
  return result.team.id;
}

export async function joinTeam(
  db: Database,
  by: Caller,
  teamId: string,
  who: Caller,
  role?: "lead",
): Promise<void> {
  const teams = createPostgresTeamStore(db);
  const write = { actor: acting(by), teamId, userId: idOf(who) };
  await teams.addMember({ ...write, receiptId: randomUUID() });
  if (role) {
    const set = await teams.setMemberRole({
      ...write,
      receiptId: randomUUID(),
      role,
    });
    if (set.outcome !== "changed") throw new Error(set.outcome);
  }
}

/**
 * An owner, the managing team's lead and a plain member of it (both managers of
 * the agent), and a second team the lead is not in.
 */
export async function cast(
  db: Database,
  agents: AgentService,
  card: Parameters<AgentService["createAgent"]>[1]["card"],
) {
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: `ws-${workspaceId.slice(0, 8)}`,
    name: "ws",
  });
  const owner = await person(db, workspaceId, "admin");
  const lead = await person(db, workspaceId, "member");
  const member = await person(db, workspaceId, "member");
  const managing = await newTeam(db, owner);
  const other = await newTeam(db, owner);
  await joinTeam(db, owner, managing, lead, "lead");
  await joinTeam(db, owner, managing, member);
  const created = await agents.createAgent(owner, {
    slug: `agent-${randomUUID().slice(0, 8)}`,
    name: "재무 분석가",
    card,
    managing_team_id: managing,
  });
  return {
    workspaceId,
    owner,
    lead,
    member,
    managing,
    other,
    agentId: created.agent.id,
  };
}
