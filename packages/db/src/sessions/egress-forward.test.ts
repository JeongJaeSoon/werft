import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerCapabilities } from "@werft-ai/contracts";
import {
  createEgressForwardService,
  type EgressClientAddress,
  type EgressForwardFinding,
  type EgressForwardMove,
  egressClientAddressOf,
  forwardHostOf,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import * as schema from "../schema.ts";
import {
  agents,
  attempts,
  egressDenials,
  receipts,
  sessions,
  turns,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { cutTurnTrace } from "./cut-turn-trace.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "./egress-destinations.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresEgressForwardRead,
} from "./egress-forward.ts";
import { createPostgresEgressForwardMark } from "./forward-allowed-turn.ts";

const OWNER = testCaller(crypto.randomUUID());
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

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

/**
 * A claimed attempt whose session is its agent's workspace's, and what the
 * proxy's question finds with its `egress_report` token.
 */
async function asking(capabilities?: WorkerCapabilities) {
  const worker = await claimedSession(
    db,
    gateway,
    OWNER,
    capabilities === undefined ? {} : { capabilities },
  );
  const attemptId = worker.scope.attempt_id;
  const [agent] = await db
    .select({ id: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agents, eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)))
    .where(eq(sessions.id, worker.sessionId));
  if (!agent) throw new Error("the session has no agent");
  await db
    .update(sessions)
    .set({ workspaceId: agent.workspaceId })
    .where(eq(sessions.id, worker.sessionId));
  const tokenOf = async (purpose: string) => {
    const [credential] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, attemptId),
          eq(workerCredentials.purpose, purpose),
        ),
      );
    if (!credential) throw new Error(`no ${purpose} credential`);
    return credential.tokenHash;
  };
  const tokenHash = await tokenOf("egress_report");
  const read = createPostgresEgressForwardRead(db);
  const find = (
    host = "api.example.com",
    port = 443,
    hash = tokenHash,
    entryRules = false,
  ) => read.find({ tokenHash: hash, host, port, entryRules });
  return {
    worker,
    attemptId,
    workspaceId: agent.workspaceId,
    agentId: agent.id,
    tokenOf,
    find,
  };
}

async function row(values: {
  workspaceId: string;
  agentId?: string | null;
  host?: string;
  port?: number;
  network?: "public" | "private";
  kind?: "allow" | "block";
}) {
  const { workspaceId, agentId = null, ...entry } = values;
  await insertEgressBundleEntries(db, [
    {
      id: crypto.randomUUID(),
      bundleId: await placedBundle(db, workspaceId, agentId),
      workspaceId,
      host: "api.example.com",
      port: 443,
      network: entry.kind === "block" ? null : "public",
      ...entry,
    },
  ]);
}

/**
 * Entries of the whole workspace that name methods or paths, as a later image
 * that reads inside HTTPS writes them: past the store's one way in.
 */
async function narrowed(
  workspaceId: string,
  entries: {
    kind?: "allow" | "block";
    methods?: ("GET" | "HEAD" | "POST" | "OPTIONS")[];
    pathPatterns?: string[];
  }[],
) {
  const bundleId = await placedBundle(db, workspaceId, null);
  await db.insert(schema.egressBundleEntries).values(
    entries.map((entry) => ({
      id: crypto.randomUUID(),
      bundleId,
      workspaceId,
      host: "api.example.com",
      port: 443,
      network: entry.kind === "block" ? null : ("public" as const),
      ...entry,
    })),
  );
}

/** The finding with its rules in one order: entries are read by their ids. */
function sortedRules(finding: EgressForwardFinding): EgressForwardFinding {
  if (finding.outcome !== "listed" || finding.rules === undefined) {
    return finding;
  }
  return {
    ...finding,
    rules: [...finding.rules].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    ),
  };
}

async function anotherWorkspace(): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id, slug: `other-${id.slice(0, 8)}`, name: "other" });
  return id;
}

async function anotherAgent(workspaceId: string): Promise<string> {
  const id = crypto.randomUUID();
  await fixtureAgent(db, {
    id,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `other-${id.slice(0, 8)}`,
    name: "other",
  });
  return id;
}

describe("the proxy's question about a destination", () => {
  test("a workspace row opens for the attempt's session with its network", async () => {
    const { workspaceId, find } = await asking();
    expect(await find()).toEqual({ outcome: "unlisted" });
    await row({ workspaceId, network: "private" });
    expect(await find()).toEqual({
      outcome: "listed",
      workspaceId,
      network: "private",
    });
    expect(await find("api.example.com", 8443)).toEqual({
      outcome: "unlisted",
    });
    expect(await find("other.example.com")).toEqual({ outcome: "unlisted" });
  });

  test("[보안] a wildcard row opens every name under it at the same port, not the name itself nor a look-alike, and says it did", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId, host: "*.example.com" });
    for (const entryRules of [false, true]) {
      for (const host of ["a.example.com", "a.b.example.com"]) {
        expect([host, await find(host, 443, undefined, entryRules)]).toEqual([
          host,
          {
            outcome: "listed",
            workspaceId,
            network: "public",
            allowedBy: "*.example.com",
          },
        ]);
      }
      for (const [host, port] of [
        ["example.com", 443],
        ["badexample.com", 443],
        ["a.badexample.com", 443],
        ["a.example.com", 8443],
      ] as const) {
        expect([
          host,
          port,
          await find(host, port, undefined, entryRules),
        ]).toEqual([host, port, { outcome: "unlisted" }]);
      }
    }
  });

  test("[보안] a row for the exact host is told before a wildcard above it, and a block of either shuts the name", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId, host: "*.example.com" });
    await row({ workspaceId, host: "api.example.com" });
    expect(await find()).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
    });
    expect(await find("api.example.com", 443, undefined, true)).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      exact: { network: "public" },
    });
    // A wildcard block names no network: the table takes it as it is.
    await row({ workspaceId, host: "*.example.com", kind: "block" });
    expect(await find()).toEqual({ outcome: "unlisted" });
    expect(await find("api.example.com", 443, undefined, true)).toEqual({
      outcome: "unlisted",
      blocked: true,
    });
  });

  test("[보안] a wildcard narrowed to read only goes to a proxy keeping entry rules with the exact row's rules, and passes when either allows", async () => {
    const { workspaceId, find } = await asking();
    const bundleId = await placedBundle(db, workspaceId, null);
    await db.insert(schema.egressBundleEntries).values([
      {
        id: crypto.randomUUID(),
        bundleId,
        workspaceId,
        host: "*.example.com",
        port: 443,
        network: "public" as const,
        methods: ["GET", "HEAD", "OPTIONS"],
      },
      {
        id: crypto.randomUUID(),
        bundleId,
        workspaceId,
        host: "api.example.com",
        port: 443,
        network: "public" as const,
        methods: ["POST"],
      },
    ]);
    expect(
      sortedRules(await find("api.example.com", 443, undefined, true)),
    ).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      rules: [
        {
          kind: "allow",
          methods: ["GET", "HEAD", "OPTIONS"],
          pathPatterns: [],
        },
        { kind: "allow", methods: ["POST"], pathPatterns: [] },
      ],
      exact: {
        network: "public",
        rules: [{ kind: "allow", methods: ["POST"], pathPatterns: [] }],
      },
    });
    expect(
      sortedRules(await find("docs.example.com", 443, undefined, true)),
    ).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      allowedBy: "*.example.com",
      rules: [
        {
          kind: "allow",
          methods: ["GET", "HEAD", "OPTIONS"],
          pathPatterns: [],
        },
      ],
    });
  });

  test("[보안] an agent's wildcard over the workspace's exact row is told, with what the exact row opens beside it", async () => {
    const { workspaceId, agentId, find } = await asking();
    await row({ workspaceId, agentId, host: "*.example.com" });
    await row({ workspaceId, host: "api.example.com", network: "private" });
    for (const entryRules of [false, true]) {
      expect(await find(undefined, undefined, undefined, entryRules)).toEqual({
        outcome: "listed",
        workspaceId,
        network: "public",
        allowedBy: "*.example.com",
        exact: { network: "private" },
      });
    }
  });

  test("[보안] the table refuses a wildcard anywhere but a leading *. over two labels, and a private wildcard", async () => {
    const { workspaceId } = await asking();
    const bundleId = await placedBundle(db, workspaceId, null);
    const insert = (host: string, network: "public" | "private" = "public") =>
      db.insert(schema.egressBundleEntries).values({
        id: crypto.randomUUID(),
        bundleId,
        workspaceId,
        host,
        port: 443,
        network,
      });
    for (const host of [
      "*",
      "*.com",
      "docs.*.com",
      "example.*",
      "cdn*.example.com",
      "*.*.example.com",
    ]) {
      expect([
        host,
        await insert(host).then(
          () => "kept",
          () => "refused",
        ),
      ]).toEqual([host, "refused"]);
    }
    expect(
      await insert("*.corp.example", "private").then(
        () => "kept",
        () => "refused",
      ),
    ).toBe("refused");
    await insert("*.docs.example.com");
  });

  test("the agent's own row is read before the workspace's", async () => {
    const { workspaceId, agentId, find } = await asking();
    await row({ workspaceId, network: "public" });
    await row({ workspaceId, agentId, network: "private" });
    expect(await find()).toEqual({
      outcome: "listed",
      workspaceId,
      network: "private",
    });
  });

  test("an agent's row opens nothing for another agent's session", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId, agentId: await anotherAgent(workspaceId) });
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("a block wins over every allow placed where the session reads", async () => {
    const { workspaceId, agentId, find } = await asking();
    await row({ workspaceId, agentId, network: "private" });
    await row({ workspaceId });
    expect((await find()).outcome).toBe("listed");
    await row({ workspaceId, kind: "block" });
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("a block of the agent's own bundle shuts the whole workspace's allow for it", async () => {
    const { workspaceId, agentId, find } = await asking();
    await row({ workspaceId });
    await row({ workspaceId, agentId, kind: "block" });
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("another agent's block, or one on another port, leaves the allow open", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId });
    await row({
      workspaceId,
      agentId: await anotherAgent(workspaceId),
      kind: "block",
    });
    await row({ workspaceId, port: 8443, kind: "block" });
    expect(await find()).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
    });
  });

  test("an allow narrowed to some methods or paths is listed with its rules to a proxy keeping entry rules", async () => {
    const { workspaceId, find } = await asking();
    await narrowed(workspaceId, [
      { methods: ["GET"] },
      { pathPatterns: ["^/docs/"] },
    ]);
    expect(
      sortedRules(await find("api.example.com", 443, undefined, true)),
    ).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      rules: [
        { kind: "allow", methods: ["GET"], pathPatterns: [] },
        { kind: "allow", methods: null, pathPatterns: ["^/docs/"] },
      ],
    });
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("an allow the store's one way in saved with methods and a path is told the same, and opens nothing for a proxy that reads none", async () => {
    const { workspaceId, find } = await asking();
    await insertEgressBundleEntries(db, [
      {
        id: crypto.randomUUID(),
        bundleId: await placedBundle(db, workspaceId, null),
        workspaceId,
        host: "api.example.com",
        port: 443,
        network: "public",
        methods: ["GET", "HEAD"],
        pathPatterns: ["^/v1/"],
      },
    ]);
    expect(await find("api.example.com", 443, undefined, true)).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      rules: [
        { kind: "allow", methods: ["GET", "HEAD"], pathPatterns: ["^/v1/"] },
      ],
    });
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("a proxy without entry rules is not opened an address an entry narrows", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId });
    await narrowed(workspaceId, [{ methods: ["GET", "HEAD", "OPTIONS"] }]);
    expect(
      sortedRules(await find("api.example.com", 443, undefined, true)),
    ).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      rules: [
        {
          kind: "allow",
          methods: ["GET", "HEAD", "OPTIONS"],
          pathPatterns: [],
        },
        { kind: "allow", methods: null, pathPatterns: [] },
      ],
    });
    expect(await find()).toEqual({ outcome: "unlisted" });
    // Another port is not that address.
    await row({ workspaceId, port: 8443 });
    expect((await find("api.example.com", 8443)).outcome).toBe("listed");
    expect(await find("api.example.com", 8443, undefined, true)).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
    });
  });

  test("a block narrowed to some methods shuts the whole address only where nothing reads them", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId });
    await narrowed(workspaceId, [{ kind: "block", methods: ["POST"] }]);
    expect(await find()).toEqual({ outcome: "unlisted" });
    expect(
      sortedRules(await find("api.example.com", 443, undefined, true)),
    ).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      rules: [
        { kind: "allow", methods: null, pathPatterns: [] },
        { kind: "block", methods: ["POST"], pathPatterns: [] },
      ],
    });
  });

  test("to a proxy keeping entry rules, a whole-address block still shuts and no allow is still unlisted", async () => {
    const { workspaceId, agentId, find } = await asking();
    await narrowed(workspaceId, [{ kind: "block", pathPatterns: ["^/a"] }]);
    expect(await find("api.example.com", 443, undefined, true)).toEqual({
      outcome: "unlisted",
    });
    await narrowed(workspaceId, [{ methods: ["GET"] }]);
    expect((await find("api.example.com", 443, undefined, true)).outcome).toBe(
      "listed",
    );
    await row({ workspaceId, agentId, kind: "block" });
    expect(await find("api.example.com", 443, undefined, true)).toEqual({
      outcome: "unlisted",
      blocked: true,
    });
  });

  test("to a proxy keeping entry rules, another agent's narrowed entries are not told", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId });
    await row({
      workspaceId,
      agentId: await anotherAgent(workspaceId),
      kind: "block",
    });
    expect(await find("api.example.com", 443, undefined, true)).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
    });
  });

  test("another workspace's row opens nothing", async () => {
    const { find } = await asking();
    await row({ workspaceId: await anotherWorkspace() });
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("a bundle with an allow and no place opens nothing", async () => {
    const { workspaceId, find } = await asking();
    const bundleId = crypto.randomUUID();
    await db
      .insert(schema.egressBundles)
      .values({ id: bundleId, workspaceId, name: "unplaced" });
    await db.insert(schema.egressBundleEntries).values({
      id: crypto.randomUUID(),
      bundleId,
      workspaceId,
      host: "api.example.com",
      port: 443,
      network: "public",
    });
    expect(await find()).toEqual({ outcome: "unlisted" });
    expect(await find("api.example.com", 443, undefined, true)).toEqual({
      outcome: "unlisted",
    });
  });

  test("another workspace's block or narrowed entry for the address leaves this workspace's allow open", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId });
    const other = await anotherWorkspace();
    await row({ workspaceId: other, kind: "block" });
    await narrowed(other, [
      { methods: ["GET"] },
      { pathPatterns: ["^/docs/"] },
    ]);
    const listed = {
      outcome: "listed",
      workspaceId,
      network: "public",
    } as const;
    expect(await find()).toEqual(listed);
    expect(await find("api.example.com", 443, undefined, true)).toEqual(listed);
  });

  test("a session of no workspace has no allowed addresses", async () => {
    const { worker, workspaceId, find } = await asking();
    await row({ workspaceId });
    await db
      .update(sessions)
      .set({ workspaceId: null })
      .where(eq(sessions.id, worker.sessionId));
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("an address is found in the table's one spelling", async () => {
    const { workspaceId, find } = await asking();
    await row({ workspaceId, host: "2001:db8::1" });
    const host = forwardHostOf("2001:db8::0:1");
    expect(host).toBe("2001:db8::1");
    expect(await find(host ?? "")).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
    });
  });

  test("a gateway token is no forward token", async () => {
    const { workspaceId, tokenOf, find } = await asking();
    await row({ workspaceId });
    expect(
      await find("api.example.com", 443, await tokenOf("gateway")),
    ).toEqual({ outcome: "invalid_token" });
  });

  test("an expired token, or one revoked with its attempt, is no token", async () => {
    const { worker, workspaceId, find } = await asking();
    await row({ workspaceId });
    await db
      .update(workerCredentials)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(workerCredentials.attemptId, worker.scope.attempt_id));
    expect(await find()).toEqual({ outcome: "invalid_token" });
    const again = await asking();
    await row({ workspaceId: again.workspaceId, agentId: again.agentId });
    await gateway.release(again.worker.principal, {
      ...again.worker.scope,
      reason: "idle_timeout",
    });
    expect(await again.find()).toEqual({ outcome: "invalid_token" });
  });

  test("an attempt that lost its session is answered stale", async () => {
    const { attemptId, workspaceId, find } = await asking();
    await row({ workspaceId });
    await db
      .update(attempts)
      .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(attempts.id, attemptId));
    expect(await find()).toEqual({ outcome: "stale" });
  });

  test("an attempt whose generation is not its session's is answered stale", async () => {
    const { attemptId, workspaceId, find } = await asking();
    await row({ workspaceId });
    const [attempt] = await db
      .select({ generation: attempts.executionGeneration })
      .from(attempts)
      .where(eq(attempts.id, attemptId));
    await db
      .update(attempts)
      .set({ executionGeneration: (attempt?.generation ?? 0) + 1 })
      .where(eq(attempts.id, attemptId));
    expect(await find()).toEqual({ outcome: "stale" });
  });
});

const WORKER = "10.0.3.2";
const THIEF = "10.0.9.9";

function peer(text: string): EgressClientAddress {
  const parsed = egressClientAddressOf(text);
  if (parsed === null) throw new Error(`${text} is no address`);
  return parsed;
}

/**
 * The API's answer to the proxy, with this database behind it, for a claimed
 * attempt whose workspace allows api.example.com:443.
 */
async function forwarding(capabilities?: WorkerCapabilities) {
  const asked = await asking(capabilities);
  await row({ workspaceId: asked.workspaceId });
  const tokenHash = await asked.tokenOf("egress_report");
  const moves: EgressForwardMove[] = [];
  const service = createEgressForwardService({
    read: createPostgresEgressForwardRead(db),
    binding: createPostgresEgressForwardBinding(db),
    mark: createPostgresEgressForwardMark(db),
    recordAccess: async () => {},
    revoked: (move) => moves.push(move),
    credentialRoute: async () => false,
    modelEndpoint: async () => false,
    credentialHosts: async () => [],
    installationHosts: async () => ["db.internal"],
    recordDenial: async () => {},
    recordFailed: () => {},
  });
  const answer = async (client: string, host = "api.example.com") => {
    const outcome = await service.answer({
      tokenHash,
      host,
      port: 443,
      client: peer(client),
      entryRules: false,
    });
    if (outcome.kind !== "answer") throw new Error("not judged");
    return outcome.answer.decision === "allow"
      ? "allow"
      : outcome.answer.reason;
  };
  const start = (client: string) =>
    service.start({ tokenHash, client: peer(client) });
  // The trace ingest, a destination on the proxy's own lists.
  const listed = (client: string) =>
    service.mark({
      tokenHash,
      host: "otel-ingest.internal",
      port: 4318,
      client: peer(client),
    });
  // The same asked by a request without a token, known by its peer alone.
  const listedAt = (client: string) => service.markAt({ client: peer(client) });
  const credentials = () =>
    db
      .select({
        purpose: workerCredentials.purpose,
        binding: workerCredentials.binding,
        revoked: sql<boolean>`${workerCredentials.revokedAt} IS NOT NULL`,
      })
      .from(workerCredentials)
      .where(eq(workerCredentials.attemptId, asked.attemptId))
      .orderBy(workerCredentials.purpose);
  const revocations = () =>
    db
      .select({
        ownerId: receipts.ownerId,
        targetRef: receipts.targetRef,
        status: receipts.status,
        result: receipts.result,
        actor: receipts.actor,
      })
      .from(receipts)
      .where(eq(receipts.operation, "revoke_egress_token"));
  const refusals = () =>
    db
      .select({ host: egressDenials.host, port: egressDenials.port })
      .from(egressDenials)
      .where(eq(egressDenials.attemptId, asked.attemptId));
  return {
    ...asked,
    tokenHash,
    moves,
    answer,
    start,
    listed,
    listedAt,
    credentials,
    revocations,
    refusals,
  };
}

/**
 * A forwarding attempt running turn 1, the marks it holds, and its trace;
 * with `bindAt`, its token bound there by its worker before the turn.
 */
async function runningTurn(bindAt?: string) {
  const asked = await forwarding(
    bindAt === undefined ? undefined : { egress_start_bind: true },
  );
  if (bindAt !== undefined) {
    expect(await asked.start(bindAt)).toEqual({ bound: true });
  }
  const next = await gateway.nextInput(
    asked.worker.principal,
    asked.worker.scope,
  );
  if (!next.input) throw new Error("no input delivered");
  const sessionId = asked.worker.sessionId;
  const marks = async () =>
    (
      await db
        .select({
          attempt: sql<string | null>`${attempts.forwardAllowedAt}::text`,
          turn: sql<string | null>`${turns.forwardAllowedAt}::text`,
        })
        .from(turns)
        .innerJoin(attempts, eq(attempts.id, turns.attemptId))
        .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)))
    )[0];
  const trace = () =>
    cutTurnTrace(db, {
      ownerId: OWNER.ownerId,
      sessionId,
      turnSequence: 1,
    });
  return { ...asked, marks, trace };
}

describe("a destination on the proxy's own lists asked about with a token", () => {
  test("the trace ingest is seen as the token's attempt's and marks neither it nor its turn, which a cut leaves to be run again", async () => {
    const running = await runningTurn();
    expect(await running.listed(WORKER)).toBe("token");
    expect(await running.listed(WORKER)).toBe("token");
    expect(await running.marks()).toEqual({ attempt: null, turn: null });
    expect(await running.trace()).toBeNull();
  });

  test("the same attempt's call to an address its workspace allows marks both", async () => {
    const running = await runningTurn();
    expect(await running.listed(WORKER)).toBe("token");
    expect(await running.answer(WORKER)).toBe("allow");
    const marks = await running.marks();
    expect(marks?.attempt).not.toBeNull();
    expect(marks?.turn).not.toBeNull();
    expect(await running.trace()).toBe("turn_marked");
  });

  test("an attempt fenced out of its session, or whose token was revoked, is refused there still", async () => {
    const fenced = await runningTurn();
    expect(await fenced.listed(WORKER)).toBe("token");
    await db
      .update(attempts)
      .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(attempts.id, fenced.attemptId));
    expect(await fenced.listed(WORKER)).toBe("stale");
    const revoked = await runningTurn();
    expect(await revoked.listed(WORKER)).toBe("token");
    await gateway.release(revoked.worker.principal, {
      ...revoked.worker.scope,
      reason: "idle_timeout",
    });
    expect(await revoked.listed(WORKER)).toBe("stale");
  });
});

describe("the forward token held to the address that first asked", () => {
  test("the same address asks again and again and nothing is revoked", async () => {
    const { answer, credentials, revocations, moves } = await forwarding();
    for (let i = 0; i < 5; i += 1) expect(await answer(WORKER)).toBe("allow");
    // The same peer as a proxy listening on `::` sees it.
    expect(await answer(`::ffff:${WORKER}`)).toBe("allow");
    const report = (await credentials()).find(
      (one) => one.purpose === "egress_report",
    );
    expect(report).toEqual({
      purpose: "egress_report",
      binding: WORKER,
      revoked: false,
    });
    expect(await revocations()).toEqual([]);
    expect(moves).toEqual([]);
  });

  test("the worker first: the thief's question revokes the token for both", async () => {
    const {
      worker,
      attemptId,
      answer,
      credentials,
      revocations,
      refusals,
      moves,
    } = await forwarding();
    expect(await answer(WORKER)).toBe("allow");
    expect(await answer(THIEF, "other.example.com")).toBe("stale");
    expect(await answer(WORKER)).toBe("stale");
    expect(await answer(THIEF)).toBe("stale");
    const held = await credentials();
    expect(held.filter((one) => one.revoked).map((one) => one.purpose)).toEqual(
      ["egress_report"],
    );
    expect(held.find((one) => one.purpose === "egress_report")?.binding).toBe(
      WORKER,
    );
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    expect(await revocations()).toEqual([
      {
        ownerId: session?.ownerId ?? "",
        targetRef: {
          session_id: worker.sessionId,
          turn_id: null,
          request_id: null,
        },
        status: "succeeded",
        result: {
          attempt_id: attemptId,
          reason: "source_address_changed",
          via: "forward",
          host: "other.example.com",
          port: 443,
        },
        actor: null,
      },
    ]);
    expect(await refusals()).toEqual([
      { host: "other.example.com", port: 443 },
    ]);
    expect(moves).toEqual([
      {
        attemptId,
        sessionId: worker.sessionId,
        firstAddress: peer(WORKER),
        otherAddress: peer(THIEF),
        via: "forward",
        host: "other.example.com",
        port: 443,
      },
    ]);
  });

  test("the thief first: the worker's question revokes the token the thief holds", async () => {
    const { attemptId, answer, credentials, revocations, moves } =
      await forwarding();
    expect(await answer(THIEF)).toBe("allow");
    expect(await answer(WORKER)).toBe("stale");
    expect(await answer(THIEF)).toBe("stale");
    expect(
      (await credentials()).find((one) => one.purpose === "egress_report"),
    ).toEqual({ purpose: "egress_report", binding: THIEF, revoked: true });
    expect(await revocations()).toHaveLength(1);
    expect(moves.map((move) => [move.attemptId, move.firstAddress])).toEqual([
      [attemptId, THIEF],
    ]);
  });

  test("a revoking question about a name longer than DNS allows keeps its refusal, cut to 253 characters and marked, with no reason", async () => {
    const { attemptId, answer } = await forwarding();
    const long = Array.from({ length: 6 }, () => "a".repeat(60)).join(".");
    expect(await answer(WORKER)).toBe("allow");
    expect(await answer(THIEF, long)).toBe("stale");
    expect(
      await db
        .select({
          host: egressDenials.host,
          hostTruncated: egressDenials.hostTruncated,
          reason: egressDenials.reason,
        })
        .from(egressDenials)
        .where(eq(egressDenials.attemptId, attemptId)),
    ).toEqual([
      { host: long.slice(0, 253), hostTruncated: true, reason: null },
    ]);
  });

  test("a revoking question's refusal is kept however many the attempt already holds, counted on the row a report of it already made", async () => {
    const { worker, attemptId, answer } = await forwarding();
    expect(await answer(WORKER)).toBe("allow");
    await db.insert(egressDenials).values(
      [
        "other.example.com",
        ...Array.from({ length: 50 }, (_, n) => `h${n}.example.com`),
      ].map((host) => ({
        id: crypto.randomUUID(),
        sessionId: worker.sessionId,
        attemptId,
        turnId: null,
        host,
        port: 443,
      })),
    );
    expect(await answer(THIEF, "other.example.com")).toBe("stale");
    const kept = await db
      .select({ host: egressDenials.host, count: egressDenials.count })
      .from(egressDenials)
      .where(eq(egressDenials.attemptId, attemptId));
    expect(kept).toHaveLength(51);
    expect(kept.filter((row) => row.count !== 1)).toEqual([
      { host: "other.example.com", count: 2 },
    ]);
  });

  test("questions from two proxies at once bind one address and revoke once", async () => {
    const { answer, credentials, revocations, moves } = await forwarding();
    const answers = await Promise.all([
      answer(WORKER),
      answer(THIEF),
      answer(WORKER),
      answer(THIEF),
    ]);
    const report = (await credentials()).find(
      (one) => one.purpose === "egress_report",
    );
    expect(report?.revoked).toBe(true);
    expect([WORKER, THIEF]).toContain(report?.binding ?? "");
    expect(answers.filter((one) => one === "allow").length).toBeLessThanOrEqual(
      2,
    );
    expect(answers.filter((one) => one === "stale").length).toBeGreaterThan(0);
    expect(await revocations()).toHaveLength(1);
    expect(moves).toHaveLength(1);
    expect(await answer(WORKER)).toBe("stale");
  });

  test("questions from two proxies at once from one address are both held", async () => {
    const { answer, credentials, revocations } = await forwarding();
    expect(
      await Promise.all([answer(WORKER), answer(WORKER), answer(WORKER)]),
    ).toEqual(["allow", "allow", "allow"]);
    expect(
      (await credentials()).find((one) => one.purpose === "egress_report"),
    ).toEqual({ purpose: "egress_report", binding: WORKER, revoked: false });
    expect(await revocations()).toEqual([]);
  });

  test("a heartbeat does not bring a revoked token back", async () => {
    const { worker, answer, credentials } = await forwarding();
    expect(await answer(WORKER)).toBe("allow");
    expect(await answer(THIEF)).toBe("stale");
    await db
      .update(workerCredentials)
      .set({ expiresAt: new Date(Date.now() + 1_000) })
      .where(eq(workerCredentials.attemptId, worker.scope.attempt_id));
    await gateway.heartbeat(worker.token, {
      ...worker.scope,
      attempt_state: "running",
    });
    const expiries = await db
      .select({
        purpose: workerCredentials.purpose,
        renewed: sql<boolean>`${workerCredentials.expiresAt} > now() + interval '2 seconds'`,
      })
      .from(workerCredentials)
      .where(eq(workerCredentials.attemptId, worker.scope.attempt_id));
    // The beat renewed the live ones and left the revoked one as it was.
    expect(expiries.find((one) => one.purpose === "gateway")?.renewed).toBe(
      true,
    );
    expect(
      (await credentials()).find((one) => one.purpose === "egress_report")
        ?.revoked,
    ).toBe(true);
    expect(await answer(WORKER)).toBe("stale");
  });
});

describe("the forward token its worker binds at the attempt's start", () => {
  const BINDS = { egress_start_bind: true } as const;
  const reportOf = async (
    credentials: () => Promise<
      Array<{ purpose: string; binding: string | null; revoked: boolean }>
    >,
  ) => (await credentials()).find((one) => one.purpose === "egress_report");

  test("a worker without the key gets a token the first question binds", async () => {
    const { answer, credentials, worker } = await forwarding();
    expect((await reportOf(credentials))?.binding).toBe(worker.sessionId);
    expect(await answer(THIEF)).toBe("allow");
    expect((await reportOf(credentials))?.binding).toBe(THIEF);
  });

  test("issued waiting: a question opens nothing, binds nothing, revokes nothing", async () => {
    const { answer, credentials, revocations, refusals, moves } =
      await forwarding(BINDS);
    expect(await reportOf(credentials)).toEqual({
      purpose: "egress_report",
      binding: "start_bind_pending",
      revoked: false,
    });
    expect(await answer(THIEF)).toBe("stale");
    expect(await answer(THIEF, "unlisted.example.com")).toBe("stale");
    expect(await reportOf(credentials)).toEqual({
      purpose: "egress_report",
      binding: "start_bind_pending",
      revoked: false,
    });
    expect(await revocations()).toEqual([]);
    expect(await refusals()).toEqual([]);
    expect(moves).toEqual([]);
  });

  test("after the worker's bind, the thief's first question revokes the token", async () => {
    const { start, answer, credentials, revocations, moves } =
      await forwarding(BINDS);
    expect(await start(WORKER)).toEqual({ bound: true });
    expect(await answer(THIEF)).toBe("stale");
    expect(await reportOf(credentials)).toEqual({
      purpose: "egress_report",
      binding: WORKER,
      revoked: true,
    });
    expect(await revocations()).toHaveLength(1);
    expect(moves).toMatchObject([
      { firstAddress: WORKER, otherAddress: peer(THIEF) },
    ]);
    expect(await answer(WORKER)).toBe("stale");
  });

  test("the worker's bind, sent again from its address, holds and revokes nothing", async () => {
    const { start, answer, credentials, revocations, moves } =
      await forwarding(BINDS);
    expect(await start(WORKER)).toEqual({ bound: true });
    expect(await start(`::ffff:${WORKER}`)).toEqual({ bound: true });
    expect(await reportOf(credentials)).toEqual({
      purpose: "egress_report",
      binding: WORKER,
      revoked: false,
    });
    expect(await revocations()).toEqual([]);
    expect(moves).toEqual([]);
    expect(await answer(WORKER)).toBe("allow");
  });

  test("the worker's bind writes when it held the token, once; a question's bind writes none", async () => {
    const boundAt = async (attemptId: string) => {
      const [row] = await db
        .select({
          at: sql<string | null>`${workerCredentials.startBoundAt}::text`,
        })
        .from(workerCredentials)
        .where(
          and(
            eq(workerCredentials.attemptId, attemptId),
            eq(workerCredentials.purpose, "egress_report"),
          ),
        );
      return row?.at;
    };
    const binds = await forwarding(BINDS);
    expect(await boundAt(binds.attemptId)).toBeNull();
    expect(await binds.start(WORKER)).toEqual({ bound: true });
    const at = await boundAt(binds.attemptId);
    expect(at).not.toBeNull();
    expect(await binds.start(WORKER)).toEqual({ bound: true });
    expect(await boundAt(binds.attemptId)).toBe(at);

    const legacy = await forwarding();
    expect(await legacy.answer(WORKER)).toBe("allow");
    expect(await boundAt(legacy.attemptId)).toBeNull();
  });

  test("the worker's bind after a thief's revokes the token: one receipt, one audit line, no refused row", async () => {
    const {
      attemptId,
      start,
      answer,
      credentials,
      revocations,
      refusals,
      moves,
      worker,
    } = await forwarding(BINDS);
    expect(await start(THIEF)).toEqual({ bound: true });
    expect(await start(WORKER)).toEqual({ bound: false, elsewhere: true });
    expect(await reportOf(credentials)).toEqual({
      purpose: "egress_report",
      binding: THIEF,
      revoked: true,
    });
    expect(
      (await revocations()).map(({ targetRef, result }) => ({
        targetRef,
        result,
      })),
    ).toEqual([
      {
        targetRef: {
          session_id: worker.sessionId,
          turn_id: null,
          request_id: null,
        },
        result: {
          attempt_id: attemptId,
          reason: "source_address_changed",
          via: "start_bind",
        },
      },
    ]);
    // The bind asked about no destination, so the session's list gets none.
    expect(await refusals()).toEqual([]);
    expect(moves).toEqual([
      {
        attemptId,
        sessionId: worker.sessionId,
        firstAddress: peer(THIEF),
        otherAddress: peer(WORKER),
        via: "start_bind",
      },
    ]);
    // Whoever bound it first asks again: stale, and nothing more is revoked.
    expect(await answer(THIEF)).toBe("stale");
    expect(await start(THIEF)).toEqual({ bound: false, elsewhere: false });
    expect(await revocations()).toHaveLength(1);
    expect(moves).toHaveLength(1);
  });

  test("a bind takes no token the first question binds", async () => {
    const legacy = await forwarding();
    expect(await legacy.start(WORKER)).toEqual({
      bound: false,
      elsewhere: false,
    });
    expect((await reportOf(legacy.credentials))?.binding).toBe(
      legacy.worker.sessionId,
    );
  });

  test("whose attempt a token is: its ids, its running turn and its binding as stored", async () => {
    const { worker, attemptId, workspaceId, agentId, tokenOf } = await asking();
    const tokenHash = await tokenOf("egress_report");
    const read = createPostgresEgressForwardRead(db);
    // The session's first turn, run by this attempt.
    const [turn] = await db
      .update(turns)
      .set({ attemptId, status: "running" })
      .where(eq(turns.sessionId, worker.sessionId))
      .returning({ sequence: turns.sequence });
    if (!turn) throw new Error("the session has no turn");
    const [stored] = await db
      .select({ binding: workerCredentials.binding })
      .from(workerCredentials)
      .where(eq(workerCredentials.tokenHash, tokenHash));
    const named = {
      workspaceId,
      sessionId: worker.sessionId,
      attemptId,
      turnSequence: turn.sequence,
      agentId,
      binding: stored?.binding ?? null,
    };
    expect(await read.identity({ tokenHash })).toEqual(named);
    // Between turns the attempt is still named, its turn is not.
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.sessionId, worker.sessionId));
    expect(await read.identity({ tokenHash })).toEqual({
      ...named,
      turnSequence: null,
    });
    // Another purpose's token, an unknown one, a revoked one: no one.
    expect(
      await read.identity({ tokenHash: await tokenOf("provider") }),
    ).toBeNull();
    expect(
      await read.identity({
        tokenHash: crypto.getRandomValues(new Uint8Array(32)),
      }),
    ).toBeNull();
    await db
      .update(workerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(workerCredentials.tokenHash, tokenHash));
    expect(await read.identity({ tokenHash })).toBeNull();
  });

  test("a token past its expiry names no one", async () => {
    const { tokenOf } = await asking();
    const tokenHash = await tokenOf("egress_report");
    const read = createPostgresEgressForwardRead(db);
    expect(await read.identity({ tokenHash })).not.toBeNull();
    await db
      .update(workerCredentials)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(workerCredentials.tokenHash, tokenHash));
    expect(await read.identity({ tokenHash })).toBeNull();
  });

  test("a running turn of the session's other attempt is not the asking attempt's turn", async () => {
    const { worker, attemptId, tokenOf } = await asking();
    const tokenHash = await tokenOf("egress_report");
    const read = createPostgresEgressForwardRead(db);
    const [first] = await db
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId));
    if (!first) throw new Error("the attempt is gone");
    const otherAttemptId = `other-${crypto.randomUUID()}`;
    await db.insert(attempts).values({ ...first, id: otherAttemptId });
    const [turn] = await db
      .update(turns)
      .set({ attemptId: otherAttemptId, status: "running" })
      .where(eq(turns.sessionId, worker.sessionId))
      .returning({ sequence: turns.sequence });
    if (!turn) throw new Error("the session has no turn");
    // Only the other attempt runs a turn: this attempt has none.
    expect((await read.identity({ tokenHash }))?.turnSequence).toBeNull();
    // This attempt runs the earlier turn, the other one a later turn.
    await db
      .update(turns)
      .set({ attemptId })
      .where(eq(turns.sessionId, worker.sessionId));
    await db.insert(turns).values({
      sessionId: worker.sessionId,
      sequence: turn.sequence + 1,
      message: "the other attempt's turn",
      status: "running",
      attemptId: otherAttemptId,
    });
    expect((await read.identity({ tokenHash }))?.turnSequence).toBe(
      turn.sequence,
    );
  });

  test("a bind takes no dead token", async () => {
    const late = await forwarding(BINDS);
    await db
      .update(workerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(workerCredentials.attemptId, late.attemptId));
    expect(await late.start(WORKER)).toEqual({
      bound: false,
      elsewhere: false,
    });
  });
});

describe("the attempts bound to the address a request without a token came from", () => {
  const BINDS = { egress_start_bind: true } as const;
  const boundAt = (client: string) =>
    createPostgresEgressForwardRead(db).boundAt({ client: peer(client) });
  const bound = async () => {
    const one = await forwarding(BINDS);
    expect(await one.start(WORKER)).toEqual({ bound: true });
    return one;
  };

  test("an address finds the live attempt whose token is bound to it", async () => {
    const { worker, attemptId } = await bound();
    expect(await boundAt(WORKER)).toEqual([
      { sessionId: worker.sessionId, attemptId, holds: true },
    ]);
    expect(await boundAt(THIEF)).toEqual([]);
  });

  test("two live tokens bound to one address are both found", async () => {
    const old = await bound();
    const next = await bound();
    // The old worker is gone, its token not yet revoked.
    await db
      .update(attempts)
      .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(attempts.id, old.attemptId));
    const found = await boundAt(WORKER);
    expect(found).toHaveLength(2);
    expect(found).toContainEqual({
      sessionId: old.worker.sessionId,
      attemptId: old.attemptId,
      holds: false,
    });
    expect(found).toContainEqual({
      sessionId: next.worker.sessionId,
      attemptId: next.attemptId,
      holds: true,
    });
  });

  test("three live tokens bound to one address are read as two", async () => {
    await bound();
    await bound();
    await bound();
    expect(await boundAt(WORKER)).toHaveLength(2);
  });

  test("a revoked or expired token's address finds no one", async () => {
    const expired = await bound();
    await db
      .update(workerCredentials)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(workerCredentials.attemptId, expired.attemptId));
    expect(await boundAt(WORKER)).toEqual([]);
    const released = await bound();
    expect(await boundAt(WORKER)).toHaveLength(1);
    await gateway.release(released.worker.principal, {
      ...released.worker.scope,
      reason: "idle_timeout",
    });
    expect(await boundAt(WORKER)).toEqual([]);
  });

  test("a token still waiting for its worker's bind is found by no address", async () => {
    const { credentials } = await forwarding(BINDS);
    expect(
      (await credentials()).find((one) => one.purpose === "egress_report")
        ?.binding,
    ).toBe("start_bind_pending");
    expect(await boundAt(WORKER)).toEqual([]);
  });

  test("the address question can be answered from the address index", async () => {
    await bound();
    const sent: Array<{ query: string; params: unknown[] }> = [];
    const logged = drizzle(client, {
      schema,
      logger: { logQuery: (query, params) => sent.push({ query, params }) },
    });
    await createPostgresEgressForwardRead(logged).boundAt({
      client: peer(WORKER),
    });
    const [question] = sent;
    if (question === undefined) throw new Error("nothing was asked");
    // A table this small is scanned whole unless that is ruled out, and the
    // live-row indexes would serve it as well as any. Without them, the
    // address index is taken only when the question's own conditions imply
    // its predicate. This database is the test's alone.
    await client.exec(
      "DROP INDEX worker_credentials_live_idx; DROP INDEX worker_credentials_live_purpose_idx",
    );
    await client.exec("SET enable_seqscan = off");
    const plan = await client.query<{ "QUERY PLAN": string }>(
      `EXPLAIN ${question.query}`,
      question.params,
    );
    await client.exec("RESET enable_seqscan");
    expect(plan.rows.map((line) => line["QUERY PLAN"]).join("\n")).toContain(
      "worker_credentials_egress_address_idx",
    );
  });

  test("a request without a token is seen as the one attempt's at its address and marks no one, refused at an address two share", async () => {
    const old = await bound();
    const next = await bound();
    const alone = await forwarding(BINDS);
    expect(await alone.start("10.0.3.7")).toEqual({ bound: true });
    const dead = await forwarding(BINDS);
    expect(await dead.start("10.0.3.8")).toEqual({ bound: true });
    await db
      .update(attempts)
      .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(attempts.id, dead.attemptId));
    const service = createEgressForwardService({
      read: createPostgresEgressForwardRead(db),
      binding: createPostgresEgressForwardBinding(db),
      mark: createPostgresEgressForwardMark(db),
      recordAccess: async () => {},
      revoked: () => {},
      credentialRoute: async () => false,
      modelEndpoint: async () => false,
      credentialHosts: async () => [],
      installationHosts: async () => [],
      recordDenial: async () => {},
      recordFailed: () => {},
    });
    const markedOf = async (attemptId: string) =>
      (
        await db
          .select({ at: attempts.forwardAllowedAt })
          .from(attempts)
          .where(eq(attempts.id, attemptId))
      )[0]?.at ?? null;
    expect([
      await service.markAt({ client: peer(WORKER) }),
      await service.markAt({ client: peer("10.0.3.7") }),
      await service.markAt({ client: peer("10.0.3.8") }),
      await service.markAt({ client: peer(THIEF) }),
    ]).toEqual(["shared_address", "address", "stale", "none"]);
    expect(await markedOf(old.attemptId)).toBeNull();
    expect(await markedOf(next.attemptId)).toBeNull();
    expect(await markedOf(alone.attemptId)).toBeNull();
    expect(await markedOf(dead.attemptId)).toBeNull();
  });

  test("a request without a token asked about at a running turn's address marks neither the attempt nor its turn, which a cut leaves to be run again", async () => {
    const running = await runningTurn("10.0.3.6");
    expect(await running.listedAt("10.0.3.6")).toBe("address");
    expect(await running.listedAt("10.0.3.6")).toBe("address");
    expect(await running.marks()).toEqual({ attempt: null, turn: null });
    expect(await running.trace()).toBeNull();
    // A call out to an address the workspace allows still marks both.
    expect(await running.answer("10.0.3.6")).toBe("allow");
    expect(await running.trace()).toBe("turn_marked");
  });

  test("a row of another purpose with the same binding text is not found", async () => {
    const { attemptId, tokenOf } = await forwarding(BINDS);
    const tokenHash = await tokenOf("provider");
    await db
      .update(workerCredentials)
      .set({ binding: WORKER })
      .where(eq(workerCredentials.tokenHash, tokenHash));
    expect(
      await db
        .select({ attemptId: workerCredentials.attemptId })
        .from(workerCredentials)
        .where(eq(workerCredentials.binding, WORKER)),
    ).toEqual([{ attemptId }]);
    expect(await boundAt(WORKER)).toEqual([]);
  });
});
