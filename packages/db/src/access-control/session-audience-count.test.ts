import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  agentVersions,
  memberships,
  memberTeamMembers,
  memberTeams,
  sessionShares,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import {
  createPostgresSessionShareStore,
  sessionAudienceCount,
} from "./session-shares.ts";

describe("how many people read a session", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  // The creator, two teammates, one more member, and two who left.
  const [creator, teammate, teammate2, member, leftWorkspace, disabled] =
    Array.from({ length: 6 }, () => randomUUID());
  let team: string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(workspaces).values({ id: ws, slug: "ws-aud", name: "ws" });
    for (const id of [
      creator,
      teammate,
      teammate2,
      member,
      leftWorkspace,
      disabled,
    ] as string[]) {
      await db.insert(users).values({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "person",
        disabledAt: id === disabled ? new Date() : null,
      });
      await db.insert(memberships).values({
        workspaceId: ws,
        userId: id,
        role: "member",
        disabledAt: id === leftWorkspace ? new Date() : null,
      });
    }
    team = await fixtureTeam(db, ws);
    for (const userId of [creator, teammate, teammate2] as string[]) {
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: ws,
        role: "manager",
        teamId: team,
        userId,
      });
    }
  }, 60_000);

  afterAll(() => client.close());

  const by = callerFor(
    {
      kind: "user",
      id: creator as string,
      workspace_id: ws,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );
  const session = async (workspaceId: string | null = ws) => {
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: creator,
    });
    return id;
  };
  const share = (
    sessionId: string,
    to:
      | { scope: "private" | "workspace" }
      | { scope: "people"; userIds: string[] }
      | { scope: "team"; teamIds: string[] },
  ) =>
    createPostgresSessionShareStore(db).set({
      principal: by,
      ownerId: ws,
      workspaceId: ws,
      sessionId,
      scope: to.scope,
      userIds: "userIds" in to ? to.userIds : [],
      teamIds: "teamIds" in to ? to.teamIds : [],
      updatedBy: creator as string,
      receiptId: randomUUID(),
    });

  test("counts each person who can read the session once across the workspace, people and a team", async () => {
    // Never shared reads `workspace`: every live member, the left ones not.
    const id = await session();
    expect(await sessionAudienceCount(db, id)).toBe(4);
    await share(id, {
      scope: "people",
      userIds: [creator, member] as string[],
    });
    expect(await sessionAudienceCount(db, id)).toBe(2);
    await share(id, { scope: "team", teamIds: [team] });
    expect(await sessionAudienceCount(db, id)).toBe(3);
    await db
      .update(memberTeamMembers)
      .set({ removedAt: new Date() })
      .where(eq(memberTeamMembers.userId, teammate as string));
    expect(await sessionAudienceCount(db, id)).toBe(2);
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, team));
    expect(await sessionAudienceCount(db, id)).toBe(1);
    await share(id, { scope: "private" });
    expect(await sessionAudienceCount(db, id)).toBe(1);
  });

  test("a workspace session of an agent its managing team limits counts only those inside the agent", async () => {
    const managing = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: managing, workspaceId: ws, name: "managing" });
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId: ws,
      role: "manager",
      teamId: managing,
      userId: member as string,
    });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId: ws,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
      managingTeamId: managing,
    });
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "m",
        capabilities: { tools: [], mcp: null, forbidden: [] },
      },
      contentSha256: "0".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 0 })
      .where(eq(agents.id, agentId));
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      ...sessionPinColumns(),
      agentReleaseId: releaseId,
      createdByUserId: creator,
    });
    // The creator, and the managing team's one member; not the others.
    expect(await sessionAudienceCount(db, id)).toBe(2);
  });

  test("counts no member of another workspace, and no one another session is shared with", async () => {
    // A member of another workspace only.
    const other = randomUUID();
    const outsider = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: other, slug: `ws-${other.slice(0, 8)}`, name: "other" });
    await db.insert(users).values({
      id: outsider,
      email: `${outsider}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "outsider",
    });
    await db
      .insert(memberships)
      .values({ workspaceId: other, userId: outsider, role: "member" });
    const id = await session();
    expect(await sessionAudienceCount(db, id)).toBe(4);

    // Another session shared with someone else does not share this one.
    const elsewhere = await session();
    await share(elsewhere, { scope: "people", userIds: [member] as string[] });
    await share(id, { scope: "people", userIds: [teammate] as string[] });
    expect(await sessionAudienceCount(db, id)).toBe(2);
    const [mine, theirs] = [randomUUID(), randomUUID()];
    for (const [teamId, userId] of [
      [mine, member],
      [theirs, teammate2],
    ] as const) {
      await db
        .insert(memberTeams)
        .values({ id: teamId, workspaceId: ws, name: `team ${teamId}` });
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId: ws,
        role: "manager",
        teamId,
        userId: userId as string,
      });
    }
    await share(elsewhere, { scope: "team", teamIds: [theirs] });
    await share(id, { scope: "team", teamIds: [mine] });
    expect(await sessionAudienceCount(db, id)).toBe(2);
  });

  test("a private channel's session and one of no workspace have no count", async () => {
    const channel = await session();
    await db.insert(sessionShares).values({
      sessionId: channel,
      ownerId: ws,
      workspaceId: ws,
      scope: "private_channel",
    });
    expect(await sessionAudienceCount(db, channel)).toBeNull();
    expect(await sessionAudienceCount(db, await session(null))).toBeNull();
    expect(await sessionAudienceCount(db, "not-a-session")).toBeNull();
  });
});
