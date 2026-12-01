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
  memberTeams,
  receipts,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const MANAGERS: readonly WorkspaceRole[] = ["owner", "admin"];
const ROUNDS = 20;

// A team's archive and naming that team to an ownerless agent, at once: the
// naming lands with the team still live (an archive after it goes through
// the archive's own exception), or reads the archive and is refused. Never a
// naming committed with no one left to approve.
integration(
  "naming a team to an ownerless agent while the team is archived",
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
            JOIN member_teams t ON t.id = a.team_id
            WHERE a.agent_id = (NEW.target_ref->'resource'->>'id')::uuid
              AND t.id = (NEW.result->'subject'->>'id')::uuid
              AND t.archived_at IS NULL
          ) THEN
          RAISE EXCEPTION 'named team % is no longer live at commit', NEW.result->'subject'->>'id';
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
      await joinTeam(db, owner, teamId, await person(db, ws, "member"));
      return { ws, owner, agentId, teamId };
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
      const held = await pool.connect();
      try {
        await held.query("BEGIN");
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
        // Wait until the naming is queued on the team row.
        for (let i = 0; i < 200; i++) {
          const { rows } = await pool.query(
            "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND locktype IN ('transactionid', 'tuple')",
          );
          if ((rows[0]?.n ?? 0) > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await held.query("COMMIT");
        expect(await naming).toEqual({
          outcome: "subject_inactive",
          reason: "team_archived",
        });
        expect(await receiptCount(receiptId)).toBe(0);
        expect(await liveTeamRows(r.agentId)).toBe(0);
      } finally {
        held.release();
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
