import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { WorkspaceRole } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import {
  agentAdminTeams,
  memberships,
  memberTeamMembers,
  memberTeams,
  receipts,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import {
  assignOwnerless,
  createPostgresAgentAdminStore,
  TEAM_MEMBERS_LOCKED,
} from "./agent-admins.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const MANAGERS: readonly WorkspaceRole[] = ["owner", "admin"];
const ROUNDS = 20;

// A team's archive, or the disable of its only live member, and naming that
// team to an ownerless agent, at once: the naming lands with someone in the
// team still live (an archive after it goes through the archive's own
// exception), or reads the other write and is refused. Never a naming
// committed with no one left to approve.
integration(
  "naming a team to an ownerless agent while the team is archived or its member disabled",
  () => {
    let database: TempDatabase;
    let pool: Pool;
    let db: NodePgDatabase<typeof schema>;

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "ownerless_assign_it" });
      pool = new Pool({ connectionString: database.url, max: 8 });
      db = drizzle(pool, { schema });
      // Checked at the naming's commit, against what has committed by then.
      await pool.query(`
      CREATE FUNCTION test_named_team_live() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.operation = 'assign_ownerless_agent_admin'
          AND NEW.result->'subject'->>'kind' = 'team'
          AND NOT EXISTS (
            SELECT 1 FROM agent_admin_teams a
            JOIN member_teams t ON t.id = a.team_id AND t.archived_at IS NULL
            JOIN member_team_members m
              ON m.team_id = t.id AND m.removed_at IS NULL
            JOIN memberships s ON s.user_id = m.user_id
              AND s.workspace_id = t.workspace_id AND s.disabled_at IS NULL
            JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
            WHERE a.agent_id = (NEW.target_ref->'resource'->>'id')::uuid
              AND t.id = (NEW.result->'subject'->>'id')::uuid
          ) THEN
          RAISE EXCEPTION 'named team % has no one live at commit', NEW.result->'subject'->>'id';
        END IF;
        RETURN NULL;
      END;
      $$;
      CREATE CONSTRAINT TRIGGER test_named_team_live AFTER INSERT ON receipts
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_named_team_live();
    `);
    }, 60_000);

    afterAll(async () => {
      await pool.end();
      await database.drop();
    }, 60_000);

    // An agent whose only admin's membership is disabled, and a live team
    // with one enabled member that administers nothing yet.
    async function round() {
      const ws = randomUUID();
      await db
        .insert(workspaces)
        .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
      const owner = await person(db, ws, "owner");
      const gone = await person(db, ws, "member");
      const agentId = randomUUID();
      await fixtureAgent(
        db,
        {
          id: agentId,
          workspaceId: ws,
          managingTeamId: await newTeam(db, owner),
          slug: `a-${agentId.slice(0, 8)}`,
          name: "agent",
        },
        { userId: idOf(gone) },
      );
      await db
        .update(memberships)
        .set({ disabledAt: new Date() })
        .where(eq(memberships.userId, idOf(gone)));
      const teamId = await newTeam(db, owner);
      const member = await person(db, ws, "member");
      await joinTeam(db, owner, teamId, member);
      return { ws, owner, agentId, teamId, memberId: idOf(member) };
    }

    // A connection holding a transaction open, and its backend pid. `letGo`
    // rolls back whatever the test left open (after a COMMIT it is a no-op)
    // so a failed test does not hand the pool a held lock.
    async function hold() {
      const held = await pool.connect();
      const letGo = async () => {
        await held.query("ROLLBACK").catch(() => undefined);
        held.release();
      };
      try {
        const { rows } = await held.query("SELECT pg_backend_pid() AS pid");
        await held.query("BEGIN");
        return { held, pid: rows[0].pid as number, letGo };
      } catch (error) {
        await letGo();
        throw error;
      }
    }

    // Until a session waits on the held transaction: the naming is queued
    // behind the held write. False if it never was.
    async function untilQueued(heldPid: number) {
      for (let i = 0; i < 500; i++) {
        const { rows } = await pool.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))",
          [heldPid],
        );
        if ((rows[0]?.n ?? 0) > 0) return true;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return false;
    }

    const assign = (
      by: Caller,
      agentId: string,
      teamId: string,
      receiptId: string,
    ) =>
      createPostgresAgentAdminStore(db).assignOwnerless({
        actor: acting(by),
        receiptId,
        agentId,
        subject: { kind: "team", id: teamId },
        managerRoles: MANAGERS,
      });

    const archive = (by: Caller, teamId: string) =>
      createPostgresTeamStore(db).delete({
        actor: acting(by),
        receiptId: randomUUID(),
        teamId,
      });

    const receiptCount = async (id: string) =>
      (
        await db
          .select({ id: receipts.id })
          .from(receipts)
          .where(eq(receipts.id, id))
      ).length;

    const liveTeamRows = async (agentId: string) =>
      (
        await db
          .select({ teamId: agentAdminTeams.teamId })
          .from(agentAdminTeams)
          .innerJoin(memberTeams, eq(memberTeams.id, agentAdminTeams.teamId))
          .where(
            and(
              eq(agentAdminTeams.agentId, agentId),
              isNull(memberTeams.archivedAt),
            ),
          )
      ).length;

    test("an archive holding the team first: the naming waits, reads the archive and is refused with no receipt", async () => {
      const r = await round();
      const { held, pid, letGo } = await hold();
      try {
        await held.query(
          "SELECT 1 FROM member_teams WHERE id = $1 FOR UPDATE",
          [r.teamId],
        );
        await held.query(
          "UPDATE member_teams SET archived_at = now() WHERE id = $1",
          [r.teamId],
        );
        const receiptId = randomUUID();
        const naming = assign(r.owner, r.agentId, r.teamId, receiptId);
        const queued = await untilQueued(pid);
        await held.query("COMMIT");
        expect(queued).toBe(true);
        expect(await naming).toEqual({
          outcome: "subject_inactive",
          reason: "team_archived",
        });
        expect(await receiptCount(receiptId)).toBe(0);
        expect(await liveTeamRows(r.agentId)).toBe(0);
      } finally {
        await letGo();
      }
    });

    // The team row and the member row stay as they were: only the person's
    // own rows change, which the naming must hold too.
    for (const scope of ["membership", "account"] as const) {
      test(`a ${scope} disable of the team's only live member holding its row first: the naming waits, reads it and is refused with no receipt`, async () => {
        const r = await round();
        const { held, pid, letGo } = await hold();
        try {
          if (scope === "membership") {
            await held.query(
              "UPDATE memberships SET disabled_at = now() WHERE user_id = $1 AND workspace_id = $2",
              [r.memberId, r.ws],
            );
          } else {
            await held.query(
              "UPDATE users SET disabled_at = now() WHERE id = $1",
              [r.memberId],
            );
          }
          const receiptId = randomUUID();
          const naming = assign(r.owner, r.agentId, r.teamId, receiptId);
          const queued = await untilQueued(pid);
          await held.query("COMMIT");
          expect(queued).toBe(true);
          expect(await naming).toEqual({
            outcome: "subject_inactive",
            reason: "team_no_active_member",
          });
          expect(await receiptCount(receiptId)).toBe(0);
          expect(await liveTeamRows(r.agentId)).toBe(0);
        } finally {
          await letGo();
        }
      });
    }

    // The naming locks only the first members it read; when all of them went
    // meanwhile, it reads the team again rather than refuse a team that still
    // has someone live.
    test(`a team whose first ${TEAM_MEMBERS_LOCKED} live members are disabled while the naming reads them: it reads again and names the team for the one left`, async () => {
      const r = await round();
      const ids = [r.memberId];
      for (let i = 0; i < TEAM_MEMBERS_LOCKED; i++) {
        const member = await person(db, r.ws, "member");
        await joinTeam(db, r.owner, r.teamId, member);
        ids.push(idOf(member));
      }
      // uuid order is byte order, which lowercase hex text sorts the same.
      const sampled = ids.sort().slice(0, TEAM_MEMBERS_LOCKED);
      const { held, pid, letGo } = await hold();
      try {
        await held.query(
          "UPDATE memberships SET disabled_at = now() WHERE workspace_id = $1 AND user_id = ANY($2::uuid[])",
          [r.ws, sampled],
        );
        const receiptId = randomUUID();
        const naming = assign(r.owner, r.agentId, r.teamId, receiptId);
        const queued = await untilQueued(pid);
        await held.query("COMMIT");
        expect(queued).toBe(true);
        expect((await naming).outcome).toBe("assigned");
        expect(await receiptCount(receiptId)).toBe(1);
        expect(await liveTeamRows(r.agentId)).toBe(1);
      } finally {
        await letGo();
      }
    }, 30_000);

    // The team already administers the agent; its only member is removed, so
    // the agent is ownerless. A held transaction locks the team and adds the
    // member back, uncommitted. The naming starts from a read that still has
    // that member, waits on the team lock, and goes on once the re-add
    // commits: the admin row is already there, so the naming adds nothing and
    // must not claim it did.
    test("a team already admin of the agent gets its member back while the naming waits: refused as no longer ownerless, with no receipt", async () => {
      const r = await round();
      await db.insert(agentAdminTeams).values({
        workspaceId: r.ws,
        agentId: r.agentId,
        teamId: r.teamId,
        createdBy: idOf(r.owner),
      });
      await db
        .update(memberTeamMembers)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(memberTeamMembers.teamId, r.teamId),
            eq(memberTeamMembers.userId, r.memberId),
          ),
        );
      const { held, pid, letGo } = await hold();
      try {
        await held.query(
          "SELECT 1 FROM member_teams WHERE id = $1 FOR UPDATE",
          [r.teamId],
        );
        await held.query(
          "INSERT INTO member_team_members (id, workspace_id, team_id, user_id) VALUES ($1, $2, $3, $4)",
          [randomUUID(), r.ws, r.teamId, r.memberId],
        );
        const receiptId = randomUUID();
        const naming = assignOwnerless(
          db,
          {
            actor: acting(r.owner),
            receiptId,
            agentId: r.agentId,
            subject: { kind: "team", id: r.teamId },
            managerRoles: MANAGERS,
          },
          async () => [r.memberId],
        );
        const queued = await untilQueued(pid);
        await held.query("COMMIT");
        const named = await naming;
        expect(queued).toBe(true);
        expect(named).toEqual({ outcome: "not_ownerless" });
        expect(await receiptCount(receiptId)).toBe(0);
      } finally {
        await letGo();
      }
    });

    test("a naming that commits first: the team is the admin at its commit, and a later archive goes through its own exception", async () => {
      const r = await round();
      const receiptId = randomUUID();
      expect(
        (await assign(r.owner, r.agentId, r.teamId, receiptId)).outcome,
      ).toBe("assigned");
      expect(await receiptCount(receiptId)).toBe(1);
      expect(await archive(r.owner, r.teamId)).toEqual({ outcome: "deleted" });
      expect(await liveTeamRows(r.agentId)).toBe(0);
    });

    test(`${ROUNDS} rounds at once: no deadlock, one of the two outcomes, a receipt only for a naming`, async () => {
      const seen = new Set<string>();
      for (let i = 0; i < ROUNDS; i++) {
        const r = await round();
        const receiptId = randomUUID();
        const [named, archived] = await Promise.all([
          assign(r.owner, r.agentId, r.teamId, receiptId),
          archive(r.owner, r.teamId),
        ]);
        expect(archived).toEqual({ outcome: "deleted" });
        if (named.outcome === "assigned") {
          expect(await receiptCount(receiptId)).toBe(1);
        } else {
          expect(named).toEqual({
            outcome: "subject_inactive",
            reason: "team_archived",
          });
          expect(await receiptCount(receiptId)).toBe(0);
        }
        // Either way the archive came last or refused the naming.
        expect(await liveTeamRows(r.agentId)).toBe(0);
        seen.add(named.outcome);
      }
      expect(seen.size).toBeGreaterThan(0);
    }, 60_000);
  },
);
