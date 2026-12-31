import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AgentOwnConnections,
  type ManagingTeamKeep,
  type ManagingTeamReview,
  parseAgentId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import {
  type Caller,
  SecretKey,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createApiConnection,
  putApiConnectionKey,
} from "../extensions/api-connections/api-connections.ts";
import { createPostgresManagingTeamStore } from "../index.ts";
import {
  agentBudgetSpent,
  budgetLimitOf,
  budgetUsageOf,
  saveBudgetLimit,
} from "../limits/budget-accounts.ts";
import { memoryFoldersOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agentGitHubSettings,
  agents,
  agentTeamChanges,
  agentTeamPeriods,
  agentUsage,
  agentUsageTargets,
  apiConnectionHosts,
  apiConnections,
  apiKeys,
  budgetAccounts,
  catalogRepositories,
  egressBundleEntries,
  memoryDocuments,
  memoryRevisions,
  pendingRequests,
  receipts,
  routines,
  turns,
  workerCredentials,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { createPostgresEgressForwardRead } from "../sessions/egress-forward.ts";
import {
  type AskingWorld,
  askingSession,
  askingWorld,
  PERMISSION,
  toldPerson,
} from "../testing/asking-session.ts";
import { fixtureEgressEntry } from "../testing/egress-entry.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { makeFixtureRelease, releaseAgent } from "../testing/spec-pins.ts";

const NOTHING: AgentOwnConnections = {
  secrets: [],
  addresses: [],
  mcp_servers: [],
  repositories: [],
};
const FEATURES = {
  workflows: false,
  actions: false,
  checks: false,
  issues: false,
  review: false,
};

let client: PGlite;
let db: Database;
let repositories: [string, string];

async function repository(name: string) {
  const id = `repo-${randomUUID()}`;
  await db.insert(catalogRepositories).values({
    id,
    owner: "acme",
    name,
    url: `https://github.com/acme/${name}.git`,
    branch: "main",
    source: "seed",
  });
  return id;
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  repositories = [await repository("app-0"), await repository("app-1")];
}, 60_000);
afterEach(() => client.close());

const store = () => createPostgresManagingTeamStore(db);

type World = AskingWorld & {
  agentId: string;
  admin: Caller;
  from: string;
  to: string;
  /** In the new team. */
  newcomer: Caller;
};

/** An agent of the fixture team, and a team of one to hand it to. */
async function world(): Promise<World> {
  const asking = await askingWorld(db);
  const { agentId } = await releaseAgent(db, asking.releaseId);
  const admin = await toldPerson(db, asking, "member");
  const newcomer = await person(db, asking.workspaceId, "member");
  const to = await newTeam(db, admin);
  await joinTeam(db, admin, to, newcomer);
  // The fixture's own additional team, in no test's way.
  await db.delete(agentAdminTeams).where(eq(agentAdminTeams.agentId, agentId));
  return {
    ...asking,
    agentId,
    admin,
    newcomer,
    from: await fixtureTeam(db, asking.workspaceId),
    to,
  };
}

/** The change as it is previewed to the agent's admin. */
async function seen(w: World) {
  const result = await store().preview({
    actor: acting(w.admin),
    agentId: w.agentId,
    teamId: w.to,
  });
  if (result.outcome !== "preview") throw new Error(result.outcome);
  return result.preview;
}

type MoveOptions = {
  by?: Caller;
  teamId?: string;
  /** What was previewed; null for a request that does not say. */
  expectedRevision?: string | null | undefined;
};

/** The change, decided on what it cuts now unless told otherwise. */
async function move(
  w: World,
  keep: ManagingTeamKeep = {},
  { by = w.admin, teamId = w.to, expectedRevision }: MoveOptions = {},
) {
  const change = { actor: acting(by), agentId: w.agentId, teamId };
  if (expectedRevision === undefined && Object.keys(keep).length > 0) {
    const now = await store().preview(change);
    if (now.outcome === "preview") expectedRevision = now.preview.revision;
  }
  return store().set({
    ...change,
    receiptId: randomUUID(),
    keep,
    expectedRevision: expectedRevision ?? undefined,
  });
}

async function moved(...args: Parameters<typeof move>) {
  const result = await move(...args);
  if (result.outcome !== "set") throw new Error(result.outcome);
  return result.agent;
}

async function reviewed(w: World): Promise<ManagingTeamReview> {
  const review = await store().review(w.workspaceId, w.agentId);
  if (review === null) throw new Error("no change to review");
  return review;
}

const sorted = (ids: readonly string[]) => [...ids].sort();

async function secret(w: World, agentId: string | null, name: string) {
  const id = randomUUID();
  const made = await db.transaction((tx) =>
    createApiConnection(tx, {
      id,
      workspaceId: parseWorkspaceId(w.workspaceId),
      name,
      agentId: agentId === null ? null : parseAgentId(agentId),
      opensHosts: true,
      methods: null,
      pathPatterns: [],
      followsAllowed: false,
      createdByUserId: null,
      hosts: [{ host: `${name}.example.com`, port: 443 }],
      fields: [
        {
          fieldNo: 1,
          envName: `K_${randomBytes(6).toString("hex").toUpperCase()}`,
          placement: "bearer",
          paramName: null,
          fakePrefix: "",
          fakeLength: null,
        },
      ],
    }),
  );
  if (made.outcome !== "created") throw new Error(made.outcome);
  return id;
}

const address = (w: World, agentId: string | null, host: string) =>
  fixtureEgressEntry(db, { workspaceId: w.workspaceId, agentId, host });

/** An MCP server, signed in to as the workspace and as `agentId`. */
async function mcpServer(w: World, agentId: string | null, name: string) {
  const serverId = randomUUID();
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: w.workspaceId,
    name,
    url: `https://${name}.example.com/mcp`,
    authKind: "bearer",
  });
  if (agentId !== null) {
    await db.insert(workspaceMcpConnections).values({
      serverId,
      subject: workspaceMcpSubjectRef({
        kind: "agent",
        agentId: parseAgentId(agentId),
      }),
      authKind: "bearer",
      state: "active",
      generation: 1,
      connectedAt: new Date(),
    });
  }
  return serverId;
}

async function key(
  w: World,
  agentId: string | null,
  values: Partial<typeof apiKeys.$inferInsert> = {},
) {
  const id = randomUUID();
  await db.insert(apiKeys).values({
    id,
    keyHash: Buffer.from(randomUUID()),
    ownerId: w.workspaceId,
    workspaceId: w.workspaceId,
    kind: agentId === null ? "personal" : "agent",
    agentId,
    createdByUserId: idOf(w.admin),
    scopes: ["sessions:read"],
    ...values,
  });
  return id;
}

const routine = (w: World, agentId = w.agentId) =>
  createPostgresRoutineStore(db).create(
    routineInput({ ...w, agentId, sessionId: "" }),
  );

/** Two of everything that is the agent's alone, the first of each to keep. */
async function connected(w: World) {
  const { agentId } = w;
  const named = [
    await person(db, w.workspaceId, "member"),
    await person(db, w.workspaceId, "member"),
  ].map(idOf);
  const teams = [await newTeam(db, w.admin), await newTeam(db, w.admin)];
  await db
    .insert(agentAdmins)
    .values(
      named.map((userId) => ({ workspaceId: w.workspaceId, agentId, userId })),
    );
  await db
    .insert(agentAdminTeams)
    .values(
      teams.map((teamId) => ({ workspaceId: w.workspaceId, agentId, teamId })),
    );
  await db.insert(agentGitHubSettings).values({
    agentId,
    workspaceId: w.workspaceId,
    repositories: [...repositories],
    features: { ...FEATURES, issues: true },
    actionsAllow: [
      { repository_id: repositories[0], workflow: "ci.yml" },
      { repository_id: repositories[1], workflow: "ci.yml" },
    ],
    pushAttached: "deny",
  });
  // Left by a version that still kept a start repository.
  await db
    .update(agentGitHubSettings)
    .set({ startRepositoryId: repositories[1] })
    .where(eq(agentGitHubSettings.agentId, agentId));
  return {
    secrets: [await secret(w, agentId, "one"), await secret(w, agentId, "two")],
    addresses: [
      await address(w, agentId, "a.internal.example"),
      await address(w, agentId, "b.internal.example"),
    ],
    servers: [
      await mcpServer(w, agentId, "tracker"),
      await mcpServer(w, agentId, "wiki"),
    ],
    repositories,
    named,
    teams,
    // A second apart: they are listed oldest first.
    keys: [
      await key(w, agentId, { createdAt: new Date(Date.now() - 1_000) }),
      await key(w, agentId),
    ],
    routines: [(await routine(w)).id, (await routine(w)).id],
  } as const;
}
type Connected = Awaited<ReturnType<typeof connected>>;

const firstOfEach = (c: Connected): Required<ManagingTeamKeep> => ({
  secret_ids: [c.secrets[0] as string],
  address_ids: [c.addresses[0] as string],
  mcp_server_ids: [c.servers[0] as string],
  repository_ids: [c.repositories[0]],
  manager_user_ids: [c.named[0] as string],
  additional_team_ids: [c.teams[0] as string],
  api_key_ids: [c.keys[0] as string],
});

/** What is the agent's alone, as the tables hold it. */
async function held(w: World, agentId = w.agentId) {
  const ids = <T extends { id: string }>(rows: T[]) => rows.map((r) => r.id);
  const [github] = await db
    .select()
    .from(agentGitHubSettings)
    .where(eq(agentGitHubSettings.agentId, agentId));
  return {
    secrets: ids(
      await db
        .select({ id: apiConnections.id })
        .from(apiConnections)
        .where(eq(apiConnections.agentId, agentId))
        .orderBy(asc(apiConnections.name)),
    ),
    addresses: (
      await client.query<{ id: string }>(
        `SELECT e.id FROM egress_bundle_entries e
           JOIN egress_bundle_places p ON p.bundle_id = e.bundle_id
         WHERE p.agent_id = $1 AND e.kind = 'allow' ORDER BY e.host`,
        [agentId],
      )
    ).rows.map((row) => row.id),
    servers: (
      await db
        .select({ id: workspaceMcpConnections.serverId })
        .from(workspaceMcpConnections)
        .innerJoin(
          workspaceMcpServers,
          eq(workspaceMcpServers.id, workspaceMcpConnections.serverId),
        )
        .where(
          and(
            eq(workspaceMcpConnections.subject, `agent:${agentId}`),
            // One that was cut stays as a row: `signedOut` reads those.
            ne(workspaceMcpConnections.state, "none"),
          ),
        )
        .orderBy(asc(workspaceMcpServers.name))
    ).map((row) => row.id),
    repositories: github?.repositories ?? [],
    named: (
      await db
        .select({ id: agentAdmins.userId })
        .from(agentAdmins)
        .where(eq(agentAdmins.agentId, agentId))
    ).map((row) => row.id),
    teams: (
      await db
        .select({ id: agentAdminTeams.teamId })
        .from(agentAdminTeams)
        .where(eq(agentAdminTeams.agentId, agentId))
    ).map((row) => row.id),
    keys: ids(
      await db
        .select({ id: apiKeys.id })
        .from(apiKeys)
        .where(and(eq(apiKeys.agentId, agentId), isNull(apiKeys.revokedAt)))
        .orderBy(asc(apiKeys.createdAt)),
    ),
  };
}

/** The agent's rows with no account, by server, with all they say of one. */
const signedOut = async (w: World) =>
  Object.fromEntries(
    (
      await db
        .select()
        .from(workspaceMcpConnections)
        .where(
          and(
            eq(workspaceMcpConnections.subject, `agent:${w.agentId}`),
            eq(workspaceMcpConnections.state, "none"),
          ),
        )
    ).map((row) => [
      row.serverId,
      {
        generation: row.generation,
        connectedAt: row.connectedAt,
        connectedByUserId: row.connectedByUserId,
        accessExpiresAt: row.accessExpiresAt,
        grantedScope: row.grantedScope,
        account: row.account,
        pendingFlowId: row.pendingFlowId,
      },
    ]),
  );
/** Past the generation it was signed in with, so nothing held for that fits. */
const NO_ACCOUNT = {
  generation: 2,
  connectedAt: null,
  connectedByUserId: null,
  accessExpiresAt: null,
  grantedScope: null,
  account: null,
  pendingFlowId: null,
};

const routinesOf = async (agentId: string) =>
  (
    await db
      .select({ state: routines.state, reason: routines.pausedReason })
      .from(routines)
      .where(eq(routines.agentId, agentId))
  ).map((row) => `${row.state} ${row.reason}`);

const teamOf = async (agentId: string) =>
  (
    await db
      .select({ teamId: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, agentId))
  )[0]?.teamId;

describe("what a change of managing team takes along", () => {
  test("[보안] of each kind what the change names goes over, and the rest is cut", async () => {
    const w = await world();
    const c = await connected(w);
    await moved(w, firstOfEach(c));
    expect(await teamOf(w.agentId)).toBe(w.to);
    expect(await held(w)).toEqual({
      secrets: [c.secrets[0]],
      addresses: [c.addresses[0]],
      servers: [c.servers[0]],
      repositories: [c.repositories[0]],
      named: [c.named[0]],
      teams: [c.teams[0]],
      keys: [c.keys[0]],
    } as never);
    expect(await signedOut(w)).toEqual({ [c.servers[1]]: NO_ACCOUNT });
    // A secret goes with the addresses it was sent to.
    expect(
      await db.$count(
        apiConnectionHosts,
        eq(apiConnectionHosts.connectionId, c.secrets[1] as string),
      ),
    ).toBe(0);
    // The kept repository keeps its settings; the cut one is in none of them.
    const [github] = await db
      .select()
      .from(agentGitHubSettings)
      .where(eq(agentGitHubSettings.agentId, w.agentId));
    expect(github).toMatchObject({
      features: { ...FEATURES, issues: true },
      actionsAllow: [{ repository_id: c.repositories[0], workflow: "ci.yml" }],
      startRepositoryId: null,
      pushAttached: "deny",
      updatedBy: idOf(w.admin),
    });
    expect(await routinesOf(w.agentId)).toEqual([
      "paused managing_team_changed",
      "paused managing_team_changed",
    ]);
  });

  test("[보안] a change that names nothing cuts all of it", async () => {
    const w = await world();
    const c = await connected(w);
    await moved(w);
    expect(await held(w)).toEqual({
      secrets: [],
      addresses: [],
      servers: [],
      repositories: [],
      named: [],
      teams: [],
      keys: [],
    });
    expect(await signedOut(w)).toEqual({
      [c.servers[0]]: NO_ACCOUNT,
      [c.servers[1]]: NO_ACCOUNT,
    });
  });

  // What another person does between the preview and the change.
  const MEANWHILE: Record<
    string,
    (w: World, c: Connected) => Promise<unknown>
  > = {
    "adds a secret": (w) => secret(w, w.agentId, "late"),
    "deletes a secret": (_, c) =>
      db
        .delete(apiConnections)
        .where(eq(apiConnections.id, c.secrets[1] as string)),
    "sends a secret to another address": (_, c) =>
      db
        .update(apiConnectionHosts)
        .set({ host: "other.example.com" })
        .where(eq(apiConnectionHosts.connectionId, c.secrets[1] as string)),
    "allows an address": (w) => address(w, w.agentId, "late.internal.example"),
    "connects an MCP server": (w) => mcpServer(w, w.agentId, "late"),
    "adds a repository": async (w) =>
      db
        .update(agentGitHubSettings)
        .set({ repositories: [...repositories, await repository("late")] })
        .where(eq(agentGitHubSettings.agentId, w.agentId)),
    "names a manager": async (w) =>
      db.insert(agentAdmins).values({
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        userId: idOf(await person(db, w.workspaceId, "member")),
      }),
    "names a team": async (w) =>
      db.insert(agentAdminTeams).values({
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        teamId: await newTeam(db, w.admin),
      }),
    "makes an API key": (w) => key(w, w.agentId),
  };
  for (const [what, meanwhile] of Object.entries(MEANWHILE)) {
    test(`[보안] nothing changes when someone ${what} after the preview, until it is previewed again`, async () => {
      const w = await world();
      const c = await connected(w);
      const keep = firstOfEach(c);
      const { revision } = await seen(w);
      expect((await seen(w)).revision).toBe(revision as string);
      await meanwhile(w, c);
      const before = await held(w);
      for (const expectedRevision of [revision, null]) {
        expect(await move(w, keep, { expectedRevision })).toEqual({
          outcome: "preview_changed",
        });
      }
      expect(await held(w)).toEqual(before);
      expect(await teamOf(w.agentId)).toBe(w.from);
      expect(await routinesOf(w.agentId)).toEqual(["on null", "on null"]);
      await moved(w, keep, { expectedRevision: (await seen(w)).revision });
      expect(await teamOf(w.agentId)).toBe(w.to);
    });
  }

  test("[보안] a change previewed from another managing team than the agent has now changes nothing", async () => {
    const w = await world();
    // With nothing its own, only the team it goes from is left to differ.
    await moved(w);
    const [one, two] = [await newTeam(db, w.admin), await newTeam(db, w.admin)];
    for (const teamId of [one, two])
      await joinTeam(db, w.admin, teamId, w.newcomer);
    const revisionTo = async (teamId: string) => {
      const read = await store().preview({
        actor: acting(w.admin),
        agentId: w.agentId,
        teamId,
      });
      if (read.outcome !== "preview") throw new Error(read.outcome);
      return read.preview.revision;
    };
    const [first, second] = [await revisionTo(one), await revisionTo(two)];
    await moved(w, {}, { teamId: one, expectedRevision: first });
    expect(
      await move(w, {}, { teamId: two, expectedRevision: second }),
    ).toEqual({ outcome: "preview_changed" });
    expect(await teamOf(w.agentId)).toBe(one);
    await moved(
      w,
      {},
      { teamId: two, expectedRevision: await revisionTo(two) },
    );
    expect(await teamOf(w.agentId)).toBe(two);
  });

  test("[보안] an address allowed once the lists were compared is not among those cut, and stands", async () => {
    const w = await world();
    const c = await connected(w);
    await client.exec(`
      CREATE FUNCTION allow_late() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO egress_bundle_entries
        SELECT (jsonb_populate_record(e, jsonb_build_object(
          'id', gen_random_uuid(), 'host', 'late.internal.example'))).*
        FROM egress_bundle_entries e WHERE e.host = 'a.internal.example';
        RETURN NEW;
      END $$;
      CREATE TRIGGER allow_late AFTER UPDATE OF managing_team_id ON agents
        FOR EACH ROW EXECUTE FUNCTION allow_late();`);
    await moved(w, firstOfEach(c));
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM egress_bundle_entries WHERE host = 'late.internal.example'",
    );
    expect(rows).toHaveLength(1);
    expect((await held(w)).addresses).toEqual([
      c.addresses[0] as string,
      rows[0]?.id as string,
    ]);
    expect((await reviewed(w)).cut.addresses.map(({ host }) => host)).toEqual([
      "b.internal.example",
    ]);
  });

  test("a change that says no revision goes through when it keeps all there is", async () => {
    const w = await world();
    const c = await connected(w);
    const all: ManagingTeamKeep = {
      // One that is no longer there is passed over.
      secret_ids: [...c.secrets, randomUUID()],
      address_ids: [...c.addresses],
      mcp_server_ids: [...c.servers],
      repository_ids: [...c.repositories],
      manager_user_ids: [...c.named],
      additional_team_ids: [...c.teams],
      api_key_ids: [...c.keys],
    };
    const before = await held(w);
    for (const kind of Object.keys(all) as (keyof ManagingTeamKeep)[]) {
      const { [kind]: _, ...rest } = all;
      expect(await move(w, rest, { expectedRevision: null })).toEqual({
        outcome: "preview_changed",
      });
    }
    await moved(w, all, { expectedRevision: null });
    expect(await held(w)).toEqual(before);
  });

  test("[보안] a session that runs goes on, its next call to a cut address refused and to a kept one let out", async () => {
    const w = await world();
    const c = await connected(w);
    // One without a value opens nothing.
    for (const connectionId of c.secrets) {
      const put = await db.transaction((tx) =>
        putApiConnectionKey(
          tx,
          SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
          {
            workspaceId: parseWorkspaceId(w.workspaceId),
            connectionId,
            subject: { kind: "agent", agentId: parseAgentId(w.agentId) },
            values: new Map([[1, `not-a-real-key-${connectionId}`]]),
            setByUserId: null,
          },
        ),
      );
      expect(put.outcome).toBe("stored");
    }
    const { sessionId, attemptId } = await askingSession(
      db,
      w,
      w.admin,
      PERMISSION,
    );
    const [credential] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, attemptId),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    if (!credential) throw new Error("the attempt has no report credential");
    const read = createPostgresEgressForwardRead(db);
    const calls = async () =>
      Object.fromEntries(
        await Promise.all(
          [
            "a.internal.example",
            "b.internal.example",
            "one.example.com",
            "two.example.com",
          ].map(async (host) => {
            const { outcome } = await read.find({
              ...credential,
              host,
              port: 443,
              entryRules: true,
              apiConnections: true,
            });
            return [host, outcome] as const;
          }),
        ),
      );
    expect(await calls()).toEqual({
      "a.internal.example": "listed",
      "b.internal.example": "listed",
      "one.example.com": "listed",
      "two.example.com": "listed",
    });
    await moved(w, firstOfEach(c));
    expect(await calls()).toEqual({
      "a.internal.example": "listed",
      "b.internal.example": "unlisted",
      "one.example.com": "listed",
      "two.example.com": "unlisted",
    });
    expect(
      await db
        .select({ status: turns.status, attemptId: turns.attemptId })
        .from(turns)
        .where(eq(turns.sessionId, sessionId)),
    ).toEqual([{ status: "running", attemptId }]);
  });

  test("the agent's monthly budget and what it spent this month go on, counted from no new start", async () => {
    const w = await world();
    const owner = { kind: "agent" as const, agentId: w.agentId };
    await saveBudgetLimit(db, w.workspaceId, owner, { costUsd: 10 });
    await db.insert(budgetAccounts).values({
      id: randomUUID() as never,
      workspaceId: w.workspaceId,
      ownerKind: "agent",
      ownerId: w.agentId,
      periodStart: sql<string>`date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date`,
      spentCostUsd: 7,
    });
    const spend = (costUsd: number) =>
      db
        .update(budgetAccounts)
        .set({ spentCostUsd: sql`${budgetAccounts.spentCostUsd} + ${costUsd}` })
        .where(eq(budgetAccounts.ownerId, w.agentId));
    const month = async () => {
      const limit = await budgetLimitOf(db, w.workspaceId, owner);
      const { costUsd } = await budgetUsageOf(
        db,
        w.workspaceId,
        owner,
        limit ?? { costUsd: 0 },
        () => sql`false`,
      );
      return {
        limit: limit?.costUsd,
        spent: costUsd.spent,
        over: await agentBudgetSpent(db, w.workspaceId, w.agentId),
      };
    };
    await moved(w);
    expect(await month()).toEqual({ limit: 10, spent: 7, over: false });
    // The new team's three are added to the former team's seven.
    await spend(3);
    expect(await month()).toEqual({ limit: 10, spent: 10, over: true });
  });

  test("what the workspace opened to every agent, and another agent's own, stay", async () => {
    const w = await world();
    const { agentId: other } = await releaseAgent(
      db,
      await makeFixtureRelease(db, { workspaceId: w.workspaceId }),
    );
    const shared = {
      secret: await secret(w, null, "shared"),
      address: await address(w, null, "shared.example.com"),
      server: await mcpServer(w, null, "shared"),
      personal: await key(w, null),
    };
    await db.insert(workspaceMcpConnections).values({
      serverId: shared.server,
      subject: "workspace",
      state: "active",
      generation: 1,
      connectedAt: new Date(),
    });
    const others = {
      secret: await secret(w, other, "others"),
      address: await address(w, other, "others.example.com"),
      server: await mcpServer(w, other, "others"),
      key: await key(w, other),
    };
    await routine(w, other);
    const blocked = await fixtureEgressEntry(db, {
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      host: "blocked.example.com",
      kind: "block",
    });
    await connected(w);
    await moved(w);
    expect(await held(w, other)).toMatchObject({
      secrets: [others.secret],
      addresses: [others.address],
      servers: [others.server],
      keys: [others.key],
    });
    expect(await routinesOf(other)).toEqual(["on null"]);
    expect([
      await db.$count(apiConnections, eq(apiConnections.id, shared.secret)),
      await db.$count(
        egressBundleEntries,
        eq(egressBundleEntries.id, shared.address),
      ),
      await db.$count(
        workspaceMcpConnections,
        eq(workspaceMcpConnections.serverId, shared.server),
      ),
      await db.$count(
        apiKeys,
        and(eq(apiKeys.id, shared.personal), isNull(apiKeys.revokedAt)),
      ),
      // An address blocked for the agent stays blocked.
      await db.$count(egressBundleEntries, eq(egressBundleEntries.id, blocked)),
    ]).toEqual([1, 1, 1, 1, 1]);
  });

  test("one named who is in the new team without managing it stays named", async () => {
    const w = await world();
    const mate = await person(db, w.workspaceId, "member");
    await joinTeam(db, w.admin, w.to, mate);
    await db.insert(agentAdmins).values({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      userId: idOf(mate),
    });
    await moved(w, { manager_user_ids: [idOf(mate)] });
    expect(await held(w)).toMatchObject({ named: [idOf(mate)] });
  });

  test("someone of the new team, and that team, stop being named and are not among those removed", async () => {
    const w = await world();
    await db.insert(agentAdmins).values({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      userId: idOf(w.newcomer),
    });
    await db.insert(agentAdminTeams).values({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      teamId: w.to,
    });
    const seen = await store().preview({
      actor: acting(w.admin),
      agentId: w.agentId,
      teamId: w.to,
    });
    if (seen.outcome !== "preview") throw new Error(seen.outcome);
    expect(seen.preview).toMatchObject({
      managers: [],
      additional_teams: [],
    });
    await moved(w, {
      manager_user_ids: [idOf(w.newcomer)],
      additional_team_ids: [w.to],
    });
    expect(await held(w)).toMatchObject({ named: [], teams: [] });
    expect((await reviewed(w)).removed_managers).toEqual([]);
  });

  test("[보안] a routine judged before the change is not made, turned on, edited or run after it; one judged after is", async () => {
    const w = await world();
    const routineStore = createPostgresRoutineStore(db);
    const old = await routine(w);
    const audit = () => ({
      principal: { ownerId: w.workspaceId },
      receiptId: randomUUID(),
    });
    const make = (teamChangedAt: string | null) =>
      routineStore.createAudited(
        routineInput({ ...w, sessionId: "" }),
        teamChangedAt,
        { ...audit(), idempotencyKey: randomUUID(), payloadHash: "hash" },
      );
    const turnOn = async (teamChangedAt: string | null) => {
      const result = await routineStore.moveAudited(
        w.workspaceId,
        old.id,
        {
          to: "on",
          nextRunAt: old.nextRunAt,
          makerChecked: true,
          teamChangedAt,
        },
        audit(),
      );
      return typeof result === "string" ? result : result?.routine.state;
    };
    const before = await routineStore.teamChangedAt(w.agentId);
    expect(before).toBeNull();
    await moved(w);
    expect((await make(before)).outcome).toBe("team_changed");
    expect(await turnOn(before)).toBe("team_changed");
    expect(await routinesOf(w.agentId)).toEqual([
      "paused managing_team_changed",
    ]);
    const edit = (teamChangedAt: string | null) =>
      routineStore.saveAudited(
        w.workspaceId,
        old.id,
        { instructions: "edited", hiddenFromWriter: false },
        { ...audit(), operation: "edit_routine", teamChangedAt },
      );
    const runNow = (teamChangedAt: string | null) =>
      routineStore.runNowAudited(
        w.workspaceId,
        old.id,
        { block: null },
        { ...audit(), teamChangedAt },
      );
    expect(await edit(before)).toBe("team_changed");
    expect(await runNow(before)).toBe("team_changed");
    const since = await routineStore.teamChangedAt(w.agentId);
    expect(await edit(since)).toMatchObject({ receiptId: expect.any(String) });
    expect(await runNow(since)).toMatchObject({ runId: expect.any(String) });
    const after = await routineStore.teamChangedAt(w.agentId);
    expect((await make(after)).outcome).toBe("created");
    expect(await turnOn(after)).toBe("on");
    // Back with the first team, it is still another change.
    await moved(w, {}, { teamId: w.from });
    expect((await make(after)).outcome).toBe("team_changed");
  });

  test("going back to the first team connects nothing again", async () => {
    const w = await world();
    const c = await connected(w);
    await moved(w);
    await moved(w, {}, { teamId: w.from });
    expect(await teamOf(w.agentId)).toBe(w.from);
    expect(await held(w)).toEqual({
      secrets: [],
      addresses: [],
      servers: [],
      repositories: [],
      named: [],
      teams: [],
      keys: [],
    });
    expect(sorted(Object.keys(await signedOut(w)))).toEqual(sorted(c.servers));
    expect(await routinesOf(w.agentId)).toEqual([
      "paused managing_team_changed",
      "paused managing_team_changed",
    ]);
  });

  test("a failure at the last step leaves the team and every one of them as they were", async () => {
    const w = await world();
    const c = await connected(w);
    const asked = await askingSession(db, w, w.admin, PERMISSION);
    const before = await held(w);
    // The receipt is written last.
    await client.exec(`
      CREATE FUNCTION refuse_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'receipt refused'; END $$;
      CREATE TRIGGER refuse_receipt BEFORE INSERT ON receipts FOR EACH ROW
        WHEN (NEW.operation = 'set_agent_managing_team')
        EXECUTE FUNCTION refuse_receipt();`);
    try {
      const failed = await move(w).then(
        ({ outcome }) => outcome,
        (error: { cause?: Error }) => error.cause?.message,
      );
      expect(failed).toBe("receipt refused");
    } finally {
      await client.exec(
        "DROP TRIGGER refuse_receipt ON receipts; DROP FUNCTION refuse_receipt()",
      );
    }
    expect(await teamOf(w.agentId)).toBe(w.from);
    expect(await held(w)).toEqual(before);
    expect(before.keys).toEqual([...c.keys]);
    expect(await routinesOf(w.agentId)).toEqual(["on null", "on null"]);
    expect(await store().review(w.workspaceId, w.agentId)).toBeNull();
    expect(
      await db.$count(
        agentTeamPeriods,
        eq(agentTeamPeriods.agentId, w.agentId),
      ),
    ).toBe(1);
    const [request] = await db
      .select({ resolvedAt: pendingRequests.resolvedAt })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, asked.requestId));
    expect(request).toEqual({ resolvedAt: null });
  });

  test("the receipt names what was cut by name and address, and no value of it", async () => {
    const w = await world();
    const c = await connected(w);
    await moved(w, { secret_ids: [c.secrets[0] as string] });
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, w.workspaceId),
          eq(receipts.operation, "set_agent_managing_team"),
        ),
      );
    const result = receipt?.result as Record<string, unknown[]>;
    expect(result).toEqual({
      from: w.from,
      to: w.to,
      cut: {
        secrets: [{ id: c.secrets[1], name: "two" }],
        addresses: [
          { id: c.addresses[0], host: "a.internal.example", port: 443 },
          { id: c.addresses[1], host: "b.internal.example", port: 443 },
        ],
        mcp_servers: [
          { server_id: c.servers[0], name: "tracker" },
          { server_id: c.servers[1], name: "wiki" },
        ],
        repositories: [
          { id: c.repositories[0], name: "acme/app-0" },
          { id: c.repositories[1], name: "acme/app-1" },
        ],
      },
      removed_admins: {
        user_ids: expect.any(Array),
        team_ids: expect.any(Array),
      },
      revoked_api_key_ids: expect.any(Array),
      paused_routine_ids: expect.any(Array),
      cancelled_requests: 0,
      cancelled_address_requests: [],
    } as never);
    const removed = result.removed_admins as unknown as {
      user_ids: string[];
      team_ids: string[];
    };
    expect(sorted(removed.user_ids)).toEqual(sorted(c.named));
    expect(sorted(removed.team_ids)).toEqual(sorted(c.teams));
    expect(sorted(result.revoked_api_key_ids as string[])).toEqual(
      sorted(c.keys),
    );
    expect(sorted(result.paused_routine_ids as string[])).toEqual(
      sorted(c.routines),
    );
  });
});

describe("what the change is shown to do, before it", () => {
  test("it is what the change then does, and nothing is written", async () => {
    const w = await world();
    const c = await connected(w);
    // One that cannot be used any more is not said to be revoked.
    await key(w, w.agentId, { expiresAt: new Date(Date.now() - 1_000) });
    await askingSession(db, w, w.admin, PERMISSION);
    const before = await held(w);
    const seen = await store().preview({
      actor: acting(w.admin),
      agentId: w.agentId,
      teamId: w.to,
    });
    if (seen.outcome !== "preview") throw new Error(seen.outcome);
    const { preview } = seen;
    expect(preview).toMatchObject({
      from: { team_id: w.from, name: "fixture team" },
      to: { team_id: w.to, member_count: 1 },
      connections: {
        secrets: [
          {
            id: c.secrets[0],
            name: "one",
            hosts: [{ host: "one.example.com", port: 443 }],
          },
          { id: c.secrets[1], name: "two" },
        ],
        addresses: [
          { id: c.addresses[0], host: "a.internal.example", network: "public" },
          { id: c.addresses[1], host: "b.internal.example" },
        ],
        mcp_servers: [{ name: "tracker" }, { name: "wiki" }],
        repositories: [{ name: "acme/app-0" }, { name: "acme/app-1" }],
      },
      routines_on: 2,
      waiting_requests: 1,
      api_keys: [
        { id: c.keys[0], created_by_name: "owner", last_used_at: null },
        { id: c.keys[1] },
      ],
      from_team_may_use: true,
      memory_file_count: 0,
    });
    expect(preview.api_keys).toHaveLength(2);
    expect(await held(w)).toEqual(before);
    expect(await teamOf(w.agentId)).toBe(w.from);

    await moved(w);
    const review = await reviewed(w);
    expect(review.cut).toEqual(preview.connections);
    expect([
      review.paused_routine_count,
      review.cancelled_request_count,
      review.revoked_api_key_count,
      review.removed_managers.length,
    ]).toEqual([
      preview.routines_on,
      preview.waiting_requests,
      preview.api_keys.length,
      preview.managers.length + preview.additional_teams.length,
    ]);
  });

  test("the memories it counts are everyone's and those in no folder, and no other folder's are told of", async () => {
    const w = await world();
    const agent = { workspaceId: w.workspaceId, agentId: w.agentId };
    const at = { slackTeamId: "T1", channelId: "C1" };
    const folders = await memoryFoldersOf(db, agent, [
      { kind: "everyone" },
      { kind: "team", teamId: w.from },
      { kind: "team", teamId: w.to },
      { kind: "person", userId: idOf(w.admin) },
      { kind: "channel", ...at },
      { kind: "shared_channel", ...at },
    ]);
    const counted = async () => {
      const seen = await store().preview({
        actor: acting(w.admin),
        agentId: w.agentId,
        teamId: w.to,
      });
      if (seen.outcome !== "preview") throw new Error(seen.outcome);
      return seen.preview.memory_file_count;
    };
    const counts: number[] = [];
    for (const folderId of [null, ...folders.map(({ id }) => id)]) {
      const id = randomUUID();
      await db.insert(memoryDocuments).values({
        ...agent,
        id,
        scope: folderId === null ? "agent" : "folder",
        folderId,
        path: "a.md",
        state: "quarantined",
      });
      await db.insert(memoryRevisions).values({
        documentId: id,
        revision: 1,
        title: "a.md",
        body: "- one\n",
        bodySha256: "0".repeat(64),
        scanStatus: "clean",
        authorSystem: true,
        adoptedAt: new Date(),
      });
      await db
        .update(memoryDocuments)
        .set({ state: "active", currentRevision: 1 })
        .where(eq(memoryDocuments.id, id));
      counts.push(await counted());
    }
    expect(counts).toEqual([1, 2, 2, 2, 2, 2, 2]);
  });

  test("the team it leaves may use it no more when the agent is limited to others", async () => {
    const w = await world();
    const mayUse = async () => {
      const seen = await store().preview({
        actor: acting(w.admin),
        agentId: w.agentId,
        teamId: w.to,
      });
      return seen.outcome === "preview" && seen.preview.from_team_may_use;
    };
    expect(await mayUse()).toBe(true);
    await db
      .update(agentUsage)
      .set({ scope: "private" })
      .where(eq(agentUsage.agentId, w.agentId));
    expect(await mayUse()).toBe(false);
    // Another agent's list names it, and this one's does not.
    const { agentId: other } = await releaseAgent(
      db,
      await makeFixtureRelease(db, { workspaceId: w.workspaceId }),
    );
    const list = (agentId: string) =>
      db
        .insert(agentUsageTargets)
        .values({ workspaceId: w.workspaceId, agentId, teamId: w.from });
    await db
      .insert(agentUsage)
      .values({ workspaceId: w.workspaceId, agentId: other });
    await list(other);
    expect(await mayUse()).toBe(false);
    await list(w.agentId);
    expect(await mayUse()).toBe(true);
  });

  test("[보안] whoever may not make the change is not shown it either", async () => {
    const w = await world();
    await connected(w);
    const outcomes = async (by: Caller, teamId = w.to) => {
      const input = { actor: acting(by), agentId: w.agentId, teamId };
      return [
        (await store().preview(input)).outcome,
        (await move(w, {}, { by, teamId })).outcome,
      ];
    };
    // A manager of the agent who is not in the team, and someone who is no
    // owner of it but is in the team.
    const inside = await toldPerson(db, w, "member", "member");
    expect(await outcomes(inside)).toEqual([
      "team_not_allowed",
      "team_not_allowed",
    ]);
    expect(await outcomes(w.newcomer)).toEqual([
      "actor_inactive",
      "actor_inactive",
    ]);
    expect(await outcomes(w.admin, randomUUID())).toEqual([
      "team_not_found",
      "team_not_found",
    ]);
    expect(await outcomes(w.admin, await newTeam(db, w.admin))).toEqual([
      "team_empty",
      "team_empty",
    ]);
    expect(await outcomes(w.admin, w.from)).toEqual(["unchanged", "unchanged"]);
    expect(await teamOf(w.agentId)).toBe(w.from);
    expect((await held(w)).secrets).toHaveLength(2);
  });
});

describe("what the new team looks through", () => {
  test("each part is done once someone marks it; the record of what stopped stays", async () => {
    const w = await world();
    await connected(w);
    expect(await store().review(w.workspaceId, w.agentId)).toBeNull();
    await moved(w);
    const first = await reviewed(w);
    expect(first).toMatchObject({
      from: { team_id: w.from },
      to: { team_id: w.to },
      earlier_api_key_count: 0,
      to_review: ["connections", "repositories", "routines"],
    });
    const mark = (part: "connections" | "repositories" | "routines") =>
      store().markReviewed({
        actor: acting(w.newcomer),
        agentId: w.agentId,
        part,
        changedAt: first.changed_at,
      });
    await mark("connections");
    expect((await reviewed(w)).to_review).toEqual(["repositories", "routines"]);
    await mark("repositories");
    await mark("routines");
    expect(await reviewed(w)).toEqual({ ...first, to_review: [] });
  });

  test("what is connected or turned on again is no longer among what was cut", async () => {
    const w = await world();
    const c = await connected(w);
    await moved(w);
    await secret(w, w.agentId, "two");
    await address(w, w.agentId, "a.internal.example");
    await db
      .update(agentGitHubSettings)
      .set({ repositories: [repositories[0]] })
      .where(eq(agentGitHubSettings.agentId, w.agentId));
    await db
      .update(routines)
      .set({ state: "on", pausedReason: null })
      .where(eq(routines.id, c.routines[0] as string));
    const { cut, paused_routine_count } = await reviewed(w);
    expect({
      secrets: cut.secrets.map(({ name }) => name),
      addresses: cut.addresses.map(({ host }) => host),
      repositories: cut.repositories.map(({ name }) => name),
      paused_routine_count,
    }).toEqual({
      secrets: ["one"],
      addresses: ["b.internal.example"],
      repositories: ["acme/app-1"],
      paused_routine_count: 1,
    });
  });

  test("a change no one looked through goes on into the next one's; a part gone through does not", async () => {
    const w = await world();
    await connected(w);
    await moved(w);
    const first = await reviewed(w);
    await store().markReviewed({
      actor: acting(w.newcomer),
      agentId: w.agentId,
      part: "repositories",
      changedAt: first.changed_at,
    });
    const third = await newTeam(db, w.admin);
    await joinTeam(db, w.admin, third, w.newcomer);
    await moved(w, {}, { teamId: third });
    const second = await reviewed(w);
    expect(second.cut).toEqual({ ...first.cut, repositories: [] });
    expect(second.to_review).toEqual(["connections", "routines"]);
    // Marking the change that was shown leaves the one after it.
    await store().markReviewed({
      actor: acting(w.newcomer),
      agentId: w.agentId,
      part: "connections",
      changedAt: first.changed_at,
    });
    expect((await reviewed(w)).to_review).toEqual(["connections", "routines"]);
  });

  test("[보안] only those who manage the agent now mark a part", async () => {
    const w = await world();
    await connected(w);
    const before = await toldPerson(db, w, "member", "member");
    await moved(w);
    const { changed_at: changedAt } = await reviewed(w);
    const mark = async (by: Caller) =>
      (
        await store().markReviewed({
          actor: acting(by),
          agentId: w.agentId,
          part: "routines",
          changedAt,
        })
      ).outcome;
    expect([await mark(before), await mark(w.newcomer)]).toEqual([
      "actor_inactive",
      "reviewed",
    ]);
  });

  test("a change from before anything was cut tells the keys made before it, and cuts none", async () => {
    const w = await world();
    const old = await key(w, w.agentId, {
      createdAt: new Date(Date.now() - 86_400_000),
    });
    await key(w, w.agentId, {
      createdAt: new Date(Date.now() - 86_400_000),
      expiresAt: new Date(Date.now() - 3_600_000),
    });
    // As the release before this one changed it.
    await db
      .update(agents)
      .set({ managingTeamId: w.to })
      .where(eq(agents.id, w.agentId));
    await key(w, w.agentId, { createdAt: new Date(Date.now() + 60_000) });
    const review = await reviewed(w);
    expect(review).toMatchObject({
      cut: NOTHING,
      paused_routine_count: 0,
      removed_managers: [],
      revoked_api_key_count: 0,
      earlier_api_key_count: 1,
      to_review: ["api_keys"],
    });
    expect((await held(w)).keys).toContain(old);
    await db
      .update(apiKeys)
      .set({ revokedAt: sql`now()` })
      .where(eq(apiKeys.id, old));
    expect((await reviewed(w)).to_review).toEqual([]);
  });

  test("the keys from before wait until they are revoked or someone keeps them, which its receipt names", async () => {
    const w = await world();
    const made = (days: number) =>
      key(w, w.agentId, {
        createdAt: new Date(Date.now() - days * 86_400_000),
      });
    const [first, second] = [await made(2), await made(1)];
    // As the release before this one changed it.
    await db
      .update(agents)
      .set({ managingTeamId: w.to })
      .where(eq(agents.id, w.agentId));
    const { changed_at: changedAt } = await reviewed(w);
    const keepAt = (by: Caller, at = changedAt) =>
      store().markReviewed({
        actor: acting(by),
        agentId: w.agentId,
        part: "api_keys",
        changedAt: at,
      });
    const kept = async () =>
      db
        .select({ actor: receipts.actor, result: receipts.result })
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, w.workspaceId),
            eq(receipts.operation, "keep_agent_api_keys"),
          ),
        );
    // Of a change that was not the one shown: nothing is kept.
    await keepAt(w.newcomer, new Date(0).toISOString());
    expect((await reviewed(w)).to_review).toEqual(["api_keys"]);
    expect(await kept()).toEqual([]);

    await keepAt(w.newcomer);
    await keepAt(w.admin);
    expect((await reviewed(w)).to_review).toEqual([]);
    const [receipt, ...more] = await kept();
    expect(more).toEqual([]);
    expect(receipt?.actor).toMatchObject({ actor_user_id: idOf(w.newcomer) });
    expect(
      sorted((receipt?.result as { api_key_ids: string[] }).api_key_ids),
    ).toEqual(sorted([first, second]));
    expect((await held(w)).keys).toEqual(
      expect.arrayContaining([first, second]),
    );
  });

  test("a key named to go over with the change waits for no one", async () => {
    const w = await world();
    const id = await key(w, w.agentId, {
      createdAt: new Date(Date.now() - 86_400_000),
    });
    await moved(w, { api_key_ids: [id] });
    expect((await held(w)).keys).toEqual([id]);
    expect(await reviewed(w)).toMatchObject({
      earlier_api_key_count: 0,
      to_review: [],
    });
  });

  test("a deleted agent, or one of another workspace, has none", async () => {
    const w = await world();
    await connected(w);
    await moved(w);
    expect(await store().review(randomUUID(), w.agentId)).toBeNull();
    expect(await store().review(w.workspaceId, "not-an-id")).toBeNull();
    expect(
      await db.$count(
        agentTeamChanges,
        eq(agentTeamChanges.agentId, w.agentId),
      ),
    ).toBe(1);
  });
});
