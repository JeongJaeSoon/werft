import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentSummaries } from "../agents/agent-summaries.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentVersions,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { namedPeople } from "./user-names.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterAll(async () => {
  await client.close();
});

async function newWorkspace() {
  const id = randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
  return id;
}

async function member(
  workspaceId: string,
  displayName: (email: string) => string,
  disabled: { account?: Date; membership?: Date } = {},
) {
  const id = randomUUID();
  const email = `${id}@example.invalid`;
  await db.insert(users).values({
    id,
    email,
    displayName: displayName(email),
    passwordHash: "argon2id$placeholder",
    disabledAt: disabled.account ?? null,
  });
  await db.insert(memberships).values({
    workspaceId,
    userId: id,
    role: "member",
    disabledAt: disabled.membership ?? null,
  });
  return id;
}

test("[보안] a person is told by display name and whether they are active, and an email given as a name keeps what is before its @", async () => {
  const workspaceId = await newWorkspace();
  const at = new Date();
  const mina = await member(workspaceId, () => "Mina");
  const left = await member(workspaceId, () => "Left", { membership: at });
  const suspended = await member(workspaceId, () => "Out", { account: at });
  const blank = await member(workspaceId, () => " ");
  const byEmail = await member(workspaceId, (email) => email.toUpperCase());

  const named = await namedPeople(db, workspaceId, [
    mina,
    mina,
    null,
    left,
    suspended,
    blank,
    byEmail,
  ]);
  const byId = new Map(named.map(({ user_id, ...rest }) => [user_id, rest]));
  expect(named).toHaveLength(5);
  expect(byId.get(mina)).toEqual({ display_name: "Mina", active: true });
  expect(byId.get(left)).toEqual({ display_name: "Left", active: false });
  expect(byId.get(suspended)).toEqual({ display_name: "Out", active: false });
  expect(byId.get(blank)).toEqual({ display_name: null, active: true });
  expect(byId.get(byEmail)).toEqual({
    display_name: byEmail.toUpperCase(),
    active: true,
  });
});

test("[보안] nobody of another workspace is named", async () => {
  const workspaceId = await newWorkspace();
  const stranger = await member(await newWorkspace(), () => "Stranger");
  expect(await namedPeople(db, workspaceId, [stranger, randomUUID()])).toEqual(
    [],
  );
  expect(await namedPeople(db, workspaceId, [null])).toEqual([]);
});

test("[보안] no write leaves an email in anyone's name", async () => {
  const workspaceId = await newWorkspace();
  const nameOf = async (id: string) =>
    (
      await client.query<{ display_name: string }>(
        "SELECT display_name FROM users WHERE id = $1",
        [id],
      )
    ).rows[0]?.display_name;
  const id = await member(workspaceId, () => "Mina (mina@example.invalid)");
  expect(await nameOf(id)).toBe("Mina (mina)");
  for (const [written, kept] of [
    ["mina.kim+a@mail.example.invalid", "mina.kim+a"],
    ["Mina <mina@example.invalid>", "Mina <mina>"],
    ["a@example.invalid, b@example.invalid", "a, b"],
    ["미나@예시.회사", "미나"],
    // No address: an at sign alone is part of a name.
    ["Mina @ Sales", "Mina @ Sales"],
    ["@mina", "@mina"],
  ] as const) {
    await client.query("UPDATE users SET display_name = $2 WHERE id = $1", [
      id,
      written,
    ]);
    expect(await nameOf(id)).toBe(kept);
  }
});

test("[보안] a team, an agent's managers and the owners are read by what is before the @ of an email given as a name", async () => {
  const workspaceId = await newWorkspace();
  const userId = await member(workspaceId, (email) => email);
  await db
    .update(memberships)
    .set({ role: "owner" })
    .where(eq(memberships.userId, userId));
  const teamId = randomUUID();
  await db.insert(memberTeams).values({ id: teamId, workspaceId, name: "one" });
  await db.insert(memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId,
    userId,
    role: "manager",
  });
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: "agent",
      name: "Agent",
    },
    { teamId },
  );
  await db.insert(agentVersions).values({
    id: randomUUID(),
    agentId,
    versionNo: 1,
    card: { capabilities: { mcp: null } },
    contentSha256: "a".repeat(64),
  });
  await db.insert(agentAdmins).values({ workspaceId, agentId, userId });

  const teams = createPostgresTeamStore(db);
  const { items } = await teams.list(workspaceId, { limit: 10 });
  expect(items[0]?.managers).toEqual([{ userId, displayName: userId }]);
  expect((await teams.get(workspaceId, teamId))?.members).toMatchObject([
    { userId, displayName: userId },
  ]);
  expect(await teams.workspaceAdmins(workspaceId)).toMatchObject([
    { displayName: userId },
  ]);
  const admins = await createPostgresAgentAdminStore(db).list(
    workspaceId,
    agentId,
  );
  expect(admins?.users).toMatchObject([{ userId, displayName: userId }]);
  expect(admins?.managingTeam.managerNames).toEqual([userId]);
  const summaries = await agentSummaries(db, workspaceId, [agentId], {
    userId,
    apiKeyId: null,
    agentIds: [],
  });
  expect(summaries.get(agentId)?.managers).toEqual([userId, "one"]);
});
