import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  AUDIT_EXPORT_MEDIA_TYPE,
  type AuditEvent,
  auditExportRowSchema,
  getReceiptResponseSchema,
  listAuditEventsResponseSchema,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresSessionReader,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  createAuthorizationPolicy,
  createSessionService,
  type IdentityStore,
  type ResolvedWebSession,
} from "@werft-ai/platform";
import { ruleFileFinder } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  maskingRuleReader,
  wireCompanyMasking,
} from "../wiring/masking-rules.ts";
import { createApiApp } from "./app.ts";
import { registerAuditLogRoutesOn } from "./audit-log-wiring.ts";
import { generateWebSessionToken, hashWebSessionToken } from "./auth.ts";
import { registerReceiptRoutes } from "./routes/sessions/receipts.ts";

// The names the audit log and a receipt give, over the real policy and store.
// Every member here holds audit_log.read, so what differs between the three
// readers is only whom they are told of.
const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const ROUTINE = randomUUID();
const people = {
  /** The workspace's owner. */
  admin: randomUUID(),
  /** A member who administers the agent. */
  inside: randomUUID(),
  /** A member told nothing of the agent. */
  outside: randomUUID(),
};
type Person = keyof typeof people;
const key = { ofMember: randomUUID() };
const receipt = {
  call: randomUUID(),
  routine: randomUUID(),
  connection: randomUUID(),
  revoked: randomUUID(),
};
/** Receipts as earlier releases wrote them, under names since dropped. */
const formerReceipts = [
  {
    id: randomUUID(),
    operation: "create_agent_release",
    status: "succeeded" as const,
    targetRef: {
      resource: { kind: "agent", id: AGENT },
      workspace_id: WORKSPACE,
    },
    result: { release_id: "release-former", github_changed: true },
    error: null,
  },
  {
    id: randomUUID(),
    operation: "create_session",
    status: "failed" as const,
    targetRef: {
      resource: { kind: "agent", id: AGENT },
      workspace_id: WORKSPACE,
    },
    result: { release_id: "release-former" },
    error: {
      code: "RELEASE_SPEC_UNAVAILABLE",
      message: "The connection of the agent's settings is gone",
    },
  },
  {
    id: randomUUID(),
    operation: "update_installation_config",
    status: "succeeded" as const,
    targetRef: {
      resource: { kind: "workspace", id: WORKSPACE },
      workspace_id: WORKSPACE,
    },
    result: { changes: [{ key: "max_turn_seconds", from: 600, to: 900 }] },
    error: null,
  },
];
const keyReceipts = {
  "an owner's revoke": receipt.revoked,
  "the owner's create": randomUUID(),
  "the owner's revoke": randomUUID(),
};
const connectionReceipts = {
  create_api_connection: randomUUID(),
  update_api_connection: randomUUID(),
  set_api_connection_key: randomUUID(),
  delete_api_connection: randomUUID(),
};
const HOSTS = [{ host: "billing.example.invalid", port: 8443 }];

let client: PGlite;
let app: ReturnType<typeof createApiApp>;
const signedIn = new Map<string, ResolvedWebSession>();
const cookies = {} as Record<Person, string>;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows stand alone: no foreign keys.
  await client.exec("SET session_replication_role = replica");
  const db = drizzle(client, { schema }) as unknown as schema.Database;
  await db
    .insert(schema.workspaces)
    .values({ id: WORKSPACE, slug: "names", name: "Names" });
  for (const [who, id] of Object.entries(people) as [Person, string][]) {
    const role = who === "admin" ? "owner" : "member";
    await db
      .insert(schema.users)
      .values({ id, email: `${who}@example.invalid`, displayName: who });
    await db
      .insert(schema.memberships)
      .values({ workspaceId: WORKSPACE, userId: id, role });
    const token = generateWebSessionToken();
    cookies[who] = `${WEB_SESSION_COOKIE_NAME}=${token}`;
    signedIn.set(Buffer.from(hashWebSessionToken(token)).toString("hex"), {
      sessionId: randomUUID(),
      userId: id,
      email: `${who}@example.invalid`,
      displayName: who,
      locale: null,
      workspaceId: WORKSPACE,
      role,
      expiresAt: new Date(Date.now() + 600_000),
    });
  }
  await fixtureAgent(
    db,
    {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: await fixtureTeam(db, WORKSPACE),
      slug: "alpha",
      name: "Alpha",
    },
    { userId: people.inside },
  );
  await db.insert(schema.routines).values({
    id: ROUTINE,
    workspaceId: WORKSPACE,
    agentId: AGENT,
    name: "alpha digest",
    instructions: "list pull requests",
    schedule: { kind: "daily", time: "09:00" as never },
    timeZone: "Asia/Seoul" as never,
    installationId: randomUUID(),
    channelId: "C1",
    state: "on",
  });
  await db.insert(schema.apiKeys).values({
    id: key.ofMember,
    ownerId: WORKSPACE,
    workspaceId: WORKSPACE,
    keyHash: crypto.getRandomValues(new Uint8Array(32)),
    scopes: ["sessions:read"],
    kind: "personal",
    name: "laptop",
    createdByUserId: people.inside,
    revokedAt: new Date(),
  });
  const onWorkspace = {
    ownerId: WORKSPACE,
    status: "succeeded" as const,
    targetRef: {
      resource: { kind: "workspace", id: WORKSPACE },
      workspace_id: WORKSPACE,
    },
  };
  await db.insert(schema.receipts).values([
    ...formerReceipts.map((former) => ({ ...onWorkspace, ...former })),
    {
      ...onWorkspace,
      id: receipt.call,
      operation: "call_mcp",
      targetRef: { session_id: randomUUID(), turn_id: "1", request_id: null },
      result: {
        agent_id: AGENT,
        server_id: "tracker",
        tool: "create_issue",
        routine_id: ROUTINE,
      },
    },
    {
      ...onWorkspace,
      id: receipt.routine,
      operation: "create_routine",
      targetRef: {
        resource: { kind: "routine", id: ROUTINE },
        workspace_id: WORKSPACE,
      },
      result: {
        routine_id: ROUTINE,
        name: "alpha digest",
        channel_id: "C1",
      },
    },
    {
      ...onWorkspace,
      id: receipt.connection,
      operation: "create_api_connection",
      result: {
        connection_id: randomUUID(),
        agent_id: AGENT,
        name: "alpha billing",
        hosts: HOSTS,
      },
    },
    ...Object.entries(connectionReceipts).map(([operation, id]) => ({
      ...onWorkspace,
      id,
      operation,
      result: {
        connection_id: randomUUID(),
        name: "shared billing",
        hosts: HOSTS,
      },
    })),
    ...(["create_api_key", "revoke_api_key"] as const).map((operation) => ({
      ...onWorkspace,
      id: keyReceipts[
        operation === "create_api_key"
          ? "the owner's create"
          : "the owner's revoke"
      ],
      operation,
      actor: {
        principal: { kind: "user" as const, id: people.inside },
        actor_user_id: people.inside,
        agent_id: null,
      },
      targetRef: {
        resource: { kind: "api_key", id: key.ofMember },
        workspace_id: WORKSPACE,
      },
      result: {
        kind: "personal",
        name: "laptop",
        agent_id: null,
        scopes: ["sessions:read"],
      },
    })),
    {
      ...onWorkspace,
      id: receipt.revoked,
      operation: "revoke_api_key",
      actor: {
        principal: { kind: "user", id: people.admin },
        actor_user_id: people.admin,
        agent_id: null,
      },
      targetRef: {
        resource: { kind: "api_key", id: key.ofMember },
        workspace_id: WORKSPACE,
      },
      result: {
        kind: "personal",
        name: "laptop",
        agent_id: null,
        scopes: ["sessions:read"],
        by_admin: true,
        owner_user_id: people.inside,
        reason: "left on a shared machine",
      },
    },
  ]);
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    decisions: createPostgresDecisionLog(db),
    permissions: {
      sources: async (_workspaceId, userId) => [
        {
          action: "audit_log.read",
          effect: "allow",
          target: { kind: "user", id: userId },
          role_id: null,
        },
      ],
    },
  });
  const unused = {} as never;
  app = createApiApp({
    authorization,
    keyStore: { find: async () => null },
    identity: {
      resolveWebSession: async (hash: Uint8Array) =>
        signedIn.get(Buffer.from(hash).toString("hex")) ?? null,
      renewWebSession: async () => null,
    } as unknown as IdentityStore,
    registerRoutes: (router) => {
      registerAuditLogRoutesOn(db, router, authorization);
      registerReceiptRoutes(
        router,
        createSessionService({
          place: { observe: async () => {} },
          limits: {
            storageLimitBytes: 1,
            sessionCostLimitUsd: 1,
            sessionTokenLimit: null,
          },
          authorization,
          inputs: unused,
          controls: unused,
          catalog: { connections: {}, repositories: {} },
          reader: createPostgresSessionReader(db),
          rulesOf: wireCompanyMasking(db).rulesOf,
        }),
      );
    },
  });
});

afterAll(async () => {
  await client.close();
});

const read = (who: Person, path: string, accept = "application/json") =>
  app.request(path, { headers: { Cookie: cookies[who], Accept: accept } });

/** The log's receipts by id, as the list and as the export give them. */
async function logs(who: Person) {
  const listed = listAuditEventsResponseSchema.parse(
    await (await read(who, "/v1/audit/events?kind=receipt")).json(),
  );
  const exported = (
    await (
      await read(who, "/v1/audit/events?kind=receipt", AUDIT_EXPORT_MEDIA_TYPE)
    ).text()
  )
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line))
    .filter((line) => line.kind === "receipt")
    .map((line) => auditExportRowSchema.parse(line) as AuditEvent);
  return [listed.items, exported].map(
    (rows) => new Map(rows.map((row) => [row.id, row])),
  );
}

test.each([
  ["admin", { id: ROUTINE, name: "alpha digest" }],
  ["inside", { id: ROUTINE, name: "alpha digest" }],
  ["outside", { id: null, name: null }],
] as const)(
  "a call of a routine's run names the routine to %s as its own receipts do, in the list and the export",
  async (who, routine) => {
    for (const rows of await logs(who)) {
      expect(rows.get(receipt.call)?.routine).toEqual(routine);
      expect(rows.get(receipt.routine)?.target).toEqual({
        kind: "routine",
        ...routine,
      });
      expect(JSON.stringify([...rows.values()]).includes("alpha digest")).toBe(
        routine.name !== null,
      );
    }
  },
);

test.each(formerReceipts)(
  "a $operation receipt of an earlier release reads as it was stored, from the API, the list, its filter and the export",
  async ({ id, operation, status, result, error }) => {
    expect(
      getReceiptResponseSchema.parse(
        await (await read("admin", `/v1/receipts/${id}`)).json(),
      ),
    ).toMatchObject({ operation, status, result, error });
    for (const rows of await logs("admin")) {
      expect(rows.get(id)).toMatchObject({
        action: operation,
        outcome: status,
      });
    }
    const filtered = listAuditEventsResponseSchema.parse(
      await (
        await read("admin", `/v1/audit/events?action=${operation}`)
      ).json(),
    );
    expect(filtered.items.map((row) => row.id)).toEqual([id]);
  },
);

test("[보안] a routine's name is written in the log, its export and its receipt as the masking rules leave it", async () => {
  await client.query(
    "INSERT INTO masking_rules (id, workspace_id, name, regex, blocks_push) VALUES ($1, $2, 'Digest', 'digest', false)",
    [randomUUID(), WORKSPACE],
  );
  const finds = spyOn(maskingRuleReader, "find").mockImplementation(
    ruleFileFinder.find,
  );
  await client.query(
    "INSERT INTO masking_rule_sets (workspace_id) VALUES ($1)",
    [WORKSPACE],
  );
  try {
    const name = "alpha [Hidden value: Digest]";
    for (const who of ["admin", "inside"] as const) {
      for (const rows of await logs(who)) {
        expect(rows.get(receipt.call)?.routine).toEqual({ id: ROUTINE, name });
        expect(rows.get(receipt.routine)?.target).toMatchObject({ name });
        expect(JSON.stringify([...rows.values()])).not.toContain(
          "alpha digest",
        );
      }
      const one = await read(who, `/v1/receipts/${receipt.routine}`);
      expect(await one.json()).toMatchObject({ result: { name } });
    }
  } finally {
    finds.mockRestore();
    await client.exec(
      "DELETE FROM masking_rules; DELETE FROM masking_rule_sets;",
    );
  }
});

const REVOCATION = { name: "laptop", reason: "left on a shared machine" };

test.each([
  ["admin", REVOCATION],
  ["inside", REVOCATION],
  ["outside", { name: null, reason: null }],
] as const)(
  "a member's revoked key is named, and why it was, to %s only if they may list it; the row itself stays",
  async (who, told) => {
    for (const rows of await logs(who)) {
      const row = rows.get(receipt.revoked);
      expect(row?.key_revocation).toEqual(told);
      expect(row).toMatchObject({
        action: "revoke_api_key",
        actor: { user_id: people.admin },
        target: { kind: "api_key" },
        outcome: "succeeded",
      });
      expect(row?.at).toBeString();
      expect(
        JSON.stringify([...rows.values()]).includes(REVOCATION.reason),
      ).toBe(told.reason !== null);
    }
  },
);

test.each([
  ["admin", true],
  ["inside", true],
  ["outside", false],
] as const)(
  "a receipt on a routine, and the name of an agent's connection, are %s's as the agent is",
  async (who, told) => {
    const onRoutine = await read(who, `/v1/receipts/${receipt.routine}`);
    expect(onRoutine.status).toBe(told ? 200 : 404);
    expect((await onRoutine.text()).includes("alpha digest")).toBe(told);
    const { result } = getReceiptResponseSchema.parse(
      await (await read(who, `/v1/receipts/${receipt.connection}`)).json(),
    );
    expect(result).toMatchObject(
      told
        ? { agent_id: AGENT, name: "alpha billing", hosts: HOSTS }
        : { agent_id: null, name: null, hosts: null },
    );
  },
);

describe.each(Object.entries(keyReceipts))(
  "the receipt of %s of a member's key",
  (_, id) => {
    test.each([
      ["admin", 200],
      ["inside", 200],
      ["outside", 404],
    ] as const)("is there for %s as the log names it", async (who, status) => {
      const answer = await read(who, `/v1/receipts/${id}`);
      expect(answer.status).toBe(status);
      const text = await answer.text();
      for (const said of ["laptop", key.ofMember, "sessions:read"]) {
        expect(text.includes(said)).toBe(status === 200);
      }
      for (const rows of await logs(who)) {
        expect(rows.get(id)?.target.id).toBe(
          status === 200 ? key.ofMember : null,
        );
      }
    });
  },
);

test.each(
  Object.entries(connectionReceipts).flatMap(([operation, id]) =>
    (["admin", "inside", "outside"] as const).map(
      (who) => [operation, who, id] as const,
    ),
  ),
)(
  "a %s receipt of the workspace says to %s what the connection is only if they manage them",
  async (_operation, who, id) => {
    const answer = await read(who, `/v1/receipts/${id}`);
    expect(answer.status).toBe(200);
    expect(
      getReceiptResponseSchema.parse(await answer.json()).result,
    ).toMatchObject(
      who === "admin"
        ? { name: "shared billing", hosts: HOSTS }
        : { name: null, hosts: null },
    );
  },
);
