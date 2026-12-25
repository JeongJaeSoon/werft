import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  usageAchievementsQuerySchema,
  usageAgentCostsQuerySchema,
  usageOutcomesQuerySchema,
  usagePeopleQuerySchema,
  usageSummaryQuerySchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  createAuthorizationPolicy,
  createUsageService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agentReleases,
  agents,
  sessions,
  workspaces,
} from "../schema.ts";
import { idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

describe("who reads an agent's usage", () => {
  let client: PGlite;
  let db: Database;
  let service: ReturnType<typeof createUsageService>;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    service = createUsageService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
      }),
      reader: createPostgresUsageReader(db),
      limits: () => {
        throw new Error("no limits read here");
      },
    });
  });
  afterAll(async () => {
    await client.close();
  });

  const ok = (read: Promise<unknown>) =>
    read.then(
      () => true,
      (error: unknown) => {
        expect(error).toBeInstanceOf(SessionServiceError);
        expect((error as SessionServiceError).code).toBe("FORBIDDEN");
        return false;
      },
    );
  /** The agent's figures on every read that has them, and each person's. */
  async function reads(caller: Caller, agentId: string) {
    const period = { since: new Date(Date.now() - 86_400_000).toISOString() };
    const query = { ...period, scope: "agent", agent_id: agentId };
    const people = { ...period, agent_id: agentId };
    const { items } = await service.getUsageAgentCosts(
      caller,
      usageAgentCostsQuerySchema.parse({ ids: agentId }),
    );
    return {
      agent: [
        await ok(
          service.getUsageSummary(caller, usageSummaryQuerySchema.parse(query)),
        ),
        await ok(
          service.getUsageOutcomes(
            caller,
            usageOutcomesQuerySchema.parse(query),
          ),
        ),
        await ok(
          service.getUsageAchievements(
            caller,
            usageAchievementsQuerySchema.parse(query),
          ),
        ),
        items.length === 1,
      ],
      people: await ok(
        service.getUsagePeople(caller, usagePeopleQuerySchema.parse(people)),
      ),
    };
  }
  const EVERYTHING = { agent: [true, true, true, true], people: true };
  const FIGURES = { agent: [true, true, true, true], people: false };
  const NOTHING = { agent: [false, false, false, false], people: false };

  test("its admins and the teams that managed it, and each person's share only the workspace's admins", async () => {
    const workspaceId = randomUUID();
    await db.insert(workspaces).values({
      id: workspaceId,
      slug: `ws-${workspaceId.slice(0, 8)}`,
      name: "ws",
    });
    const member = () => person(db, workspaceId, "member");
    const admin = await person(db, workspaceId, "admin");
    const teamOf = async (who: Caller) => {
      const team = await newTeam(db, admin);
      await joinTeam(db, admin, team, who);
      return team;
    };
    const [before, after, direct, throughTeam, outsider] = [
      await member(),
      await member(),
      await member(),
      await member(),
      await member(),
    ];
    const [oldTeam, newManaging, adminTeam] = [
      await teamOf(before),
      await teamOf(after),
      await teamOf(throughTeam),
    ];
    await teamOf(outsider);

    const releaseId = await makeFixtureRelease(db, { workspaceId });
    const [release] = await db
      .select({ agentId: agentReleases.agentId })
      .from(agentReleases)
      .where(eq(agentReleases.id, releaseId));
    const agentId = release?.agentId as string;
    const managedBy = (managingTeamId: string) =>
      db.update(agents).set({ managingTeamId }).where(eq(agents.id, agentId));
    await managedBy(oldTeam);
    await db
      .insert(agentAdmins)
      .values({ workspaceId, agentId, userId: idOf(direct) });
    await db
      .insert(agentAdminTeams)
      .values({ workspaceId, agentId, teamId: adminTeam });
    // Used as the old team's, which reads its own time after the agent moves.
    await db.insert(sessions).values({
      id: randomUUID(),
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: releaseId,
      createdByUserId: idOf(before),
      usageTeamId: oldTeam,
      ...sessionPinColumns(),
    });

    const seen = async () => ({
      admin: await reads(admin, agentId),
      direct: await reads(direct, agentId),
      throughTeam: await reads(throughTeam, agentId),
      before: await reads(before, agentId),
      after: await reads(after, agentId),
      outsider: await reads(outsider, agentId),
    });
    const always = {
      admin: EVERYTHING,
      direct: FIGURES,
      throughTeam: FIGURES,
      outsider: NOTHING,
    };
    expect(await seen()).toEqual({
      ...always,
      before: FIGURES,
      after: NOTHING,
    });
    await managedBy(newManaging);
    expect(await seen()).toEqual({
      ...always,
      // Of the agent as it is now, in a list, nothing.
      before: { agent: [true, true, true, false], people: false },
      after: FIGURES,
    });
  });
});
