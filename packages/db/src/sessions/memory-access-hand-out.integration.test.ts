import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AgentId, MemoryAccess, SessionId } from "@werft-ai/contracts";
import {
  createMemoryService,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { asc, eq } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import { createPostgresMemoryStore } from "../memory/memory-store.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  memoryMounts,
  memoryWorkspaceSettings,
  sessionShares,
  sessions,
  turns,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession, sessionClaim } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";
import { createPostgresWorkerUnitOfWork } from "./worker-unit-of-work.ts";

const OWNER = testCaller("00000000-0000-4000-8000-00000000000a");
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

// PostgreSQL where a database is given (CI's integration job), PGlite
// anywhere else: the earlier-turn read is SQL either engine must answer alike.
const ENGINE = testDatabaseUrl() ? "PostgreSQL" : "PGlite";

let db: Database;
let close = async () => {};

beforeEach(async () => {
  if (ENGINE === "PGlite") {
    const client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    close = () => client.close();
    return;
  }
  const database = await createTempDatabase({ prefix: "memory_hand_out" });
  const pool = new Pool({ connectionString: database.url, max: 4 });
  db = drizzlePostgres(pool, { schema }) as unknown as Database;
  close = async () => {
    await pool.end();
    await database.drop();
  };
}, 60_000);

afterEach(() => close());

const memoryOf = () => createMemoryService(createPostgresMemoryStore(db));

/**
 * A gateway whose sessions' Slack place is `place`; the real one by default.
 * It serves memory folders unless `memory` says no.
 */
function gatewayAt(
  place?: "internal" | "external" | "unconfirmed" | "stale",
  memory = true,
) {
  return testWorkerGateway(db, CATALOG, {
    ...(memory ? { memory: memoryOf() } : {}),
    ...(place === undefined
      ? {}
      : {
          work: createPostgresWorkerUnitOfWork(db, {
            ...conversationSessionSourceParticipation,
            place: async () => place,
          }),
        }),
  });
}

/** Puts a session in its agent's workspace, the agent's memory at `access`, asked by a member on the web. */
async function placed(sessionId: string, access: MemoryAccess) {
  const [release] = await db
    .select({ agentId: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  if (!release) throw new Error("no agent");
  await db
    .update(sessions)
    .set({ workspaceId: release.workspaceId })
    .where(eq(sessions.id, sessionId));
  await db
    .update(agents)
    .set({ memoryAccess: access })
    .where(eq(agents.id, release.agentId));
  await askedBy(sessionId, {
    kind: "user",
    auth: { method: "web_session", web_session_id: crypto.randomUUID() },
  });
  return release;
}

/**
 * A claimed session in its agent's workspace, its agent's memory at
 * `access`, whose queued turn a member asked for on the web.
 */
async function memberSession(
  gateway: WorkerGateway,
  access: MemoryAccess,
  queued: 1 | 2 | 3 = 1,
) {
  const worker = await claimedSession(db, gateway, OWNER);
  // Appended while the owner still finds the session where it was made.
  for (let more = 1; more < queued; more += 1) {
    await appendTurn(worker.sessionId);
  }
  return { ...worker, ...(await placed(worker.sessionId, access)) };
}

/** Who asked for the session's queued turns. */
async function askedBy(
  sessionId: string,
  requester: { kind: string | null; auth: unknown },
) {
  await db
    .update(turns)
    .set({ requesterKind: requester.kind, requesterAuth: requester.auth })
    .where(eq(turns.sessionId, sessionId));
}

async function ceiling(workspaceId: string, access: MemoryAccess) {
  await db
    .insert(memoryWorkspaceSettings)
    .values({ workspaceId, accessCeiling: access })
    .onConflictDoUpdate({
      target: memoryWorkspaceSettings.workspaceId,
      set: { accessCeiling: access },
    });
}

async function appendTurn(sessionId: string) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message: "next input",
    limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
  });
  if (appended.outcome !== "accepted") throw new Error(appended.outcome);
}

/** The session's turns' memory access, first first. */
async function judged(sessionId: string) {
  const rows = await db
    .select({ access: turns.memoryAccess })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
  return rows.map((row) => row.access);
}

async function handOut(
  gateway: WorkerGateway,
  worker: Pick<
    Awaited<ReturnType<typeof memberSession>>,
    "principal" | "scope"
  >,
) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input handed out");
  return next.input;
}

/** Ends the turn it was handed, so the next one can be. */
async function finish(
  gateway: WorkerGateway,
  worker: Awaited<ReturnType<typeof memberSession>>,
  turnId: string,
) {
  const { principal, scope } = worker;
  await gateway.finalize(principal, {
    ...scope,
    turn_id: turnId,
    finalize_key: `${scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision: Number(turnId) - 1,
      manifest_ref: `manifests/${scope.session_id}/${turnId}`,
      manifest_sha256: "c".repeat(64),
    },
  });
}

describe(`the memory access a turn is handed out with (${ENGINE})`, () => {
  test("a member's turn in a session the workspace sees is read-write, and a redelivery keeps what was judged", async () => {
    const gateway = gatewayAt();
    const worker = await memberSession(gateway, "read_write");
    const handed = await handOut(gateway, worker);
    expect(await judged(worker.sessionId)).toEqual(["read_write"]);
    // Turned off after it was handed out: the turn it holds is not judged again.
    await db
      .update(agents)
      .set({ memoryAccess: "off" })
      .where(eq(agents.id, worker.agentId));
    expect((await handOut(gateway, worker)).turn_id).toBe(handed.turn_id);
    expect(await judged(worker.sessionId)).toEqual(["read_write"]);
  });

  test("the agent's setting and the workspace ceiling cap it", async () => {
    const gateway = gatewayAt();
    const off = await memberSession(gateway, "off");
    await handOut(gateway, off);
    expect(await judged(off.sessionId)).toEqual(["off"]);

    const capped = await memberSession(gateway, "read_write");
    await ceiling(capped.workspaceId, "read_only");
    await handOut(gateway, capped);
    expect(await judged(capped.sessionId)).toEqual(["read_only"]);
  });

  test("a narrower place, a requester who is not a member, a preview and a Slack channel shared outside are read-only", async () => {
    const narrower: [
      string,
      (worker: Awaited<ReturnType<typeof memberSession>>) => Promise<unknown>,
      ("external" | "unconfirmed" | "stale")?,
    ][] = [
      [
        "shared with some people",
        (w) =>
          db.insert(sessionShares).values({
            sessionId: w.sessionId,
            ownerId: OWNER.ownerId,
            workspaceId: w.workspaceId,
            scope: "people",
          }),
      ],
      [
        "a preview",
        (w) =>
          db
            .update(sessions)
            .set({ preview: true })
            .where(eq(sessions.id, w.sessionId)),
      ],
      [
        "an API key",
        (w) =>
          askedBy(w.sessionId, {
            kind: "api_key",
            auth: { method: "service_key" },
          }),
      ],
      [
        "no person",
        (w) =>
          askedBy(w.sessionId, {
            kind: "agent",
            auth: {
              method: "push_decision",
              push_request_id: crypto.randomUUID(),
              decision: "approve",
            },
          }),
      ],
      ["a Slack guest", (w) => askedBy(w.sessionId, slackAsk("guest"))],
      ["a Slack kind not kept", (w) => askedBy(w.sessionId, slackAsk())],
      ["a channel shared outside", async () => {}, "external"],
      ["a channel never told", async () => {}, "unconfirmed"],
      ["a channel told too long ago", async () => {}, "stale"],
      [
        "a Slack person of another organization",
        (w) => askedBy(w.sessionId, slackAsk("external")),
      ],
    ];
    for (const [what, narrow, place] of narrower) {
      const gateway = gatewayAt(place);
      const worker = await memberSession(gateway, "read_write");
      await narrow(worker);
      await handOut(gateway, worker);
      expect({ what, judged: await judged(worker.sessionId) }).toEqual({
        what,
        judged: ["read_only"],
      });
    }
    // The same requester as a member, in Slack: read-write.
    const gateway = gatewayAt("internal");
    const member = await memberSession(gateway, "read_write");
    await askedBy(member.sessionId, slackAsk("member"));
    await handOut(gateway, member);
    expect(await judged(member.sessionId)).toEqual(["read_write"]);
  });

  test("once a turn of a session was read-only, a later one is too, though the place now allows more", async () => {
    const gateway = gatewayAt();
    const worker = await memberSession(gateway, "read_write", 2);
    await ceiling(worker.workspaceId, "read_only");
    await finish(gateway, worker, (await handOut(gateway, worker)).turn_id);
    await ceiling(worker.workspaceId, "read_write");
    await handOut(gateway, worker);
    expect(await judged(worker.sessionId)).toEqual(["read_only", "read_only"]);

    // A session whose turns were all read-write stays so.
    const open = await memberSession(gateway, "read_write", 2);
    await finish(gateway, open, (await handOut(gateway, open)).turn_id);
    await handOut(gateway, open);
    expect(await judged(open.sessionId)).toEqual(["read_write", "read_write"]);
  });

  test("any earlier turn below read-write closes a later one, not only the turn just before it", async () => {
    const gateway = gatewayAt();
    const worker = await memberSession(gateway, "read_write", 3);
    await ceiling(worker.workspaceId, "read_only");
    await finish(gateway, worker, (await handOut(gateway, worker)).turn_id);
    await ceiling(worker.workspaceId, "read_write");
    const second = await handOut(gateway, worker);
    await finish(gateway, worker, second.turn_id);
    // No hand-out leaves a read-write turn after a read-only one; the row is
    // set by hand, so that only the first turn says what the third must be.
    await db
      .update(turns)
      .set({ memoryAccess: "read_write" })
      .where(eq(turns.sequence, Number(second.turn_id)));
    expect((await handOut(gateway, worker)).memory_access).toBe("read_only");
    expect(await judged(worker.sessionId)).toEqual([
      "read_only",
      "read_write",
      "read_only",
    ]);
  });

  test("a redelivery is not judged again, though the place has opened since", async () => {
    const gateway = gatewayAt();
    const worker = await memberSession(gateway, "read_write");
    await ceiling(worker.workspaceId, "read_only");
    const handed = await handOut(gateway, worker);
    expect(handed.memory_access).toBe("read_only");
    await ceiling(worker.workspaceId, "read_write");
    const again = await handOut(gateway, worker);
    expect(again.turn_id).toBe(handed.turn_id);
    // Neither the row nor what the worker is told goes up.
    expect(again.memory_access).toBe("read_only");
    expect(await judged(worker.sessionId)).toEqual(["read_only"]);
  });

  test("a turn an older API handed out, with no judgment, is told to the worker as off and closes the turns after it", async () => {
    const gateway = gatewayAt();
    const worker = await memberSession(gateway, "read_write", 2);
    const first = await handOut(gateway, worker);
    expect(first.memory_access).toBe("read_write");
    // As an API from before turns were judged left the row.
    await db
      .update(turns)
      .set({ memoryAccess: null })
      .where(eq(turns.sessionId, worker.sessionId));
    // Nobody judged its place, so the folder is closed to it.
    expect((await handOut(gateway, worker)).memory_access).toBe("off");
    await finish(gateway, worker, first.turn_id);
    expect((await handOut(gateway, worker)).memory_access).toBe("read_only");
    expect(await judged(worker.sessionId)).toEqual([null, "read_only"]);
  });
});

describe(`the memory folder an attempt is handed (${ENGINE})`, () => {
  const asks = { agent_memory: true } as const;
  const claimWith = (
    gateway: WorkerGateway,
    access: MemoryAccess,
    capabilities?: typeof asks,
  ) =>
    sessionClaim(db, gateway, OWNER, {
      before: (sessionId) => placed(sessionId, access),
      ...(capabilities === undefined ? {} : { capabilities }),
    });

  test("a claim names the folder only for a worker that asked for it, of an agent whose memory is on, from a gateway that serves it", async () => {
    const serving = gatewayAt();
    expect(
      (await claimWith(serving, "read_only", asks)).claimed.agent_memory,
    ).toBe(true);
    expect(
      (await claimWith(serving, "read_write", asks)).claimed.agent_memory,
    ).toBe(true);
    // An older worker: no folder, so its engine's memory stays off.
    expect(
      (await claimWith(serving, "read_write")).claimed.agent_memory,
    ).toBeUndefined();
    expect(
      (await claimWith(serving, "off", asks)).claimed.agent_memory,
    ).toBeUndefined();
    const ceilinged = await sessionClaim(db, serving, OWNER, {
      capabilities: asks,
      before: async (sessionId) => {
        const { workspaceId } = await placed(sessionId, "read_write");
        await ceiling(workspaceId, "off");
      },
    });
    expect(ceilinged.claimed.agent_memory).toBeUndefined();
    const notServing = gatewayAt(undefined, false);
    expect(
      (await claimWith(notServing, "read_write", asks)).claimed.agent_memory,
    ).toBeUndefined();
  });

  test("the attempt is handed the folder's current files, and the revisions it got are kept as its mount", async () => {
    const gateway = gatewayAt();
    const worker = await claimWith(gateway, "read_write", asks);
    const { agentId } = await placed(worker.sessionId, "read_write");
    // Nothing kept yet: an empty folder, still the agent's to write.
    expect(await gateway.memoryFiles(worker.principal, worker.scope)).toEqual({
      files: [],
    });
    const turn = await handOut(gateway, worker);
    await memoryOf().harvest(
      {
        agentId: agentId as AgentId,
        sessionId: worker.sessionId as SessionId,
        turn: Number(turn.turn_id),
      },
      [
        {
          path: "MEMORY.md",
          baseRevision: null,
          body: "- [Deploys](project_deploys.md) - when\n",
        },
        { path: "project_deploys.md", baseRevision: null, body: "Tuesdays.\n" },
      ],
    );
    const { files } = await gateway.memoryFiles(worker.principal, worker.scope);
    expect(
      files
        .map(({ path, revision, body }) => ({ path, revision, body }))
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
    ).toEqual([
      {
        path: "MEMORY.md",
        revision: 1,
        body: "- [Deploys](project_deploys.md) - when\n",
      },
      { path: "project_deploys.md", revision: 1, body: "Tuesdays.\n" },
    ]);
    for (const file of files)
      expect(file.body_sha256).toMatch(/^[0-9a-f]{64}$/);
    const mounted = await db
      .select({ path: memoryMounts.path, revision: memoryMounts.revision })
      .from(memoryMounts)
      .where(eq(memoryMounts.attemptId, worker.scope.attempt_id));
    expect(mounted.map((row) => row.path).sort()).toEqual([
      "MEMORY.md",
      "project_deploys.md",
    ]);
  });

  test("a folder is handed to no attempt but the one the token is of, to none once the agent's memory is off, and by no gateway that serves none", async () => {
    const gateway = gatewayAt();
    const worker = await claimWith(gateway, "read_write", asks);
    const other = await claimWith(gateway, "read_write", asks);
    await expect(
      gateway.memoryFiles(worker.principal, other.scope),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      gateway.memoryFiles({ kind: "bootstrap" }, worker.scope),
    ).rejects.toMatchObject({ status: 403 });
    // Turned off after the claim: nothing is handed over, and no mount kept.
    await placed(worker.sessionId, "off");
    expect(await gateway.memoryFiles(worker.principal, worker.scope)).toEqual({
      files: [],
    });
    expect(
      await gatewayAt(undefined, false).memoryFiles(
        worker.principal,
        worker.scope,
      ),
    ).toEqual({ files: [] });
    expect(await db.select().from(memoryMounts)).toEqual([]);
  });
});

function slackAsk(kind?: "member" | "guest" | "external") {
  return {
    kind: "user",
    auth: {
      method: "slack_link",
      installation_id: crypto.randomUUID(),
      linked_account_id: crypto.randomUUID(),
      linked_account_revision: 1,
      ...(kind === undefined ? {} : { slack_user_kind: kind }),
    },
  };
}
