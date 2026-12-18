import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type Caller,
  MANAGEMENT_ROLES,
  SecretKey,
  type WorkspaceMcpSubject,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentStore } from "../../agents/agents.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentApiConnections,
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
  memberships,
  secretValues,
  workspaces,
} from "../../schema.ts";
import { readSecretInTx } from "../../secrets/index.ts";
import { rowsOf } from "../../statement-rows.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import { idOf, person } from "../../testing/people.ts";
import {
  type ApiConnectionField,
  createApiConnection,
  deleteApiConnection,
  dropApiConnectionKeysOf,
  putApiConnectionKey,
  readApiConnectionKey,
} from "./api-connections.ts";

/** A value no fixture holds, with characters base64 and percent-encoding change. */
const fakeKey = () => `${randomBytes(24).toString("base64")}+/=`;

/** The constraint that refused the write, or "accepted". */
async function refusedBy(write: Promise<unknown>): Promise<string> {
  try {
    await write;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    return cause?.constraint ?? String(error);
  }
  return "accepted";
}

const WORKSPACE: WorkspaceMcpSubject = { kind: "workspace" };
const agentOf = (id: string): WorkspaceMcpSubject => ({
  kind: "agent",
  agentId: parseAgentId(id),
});
const userOf = (caller: Caller): WorkspaceMcpSubject => ({
  kind: "user",
  userId: parseUserId(idOf(caller)),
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
    const admin = await person(db, ws, "admin");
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

  /** A connection of two fields; returns its id and the fields' names. */
  async function connection(
    ws: WorkspaceId,
    envNames = [envName(), envName()],
  ) {
    const id = randomUUID();
    const created = await db.transaction((tx) =>
      createApiConnection(tx, {
        id,
        workspaceId: ws,
        name: `Datadog ${id.slice(0, 8)}`,
        subjectKinds: [],
        methods: null,
        pathPatterns: [],
        createdByUserId: null,
        hosts: [{ host: "api.datadoghq.com", port: 443 }],
        fields: envNames.map((name, at) => field(at + 1, name)),
      }),
    );
    expect(created).toEqual({ outcome: "created" });
    return id;
  }

  async function put(
    ws: WorkspaceId,
    connectionId: string,
    subject: WorkspaceMcpSubject,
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
    subject: WorkspaceMcpSubject,
  ) => readApiConnectionKey(db, key, ws, connectionId, subject);

  const valuesOf = async (
    ws: WorkspaceId,
    connectionId: string,
    subject: WorkspaceMcpSubject,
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
    const member = await person(db, ws, "member");
    const other = await person(db, ws, "member");
    const workspaceKey = await put(ws, conn, WORKSPACE);
    const agentKey = await put(ws, conn, agentOf(first));
    const userKey = await put(ws, conn, userOf(member));

    expect(await valuesOf(ws, conn, WORKSPACE)).toEqual(workspaceKey);
    expect(await valuesOf(ws, conn, agentOf(first))).toEqual(agentKey);
    expect(await valuesOf(ws, conn, userOf(member))).toEqual(userKey);
    // No key of their own reads as none, not as the workspace's.
    expect(await read(ws, conn, agentOf(second))).toBeNull();
    expect(await read(ws, conn, userOf(other))).toBeNull();
    expect(await subjectsOf(conn)).toEqual(
      [`agent:${first}`, `user:${idOf(member)}`, "workspace"].sort(),
    );
  });

  test("다른 워크스페이스의 연결 id로 readApiConnectionKey를 부르면 null이다", async () => {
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

  test("a key goes only to a live agent or a member of the workspace, at a level the connection takes, for every field", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const other = await world();
    const strangerAgent = await agent(other.ws, other.admin);
    const stranger = await person(db, other.ws, "member");
    const attempt = (
      subject: WorkspaceMcpSubject,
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
    expect(await attempt(userOf(stranger), both)).toEqual({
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
    await db
      .update(apiConnections)
      .set({ subjectKinds: ["workspace"] })
      .where(eq(apiConnections.id, conn));
    expect(await attempt(agentOf(await agent(ws, admin)), both)).toEqual({
      outcome: "subject_not_taken",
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
      managerRoles: MANAGEMENT_ROLES["agent.manage"] ?? [],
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
    const switches = await db
      .select({ agentId: agentApiConnections.agentId })
      .from(agentApiConnections)
      .where(eq(agentApiConnections.connectionId, conn));
    expect(switches).toEqual([{ agentId: stays }]);
  });

  test("dropping a person's keys takes theirs in every workspace and leaves the rest", async () => {
    const { ws } = await world();
    const elsewhere = (await world()).ws;
    const conn = await connection(ws);
    const farConn = await connection(elsewhere);
    const leaver = await person(db, ws, "member");
    const stays = await person(db, ws, "member");
    await db
      .insert(memberships)
      .values({ workspaceId: elsewhere, userId: idOf(leaver), role: "member" });
    await put(ws, conn, WORKSPACE);
    await put(ws, conn, userOf(leaver));
    await put(ws, conn, userOf(stays));
    await put(elsewhere, farConn, userOf(leaver));
    const subject = userOf(leaver);
    if (subject.kind !== "user") throw new Error("not a person");

    const dropped = await db.transaction((tx) =>
      dropApiConnectionKeysOf(tx, null, subject),
    );

    expect(dropped).toBe(2);
    expect(await subjectsOf(farConn)).toEqual([]);
    expect(await secretOwnersOf(farConn)).toEqual([]);
    expect(await subjectsOf(conn)).toEqual(
      [`user:${idOf(stays)}`, "workspace"].sort(),
    );
    expect(await secretOwnersOf(conn)).toEqual(
      [
        `api_connection:${conn}:user:${idOf(stays)}:1`,
        `api_connection:${conn}:user:${idOf(stays)}:2`,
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
          subjectKinds: [],
          methods: null,
          pathPatterns: [],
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
    ).toBe("api_connection_fields_env_name_key");
  });

  test("no text, array, json or byte column holds a key value as given, in base64 or percent-encoded", async () => {
    const { ws, admin } = await world();
    const conn = await connection(ws);
    const values = [
      ...(await put(ws, conn, WORKSPACE)),
      ...(await put(ws, conn, agentOf(await agent(ws, admin)))),
      ...(await put(ws, conn, userOf(await person(db, ws, "member")))),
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
  });
});
