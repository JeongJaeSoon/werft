import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresMemoryRefusalListStore,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type AgentRecord,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createMemoryRefusalListService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

describe("an agent's memory refusals over the real policy and store", () => {
  let pool: PGlite;
  let refusals: ReturnType<typeof createMemoryRefusalListService>;
  const workspaceId = crypto.randomUUID();
  const agents = { a: crypto.randomUUID(), b: crypto.randomUUID() };
  const ids = {
    admin: crypto.randomUUID(),
    adminOfA: crypto.randomUUID(),
    adminOfB: crypto.randomUUID(),
    member: crypto.randomUUID(),
  };

  function user(who: keyof typeof ids, role: WorkspaceRole): Caller {
    return callerFor(
      {
        kind: "user",
        id: ids[who],
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      crypto.randomUUID(),
    );
  }

  // The workspace admin's own personal key, every scope it can hold.
  const adminKey = (): Caller =>
    callerFor(
      {
        kind: "api_key",
        id: crypto.randomUUID(),
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      crypto.randomUUID(),
      { creatorId: ids.admin },
    );

  async function refusal(
    agentId: string,
    path: string,
    reason: string,
    firstAt: string,
    lastAt: string,
    sha: string,
  ) {
    await pool.query(
      `INSERT INTO memory_harvest_refusals
         (workspace_id, agent_id, path, body_sha256, reason, first_at, last_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [workspaceId, agentId, path, sha.repeat(64), reason, firstAt, lastAt],
    );
  }

  beforeAll(async () => {
    pool = await migratedPGlite();
    const db = drizzle(pool, { schema }) as unknown as schema.Database;
    refusals = createMemoryRefusalListService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
        decisions: createPostgresDecisionLog(db),
      }),
      agents: {
        get: async (_workspaceId, agentId) =>
          agentId === agents.a || agentId === agents.b
            ? ({ id: agentId } as unknown as AgentRecord)
            : null,
      },
      store: createPostgresMemoryRefusalListStore(db),
    });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "memory", name: "Memory" });
    for (const [who, id] of Object.entries(ids)) {
      await db.insert(users).values({
        id,
        email: `${who.toLowerCase()}@example.com`,
        displayName: who,
      });
      await db.insert(memberships).values({
        workspaceId,
        userId: id,
        role: who === "admin" ? "admin" : "member",
      });
    }
    const managingTeamId = await fixtureTeam(db, workspaceId);
    for (const [slug, agentId, adminId] of [
      ["agent-a", agents.a, ids.adminOfA],
      ["agent-b", agents.b, ids.adminOfB],
    ] as const) {
      await fixtureAgent(
        db,
        { id: agentId, workspaceId, managingTeamId, slug, name: slug },
        { userId: adminId },
      );
    }
    await refusal(
      agents.a,
      "(turn)",
      "turn_not_read_write",
      "2026-12-03 00:00:09+00",
      "2026-12-03 00:00:09+00",
      "a",
    );
    await refusal(
      agents.a,
      "notes/keys.md",
      "secret",
      "2026-12-02 00:00:00+00",
      "2026-12-02 00:00:05+00",
      "b",
    );
    await refusal(
      agents.a,
      "big.md",
      "size",
      "2026-12-01 00:00:00+00",
      "2026-12-01 00:00:00+00",
      "c",
    );
    await refusal(
      agents.b,
      "other.md",
      "path",
      "2026-12-04 00:00:00+00",
      "2026-12-04 00:00:00+00",
      "d",
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
  });

  test("an admin and the agent's admin read its rows, newest first, and no other agent's", async () => {
    for (const caller of [user("admin", "admin"), user("adminOfA", "member")]) {
      expect(
        await refusals.listMemoryHarvestRefusals(caller, agents.a, {
          limit: 50,
        }),
      ).toEqual({
        items: [
          {
            path: "(turn)",
            reason: "turn_not_read_write",
            first_at: "2026-12-03T00:00:09.000Z",
            last_at: "2026-12-03T00:00:09.000Z",
          },
          {
            path: "notes/keys.md",
            reason: "secret",
            first_at: "2026-12-02T00:00:00.000Z",
            last_at: "2026-12-02T00:00:05.000Z",
          },
          {
            path: "big.md",
            reason: "size",
            first_at: "2026-12-01T00:00:00.000Z",
            last_at: "2026-12-01T00:00:00.000Z",
          },
        ],
        next_cursor: null,
      });
    }
  });

  test("pages follow the cursor to the end, and a forged cursor is refused", async () => {
    const admin = user("admin", "admin");
    const first = await refusals.listMemoryHarvestRefusals(admin, agents.a, {
      limit: 2,
    });
    expect(first.items.map((item) => item.path)).toEqual([
      "(turn)",
      "notes/keys.md",
    ]);
    expect(first.next_cursor).not.toBeNull();
    const second = await refusals.listMemoryHarvestRefusals(admin, agents.a, {
      limit: 2,
      cursor: first.next_cursor ?? undefined,
    });
    expect(second).toEqual({
      items: [
        {
          path: "big.md",
          reason: "size",
          first_at: "2026-12-01T00:00:00.000Z",
          last_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      next_cursor: null,
    });
    await expect(
      refusals.listMemoryHarvestRefusals(admin, agents.a, {
        limit: 2,
        cursor: "eyJ4IjoxfQ",
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("another agent's admin, a member and the admin's own key are refused", async () => {
    for (const caller of [
      user("adminOfB", "member"),
      user("member", "member"),
      adminKey(),
    ]) {
      const refused = await refusals
        .listMemoryHarvestRefusals(caller, agents.a, { limit: 50 })
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(SessionServiceError);
      expect((refused as SessionServiceError).code).toBe("FORBIDDEN");
    }
  });

  test("an agent this workspace does not have is NOT_FOUND, even for an admin", async () => {
    const missing = await refusals
      .listMemoryHarvestRefusals(user("admin", "admin"), crypto.randomUUID(), {
        limit: 50,
      })
      .catch((error: unknown) => error);
    expect((missing as SessionServiceError).code).toBe("NOT_FOUND");
  });
});
