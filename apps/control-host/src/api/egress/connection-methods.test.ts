import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type CreateApiConnectionRequest,
  type EgressEntryMethod,
  PACKAGE_FILE_HOSTS,
  type UpdateApiConnectionRequest,
} from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  agentReleases,
  agents,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresApiConnectionStore,
  egressBundleEntries,
  providerConnections,
  sessions,
  workerCredentials,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  fixtureTeam,
  joinFixtureTeam,
} from "@werft-ai/db/testing/fixture-team";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { idOf, person } from "@werft-ai/db/testing/people";
import {
  claimedSession,
  sampleAppCatalog,
} from "@werft-ai/db/testing/sessions";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import {
  apiConnectionStandIn,
  apiConnectionStandInKey,
  type Caller,
  createApiConnectionService,
  createAuthorizationPolicy,
  hashToken,
  SecretKey,
} from "@werft-ai/platform";
import { openTools } from "@werft-ai/platform/testing/session-tools";
import {
  ENTRY_METHODS,
  type EntryRule,
  judgeEntryRequest,
} from "@werft-ai/system/entry-rules";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordingLogger } from "../../testing/listener-refusal.ts";
import { routeEgressReports } from "./egress-forward.ts";

// Which requests a saved key goes out with, from the console's own request
// body to what the authorizer answers the egress proxy for each request.

const SERVICE = "api.service.invalid";
/** Where `allow`, `save` and `send` go; a test may set another. */
let HOST = SERVICE;
let PORT = 443;
const CLIENT = "10.0.3.2";
const secretKey = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
const listenerToken = randomBytes(24).toString("hex");
const workerToken = randomBytes(24).toString("hex");

let client: PGlite;
let db: schema.Database;
let world: Awaited<ReturnType<typeof running>>;
/** What the session's channels let it use; a test may set another. */
let tools = openTools;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  HOST = SERVICE;
  PORT = 443;
  tools = openTools;
  world = await running();
});

afterEach(async () => {
  await client.close();
});

/** A running session, its workspace's owner and its agent's manager. */
async function running() {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const worker = await claimedSession(db, gateway, testCaller(randomUUID()));
  await gateway.nextInput(worker.principal, worker.scope);
  const { sessionId } = worker;
  const [agent] = await db
    .select({ id: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  if (!agent) throw new Error("the session has no agent");
  const { id: agentId, workspaceId } = agent;
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  await db
    .update(workerCredentials)
    .set({ tokenHash: hashToken(workerToken), binding: CLIENT })
    .where(
      and(
        eq(workerCredentials.attemptId, worker.scope.attempt_id),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  const admin = await person(db, workspaceId, "owner");
  const agentAdmin = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(agentAdmin));
  return { sessionId, workspaceId, agentId, admin, agentAdmin };
}

const service = () =>
  createApiConnectionService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    }),
    store: createPostgresApiConnectionStore(db, secretKey),
  });

type Saved = { id: string; value: string };

/** Saves a key as the console's form sends it, with what `more` adds. */
async function save(
  by: Caller,
  agentId: string | null,
  more: Pick<CreateApiConnectionRequest, "methods" | "path_patterns"> = {},
  { name = "SERVICE_KEY", host = HOST } = {},
): Promise<Saved> {
  const value = `not-a-real-key-${randomUUID()}`;
  const { id } = await service().create(by, agentId, {
    name,
    hosts: [{ host, port: PORT }],
    fields: [{ field_no: 1, env_name: name, placement: "bearer", value }],
    ...more,
  });
  return { id, value };
}

/** Changes a workspace key's rules as the console does: on what it lists. */
async function change(
  id: string,
  rules: Pick<UpdateApiConnectionRequest, "methods" | "path_patterns">,
) {
  const { connections } = await service().list(world.admin);
  const listed = connections.find((one) => one.id === id);
  await service().update(world.admin, id, {
    ...rules,
    expected_rules: {
      methods: listed?.methods ?? null,
      path_patterns: listed?.path_patterns ?? [],
      follows_allowed: listed?.follows_allowed ?? false,
    },
  });
}

const allow = (methods?: EgressEntryMethod[], pathPatterns?: string[]) =>
  fixtureEgressEntry(db, {
    workspaceId: world.workspaceId,
    host: HOST,
    ...(methods === undefined ? {} : { methods }),
    ...(pathPatterns === undefined ? {} : { pathPatterns }),
  });

const EVERY: EntryRule = { kind: "allow", methods: null, pathPatterns: [] };
type AnswerRule = {
  kind: "allow" | "block";
  methods: string[] | null;
  path_patterns: string[];
};
const ruleOf = ({ path_patterns, ...rule }: AnswerRule): EntryRule => ({
  ...rule,
  pathPatterns: path_patterns,
});

/**
 * One request with the key's stand-in (or none), asked about as the egress
 * proxy asks: "sent" once the answer holds the real value, "keyless" when it
 * goes out without one, else why not.
 */
async function send(
  key: Saved | null,
  method: string,
  path = "/v1/things",
): Promise<string> {
  const serve = routeEgressReports(
    {
      db,
      logger: recordingLogger().logger,
      tools,
      github: {},
      secretKey,
      token: listenerToken,
      installationHosts: async () => [],
      objectStoreUrl: null,
    },
    async () => new Response(null, { status: 418 }),
  );
  const ask = async (route: string, body: object) => {
    const response = await serve(
      new Request(`http://authorizer.internal${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${listenerToken}` },
        body: JSON.stringify({
          token: workerToken,
          host: HOST,
          port: PORT,
          client: CLIENT,
          ...body,
        }),
      }),
    );
    return response.json();
  };
  const opened = (await ask("/forward", {
    features: ["entry-rules", "reads-only", "api-connections"],
  })) as {
    decision: string;
    reason?: string;
    rules?: AnswerRule[];
    connection?: { headers: string[]; asks_beyond_rules?: true };
  };
  if (opened.decision !== "allow") return opened.reason ?? "denied";
  const request = { methods: [method], path, rawPath: path };
  const verdict = judgeEntryRequest(
    opened.rules?.map(ruleOf) ?? [EVERY],
    request,
  );
  if (
    !verdict.pass &&
    (verdict.reason === "blocked" || !opened.connection?.asks_beyond_rules)
  ) {
    return `rules: ${verdict.reason}`;
  }
  if (opened.connection === undefined) return "without asking";
  const answer = (await ask("/connection-request", {
    methods: [method],
    path,
    raw_path: path,
    recorded_path: path,
    ...(verdict.pass ? {} : { beyond_rules: true }),
    headers:
      key === null
        ? {}
        : {
            authorization: `Bearer ${apiConnectionStandIn(
              await apiConnectionStandInKey(secretKey),
              { sessionId: world.sessionId, connectionId: key.id, fieldNo: 1 },
              { fakePrefix: "", fakeLength: null },
            )}`,
          },
  })) as { decision: string; reason?: string; headers?: object };
  if (answer.decision !== "allow") return answer.reason ?? "denied";
  if (key === null) return "keyless";
  expect(answer.headers).toEqual({ authorization: `Bearer ${key.value}` });
  return "sent";
}

const close = (row: string) =>
  db.delete(egressBundleEntries).where(eq(egressBundleEntries.id, row));

const READS: EgressEntryMethod[] = ["GET", "HEAD", "OPTIONS"];
/** What the console sends for "all requests". */
const ALL = [...ENTRY_METHODS];

test("[보안] an agent's key saved from the console goes as far as the allowed address does, by method and path together", async () => {
  const key = await save(world.agentAdmin, world.agentId);
  expect(await send(key, "GET")).not.toBe("sent");

  const reads = await allow(READS);
  expect(await send(key, "GET")).toBe("sent");
  expect(await send(key, "POST")).toBe("method");
  await close(reads);

  const posts = await allow(["POST"], ["^/v1/"]);
  expect(await send(key, "POST")).toBe("sent");
  expect(await send(key, "POST", "/v2/things")).toBe("path");
  const other = await allow(READS, ["^/v2/"]);
  expect(await send(key, "GET", "/v2/things")).toBe("sent");
  expect(await send(key, "POST", "/v2/things")).not.toBe("sent");
  await close(posts);
  expect(await send(key, "POST")).not.toBe("sent");
  await close(other);
  expect(await send(key, "GET", "/v2/things")).not.toBe("sent");

  await allow();
  expect(await send(key, "POST")).toBe("sent");
});

test("[보안] a workspace's key goes with reads, with what an allowed address opens too, and with every request once set so", async () => {
  const key = await save(world.admin, null);
  expect(await send(key, "GET")).toBe("sent");
  expect(await send(key, "POST")).toBe("method");
  expect(await send(null, "GET")).toBe("keyless");

  const row = await allow(["POST"], ["^/v1/"]);
  expect(await send(key, "POST")).toBe("sent");
  expect(await send(key, "GET", "/v2/things")).toBe("sent");
  expect(await send(key, "POST", "/v2/things")).not.toBe("sent");
  await close(row);
  expect(await send(key, "POST")).toBe("method");

  await change(key.id, { methods: ALL });
  expect(await send(key, "POST")).toBe("sent");
  await change(key.id, { methods: null });
  expect(await send(key, "POST")).toBe("method");
  expect(await send(key, "GET")).toBe("sent");
});

test("[보안] an agent's key goes only with requests an owner opened: by an allowed address, or by the workspace's key of its name at its address", async () => {
  const theirs = await save(world.admin, null);
  const mine = await save(world.agentAdmin, world.agentId);
  expect(await send(mine, "GET")).toBe("sent");
  expect(await send(mine, "POST")).toBe("method");
  await change(theirs.id, { methods: ALL });
  expect(await send(mine, "POST")).toBe("sent");
  await change(theirs.id, {
    methods: ["POST"],
    path_patterns: ["^/v1/"],
  });
  expect(await send(mine, "POST")).toBe("sent");
  expect(await send(mine, "POST", "/v2/things")).not.toBe("sent");
  expect(await send(mine, "GET")).not.toBe("sent");

  await service().remove(world.agentAdmin, world.agentId, mine.id);
  const named = await save(world.agentAdmin, world.agentId, {
    methods: ["GET", "POST"],
  });
  await change(theirs.id, { methods: null });
  expect(await send(named, "GET")).toBe("sent");
  expect(await send(named, "POST")).toBe("method");
});

test("[보안] an agent's key an owner saved goes with what it opens itself, an allowed address opens, or the workspace's key of its name opens", async () => {
  const mine = await save(world.admin, world.agentId);
  expect(await send(mine, "GET")).toBe("sent");
  expect(await send(mine, "POST")).toBe("method");
  const row = await allow(["POST"], ["^/v1/"]);
  expect(await send(mine, "POST")).toBe("sent");
  expect(await send(mine, "POST", "/v2/things")).not.toBe("sent");
  await close(row);
  expect(await send(mine, "POST")).toBe("method");

  const theirs = await save(world.admin, null, {
    methods: ["POST"],
    path_patterns: ["^/v1/"],
  });
  expect(await send(mine, "POST")).toBe("sent");
  expect(await send(mine, "POST", "/v2/things")).not.toBe("sent");
  expect(await send(mine, "PUT")).not.toBe("sent");
  expect(await send(mine, "GET", "/v2/things")).toBe("sent");
  expect(await send(mine, "GET", "/v2/group%2Fthing")).toBe("sent");
  expect(await send(mine, "POST", "/v1/group%2Fthing")).toBe("traversal");
  await change(theirs.id, { methods: ALL });
  expect(await send(mine, "PUT")).toBe("sent");
  // The paths stay as they were until they are changed themselves.
  expect(await send(mine, "PUT", "/v2/things")).not.toBe("sent");
  await change(theirs.id, { path_patterns: [] });
  expect(await send(mine, "PUT", "/v2/things")).toBe("sent");

  await service().remove(world.admin, world.agentId, mine.id);
  const named = await save(world.admin, world.agentId, { methods: ["GET"] });
  expect(await send(named, "GET")).toBe("sent");
  expect(await send(named, "POST")).toBe("key_rules");
});

test.each([{ name: "OTHER_KEY" }, { host: "other.service.invalid" }])(
  "[보안] a workspace's key of another name or address opens nothing to an agent's: %o",
  async (other) => {
    await save(world.admin, null, { methods: ALL }, other);
    const mine = await save(world.agentAdmin, world.agentId);
    expect(await send(mine, "GET")).not.toBe("sent");
    expect(await send(mine, "POST")).not.toBe("sent");
  },
);

test("[보안] a key whose methods or paths were named goes with those alone, whatever the address allows", async () => {
  await allow();
  const key = await save(world.admin, null, { methods: READS });
  expect(await send(key, "GET")).toBe("sent");
  expect(await send(key, "POST")).toBe("key_rules");
  await change(key.id, {
    methods: ["POST"],
    path_patterns: ["^/v1/"],
  });
  expect(await send(key, "POST")).toBe("sent");
  expect(await send(key, "GET")).toBe("key_rules");
  expect(await send(key, "POST", "/v2/things")).toBe("key_rules");
});

test("[보안] a key given paths and no methods goes with reads of those paths alone, whatever else opens the address", async () => {
  await allow();
  await save(world.admin, null, { methods: ALL });
  for (const by of [world.agentAdmin, world.admin]) {
    const key = await save(by, world.agentId, { path_patterns: ["^/v1/"] });
    expect(await send(key, "GET")).toBe("sent");
    expect(await send(key, "POST")).toBe("key_rules");
    expect(await send(key, "GET", "/v2/things")).toBe("key_rules");
    await service().remove(by, world.agentId, key.id);
  }
});

test("[보안] GitHub's API is only read without an allowed address, and with one a request that carries no key is held to its methods and paths", async () => {
  HOST = "api.github.com";
  expect(await send(null, "GET", "/repos/acme/app")).toBe("keyless");
  expect(await send(null, "POST", "/graphql")).toBe("keyless");
  expect(await send(null, "POST", "/repos/acme/app")).toBe("github_read_only");
  const reads = await allow(["GET"], ["^/repos/acme/"]);
  expect(await send(null, "GET", "/repos/acme/app")).toBe("keyless");
  expect(await send(null, "POST", "/repos/acme/app")).toBe("method");
  expect(await send(null, "GET", "/user")).toBe("path");
  await close(reads);
  await allow(["POST"], ["^/repos/acme/"]);
  expect(await send(null, "POST", "/repos/acme/app")).toBe("keyless");
});

test("[보안] at a model's endpoint a key goes with what the entry naming it allows, not with what a wildcard's does", async () => {
  await db.insert(providerConnections).values({
    id: "conn_model",
    definition: {
      kind: "anthropic",
      endpoint: `https://${HOST}`,
      auth: { kind: "api_key", stored: "connection:model" },
    },
    credentialSource: "stored",
    origin: "import",
  });
  const key = await save(world.agentAdmin, world.agentId);
  await allow(["GET"]);
  await fixtureEgressEntry(db, {
    workspaceId: world.workspaceId,
    host: "*.service.invalid",
  });
  expect(await send(key, "GET")).toBe("sent");
  expect(await send(key, "POST")).toBe("method");
});

describe("[보안] the host a registry's downloads come from", () => {
  const NPM = "npm.pkg.github.com";
  const NPM_FILES = PACKAGE_FILE_HOSTS[NPM] ?? "";
  const GEMS = "rubygems.pkg.github.com";
  const GEM_FILES = PACKAGE_FILE_HOSTS[GEMS] ?? "";
  const npm = (by = world.admin, agentId: string | null = null, name = "NPM") =>
    save(by, agentId, {}, { name, host: NPM });
  /** A request to the host that carries a stand-in, or none. */
  const at = (host: string, method = "GET", key: Saved | null = null) => {
    HOST = host;
    return send(key, method);
  };
  // No request is asked about there, so no value is ever put in one.
  const OPEN = "without asking";

  test.each([
    [NPM, NPM_FILES, GEM_FILES],
    [GEMS, GEM_FILES, NPM_FILES],
  ])(
    "%s: a secret opens it to GET and HEAD alone, with no value, and opens no other registry's",
    async (host, files, others) => {
      expect(await at(files)).toBe("not_listed");
      const key = await save(world.admin, null, { methods: ALL }, { host });
      expect(await at(files)).toBe(OPEN);
      expect(await at(files, "HEAD")).toBe(OPEN);
      expect(await at(files, "GET", key)).toBe(OPEN);
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
        expect([method, await at(files, method)]).toEqual([
          method,
          "rules: method",
        ]);
      expect(await at(others)).toBe("not_listed");
      expect(await at(host, "GET", key)).toBe("sent");
      const [line] = await db
        .select({ allowedBy: tables.egressAccesses.allowedBy })
        .from(tables.egressAccesses)
        .where(eq(tables.egressAccesses.host, files));
      expect(line).toEqual({ allowedBy: host });
    },
  );

  test("a session that runs is shut out of it once the secret is deleted, and not before the last one for the registry", async () => {
    const one = await npm();
    const two = await npm(world.admin, world.agentId, "NPM_OF_AGENT");
    expect(await at(NPM_FILES)).toBe(OPEN);
    await service().remove(world.admin, null, one.id);
    expect(await at(NPM_FILES)).toBe(OPEN);
    await service().remove(world.admin, world.agentId, two.id);
    expect(await at(NPM_FILES)).toBe("not_listed");
  });

  test("a session that runs is shut out of it once its agent uses another secret in the secret's place", async () => {
    await npm();
    expect(await at(NPM_FILES)).toBe(OPEN);
    await save(world.agentAdmin, world.agentId, {}, { name: "NPM" });
    expect(await at(NPM_FILES)).toBe("not_listed");
  });

  test("an agent manager's secret opens it only where it replaces an owner's", async () => {
    await npm(world.agentAdmin, world.agentId);
    expect(await at(NPM_FILES)).toBe("not_listed");
    await npm();
    expect(await at(NPM_FILES)).toBe(OPEN);
  });

  test("a saved secret no session is given, or that is put nowhere Werft fills in now, does not open it", async () => {
    const fields = tables.apiConnectionFields;
    const { id } = await npm();
    for (const unusable of [
      { envName: "EDITOR" },
      { placement: "query", paramName: "key" },
    ] as const) {
      const [saved] = await db
        .select()
        .from(fields)
        .where(eq(fields.connectionId, id));
      expect(await at(NPM_FILES)).toBe(OPEN);
      const put = (row: Partial<typeof fields.$inferInsert>) =>
        db.update(fields).set(row).where(eq(fields.connectionId, id));
      await put(unusable);
      expect(await at(NPM_FILES)).toBe("not_listed");
      await put(saved ?? {});
    }
  });

  test("a secret for another port of the registry opens it at no port", async () => {
    PORT = 8443;
    await npm();
    expect(await at(NPM_FILES)).toBe("not_listed");
    PORT = 443;
    expect(await at(NPM_FILES)).toBe("not_listed");
  });

  test("a secret that goes with writes alone does not open it, nor does one in its place", async () => {
    await save(world.admin, null, { methods: ["PUT"] }, { host: NPM });
    expect(await at(NPM_FILES)).toBe("not_listed");
    await save(world.agentAdmin, world.agentId, {}, { host: NPM });
    expect(await at(NPM_FILES)).toBe("not_listed");
    await npm(world.admin, null, "NPM_READ");
    expect(await at(NPM_FILES)).toBe(OPEN);
    const { agentAdmin, agentId } = world;
    const writes = { name: "NPM_READ", host: NPM };
    await save(agentAdmin, agentId, { methods: ["PUT"] }, writes);
    expect(await at(NPM_FILES)).toBe("not_listed");
  });

  test("another agent's secret opens nothing", async () => {
    const other = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: world.workspaceId,
      managingTeamId: await fixtureTeam(db, world.workspaceId),
      slug: "other",
      name: "other",
    });
    await npm(world.admin, other);
    expect(await at(NPM_FILES)).toBe("not_listed");
  });

  test("what an owner allowed there stays once the secret is deleted", async () => {
    HOST = NPM_FILES;
    const posts = await allow(["POST"], ["^/v1/"]);
    const key = await npm();
    expect(await at(NPM_FILES)).toBe(OPEN);
    expect(await at(NPM_FILES, "POST")).toBe(OPEN);
    expect(await at(NPM_FILES, "PUT")).toBe("rules: method");
    await service().remove(world.admin, null, key.id);
    expect(await at(NPM_FILES)).toBe("rules: method");
    expect(await at(NPM_FILES, "POST")).toBe(OPEN);
    await close(posts);

    await allow();
    const again = await npm();
    expect(await at(NPM_FILES, "PUT")).toBe(OPEN);
    await service().remove(world.admin, null, again.id);
    expect(await at(NPM_FILES, "PUT")).toBe(OPEN);
  });

  test("a block of it, or of the registry, holds", async () => {
    await npm();
    for (const host of [NPM_FILES, NPM]) {
      const row = await fixtureEgressEntry(db, {
        workspaceId: world.workspaceId,
        host,
        kind: "block",
      });
      expect([host, await at(NPM_FILES)]).toEqual([host, "not_listed"]);
      await close(row);
      expect(await at(NPM_FILES)).toBe(OPEN);
    }
  });

  test("a session whose channel keeps the secret from it does not reach it", async () => {
    const shared = async () => ({ refused: null, shared: true }) as const;
    const mine = await npm(world.admin, world.agentId);
    tools = shared;
    expect(await at(NPM_FILES)).toBe("not_listed");
    await npm(world.admin, null, "NPM_OF_ALL");
    expect(await at(NPM_FILES)).toBe(OPEN);
    tools = async () => ({ refused: "shared_tools_channel_off" });
    expect(await at(NPM_FILES)).toBe("not_listed");
    tools = openTools;
    await service().remove(world.admin, world.agentId, mine.id);
    expect(await at(NPM_FILES)).toBe(OPEN);
  });
});
