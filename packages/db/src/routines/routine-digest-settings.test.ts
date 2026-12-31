import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentRoutineDigests,
  memberships,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam, joinFixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresAgentRoutineDigestStore } from "./routine-digest-settings.ts";

const OFF = {
  enabled: false,
  starts_at: "20:00",
  ends_at: "09:00",
  time_zone: null,
};
const ON = {
  enabled: true,
  starts_at: "21:00",
  ends_at: "08:30",
  time_zone: "Asia/Seoul",
};

describe("an agent's overnight digest setting", () => {
  let pool: PGlite;
  let db: Database;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let ownerId: string;
  let agentId: string;

  beforeEach(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema }) as unknown as Database;
    workspaceId = crypto.randomUUID();
    otherWorkspaceId = crypto.randomUUID();
    ownerId = crypto.randomUUID();
    agentId = crypto.randomUUID();
    await db.insert(workspaces).values(
      [workspaceId, otherWorkspaceId].map((id) => ({
        id,
        slug: id,
        name: "workspace",
        settings: {},
      })),
    );
    // A second owner, so the first can be demoted: a workspace keeps one.
    const keeperId = crypto.randomUUID();
    for (const id of [ownerId, keeperId]) {
      await db
        .insert(users)
        .values({ id, email: `${id}@example.com`, displayName: "owner" });
      await db
        .insert(memberships)
        .values({ workspaceId, userId: id, role: "owner" });
    }
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "agent",
      name: "agent",
    });
  });

  afterEach(async () => {
    await pool.close();
  });

  const store = () => createPostgresAgentRoutineDigestStore(db);
  const change = (values: Partial<typeof ON>) => ({
    workspaceId,
    agentId,
    change: values,
    principal: callerFor(
      {
        kind: "user",
        id: ownerId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      crypto.randomUUID(),
    ),
  });
  const receiptResults = async () =>
    (
      await db
        .select({ result: receipts.result })
        .from(receipts)
        .where(eq(receipts.operation, "set_agent_routine_digest"))
        .orderBy(receipts.createdAt)
    ).map(({ result }) => result);

  test("off until saved; a change leaves a receipt with both, saving the same again none", async () => {
    expect(await store().read(workspaceId, agentId)).toEqual(OFF);
    for (let i = 0; i < 2; i += 1) {
      expect(await store().set(change(ON))).toEqual({
        outcome: "saved",
        digest: ON,
      });
    }
    expect(await store().read(workspaceId, agentId)).toEqual(ON);
    // Two people, each changing one hour of what both had read.
    await store().set(change({ ends_at: "09:30" }));
    await store().set(change({ starts_at: "22:00" }));
    expect(await store().read(workspaceId, agentId)).toEqual({
      ...ON,
      starts_at: "22:00",
      ends_at: "09:30",
    });
    expect(await receiptResults()).toEqual([
      { digest_before: OFF, digest_after: ON },
      {
        digest_before: { ends_at: "08:30" },
        digest_after: { ends_at: "09:30" },
      },
      {
        digest_before: { starts_at: "21:00" },
        digest_after: { starts_at: "22:00" },
      },
    ]);
  });

  test("a change that leaves no time zone or no hours with what is stored saves nothing", async () => {
    expect(await store().set(change({ enabled: true }))).toEqual({
      outcome: "no_time_zone",
    });
    await store().set(change(ON));
    expect(await store().set(change({ ends_at: ON.starts_at }))).toEqual({
      outcome: "no_hours",
    });
    expect(await store().read(workspaceId, agentId)).toEqual(ON);
    expect(await receiptResults()).toHaveLength(1);
  });

  test("hours that ended before a change are dealt with", async () => {
    await store().set(change(ON));
    const handled = async () =>
      (
        await db
          .select({
            now: sql<boolean>`${agentRoutineDigests.handledAt} > now() - interval '1 minute'`,
          })
          .from(agentRoutineDigests)
      )[0]?.now;
    expect(await handled()).toBe(true);
    await db
      .update(agentRoutineDigests)
      .set({ handledAt: sql`now() - interval '1 day'` });
    await store().set(change(ON));
    expect(await handled()).toBe(false);
    await store().set(change({ ...ON, ends_at: "09:30" }));
    expect(await handled()).toBe(true);
  });

  test("[보안] another workspace neither reads nor changes it", async () => {
    expect(await store().read(otherWorkspaceId, agentId)).toBeNull();
    await db.insert(memberships).values({
      workspaceId: otherWorkspaceId,
      userId: ownerId,
      role: "owner",
    });
    expect(
      await store().set({ ...change(ON), workspaceId: otherWorkspaceId }),
    ).toEqual({ outcome: "not_found" });
    expect(await store().read(workspaceId, agentId)).toEqual(OFF);
  });

  const noLongerOwner = () =>
    db
      .update(memberships)
      .set({ role: "member" })
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, ownerId),
        ),
      );

  for (const who of ["no one to its team", "a team member of it"] as const) {
    test(`[보안] an owner who is one no more, and is ${who}, changes nothing`, async () => {
      await noLongerOwner();
      if (who === "a team member of it") {
        await joinFixtureTeam(db, workspaceId, ownerId, "member");
      }
      expect(await store().set(change(ON))).toEqual({ outcome: "outranked" });
      expect(await store().read(workspaceId, agentId)).toEqual(OFF);
      expect(await receiptResults()).toEqual([]);
    });
  }

  test("a team manager of the agent's team saves it", async () => {
    await noLongerOwner();
    await joinFixtureTeam(db, workspaceId, ownerId, "manager");
    expect(await store().set(change(ON))).toMatchObject({ outcome: "saved" });
  });
});
