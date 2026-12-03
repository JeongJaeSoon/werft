import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { MemoryAccess } from "@werft-ai/contracts";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  memoryWorkspaceSettings,
  sessionShares,
  sessions,
  turns,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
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

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

/** A gateway whose sessions' Slack place is `place`; the real one by default. */
function gatewayAt(place?: "internal" | "external" | "unconfirmed" | "stale") {
  return place === undefined
    ? testWorkerGateway(db, CATALOG)
    : testWorkerGateway(db, CATALOG, {
        work: createPostgresWorkerUnitOfWork(db, {
          ...conversationSessionSourceParticipation,
          place: async () => place,
        }),
      });
}

/**
 * A claimed session in its agent's workspace, its agent's memory at
 * `access`, whose queued turn a member asked for on the web.
 */
async function memberSession(
  gateway: WorkerGateway,
  access: MemoryAccess,
  queued: 1 | 2 = 1,
) {
  const worker = await claimedSession(db, gateway, OWNER);
  // Appended while the owner still finds the session where it was made.
  if (queued === 2) await appendTurn(worker.sessionId);
  const [release] = await db
    .select({ agentId: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, worker.sessionId));
  if (!release) throw new Error("no agent");
  await db
    .update(sessions)
    .set({ workspaceId: release.workspaceId })
    .where(eq(sessions.id, worker.sessionId));
  await db
    .update(agents)
    .set({ memoryAccess: access })
    .where(eq(agents.id, release.agentId));
  await askedBy(worker.sessionId, {
    kind: "user",
    auth: { method: "web_session", web_session_id: crypto.randomUUID() },
  });
  return { ...worker, ...release };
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
  worker: Awaited<ReturnType<typeof memberSession>>,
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

describe("the memory access a turn is handed out with", () => {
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
