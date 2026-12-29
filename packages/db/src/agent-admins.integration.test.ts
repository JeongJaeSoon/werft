import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  agentCardRequestSchema,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type ActingManager,
  type Caller,
  callerFor,
  createAgentAdminService,
  createAgentService,
  createAuthorizationPolicy,
  type SessionCatalog,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresAgentAdminStore } from "./access-control/agent-admins.ts";
import { createDatabaseAgentAuthority } from "./access-control/agent-authority.ts";
import { createPostgresWorkspaceKeyStore } from "./access-control/api-keys.ts";
import { createDatabaseIdentityReader } from "./access-control/identity-reader.ts";
import { createPostgresInviteStore } from "./access-control/invites.ts";
import { createPostgresAgentStore } from "./agents/agents.ts";
import * as schema from "./schema.ts";
import {
  agentAdmins,
  agentReleases,
  agentVersions,
  apiKeys,
  memberships,
  receipts,
  sessions,
  workspaces,
} from "./schema.ts";
import { waitsOn } from "./testing/lock-wait.ts";
import { allowFor, allowOf } from "./testing/member-manage-allow.ts";
import { person } from "./testing/people.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testSessionCatalog,
} from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const CATALOG: SessionCatalog = testSessionCatalog();
const CARD = agentCardRequestSchema.parse({
  role: "재무 분석가",
  instructions: "v1",
  model: "claude-sonnet-5",
  capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
});

async function refusal(query: PromiseLike<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    return String((error as { cause?: Error }).cause?.message ?? error);
  }
  return "accepted";
}

integration(
  "agent managers, the owner role and agent keys on PostgreSQL",
  () => {
    let database: TempDatabase;
    let pool: Pool;
    let db: NodePgDatabase<typeof schema>;

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "agent_admins_it" });
      pool = new Pool({ connectionString: database.url, max: 8 });
      db = drizzle(pool, { schema });
    }, 60_000);

    afterAll(async () => {
      await pool.end();
      await database.drop();
    }, 60_000);

    const policy = () =>
      createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
      });

    async function workspace() {
      const workspaceId = randomUUID();
      const slug = `ws-${workspaceId.slice(0, 8)}`;
      await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
      return workspaceId;
    }

    /** A live team of `members`: the first its manager, as the store has it. */
    async function team(workspaceId: string, ...members: Caller[]) {
      const teamId = randomUUID();
      await db.insert(schema.memberTeams).values({
        id: teamId,
        workspaceId,
        name: `team-${teamId.slice(0, 8)}`,
      });
      for (const [i, member] of members.entries()) {
        await db.insert(schema.memberTeamMembers).values({
          id: randomUUID(),
          workspaceId,
          teamId,
          userId: member.actor?.userId ?? "",
          role: i === 0 ? "manager" : "member",
        });
      }
      return teamId;
    }

    // Makes `teamId` the holding team of migration 0243, whose agents alone
    // keep a manager row; no write path names one, so tests set it here.
    async function hold(teamId: string) {
      await db
        .update(schema.memberTeams)
        .set({ holdsUnassigned: true })
        .where(eq(schema.memberTeams.id, teamId));
    }

    function acting(caller: Caller): ActingManager {
      const userId = caller.actor?.userId;
      if (!userId) throw new Error("no person");
      return { principal: caller, workspaceId: caller.ownerId, userId };
    }

    async function allows(
      caller: Caller,
      action: "agent.manage" | "api_key.manage",
      agentId: string,
    ) {
      const decision = await policy().authorize({
        subject: caller.subject,
        action,
        resource: { kind: "agent", id: agentId, owner_scope: caller.ownerId },
        request_id: caller.requestId,
      });
      return decision.outcome === "allow";
    }

    function agentsService() {
      return createAgentService({
        authorization: policy(),
        store: createPostgresAgentStore(db),
        catalog: CATALOG,
        runtimes: TEST_RUNTIMES,
      });
    }

    test("a member who creates an agent administers it and no other", async () => {
      const workspaceId = await workspace();
      const owner = await person(db, workspaceId, "owner");
      const member = await person(db, workspaceId, "member");
      const other = await person(db, workspaceId, "member");
      const service = agentsService();

      const mine = await service.createAgent(member, {
        slug: "mine",
        name: "mine",
        managing_team_id: await team(workspaceId, member),
        card: CARD,
      });
      const theirs = await service.createAgent(owner, {
        slug: "theirs",
        name: "theirs",
        managing_team_id: await team(workspaceId, owner),
        card: CARD,
      });
      expect(
        await db
          .select({ userId: agentAdmins.userId })
          .from(agentAdmins)
          .where(eq(agentAdmins.agentId, mine.agent.id)),
      ).toEqual([{ userId: member.actor?.userId ?? "" }]);

      expect(await allows(member, "agent.manage", mine.agent.id)).toBe(true);
      expect(await allows(member, "api_key.manage", mine.agent.id)).toBe(true);
      expect(await allows(member, "agent.manage", theirs.agent.id)).toBe(false);
      expect(await allows(other, "agent.manage", mine.agent.id)).toBe(false);
      // The member edits what they made, through the agent service itself.
      await service.updateAgent(member, mine.agent.id, { name: "renamed" });

      // An owner who leaves the workspace administers nothing.
      await db
        .update(memberships)
        .set({ disabledAt: new Date() })
        .where(eq(memberships.userId, member.actor?.userId ?? ""));
      expect(
        await createDatabaseAgentAuthority(db).relationTo(
          workspaceId,
          mine.agent.id,
          member.actor?.userId ?? "",
        ),
      ).toBeNull();
    });

    test("an agent of the holding team keeps its last manager row: the service says LAST_AGENT_MANAGER and the database refuses at commit", async () => {
      const workspaceId = await workspace();
      const owner = await person(db, workspaceId, "owner");
      const member = await person(db, workspaceId, "member");
      const memberId = member.actor?.userId ?? "";
      const managing = await team(workspaceId, member);
      const { agent } = await agentsService().createAgent(member, {
        slug: "kept",
        name: "kept",
        managing_team_id: managing,
        card: CARD,
      });
      await hold(managing);
      const adminRows = async () =>
        (
          await db
            .select({ userId: agentAdmins.userId })
            .from(agentAdmins)
            .where(eq(agentAdmins.agentId, agent.id))
        ).map((row) => row.userId);
      // Made with its creator as manager, never with none.
      expect(await adminRows()).toEqual([memberId]);

      const admins = createAgentAdminService({
        authorization: policy(),
        store: createPostgresAgentAdminStore(db),
      });
      await expect(
        admins.removeAgentManager(member, agent.id, memberId),
      ).rejects.toMatchObject({ code: "LAST_AGENT_MANAGER" });
      await expect(
        admins.removeAgentManager(owner, agent.id, memberId),
      ).rejects.toMatchObject({ code: "LAST_AGENT_MANAGER" });
      expect(await adminRows()).toEqual([memberId]);

      // Past the service, PostgreSQL itself refuses the write at commit.
      expect(
        await refusal(
          pool.query("DELETE FROM agent_admins WHERE agent_id = $1", [
            agent.id,
          ]),
        ),
      ).toContain("would be left with no admin");
      expect(await adminRows()).toEqual([memberId]);

      // With a team beside them, the person may go.
      const teamId = await team(workspaceId, owner);
      await admins.addAgentAdditionalTeam(owner, agent.id, teamId);
      await admins.removeAgentManager(member, agent.id, memberId);
      expect(await adminRows()).toEqual([]);
      await expect(
        admins.removeAgentAdditionalTeam(owner, agent.id, teamId),
      ).rejects.toMatchObject({ code: "LAST_AGENT_MANAGER" });
    });

    test("any other agent's last manager row may go: its managing team's managers administer it", async () => {
      const workspaceId = await workspace();
      const member = await person(db, workspaceId, "member");
      const teammate = await person(db, workspaceId, "member");
      const memberId = member.actor?.userId ?? "";
      const { agent } = await agentsService().createAgent(member, {
        slug: "team-run",
        name: "team-run",
        managing_team_id: await team(workspaceId, teammate, member),
        card: CARD,
      });
      const admins = createAgentAdminService({
        authorization: policy(),
        store: createPostgresAgentAdminStore(db),
      });
      // The managing team's manager takes the creator's row off.
      await admins.removeAgentManager(teammate, agent.id, memberId);
      expect(
        await db
          .select({ userId: agentAdmins.userId })
          .from(agentAdmins)
          .where(eq(agentAdmins.agentId, agent.id)),
      ).toEqual([]);
      expect(await allows(member, "agent.manage", agent.id)).toBe(false);
      expect(await allows(teammate, "api_key.manage", agent.id)).toBe(true);
    });

    test("two transactions taking an agent's last two manager rows queue on the agent row, and the second is refused", async () => {
      const workspaceId = await workspace();
      const member = await person(db, workspaceId, "member");
      const other = await person(db, workspaceId, "member");
      const memberId = member.actor?.userId ?? "";
      const otherId = other.actor?.userId ?? "";
      const managing = await team(workspaceId, member);
      const { agent } = await agentsService().createAgent(member, {
        slug: "queued",
        name: "queued",
        managing_team_id: managing,
        card: CARD,
      });
      await hold(managing);
      await db
        .insert(agentAdmins)
        .values({ workspaceId, agentId: agent.id, userId: otherId });
      const take =
        "DELETE FROM agent_admins WHERE agent_id = $1 AND user_id = $2";
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await first.query("BEGIN");
        await first.query(take, [agent.id, memberId]);
        // The deferred checks run now, so the second one runs while the first
        // transaction is still open.
        await first.query("SET CONSTRAINTS ALL IMMEDIATE");
        const pid = (await first.query("SELECT pg_backend_pid() AS pid"))
          .rows[0]?.pid as number;
        await second.query("BEGIN");
        await second.query(take, [agent.id, otherId]);
        let settled = false;
        const checked = second
          .query("SET CONSTRAINTS ALL IMMEDIATE")
          .then(
            () => "accepted",
            (error: Error) => error.message,
          )
          .finally(() => {
            settled = true;
          });
        expect(await waitsOn(db, pid, () => settled)).toBe(true);
        await first.query("COMMIT");
        expect(await checked).toContain("would be left with no admin");
      } finally {
        await first.query("ROLLBACK").catch(() => {});
        await second.query("ROLLBACK").catch(() => {});
        first.release();
        second.release();
      }
      const left = await db
        .select({ userId: agentAdmins.userId })
        .from(agentAdmins)
        .where(eq(agentAdmins.agentId, agent.id));
      expect(left.map((row) => row.userId)).toEqual([otherId]);
    });

    test("a team archive that commits while a removal is past its count leaves the removal last_manager, not a server error", async () => {
      const workspaceId = await workspace();
      const owner = await person(db, workspaceId, "owner");
      const member = await person(db, workspaceId, "member");
      const ownerId = owner.actor?.userId ?? "";
      const memberId = member.actor?.userId ?? "";
      const managing = await team(workspaceId, member);
      const { agent } = await agentsService().createAgent(member, {
        slug: "archived-under",
        name: "archived-under",
        managing_team_id: managing,
        card: CARD,
      });
      await hold(managing);
      const teamId = await team(workspaceId, owner);
      await createAgentAdminService({
        authorization: policy(),
        store: createPostgresAgentAdminStore(db),
      }).addAgentAdditionalTeam(owner, agent.id, teamId);

      // Holding the person's row stops the removal at its delete, after it
      // counted two manager rows.
      const blocker = await pool.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(
          "SELECT 1 FROM agent_admins WHERE agent_id = $1 AND user_id = $2 FOR UPDATE",
          [agent.id, memberId],
        );
        const pid = (await blocker.query("SELECT pg_backend_pid() AS pid"))
          .rows[0]?.pid as number;
        let settled = false;
        const removal = createPostgresAgentAdminStore(db)
          .remove({
            actor: { principal: owner, workspaceId, userId: ownerId },
            receiptId: randomUUID(),
            agentId: agent.id,
            subject: { kind: "user", id: memberId },
          })
          .finally(() => {
            settled = true;
          });
        expect(await waitsOn(db, pid, () => settled)).toBe(true);
        // The team archive's own writes, committed in between.
        const archiver = await pool.connect();
        try {
          await archiver.query("BEGIN");
          await archiver.query(
            "DELETE FROM agent_admin_teams WHERE team_id = $1",
            [teamId],
          );
          await archiver.query(
            "UPDATE member_teams SET archived_at = now() WHERE id = $1",
            [teamId],
          );
          await archiver.query("COMMIT");
        } finally {
          archiver.release();
        }
        await blocker.query("ROLLBACK");
        expect(await removal).toEqual({ outcome: "last_manager" });
      } finally {
        await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
      }
      const left = await db
        .select({ userId: agentAdmins.userId })
        .from(agentAdmins)
        .where(eq(agentAdmins.agentId, agent.id));
      expect(left.map((row) => row.userId)).toEqual([memberId]);
    });

    test("an owner changes another owner's role and invites an owner", async () => {
      const workspaceId = await workspace();
      const other = await person(db, workspaceId, "owner");
      const admin = await person(db, workspaceId, "owner");
      const member = await person(db, workspaceId, "member");
      const store = createPostgresInviteStore(db);
      const change = (by: Caller, target: Caller, role: WorkspaceRole) =>
        store.changeMemberRole({
          decision: allowFor(acting(by)),
          userId: target.actor?.userId ?? "",
          role,
          actor: acting(by),
          receiptId: randomUUID(),
        });

      expect(await change(admin, member, "owner")).toMatchObject({
        outcome: "changed",
        member: { role: "owner" },
      });
      expect(await change(admin, other, "member")).toMatchObject({
        outcome: "changed",
        member: { role: "member" },
      });
      expect(
        await store.createInvite({
          decision: allowFor(acting(admin)),
          id: randomUUID(),
          actor: acting(admin),
          email: "new-admin@example.invalid",
          role: "owner",
          tokenHash: new Uint8Array(32).fill(7),
          ttlMs: 60_000,
          receiptId: randomUUID(),
        }),
      ).toMatchObject({ outcome: "created" });
    });

    test("an agent key is a service key of its own workspace's agent", async () => {
      const workspaceId = await workspace();
      const elsewhere = await workspace();
      const owner = await person(db, workspaceId, "owner");
      const foreignOwner = await person(db, elsewhere, "owner");
      const agent = await agentsService().createAgent(owner, {
        slug: "bot",
        name: "bot",
        managing_team_id: await team(workspaceId, owner),
        card: CARD,
      });
      const foreign = await agentsService().createAgent(foreignOwner, {
        slug: "bot",
        name: "bot",
        managing_team_id: await team(elsewhere, foreignOwner),
        card: CARD,
      });
      const row = (
        agentId: string | null,
        kind: string,
        name: string | null = null,
      ) => ({
        id: randomUUID(),
        keyHash: new Uint8Array(32).map(() => Math.floor(Math.random() * 256)),
        ownerId: workspaceId,
        workspaceId,
        scopes: ["sessions:read"],
        kind,
        name,
        createdByUserId: owner.actor?.userId ?? null,
        agentId,
      });
      expect(
        await refusal(
          db.insert(apiKeys).values(row(agent.agent.id, "personal")),
        ),
      ).toContain("api_keys_agent_check");
      expect(
        await refusal(
          db.insert(apiKeys).values(row(foreign.agent.id, "agent")),
        ),
      ).toContain("api_keys_agent_fk");
      // No key reaches a whole workspace as itself.
      expect(
        await refusal(db.insert(apiKeys).values(row(null, "agent"))),
      ).toContain("api_keys_agent_check");
      expect(
        await refusal(db.insert(apiKeys).values(row(null, "operator"))),
      ).toContain("api_keys_operator_check");
      expect(
        await refusal(db.insert(apiKeys).values(row(null, "service"))),
      ).toContain("api_keys_kind_check");
      for (const name of ["", " ci", "x".repeat(65)]) {
        expect(
          await refusal(
            db.insert(apiKeys).values(row(agent.agent.id, "agent", name)),
          ),
        ).toContain("api_keys_name_check");
      }
      expect(
        await refusal(
          db.insert(apiKeys).values(row(agent.agent.id, "agent", "ci-deploy")),
        ),
      ).toBe("accepted");
    });

    test("keys issued, listed and revoked leave receipts and reach only their agent", async () => {
      const workspaceId = await workspace();
      const owner = await person(db, workspaceId, "owner");
      const member = await person(db, workspaceId, "member");
      const agent = await agentsService().createAgent(member, {
        slug: "bot",
        name: "bot",
        managing_team_id: await team(workspaceId, member),
        card: CARD,
      });
      const other = await agentsService().createAgent(owner, {
        slug: "other",
        name: "other",
        managing_team_id: await team(workspaceId, owner),
        card: CARD,
      });
      const store = createPostgresWorkspaceKeyStore(db);
      const issue = (
        by: Caller,
        kind: "personal" | "agent",
        agentId: string | null,
      ) =>
        store.issue({
          decision: allowOf({
            workspaceId,
            actorUserId: by.actor?.userId ?? "",
            action:
              kind === "personal" ? "api_key.manage_own" : "api_key.manage",
          }),
          principal: by,
          id: randomUUID(),
          workspaceId,
          keyHash: new Uint8Array(32).map(() =>
            Math.floor(Math.random() * 256),
          ),
          kind,
          name: null,
          agentId,
          createdByUserId: by.actor?.userId ?? "",
          scopes: ["sessions:read", "sessions:write"],
          expiresAt: null,
          receiptId: randomUUID(),
        });

      const bound = await issue(member, "agent", agent.agent.id);
      const personal = await issue(member, "personal", null);
      const othersKey = await issue(owner, "agent", other.agent.id);
      if (
        bound.outcome !== "issued" ||
        personal.outcome !== "issued" ||
        othersKey.outcome !== "issued"
      ) {
        throw new Error("issue failed");
      }
      expect(await issue(member, "agent", randomUUID())).toEqual({
        outcome: "agent_not_found",
      });

      const ids = (keys: { id: string }[]) => keys.map((key) => key.id).sort();
      expect(
        ids(
          (
            await store.list(
              workspaceId,
              {
                personalOf: member.actor?.userId ?? "",
              },
              { limit: 50 },
            )
          ).items,
        ),
      ).toEqual(ids([bound.key, personal.key]));
      expect(
        ids(
          (
            await store.list(
              workspaceId,
              {
                personalOf: owner.actor?.userId ?? "",
              },
              { limit: 50 },
            )
          ).items,
        ),
      ).toEqual(ids([bound.key, othersKey.key]));

      // The key reaches sessions pinned to its agent's release, no others.
      const [version] = await db
        .select()
        .from(agentVersions)
        .where(eq(agentVersions.agentId, agent.agent.id));
      if (!version) throw new Error("no version");
      const releaseId = `rel-${randomUUID()}`;
      await db.insert(agentReleases).values({
        id: releaseId,
        agentId: agent.agent.id,
        versionId: version.id,
        cardSha256: version.contentSha256,
        connectionId: TEST_CONNECTION_ID,
        ...releaseSpecColumns(),
        runtimeConfigSnapshot: {},
        effectiveTools: [],
      });
      const pinned = randomUUID();
      const bare = randomUUID();
      for (const [id, agentReleaseId] of [
        [pinned, releaseId],
        [bare, null],
      ] as const) {
        await db.insert(sessions).values({
          id,
          ownerId: workspaceId,
          workspaceId,
          repoUrl: "https://example.invalid/app.git",
          branch: "main",
          ...sessionPinColumns(),
          agentReleaseId,
        });
      }
      const keyCaller = callerFor(
        {
          kind: "api_key",
          id: bound.key.id,
          owner_id: workspaceId,
          workspace_id: workspaceId,
          scopes: ["sessions:read", "sessions:write", "sessions:approve"],
        },
        { kind: "api" },
        randomUUID(),
        { creatorId: null },
      );
      const read = async (sessionId: string) =>
        (
          await policy().authorize({
            subject: keyCaller.subject,
            action: "session.read",
            resource: {
              kind: "session",
              id: sessionId,
              owner_scope: workspaceId,
            },
            request_id: keyCaller.requestId,
          })
        ).reason_code;
      expect(await read(pinned)).toBe("ok");
      expect(await read(bare)).toBe("agent_ceiling");
      expect(
        (
          await policy().authorize({
            subject: keyCaller.subject,
            action: "session.submit",
            resource: {
              kind: "session",
              id: null,
              owner_scope: workspaceId,
              agent_id: other.agent.id,
            },
            request_id: keyCaller.requestId,
          })
        ).reason_code,
      ).toBe("agent_ceiling");

      const revoked = await store.revoke({
        decision: allowOf({
          workspaceId,
          actorUserId: member.actor?.userId ?? "",
          action: "api_key.manage",
        }),
        principal: member,
        workspaceId,
        keyId: bound.key.id,
        receiptId: randomUUID(),
      });
      expect(revoked).toMatchObject({ outcome: "revoked" });
      expect(
        await store.revoke({
          decision: allowOf({
            workspaceId,
            actorUserId: member.actor?.userId ?? "",
            action: "api_key.manage",
          }),
          principal: member,
          workspaceId,
          keyId: bound.key.id,
          receiptId: randomUUID(),
        }),
      ).toMatchObject({ outcome: "already_revoked" });
      expect(await read(pinned)).toBe("disabled");

      const written = await db
        .select({
          operation: receipts.operation,
          result: receipts.result,
          requestId: receipts.requestId,
        })
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, workspaceId),
            eq(receipts.targetRef, {
              resource: { kind: "api_key", id: bound.key.id },
              workspace_id: workspaceId,
            }),
          ),
        );
      expect(written.map((row) => row.operation).sort()).toEqual([
        "create_api_key",
        "revoke_api_key",
      ]);
      // Joins each receipt to the decision that let it through.
      expect(written.map((row) => row.requestId)).toEqual([
        member.requestId,
        member.requestId,
      ]);
      expect(JSON.stringify(written)).not.toMatch(/csp_|werft_/);
    });

    test("a role lowered after the decision stops the key and narrows the list", async () => {
      const workspaceId = await workspace();
      const owner = await person(db, workspaceId, "owner");
      const demoted = await person(db, workspaceId, "owner");
      const userId = demoted.actor?.userId ?? "";
      const agent = await agentsService().createAgent(owner, {
        slug: "bot",
        name: "bot",
        managing_team_id: await team(workspaceId, owner),
        card: CARD,
      });
      const other = await agentsService().createAgent(owner, {
        slug: "other",
        name: "other",
        managing_team_id: await team(workspaceId, owner),
        card: CARD,
      });
      const store = createPostgresWorkspaceKeyStore(db);
      const othersKey = await store.issue({
        decision: allowOf({
          workspaceId,
          actorUserId: owner.actor?.userId ?? "",
          action: "api_key.manage",
        }),
        principal: owner,
        id: randomUUID(),
        workspaceId,
        keyHash: new Uint8Array(32).map(() => Math.floor(Math.random() * 256)),
        kind: "agent",
        name: null,
        agentId: other.agent.id,
        createdByUserId: owner.actor?.userId ?? "",
        scopes: ["sessions:read"],
        expiresAt: null,
        receiptId: randomUUID(),
      });
      expect(othersKey.outcome).toBe("issued");
      // The policy allowed `demoted` as an owner; the role falls before the write.
      await db
        .update(memberships)
        .set({ role: "member" })
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.userId, userId),
          ),
        );
      const issue = (
        agentId: string,
        scopes: ("sessions:read" | "sessions:recover")[],
      ) =>
        store.issue({
          decision: allowOf({
            workspaceId,
            actorUserId: userId,
            action: "api_key.manage",
          }),
          principal: demoted,
          id: randomUUID(),
          workspaceId,
          keyHash: new Uint8Array(32).map(() =>
            Math.floor(Math.random() * 256),
          ),
          kind: "agent",
          name: null,
          agentId,
          createdByUserId: userId,
          scopes,
          expiresAt: null,
          receiptId: randomUUID(),
        });
      expect(await issue(other.agent.id, ["sessions:read"])).toEqual({
        outcome: "outranked",
      });
      expect(await issue(agent.agent.id, ["sessions:read"])).toEqual({
        outcome: "outranked",
      });
      // An agent's manager may still issue for it, within a member's scopes.
      await db.insert(agentAdmins).values({
        workspaceId,
        agentId: agent.agent.id,
        userId,
        createdBy: owner.actor?.userId ?? "",
      });
      expect(await issue(agent.agent.id, ["sessions:recover"])).toEqual({
        outcome: "scope_not_grantable",
        beyond: ["sessions:recover"],
      });
      const bound = await issue(agent.agent.id, ["sessions:read"]);
      if (bound.outcome !== "issued") throw new Error(bound.outcome);
      expect(
        await db
          .select()
          .from(apiKeys)
          .where(eq(apiKeys.workspaceId, workspaceId)),
      ).toHaveLength(2);

      const listed = await store.list(
        workspaceId,
        { personalOf: userId },
        { limit: 50 },
      );
      expect(listed.items.map((key) => key.id)).toEqual([bound.key.id]);

      if (othersKey.outcome !== "issued") throw new Error("not issued");
      const revoke = (keyId: string) =>
        store.revoke({
          decision: allowOf({
            workspaceId,
            actorUserId: userId,
            action: "api_key.manage",
          }),
          principal: demoted,
          workspaceId,
          keyId,
          receiptId: randomUUID(),
        });
      expect(await revoke(othersKey.key.id)).toEqual({
        outcome: "outranked",
      });
      expect(await revoke(bound.key.id)).toMatchObject({ outcome: "revoked" });
    });
  },
);
