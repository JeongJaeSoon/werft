import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type EgressClientAddress,
  type EgressPurpose,
  egressClientAddressOf,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentApiConnectionFields } from "../extensions/api-connections/agent-fields.ts";
import { captureWorkspaceMcpStart } from "../extensions/mcp/agent-workspace-mcp.ts";
import { sessionGitHubMcpOf } from "../github/index.ts";
import {
  sessionGitHubApi,
  sessionPushLendRefusal,
} from "../github/session-identity.ts";
import {
  createPostgresGitHubGateStore,
  createPostgresPushTargets,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  apiConnectionFields,
  apiConnectionHosts,
  apiConnectionKeys,
  apiConnections,
  sessions,
  workerCredentials,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { authorizeEgress } from "../sessions/egress-authorize.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "../sessions/egress-destinations.ts";
import { createPostgresEgressForwardRead } from "../sessions/egress-forward.ts";
import { userSubjectOf } from "../sessions/session-mcp-audience.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimLaunch } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

const ALLOWED = "api.example.com";
const KEYED = "keyed.example.com";
const GITHUB = "api.github.com";
const REGISTRY = "registry.npmjs.org";
const UNLISTED = "example.org";
const CONNECTED = { state: "active", connectedAt: new Date() } as const;

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
/** The same work in the same settings: the assistant's, and an agent's. */
let assistant: Working;
let agent: Working;
type Working = Awaited<ReturnType<typeof working>>;

/**
 * A worker that holds a session a person's talk opened, in a workspace with
 * every way out open: an allowed address, public web read, an API connection,
 * and MCP servers on the company's account and on none.
 */
async function working(kind: "assistant" | "agent") {
  const world = await dmTalkWorld(db, { kind });
  const { workspaceId, agentId, releaseId } = world;
  await db
    .update(workspaces)
    .set({ settings: { public_web_read: true } })
    .where(eq(workspaces.id, workspaceId));
  const bundleId = await placedBundle(db, workspaceId, null);
  await insertEgressBundleEntries(
    db,
    [ALLOWED, REGISTRY].map((host) => ({
      id: randomUUID(),
      bundleId,
      workspaceId,
      host,
      port: 443,
      network: "public" as const,
    })),
  );
  const connectionId = randomUUID();
  const ofConnection = { connectionId, workspaceId };
  await db
    .insert(apiConnections)
    .values({ id: connectionId, workspaceId, name: "keyed", opensHosts: true });
  await db
    .insert(apiConnectionHosts)
    .values({ ...ofConnection, host: KEYED, port: 443 });
  await db.insert(apiConnectionFields).values({
    ...ofConnection,
    fieldNo: 1,
    envName: `KEYED_${agentId.slice(0, 8).toUpperCase()}`,
    placement: "bearer",
  });
  await db
    .insert(apiConnectionKeys)
    .values({ ...ofConnection, subject: "workspace", version: 1 });
  const servers = { signed: randomUUID(), open: randomUUID() };
  for (const [name, authKind] of [
    ["signed", "bearer"],
    ["open", "none"],
  ] as const) {
    await db.insert(workspaceMcpServers).values({
      id: servers[name],
      workspaceId,
      name,
      url: `https://${name}.example.com/mcp`,
      authKind,
      network: "public",
      tools: [{ name: "look", description: null }],
      toolDefault: "allow_all",
    });
    await db
      .insert(workspaceMcpConnections)
      .values({ serverId: servers[name], subject: "workspace", ...CONNECTED });
  }
  const dm = await world.person();
  const work = dmWork(db, world);
  const { turnId } = await dm.writeOnWeb("look into it");
  await dm.askedForWork(turnId);
  expect(await work.effects(dm).spawn(turnId)).toBe("opened");
  const sessionId = (await work.threadsOf(dm)).at(-1)?.session_id as string;
  const { claimed, worker } = await claimLaunch(db, gateway, sessionId, {
    egress_start_bind: true,
    workspace_mcp: true,
    permission_rules: true,
  });
  const attemptId = worker.scope.attempt_id;
  return {
    ...{ workspaceId, agentId, releaseId, sessionId, attemptId, servers },
    userId: dm.userId,
    denied: claimed.runtime_config.disallowed_tools ?? [],
    async tokenHash(purpose: EgressPurpose | "egress_report") {
      const [row] = await db
        .select({ tokenHash: workerCredentials.tokenHash })
        .from(workerCredentials)
        .where(
          and(
            eq(workerCredentials.attemptId, attemptId),
            eq(workerCredentials.purpose, purpose),
          ),
        );
      if (row === undefined) throw new Error(`no ${purpose} credential`);
      return row.tokenHash;
    },
  };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, testSessionCatalog());
  assistant = await working("assistant");
  agent = await working("agent");
}, 60_000);

afterAll(() => client.close());

describe("out of the worker", () => {
  const forward = async (from: Working, host: string, entryRules = true) =>
    (
      await createPostgresEgressForwardRead(db).find({
        tokenHash: await from.tokenHash("egress_report"),
        host,
        port: 443,
        entryRules,
        apiConnections: true,
        readsOnly: true,
      })
    ).outcome;

  test("[보안] no program of the assistant's reaches an address, whatever is allowed", async () => {
    for (const host of [ALLOWED, KEYED, GITHUB, REGISTRY, UNLISTED]) {
      expect([
        host,
        await forward(assistant, host),
        await forward(assistant, host, false),
        await forward(agent, host),
      ]).toEqual([host, "unlisted", "unlisted", "listed"]);
    }
  });

  test("[보안] nor an address the installation itself lists, by its token or by where it asks from", async () => {
    const read = createPostgresEgressForwardRead(db);
    const closed = async (from: Working, client: string) => {
      const tokenHash = await from.tokenHash("egress_report");
      await db
        .update(workerCredentials)
        .set({ binding: client })
        .where(eq(workerCredentials.tokenHash, tokenHash));
      const found = await read.find({
        ...{ tokenHash, host: UNLISTED, port: 443, entryRules: false },
      });
      const bound = await read.boundAt({
        client: egressClientAddressOf(client) as EgressClientAddress,
      });
      return [
        "closed" in found && found.closed === true,
        bound.map((attempt) => [attempt.attemptId, attempt.closed === true]),
      ];
    };
    expect(await closed(assistant, "10.0.3.2")).toEqual([
      true,
      [[assistant.attemptId, true]],
    ]);
    expect(await closed(agent, "10.0.3.3")).toEqual([
      false,
      [[agent.attemptId, false]],
    ]);
  });

  test("so its engine is not given the tool that would try", () => {
    expect(assistant.denied).toContain("WebFetch");
    expect(agent.denied).not.toContain("WebFetch");
  });

  test("[보안] nor a repository or a package registry, and its model and MCP routes stay", async () => {
    const outcome = async (from: Working, purpose: EgressPurpose) =>
      (
        await authorizeEgress(db, {
          tokenHash: await from.tokenHash(purpose),
          purpose,
        })
      ).outcome;
    for (const purpose of ["repository", "packages"] as const) {
      expect(await outcome(assistant, purpose)).toBe("closed_to_assistant");
      expect(await outcome(agent, purpose)).toBe("ok");
    }
    for (const purpose of ["provider", "mcp"] as const) {
      expect(await outcome(assistant, purpose)).toBe("ok");
    }
  });
});

describe("with the company's accounts", () => {
  test("[보안] the assistant's row holds GitHub, packages and Docker shut", async () => {
    const set = async (values: Partial<typeof agents.$inferInsert>) =>
      db
        .update(agents)
        .set(values)
        .where(eq(agents.id, assistant.agentId))
        .then(
          () => "taken",
          (error: { cause?: { constraint?: string } }) =>
            error.cause?.constraint,
        );
    for (const values of [
      { githubEnabled: true },
      { packagesEnabled: true },
      { dockerPolicy: "repository" },
    ]) {
      expect(await set(values)).toBe("agents_assistant_closed_check");
    }
  });

  test("[보안] nothing of the company's GitHub App is lent to its sessions", async () => {
    const lent = async ({ sessionId, workspaceId, attemptId }: Working) => {
      const [session] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (session === undefined) throw new Error("no session");
      const api = { host: GITHUB, port: 443 };
      return {
        tools:
          (await sessionGitHubMcpOf(db, {
            ...session,
            githubPolicySource: "agent",
          })) !== null,
        api: (await sessionGitHubApi(db, sessionId, api)) !== null,
        push:
          (await sessionPushLendRefusal(db, { sessionId, attemptId })) !==
          "not_lent",
        gate: (await createPostgresGitHubGateStore(db).context(sessionId))
          ?.agent?.githubEnabled,
        target: (
          await createPostgresPushTargets(db).findSession(
            workspaceId,
            sessionId,
          )
        )?.githubEnabled,
        repository: session.repositoryId,
      };
    };
    const none = { tools: false, api: false, push: false };
    expect(await lent(assistant)).toEqual({
      ...none,
      ...{ gate: false, target: false, repository: null },
    });
    expect(await lent(agent)).toMatchObject({
      ...{ tools: true, api: true, push: true, gate: true, target: true },
    });
  });

  test("[보안] no key of an API connection is for the assistant", async () => {
    const fields = async ({ workspaceId, agentId }: Working) =>
      (await agentApiConnectionFields(db, { workspaceId, agentId })).length;
    expect(await fields(assistant)).toBe(0);
    expect(await fields(agent)).toBe(1);
  });

  const listed = async (
    { releaseId }: Working,
    turn?: Parameters<typeof captureWorkspaceMcpStart>[4],
  ) =>
    (
      await captureWorkspaceMcpStart(db, releaseId, null, false, turn)
    )?.servers.map(({ name }) => name);

  test("[보안] an MCP server signed in to for the company is not there, one that takes no account is", async () => {
    expect(await listed(assistant)).toEqual(["open"]);
    expect(await listed(agent)).toEqual(["open", "signed"]);

    // A session that started with the server's tools is refused all the same.
    const connectionOf = async (from: Working, server: "signed" | "open") => {
      const { sessionId, attemptId, servers } = from;
      await db
        .update(sessions)
        .set({
          workspaceMcpStart: {
            servers: [
              {
                id: servers[server],
                name: server,
                url: `https://${server}.example.com/mcp`,
                tools: [`mcp__${server}__look`],
              },
            ],
          },
        })
        .where(eq(sessions.id, sessionId));
      const state = await createPostgresWorkspaceMcpEgressStore(
        db,
      ).sessionState({ sessionId, attemptId, server });
      return state?.connection?.state;
    };
    expect(await connectionOf(assistant, "signed")).toBe("none");
    expect(await connectionOf(assistant, "open")).toBe("active");
    expect(await connectionOf(agent, "signed")).toBe("active");
  });

  test("a server its person connected is there with that person's account alone", async () => {
    const { servers, userId } = assistant;
    await db.insert(workspaceMcpConnections).values({
      serverId: servers.signed,
      subject: userSubjectOf(userId),
      authKind: "bearer",
      ...CONNECTED,
      toolList: {
        tools: [{ name: "mine", description: null, readOnly: true }],
        ...{ skipped: 0, unlistable: null, incomplete: null },
        generation: 0,
        readAt: new Date().toISOString(),
      },
    });
    const turnOf = (ownOn: string[]) => ({
      holderId: userId,
      situationOf: async () => ({
        place: { kind: "personal" as const, insideAgent: true },
        askedBy: "user",
        askedFromOutside: null,
        guests: "unknown" as const,
      }),
      ownAccountOn: async () => ownOn,
    });
    expect(await listed(assistant, turnOf([servers.signed]))).toEqual([
      "open",
      "signed",
    ]);
    // Someone else took part: that account is not theirs to use, and the
    // company's does not take its place.
    expect(await listed(assistant, turnOf([]))).toEqual(["open"]);
  });
});
