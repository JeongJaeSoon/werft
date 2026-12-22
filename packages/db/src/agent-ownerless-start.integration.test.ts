import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { createPostgresAgentAdminStore } from "./access-control/agent-admins.ts";
import {
  createPostgresMemberStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agentReleases,
  agents,
  agentVersions,
  apiKeys,
  credentialBindings,
  memberships,
  memberTeams,
  sessionShares,
  sessions,
  users,
  workspaces,
} from "./schema.ts";
import { lockedNotRunnable } from "./sessions/runnable-gates.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { allowFor } from "./testing/member-manage-allow.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const MANAGERS: readonly WorkspaceRole[] = ["admin", "admin"];
const LIMITS = { storageLimitBytes: 1e15 };
const ACCEPTED = { outcome: "accepted" } as const;
const INACTIVE = { outcome: "not_runnable", reason: "agent_inactive" } as const;

// An agent no one administers keeps starting new sessions however long ago
// it was marked; only a pause or an archive stops a start.
integration("starting an ownerless agent on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_ownerless_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const uow = () => createPostgresSessionUnitOfWork(db);
  const idOf = (caller: Caller) => caller.actor?.userId ?? "";
  const acting = (caller: Caller) => ({
    principal: caller,
    workspaceId: caller.ownerId,
    userId: idOf(caller),
  });

  async function person(workspaceId: string, role: WorkspaceRole = "member") {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    );
  }

  const admin = (by: Caller, agentId: string, who: Caller) =>
    createPostgresAgentAdminStore(db).add({
      actor: acting(by),
      receiptId: randomUUID(),
      agentId,
      subject: { kind: "user", id: idOf(who) },
      managerRoles: MANAGERS,
    });

  // A workspace owner, one member who administers the agent, and an agent
  // whose managing team has no lead, so that member is its only owner.
  async function world() {
    const ws = randomUUID();
    const slug = `ws-${ws.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: ws, slug, name: slug });
    const owner = await person(ws, "admin");
    const keeper = await person(ws);
    return { ws, owner, keeper, ...(await agentIn(ws, owner, keeper)) };
  }

  async function agentIn(ws: string, owner: Caller, keeper: Caller) {
    const agentId = randomUUID();
    // Holds the agent's admin row once the keeper goes, and administers nothing.
    const adminTeamId = randomUUID();
    await db.insert(memberTeams).values({
      id: adminTeamId,
      workspaceId: ws,
      name: `empty-${adminTeamId.slice(0, 8)}`,
    });
    await fixtureAgent(
      db,
      {
        id: agentId,
        workspaceId: ws,
        managingTeamId: await fixtureTeam(db, ws),
        slug: `a-${agentId.slice(0, 8)}`,
        name: "agent",
      },
      { teamId: adminTeamId },
    );
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {},
      contentSha256: "a".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "a".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
    });
    expect(await admin(owner, agentId, keeper)).toMatchObject({
      outcome: "added",
    });
    return { agentId, releaseId, adminTeamId };
  }

  const create = (by: Caller, releaseId: string, key = randomUUID()) =>
    uow().acceptInputAtomic({
      principal: by,
      idempotencyKey: key,
      payloadHash: "create",
      model: TEST_MODEL,
      repository: "none",
      agentReleaseId: releaseId,
      message: "start",
      limits: LIMITS,
    });

  // What the reconciler would have written that long ago.
  const markedAgo = (agentId: string, age: string) =>
    db
      .update(agents)
      .set({ ownerlessSince: sql`now() - ${age}::interval` })
      .where(eq(agents.id, agentId));

  const removeKeeper = (w: {
    owner: Caller;
    keeper: Caller;
    agentId: string;
  }) =>
    createPostgresAgentAdminStore(db).remove({
      actor: acting(w.owner),
      receiptId: randomUUID(),
      agentId: w.agentId,
      subject: { kind: "user", id: idOf(w.keeper) },
      managerRoles: MANAGERS,
    });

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

  const takeOver = (by: Caller, sessionId: string) =>
    createPostgresMemberStore(db).takeOver({
      principal: by,
      workspaceId: by.ownerId,
      sessionId,
      newRequesterId: idOf(by),
    });

  async function awaitingTakeover(sessionId: string) {
    const [row] = await db
      .select({ at: sessions.takeoverRequiredAt })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return row?.at !== null && row?.at !== undefined;
  }

  // The agent detail's count and list read this filter.
  const listedFor = async (ws: string, agentId: string) =>
    (
      await createPostgresMemberStore(db).listAwaitingTakeover(ws, 200, {
        agentId,
      })
    ).items.map((row) => row.sessionId);

  // Takes every admin row off the agent: the keeper, then the empty admin
  // team, which goes only with the team archived in the same transaction.
  async function noAdminRows(w: {
    owner: Caller;
    keeper: Caller;
    agentId: string;
    adminTeamId: string;
  }) {
    expect(await removeKeeper(w)).toMatchObject({ outcome: "removed" });
    await db.transaction(async (tx) => {
      await tx
        .update(memberTeams)
        .set({ archivedAt: sql`now()` })
        .where(eq(memberTeams.id, w.adminTeamId));
      await tx
        .delete(agentAdminTeams)
        .where(eq(agentAdminTeams.teamId, w.adminTeamId));
    });
    const left = [
      ...(await db
        .select({ id: agentAdmins.agentId })
        .from(agentAdmins)
        .where(eq(agentAdmins.agentId, w.agentId))),
      ...(await db
        .select({ id: agentAdminTeams.agentId })
        .from(agentAdminTeams)
        .where(eq(agentAdminTeams.agentId, w.agentId))),
    ];
    expect(left).toEqual([]);
  }

  async function key(
    w: { ws: string; owner: Caller; agentId: string },
    kind: "personal" | "agent",
  ) {
    const id = randomUUID();
    const creatorId = kind === "personal" ? idOf(w.owner) : null;
    await db.insert(apiKeys).values({
      id,
      keyHash: Buffer.from(randomUUID()),
      ownerId: w.ws,
      workspaceId: w.ws,
      kind,
      scopes: [...scopesForRole("admin")],
      createdByUserId: creatorId,
      agentId: kind === "agent" ? w.agentId : null,
    });
    return callerFor(
      {
        kind: "api_key",
        id,
        owner_id: w.ws,
        workspace_id: w.ws,
        scopes: [...scopesForRole("admin")],
      },
      { kind: "api" },
      randomUUID(),
      {
        creatorId,
        kind,
        agentId: kind === "agent" ? w.agentId : null,
      },
    );
  }

  test("an agent with no admin row, marked 15 days ago, starts from the web, a personal key and its agent key", async () => {
    const w = await world();
    await noAdminRows(w);
    await markedAgo(w.agentId, "15 days");
    expect(await create(w.owner, w.releaseId)).toMatchObject(ACCEPTED);
    expect(await create(await key(w, "personal"), w.releaseId)).toMatchObject(
      ACCEPTED,
    );
    expect(await create(await key(w, "agent"), w.releaseId)).toMatchObject(
      ACCEPTED,
    );
    expect(
      await db.transaction((tx) => lockedNotRunnable(tx, w.releaseId)),
    ).toBeNull();
  });

  test("an agent whose last admin was disabled 15 days ago still starts", async () => {
    // Its admin rows stay; no one live administers it.
    const w = await world();
    expect(await disable(w.owner, w.keeper)).toMatchObject({
      outcome: "changed",
    });
    await markedAgo(w.agentId, "15 days");
    expect(await create(w.owner, w.releaseId)).toMatchObject(ACCEPTED);
  });

  test("a retry of an earlier start and input to an open session still go through", async () => {
    const w = await world();
    const key = randomUUID();
    const first = await create(w.owner, w.releaseId, key);
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    await noAdminRows(w);
    await markedAgo(w.agentId, "30 days");

    expect(await create(w.owner, w.releaseId, key)).toMatchObject({
      outcome: "replayed",
      response: { session_id: first.response.session_id },
    });
    expect(
      await uow().appendInputAtomic({
        principal: w.owner,
        sessionId: first.response.session_id,
        idempotencyKey: randomUUID(),
        payloadHash: "append",
        message: "more",
        limits: LIMITS,
      }),
    ).toMatchObject({ outcome: "accepted" });
  });

  test.each([
    ["paused", "paused", false],
    ["archived", "archived", true],
    // The admin trigger counts this row as alive; the start check must not.
    ["archived with no deleted_at", "archived", false],
  ] as const)(
    "a %s agent with no admin answers agent_inactive",
    async (_, status, deleted) => {
      const w = await world();
      await noAdminRows(w);
      await markedAgo(w.agentId, "30 days");
      const by = deleted
        ? { deletedAt: new Date(), deletedBy: idOf(w.owner) }
        : {};
      await db
        .update(agents)
        .set({ status, ...by })
        .where(eq(agents.id, w.agentId));
      expect(await create(w.owner, w.releaseId)).toEqual(INACTIVE);
    },
  );

  test("the state is read after a pause that committed while the lock waited", async () => {
    // A start takes the agent row first in its usage check, so the judgement
    // is called alone here to make its own lock the one that waits.
    const w = await world();
    await noAdminRows(w);
    await markedAgo(w.agentId, "30 days");
    await holding(async (client, started) => {
      const holder = await backendPid(client);
      await client.query("UPDATE agents SET status = 'paused' WHERE id = $1", [
        w.agentId,
      ]);
      const judged = db.transaction((tx) => lockedNotRunnable(tx, w.releaseId));
      started.push(judged);
      await waiting(holder, { onHolder: 1, onOthers: 0 });
      await client.query("COMMIT");
      expect(await judged).toBe("agent_inactive");
    });
    expect(await create(w.owner, w.releaseId)).toEqual(INACTIVE);
  });

  test("a pause waits for a start that holds the agent row", async () => {
    // Holding the agent's credential binding parks the start right after its
    // agent lock, before it commits: the start share-locks the bindings.
    const w = await world();
    await noAdminRows(w);
    await markedAgo(w.agentId, "30 days");
    const bindingId = randomUUID();
    await db.insert(credentialBindings).values({
      id: bindingId,
      workspaceId: w.ws,
      credentialRef: "unused-ref",
      target: "agent",
      targetId: w.agentId,
      boundBy: idOf(w.owner),
    });
    await holding(async (client, started) => {
      const holder = await backendPid(client);
      await client.query(
        "SELECT 1 FROM credential_bindings WHERE id = $1 FOR UPDATE",
        [bindingId],
      );
      const start = create(w.owner, w.releaseId);
      started.push(start);
      await waiting(holder, { onHolder: 1, onOthers: 0 });
      // The pause waits on the start, not on the held binding row.
      const pause = db
        .update(agents)
        .set({ status: "paused" })
        .where(eq(agents.id, w.agentId));
      const paused = pause.then(() => "paused");
      started.push(paused);
      await waiting(holder, { onHolder: 1, onOthers: 1 });
      await client.query("COMMIT");
      expect(await start).toMatchObject(ACCEPTED);
      expect(await paused).toBe("paused");
    });
    expect(await create(w.owner, w.releaseId)).toEqual(INACTIVE);
  });

  test("succession first, then takeover: each recovers its own part", async () => {
    const w = await world();
    const sessionId = await started(w.keeper, w.releaseId);
    expect(await disable(w.owner, w.keeper)).toMatchObject({
      outcome: "changed",
    });
    await markedAgo(w.agentId, "30 days");
    expect(await create(w.owner, w.releaseId)).toMatchObject(ACCEPTED);
    expect(await awaitingTakeover(sessionId)).toBe(true);

    const heir = await person(w.ws);
    expect(await admin(w.owner, w.agentId, heir)).toMatchObject({
      outcome: "added",
    });
    expect(await create(w.owner, w.releaseId)).toMatchObject({
      outcome: "accepted",
    });
    // Succession names an admin; the session still waits for a requester.
    expect(await awaitingTakeover(sessionId)).toBe(true);
    expect(await listedFor(w.ws, w.agentId)).toEqual([sessionId]);
    expect(await takeOver(w.owner, sessionId)).toMatchObject({
      outcome: "taken_over",
    });
    expect(await awaitingTakeover(sessionId)).toBe(false);
    expect(await listedFor(w.ws, w.agentId)).toEqual([]);
  });

  test("the takeover list names each session's agent and keeps one agent's", async () => {
    const w = await world();
    const other = await agentIn(w.ws, w.owner, w.keeper);
    const mine = await started(w.keeper, w.releaseId);
    const theirs = await started(w.keeper, other.releaseId);
    expect(await disable(w.owner, w.keeper)).toMatchObject({
      outcome: "changed",
    });

    const store = createPostgresMemberStore(db);
    const listed = await store.listAwaitingTakeover(w.ws, 200);
    expect(listed.total).toBe(2);
    const all = listed.items;
    expect(all.map((row) => [row.sessionId, row.agentId]).sort()).toEqual(
      [
        [mine, w.agentId],
        [theirs, other.agentId],
      ].sort(),
    );
    for (const agentId of [w.agentId, other.agentId]) {
      expect(await listedFor(w.ws, agentId)).toEqual(
        all
          .filter((row) => row.agentId === agentId)
          .map((row) => row.sessionId),
      );
    }
    expect(await listedFor(w.ws, w.agentId)).toEqual([mine]);
    expect(await listedFor(w.ws, w.agentId.toUpperCase())).toEqual([mine]);
    expect(await listedFor(w.ws, randomUUID())).toEqual([]);
    // Another workspace's agent id finds nothing here.
    expect(await listedFor((await world()).ws, w.agentId)).toEqual([]);

    // The total counts past the limit; the session filter finds one.
    const cut = await store.listAwaitingTakeover(w.ws, 1);
    expect([cut.items.length, cut.total]).toEqual([1, 2]);
    expect(
      await store.listAwaitingTakeover(w.ws, 200, {
        sessionId: theirs.toUpperCase(),
      }),
    ).toMatchObject({ items: [{ sessionId: theirs }], total: 1 });
    expect(
      await store.listAwaitingTakeover(w.ws, 200, { sessionId: randomUUID() }),
    ).toEqual({ items: [], total: 0 });
  });

  test("takeover first, then succession: each recovers its own part", async () => {
    const w = await world();
    const sessionId = await started(w.keeper, w.releaseId);
    expect(await disable(w.owner, w.keeper)).toMatchObject({
      outcome: "changed",
    });
    await markedAgo(w.agentId, "30 days");
    expect(await listedFor(w.ws, w.agentId)).toEqual([sessionId]);

    expect(await takeOver(w.owner, sessionId)).toMatchObject({
      outcome: "taken_over",
    });
    expect(await listedFor(w.ws, w.agentId)).toEqual([]);
    // Taking over a session names its requester, not an admin of the agent;
    // the agent starts either way.
    expect(await create(w.owner, w.releaseId)).toMatchObject(ACCEPTED);

    const heir = await person(w.ws);
    expect(await admin(w.owner, w.agentId, heir)).toMatchObject({
      outcome: "added",
    });
    expect(await create(w.owner, w.releaseId)).toMatchObject({
      outcome: "accepted",
    });
  });

  // Runs `body` in a transaction on a client of its own. Whatever `body` did
  // not commit is rolled back before the client goes back to the pool (after
  // a COMMIT the ROLLBACK only warns), and the calls it started are settled,
  // so a failed wait leaves no lock behind for the next test.
  async function holding(
    body: (client: PoolClient, started: Promise<unknown>[]) => Promise<void>,
  ) {
    const client = await pool.connect();
    const started: Promise<unknown>[] = [];
    try {
      await client.query("BEGIN");
      await body(client, started);
    } finally {
      // A client whose ROLLBACK failed is destroyed, which ends its
      // transaction on the server too.
      let broken: Error | undefined;
      try {
        await client.query("ROLLBACK");
      } catch (error) {
        broken = error instanceof Error ? error : new Error(String(error));
      }
      client.release(broken);
      await Promise.allSettled(started);
    }
  }

  async function backendPid(client: PoolClient) {
    const { rows } = await client.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid",
    );
    const pid = rows[0]?.pid;
    if (pid === undefined) throw new Error("no backend pid");
    return pid;
  }

  // Until as many backends wait on `holder`, and on anyone else, as given.
  async function waiting(
    holder: number,
    want: { onHolder: number; onOthers: number },
  ) {
    let seen: unknown;
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await pool.query<{ onHolder: number; onOthers: number }>(
        `SELECT
           count(*) FILTER (WHERE $1 = ANY(pg_blocking_pids(pid)))::int AS "onHolder",
           count(*) FILTER (WHERE cardinality(pg_blocking_pids(pid)) > 0
             AND NOT $1 = ANY(pg_blocking_pids(pid)))::int AS "onOthers"
         FROM pg_stat_activity WHERE datname = current_database()`,
        [holder],
      );
      seen = rows[0];
      if (
        rows[0]?.onHolder === want.onHolder &&
        rows[0]?.onOthers === want.onOthers
      ) {
        return;
      }
      await Bun.sleep(50);
    }
    throw new Error(
      `lock waits never became ${JSON.stringify(want)}: ${JSON.stringify(seen)}`,
    );
  }

  async function started(by: Caller, releaseId: string) {
    const created = await create(by, releaseId);
    if (created.outcome !== "accepted") throw new Error(created.outcome);
    // Only a private session waits for takeover when its requester is cut off.
    const sessionId: string = created.response.session_id;
    const [row] = await db
      .select({ workspaceId: sessions.workspaceId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    await db.insert(sessionShares).values({
      sessionId,
      ownerId: row!.workspaceId as string,
      workspaceId: row!.workspaceId as string,
      scope: "private",
    });
    return sessionId;
  }
});
