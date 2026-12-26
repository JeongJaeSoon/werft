import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import {
  apiConnectionStandIn,
  apiConnectionStandInKey,
  createApiConnectionRequestService,
  SecretKey,
  type SessionCatalog,
} from "@werft-ai/platform";
import { ENTRY_METHODS, type EntryMethod } from "@werft-ai/system";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import { createPostgresRoutineStore } from "../../routines/routine-store.ts";
import * as schema from "../../schema.ts";
import {
  agents,
  apiConnectionFields,
  apiConnectionKeys,
  catalogRepositories,
  egressBundleEntries,
  egressRequests,
  sessions,
  turns,
  workerCredentials,
} from "../../schema.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "../../sessions/egress-destinations.ts";
import { createPostgresEgressForwardRead } from "../../sessions/egress-forward.ts";
import { rowsOf } from "../../statement-rows.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import { testWorkerGateway } from "../../testing/gateway.ts";
import { idOf, person } from "../../testing/people.ts";
import { routineInput } from "../../testing/routines.ts";
import { claimedSession } from "../../testing/sessions.ts";
import { testSessionCatalog } from "../../testing/spec-pins.ts";
import { agentApiConnectionFields } from "./agent-fields.ts";
import {
  createApiConnection,
  deleteApiConnection,
  dropAgentApiConnections,
  putApiConnectionKey,
  readApiConnectionKey,
} from "./api-connections.ts";
import { listAgentApiConnections, listApiConnections } from "./list.ts";
import {
  type CredentialRoutes,
  createPostgresApiConnectionRequestStore,
} from "./requests.ts";
import { createPostgresApiConnectionStore } from "./store.ts";

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

const WORKSPACE_HOST = "api.workspace.invalid";
const AGENT_HOST = "api.agent.invalid";

describe("a workspace's and an agent's API connections", () => {
  const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  let client: PGlite;
  let db: Database;
  let world: Awaited<ReturnType<typeof claimedAgent>>;

  /** A running session, its agent, another agent and the workspace's admin. */
  async function claimedAgent() {
    const gateway = testWorkerGateway(db as never, CATALOG);
    const worker = await claimedSession(
      db as never,
      gateway,
      testCaller(randomUUID()),
      {},
    );
    const [agent] = await db
      .select({ id: agents.id, workspaceId: agents.workspaceId })
      .from(sessions)
      .innerJoin(
        agents,
        eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)),
      )
      .where(eq(sessions.id, worker.sessionId));
    if (!agent) throw new Error("the session has no agent");
    const workspaceId = parseWorkspaceId(agent.workspaceId);
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, worker.sessionId));
    const other = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "other",
      name: "other",
    });
    const [report] = await db
      .select({ hash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, worker.scope.attempt_id),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    if (!report) throw new Error("the attempt has no report credential");
    return {
      workspaceId,
      agentId: parseAgentId(agent.id),
      other: parseAgentId(other),
      admin: parseUserId(idOf(await person(db, workspaceId, "admin"))),
      sessionId: worker.sessionId,
      attemptId: worker.scope.attempt_id,
      reportHash: report.hash,
    };
  }

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await claimedAgent();
  });
  afterEach(async () => {
    await client.close();
  });

  /** A connection of the level with one bearer field, keyed unless told not. */
  async function connection(
    agentId: typeof world.agentId | null,
    given: {
      env: string;
      host: string;
      port?: number;
      opensHosts?: boolean;
      keyed?: boolean;
      methods?: EntryMethod[] | null;
      pathPatterns?: string[];
      followsAllowed?: boolean;
    },
  ) {
    const id = randomUUID();
    const { workspaceId, admin } = world;
    await db.transaction(async (tx) => {
      const made = await createApiConnection(tx, {
        id,
        workspaceId,
        agentId,
        opensHosts: given.opensHosts ?? true,
        name: `${given.env} ${id.slice(0, 8)}`,
        methods: given.methods ?? null,
        pathPatterns: given.pathPatterns ?? [],
        followsAllowed: given.followsAllowed ?? false,
        createdByUserId: admin,
        hosts: [{ host: given.host, port: given.port ?? 443 }],
        fields: [
          {
            fieldNo: 1,
            envName: given.env,
            placement: "bearer",
            paramName: null,
            fakePrefix: "",
            fakeLength: null,
          },
        ],
      });
      expect(made.outcome).toBe("created");
      if (given.keyed === false) return;
      const put = await putApiConnectionKey(tx, secret, {
        workspaceId,
        connectionId: id,
        subject:
          agentId === null ? { kind: "workspace" } : { kind: "agent", agentId },
        values: new Map([[1, `not-a-real-key-${id}`]]),
        setByUserId: admin,
      });
      expect(put.outcome).toBe("stored");
    });
    return id;
  }

  const remove = (id: string) =>
    db.transaction((tx) => deleteApiConnection(tx, world.workspaceId, id));

  /** The connections an agent uses at a host, and whether each opens it. */
  async function used(agentId: string, host: string, port = 443) {
    const fields = await agentApiConnectionFields(db, {
      workspaceId: world.workspaceId,
      agentId,
      address: { host, port },
    });
    return fields.map(({ connectionId, opensAddress }) => ({
      connectionId,
      opensAddress,
    }));
  }

  /** What the proxy is told about the session's request to a host. */
  const find = (host: string, port = 443) =>
    createPostgresEgressForwardRead(db as never).find({
      tokenHash: world.reportHash,
      host,
      port,
      entryRules: true,
      apiConnections: true,
    });
  const listed = () => ({
    outcome: "listed" as const,
    workspaceId: world.workspaceId,
    network: "public" as const,
    connectionHeaders: ["authorization"],
  });
  /** Opened by the workspace's connection alone, no row. */
  const byConnection = () => ({
    ...listed(),
    connectionOnly: true as const,
  });
  const UNLISTED = { outcome: "unlisted" as const };

  /** Puts an address on the workspace's or an agent's list. */
  const place = async (
    agentId: typeof world.agentId | null,
    host: string,
    kind: "allow" | "block",
    port = 443,
    rules: { methods?: EntryMethod[]; pathPatterns?: string[] } = {},
  ) =>
    insertEgressBundleEntries(db as never, [
      {
        id: randomUUID(),
        bundleId: await placedBundle(db as never, world.workspaceId, agentId),
        workspaceId: world.workspaceId,
        host,
        port,
        ...rules,
        ...(kind === "block" ? { kind } : { network: "public" as const }),
      },
    ]);

  test("[보안] an agent uses the workspace's connections and its own, never another agent's", async () => {
    const { agentId, other } = world;
    const host = WORKSPACE_HOST;
    const shared = await connection(null, { env: "SHARED_KEY", host });
    const mine = await connection(agentId, { env: "MINE_KEY", host });
    const theirs = await connection(other, { env: "THEIRS_KEY", host });
    await connection(null, { env: "UNSET_KEY", host, keyed: false });
    await connection(agentId, { env: "UNSET_TOO_KEY", host, keyed: false });
    // An agent's key an earlier release stored on a workspace connection.
    const earlier = await connection(null, {
      env: "EARLIER_KEY",
      host,
      keyed: false,
    });
    await db.insert(apiConnectionKeys).values({
      connectionId: earlier,
      workspaceId: world.workspaceId,
      subject: `agent:${agentId}`,
    });
    const ids = async (of: string) =>
      (await used(of, host)).map((field) => field.connectionId).sort();
    expect(await ids(agentId)).toEqual([shared, mine].sort());
    expect(await ids(other)).toEqual([shared, theirs].sort());
    expect(
      await readApiConnectionKey(db, secret, world.workspaceId, theirs, {
        kind: "agent",
        agentId,
      }),
    ).toBeNull();
  });

  test("[보안] an agent's connection of the same variable name replaces the workspace's, at the workspace's address too", async () => {
    const { agentId, other } = world;
    const env = "SERVICE_KEY";
    const shared = await connection(null, { env, host: WORKSPACE_HOST });
    const mine = await connection(agentId, {
      env,
      host: AGENT_HOST,
      opensHosts: false,
    });
    expect(await used(agentId, WORKSPACE_HOST)).toEqual([]);
    expect(await used(agentId, AGENT_HOST)).toEqual([
      { connectionId: mine, opensAddress: false },
    ]);
    expect(await used(other, WORKSPACE_HOST)).toEqual([
      { connectionId: shared, opensAddress: true },
    ]);
    expect(await find(WORKSPACE_HOST)).toEqual(UNLISTED);
    await remove(mine);
    expect(await used(agentId, WORKSPACE_HOST)).toEqual([
      { connectionId: shared, opensAddress: true },
    ]);
    expect(await find(WORKSPACE_HOST)).toEqual(byConnection());
  });

  test("[보안] an agent's connection without a key leaves no workspace key in its place", async () => {
    const env = "SERVICE_KEY";
    await connection(null, { env, host: WORKSPACE_HOST });
    await connection(world.agentId, {
      env,
      host: WORKSPACE_HOST,
      keyed: false,
    });
    expect(await used(world.agentId, WORKSPACE_HOST)).toEqual([]);
  });

  test("[보안] a replaced workspace connection keeps its own address open for the agent's key, only while it holds it", async () => {
    const { agentId } = world;
    const env = "SERVICE_KEY";
    const host = WORKSPACE_HOST;
    const shared = await connection(null, { env, host });
    const mine = await connection(agentId, { env, host, opensHosts: false });
    expect(await used(agentId, host)).toEqual([
      { connectionId: mine, opensAddress: true },
    ]);
    expect(await find(host)).toEqual(byConnection());
    expect(await find(host, 8443)).toEqual(UNLISTED);
    await remove(shared);
    expect(await used(agentId, host)).toEqual([
      { connectionId: mine, opensAddress: false },
    ]);
    expect(await find(host)).toEqual(UNLISTED);
    // Registered again elsewhere, it opens nothing here.
    await connection(null, { env, host: "api.moved.invalid" });
    expect(await find(host)).toEqual(UNLISTED);
  });

  test("[보안] a replaced workspace connection on another port or without a key opens nothing", async () => {
    const { agentId } = world;
    const host = WORKSPACE_HOST;
    await connection(null, { env: "PORT_KEY", host, port: 8443 });
    await connection(null, { env: "UNSET_KEY", host, keyed: false });
    for (const env of ["PORT_KEY", "UNSET_KEY"]) {
      await connection(agentId, { env, host, opensHosts: false });
    }
    expect((await used(agentId, host)).map((f) => f.opensAddress)).toEqual([
      false,
      false,
    ]);
    expect(await find(host)).toEqual(UNLISTED);
  });

  test("[보안] public web read opens an address with no connection's key", async () => {
    const { agentId, workspaceId } = world;
    await connection(agentId, {
      env: "SERVICE_KEY",
      host: AGENT_HOST,
      opensHosts: false,
    });
    await db.execute(
      sql`UPDATE workspaces SET settings = settings || '{"public_web_read": true}'::jsonb WHERE id = ${workspaceId}`,
    );

    const found = await find(AGENT_HOST);
    expect(found).toMatchObject({
      outcome: "listed",
      allowedBy: ALLOWED_BY_PUBLIC_WEB_READ,
    });
    expect(found).not.toHaveProperty("connectionHeaders");
    const requests = createPostgresApiConnectionRequestStore(db as never, {
      secretKey: () => secret,
      participation: { place: async () => "internal" },
    });
    const apart = () =>
      requests.allowedApart({
        tokenHash: world.reportHash,
        host: AGENT_HOST,
        port: 443,
      });
    expect(await apart()).toBeNull();
    // A row that names the address does send it.
    await insertEgressBundleEntries(db as never, [
      {
        id: randomUUID(),
        bundleId: await placedBundle(db as never, workspaceId, agentId),
        workspaceId,
        host: AGENT_HOST,
        port: 443,
        network: "public",
      },
    ]);
    expect(await apart()).toEqual([
      { kind: "allow", methods: null, pathPatterns: [] },
    ]);
  });

  test("[보안] a connection that opens nothing is listed only while the address is allowed apart", async () => {
    const { agentId, workspaceId } = world;
    await connection(agentId, {
      env: "SERVICE_KEY",
      host: AGENT_HOST,
      opensHosts: false,
    });
    expect(await find(AGENT_HOST)).toEqual(UNLISTED);
    const entry = randomUUID();
    await insertEgressBundleEntries(db as never, [
      {
        id: entry,
        bundleId: await placedBundle(db as never, workspaceId, agentId),
        workspaceId,
        host: AGENT_HOST,
        port: 443,
        network: "public",
      },
    ]);
    expect(await find(AGENT_HOST)).toEqual(listed());
    await db
      .delete(egressBundleEntries)
      .where(eq(egressBundleEntries.id, entry));
    expect(await find(AGENT_HOST)).toEqual(UNLISTED);
  });

  test("a request reads only as its attempt does, whichever turn of it runs", async () => {
    const { agentId, attemptId, sessionId } = world;
    const store = createPostgresApiConnectionRequestStore(db, {
      secretKey: () => secret,
      participation: { place: async () => "internal" },
    });
    const readOnly = async () =>
      (await store.caller(world.reportHash))?.readOnly;
    // The rows a routine hangs from are not under test.
    await client.exec("SET session_replication_role = replica");
    const lookAround = routineInput(
      {
        workspaceId: world.workspaceId,
        agentId,
        installationId: randomUUID(),
        sessionId,
      },
      {
        kind: "look_around",
        sources: [{ id: randomUUID(), kind: "past_tasks" }],
      },
    );
    await createPostgresRoutineStore(db).create(lookAround);
    const first = and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1));
    await db.update(turns).set({ status: "completed", attemptId }).where(first);
    await db.insert(turns).values({
      sessionId,
      sequence: 2,
      message: "go on",
      status: "running",
      attemptId,
      requesterKind: "user",
      requesterId: world.admin,
    });
    expect(await readOnly()).toBe(false);
    await db
      .update(turns)
      .set({ requesterKind: "routine", requesterId: lookAround.id })
      .where(first);
    expect(await readOnly()).toBe(true);

    // An address that is also allowed apart from its connection takes the
    // run's keyless reads, as it takes any attempt's.
    await connection(agentId, {
      env: "SERVICE_KEY",
      host: AGENT_HOST,
      opensHosts: false,
    });
    const answer = createApiConnectionRequestService({
      store: { ...store, refused: async () => {} },
      observePlace: { observe: async () => [] } as never,
      secretKey: () => secret,
      holds: async () => "token",
      refusalNotKept: (error) => {
        throw error;
      },
    });
    const ask = async (method: string, headers: Record<string, string> = {}) =>
      answer({
        tokenHash: world.reportHash,
        client: null as never,
        host: AGENT_HOST,
        port: 443,
        methods: [method],
        path: "/v1/items",
        rawPath: "/v1/items",
        recordedPath: "/v1/items",
        headers,
      });
    const refused = (reason: string) => ({ decision: "deny", reason });
    expect(await ask("GET")).toEqual(refused("keyless") as never);
    await insertEgressBundleEntries(db as never, [
      {
        id: randomUUID(),
        bundleId: await placedBundle(
          db as never,
          world.workspaceId as never,
          agentId as never,
        ),
        workspaceId: world.workspaceId,
        host: AGENT_HOST,
        port: 443,
        network: "public",
      },
    ]);
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(await ask(method)).toMatchObject({
        decision: "allow",
        headers: {},
      });
    }
    const [bearer] = await store.fields({
      workspaceId: world.workspaceId,
      agentId,
      host: AGENT_HOST,
      port: 443,
    });
    if (bearer === undefined) throw new Error("no field");
    const standIn = apiConnectionStandIn(
      await apiConnectionStandInKey(secret),
      { sessionId, ...bearer },
      bearer,
    );
    expect(await ask("GET", { authorization: `Bearer ${standIn}` })).toEqual(
      refused("look_around") as never,
    );
  });

  test.each(["running", "completed"])(
    "[보안] a session stopped for good, or its turn, asks for no key, its last turn %s",
    async (status) => {
      const { attemptId, sessionId } = world;
      const store = createPostgresApiConnectionRequestStore(db, {
        secretKey: () => secret,
        participation: { place: async () => "internal" },
      });
      const first = and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1));
      await db.update(turns).set({ status, attemptId }).where(first);
      const caller = async () =>
        (await store.caller(world.reportHash))?.attemptId ?? null;
      expect(await caller()).toBe(attemptId);
      const stopped = (at: Date | null) =>
        db
          .update(sessions)
          .set({ sourceDeletedAt: at })
          .where(eq(sessions.id, sessionId));
      await stopped(new Date());
      expect(await caller()).toBeNull();
      await stopped(null);
      await db.update(turns).set({ status: "interrupted" }).where(first);
      expect(await caller()).toBeNull();
    },
  );

  test("[보안] a block row shuts an address a connection opens", async () => {
    const { agentId, workspaceId } = world;
    await connection(null, { env: "SERVICE_KEY", host: WORKSPACE_HOST });
    expect(await find(WORKSPACE_HOST)).toEqual(byConnection());
    await insertEgressBundleEntries(db as never, [
      {
        id: randomUUID(),
        bundleId: await placedBundle(db as never, workspaceId, agentId),
        workspaceId,
        host: WORKSPACE_HOST,
        port: 443,
        kind: "block",
      },
    ]);
    expect(await find(WORKSPACE_HOST)).toEqual({ ...UNLISTED, blocked: true });
  });

  test("[보안] the key's block check sees only a block row over the asked address and agent", async () => {
    const { agentId, other, workspaceId } = world;
    const requests = createPostgresApiConnectionRequestStore(db as never, {
      secretKey: () => secret,
      participation: { place: async () => "internal" },
    });
    const blocked = (
      of: Partial<Parameters<typeof requests.blocked>[0]> = {},
    ) =>
      requests.blocked({
        workspaceId,
        agentId,
        host: WORKSPACE_HOST,
        port: 443,
        ...of,
      });
    const bundleId = await placedBundle(db as never, workspaceId, agentId);
    const row = { bundleId, workspaceId, port: 443 };
    await insertEgressBundleEntries(db as never, [
      { ...row, id: randomUUID(), host: AGENT_HOST, kind: "block" },
      { ...row, id: randomUUID(), host: WORKSPACE_HOST, network: "public" },
    ]);
    expect(await blocked()).toBe(false);
    expect(await blocked({ host: AGENT_HOST })).toBe(true);
    expect(await blocked({ host: AGENT_HOST, workspaceId: randomUUID() })).toBe(
      false,
    );
    expect(await blocked({ host: AGENT_HOST, port: 8443 })).toBe(false);
    expect(await blocked({ host: AGENT_HOST, agentId: other })).toBe(false);
    // A wildcard block covers every name under it.
    await insertEgressBundleEntries(db as never, [
      { ...row, id: randomUUID(), host: "*.wild.invalid", kind: "block" },
    ]);
    expect(await blocked({ host: "api.wild.invalid" })).toBe(true);
  });

  test("[보안] the agent's list says which addresses its key can go to, by its own rows alone", async () => {
    const { agentId, other, workspaceId } = world;
    const shared = await connection(null, {
      env: "SHARED_KEY",
      host: WORKSPACE_HOST,
    });
    const replaced = await connection(null, {
      env: "SERVICE_KEY",
      host: WORKSPACE_HOST,
    });
    const over = await connection(agentId, {
      env: "SERVICE_KEY",
      host: WORKSPACE_HOST,
      opensHosts: false,
    });
    const own = await connection(agentId, {
      env: "MINE_KEY",
      host: AGENT_HOST,
      opensHosts: false,
    });
    const open = async () => {
      const listed = await listAgentApiConnections(db, {
        workspaceId,
        agentId,
      });
      const at = new Map(
        listed?.connections.map((c) => [c.id, c.hosts.map((h) => h.open)]),
      );
      return [shared, replaced, over, own].map((id) => at.get(id));
    };
    expect(await open()).toEqual([[true], [false], [true], [false]]);
    // Another agent's rows say nothing here.
    await place(other, AGENT_HOST, "allow");
    await place(other, WORKSPACE_HOST, "block");
    expect(await open()).toEqual([[true], [false], [true], [false]]);
    await place(agentId, AGENT_HOST, "allow");
    expect(await open()).toEqual([[true], [false], [true], [true]]);
    await place(agentId, WORKSPACE_HOST, "block");
    expect(await open()).toEqual([[false], [false], [false], [true]]);
  });

  const listedFor = async () => {
    const { workspaceId, agentId } = world;
    const list = await listAgentApiConnections(db, { workspaceId, agentId });
    return new Map(list?.connections.map((one) => [one.id, one]));
  };

  test("[보안] a connection without a key is open nowhere, as the proxy answers, and both lists say it has none", async () => {
    const { agentId, workspaceId } = world;
    const host = WORKSPACE_HOST;
    const shared = await connection(null, {
      env: "SHARED_KEY",
      host,
      keyed: false,
    });
    const own = await connection(agentId, {
      env: "MINE_KEY",
      host: AGENT_HOST,
      keyed: false,
    });
    const told = async () => {
      const at = await listedFor();
      return [shared, own].map((id) => {
        const one = at.get(id);
        return [one?.has_key, one?.hosts.map(({ open }) => open)];
      });
    };
    expect([await find(host), await find(AGENT_HOST)]).toEqual([
      UNLISTED,
      UNLISTED,
    ]);
    const none = [
      [false, [false]],
      [false, [false]],
    ];
    expect(await told()).toEqual(none);
    // Allowed apart, the address is open and still nothing is sent with it.
    await place(null, host, "allow");
    await place(null, AGENT_HOST, "allow");
    expect(await told()).toEqual(none);
    const { connections } = await listApiConnections(db, workspaceId);
    expect(connections.map(({ has_key }) => has_key)).toEqual([false]);
    await connection(null, { env: "KEYED_KEY", host });
    const after = await listApiConnections(db, workspaceId);
    expect(after.connections.map(({ has_key }) => has_key)).toEqual([
      true,
      false,
    ]);
  });

  const HOST = WORKSPACE_HOST;
  const env = "SERVICE_KEY";
  const mine = (given: object = {}) =>
    connection(world.agentId, { env, host: HOST, ...given });
  const theirs = (given: object = {}) =>
    connection(null, { env, host: HOST, ...given });
  test.each<[string, boolean, () => Promise<string>]>([
    ["the only one that opens it", true, () => mine()],
    ["it opened nothing itself", false, () => mine({ opensHosts: false })],
    ["it has no key", false, () => mine({ keyed: false })],
    [
      "the workspace's opens the same address",
      false,
      async () => {
        await theirs();
        return mine();
      },
    ],
    [
      "the workspace's opens another address",
      true,
      async () => {
        await theirs({ host: AGENT_HOST });
        return mine();
      },
    ],
    [
      "the workspace's opens another port of the host",
      true,
      async () => {
        await theirs({ port: 8443 });
        return mine();
      },
    ],
    [
      "the workspace's has no key",
      true,
      async () => {
        await theirs({ keyed: false });
        return mine();
      },
    ],
    [
      "one of another name opens it too",
      false,
      async () => {
        await theirs({ env: "OTHER_KEY" });
        return mine();
      },
    ],
    [
      "it is allowed apart",
      false,
      async () => {
        await place(world.agentId, HOST, "allow");
        return mine();
      },
    ],
    [
      "it is blocked already",
      false,
      async () => {
        await place(null, HOST, "block");
        return mine();
      },
    ],
    [
      "public web read keeps it readable",
      false,
      async () => {
        await db
          .update(agents)
          .set({ publicWebRead: true })
          .where(eq(agents.id, world.agentId));
        return mine();
      },
    ],
  ])(
    "[보안] an agent's list says whether deleting its connection closes the address, as the proxy answers after: %s",
    async (_, closes, made) => {
      const id = await made();
      const said = (await listedFor()).get(id)?.hosts[0]?.closes_on_delete;
      const before = await find(HOST);
      await remove(id);
      const after = await find(HOST);
      expect([
        said,
        before.outcome === "listed" && after.outcome !== "listed",
      ]).toEqual([closes, closes]);
    },
  );

  test.each<[string, boolean, () => Promise<unknown>, number?]>([
    [
      "opened by the workspace's alone",
      true,
      () => mine({ opensHosts: false }),
    ],
    ["opened by the agent's own", false, () => mine()],
    [
      "opened by the workspace's alone, on another port",
      true,
      () => mine({ opensHosts: false, port: 8443 }),
      8443,
    ],
    [
      "opened by the agent's own, on another port",
      false,
      () => mine({ port: 8443 }),
      8443,
    ],
    [
      "allowed apart for the agent, on another port",
      false,
      async () => {
        await place(world.agentId, HOST, "allow", 8443);
        await mine({ opensHosts: false, port: 8443 });
      },
      8443,
    ],
    ["the agent's own has no key", false, () => mine({ keyed: false })],
    [
      "allowed apart for the agent",
      false,
      async () => {
        await place(world.agentId, HOST, "allow");
        await mine({ opensHosts: false });
      },
    ],
    [
      "blocked for the agent already",
      false,
      async () => {
        await place(world.agentId, HOST, "block");
        await mine({ opensHosts: false });
      },
    ],
    [
      "readable by public web read, which sends no key",
      true,
      async () => {
        await db
          .update(agents)
          .set({ publicWebRead: true })
          .where(eq(agents.id, world.agentId));
        await mine({ opensHosts: false });
      },
    ],
  ])(
    "[보안] the workspace's list says where deleting a connection shuts the agent that replaced it, as its own list says after: %s",
    async (_, shuts, made, port = 443) => {
      const id = await theirs({ port });
      await made();
      const openTo = async () =>
        [...(await listedFor()).values()].some(
          ({ level, hosts }) => level === "agent" && hosts[0]?.open,
        );
      const { connections } = await listApiConnections(db, world.workspaceId);
      const before = await openTo();
      await remove(id);
      expect([
        connections[0]?.replaced_by.map((agent) => agent.closes_on_delete),
        before && !(await openTo()),
      ]).toEqual([[shuts ? [{ host: HOST, port }] : []], shuts]);
    },
  );

  /** The requests the agent's own key goes out with, asked one by one. */
  async function sentWith(id: string) {
    const { workspaceId, agentId, sessionId, reportHash } = world;
    const store = createPostgresApiConnectionRequestStore(db, {
      secretKey: () => secret,
      participation: { place: async () => "internal" },
    });
    const answer = createApiConnectionRequestService({
      store: {
        ...store,
        // Who asked is not under test.
        caller: async (tokenHash) => {
          const caller = await store.caller(tokenHash);
          return caller && { ...caller, attemptRequesters: "inside" };
        },
        record: async () => "",
        refused: async () => {},
      },
      observePlace: { observe: async () => [] } as never,
      secretKey: () => secret,
      holds: async () => "token",
      refusalNotKept: (error) => {
        throw error;
      },
    });
    const of = { workspaceId, agentId, host: HOST, port: 443 };
    const field = (await store.fields(of)).find((f) => f.connectionId === id);
    if (field === undefined) return [];
    const standIn = apiConnectionStandIn(
      await apiConnectionStandInKey(secret),
      { sessionId, ...field },
      field,
    );
    const sent: string[] = [];
    for (const method of ENTRY_METHODS) {
      for (const path of ["/v1/items", "/other"]) {
        const { decision } = await answer({
          tokenHash: reportHash,
          client: null as never,
          host: HOST,
          port: 443,
          methods: [method],
          path,
          rawPath: path,
          recordedPath: path,
          headers: { authorization: `Bearer ${standIn}` },
        });
        if (decision === "allow") sent.push(`${method} ${path}`);
      }
    }
    return sent;
  }

  const READS: EntryMethod[] = ["GET", "HEAD", "OPTIONS"];
  const V1 = { pathPatterns: ["^/v1/"] };
  /** An agent's as the console adds it: with no methods named. */
  const FOLLOWS = { methods: READS, followsAllowed: true, opensHosts: false };
  const allowed = (rules: Parameters<typeof place>[4]) =>
    place(world.agentId, HOST, "allow", 443, rules);
  test.each<
    [
      string,
      { open: boolean; loses: boolean; openAfter: boolean },
      object,
      object,
      (() => Promise<unknown>)?,
    ]
  >([
    [
      "a read-only allowed address keeps the reads and not the writes",
      { open: true, loses: true, openAfter: true },
      {},
      FOLLOWS,
      () => allowed({ methods: READS }),
    ],
    [
      "an address allowed for every request keeps them all",
      { open: true, loses: false, openAfter: true },
      {},
      FOLLOWS,
      () => allowed({}),
    ],
    [
      "one allowed for reads keeps all of a workspace's that only reads",
      { open: true, loses: false, openAfter: true },
      { methods: READS },
      FOLLOWS,
      () => allowed({ methods: READS }),
    ],
    [
      "one allowed on some paths keeps no other path",
      { open: true, loses: true, openAfter: true },
      {},
      FOLLOWS,
      () => allowed(V1),
    ],
    [
      "one allowed on the paths the key is held to keeps them all",
      { open: true, loses: false, openAfter: true },
      {},
      { opensHosts: false, ...V1 },
      () => allowed(V1),
    ],
    [
      "every path allowed keeps a key held to one of the workspace's paths",
      { open: true, loses: false, openAfter: true },
      { pathPatterns: ["^/v2/", "^/v1/"] },
      { opensHosts: false, ...V1 },
      () => allowed({}),
    ],
    [
      "the key is to go with no request the workspace's opens",
      { open: false, loses: false, openAfter: false },
      { methods: READS },
      { opensHosts: false, methods: ["POST"] },
    ],
    [
      "the key is to go with writes, and only reads stay allowed",
      { open: true, loses: true, openAfter: false },
      {},
      { opensHosts: false, methods: ["POST"] },
      () => allowed({ methods: READS }),
    ],
    [
      "it opens for itself what the workspace's does too",
      { open: true, loses: false, openAfter: true },
      { methods: READS },
      {},
    ],
    [
      "the workspace's opens writes to one that opens reads itself",
      { open: true, loses: false, openAfter: true },
      {},
      { methods: READS },
    ],
    [
      "the same, and it goes with every request that is open",
      { open: true, loses: true, openAfter: true },
      {},
      { ...FOLLOWS, opensHosts: true },
    ],
  ])(
    "[보안] the lists count the requests an agent's own key goes with, as each is answered before and after the workspace's is deleted: %s",
    async (_, { open, loses, openAfter }, shared, own, given) => {
      const id = await theirs(shared);
      const kept = await mine(own);
      await given?.();
      const listedOpen = async () =>
        (await listedFor()).get(kept)?.hosts[0]?.open;
      const { connections } = await listApiConnections(db, world.workspaceId);
      const said = {
        open: await listedOpen(),
        loses: connections[0]?.replaced_by[0]?.closes_on_delete.length === 1,
      };
      const before = await sentWith(kept);
      await remove(id);
      const after = await sentWith(kept);
      const really = {
        open: before.length > 0,
        loses: before.some((request) => !after.includes(request)),
        openAfter: after.length > 0,
      };
      expect({ ...said, openAfter: await listedOpen() }).toEqual({
        open,
        loses,
        openAfter,
      });
      expect(really).toEqual({ open, loses, openAfter });
    },
  );

  /** What the workspace's list says of a connection's address, agents by id. */
  const sharedAt = async (
    id: string,
    routes?: CredentialRoutes,
  ): Promise<{
    closes?: boolean | undefined;
    stays?: string[] | undefined;
    unused?: boolean | undefined;
    toNew?: boolean | undefined;
    unusedFor?: string[] | undefined;
  }> => {
    const { connections } = await listApiConnections(
      db,
      world.workspaceId,
      routes,
    );
    const host = connections.find((one) => one.id === id)?.hosts[0];
    return {
      closes: host?.closes_on_delete,
      stays: host?.stays_open_to?.map(({ agent_id }) => agent_id),
      unused: host?.unused,
      toNew: host?.closes_to_new_agents,
      unusedFor: host?.unused_for?.map(({ agent_id }) => agent_id),
    };
  };
  const setAgent = (
    id: string,
    set: Partial<typeof schema.agents.$inferInsert>,
  ) => db.update(agents).set(set).where(eq(agents.id, id));

  test.each<[string, () => Promise<unknown>]>([
    ["an allowed address", () => place(world.agentId, HOST, "allow")],
    ["another connection", () => mine({ env: "OTHER_KEY" })],
    ["public web read", () => setAgent(world.agentId, { publicWebRead: true })],
  ])(
    "[보안] the workspace's list says a delete closes an address only when it does to every agent, and else names those it stays open to: %s",
    async (_, given) => {
      const id = await theirs();
      expect(await sharedAt(id)).toEqual({ closes: true });
      await given();
      expect(await sharedAt(id)).toEqual({
        closes: false,
        stays: [world.agentId],
      });
      // One that is shut out itself is not among them.
      await place(world.agentId, HOST, "block");
      expect(await sharedAt(id)).toEqual({ closes: true });
      await place(null, HOST, "allow");
      expect(await sharedAt(id)).toEqual({ closes: false });
    },
  );

  test("[보안] an agent's own that opens nothing is not open where one of another name opens the address", async () => {
    const own = await mine({ opensHosts: false });
    const other = await theirs({ env: "OTHER_KEY" });
    const open = async () => {
      const at = await listedFor();
      return [own, other].map((id) => at.get(id)?.hosts[0]?.open);
    };
    expect(await open()).toEqual([false, true]);
    await place(world.agentId, HOST, "allow");
    expect(await open()).toEqual([true, true]);
  });

  const GITHUB = "api.github.com";
  const SERVER = "ghe.example.invalid";
  /** A repository on an Enterprise Server with an App of its own there. */
  const serverRepository = () =>
    db.insert(catalogRepositories).values({
      id: randomUUID(),
      owner: "acme",
      name: "app",
      url: `https://${SERVER}/acme/app.git`,
      branch: "main",
      authKind: "github_app_explicit",
      auth: {
        kind: "github_app",
        api_base: `https://${SERVER}/api/v3`,
        stored: "repository:enterprise",
      },
      credentialSource: "stored",
      source: "seed",
      network: "private",
    });

  test.each([
    ["GitHub's API, with GitHub on", GITHUB, true],
    ["GitHub's API, with GitHub off", GITHUB, false],
    ["an Enterprise Server's API, with GitHub on", SERVER, true],
    ["an Enterprise Server's API, with GitHub off", SERVER, false],
  ])(
    "[보안] both lists say of a GitHub API what the proxy answers after a delete, and that its key is never attached on a server's: %s",
    async (_, host, on) => {
      await serverRepository();
      await setAgent(world.agentId, { githubEnabled: on });
      await setAgent(world.other, { githubEnabled: false });
      const taken = on && host === SERVER;
      for (const agentId of [world.agentId, null]) {
        const id = await connection(agentId, { env, host });
        const at = (await listedFor()).get(id)?.hosts[0];
        const shared = agentId === null ? await sharedAt(id) : undefined;
        const before = await find(host);
        await remove(id);
        const after = await find(host);
        expect(at).toEqual({
          host,
          port: 443,
          open: !taken,
          closes_on_delete: !on,
          ...(taken ? { unused: true } : {}),
        });
        expect([before.outcome, after.outcome]).toEqual([
          "listed",
          on ? "listed" : "unlisted",
        ]);
        // The other agent, with GitHub off, is shut out all the same.
        if (agentId === null)
          expect(shared).toEqual(
            on
              ? {
                  closes: false,
                  stays: [world.agentId],
                  ...(taken ? { unusedFor: [world.agentId] } : {}),
                }
              : { closes: true },
          );
      }
    },
  );

  test("[보안] a delete is not said to close GitHub's API where every agent has GitHub on", async () => {
    const id = await connection(null, { env, host: GITHUB });
    // One made later has GitHub on too.
    expect(await sharedAt(id)).toEqual({ closes: false });
    await setAgent(world.other, { githubEnabled: false });
    expect(await sharedAt(id)).toEqual({
      closes: false,
      stays: [world.agentId],
    });
    // An archived one starts no session.
    await setAgent(world.agentId, { status: "archived" });
    expect(await sharedAt(id)).toEqual({ closes: true });
  });

  test("[보안] with no agent yet, a delete is said to close what it closes to the first one made", async () => {
    const github = await connection(null, { env, host: GITHUB });
    const id = await theirs({ env: "OTHER_KEY" });
    await setAgent(world.agentId, { status: "archived" });
    await setAgent(world.other, { status: "archived" });
    expect(await sharedAt(github)).toEqual({ closes: false });
    expect(await sharedAt(id)).toEqual({ closes: true });
  });

  test("[보안] a delete is said to close an address to agents made later alone where each there is allows it for itself", async () => {
    const id = await theirs();
    await place(world.agentId, HOST, "allow");
    await place(world.other, HOST, "allow");
    expect(await sharedAt(id)).toEqual({ closes: false, toNew: true });
  });

  test.each([
    ["at another address", { host: AGENT_HOST, opensHosts: false }],
    ["with no key", { opensHosts: false, keyed: false }],
  ])(
    "[보안] a delete is said to close an address to the agent that replaces the other secret open there: %s",
    async (_, own) => {
      const id = await theirs();
      await theirs({ env: "OTHER_KEY" });
      expect(await sharedAt(id)).toEqual({ closes: false });
      await mine({ env: "OTHER_KEY", ...own });
      expect(await sharedAt(id)).toEqual({
        closes: false,
        stays: [world.other],
      });
      await setAgent(world.other, { status: "archived" });
      expect(await sharedAt(id)).toEqual({ closes: true });
      expect((await find(HOST)).outcome).toBe("listed");
      await remove(id);
      expect((await find(HOST)).outcome).toBe("unlisted");
    },
  );

  test("[보안] the workspace's list says a key at an Enterprise Server's API is not used once every agent works with GitHub, and else for whom", async () => {
    await serverRepository();
    const id = await connection(null, { env, host: SERVER });
    const said = async (): ReturnType<typeof sharedAt> => {
      const { unused, unusedFor } = await sharedAt(id);
      return { unused, unusedFor };
    };
    const { agentId, other } = world;
    await setAgent(agentId, { githubEnabled: true });
    await setAgent(other, { githubEnabled: true });
    expect(await said()).toEqual({ unused: true });
    await setAgent(other, { githubEnabled: false });
    expect(await said()).toEqual({ unusedFor: [agentId] });
    // An archived one sends nothing.
    await setAgent(other, { status: "archived" });
    expect(await said()).toEqual({ unused: true });
    await setAgent(other, { status: "active" });
    await setAgent(agentId, { githubEnabled: false });
    expect(await said()).toEqual({});
  });

  test("neither list reads the database more often for more secrets, addresses or agents", async () => {
    const { workspaceId, agentId } = world;
    await serverRepository();
    let queries = 0;
    const counted = drizzle(client, {
      schema,
      logger: {
        logQuery: () => {
          queries += 1;
        },
      },
    }) as unknown as Database;
    const reads = async () => {
      queries = 0;
      const { connections } = await listApiConnections(counted, workspaceId);
      const forWorkspace = queries;
      queries = 0;
      await listAgentApiConnections(counted, { workspaceId, agentId });
      return { size: connections.length, forWorkspace, forAgent: queries };
    };
    const managingTeamId = await fixtureTeam(db, workspaceId);
    /** One more of everything the lists look at. */
    const grow = async (at: number) => {
      const host = `api${at}.many.invalid`;
      const of = parseAgentId(
        await fixtureAgent(db, {
          id: randomUUID(),
          workspaceId,
          managingTeamId,
          slug: `many-${at}`,
          name: `many ${at}`,
          publicWebRead: at % 3 === 0,
          githubEnabled: at % 2 === 0,
        }),
      );
      await connection(null, { env: `MANY_${at}`, host });
      await connection(null, { env: `SERVER_${at}`, host: SERVER });
      await connection(of, { env: `MANY_${at}`, host, opensHosts: false });
      await connection(agentId, { env: `MANY_${at}`, host: AGENT_HOST });
      await place(of, "api0.many.invalid", "allow", 443);
    };
    // Three hold one agent of each kind, so every question is asked already.
    for (let at = 0; at < 3; at += 1) await grow(at);
    const small = await reads();
    for (let at = 3; at < 12; at += 1) await grow(at);
    const large = await reads();
    expect([small.size, large.size]).toEqual([6, 24]);
    expect(large).toEqual({ ...small, size: 24 });
  }, 60_000);

  const ROUTED: CredentialRoutes = {
    routed: (host, port) => host === HOST && port === 443,
    modelEndpoint: () => false,
  };
  const MODEL = { ...ROUTED, modelEndpoint: ROUTED.routed };

  test("[보안] an address Werft's own credentials go to opens to no connection's key, but a model connection's once it is allowed", async () => {
    const id = await theirs();
    const told = async (routes: CredentialRoutes) => {
      const { workspaceId, agentId } = world;
      const list = await listAgentApiConnections(
        db,
        { workspaceId, agentId },
        routes,
      );
      const { open, unused, closes_on_delete } =
        list?.connections.find((one) => one.id === id)?.hosts[0] ?? {};
      return [open, unused, closes_on_delete];
    };
    expect(await told(ROUTED)).toEqual([false, true, false]);
    expect(await told(MODEL)).toEqual([false, undefined, false]);
    expect(await sharedAt(id, ROUTED)).toEqual({
      closes: false,
      unused: true,
    });
    await place(null, "*.workspace.invalid", "allow");
    expect(await told(MODEL)).toEqual([false, undefined, false]);
    await place(null, HOST, "allow");
    expect(await told(ROUTED)).toEqual([false, true, false]);
    expect(await told(MODEL)).toEqual([true, undefined, false]);
  });

  test("[보안] a connection to an address Werft's own credentials go to is refused, and nothing is kept", async () => {
    await serverRepository();
    const admin = await person(db, world.workspaceId, "admin");
    const register = async (
      host: string,
      routes: CredentialRoutes,
      agentId: string | null,
    ) => {
      const made = await createPostgresApiConnectionStore(
        db,
        secret,
        async () => routes,
      ).create(
        admin,
        agentId,
        {
          name: randomUUID(),
          hosts: [{ host: "api.free.invalid" }, { host }],
          fields: [
            {
              field_no: 1,
              env_name: `KEY_${randomBytes(4).toString("hex").toUpperCase()}`,
              placement: "bearer",
            },
          ],
        },
        { methods: null, pathPatterns: [], followsAllowed: false },
      );
      return "refused" in made ? made.refused : "saved";
    };
    const refused = "credential_route_host";
    for (const agentId of [null, world.agentId]) {
      expect(await register(HOST, ROUTED, agentId)).toBe(refused);
      expect(await register(HOST, MODEL, agentId)).toBe(refused);
      expect(await register(SERVER, ROUTED, agentId)).toBe(refused);
    }
    expect(await db.select().from(schema.apiConnections)).toEqual([]);
    expect(await register(GITHUB, ROUTED, world.agentId)).toBe("saved");
    // What one agent is allowed is not everyone's.
    await place(world.agentId, HOST, "allow");
    expect(await register(HOST, MODEL, null)).toBe(refused);
    expect(await register(HOST, MODEL, world.agentId)).toBe("saved");
    expect(await register(HOST, ROUTED, world.agentId)).toBe(refused);
  });

  test("deleting an agent's connections takes its own and no other", async () => {
    const { agentId, other, workspaceId } = world;
    const host = WORKSPACE_HOST;
    const shared = await connection(null, { env: "SHARED_KEY", host });
    await connection(agentId, { env: "MINE_KEY", host });
    const theirs = await connection(other, { env: "THEIRS_KEY", host });
    await db.transaction((tx) =>
      dropAgentApiConnections(tx, workspaceId, agentId),
    );
    const left = await db.execute(
      sql`SELECT id FROM api_connections ORDER BY id`,
    );
    expect(rowsOf<{ id: string }>(left).map((row) => row.id)).toEqual(
      [shared, theirs].sort(),
    );
    const values = await db.execute(
      sql`SELECT count(*)::int AS held FROM secret_values`,
    );
    expect(rowsOf(values)).toEqual([{ held: 2 }]);
  });

  test("each listed connection is dated by its own level's key, and only a replaced one is marked", async () => {
    const { agentId, workspaceId } = world;
    const host = WORKSPACE_HOST;
    const ids = [
      await connection(null, { env: "FIRST_KEY", host }),
      await connection(null, { env: "SECOND_KEY", host }),
      await connection(agentId, { env: "THIRD_KEY", host }),
      await connection(agentId, { env: "FOURTH_KEY", host }),
    ];
    const at = (n: number) => `2026-01-0${n + 1}T00:00:00.000Z`;
    for (const [n, id] of ids.entries()) {
      await db
        .update(apiConnectionKeys)
        .set({ setAt: new Date(at(n)) })
        .where(eq(apiConnectionKeys.connectionId, id));
    }
    const forAgent = await listAgentApiConnections(db, {
      workspaceId,
      agentId,
    });
    const listedAs = new Map(
      forAgent?.connections.map((c) => [c.id, [c.updated_at, c.overridden]]),
    );
    expect(ids.map((id) => listedAs.get(id))).toEqual(
      ids.map((_, n) => [at(n), false]),
    );
  });

  test("the lists name each level, the replaced connections and the last use of a key, never a value", async () => {
    const { agentId, other, workspaceId, sessionId, attemptId } = world;
    const env = "SERVICE_KEY";
    const shared = await connection(null, { env, host: WORKSPACE_HOST });
    const mine = await connection(agentId, {
      env,
      host: AGENT_HOST,
      opensHosts: false,
    });
    await connection(other, { env: "THEIRS_KEY", host: AGENT_HOST });
    // Only the rows' own columns matter here, not what they point at.
    await client.exec("SET session_replication_role = replica");
    const request = (
      keySubject: string | null,
      at: string | Date,
      by: string = agentId,
    ) => ({
      id: randomUUID(),
      workspaceId,
      agentId: by,
      sessionId,
      attemptId,
      connectionId: shared,
      keySubject,
      keyVersion: keySubject === null ? null : 1,
      method: "GET",
      host: WORKSPACE_HOST,
      port: 443,
      path: "/",
      allowedAt: new Date(at),
    });
    await db.insert(egressRequests).values([
      request("workspace", "2026-12-01T00:00:00.000Z"),
      request("workspace", "2026-12-02T00:00:00.000Z"),
      request(null, "2026-12-03T00:00:00.000Z"),
      // The other agent's: the workspace's list counts it, this agent's does not.
      request("workspace", "2026-12-02T23:59:59.000Z", other),
      request("workspace", new Date(), other),
      // One in the App's name: no connection's use.
      {
        ...request(null, "2026-12-04T00:00:00.000Z"),
        connectionId: null,
        identity: "github_app" as const,
      },
    ]);

    const workspace = await listApiConnections(db, workspaceId);
    expect(workspace.connections).toEqual([
      expect.objectContaining({
        id: shared,
        hosts: [{ host: WORKSPACE_HOST, port: 443, closes_on_delete: true }],
        fields: [
          {
            field_no: 1,
            env_name: env,
            env_name_usable: true,
            placement: "bearer",
            param_name: null,
          },
        ],
        opens_hosts: true,
        has_key: true,
        last_used_on: new Date().toISOString().slice(0, 10),
        used_by: [{ agent_id: other, name: "other" }],
        replaced_by: [
          {
            agent_id: agentId,
            name: expect.any(String),
            closes_on_delete: [],
          },
        ],
        updated_by: world.admin,
        updated_by_name: expect.any(String),
      }),
    ]);
    const forAgent = await listAgentApiConnections(db, {
      workspaceId,
      agentId,
    });
    if (!forAgent) throw new Error("the agent is the workspace's");
    expect(
      forAgent.connections.map(({ id, level, overridden, last_used_on }) => ({
        id,
        level,
        overridden,
        last_used_on,
      })),
    ).toEqual(
      expect.arrayContaining([
        {
          id: shared,
          level: "workspace",
          overridden: true,
          last_used_on: "2026-12-02",
        },
        { id: mine, level: "agent", overridden: false, last_used_on: null },
      ]),
    );
    expect(forAgent.connections).toHaveLength(2);
    expect(JSON.stringify([workspace, forAgent])).not.toContain(
      "not-a-real-key",
    );
    // Stored before its name was blocked: the list says so.
    await db
      .update(apiConnectionFields)
      .set({ envName: "PYTHONHOME" })
      .where(eq(apiConnectionFields.connectionId, shared));
    const blocked = await listApiConnections(db, workspaceId);
    expect(blocked.connections[0]?.fields).toMatchObject([
      { env_name: "PYTHONHOME", env_name_usable: false },
    ]);
  });
});
