import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  forwardHostOf,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import * as schema from "../schema.ts";
import {
  agents,
  attempts,
  sessions,
  workerCredentials,
  workspaceEgressDestinations,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresEgressForwardRead } from "./egress-forward.ts";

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
async function asking() {
  const worker = await claimedSession(db, gateway, OWNER);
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
  const find = (host = "api.example.com", port = 443, hash = tokenHash) =>
    read.find({ tokenHash: hash, host, port });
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
}) {
  await db.insert(workspaceEgressDestinations).values({
    id: crypto.randomUUID(),
    agentId: null,
    host: "api.example.com",
    port: 443,
    network: "public",
    ...values,
  });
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

  test("another workspace's row opens nothing", async () => {
    const { find } = await asking();
    const other = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: other, slug: `other-${other.slice(0, 8)}`, name: "other" });
    await row({ workspaceId: other });
    expect(await find()).toEqual({ outcome: "unlisted" });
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
