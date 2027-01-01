import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  SESSION_SCOPE_VALUES,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAuditLogReader,
  createPostgresDecisionLog,
  createPostgresMemoryRefusalListStore,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  workspaces,
} from "@werft-ai/db";
import * as dbTables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "@werft-ai/db/testing/spec-pins";
import {
  type AgentRecord,
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAuditLogService,
  createAuthorizationPolicy,
  createMemoryRefusalListService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { auditTargetNamesOn } from "./audit-log-wiring.ts";

// Erasing an earlier revision's text, over the real policy and store: who
// may, what stays, and that no read finds the text afterwards.
describe("erasing an earlier revision of an agent's memory file", () => {
  let pool: PGlite;
  let authorization: AuthorizationPolicy;
  let memory: ReturnType<typeof createMemoryRefusalListService>;
  let audit: ReturnType<typeof createAuditLogService>;
  const workspaceId = randomUUID();
  const agents = { a: randomUUID(), b: randomUUID() };
  const ids = {
    admin: randomUUID(),
    teamOfA: randomUUID(),
    teamOfB: randomUUID(),
    member: randomUUID(),
  };
  const docs = { plan: randomUUID(), held: randomUUID(), other: randomUUID() };
  const session = randomUUID();
  // The object store the deletion records go to.
  const recorded: unknown[] = [];
  let storeDown = false;
  // The text of the revisions erased below; nothing may hold it after.
  const ORIGINAL = "the deploy key rotates on the 3rd, ask Mina";
  const UNMERGED = "Mina keeps the spare";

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
      randomUUID(),
    );
  }

  // The workspace owner's own personal key, every scope it can hold.
  const adminKey = (): Caller =>
    callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: ids.admin },
    );

  const sha256 = (body: string) =>
    new Bun.CryptoHasher("sha256").update(body).digest("hex");

  async function file(
    id: string,
    agentId: string,
    path: string,
    current: number,
    revisions: [number, string, string, string | null][],
  ) {
    await pool.query(
      `INSERT INTO memory_documents
         (id, workspace_id, scope, agent_id, path, state, current_revision)
       VALUES ($1, $2, 'agent', $3, $4, 'active', $5)`,
      [id, workspaceId, agentId, path, current],
    );
    for (const [revision, body, scan, unmerged] of revisions) {
      await pool.query(
        `INSERT INTO memory_revisions
           (document_id, revision, title, body, body_sha256, scan_status,
            author_session_id, author_turn_id, unmerged, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          revision,
          path,
          body,
          sha256(body),
          scan,
          session,
          revision,
          unmerged,
          `2026-12-0${revision} 00:00:00+00`,
        ],
      );
    }
  }

  const erase = (caller: Caller, documentId: string, revision: number) =>
    memory
      .eraseMemoryRevision(caller, agents.a, documentId, revision)
      .catch((error: unknown) => error);

  const codeOf = (error: unknown) =>
    error instanceof SessionServiceError ? error.code : error;

  async function receipts() {
    const { rows } = await pool.query<{ result: unknown }>(
      "SELECT result FROM receipts WHERE operation = 'erase_memory_revision' ORDER BY created_at",
    );
    return rows.map((row) => row.result);
  }

  async function revision(documentId: string, number: number) {
    const { rows } = await pool.query<{
      body: string;
      unmerged: unknown;
      erased_by: string | null;
    }>(
      "SELECT body, unmerged, erased_by FROM memory_revisions WHERE document_id = $1 AND revision = $2",
      [documentId, number],
    );
    return rows[0];
  }

  // Every table of the database whose rows hold the text anywhere.
  async function tablesHolding(text: string) {
    const { rows: tables } = await pool.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1",
    );
    const found: string[] = [];
    for (const { name } of tables) {
      const { rows } = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${name}" t WHERE strpos(t::text, $1) > 0`,
        [text],
      );
      if ((rows[0]?.n ?? 0) > 0) found.push(name);
    }
    return found;
  }

  beforeAll(async () => {
    pool = await migratedPGlite();
    const db = drizzle(pool, {
      schema: dbTables,
    }) as unknown as schema.Database;
    authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
      decisions: createPostgresDecisionLog(db),
    });
    memory = createMemoryRefusalListService({
      authorization,
      agents: {
        get: async (_workspaceId, agentId) =>
          agentId === agents.a || agentId === agents.b
            ? ({ id: agentId } as unknown as AgentRecord)
            : null,
      },
      store: createPostgresMemoryRefusalListStore(db, {
        write: async (record) => {
          if (storeDown) throw new Error("the object store is down");
          recorded.push(record);
          return "stored";
        },
        list: async () => [],
        read: async () => "",
      }),
    });
    audit = createAuditLogService({
      authorization,
      reader: createPostgresAuditLogReader(db),
      targetNames: auditTargetNamesOn(db, authorization),
    });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "erase", name: "Erase" });
    for (const [who, id] of Object.entries(ids)) {
      await db.insert(users).values({
        id,
        email: `${who.toLowerCase()}@example.com`,
        displayName: who,
      });
      await db.insert(memberships).values({
        workspaceId,
        userId: id,
        role: who === "admin" ? "owner" : "member",
      });
    }
    const managingTeamId = await fixtureTeam(db, workspaceId);
    // Each agent's manager is a team, and its one member is that agent's manager.
    for (const [slug, agentId, memberId] of [
      ["agent-a", agents.a, ids.teamOfA],
      ["agent-b", agents.b, ids.teamOfB],
    ] as const) {
      const teamId = randomUUID();
      await db
        .insert(memberTeams)
        .values({ id: teamId, workspaceId, name: `owners of ${slug}` });
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        role: "manager",
        teamId,
        userId: memberId,
      });
      await fixtureAgent(
        db,
        { id: agentId, workspaceId, managingTeamId, slug, name: slug },
        { teamId },
      );
    }
    await pool.exec("SET session_replication_role = replica");
    await file(docs.plan, agents.a, "plan.md", 5, [
      [1, "# Plan\n- one\n", "clean", null],
      [2, "# Plan\n- two\n", "clean", null],
      [3, "# Plan\n- three\n", "clean", null],
      [4, "# Plan\n- four\n", "clean", null],
      [5, "# Plan\n- five\n", "clean", null],
    ]);
    // A session's file held apart beside the folder's, with the lines it
    // could not merge: the text to be erased.
    await file(docs.held, agents.a, "deploys.md", 1, [
      [1, "# Deploys\n- Fridays\n", "clean", null],
      [
        2,
        `# Deploys\n- ${ORIGINAL}\n`,
        "quarantined",
        JSON.stringify([UNMERGED]),
      ],
    ]);
    await file(docs.other, agents.b, "other.md", 2, [
      [1, "# Other\n- one\n", "clean", null],
      [2, "# Other\n- two\n", "clean", null],
    ]);
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    await pool.query("UPDATE agent_releases SET agent_id = $2 WHERE id = $1", [
      releaseId,
      agents.a,
    ]);
    await pool.exec("SET session_replication_role = origin");
    await pool.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
      [session, workspaceId, releaseId],
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
  });

  test("a workspace owner and a member of the agent's additional team erase an earlier revision; a member, another agent's additional team and the owner's own key are refused and change nothing", async () => {
    const allowed = [
      [user("admin", "owner"), 1, "admin"],
      [user("teamOfA", "member"), 2, "teamOfA"],
    ] as const;
    for (const [caller, number, who] of allowed) {
      const erased = await erase(caller, docs.plan, number);
      expect(erased).toMatchObject({
        document_id: docs.plan,
        revision: number,
        erased_by: { id: ids[who], name: who },
      });
      expect(await revision(docs.plan, number)).toEqual({
        body: "",
        unmerged: null,
        erased_by: ids[who],
      });
    }
    for (const caller of [
      user("member", "member"),
      user("teamOfB", "member"),
      adminKey(),
    ]) {
      expect(codeOf(await erase(caller, docs.plan, 3))).toBe("FORBIDDEN");
    }
    expect(await revision(docs.plan, 3)).toEqual({
      body: "# Plan\n- three\n",
      unmerged: null,
      erased_by: null,
    });
    expect(await receipts()).toEqual([
      { document_id: docs.plan, revision: 1 },
      { document_id: docs.plan, revision: 2 },
    ]);
  });

  test("an erasure whose record is not known to be stored is refused with its reason and changes nothing; asked again, it is made and recorded without the text or the person", async () => {
    const admin = user("admin", "owner");
    const before = await receipts();
    recorded.length = 0;
    storeDown = true;
    const refused = await erase(admin, docs.plan, 4);
    storeDown = false;
    expect(refused).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      details: { reason_code: "deletion_record_unconfirmed" },
    });
    expect(await revision(docs.plan, 4)).toEqual({
      body: "# Plan\n- four\n",
      unmerged: null,
      erased_by: null,
    });
    expect(await receipts()).toEqual(before);
    expect(recorded).toEqual([]);

    expect(await erase(admin, docs.plan, 4)).toMatchObject({ revision: 4 });
    expect(recorded).toEqual([
      expect.objectContaining({
        kind: "revision_erased",
        items: [{ document_id: docs.plan, up_to_revision: 4 }],
      }),
    ]);
    const stored = JSON.stringify(recorded);
    for (const kept of ["- four", "plan.md", ids.admin]) {
      expect(stored.includes(kept)).toBe(false);
    }
  });

  test("the file's current revision is refused with MEMORY_REVISION_CURRENT and keeps its text", async () => {
    const before = (await receipts()).length;
    expect(codeOf(await erase(user("admin", "owner"), docs.plan, 5))).toBe(
      "MEMORY_REVISION_CURRENT",
    );
    expect(await revision(docs.plan, 5)).toEqual({
      body: "# Plan\n- five\n",
      unmerged: null,
      erased_by: null,
    });
    expect(await receipts()).toHaveLength(before);
  });

  test("a revision the agent's folder does not have, or another agent's, is NOT_FOUND", async () => {
    const admin = user("admin", "owner");
    expect(codeOf(await erase(admin, docs.plan, 9))).toBe("NOT_FOUND");
    expect(codeOf(await erase(admin, docs.other, 1))).toBe("NOT_FOUND");
    expect(codeOf(await erase(admin, randomUUID(), 1))).toBe("NOT_FOUND");
    expect(await revision(docs.other, 1)).toMatchObject({ erased_by: null });
  });

  test("once erased, no read finds the text: the held list and body, the audit log, the receipt, and no row anywhere in the database", async () => {
    const admin = user("admin", "owner");
    // Before: the text is there to be found, in the revision row only.
    expect(await tablesHolding(ORIGINAL)).toEqual(["memory_revisions"]);
    expect(await tablesHolding(UNMERGED)).toEqual(["memory_revisions"]);
    const before = (await receipts()).length;
    const erased = await erase(user("teamOfA", "member"), docs.held, 2);
    expect(erased).toMatchObject({
      document_id: docs.held,
      revision: 2,
      erased_by: { id: ids.teamOfA, name: "teamOfA" },
    });
    const read = await memory.getMemoryHeldRevision(
      admin,
      agents.a,
      docs.held,
      2,
    );
    expect(read).toMatchObject({
      revision: 2,
      body: "",
      erased_by: { id: ids.teamOfA, name: "teamOfA" },
    });
    const listed = await memory.listMemoryHeldRevisions(admin, agents.a, {
      limit: 50,
    });
    expect(listed.items).toEqual([
      expect.objectContaining({
        document_id: docs.held,
        revision: 2,
        cause: "instructions",
        erased_at: (erased as { erased_at: string }).erased_at,
        erased_by: { id: ids.teamOfA, name: "teamOfA" },
      }),
    ]);
    const log = await audit.list(admin, {
      kind: "receipt",
      action: "erase_memory_revision",
      limit: 100,
    });
    const shown = JSON.stringify([read, listed, log]);
    for (const text of [ORIGINAL, UNMERGED]) {
      expect(shown.includes(text)).toBe(false);
      expect(await tablesHolding(text)).toEqual([]);
    }
    const after = await receipts();
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)).toEqual({ document_id: docs.held, revision: 2 });
  });

  test("erasing again answers the first erasure, by whoever asks, and writes no second receipt", async () => {
    const first = await memory.getMemoryHeldRevision(
      user("admin", "owner"),
      agents.a,
      docs.held,
      2,
    );
    const count = (await receipts()).length;
    const again = await erase(user("admin", "owner"), docs.held, 2);
    expect(again).toEqual({
      document_id: docs.held,
      revision: 2,
      erased_at: first.erased_at as string,
      erased_by: { id: ids.teamOfA, name: "teamOfA" },
    });
    expect(await receipts()).toHaveLength(count);
    expect(
      (await receipts()).filter(
        (result) =>
          (result as { document_id: string }).document_id === docs.held,
      ),
    ).toHaveLength(1);
  });
});
