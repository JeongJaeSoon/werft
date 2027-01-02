import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  AUDIT_EXPORT_MEDIA_TYPE,
  type AuditEvent,
  auditExportRowSchema,
  getReceiptResponseSchema,
  listAuditEventsResponseSchema,
  type ResourceKind,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  createAuthorizationPolicy,
  createSessionService,
  type IdentityStore,
  type ResolvedWebSession,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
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
/** What a key of the agent was refused. */
const refusal = randomUUID();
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
const HOSTS = [{ host: "billing.example.invalid", port: 8443 }] as const;
/** One each of what a receipt holds that not all its readers are told. */
const told = {
  /** A setting `outside` changed. */
  ofOutside: randomUUID(),
  directory: randomUUID(),
  hiding: randomUUID(),
  binding: randomUUID(),
  channels: randomUUID(),
  team: randomUUID(),
  wait: randomUUID(),
  toolRules: randomUUID(),
  /** Of `inside`'s own connection. */
  ownTools: randomUUID(),
};
/** Of `inside`'s accounts and connections, and beside them others' tokens. */
const personal = {
  /** By `admin`, on the account of `inside`. */
  linked: randomUUID(),
  unlinked: randomUUID(),
  connected: randomUUID(),
  disconnected: randomUUID(),
  disconnectedOfAgent: randomUUID(),
  disconnectedOfWorkspace: randomUUID(),
  ended: randomUUID(),
  /** It does not say whose it was. */
  endedOfNobody: randomUUID(),
  endedOfAgent: randomUUID(),
  endedOfWorkspace: randomUUID(),
};
const ACCOUNT = {
  provider: "github",
  external_tenant: "tenant-of-inside",
  external_user_id: "account-of-inside",
  login: "login-of-inside",
};
const OWN_SERVER = "server-of-inside";
const MAIL_DOMAIN = "directory.example.invalid";
const by = (id: string) => ({
  principal: { kind: "user" as const, id },
  actor_user_id: id,
  agent_id: null,
});
const on = (kind: ResourceKind, id: string = randomUUID()) => ({
  resource: { kind, id },
  workspace_id: WORKSPACE,
});
/** C2PRIVATE has `inside` in it alone; every other channel is public. */
const channelTold = (channelId: string, userId: string | null) =>
  channelId === "C2PRIVATE" && userId !== people.inside
    ? { name: null, is_private: true }
    : { name: "named", is_private: channelId === "C2PRIVATE" };

let client: PGlite;
let app: ReturnType<typeof createApiApp>;
const signedIn = new Map<string, ResolvedWebSession>();
const cookies = {} as Record<Person, string>;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows stand alone: no foreign keys.
  await client.exec("SET session_replication_role = replica");
  const db = drizzle(client, { schema: tables }) as unknown as schema.Database;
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
  const teamId = await fixtureTeam(db, WORKSPACE);
  await db.insert(schema.memberTeamMembers).values({
    id: randomUUID(),
    teamId,
    workspaceId: WORKSPACE,
    userId: people.inside,
    role: "manager",
  });
  await fixtureAgent(
    db,
    {
      id: AGENT,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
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
    {
      ...onWorkspace,
      id: told.ofOutside,
      operation: "set_web_search",
      actor: by(people.outside),
      status: "failed",
      result: { domain: "intranet.example.invalid" },
      error: {
        code: "BAD_REQUEST",
        message: "intranet.example.invalid is ours",
      },
    },
    {
      ...onWorkspace,
      id: told.directory,
      operation: "connect_login_directory",
      actor: by(people.admin),
      result: {
        provider_id: "sso",
        kind: "google",
        account_email: `it-admin@${MAIL_DOMAIN}`,
      },
    },
    {
      ...onWorkspace,
      id: told.hiding,
      operation: "hide_conversation",
      actor: by(people.inside),
      targetRef: { session_id: null, turn_id: null, request_id: null } as never,
      result: { hidden_id: randomUUID(), topic_id: randomUUID() },
    },
    {
      ...onWorkspace,
      id: told.binding,
      operation: "set_surface_binding",
      targetRef: on("surface_binding"),
      result: { agent_id: AGENT, channel_id: "C2PRIVATE" },
    },
    {
      ...onWorkspace,
      id: told.channels,
      operation: "set_routine_channels",
      targetRef: on("routine", ROUTINE),
      result: {
        channel_ids_before: ["C1"],
        channel_ids_after: ["C1", "C2PRIVATE"],
      },
    },
    {
      ...onWorkspace,
      id: told.team,
      operation: "set_team_managing_channel",
      targetRef: on("team", teamId),
      result: { from: "C1", to: "C2PRIVATE" },
    },
    {
      ...onWorkspace,
      id: told.wait,
      operation: "cancel_wait",
      targetRef: on("agent", AGENT),
      result: {
        cancelled: 1,
        session_id: randomUUID(),
        conversation_id: randomUUID(),
      },
    },
    {
      ...onWorkspace,
      id: told.toolRules,
      operation: "set_workspace_mcp_tools",
      actor: by(people.admin),
      result: { server_id: "tracker", before: {}, after: {} },
    },
    {
      ...onWorkspace,
      id: told.ownTools,
      operation: "set_workspace_mcp_tools",
      actor: by(people.inside),
      result: {
        server_id: "tracker",
        subject: `user:${people.inside}`,
        turned_on: 1,
      },
    },
    ...(
      [
        ["linked", "link_account", people.admin],
        ["unlinked", "unlink_account", people.inside],
      ] as const
    ).map(([of, operation, actor]) => ({
      ...onWorkspace,
      id: personal[of],
      operation,
      actor: by(actor),
      targetRef: { user_id: people.inside, workspace_id: WORKSPACE },
      result: ACCOUNT,
    })),
    ...(
      [
        ["connected", "connect_workspace_mcp_server"],
        ["disconnected", "disconnect_workspace_mcp_server"],
      ] as const
    ).map(([of, operation]) => ({
      ...onWorkspace,
      id: personal[of],
      operation,
      actor: by(people.inside),
      result: { subject: `user:${people.inside}`, name: OWN_SERVER },
    })),
    {
      ...onWorkspace,
      id: personal.disconnectedOfAgent,
      operation: "disconnect_workspace_mcp_server",
      actor: by(people.admin),
      targetRef: on("agent", AGENT),
      result: { subject: `agent:${AGENT}`, name: "agent's" },
    },
    {
      ...onWorkspace,
      id: personal.disconnectedOfWorkspace,
      operation: "disconnect_workspace_mcp_server",
      actor: by(people.admin),
      result: { name: "shared" },
    },
    ...(
      [
        ["ended", { subject: `user:${people.inside}`, name: OWN_SERVER }],
        ["endedOfNobody", { name: OWN_SERVER }],
        ["endedOfAgent", { subject: `agent:${AGENT}`, name: "agent's" }],
        ["endedOfWorkspace", { subject: "workspace", name: "shared" }],
      ] as const
    ).map(([of, result]) => ({
      ...onWorkspace,
      id: personal[of],
      operation: "revoke_mcp_token",
      result: { ...result, outcome: "no_way" },
    })),
  ]);
  await db.insert(schema.authzDecisions).values({
    id: refusal,
    ownerId: WORKSPACE,
    principalKind: "api_key",
    principalId: randomUUID(),
    agentId: AGENT,
    surface: { kind: "api" },
    action: "session.submit",
    resourceKind: "session",
    outcome: "deny",
    reasonCode: "agent_ceiling",
    policyVersion: "m17",
    requestId: randomUUID(),
  });
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    sessions: createPostgresSessionShareStore(db),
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
          slackChannels: {
            named: async (asked) =>
              channelTold(asked.channelId, asked.viewerUserId),
            botName: async () => null,
          },
          managingChannels: async ({ actor }, ids) =>
            ids.map((id) => channelTold(id, actor?.userId ?? null)),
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

test.each([
  ["admin", true],
  ["inside", true],
  ["outside", false],
] as const)(
  "the agent that acted is %s's to know as the agent is, in the list, the export, the filter and the count",
  async (who, told) => {
    const log = (query: string, accept?: string) =>
      read(who, `/v1/audit/events${query}`, accept);
    const listOf = async (query: string) =>
      listAuditEventsResponseSchema.parse(await (await log(query)).json())
        .items;
    const exportOf = async (query: string) =>
      (await (await log(query, AUDIT_EXPORT_MEDIA_TYPE)).text())
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((line) => line.kind !== "end") as AuditEvent[];
    const acted = [refusal, receipt.call].sort();
    for (const rows of [await listOf("?limit=100"), await exportOf("")]) {
      for (const id of acted) {
        const actor = rows.find((row) => row.id === id)?.actor;
        expect(actor?.agent_id).toBe(told ? AGENT : null);
        expect(actor?.agent_hidden).toBe(told ? undefined : true);
      }
      // A row no agent acted in is not marked.
      expect(
        rows.find((row) => row.id === receipt.revoked)?.actor,
      ).not.toHaveProperty("agent_hidden");
      expect(JSON.stringify(rows).includes(AGENT)).toBe(told);
    }
    const asked = `?agent_id=${AGENT}`;
    for (const rows of [await listOf(asked), await exportOf(asked)]) {
      expect(rows.map(({ id }) => id).sort()).toEqual(told ? acted : []);
    }
    const counted = async (agentId: string) =>
      (await read(who, `/v1/audit/events/counts?agent_id=${agentId}`)).json();
    const found = await counted(AGENT);
    expect(found.total.count).toBe(told ? acted.length : 0);
    if (!told) expect(found).toEqual(await counted(randomUUID()));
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
    const onConnection = await read(who, `/v1/receipts/${receipt.connection}`);
    expect(onConnection.status).toBe(told ? 200 : 404);
    expect((await onConnection.text()).includes("alpha billing")).toBe(told);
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
  "a %s receipt of the workspace is there for %s only if they manage the connections",
  async (_operation, who, id) => {
    const answer = await read(who, `/v1/receipts/${id}`);
    expect(answer.status).toBe(who === "admin" ? 200 : 404);
    for (const said of ["shared billing", HOSTS[0].host]) {
      expect((await answer.clone().text()).includes(said)).toBe(
        who === "admin",
      );
    }
  },
);

/** All of an answer but the id of the request it answers. */
async function answerTo(who: Person, id: string) {
  const answer = await read(who, `/v1/receipts/${id}`);
  const requestId = answer.headers.get("x-request-id") ?? "";
  return {
    status: answer.status,
    headers: Object.fromEntries(
      [...answer.headers].filter(([name]) => name !== "x-request-id"),
    ),
    body: (await answer.text()).replaceAll(requestId, ""),
  };
}

test("a failed receipt gives one error code in the list, the export and its own read, its message in its own read alone, and a succeeded one gives none", async () => {
  const failed = formerReceipts.find((one) => one.status === "failed");
  const done = formerReceipts.find((one) => one.status === "succeeded");
  if (!failed?.error || !done) throw new Error("the fixture has both");
  const own = getReceiptResponseSchema.parse(
    await (await read("admin", `/v1/receipts/${failed.id}`)).json(),
  );
  expect(own.error).toEqual(failed.error);
  for (const rows of await logs("admin")) {
    expect(rows.get(failed.id)?.reason_code).toBe(failed.error.code);
    expect(JSON.stringify([...rows.values()])).not.toContain(
      failed.error.message,
    );
    expect(rows.get(done.id)?.reason_code).toBeNull();
  }
});

test("to who may list the audit log and no more, a receipt not theirs is as one that is not there, to the letter", async () => {
  const missing = await answerTo("outside", randomUUID());
  expect(missing.status).toBe(404);
  const [, exported] = await logs("outside");
  for (const id of Object.values(told)) expect(exported?.has(id)).toBe(true);
  for (const id of exported?.keys() ?? []) {
    if (id === told.ofOutside) continue;
    expect([id, await answerTo("outside", id)]).toEqual([id, missing]);
  }
});

test("who did it reads it whole while they may see it, and after that how it ended", async () => {
  const roleOf = (role: string) =>
    client.query(
      "UPDATE memberships SET role = $1 WHERE user_id = $2 AND workspace_id = $3",
      [role, people.outside, WORKSPACE],
    );
  const own = async () =>
    getReceiptResponseSchema.parse(
      await (await read("outside", `/v1/receipts/${told.ofOutside}`)).json(),
    );
  await roleOf("owner");
  const whole = await own();
  expect(whole).toMatchObject({
    status: "failed",
    result: { domain: "intranet.example.invalid" },
    error: { code: "BAD_REQUEST", message: "intranet.example.invalid is ours" },
  });
  await roleOf("member");
  const outcome = await own();
  expect(outcome).toEqual({
    ...whole,
    result: null,
    error: { code: "BAD_REQUEST", message: expect.any(String) },
  });
  expect(JSON.stringify(outcome)).not.toContain("intranet");
});

test("hiding a conversation that has no session is as one that is not there, and its hider reads how it ended", async () => {
  const missing = await answerTo("admin", randomUUID());
  expect(await answerTo("admin", told.hiding)).toEqual(missing);
  expect(
    getReceiptResponseSchema.parse(
      JSON.parse((await answerTo("inside", told.hiding)).body),
    ),
  ).toMatchObject({ status: "succeeded", result: null });
});

test.each([
  ["toolRules", "admin", "inside", { after: {} }],
  ["ownTools", "inside", "admin", { turned_on: 1 }],
] as const)(
  "%s is read by %s, and to %s is as one that is not there",
  async (of, reader, other, result) => {
    const { body } = await answerTo(reader, told[of]);
    expect(getReceiptResponseSchema.parse(JSON.parse(body))).toMatchObject({
      result,
    });
    expect(await answerTo(other, told[of])).toEqual(
      await answerTo(other, randomUUID()),
    );
  },
);

test("a linked account is read by whose it is, and by who linked it for them only how it ended", async () => {
  const receiptFor = async (who: Person, id: string) =>
    getReceiptResponseSchema.parse(JSON.parse((await answerTo(who, id)).body));
  for (const id of [personal.linked, personal.unlinked]) {
    expect((await receiptFor("inside", id)).result).toEqual(ACCOUNT);
  }
  expect(await answerTo("admin", personal.unlinked)).toEqual(
    await answerTo("admin", randomUUID()),
  );
  expect(await receiptFor("admin", personal.linked)).toMatchObject({
    status: "succeeded",
    result: null,
  });
});

const OWN_WORDS = [
  OWN_SERVER,
  ACCOUNT.login,
  ACCOUNT.external_user_id,
  ACCOUNT.external_tenant,
];

test.each(["admin", "inside", "outside"] as const)(
  "the list and the export tell %s who linked or connected an account of their own and when, not which",
  async (who) => {
    for (const rows of await logs(who)) {
      const said = JSON.stringify([...rows]);
      for (const word of OWN_WORDS) expect(said).not.toContain(word);
      for (const [of, action, actor] of [
        ["linked", "link_account", people.admin],
        ["unlinked", "unlink_account", people.inside],
        ["connected", "connect_workspace_mcp_server", people.inside],
        ["disconnected", "disconnect_workspace_mcp_server", people.inside],
      ] as const) {
        expect(rows.get(personal[of])).toMatchObject({
          action,
          actor: { user_id: actor },
          outcome: "succeeded",
          at: expect.any(String),
        });
      }
      for (const [of, layer] of [
        ["connected", "user"],
        ["disconnected", "user"],
        ["disconnectedOfAgent", "agent"],
        ["disconnectedOfWorkspace", "workspace"],
      ] as const) {
        expect(rows.get(personal[of])).toMatchObject({
          connection_layer: layer,
        });
      }
      expect(rows.get(personal.linked)).not.toHaveProperty("connection_layer");
      for (const [of, server] of [
        ["ended", null],
        ["endedOfNobody", null],
        ["endedOfAgent", "agent's"],
        ["endedOfWorkspace", "shared"],
      ] as const) {
        expect(rows.get(personal[of])).toMatchObject({
          action: "revoke_mcp_token",
          token_revocation: { server, outcome: "no_way" },
        });
      }
    }
  },
);

test.each(OWN_WORDS)(
  "no filter of the log, its count or its people finds a row by %s",
  async (word) => {
    for (const filter of ["action", "outcome", "justification_category"]) {
      const query = `${filter}=${encodeURIComponent(word)}`;
      expect(
        (await (await read("admin", `/v1/audit/events?${query}`)).json()).items,
      ).toEqual([]);
      expect(
        (await (await read("admin", `/v1/audit/events/counts?${query}`)).json())
          .total,
      ).toEqual({ count: 0, more: false });
    }
    // Nothing else of a row can be asked for.
    for (const path of ["events", "events/counts"]) {
      for (const filter of ["q", "server", "target"]) {
        expect(
          (await read("admin", `/v1/audit/${path}?${filter}=${word}`)).status,
        ).toBe(400);
      }
    }
    expect(
      await (await read("admin", "/v1/audit/actors")).text(),
    ).not.toContain(word);
  },
);

test("no answer about following a login directory says whose account it was connected with", async () => {
  const one = getReceiptResponseSchema.parse(
    await (await read("admin", `/v1/receipts/${told.directory}`)).json(),
  );
  expect(one.actor?.actor_user_id).toBe(people.admin);
  expect(one.result).toEqual({ provider_id: "sso", kind: "google" });
  const rows = await logs("admin");
  for (const listed of rows) expect(listed.has(told.directory)).toBe(true);
  expect(JSON.stringify([one, rows.map((row) => [...row])])).not.toContain(
    MAIL_DOMAIN,
  );
});

test.each([
  ["inside", "C2PRIVATE", ["C1", "C2PRIVATE"]],
  // An owner who is not in the channel, for all they manage the agent and the team.
  ["admin", null, ["C1"]],
] as const)(
  "a private channel's id is told %s only if they are in it, and no list of the audit log says it",
  async (who, channel, channels) => {
    const resultOf = async (id: string) =>
      getReceiptResponseSchema.parse(
        await (await read(who, `/v1/receipts/${id}`)).json(),
      ).result;
    expect(await resultOf(told.binding)).toEqual({
      agent_id: AGENT,
      channel_id: channel,
    });
    expect(await resultOf(told.channels)).toEqual({
      channel_ids_before: ["C1"],
      channel_ids_after: channels,
    });
    expect(await resultOf(told.team)).toEqual({ from: "C1", to: channel });
    expect(
      JSON.stringify((await logs(who)).map((rows) => [...rows])),
    ).not.toContain("C2PRIVATE");
  },
);

test("a receipt on an agent names a session and a conversation only to who sees them", async () => {
  const { result } = getReceiptResponseSchema.parse(
    await (await read("admin", `/v1/receipts/${told.wait}`)).json(),
  );
  expect(result).toEqual({
    cancelled: 1,
    session_id: null,
    conversation_id: null,
  });
});
