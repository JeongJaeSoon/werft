import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
  SESSION_SCOPE_VALUES,
  type UpdateApiConnectionRequest,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createApiConnectionService,
  createAuthorizationPolicy,
  SecretKey,
} from "@werft-ai/platform";
import { ENTRY_METHODS } from "@werft-ai/system/entry-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
import { createPostgresTeamStore } from "../../access-control/member-teams.ts";
import { createPostgresAgentStore } from "../../index.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentAdminTeams,
  agentApiConnections,
  agents,
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
  egressRequests,
  memberships,
  receipts,
  secretValues,
  workspaces,
} from "../../schema.ts";
import { readSecretInTx } from "../../secrets/index.ts";
import { rowsOf } from "../../statement-rows.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { cameToItsTeam, fixtureTeam } from "../../testing/fixture-team.ts";
import {
  acting,
  idOf,
  joinTeam,
  newTeam,
  person,
} from "../../testing/people.ts";
import {
  type ApiConnectionField,
  type ApiConnectionSubject,
  type CreateApiConnectionInput,
  createApiConnection,
  deleteApiConnection,
  dropAgentApiConnections,
  dropApiConnectionKeysOf,
  putApiConnectionKey,
  readApiConnectionKey,
} from "./api-connections.ts";
import { createPostgresApiConnectionStore } from "./store.ts";

/** A value no fixture holds, with characters base64 and percent-encoding change. */
const fakeKey = () => `${randomBytes(24).toString("base64")}+/=`;

/**
 * The constraint that refused the write, "not null" for an empty column
 * (Postgres names those constraints in some versions only), or "accepted".
 */
async function refusedBy(write: Promise<unknown>): Promise<string> {
  try {
    await write;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string; code?: string } })
      .cause;
    if (cause?.code === "23502") return "not null";
    return cause?.constraint ?? String(error);
  }
  return "accepted";
}

/** Each case's label with what the database said to its write. */
async function verdicts(
  cases: readonly (readonly [string, () => Promise<unknown>, string])[],
): Promise<[string, string][]> {
  const said: [string, string][] = [];
  for (const [label, write] of cases) {
    said.push([label, await refusedBy(write())]);
  }
  return said;
}

const expected = (
  cases: readonly (readonly [string, () => Promise<unknown>, string])[],
): [string, string][] => cases.map(([label, , want]) => [label, want]);

const WORKSPACE: ApiConnectionSubject = { kind: "workspace" };
const agentOf = (id: string): ApiConnectionSubject => ({
  kind: "agent",
  agentId: parseAgentId(id),
});

const field = (fieldNo: number, envName: string): ApiConnectionField => ({
  fieldNo,
  envName,
  placement: fieldNo === 1 ? "header" : "query",
  paramName: fieldNo === 1 ? "dd-api-key" : "application_key",
  fakePrefix: "",
  fakeLength: null,
});

const envName = () => `DD_${randomBytes(6).toString("hex").toUpperCase()}_KEY`;

describe("API connections as stored", () => {
  let client: PGlite;
  let db: Database;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function world() {
    const id = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
    const ws = parseWorkspaceId(id);
    const admin = await person(db, ws, "owner");
    return { ws, admin };
  }

  async function agent(ws: WorkspaceId, admin: Caller): Promise<string> {
    return fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: ws,
        managingTeamId: await fixtureTeam(db, ws),
        slug: `agent-${randomUUID().slice(0, 8)}`,
        name: "agent",
      },
      { userId: idOf(admin) },
    );
  }

  const management = () =>
    createApiConnectionService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
      }),
      store: createPostgresApiConnectionStore(db, key),
    });
  /** The rules listed now, as a change of them says it read them. */
  const rulesRead = async (by: Caller, id: string) => {
    const { connections } = await management().list(by);
    const listed = connections.find((one) => one.id === id);
    return {
      methods: listed?.methods ?? null,
      path_patterns: listed?.path_patterns ?? [],
      follows_allowed: listed?.follows_allowed ?? false,
    };
  };
  /** Changes the rules as the console does: on those it lists. */
  const change = async (
    by: Caller,
    id: string,
    rules: Pick<UpdateApiConnectionRequest, "methods" | "path_patterns">,
  ) =>
    management().update(by, id, {
      ...rules,
      expected_rules: await rulesRead(by, id),
    });
  const registration = () => ({
    name: "Test API",
    hosts: [{ host: "api.example.invalid" }],
    fields: [
      {
        placement: "bearer" as const,
        field_no: 1,
        env_name: envName(),
        fake_prefix: "test-",
        fake_length: 19,
      },
    ],
  });

  test("[보안] a change of the requests a key goes with is an owner's, keeps the key, and is recorded with both sides", async () => {
    const { ws, admin } = await world();
    const api = management();
    const agentId = await agent(ws, admin);
    const { id } = await api.create(admin, null, registration());
    const own = await api.create(admin, agentId, registration());
    const value = fakeKey();
    await api.putKey(admin, null, id, { fields: [{ field_no: 1, value }] });
    const rulesNow = async () => {
      const { connections } = await api.list(admin);
      const { methods, path_patterns, follows_allowed, has_key } =
        connections.find((one) => one.id === id) ?? {};
      return { methods, path_patterns, follows_allowed, kept: has_key };
    };
    const reads = ["GET" as const, "HEAD" as const, "OPTIONS" as const];
    const asSaved = {
      methods: reads,
      path_patterns: [],
      follows_allowed: true,
      kept: true,
    };
    expect(await rulesNow()).toEqual(asSaved);

    const member = await person(db, ws, "member");
    for (const [by, target] of [
      [member, id],
      [admin, own.id],
      [admin, randomUUID()],
    ] as const) {
      await expect(
        api.update(by, target, { methods: ["POST"] }),
      ).rejects.toMatchObject({
        code: by === member ? "FORBIDDEN" : "NOT_FOUND",
      });
    }
    // The same as saved writes nothing.
    await api.update(admin, id, { methods: null });
    await change(admin, id, { methods: ["POST"], path_patterns: ["^/v"] });
    expect(await rulesNow()).toEqual({
      methods: ["POST"],
      path_patterns: ["^/v"],
      follows_allowed: false,
      kept: true,
    });
    // What is left out stays: the paths, then the methods.
    await change(admin, id, { methods: [...ENTRY_METHODS] });
    expect(await rulesNow()).toEqual({
      methods: null,
      path_patterns: ["^/v"],
      follows_allowed: false,
      kept: true,
    });
    await change(admin, id, { path_patterns: [] });
    expect(await rulesNow()).toEqual({
      methods: null,
      path_patterns: [],
      follows_allowed: false,
      kept: true,
    });
    await change(admin, id, { methods: null });
    expect(await rulesNow()).toEqual(asSaved);
    // Held to paths again, it no longer goes as its address is allowed.
    await change(admin, id, { path_patterns: ["^/v"] });
    expect(await rulesNow()).toEqual({
      ...asSaved,
      path_patterns: ["^/v"],
      follows_allowed: false,
    });

    const audit = await db
      .select({ result: receipts.result, actor: receipts.actor })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          eq(receipts.operation, "update_api_connection"),
        ),
      )
      .orderBy(receipts.createdAt);
    expect(audit).toHaveLength(5);
    // The third save changed the paths alone, and its receipt says no more.
    expect(audit[2]?.result).toEqual({
      connection_id: id,
      name: "Test API",
      hosts: [{ host: "api.example.invalid", port: 443 }],
      path_patterns: [],
      path_patterns_before: ["^/v"],
    });
    expect(JSON.stringify(audit[0]?.actor)).toContain(idOf(admin));
    expect(audit[0]).toMatchObject({
      result: {
        connection_id: id,
        name: "Test API",
        hosts: [{ host: "api.example.invalid", port: 443 }],
        methods: ["POST"],
        methods_before: reads,
        path_patterns: ["^/v"],
        path_patterns_before: [],
        follows_allowed: false,
        follows_allowed_before: true,
      },
    });
    expect(JSON.stringify(audit).includes(value)).toBe(false);
  });

  test("[보안] a change of the requests a key goes with, made on others than it goes with now, is refused and changes nothing", async () => {
    const { admin } = await world();
    const other = await person(db, admin.ownerId, "owner");
    const api = management();
    const { id } = await api.create(admin, null, registration());
    const began = await rulesRead(admin, id);
    await change(other, id, { path_patterns: ["^/v1/"] });
    const now = await rulesRead(admin, id);
    for (const body of [
      { methods: ["POST" as const], expected_rules: began },
      { path_patterns: ["^/v2/"], expected_rules: began },
      // One that does not say is taken only as what is stored.
      { methods: ["POST" as const] },
      { path_patterns: [] },
    ]) {
      await expect(api.update(admin, id, body)).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code: "settings_changed" },
      });
    }
    await api.update(admin, id, { path_patterns: ["^/v1/"] });
    expect(await rulesRead(admin, id)).toEqual(now);
    await change(admin, id, { methods: ["POST"] });
    expect(await rulesRead(admin, id)).toEqual({ ...now, methods: ["POST"] });
  });

  test("a change of the requests a key goes with moves on when the connection last changed and by whom, until its key is saved again", async () => {
    const { ws, admin } = await world();
    const other = await person(db, ws, "owner");
    const api = management();
    const { id } = await api.create(admin, null, registration());
    const save = () =>
      api.putKey(admin, null, id, {
        fields: [{ field_no: 1, value: fakeKey() }],
      });
    const last = async () => {
      const { connections } = await api.list(admin);
      const found = connections.find((one) => one.id === id);
      if (found === undefined) throw new Error("the connection is not listed");
      return { at: Date.parse(found.updated_at), by: found.updated_by };
    };
    await save();
    const saved = await last();
    expect(saved.by).toBe(idOf(admin));
    // The same as saved changes nothing.
    await api.update(other, id, { methods: null });
    expect(await last()).toEqual(saved);

    await Bun.sleep(2);
    await change(other, id, { methods: ["POST"] });
    const changed = await last();
    expect(changed.by).toBe(idOf(other));
    expect(changed.at).toBeGreaterThan(saved.at);

    await Bun.sleep(2);
    await save();
    const again = await last();
    expect(again.by).toBe(idOf(admin));
    expect(again.at).toBeGreaterThan(changed.at);
  });

  test("[보안] a change is recorded with its level, name and addresses and no character of the value", async () => {
    const { ws, admin } = await world();
    const api = management();
    const agentId = await agent(ws, admin);
    const { id } = await api.create(admin, null, registration());
    const own = await api.create(admin, agentId, registration());
    const value = fakeKey();
    const request = { fields: [{ field_no: 1, value }] };
    expect(await api.putKey(admin, null, id, request)).toEqual({ version: 1 });
    expect(await api.putKey(admin, agentId, own.id, request)).toEqual({
      version: 1,
    });
    const listed = JSON.stringify([
      await api.list(admin),
      await api.listForAgent(admin, agentId),
    ]);
    expect(await api.remove(admin, agentId, own.id)).toEqual({ id: own.id });

    const audit = await db
      .select({ operation: receipts.operation, result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, ws),
          inArray(receipts.operation, [
            "create_api_connection",
            "set_api_connection_key",
            "delete_api_connection",
          ]),
        ),
      );
    const serialized = JSON.stringify(audit) + listed;
    for (const secret of [
      value,
      value.slice(-4),
      Buffer.from(value).toString("base64"),
      encodeURIComponent(value),
    ]) {
      expect(serialized.includes(secret)).toBe(false);
    }
    const named = {
      name: "Test API",
      hosts: [{ host: "api.example.invalid", port: 443 }],
    };
    expect(audit).toHaveLength(5);
    expect(audit).toContainEqual({
      operation: "create_api_connection",
      result: { connection_id: id, ...named },
    });
    expect(audit).toContainEqual({
      operation: "set_api_connection_key",
      result: {
        connection_id: own.id,
        agent_id: agentId,
        ...named,
        version: 1,
      },
    });
    expect(audit).toContainEqual({
      operation: "delete_api_connection",
      result: { connection_id: own.id, agent_id: agentId, ...named },
    });
  });

  test("[보안] a connection and its key are saved together, or neither is", async () => {
    const { ws, admin } = await world();
    const agentId = await agent(ws, admin);
    const value = fakeKey();
    const keyed = () => {
      const { fields, ...rest } = registration();
      return { ...rest, fields: fields.map((one) => ({ ...one, value })) };
    };
    const written = async () =>
      (
        await db
          .select({ operation: receipts.operation, result: receipts.result })
          .from(receipts)
          .where(eq(receipts.ownerId, ws))
      ).filter(({ operation }) => operation.includes("api_connection"));
    for (const [level, subject] of [
      [null, WORKSPACE],
      [agentId, agentOf(agentId)],
    ] as const) {
      const { id } = await management().create(admin, level, keyed());
      const saved = await readApiConnectionKey(db, key, ws, id, subject);
      expect(saved?.version).toBe(1);
      expect(saved?.values.get(1) === value).toBe(true);
    }
    const audit = await written();
    expect(audit.map(({ operation }) => operation).sort()).toEqual([
      "create_api_connection",
      "create_api_connection",
      "set_api_connection_key",
      "set_api_connection_key",
    ]);
    expect(JSON.stringify(audit).includes(value.slice(-4))).toBe(false);

    const { fields, ...rest } = keyed();
    const withoutStore = createApiConnectionService({
      authorization: createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        agents: createDatabaseAgentAuthority(db),
      }),
      store: createPostgresApiConnectionStore(db, null),
    });
    for (const [write, refusal] of [
      // One field without a value.
      [
        () =>
          management().create(admin, agentId, {
            ...rest,
            name: "Half",
            fields: [
              ...fields,
              { placement: "bearer", field_no: 2, env_name: envName() },
            ],
          }),
        { details: { reason_code: "fields_mismatch" } },
      ],
      // A value the sealing refuses, past the contract.
      [
        () =>
          management().create(admin, agentId, {
            ...rest,
            name: "Short",
            fields: fields.map((one) => ({ ...one, value: "short" })),
          }),
        {},
      ],
      [
        () =>
          withoutStore.create(admin, agentId, { ...rest, name: "Off", fields }),
        { code: "BACKEND_UNAVAILABLE" },
      ],
    ] as const) {
      await expect(write()).rejects.toMatchObject(refusal);
    }
    expect(
      (await management().listForAgent(admin, agentId)).connections,
    ).toHaveLength(2);
    expect(await written()).toHaveLength(4);
  });

  test("a key that does not fit its connection is refused by reason", async () => {
    const { admin } = await world();
    const api = management();
    const { id } = await api.create(admin, null, registration());
    const put = (field_no: number, value: string) =>
      api.putKey(admin, null, id, { fields: [{ field_no, value }] });
    for (const [write, reason_code] of [
      [() => put(2, fakeKey()), "fields_mismatch"],
      [() => put(1, ""), "invalid_value"],
    ] as const) {
      await expect(write()).rejects.toMatchObject({
        code: "BAD_REQUEST",
        details: { reason_code },
      });
    }
  });

  test("stores a header field's parameter name and a bearer field's as none", async () => {
    const { admin } = await world();
    const api = management();
    const request = registration();
    const { id } = await api.create(admin, null, {
      ...request,
      fields: [
        ...request.fields,
        {
          placement: "header" as const,
          field_no: 2,
          env_name: envName(),
          param_name: "x-api-token",
        },
      ],
    });
    const stored = await db
      .select({
        fieldNo: apiConnectionFields.fieldNo,
        paramName: apiConnectionFields.paramName,
      })
      .from(apiConnectionFields)
      .where(eq(apiConnectionFields.connectionId, id))
      .orderBy(apiConnectionFields.fieldNo);
    expect(stored).toEqual([
      { fieldNo: 1, paramName: null },
      { fieldNo: 2, paramName: "x-api-token" },
    ]);
  });

  test("asks the policy for the level's right before every write", async () => {
    const { ws, admin } = await world();
    const policy = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    });
    const asked: string[] = [];
    const api = createApiConnectionService({
      authorization: {
        ...policy,
        authorize: (request, options) => {
          asked.push(`${request.action} ${request.resource.kind}`);
          return policy.authorize(request, options);
        },
      },
      store: createPostgresApiConnectionStore(db, key),
    });
    const agentId = await agent(ws, admin);
    for (const level of [null, agentId]) {
      const { id } = await api.create(admin, level, registration());
      await api.putKey(admin, level, id, {
        fields: [{ field_no: 1, value: fakeKey() }],
      });
      await api.remove(admin, level, id);
    }
    expect(asked).toEqual([
      ...Array(3).fill("api_connection.manage workspace"),
      ...Array(3).fill("agent.manage agent"),
    ]);
  });

  test("[보안] only workspace owners change workspace connections, and only an agent's administrators and they change the agent's", async () => {
    const { ws, admin } = await world();
    const api = management();
    const { id } = await api.create(admin, null, registration());
    const adminOfAgent = await person(db, ws, "member");
    const managingTeamId = await newTeam(db, admin);
    await joinTeam(db, admin, managingTeamId, adminOfAgent, "manager");
    const agentId = await fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: ws,
        managingTeamId,
        slug: "managed",
        name: "Managed",
      },
      { userId: idOf(admin) },
    );
    const member = await person(db, ws, "member");
    const namedAdmin = await person(db, ws, "member");
    await fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: ws,
        managingTeamId,
        slug: "named",
        name: "Named",
      },
      { userId: idOf(namedAdmin) },
    );
    const apiKey = callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: ws,
        workspace_id: ws,
        scopes: [...SESSION_SCOPE_VALUES],
      },
      { kind: "api" },
      randomUUID(),
    );
    const own = await api.create(admin, agentId, registration());
    const request = { fields: [{ field_no: 1, value: fakeKey() }] };
    const refused = { code: "FORBIDDEN" };
    const writes = (denied: Caller, level: string | null, held: string) => [
      () => api.create(denied, level, registration()),
      () => api.putKey(denied, level, held, request),
      () => api.remove(denied, level, held),
    ];
    for (const denied of [adminOfAgent, namedAdmin, member, apiKey]) {
      for (const write of writes(denied, null, id)) {
        await expect(write()).rejects.toMatchObject(refused);
      }
    }
    // `namedAdmin` administers the other agent only.
    for (const denied of [namedAdmin, member, apiKey]) {
      for (const write of writes(denied, agentId, own.id)) {
        await expect(write()).rejects.toMatchObject(refused);
      }
    }
    // Their right over one agent reaches no workspace connection through it.
    const absent = { code: "NOT_FOUND" };
    await expect(
      api.putKey(adminOfAgent, agentId, id, request),
    ).rejects.toMatchObject(absent);
    await expect(api.remove(adminOfAgent, agentId, id)).rejects.toMatchObject(
      absent,
    );
    expect(await api.putKey(adminOfAgent, agentId, own.id, request)).toEqual({
      version: 1,
    });
    // Opening an address stays a workspace owner's, at either level.
    const theirs = await api.create(adminOfAgent, agentId, {
      ...registration(),
      name: "Theirs",
    });
    const opens = async (connectionId: string) => {
      const [row] = await db
        .select({ opensHosts: apiConnections.opensHosts })
        .from(apiConnections)
        .where(eq(apiConnections.id, connectionId));
      return row?.opensHosts;
    };
    expect([await opens(own.id), await opens(theirs.id)]).toEqual([
      true,
      false,
    ]);
    // Who saved a key last decides nothing: the row's own state does.
    await api.putKey(adminOfAgent, agentId, own.id, request);
    await api.putKey(admin, agentId, theirs.id, request);
    expect([await opens(own.id), await opens(theirs.id)]).toEqual([
      true,
      false,
    ]);
    // The agent's manager reads what their agent uses, the workspace's
    // included; nobody else without the right reads any of it.
    const read = await api.listForAgent(adminOfAgent, agentId);
    expect(read.connections.map((c) => c.id).sort()).toEqual(
      [id, own.id, theirs.id].sort(),
    );
    for (const denied of [namedAdmin, member, apiKey]) {
      await expect(api.listForAgent(denied, agentId)).rejects.toMatchObject(
        refused,
      );
    }
    await expect(api.list(adminOfAgent)).rejects.toMatchObject(refused);
    // A team keeps a lead, so someone else takes over first.
    await joinTeam(
      db,
      admin,
      managingTeamId,
      await person(db, ws, "member"),
      "manager",
    );
    const removed = await createPostgresTeamStore(db).removeMember({
      actor: acting(admin),
      teamId: managingTeamId,
      userId: idOf(adminOfAgent),
      receiptId: randomUUID(),
    });
    expect(removed.outcome).toBe("removed");
    for (const write of writes(adminOfAgent, agentId, own.id)) {
      await expect(write()).rejects.toMatchObject(refused);
    }
    // The write reads the right again itself, past the policy's decision.
    const store = createPostgresApiConnectionStore(db, key);
    expect(
      await store.create(adminOfAgent, agentId, registration(), {
        methods: null,
        pathPatterns: [],
        followsAllowed: false,
      }),
    ).toEqual({ refused: "outranked" });
  });

  test("[보안] an agent's manager reads no last use of before its present managing team came to it, a workspace owner does", async () => {
    const { ws, admin } = await world();
    const lead = await person(db, ws, "member");
    const managingTeamId = await newTeam(db, admin);
    await joinTeam(db, admin, managingTeamId, lead, "manager");
    const agentId = await fixtureAgent(
      db,
      {
        id: randomUUID(),
        workspaceId: ws,
        managingTeamId,
        slug: "handed-over",
        name: "Handed over",
      },
      { userId: idOf(admin) },
    );
    const api = management();
    const { id } = await api.create(admin, null, registration());
    // Only the row's own columns matter here, not what they point at.
    await client.exec("SET session_replication_role = replica");
    await db.insert(egressRequests).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      sessionId: randomUUID(),
      attemptId: randomUUID(),
      connectionId: id,
      keySubject: "workspace",
      keyVersion: 1,
      method: "GET",
      host: "api.example.invalid",
      port: 443,
      path: "/",
      allowedAt: new Date("2026-12-02T00:00:00.000Z"),
    });
    await client.exec("SET session_replication_role = origin");
    const read = async (reader: Caller) =>
      (await api.listForAgent(reader, agentId)).connections.map(
        ({ last_used_on }) => last_used_on,
      );
    expect([await read(lead), await read(admin)]).toEqual([
      ["2026-12-02"],
      ["2026-12-02"],
    ]);
    await cameToItsTeam(db, agentId, new Date("2026-12-03T00:00:00.000Z"));
    expect([await read(lead), await read(admin)]).toEqual([
      [null],
      ["2026-12-02"],
    ]);
  });

  test("rejects a workspace owner outside a console session for every management write", async () => {
    const { ws, admin } = await world();
    const api = management();
    const agentId = await agent(ws, admin);
    const principal = admin.subject.principal;
    if (!principal) throw new Error("the fixture owner has no principal");
    const outside = callerFor(principal, { kind: "api" }, randomUUID());
    const refused = { code: "FORBIDDEN" };
    const request = { fields: [{ field_no: 1, value: fakeKey() }] };
    for (const level of [null, agentId]) {
      const { id } = await api.create(admin, level, registration());
      for (const call of [
        () => api.create(outside, level, registration()),
        () => api.putKey(outside, level, id, request),
        () => api.remove(outside, level, id),
        () =>
          level === null ? api.list(outside) : api.listForAgent(outside, level),
      ]) {
        await expect(call()).rejects.toMatchObject(refused);
      }
    }
  });

  test("rejects connections and agents of another workspace", async () => {
    const own = await world();
    const other = await world();
    const api = management();
    const { id } = await api.create(own.admin, null, registration());
    const foreignAgent = await agent(other.ws, other.admin);
    const request = { fields: [{ field_no: 1, value: fakeKey() }] };
    for (const call of [
      () => api.putKey(other.admin, null, id, request),
      () => api.remove(other.admin, null, id),
      () => api.create(own.admin, foreignAgent, registration()),
      () => api.listForAgent(own.admin, foreignAgent),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });

  test("rejects a short stand-in and duplicate registration fields or addresses", async () => {
    const { admin } = await world();
    const api = management();
    const request = registration();
    const invalid = (body: typeof request) =>
      expect(api.create(admin, null, body)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    await invalid({
      ...request,
      fields: request.fields.map((field) => ({ ...field, fake_length: 18 })),
    });
    await invalid({
      ...request,
      fields: [...request.fields, ...request.fields],
    });
    await invalid({
      ...request,
      hosts: [...request.hosts, ...request.hosts],
    });
    const { id } = await api.create(admin, null, request);
    const repeated = { field_no: 1, value: fakeKey() };
    await expect(
      api.putKey(admin, null, id, { fields: [repeated, repeated] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  test("rechecks the owner role inside the write transaction", async () => {
    const { ws, admin } = await world();
    await person(db, ws, "owner");
    const actor = idOf(admin);
    const store = createPostgresApiConnectionStore(db, key);
    const rules = { methods: null, pathPatterns: [], followsAllowed: false };
    const made = await store.create(admin, null, registration(), rules);
    if (!("saved" in made)) throw new Error(made.refused);
    const { id } = made.saved;
    const writes = () => [
      store.create(admin, null, registration(), rules),
      store.setRules(
        admin,
        id,
        { ...rules, followsAllowed: true },
        { read: rules },
      ),
      store.putKey(admin, null, id, {
        fields: [{ field_no: 1, value: fakeKey() }],
      }),
      store.remove(admin, null, id),
    ];
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(
        and(eq(memberships.workspaceId, ws), eq(memberships.userId, actor)),
      );
    for (const write of writes()) {
      expect(await write).toEqual({ refused: "outranked" });
    }
    await db
      .delete(memberships)
      .where(
        and(eq(memberships.workspaceId, ws), eq(memberships.userId, actor)),
      );
    for (const write of writes()) {
      expect(await write).toEqual({ refused: "actor_inactive" });
    }
  });

  const inputOf = (
    ws: WorkspaceId,
    input: Partial<Omit<CreateApiConnectionInput, "fields">> & {
      fields?: readonly ApiConnectionField[] | readonly string[];
    } = {},
  ): CreateApiConnectionInput => {
    const id = input.id ?? randomUUID();
    const fields = (input.fields ?? [envName(), envName()]).map((given, at) =>
      typeof given === "string" ? field(at + 1, given) : given,
    );
    return {
      name: `Datadog ${id.slice(0, 8)}`,
      agentId: null,
      opensHosts: true,
      methods: null,
      pathPatterns: [],
      followsAllowed: false,
      createdByUserId: null,
      hosts: [{ host: "api.datadoghq.com", port: 443 }],
      ...input,
      id,
      workspaceId: ws,
      fields,
    };
  };

  const create = (ws: WorkspaceId, input: Parameters<typeof inputOf>[1] = {}) =>
    db.transaction((tx) => createApiConnection(tx, inputOf(ws, input)));

  /**
   * The transaction's reads take rows as they lie, not in an index's order.
   * Sequential scans are turned on too: with every scan off the planner
   * still takes an index, whose `= ANY` scan comes back sorted.
   */
  const withoutIndexes = (tx: Database) =>
    tx.execute(
      sql`SELECT set_config('enable_seqscan', 'on', true), set_config('enable_indexscan', 'off', true), set_config('enable_bitmapscan', 'off', true), set_config('enable_indexonlyscan', 'off', true)`,
    );

  const switchesOf = async (connectionId: string) =>
    (
      await db
        .select({ agentId: agentApiConnections.agentId })
        .from(agentApiConnections)
        .where(eq(agentApiConnections.connectionId, connectionId))
    ).map((row) => row.agentId);

  /** A connection of two fields named `envNames`; returns its id. */
  async function connection(
    ws: WorkspaceId,
    envNames = [envName(), envName()],
  ) {
    const id = randomUUID();
    expect(await create(ws, { id, fields: envNames })).toEqual({
      outcome: "created",
    });
    return id;
  }

  /** A connection of no hosts and no fields. */
  async function bareConnection(ws: WorkspaceId) {
    const id = randomUUID();
    expect(await create(ws, { id, hosts: [], fields: [] })).toEqual({
      outcome: "created",
    });
    return id;
  }

  const attemptPut = (
    ws: WorkspaceId,
    connectionId: string,
    subject: ApiConnectionSubject,
    values: ReadonlyMap<number, string>,
    setByUserId: string | null = null,
  ) =>
    db.transaction((tx) =>
      putApiConnectionKey(tx, key, {
        workspaceId: ws,
        connectionId,
        subject,
        values,
        setByUserId: setByUserId === null ? null : parseUserId(setByUserId),
      }),
    );

  /** Fresh values for fields `fieldNos`. */
  const valuesFor = (...fieldNos: number[]) =>
    new Map(fieldNos.map((fieldNo) => [fieldNo, fakeKey()]));

  async function put(
    ws: WorkspaceId,
    connectionId: string,
    subject: ApiConnectionSubject,
    values = [fakeKey(), fakeKey()],
  ) {
    const result = await db.transaction((tx) =>
      putApiConnectionKey(tx, key, {
        workspaceId: ws,
        connectionId,
        subject,
        values: new Map(values.map((value, at) => [at + 1, value])),
        setByUserId: null,
      }),
    );
    expect(result.outcome).toBe("stored");
    return values;
  }

  const read = (
    ws: WorkspaceId,
    connectionId: string,
    subject: ApiConnectionSubject,
  ) => readApiConnectionKey(db, key, ws, connectionId, subject);

  const valuesOf = async (
    ws: WorkspaceId,
    connectionId: string,
    subject: ApiConnectionSubject,
  ) => {
    const stored = await read(ws, connectionId, subject);
    return stored === null ? null : [...stored.values.values()];
  };

  const subjectsOf = async (connectionId: string) =>
    (
      await db
        .select({ subject: apiConnectionKeys.subject })
        .from(apiConnectionKeys)
        .where(eq(apiConnectionKeys.connectionId, connectionId))
    )
      .map((row) => row.subject)
      .sort();

  const secretOwnersOf = async (connectionId: string): Promise<string[]> =>
    (
      await db
        .select({ ownerRef: secretValues.ownerRef })
        .from(secretValues)
        .where(like(secretValues.ownerRef, `api_connection:${connectionId}:%`))
    )
      .map((row) => row.ownerRef)
      .sort();

  test("each level's key is read for that level only, never another's in its place", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const first = await agent(ws, admin);
    const second = await agent(ws, admin);
    const workspaceKey = await put(ws, conn, WORKSPACE);
    const agentKey = await put(ws, conn, agentOf(first));

    expect(await valuesOf(ws, conn, WORKSPACE)).toEqual(workspaceKey);
    expect(await valuesOf(ws, conn, agentOf(first))).toEqual(agentKey);
    // No key of their own reads as none, not as the workspace's.
    expect(await read(ws, conn, agentOf(second))).toBeNull();
    expect(await subjectsOf(conn)).toEqual([`agent:${first}`, "workspace"]);
  });

  test("a connection id of another workspace reads as null", async () => {
    const owner = await world();
    const outsider = await world();
    const conn = await connection(owner.ws);
    await put(owner.ws, conn, WORKSPACE);

    expect(await valuesOf(owner.ws, conn, WORKSPACE)).not.toBeNull();
    expect(await read(outsider.ws, conn, WORKSPACE)).toBeNull();
  });

  test("a second put replaces the level's values under the next version", async () => {
    const { ws } = await world();
    const conn = await connection(ws);
    await put(ws, conn, WORKSPACE);
    const replaced = await put(ws, conn, WORKSPACE);
    const stored = await read(ws, conn, WORKSPACE);
    expect(stored?.version).toBe(2);
    expect(stored === null ? null : [...stored.values.values()]).toEqual(
      replaced,
    );
  });

  test("a key goes only to a live agent of the workspace, for every field", async () => {
    const { ws } = await world();
    const conn = await connection(ws);
    const other = await world();
    const strangerAgent = await agent(other.ws, other.admin);
    const attempt = (
      subject: ApiConnectionSubject,
      values: ReadonlyMap<number, string>,
      connectionId = conn,
    ) =>
      db.transaction((tx) =>
        putApiConnectionKey(tx, key, {
          workspaceId: ws,
          connectionId,
          subject,
          values,
          setByUserId: null,
        }),
      );
    const both = new Map([
      [1, fakeKey()],
      [2, fakeKey()],
    ]);
    expect(await attempt(agentOf(strangerAgent), both)).toEqual({
      outcome: "subject_not_found",
    });
    expect(await attempt(WORKSPACE, new Map([[1, fakeKey()]]))).toEqual({
      outcome: "fields_mismatch",
    });
    expect(await attempt(WORKSPACE, new Map([[1, "short"]]))).toEqual({
      outcome: "invalid_value",
      fieldNo: 1,
    });
    expect(await attempt(WORKSPACE, both, randomUUID())).toEqual({
      outcome: "not_found",
    });
    expect(await subjectsOf(conn)).toEqual([]);
    expect(await secretOwnersOf(conn)).toEqual([]);
  });

  test("a sealed value moved into another level's slot does not open there", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const agentId = await agent(ws, admin);
    await put(ws, conn, WORKSPACE);
    await put(ws, conn, agentOf(agentId));
    const agentSlot = (fieldNo: number) =>
      `api_connection:${conn}:agent:${agentId}:${fieldNo}` as const;
    // The agent's own values out, the workspace's sealed rows in their place.
    await db
      .delete(secretValues)
      .where(inArray(secretValues.ownerRef, [agentSlot(1), agentSlot(2)]));
    for (const fieldNo of [1, 2]) {
      await db
        .update(secretValues)
        .set({ ownerRef: agentSlot(fieldNo) })
        .where(
          eq(
            secretValues.ownerRef,
            `api_connection:${conn}:workspace:${fieldNo}`,
          ),
        );
    }

    expect((await read(ws, conn, agentOf(agentId)))?.values.size).toBe(0);
    await expect(
      db.transaction((tx) =>
        readSecretInTx(tx, key, {
          workspaceId: ws,
          owner: { kind: "api_connection", id: `${conn}:agent:${agentId}:1` },
          purpose: "api_connection_key",
        }),
      ),
    ).rejects.toThrow();
  });

  test("deleting an agent drops its keys, values and switches in the delete's transaction, and nothing else", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const gone = await agent(ws, admin);
    const stays = await agent(ws, admin);
    await put(ws, conn, WORKSPACE);
    await put(ws, conn, agentOf(gone));
    await put(ws, conn, agentOf(stays));
    await db.insert(agentApiConnections).values([
      { agentId: gone, workspaceId: ws, connectionId: conn },
      { agentId: stays, workspaceId: ws, connectionId: conn },
    ]);

    const archived = await createPostgresAgentStore(db).archive({
      principal: admin,
      workspaceId: ws,
      agentId: gone,
      deletedBy: idOf(admin),
    });

    expect(archived.outcome).toBe("archived");
    expect(await subjectsOf(conn)).toEqual([`agent:${stays}`, "workspace"]);
    expect(await secretOwnersOf(conn)).toEqual(
      [
        `api_connection:${conn}:agent:${stays}:1`,
        `api_connection:${conn}:agent:${stays}:2`,
        `api_connection:${conn}:workspace:1`,
        `api_connection:${conn}:workspace:2`,
      ].sort(),
    );
    expect(await switchesOf(conn)).toEqual([stays]);
  });

  test("dropping an agent's keys in every workspace leaves the rest", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const gone = await agent(ws, admin);
    const stays = await agent(ws, admin);
    await put(ws, conn, WORKSPACE);
    await put(ws, conn, agentOf(gone));
    await put(ws, conn, agentOf(stays));
    const subject = agentOf(gone);
    if (subject.kind !== "agent") throw new Error("not an agent");

    const dropped = await db.transaction((tx) =>
      dropApiConnectionKeysOf(tx, null, subject),
    );

    expect(dropped).toBe(1);
    expect(await subjectsOf(conn)).toEqual([`agent:${stays}`, "workspace"]);
    expect(await secretOwnersOf(conn)).toEqual(
      [
        `api_connection:${conn}:agent:${stays}:1`,
        `api_connection:${conn}:agent:${stays}:2`,
        `api_connection:${conn}:workspace:1`,
        `api_connection:${conn}:workspace:2`,
      ].sort(),
    );
  });

  test("deleting a connection drops every row under it and every value, and leaves the next connection", async () => {
    const { ws, admin } = await world();
    const gone = await connection(ws);
    const stays = await connection(ws);
    const agentId = await agent(ws, admin);
    for (const conn of [gone, stays]) {
      await put(ws, conn, WORKSPACE);
      await put(ws, conn, agentOf(agentId));
      await db
        .insert(agentApiConnections)
        .values({ agentId, workspaceId: ws, connectionId: conn });
    }
    const other = await world();

    expect(
      await db.transaction((tx) => deleteApiConnection(tx, other.ws, gone)),
    ).toBe(false);
    expect(
      await db.transaction((tx) => deleteApiConnection(tx, ws, gone)),
    ).toBe(true);

    const count = async (
      table:
        | typeof apiConnectionHosts
        | typeof apiConnectionFields
        | typeof apiConnectionKeys
        | typeof agentApiConnections,
      conn: string,
    ) =>
      (
        await db
          .select({ connectionId: table.connectionId })
          .from(table)
          .where(eq(table.connectionId, conn))
      ).length;
    const tables = [
      apiConnectionHosts,
      apiConnectionFields,
      apiConnectionKeys,
      agentApiConnections,
    ] as const;
    expect(
      await Promise.all(tables.map((table) => count(table, gone))),
    ).toEqual([0, 0, 0, 0]);
    expect(await secretOwnersOf(gone)).toEqual([]);
    expect(
      await Promise.all(tables.map((table) => count(table, stays))),
    ).toEqual([1, 2, 2, 1]);
    expect(await secretOwnersOf(stays)).toHaveLength(4);
  });

  test("a variable name is one connection's in a workspace, and never a name the platform sets", async () => {
    const { ws } = await world();
    const taken = envName();
    await connection(ws, [taken, envName()]);
    const attempt = (workspaceId: WorkspaceId, names: string[]) =>
      db.transaction((tx) =>
        createApiConnection(tx, {
          id: randomUUID(),
          workspaceId,
          name: `Other ${randomUUID().slice(0, 8)}`,
          agentId: null,
          opensHosts: true,
          methods: null,
          pathPatterns: [],
          followsAllowed: false,
          createdByUserId: null,
          hosts: [{ host: "api.example.com", port: 443 }],
          fields: names.map((name, at) => field(at + 1, name)),
        }),
      );

    expect(await attempt(ws, [envName(), taken])).toEqual({
      outcome: "env_name_taken",
      envName: taken,
    });
    const twice = envName();
    expect(await attempt(ws, [twice, twice])).toEqual({
      outcome: "env_name_taken",
      envName: twice,
    });
    expect(await attempt(ws, ["HTTPS_PROXY"])).toEqual({
      outcome: "env_name_refused",
      envName: "HTTPS_PROXY",
      problem: "reserved",
    });
    expect(await attempt(ws, ["AWS_ACCESS_KEY_ID"])).toEqual({
      outcome: "env_name_refused",
      envName: "AWS_ACCESS_KEY_ID",
      problem: "reserved",
    });
    expect(await attempt(ws, ["dd_api_key"])).toEqual({
      outcome: "env_name_refused",
      envName: "dd_api_key",
      problem: "invalid",
    });
    // The names a repository file may not set: by name, by prefix and an
    // engine's settings.
    for (const name of [
      "OTEL_EXPORTER_OTLP_HEADERS",
      "EDITOR",
      "NPM_CONFIG_REGISTRY",
      "DISABLE_PROMPT_CACHING_HAIKU",
      "MAX_THINKING_TOKENS",
    ]) {
      expect(await attempt(ws, [envName(), name])).toEqual({
        outcome: "env_name_refused",
        envName: name,
        problem: "reserved",
      });
    }
    // Another workspace's sessions never meet this one's names.
    expect(await attempt((await world()).ws, [taken])).toEqual({
      outcome: "created",
    });
    // Past the store, the table itself refuses the second name.
    const [owner] = await db
      .select({ connectionId: apiConnectionFields.connectionId })
      .from(apiConnectionFields)
      .where(
        and(
          eq(apiConnectionFields.workspaceId, ws),
          eq(apiConnectionFields.envName, taken),
        ),
      );
    if (!owner) throw new Error("the first connection's field is missing");
    expect(
      await refusedBy(
        db.insert(apiConnectionFields).values({
          connectionId: owner.connectionId,
          workspaceId: ws,
          fieldNo: 9,
          envName: taken,
          placement: "bearer",
          paramName: null,
        }),
      ),
    ).toBe("api_connection_fields_workspace_env_name_idx");
  });

  test("no text, array, json or byte column holds a key value as given, in base64 or percent-encoded", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const values = [
      ...(await put(ws, conn, WORKSPACE)),
      ...(await put(ws, conn, agentOf(await agent(ws, admin)))),
    ];
    const columns = rowsOf<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      await db.execute(sql`
        SELECT c.table_name, c.column_name, c.data_type
          FROM information_schema.columns c
          JOIN information_schema.tables t
            ON t.table_schema = c.table_schema AND t.table_name = c.table_name
         WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
         ORDER BY c.table_name, c.column_name`),
    );
    /** Every column where any of `needles` is found. */
    const holders = async (needles: readonly string[]): Promise<string[]> => {
      const list = sql`ARRAY[${sql.join(
        needles.map((needle) => sql`${needle}`),
        sql`, `,
      )}]::text[]`;
      const found: string[] = [];
      for (const column of columns) {
        const table = sql.identifier(column.table_name);
        const name = sql.identifier(column.column_name);
        const match =
          column.data_type === "bytea"
            ? sql`position(convert_to(needle, 'UTF8') in ${name}) > 0`
            : sql`strpos(${name}::text, needle) > 0`;
        const [hit] = rowsOf<{ n: number }>(
          await db.execute(
            sql`SELECT count(*)::int AS n FROM ${table} WHERE EXISTS (SELECT 1 FROM unnest(${list}) AS needle WHERE ${match})`,
          ),
        );
        if ((hit?.n ?? 0) > 0) {
          found.push(`${column.table_name}.${column.column_name}`);
        }
      }
      return found;
    };
    const forms = values.flatMap((value) => [
      value,
      Buffer.from(value).toString("base64"),
      encodeURIComponent(value),
    ]);

    // Scan before planting the marker: the marker overwrites two columns the
    // code under test could also write a key into.
    expect(await holders(forms)).toEqual([]);

    // The scan finds what is there: a marker planted in a text and a byte column.
    const marker = randomBytes(12).toString("hex");
    await db
      .update(apiConnections)
      .set({ name: `Datadog ${marker}` })
      .where(eq(apiConnections.id, conn));
    await db
      .update(secretValues)
      .set({ nonce: Buffer.from(marker) })
      .where(eq(secretValues.ownerRef, `api_connection:${conn}:workspace:1`));
    expect(await holders([marker])).toEqual([
      "api_connections.name",
      "secret_values.nonce",
    ]);
  }, 15_000);

  test("a connection without a key reads as null though another of the workspace has one", async () => {
    const { ws } = await world();
    const bare = await connection(ws);
    const keyed = await connection(ws);
    const values = await put(ws, keyed, WORKSPACE);

    expect(await read(ws, bare, WORKSPACE)).toBeNull();
    expect(await valuesOf(ws, keyed, WORKSPACE)).toEqual(values);
  });

  test("a created connection holds the name, methods, paths, setter, hosts and fields it was given", async () => {
    const startedAt = Date.now();
    const { ws, admin } = await world();
    const id = randomUUID();
    const name = `Datadog ${randomUUID().slice(0, 8)}`;
    const fields: ApiConnectionField[] = [
      {
        fieldNo: 1,
        envName: envName(),
        placement: "header",
        paramName: "dd-api-key",
        fakePrefix: "dd_",
        fakeLength: 40,
      },
      {
        fieldNo: 2,
        envName: envName(),
        placement: "basic_password",
        paramName: null,
        fakePrefix: "",
        fakeLength: null,
      },
    ];
    const hosts = [
      { host: "api.datadoghq.com", port: 443 },
      { host: "api.datadoghq.eu", port: 8443 },
    ];
    expect(
      await create(ws, {
        id,
        name,
        methods: ["GET", "POST"],
        pathPatterns: ["^/api/v1/"],
        createdByUserId: parseUserId(idOf(admin)),
        hosts,
        fields,
      }),
    ).toEqual({ outcome: "created" });

    const [row] = await db
      .select()
      .from(apiConnections)
      .where(eq(apiConnections.id, id));
    expect(row).toMatchObject({
      workspaceId: ws,
      name,
      agentId: null,
      opensHosts: true,
      methods: ["GET", "POST"],
      pathPatterns: ["^/api/v1/"],
      createdByUserId: idOf(admin),
    });
    // The function gives no time: the table's default makes it.
    expect(row?.createdAt.getTime()).toBeGreaterThanOrEqual(startedAt - 1000);
    expect(
      await db
        .select({
          workspaceId: apiConnectionHosts.workspaceId,
          host: apiConnectionHosts.host,
          port: apiConnectionHosts.port,
        })
        .from(apiConnectionHosts)
        .where(eq(apiConnectionHosts.connectionId, id))
        .orderBy(apiConnectionHosts.host),
    ).toEqual(hosts.map((host) => ({ workspaceId: ws, ...host })));
    expect(
      await db
        .select({
          workspaceId: apiConnectionFields.workspaceId,
          fieldNo: apiConnectionFields.fieldNo,
          envName: apiConnectionFields.envName,
          placement: apiConnectionFields.placement,
          paramName: apiConnectionFields.paramName,
          fakePrefix: apiConnectionFields.fakePrefix,
          fakeLength: apiConnectionFields.fakeLength,
        })
        .from(apiConnectionFields)
        .where(eq(apiConnectionFields.connectionId, id))
        .orderBy(apiConnectionFields.fieldNo),
    ).toEqual(fields.map((given) => ({ workspaceId: ws, ...given })));
    // Every method and path: none of those is written as all.
    const open = await connection(ws);
    const [plain] = await db
      .select({
        methods: apiConnections.methods,
        pathPatterns: apiConnections.pathPatterns,
        createdByUserId: apiConnections.createdByUserId,
      })
      .from(apiConnections)
      .where(eq(apiConnections.id, open));
    expect(plain).toEqual({
      methods: null,
      pathPatterns: [],
      createdByUserId: null,
    });
  });

  test("a connection's name is one connection's in a workspace, and free in another", async () => {
    const { ws } = await world();
    const name = `Datadog ${randomUUID().slice(0, 8)}`;
    const names = [envName(), envName()];
    expect(await create(ws, { name, fields: names })).toEqual({
      outcome: "created",
    });
    const second = randomUUID();

    // The name is reported before a variable name the first one holds.
    expect(await create(ws, { id: second, name, fields: names })).toEqual({
      outcome: "name_taken",
    });
    expect(
      await db
        .select({ id: apiConnections.id })
        .from(apiConnections)
        .where(eq(apiConnections.id, second)),
    ).toEqual([]);
    expect(await create((await world()).ws, { name, fields: names })).toEqual({
      outcome: "created",
    });
    // Past the store, the table itself refuses the second name.
    expect(
      await refusedBy(
        db
          .insert(apiConnections)
          .values({ id: randomUUID(), workspaceId: ws, name }),
      ),
    ).toBe("api_connections_workspace_name_idx");
  });

  test("a refused or repeated variable name is reported by name wherever it stands, refused first", async () => {
    const { ws } = await world();
    const low = `DD_A${randomBytes(6).toString("hex").toUpperCase()}`;
    const high = `DD_Z${randomBytes(6).toString("hex").toUpperCase()}`;
    await connection(ws, [high, low]);
    const repeated = envName();

    expect(await create(ws, { fields: [envName(), "HTTPS_PROXY"] })).toEqual({
      outcome: "env_name_refused",
      envName: "HTTPS_PROXY",
      problem: "reserved",
    });
    expect(
      await create(ws, { fields: [envName(), repeated, repeated] }),
    ).toEqual({ outcome: "env_name_taken", envName: repeated });
    expect(
      await create(ws, { fields: ["HTTPS_PROXY", "HTTPS_PROXY"] }),
    ).toEqual({
      outcome: "env_name_refused",
      envName: "HTTPS_PROXY",
      problem: "reserved",
    });
    // Repeated within the request is told before taken by another connection.
    expect(await create(ws, { fields: [high, repeated, repeated] })).toEqual({
      outcome: "env_name_taken",
      envName: repeated,
    });
    // Of two refused names, the first as given; of two repeated, the first repeated.
    expect(
      await create(ws, { fields: ["dd_api_key", "HTTPS_PROXY", envName()] }),
    ).toEqual({
      outcome: "env_name_refused",
      envName: "dd_api_key",
      problem: "invalid",
    });
    const [again, thrice] = [envName(), envName()];
    expect(
      await create(ws, { fields: [again, again, thrice, thrice] }),
    ).toEqual({ outcome: "env_name_taken", envName: again });
    // Of two names other connections hold, the first in sort order.
    expect(await create(ws, { fields: [high, low] })).toEqual({
      outcome: "env_name_taken",
      envName: low,
    });
  });

  test("a put naming another workspace's connection is not found and writes nothing", async () => {
    const owner = await world();
    const outsider = await world();
    const conn = await connection(owner.ws);

    expect(
      await attemptPut(outsider.ws, conn, WORKSPACE, valuesFor(1, 2)),
    ).toEqual({ outcome: "not_found" });
    expect(await subjectsOf(conn)).toEqual([]);
    expect(await secretOwnersOf(conn)).toEqual([]);
  });

  test("a put carries exactly the connection's fields, and names the first value it refuses", async () => {
    const { ws } = await world();
    const conn = await connection(ws);
    const bare = await bareConnection(ws);
    const mismatch = { outcome: "fields_mismatch" } as const;

    expect(await attemptPut(ws, bare, WORKSPACE, new Map())).toEqual(mismatch);
    expect(await attemptPut(ws, conn, WORKSPACE, valuesFor(1, 2, 3))).toEqual(
      mismatch,
    );
    expect(await attemptPut(ws, conn, WORKSPACE, valuesFor(1, 3))).toEqual(
      mismatch,
    );
    expect(
      await attemptPut(
        ws,
        conn,
        WORKSPACE,
        new Map([
          [1, fakeKey()],
          [2, "short"],
        ]),
      ),
    ).toEqual({ outcome: "invalid_value", fieldNo: 2 });
    expect(
      await attemptPut(
        ws,
        conn,
        WORKSPACE,
        new Map([
          [1, "short"],
          [2, "short"],
        ]),
      ),
    ).toEqual({ outcome: "invalid_value", fieldNo: 1 });
    expect(await subjectsOf(conn)).toEqual([]);
    expect(await subjectsOf(bare)).toEqual([]);
    expect(await secretOwnersOf(conn)).toEqual([]);
  });

  test("a put reports its first fault: the value, the subject, the connection, then the fields", async () => {
    const { ws } = await world();
    const conn = await connection(ws);
    const otherWorld = await world();
    const stranger = agentOf(await agent(otherWorld.ws, otherWorld.admin));

    expect(
      await attemptPut(ws, conn, stranger, new Map([[1, "short"]])),
    ).toEqual({ outcome: "invalid_value", fieldNo: 1 });
    expect(
      await attemptPut(ws, randomUUID(), stranger, valuesFor(1, 2)),
    ).toEqual({ outcome: "subject_not_found" });
    expect(await attemptPut(ws, conn, WORKSPACE, valuesFor(1))).toEqual({
      outcome: "fields_mismatch",
    });
  });

  test("each put returns the version it stored, and the key keeps who set it last and when", async () => {
    const startedAt = Date.now();
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const member = await person(db, ws, "member");
    const keyRow = async () => {
      const [row] = await db
        .select({
          setByUserId: apiConnectionKeys.setByUserId,
          setAt: apiConnectionKeys.setAt,
        })
        .from(apiConnectionKeys)
        .where(eq(apiConnectionKeys.connectionId, conn));
      return row;
    };
    const settersOfValues = async () =>
      (
        await db
          .select({ updatedBy: secretValues.updatedBy })
          .from(secretValues)
          .where(like(secretValues.ownerRef, `api_connection:${conn}:%`))
      ).map((row) => row.updatedBy);

    expect(
      await attemptPut(ws, conn, WORKSPACE, valuesFor(1, 2), idOf(admin)),
    ).toEqual({ outcome: "stored", version: 1 });
    expect((await keyRow())?.setByUserId).toBe(idOf(admin));
    // The first put gives no time: the table's default makes it.
    expect((await keyRow())?.setAt.getTime()).toBeGreaterThanOrEqual(
      startedAt - 1000,
    );
    expect(await settersOfValues()).toEqual([idOf(admin), idOf(admin)]);
    const long = new Date("2000-01-01T00:00:00Z");
    await db
      .update(apiConnectionKeys)
      .set({ setAt: long })
      .where(eq(apiConnectionKeys.connectionId, conn));

    expect(
      await attemptPut(ws, conn, WORKSPACE, valuesFor(1, 2), idOf(member)),
    ).toEqual({ outcome: "stored", version: 2 });
    const row = await keyRow();
    expect(row?.setByUserId).toBe(idOf(member));
    expect(row?.setAt.getTime()).toBeGreaterThan(long.getTime());
    expect(await settersOfValues()).toEqual([idOf(member), idOf(member)]);
  });

  test("deleting a connection takes the one named, whichever of the workspace's was made first", async () => {
    for (const named of [0, 1]) {
      const { ws } = await world();
      const made = [await connection(ws), await connection(ws)];
      const gone = made[named] ?? "";
      const stays = made[1 - named] ?? "";

      expect(
        await db.transaction((tx) => deleteApiConnection(tx, ws, gone)),
      ).toBe(true);
      expect(
        await db
          .select({ id: apiConnections.id })
          .from(apiConnections)
          .where(eq(apiConnections.workspaceId, ws)),
      ).toEqual([{ id: stays }]);
    }
  });

  test("dropping an agent's keys in its workspace takes its keys and values", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const subject = agentOf(await agent(ws, admin));
    if (subject.kind !== "agent") throw new Error("not an agent");
    await put(ws, conn, subject);

    expect(
      await db.transaction((tx) => dropApiConnectionKeysOf(tx, ws, subject)),
    ).toBe(1);
    expect(await subjectsOf(conn)).toEqual([]);
    expect(await secretOwnersOf(conn)).toEqual([]);
  });

  test("dropping an agent's keys in one workspace leaves a row of the same subject in another", async () => {
    const { ws, admin } = await world();
    const elsewhere = (await world()).ws;
    const conn = await connection(ws);
    const farConn = await connection(elsewhere);
    const subject = agentOf(await agent(ws, admin));
    if (subject.kind !== "agent") throw new Error("not an agent");
    await put(ws, conn, subject);
    await db.insert(apiConnectionKeys).values({
      connectionId: farConn,
      workspaceId: elsewhere,
      subject: `agent:${subject.agentId}`,
    });

    expect(
      await db.transaction((tx) => dropApiConnectionKeysOf(tx, ws, subject)),
    ).toBe(1);
    expect(await subjectsOf(conn)).toEqual([]);
    expect(await subjectsOf(farConn)).toEqual([`agent:${subject.agentId}`]);
  });

  test("each table refuses a row that breaks any one of its rules, and takes one at each edge", async () => {
    const { ws, admin } = await world();
    const bare = await bareConnection(ws);
    const elsewhere = (await world()).ws;
    const agentId = await agent(ws, admin);
    const CONNECTION = "api_connections_value_check";
    const HOST = "api_connection_hosts_value_check";
    const FIELD = "api_connection_fields_value_check";
    const KEY = "api_connection_keys_value_check";
    const OK = "accepted";
    const connectionRow =
      (given: Partial<typeof apiConnections.$inferInsert>) => () =>
        db.insert(apiConnections).values({
          id: randomUUID(),
          workspaceId: ws,
          name: `Datadog ${randomUUID().slice(0, 8)}`,
          ...given,
        });
    const hostRow =
      (host: string, port = 443) =>
      () =>
        db
          .insert(apiConnectionHosts)
          .values({ connectionId: bare, workspaceId: ws, host, port });
    let nextFieldNo = 10;
    const fieldRow =
      (given: Partial<typeof apiConnectionFields.$inferInsert>) => () =>
        db.insert(apiConnectionFields).values({
          connectionId: bare,
          workspaceId: ws,
          fieldNo: nextFieldNo++,
          envName: envName(),
          placement: "bearer",
          paramName: null,
          ...given,
        });
    const keyRow =
      (subject: string, version = 1) =>
      () =>
        db
          .insert(apiConnectionKeys)
          .values({ connectionId: bare, workspaceId: ws, subject, version });
    const nameOf = (length: number) =>
      `${randomUUID().replaceAll("-", "")}${"x".repeat(64)}`.slice(0, length);
    const id = () => randomUUID();

    const cases = [
      ["name of one character", connectionRow({ name: "x" }), OK],
      ["name of 64 characters", connectionRow({ name: nameOf(64) }), OK],
      ["empty name", connectionRow({ name: "" }), CONNECTION],
      [
        "name of 65 characters",
        connectionRow({ name: nameOf(65) }),
        CONNECTION,
      ],
      [
        "name with a leading space",
        connectionRow({ name: " Datadog" }),
        CONNECTION,
      ],
      [
        "name with a trailing space",
        connectionRow({ name: "Datadog " }),
        CONNECTION,
      ],
      [
        "every level",
        connectionRow({ subjectKinds: ["workspace", "agent"] }),
        OK,
      ],
      [
        "the person level alone",
        connectionRow({ subjectKinds: ["user" as never] }),
        CONNECTION,
      ],
      [
        "the agent and person levels",
        connectionRow({ subjectKinds: ["agent", "user"] as never }),
        CONNECTION,
      ],
      [
        "a level that is none of the two",
        connectionRow({ subjectKinds: ["team" as never] }),
        CONNECTION,
      ],
      [
        "every method",
        connectionRow({
          methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        }),
        OK,
      ],
      ["no method listed", connectionRow({ methods: [] }), CONNECTION],
      [
        "a method outside the list",
        connectionRow({ methods: ["GET", "TRACE" as never] }),
        CONNECTION,
      ],
      ["a path pattern", connectionRow({ pathPatterns: ["^/v1/"] }), OK],
      [
        "an empty path pattern",
        connectionRow({ pathPatterns: [""] }),
        CONNECTION,
      ],
      [
        "an empty path pattern after another",
        connectionRow({ pathPatterns: ["^/v1/", ""] }),
        CONNECTION,
      ],
      ["port 1", hostRow("one.example.com", 1), OK],
      ["port 65535", hostRow("top.example.com", 65535), OK],
      ["port 0", hostRow("zero.example.com", 0), HOST],
      ["port 65536", hostRow("over.example.com", 65536), HOST],
      ["empty host", hostRow(""), HOST],
      ["upper-case host", hostRow("API.example.com"), HOST],
      ["wildcard host", hostRow("*.example.com"), HOST],
      ["host with a path", hostRow("example.com/v1"), HOST],
      ["host with a space", hostRow("example .com"), HOST],
      ["field number 1", fieldRow({ fieldNo: 1 }), OK],
      ["field number 0", fieldRow({ fieldNo: 0 }), FIELD],
      ["lower-case variable name", fieldRow({ envName: "dd_api_key" }), FIELD],
      ["variable name led by a digit", fieldRow({ envName: "1DD_KEY" }), FIELD],
      [
        "variable name of 64 characters",
        fieldRow({ envName: `DD_${nameOf(61).toUpperCase()}` }),
        OK,
      ],
      [
        "variable name of 65 characters",
        fieldRow({ envName: `DD_${nameOf(62).toUpperCase()}` }),
        FIELD,
      ],
      [
        "placement outside the list",
        fieldRow({ placement: "body" as never }),
        FIELD,
      ],
      [
        "header of a lower-case name",
        fieldRow({ placement: "header", paramName: "dd-api_key2" }),
        OK,
      ],
      [
        "header of an upper-case name",
        fieldRow({ placement: "header", paramName: "Dd-Api-Key" }),
        FIELD,
      ],
      [
        "header name led by a dash",
        fieldRow({ placement: "header", paramName: "-dd" }),
        FIELD,
      ],
      [
        "header name led by an underscore",
        fieldRow({ placement: "header", paramName: "_dd" }),
        FIELD,
      ],
      [
        "header name with a space after it",
        fieldRow({ placement: "header", paramName: "dd-api-key x" }),
        FIELD,
      ],
      [
        "header without a name",
        fieldRow({ placement: "header", paramName: null }),
        FIELD,
      ],
      [
        "query parameter",
        fieldRow({ placement: "query", paramName: "dd" }),
        OK,
      ],
      [
        "query parameter without a name",
        fieldRow({ placement: "query", paramName: null }),
        FIELD,
      ],
      [
        "empty query parameter",
        fieldRow({ placement: "query", paramName: "" }),
        FIELD,
      ],
      ...["a&b", "a=b", "a#b", "a b"].map(
        (paramName) =>
          [
            `query parameter ${JSON.stringify(paramName)}`,
            fieldRow({ placement: "query", paramName }),
            FIELD,
          ] as const,
      ),
      [
        "bearer with a name",
        fieldRow({ placement: "bearer", paramName: "x" }),
        FIELD,
      ],
      ["basic password", fieldRow({ placement: "basic_password" }), OK],
      [
        "basic password with a name",
        fieldRow({ placement: "basic_password", paramName: "x" }),
        FIELD,
      ],
      ["printable stand-in prefix", fieldRow({ fakePrefix: "dd_!~" }), OK],
      ["stand-in prefix with a space", fieldRow({ fakePrefix: "dd x" }), FIELD],
      ["stand-in prefix past ASCII", fieldRow({ fakePrefix: "ddé" }), FIELD],
      [
        "stand-in one longer than its prefix",
        fieldRow({ fakePrefix: "sk-", fakeLength: 4 }),
        OK,
      ],
      [
        "stand-in no longer than its prefix",
        fieldRow({ fakePrefix: "sk-", fakeLength: 3 }),
        FIELD,
      ],
      ["stand-in of 4096", fieldRow({ fakeLength: 4096 }), OK],
      ["stand-in of 4097", fieldRow({ fakeLength: 4097 }), FIELD],
      ["workspace key", keyRow("workspace"), OK],
      ["agent key", keyRow(`agent:${agentId}`), OK],
      ["person key", keyRow(`user:${idOf(admin)}`), KEY],
      ["version 0", keyRow(`agent:${id()}`, 0), KEY],
      ["level outside the two", keyRow(`team:${id()}`), KEY],
      ["workspace with an id", keyRow(`workspace:${id()}`), KEY],
      ["upper-case id", keyRow(`agent:${id().toUpperCase()}`), KEY],
      ["id that is no uuid", keyRow(`agent:${id().slice(0, 35)}`), KEY],
      ["id with more after it", keyRow(`agent:${id()}0`), KEY],
      ["level with a letter before it", keyRow(`xagent:${id()}`), KEY],
      [
        "connection id of another workspace's connection",
        connectionRow({ id: bare, workspaceId: elsewhere }),
        "api_connections_pkey",
      ],
    ] as const;

    expect(await verdicts(cases)).toEqual(expected(cases));
  });

  test("each row stays with its connection's workspace and is one of its kind", async () => {
    const { ws, admin } = await world();
    const other = await world();
    const conn = await connection(ws);
    const otherConn = await connection(other.ws);
    const agentId = await agent(ws, admin);
    await put(ws, conn, WORKSPACE);
    const switchRow = (workspaceId: string, connectionId: string) => () =>
      db
        .insert(agentApiConnections)
        .values({ agentId, workspaceId, connectionId });

    const cases = [
      [
        "a connection of no workspace",
        () =>
          db.insert(apiConnections).values({
            id: randomUUID(),
            workspaceId: randomUUID(),
            name: "Datadog",
          }),
        "api_connections_workspace_id_workspaces_id_fk",
      ],
      [
        "a second host of one address",
        () =>
          db.insert(apiConnectionHosts).values({
            connectionId: conn,
            workspaceId: ws,
            host: "api.datadoghq.com",
            port: 443,
          }),
        "api_connection_hosts_pk",
      ],
      [
        "a host under another workspace's connection",
        () =>
          db.insert(apiConnectionHosts).values({
            connectionId: otherConn,
            workspaceId: ws,
            host: "api.example.com",
            port: 443,
          }),
        "api_connection_hosts_connection_fk",
      ],
      [
        "a second field of one number",
        () =>
          db.insert(apiConnectionFields).values({
            connectionId: conn,
            workspaceId: ws,
            fieldNo: 1,
            envName: envName(),
            placement: "bearer",
          }),
        "api_connection_fields_pk",
      ],
      [
        "a field under another workspace's connection",
        () =>
          db.insert(apiConnectionFields).values({
            connectionId: otherConn,
            workspaceId: ws,
            fieldNo: 9,
            envName: envName(),
            placement: "bearer",
          }),
        "api_connection_fields_connection_fk",
      ],
      [
        "a second key of one level",
        () =>
          db.insert(apiConnectionKeys).values({
            connectionId: conn,
            workspaceId: ws,
            subject: "workspace",
          }),
        "api_connection_keys_pk",
      ],
      [
        "a key under another workspace's connection",
        () =>
          db.insert(apiConnectionKeys).values({
            connectionId: otherConn,
            workspaceId: ws,
            subject: "workspace",
          }),
        "api_connection_keys_connection_fk",
      ],
      ["a switch", switchRow(ws, conn), "accepted"],
      [
        "a second switch of one agent and connection",
        switchRow(ws, conn),
        "agent_api_connections_agent_id_connection_id_pk",
      ],
      [
        "a switch for another workspace's connection",
        switchRow(ws, otherConn),
        "agent_api_connections_connection_fk",
      ],
      [
        "a switch for another workspace's agent",
        switchRow(other.ws, otherConn),
        "agent_api_connections_agent_fk",
      ],
    ] as const;

    expect(await verdicts(cases)).toEqual(expected(cases));
  });

  test("no column a rule or a lookup reads is left empty", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const agentId = await agent(ws, admin);
    const empty = null as never;
    const connectionRow =
      (given: Partial<typeof apiConnections.$inferInsert>) => () =>
        db.insert(apiConnections).values({
          id: randomUUID(),
          workspaceId: ws,
          name: `Datadog ${randomUUID().slice(0, 8)}`,
          ...given,
        });
    const fieldRow =
      (given: Partial<typeof apiConnectionFields.$inferInsert>) => () =>
        db.insert(apiConnectionFields).values({
          connectionId: conn,
          workspaceId: ws,
          fieldNo: 9,
          envName: envName(),
          placement: "bearer",
          ...given,
        });
    const keyRow =
      (given: Partial<typeof apiConnectionKeys.$inferInsert>) => () =>
        db.insert(apiConnectionKeys).values({
          connectionId: conn,
          workspaceId: ws,
          subject: "workspace",
          ...given,
        });
    const NOT_NULL = "not null";

    const cases = [
      [
        "connection's workspace",
        connectionRow({ workspaceId: empty }),
        NOT_NULL,
      ],
      ["connection's name", connectionRow({ name: empty }), NOT_NULL],
      ["connection's levels", connectionRow({ subjectKinds: empty }), NOT_NULL],
      ["connection's paths", connectionRow({ pathPatterns: empty }), NOT_NULL],
      ["connection's creation", connectionRow({ createdAt: empty }), NOT_NULL],
      [
        "host's workspace",
        () =>
          db.insert(apiConnectionHosts).values({
            connectionId: conn,
            workspaceId: empty,
            host: "api.example.com",
            port: 443,
          }),
        NOT_NULL,
      ],
      ["field's workspace", fieldRow({ workspaceId: empty }), NOT_NULL],
      ["field's variable name", fieldRow({ envName: empty }), NOT_NULL],
      ["field's placement", fieldRow({ placement: empty }), NOT_NULL],
      ["field's stand-in prefix", fieldRow({ fakePrefix: empty }), NOT_NULL],
      ["key's workspace", keyRow({ workspaceId: empty }), NOT_NULL],
      ["key's version", keyRow({ version: empty }), NOT_NULL],
      ["key's time set", keyRow({ setAt: empty }), NOT_NULL],
      [
        "switch's workspace",
        () =>
          db.insert(agentApiConnections).values({
            agentId,
            workspaceId: empty,
            connectionId: conn,
          }),
        NOT_NULL,
      ],
      [
        "switch's time",
        () =>
          db.insert(agentApiConnections).values({
            agentId,
            workspaceId: ws,
            connectionId: conn,
            enabledAt: empty,
          }),
        NOT_NULL,
      ],
    ] as const;

    expect(await verdicts(cases)).toEqual(expected(cases));
  });

  test("a workspace's delete takes its connections", async () => {
    // No member: a membership's foreign key would hold the workspace.
    const id = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "ws" });
    const ws = parseWorkspaceId(id);
    const conn = await connection(ws);

    await db.delete(workspaces).where(eq(workspaces.id, ws));
    expect(
      await db
        .select({ id: apiConnections.id })
        .from(apiConnections)
        .where(eq(apiConnections.id, conn)),
    ).toEqual([]);
  });

  test("a key's values come in field order, however the fields were given and the rows lie", async () => {
    const { ws } = await world();
    const conn = randomUUID();
    expect(
      await create(ws, {
        id: conn,
        fields: [field(2, envName()), field(1, envName())],
      }),
    ).toEqual({ outcome: "created" });
    const values = valuesFor(2, 1);
    expect((await attemptPut(ws, conn, WORKSPACE, values)).outcome).toBe(
      "stored",
    );

    const stored = await db.transaction(async (tx) => {
      await withoutIndexes(tx);
      return readApiConnectionKey(tx, key, ws, conn, WORKSPACE);
    });
    expect([...(stored?.values.entries() ?? [])]).toEqual(
      [...values.entries()].sort(([a], [b]) => a - b),
    );
  });

  test("of two taken variable names the first by name is reported, however the rows lie", async () => {
    const { ws } = await world();
    const tag = randomBytes(6).toString("hex").toUpperCase();
    const high = `ZZ_${tag}`;
    const low = `AA_${tag}`;
    await connection(ws, [high, low]);

    const result = await db.transaction(async (tx) => {
      await withoutIndexes(tx);
      return createApiConnection(tx, inputOf(ws, { fields: [high, low] }));
    });
    expect(result).toEqual({ outcome: "env_name_taken", envName: low });
  });

  test("an agent's switches go with a drop in their own workspace only", async () => {
    const { ws, admin } = await world();
    const other = await world();
    const conn = await connection(ws);
    const held = await agent(ws, admin);
    await db
      .insert(agentApiConnections)
      .values({ agentId: held, workspaceId: ws, connectionId: conn });

    await db.transaction((tx) =>
      dropAgentApiConnections(tx, other.ws, parseAgentId(held)),
    );
    expect(await switchesOf(conn)).toEqual([held]);
    await db.transaction((tx) =>
      dropAgentApiConnections(tx, ws, parseAgentId(held)),
    );
    expect(await switchesOf(conn)).toEqual([]);
  });

  test("an agent row's delete takes its switches", async () => {
    const { ws } = await world();
    const conn = await connection(ws);
    const id = randomUUID();
    await fixtureAgent(db, {
      id,
      workspaceId: ws,
      slug: `agent-${id.slice(0, 8)}`,
      name: "agent",
      managingTeamId: await fixtureTeam(db, ws),
    });
    await db
      .insert(agentApiConnections)
      .values({ agentId: id, workspaceId: ws, connectionId: conn });

    // The fixture's additional team row holds the agent row; the switch must not.
    await db.delete(agentAdminTeams).where(eq(agentAdminTeams.agentId, id));
    await db.delete(agents).where(eq(agents.id, id));
    expect(await switchesOf(conn)).toEqual([]);
  });

  test("a connection id in capitals names the same key values as in small letters", async () => {
    const { ws } = await world();
    const conn = await connection(ws);
    const upper = conn.toUpperCase();
    const values = await put(ws, upper, WORKSPACE);

    expect(await valuesOf(ws, conn, WORKSPACE)).toEqual(values);
    expect(await valuesOf(ws, upper, WORKSPACE)).toEqual(values);
    expect(await secretOwnersOf(conn)).toEqual([
      `api_connection:${conn}:workspace:1`,
      `api_connection:${conn}:workspace:2`,
    ]);

    expect(
      await db.transaction((tx) => deleteApiConnection(tx, ws, upper)),
    ).toBe(true);
    expect(await secretOwnersOf(conn)).toEqual([]);
  });
});
