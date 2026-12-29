import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentCardRequestSchema,
  type TeamMemberRole,
} from "@werft-ai/contracts";
import {
  type ApproverCandidate,
  anyApprover,
  type Caller,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentStore } from "../agents/agents.ts";
import {
  createPostgresManagingTeamStore,
  createPostgresMemberStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdminTeams,
  agents,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";
import { approverCandidatePages } from "./approver-candidates.ts";
import { lockedHoldsAgent } from "./locked-relations.ts";
import { createPostgresTeamStore } from "./member-teams.ts";
import { hasAgentRelation, someoneHolds } from "./relations.ts";

const REFUSED = /would be left with no admin/;

async function allCandidates(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<ApproverCandidate[]> {
  const all: ApproverCandidate[] = [];
  for await (const page of approverCandidatePages(
    db,
    workspaceId,
    agentId,
    null,
  )) {
    all.push(...page);
  }
  return all;
}

describe("an agent's managing team keeps an active member, who administers it", () => {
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

  // An agent of `teamId` whose only manager row is the owner's.
  async function agentOf(
    w: { ws: string; owner: Caller },
    teamId: string,
    values: Partial<typeof agents.$inferInsert> = {},
  ) {
    const id = randomUUID();
    return fixtureAgent(
      db,
      {
        id,
        workspaceId: w.ws,
        managingTeamId: teamId,
        slug: `a-${id.slice(0, 8)}`,
        name: "agent",
        ...values,
      },
      { userId: idOf(w.owner) },
    );
  }

  async function holdingTeam(ws: string) {
    const id = randomUUID();
    await db.insert(memberTeams).values({
      id,
      workspaceId: ws,
      name: `held-${id}`,
      holdsUnassigned: true,
    });
    return id;
  }

  const removeFromTeam = (w: { owner: Caller }, teamId: string, who: Caller) =>
    createPostgresTeamStore(db).removeMember({
      actor: acting(w.owner),
      receiptId: randomUUID(),
      teamId,
      userId: idOf(who),
    });

  const setRole = (
    w: { owner: Caller },
    teamId: string,
    who: Caller,
    role: TeamMemberRole,
  ) =>
    createPostgresTeamStore(db).setMemberRole({
      actor: acting(w.owner),
      receiptId: randomUUID(),
      teamId,
      userId: idOf(who),
      role,
    });

  const disable = (
    w: { owner: Caller },
    who: Caller,
    scope: "membership" | "account" = "membership",
  ) =>
    createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(w.owner)),
      actor: acting(w.owner),
      userId: idOf(who),
      scope,
      disabled: true,
      reason: null,
      receiptId: randomUUID(),
    });

  async function isAdmin(ws: string, who: Caller, agentId: string) {
    const result = await db.execute(
      sql`select ${hasAgentRelation(db, ws, idOf(who), agentId, "manager")} as ok`,
    );
    return rowsOf<{ ok: boolean }>(result)[0]?.ok === true;
  }

  const liveRow = (teamId: string, who: Caller) =>
    db
      .select({ id: memberTeamMembers.id })
      .from(memberTeamMembers)
      .where(
        and(
          eq(memberTeamMembers.teamId, teamId),
          eq(memberTeamMembers.userId, idOf(who)),
          isNull(memberTeamMembers.removedAt),
        ),
      );

  test("a manager of the managing team or of the holding team manages the agent, and a plain member of neither does", async () => {
    const w = await world();
    const lead = await person(db, w.ws, "member");
    const member = await person(db, w.ws, "member");
    const outsider = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, lead, "manager");
    await joinTeam(db, w.owner, team, member);
    const agentId = await agentOf(w, team);
    expect(await isAdmin(w.ws, lead, agentId)).toBe(true);
    expect(await isAdmin(w.ws, member, agentId)).toBe(false);
    expect(await isAdmin(w.ws, outsider, agentId)).toBe(false);
    expect(
      await db.transaction((tx) =>
        lockedHoldsAgent(
          tx,
          { workspaceId: w.ws, agentId, userId: idOf(member) },
          "manager",
        ),
      ),
    ).toBe(false);

    const held = await holdingTeam(w.ws);
    await joinTeam(db, w.owner, held, lead, "manager");
    await joinTeam(db, w.owner, held, member);
    const heldAgent = await agentOf(w, held);
    expect(await isAdmin(w.ws, lead, heldAgent)).toBe(true);
    expect(await isAdmin(w.ws, member, heldAgent)).toBe(false);
    expect(
      await db.transaction((tx) =>
        lockedHoldsAgent(
          tx,
          { workspaceId: w.ws, agentId: heldAgent, userId: idOf(member) },
          "manager",
        ),
      ),
    ).toBe(false);
  });

  test("the manager list names who manages through each team: its active managers alone", async () => {
    const w = await world();
    const named = async (name: string) => {
      const who = await person(db, w.ws, "member");
      await db
        .update(users)
        .set({ displayName: name })
        .where(eq(users.id, idOf(who)));
      return who;
    };
    const [lead, member, gone, disabled] = [
      await named("Ada"),
      await named("Bo"),
      await named("Gone"),
      await named("Disabled"),
    ];
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, lead, "manager");
    for (const who of [member, gone, disabled]) {
      await joinTeam(db, w.owner, team, who);
    }
    await removeFromTeam(w, team, gone);
    await disable(w, disabled);
    const held = await holdingTeam(w.ws);
    await joinTeam(db, w.owner, held, lead, "manager");
    await joinTeam(db, w.owner, held, member);

    const store = createPostgresAgentAdminStore(db);
    const own = await agentOf(w, team);
    expect((await store.list(w.ws, own))?.managingTeam).toMatchObject({
      teamId: team,
      managerNames: ["Ada"],
    });

    const kept = await agentOf(w, held);
    await db
      .insert(agentAdminTeams)
      .values({ workspaceId: w.ws, agentId: kept, teamId: team });
    const list = await store.list(w.ws, kept);
    expect(list?.managingTeam.managerNames).toEqual(["Ada"]);
    expect(list?.teams.map((one) => one.managerNames)).toEqual([["Ada"]]);
  });

  test("a managing team's manager goes only after another manages it, and its last active member not at all, naming the agents", async () => {
    const w = await world();
    const first = await person(db, w.ws, "member");
    const second = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, first);
    await joinTeam(db, w.owner, team, second);
    const one = await agentOf(w, team);
    const two = await agentOf(w, team);
    // Neither held to the rule: archived, and deleted.
    await agentOf(w, team, { status: "archived" });

    expect(await removeFromTeam(w, team, first)).toEqual({
      outcome: "last_team_manager",
    });
    await setRole(w, team, second, "manager");
    expect(await removeFromTeam(w, team, first)).toMatchObject({
      outcome: "removed",
    });
    expect(await removeFromTeam(w, team, second)).toEqual({
      outcome: "managing_team_emptied",
      agentIds: [one, two].sort(),
    });
    expect(await liveRow(team, second)).toHaveLength(1);
  });

  test("a disabled member does not count, and the store and the trigger agree", async () => {
    const w = await world();
    const active = await person(db, w.ws, "member");
    const gone = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, active);
    await joinTeam(db, w.owner, team, gone);
    const agentId = await agentOf(w, team);
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(gone)));
    expect(await removeFromTeam(w, team, active)).toEqual({
      outcome: "managing_team_emptied",
      agentIds: [agentId],
    });
    await expect(
      client.query(
        "UPDATE member_team_members SET removed_at = now() WHERE team_id = $1 AND user_id = $2",
        [team, idOf(active)],
      ),
    ).rejects.toThrow(REFUSED);
    await expect(
      client.query(
        "DELETE FROM member_team_members WHERE team_id = $1 AND user_id = $2",
        [team, idOf(active)],
      ),
    ).rejects.toThrow(REFUSED);
    expect(await liveRow(team, active)).toHaveLength(1);
  });

  test("the trigger names the agents in its refusal, for the store to answer with", async () => {
    const w = await world();
    const only = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, only);
    const agentId = await agentOf(w, team);
    const error = await client
      .query(
        "UPDATE member_team_members SET removed_at = now() WHERE team_id = $1",
        [team],
      )
      .then(
        () => null,
        (e: unknown) => e as { detail?: string; constraint?: string },
      );
    expect(error?.constraint).toBe("member_team_members_keep_one");
    expect(error?.detail).toBe(agentId);
  });

  test("an agent of the holding team, an archived or deleted one, is not held to the rule", async () => {
    const w = await world();
    const only = await person(db, w.ws, "member");
    const held = await holdingTeam(w.ws);
    await joinTeam(db, w.owner, held, only);
    await agentOf(w, held);
    expect(await removeFromTeam(w, held, only)).toMatchObject({
      outcome: "removed",
    });

    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, only);
    await agentOf(w, team, { status: "archived" });
    await agentOf(w, team, {
      status: "archived",
      deletedAt: new Date(),
      deletedBy: idOf(w.owner),
    });
    expect(await removeFromTeam(w, team, only)).toMatchObject({
      outcome: "removed",
    });
  });

  test("an agent already left with no active member stays as it is; only a change that empties a team is refused", async () => {
    const w = await world();
    const gone = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, gone);
    const agentId = await agentOf(w, team);
    // As an upgrade finds it: no active member already.
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, idOf(gone)));
    // Taking the disabled person's row off is no new emptying.
    await client.query(
      "UPDATE member_team_members SET removed_at = now() WHERE team_id = $1",
      [team],
    );
    const [row] = await db
      .select({ team: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, agentId));
    expect(row?.team).toBe(team);
    // Filling it again is never refused.
    const next = await person(db, w.ws, "member");
    await joinTeam(db, w.owner, team, next);
    expect(await liveRow(team, next)).toHaveLength(1);
  });

  test("a disable is never refused, though it empties a team; it names those agents, and a raw disable passes too", async () => {
    const w = await world();
    const only = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, only);
    const agentId = await agentOf(w, team);
    const result = await disable(w, only);
    expect(result).toMatchObject({
      outcome: "changed",
      effects: {
        disabled: true,
        agentsLeftWithoutAdmin: [{ id: agentId, name: "agent" }],
      },
    });
    // No one live administers it now but the owner's row; without that row
    // it would read as ownerless.
    const owned = await db.execute(
      sql`select ${someoneHolds(db, w.ws, agentId, "manager")} as ok`,
    );
    expect(rowsOf<{ ok: boolean }>(owned)[0]?.ok).toBe(true);
    expect(await isAdmin(w.ws, w.owner, agentId)).toBe(true);

    const other = await person(db, w.ws, "member");
    const team2 = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team2, other);
    await agentOf(w, team2);
    await client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
      idOf(other),
    ]);
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [idOf(other)],
    );
  });

  test("an account disable is never refused either, and names the agents of the actor's workspace", async () => {
    const w = await world();
    const only = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, only);
    const agentId = await agentOf(w, team);
    expect(await disable(w, only, "account")).toMatchObject({
      outcome: "changed",
      effects: { agentsLeftWithoutAdmin: [{ id: agentId }] },
    });
  });

  test("the approver table names the managing team's manager; once a disable leaves none, a request only agent managers answer has no approver", async () => {
    const w = await world();
    const member = await person(db, w.ws, "member");
    const outsider = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, member);
    // No personal manager row: the managing team alone administers it.
    const id = randomUUID();
    const agentId = await fixtureAgent(db, {
      id,
      workspaceId: w.ws,
      managingTeamId: team,
      slug: `a-${id.slice(0, 8)}`,
      name: "agent",
    });
    const scheduled: Parameters<typeof anyApprover>[0] = {
      workspaceId: w.ws,
      agentId,
      place: "scheduled",
      requesterUserId: null,
      channels: [],
    };
    const candidates = () => allCandidates(db, w.ws, agentId);
    expect(await candidates()).toContainEqual({
      userId: idOf(member),
      role: "member",
      agentRelation: "manager",
    });
    expect((await candidates()).map((c) => c.userId)).not.toContain(
      idOf(outsider),
    );
    expect(await anyApprover(scheduled, await candidates(), undefined)).toBe(
      true,
    );

    expect(await disable(w, member)).toMatchObject({
      outcome: "changed",
      effects: { agentsLeftWithoutAdmin: [{ id: agentId }] },
    });
    expect((await candidates()).some((c) => c.agentRelation !== null)).toBe(
      false,
    );
    expect(await anyApprover(scheduled, await candidates(), undefined)).toBe(
      false,
    );
    // Where the table names the workspace's owners, they still answer.
    expect(
      await anyApprover(
        { ...scheduled, place: "console" },
        await candidates(),
        undefined,
      ),
    ).toBe(true);

    // A holding team's plain member is in the table as no manager.
    const held = await holdingTeam(w.ws);
    await joinTeam(db, w.owner, held, outsider);
    const heldAgent = await agentOf(w, held);
    const heldRows = await allCandidates(db, w.ws, heldAgent);
    expect(heldRows.some((c) => c.userId === idOf(outsider))).toBe(false);
  });

  test("a disable that leaves another active manager names nothing; one that leaves plain members alone names the agent", async () => {
    const w = await world();
    const a = await person(db, w.ws, "member");
    const b = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, a);
    await joinTeam(db, w.owner, team, b, "manager");
    const plain = await person(db, w.ws, "member");
    await joinTeam(db, w.owner, team, plain);
    const agentId = await agentOf(w, team);
    expect(await disable(w, a)).toMatchObject({
      effects: { agentsLeftWithoutAdmin: [] },
    });
    expect(await disable(w, b)).toMatchObject({
      effects: { agentsLeftWithoutAdmin: [{ id: agentId }] },
    });
  });

  test("giving an agent a managing team nobody active manages is refused by the store, and one with no active member by the trigger too", async () => {
    const w = await world();
    const only = await person(db, w.ws, "member");
    const from = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, from, only);
    const agentId = await agentOf(w, from);
    const empty = await newTeam(db, w.owner);
    const store = createPostgresManagingTeamStore(db);
    const move = (teamId: string) =>
      store.set({
        actor: acting(w.owner),
        receiptId: randomUUID(),
        agentId,
        teamId,
        keep: {},
      });
    expect(await move(empty)).toEqual({
      outcome: "team_empty",
      agentIds: [agentId],
    });
    await expect(
      client.query("UPDATE agents SET managing_team_id = $2 WHERE id = $1", [
        agentId,
        empty,
      ]),
    ).rejects.toThrow(REFUSED);
    await joinTeam(db, w.owner, empty, only);
    await joinTeam(db, w.owner, empty, await person(db, w.ws, "member"));
    await disable(w, only);
    expect(await move(empty)).toMatchObject({ outcome: "team_empty" });
    const next = await person(db, w.ws, "member");
    await joinTeam(db, w.owner, empty, next);
    expect(await move(empty)).toMatchObject({ outcome: "set" });
  });

  test("archiving a managing team stays refused as before, and the trigger backs it", async () => {
    const w = await world();
    const only = await person(db, w.ws, "member");
    const team = await newTeam(db, w.owner);
    await joinTeam(db, w.owner, team, only);
    const agentId = await agentOf(w, team);
    expect(
      await createPostgresTeamStore(db).delete({
        actor: acting(w.owner),
        receiptId: randomUUID(),
        teamId: team,
      }),
    ).toEqual({ outcome: "manages_agents", agentIds: [agentId] });
    await expect(
      client.query(
        "UPDATE member_teams SET archived_at = now() WHERE id = $1",
        [team],
      ),
    ).rejects.toThrow(REFUSED);
  });

  test("an agent is not made with a managing team that has no active member", async () => {
    const w = await world();
    const empty = await newTeam(db, w.owner);
    const make = (teamId: string) =>
      createPostgresAgentStore(db).create({
        principal: w.owner,
        workspaceId: w.ws,
        slug: `a-${randomUUID().slice(0, 8)}`,
        name: "agent",
        managingTeam: { id: teamId },
        card: agentCardRequestSchema.parse({
          role: "재무 분석가",
          instructions: "x",
          model: "claude-sonnet-5",
          capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
        }),
        contentSha256: "a".repeat(64),
        createdBy: idOf(w.owner),
      });
    expect(await make(empty)).toEqual({ outcome: "team_empty" });
    const member = await person(db, w.ws, "member");
    await joinTeam(db, w.owner, empty, member);
    expect(await make(empty)).toMatchObject({ outcome: "created" });
  });
});
