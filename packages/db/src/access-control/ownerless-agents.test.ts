import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentAdminSubject, Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdminTeams,
  agents,
  memberships,
  memberTeams,
  receipts,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import {
  assignOwnerless,
  createPostgresAgentAdminStore,
  SAMPLE_ATTEMPTS,
  TEAM_MEMBERS_LOCKED,
} from "./agent-admins.ts";
import { reconcileAgentOwnership } from "./agent-ownership.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { createPostgresMemberStore } from "./members.ts";

const MANAGERS = ["owner", "admin"] as const;

describe("ownerless agents: one judgement for the list, the mark and the assignment", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const owner = await person(db, ws, "owner");
    return { ws, owner };
  }

  // A managing team with no lead, so only the admin rows decide.
  async function agentIn(
    w: { ws: string; owner: Caller },
    admin: { userId: string } | { teamId: string },
  ) {
    const id = randomUUID();
    return fixtureAgent(
      db,
      {
        id,
        workspaceId: w.ws,
        managingTeamId: await newTeam(db, w.owner),
        slug: `a-${id.slice(0, 8)}`,
        name: "agent",
      },
      admin,
    );
  }

  const disable = (by: Caller, who: Caller) =>
    createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(by)),
      actor: acting(by),
      userId: idOf(who),
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId: randomUUID(),
    });

  const listed = async (ws: string) =>
    (await createPostgresAgentAdminStore(db).listOwnerless(ws, 100)).items.map(
      (item) => ({ id: item.agent.id, reason: item.reason }),
    );
  const listedIds = async (ws: string) =>
    (await listed(ws)).map((item) => item.id);

  const since = async (agentId: string) =>
    (
      await db
        .select({ at: agents.ownerlessSince })
        .from(agents)
        .where(eq(agents.id, agentId))
    )[0]?.at ?? null;

  const pass = () => reconcileAgentOwnership(db, { limit: 100, dryRun: false });

  const assign = (
    by: Caller,
    agentId: string,
    subject: AgentAdminSubject,
    receiptId = randomUUID(),
  ) =>
    createPostgresAgentAdminStore(db).assignOwnerless({
      actor: acting(by),
      receiptId,
      agentId,
      subject,
      managerRoles: MANAGERS,
    });

  const receiptRows = async (id: string) =>
    (
      await db
        .select({ id: receipts.id })
        .from(receipts)
        .where(eq(receipts.id, id))
    ).length;

  test("ownerless means no one live administers: disabled admins, empty teams, teams of disabled people; archived agents are not listed", async () => {
    const w = await world();
    const live = await person(db, w.ws, "member");
    const gone = await person(db, w.ws, "member");
    const goneInTeam = await person(db, w.ws, "member");
    const liveTeam = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, liveTeam, live);
    const emptyTeam = await newTeam(db, w.owner);
    const disabledTeam = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, disabledTeam, goneInTeam);

    const byLive = await agentIn(w, { userId: idOf(live) });
    const byLiveTeam = await agentIn(w, { teamId: liveTeam });
    const byDisabled = await agentIn(w, { userId: idOf(gone) });
    const byEmptyTeam = await agentIn(w, { teamId: emptyTeam });
    const byDisabledTeam = await agentIn(w, { teamId: disabledTeam });
    const archived = await agentIn(w, { teamId: emptyTeam });
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, archived));
    // A live lead of the managing team administers too.
    const byLead = await agentIn(w, { teamId: emptyTeam });
    const [managing] = await db
      .select({ id: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, byLead));
    await joinTeam(db, w.owner, managing?.id ?? "", live, "lead");

    expect((await disable(w.owner, gone)).outcome).toBe("changed");
    expect((await disable(w.owner, goneInTeam)).outcome).toBe("changed");

    const ids = await listedIds(w.ws);
    expect(new Set(ids)).toEqual(
      new Set([byDisabled, byEmptyTeam, byDisabledTeam]),
    );
    for (const owned of [byLive, byLiveTeam, archived, byLead]) {
      expect(ids).not.toContain(owned);
    }
    expect(await listed(w.ws)).toContainEqual({
      id: byEmptyTeam,
      reason: "admins_inactive",
    });
    const counted = await createPostgresAgentAdminStore(db).listOwnerless(
      w.ws,
      1,
    );
    expect(counted).toMatchObject({ count: 3 });
    expect(counted.items).toHaveLength(1);
  });

  test("an agent with no admin row at all reads no_admin", async () => {
    const w = await world();
    const teamId = await newTeam(db, w.owner);
    const agentId = await agentIn(w, { teamId });
    await createPostgresTeamStore(db).delete({
      actor: acting(w.owner),
      receiptId: randomUUID(),
      teamId,
    });
    expect(await listed(w.ws)).toEqual([{ id: agentId, reason: "no_admin" }]);
  });

  test("effectively none: an agent whose only admin is a team with no members (the fixture's default) is listed, though it has an admin row", async () => {
    const w = await world();
    const id = randomUUID();
    const agentId = await fixtureAgent(db, {
      id,
      workspaceId: w.ws,
      managingTeamId: await newTeam(db, w.owner),
      slug: `a-${id.slice(0, 8)}`,
      name: "agent",
    });
    expect(await listed(w.ws)).toEqual([
      { id: agentId, reason: "admins_inactive" },
    ]);
  });

  test("an agent left with no admin row by SQL alone, the commit check skipped, is listed no_admin", async () => {
    const w = await world();
    const agentId = await agentIn(w, { teamId: await newTeam(db, w.owner) });
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx
        .delete(agentAdminTeams)
        .where(eq(agentAdminTeams.agentId, agentId));
    });
    expect(await listed(w.ws)).toEqual([{ id: agentId, reason: "no_admin" }]);
  });

  test("an agent deleted in the app keeps its admin rows but is neither listed nor assignable", async () => {
    const w = await world();
    const gone = await person(db, w.ws, "member");
    const live = await person(db, w.ws, "member");
    const agentId = await agentIn(w, { userId: idOf(gone) });
    expect((await disable(w.owner, gone)).outcome).toBe("changed");
    expect(await listedIds(w.ws)).toContain(agentId);
    // As the app's archive writes it.
    await db
      .update(agents)
      .set({
        status: "archived",
        deletedAt: new Date(),
        deletedBy: idOf(w.owner),
      })
      .where(eq(agents.id, agentId));
    expect(await listedIds(w.ws)).not.toContain(agentId);
    const receiptId = randomUUID();
    expect(
      await assign(
        w.owner,
        agentId,
        { kind: "user", id: idOf(live) },
        receiptId,
      ),
    ).toEqual({ outcome: "not_found" });
    expect(await receiptRows(receiptId)).toBe(0);
  });

  test("a team whose locked members are gone on every attempt answers subject_changing, unlike a team with no live member, and writes nothing", async () => {
    const w = await world();
    const agentId = await agentIn(w, { teamId: await newTeam(db, w.owner) });
    const teamId = await newTeam(db, w.owner);
    const stale: string[] = [];
    for (let i = 0; i < TEAM_MEMBERS_LOCKED; i++) {
      const member = await person(db, w.ws, "member");
      await joinTeam(db, w.owner, teamId, member);
      expect((await disable(w.owner, member)).outcome).toBe("changed");
      stale.push(idOf(member));
    }
    const subject = { kind: "team", id: teamId } as const;
    let reads = 0;
    const receiptId = randomUUID();
    // Each attempt's unlocked read still finds a full sample live, as when
    // they all go between that read and the locks.
    const result = await assignOwnerless(
      db,
      {
        actor: acting(w.owner),
        receiptId,
        agentId,
        subject,
        managerRoles: MANAGERS,
      },
      async () => {
        reads++;
        return stale;
      },
    );
    expect(result).toEqual({ outcome: "subject_changing" });
    expect(reads).toBe(SAMPLE_ATTEMPTS);
    expect(await receiptRows(receiptId)).toBe(0);
    expect(await listedIds(w.ws)).toContain(agentId);
    // Read for real, the team has no one live: the other answer.
    expect(await assign(w.owner, agentId, subject)).toEqual({
      outcome: "subject_inactive",
      reason: "team_no_active_member",
    });
  }, 30_000);

  test("the three ways to lose every admin are listed at once and marked by the same pass; an assignment leaves the list at once and the next pass clears the mark", async () => {
    const w = await world();
    const teams = createPostgresTeamStore(db);

    const inDeleted = await person(db, w.ws, "member");
    const deletedTeam = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, deletedTeam, inDeleted);
    const byDeletedTeam = await agentIn(w, { teamId: deletedTeam });

    const toDisable = await person(db, w.ws, "member");
    const byDisabledPerson = await agentIn(w, { userId: idOf(toDisable) });

    const leaver = await person(db, w.ws, "member");
    const leftTeam = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, leftTeam, leaver);
    const byLeftTeam = await agentIn(w, { teamId: leftTeam });

    const three = [byDeletedTeam, byDisabledPerson, byLeftTeam];
    await pass();
    expect(await listedIds(w.ws)).toEqual([]);

    expect(
      await teams.delete({
        actor: acting(w.owner),
        receiptId: randomUUID(),
        teamId: deletedTeam,
      }),
    ).toEqual({ outcome: "deleted" });
    expect((await disable(w.owner, toDisable)).outcome).toBe("changed");
    expect(
      (
        await teams.removeMember({
          actor: acting(w.owner),
          receiptId: randomUUID(),
          teamId: leftTeam,
          userId: idOf(leaver),
        })
      ).outcome,
    ).toBe("removed");

    // Read-time: listed before any pass, with no mark yet.
    expect(new Set(await listedIds(w.ws))).toEqual(new Set(three));
    for (const id of three) expect(await since(id)).toBeNull();

    const marked = await pass();
    expect(new Set(marked.flagged)).toEqual(new Set(three));
    for (const id of three) expect(await since(id)).not.toBeNull();

    const helper = await person(db, w.ws, "member");
    const assigned = await assign(w.owner, byDisabledPerson, {
      kind: "user",
      id: idOf(helper),
    });
    expect(assigned.outcome).toBe("assigned");
    if (assigned.outcome === "assigned") {
      expect(assigned.agent.ownerless).toBe(false);
    }
    // Gone from the list while the mark still waits for a pass.
    expect(new Set(await listedIds(w.ws))).toEqual(
      new Set([byDeletedTeam, byLeftTeam]),
    );
    expect(await since(byDisabledPerson)).not.toBeNull();
    expect((await pass()).cleared).toEqual([byDisabledPerson]);
    expect(await since(byDisabledPerson)).toBeNull();

    // Coming back by any other way is read the same.
    await joinTeam(db, w.owner, leftTeam, helper);
    expect(await listedIds(w.ws)).toEqual([byDeletedTeam]);
    expect((await pass()).cleared).toEqual([byLeftTeam]);
  });

  test("an archived agent's mark is cleared by the pass", async () => {
    const w = await world();
    const gone = await person(db, w.ws, "member");
    const agentId = await agentIn(w, { userId: idOf(gone) });
    await disable(w.owner, gone);
    expect((await pass()).flagged).toContain(agentId);
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, agentId));
    expect((await pass()).cleared).toEqual([agentId]);
    expect(await listedIds(w.ws)).toEqual([]);
  });

  test("an assignment writes one receipt; every refusal writes none and adds no admin", async () => {
    const w = await world();
    const gone = await person(db, w.ws, "member");
    const agentId = await agentIn(w, { userId: idOf(gone) });
    await disable(w.owner, gone);

    const disabledPerson = await person(db, w.ws, "member");
    await disable(w.owner, disabledPerson);
    const archivedTeam = await newTeam(db, w.owner);
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, archivedTeam));
    const emptyTeam = await newTeam(db, w.owner);
    const disabledOnly = await newTeam(db, w.owner);
    const inDisabledOnly = await person(db, w.ws, "member");
    await joinTeam(db, w.owner, disabledOnly, inDisabledOnly);
    await disable(w.owner, inDisabledOnly);
    const elsewhere = await world();
    const stranger = await person(db, elsewhere.ws, "member");
    const owned = await agentIn(w, {
      userId: idOf(await person(db, w.ws, "member")),
    });
    const archivedAgent = await agentIn(w, { teamId: emptyTeam });
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, archivedAgent));
    const member = await person(db, w.ws, "member");

    const refusals: [Caller, string, AgentAdminSubject, unknown][] = [
      [
        w.owner,
        agentId,
        { kind: "user", id: randomUUID() },
        { outcome: "subject_not_found" },
      ],
      [
        w.owner,
        agentId,
        { kind: "user", id: idOf(stranger) },
        { outcome: "subject_not_found" },
      ],
      [
        w.owner,
        agentId,
        { kind: "team", id: randomUUID() },
        { outcome: "subject_not_found" },
      ],
      [
        w.owner,
        agentId,
        { kind: "user", id: idOf(disabledPerson) },
        { outcome: "subject_inactive", reason: "user_disabled" },
      ],
      [
        w.owner,
        agentId,
        { kind: "team", id: archivedTeam },
        { outcome: "subject_inactive", reason: "team_archived" },
      ],
      [
        w.owner,
        agentId,
        { kind: "team", id: emptyTeam },
        { outcome: "subject_inactive", reason: "team_no_active_member" },
      ],
      [
        w.owner,
        agentId,
        { kind: "team", id: disabledOnly },
        { outcome: "subject_inactive", reason: "team_no_active_member" },
      ],
      [
        w.owner,
        owned,
        { kind: "user", id: idOf(member) },
        { outcome: "not_ownerless" },
      ],
      [
        w.owner,
        archivedAgent,
        { kind: "user", id: idOf(member) },
        { outcome: "not_ownerless" },
      ],
      [
        w.owner,
        randomUUID(),
        { kind: "user", id: idOf(member) },
        { outcome: "not_found" },
      ],
      [
        elsewhere.owner,
        agentId,
        { kind: "user", id: idOf(member) },
        { outcome: "not_found" },
      ],
      [
        member,
        agentId,
        { kind: "user", id: idOf(member) },
        { outcome: "actor_inactive" },
      ],
    ];
    const ids: string[] = [];
    for (const [by, agent, subject, outcome] of refusals) {
      const receiptId = randomUUID();
      ids.push(receiptId);
      expect(await assign(by, agent, subject, receiptId)).toEqual(
        outcome as never,
      );
    }
    expect(
      await db.select().from(receipts).where(inArray(receipts.id, ids)),
    ).toEqual([]);
    expect(await listedIds(w.ws)).toEqual([agentId]);

    const teamWithSomeone = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, teamWithSomeone, member);
    const receiptId = randomUUID();
    const done = await assign(
      w.owner,
      agentId,
      { kind: "team", id: teamWithSomeone },
      receiptId,
    );
    expect(done).toMatchObject({
      outcome: "assigned",
      admins: { teams: [{ teamId: teamWithSomeone }] },
    });
    expect(await receiptRows(receiptId)).toBe(1);
    const [row] = await db
      .select({ operation: receipts.operation, targetRef: receipts.targetRef })
      .from(receipts)
      .where(eq(receipts.id, receiptId));
    expect(row?.operation).toBe("assign_ownerless_agent_admin");
    expect(await listedIds(w.ws)).toEqual([]);

    // Once owned, a second assignment is refused and writes nothing.
    const again = randomUUID();
    expect(
      await assign(w.owner, agentId, { kind: "user", id: idOf(member) }, again),
    ).toEqual({ outcome: "not_ownerless" });
    expect(await receiptRows(again)).toBe(0);
  });

  test("an admin of the workspace assigns too; a member's disabled membership stops the actor", async () => {
    const w = await world();
    const admin = await person(db, w.ws, "admin");
    const gone = await person(db, w.ws, "member");
    const agentId = await agentIn(w, { userId: idOf(gone) });
    await disable(w.owner, gone);
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(admin)));
    expect(
      await assign(admin, agentId, { kind: "user", id: idOf(w.owner) }),
    ).toEqual({ outcome: "actor_inactive" });
    await db
      .update(memberships)
      .set({ disabledAt: null })
      .where(eq(memberships.userId, idOf(admin)));
    expect(
      (await assign(admin, agentId, { kind: "user", id: idOf(w.owner) }))
        .outcome,
    ).toBe("assigned");
  });
});
